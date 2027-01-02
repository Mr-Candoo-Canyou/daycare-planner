// Production adapter: implements Backend over supabase-js against the
// schema/RLS/RPCs in supabase/migrations (see docs/BACKEND.md for the
// mapping). Auth is Supabase Auth (password + magic link, SPEC §7.5);
// grants come from role_grants; accounts with no grants are parents.
//
// NOTE: exercised against the migrations via `npm run test:db` at the SQL
// level; end-to-end integration requires a running Supabase instance
// (docs/DEPLOYMENT.md).

import { createClient, isAuthSessionMissingError, type SupabaseClient, type User } from '@supabase/supabase-js'
import type {
  Applicant,
  ApplicationInput,
  Backend,
  DaycareCard,
  DaycareWaitlist,
  FamilyChild,
  FunderOverview,
  OfferView,
  PositionRow,
  RecentExit,
  SessionGrant,
  SessionInfo,
  MyDetails,
} from './types'
import { normalizeMobile } from '../domain/phone'
import type { AgeGroup, FormSchema, GroupStatus, NotificationRecord, PriorityCriteria, Settings, Tier } from '../domain/types'
// Pure helper, the twin of SQL app.age_group_needed().
import { ageGroupNeeded, feeGraceEnds, feeRenewable } from '../domain/waitlist'
import { fetchWithTimeout } from './fetchTimeout'
import { clearCopies, copiesBelongTo, copyGeneration, copyOwner, readCopy, removeCopy, sessionCopyFor, writeCopy } from './offlineCopy'
import { watchReachability } from './reachability'
import { forgetFailedRefresh } from './refreshCooldown'
import type { AuditPage, AuditRow, WaitlistBand } from '../domain/waitlist'

const GRANT_KEY = 'idn-active-grant'

function backToLogin(next?: string): string | undefined {
  if (typeof window === 'undefined') return undefined
  return `${window.location.origin}/login${next ? `?next=${encodeURIComponent(next)}` : ''}`
}

// The priority answers as the SQL takes them (00049): community membership
// as a yes/no, the other three as the daycares each is true for.
function criteriaParam(c: PriorityCriteria) {
  return {
    indigenous: !!c.indigenous,
    sibling: c.sibling ?? [],
    staffChild: c.staffChild ?? [],
    neighbourhood: c.neighbourhood ?? [],
  }
}

// The session copy (offlineCopy.ts) holds only the parent grant. These say
// where that grant sat in the account's full list, so it's shown before the
// server answers only when the parent role is the one in use on this device:
// a staff member who is also a parent isn't shown as a parent first.
type SessionCopy = SessionInfo & { parentIndex?: number; grantCount?: number }

export function createSupabaseBackend(url: string, anonKey: string): Backend {
  // supabase-js's own default, written out so keptSession() can read the
  // stored sign-in without going through supabase-js.
  const storageKey = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`
  // Every request gets a time limit, so a hung one fails and can be retried,
  // and says whether the server answered (reachability.ts).
  const sb: SupabaseClient = createClient(url, anonKey, {
    global: { fetch: watchReachability(fetchWithTimeout()) },
    auth: { storageKey },
  })

  const listeners = new Set<() => void>()
  const bump = () => listeners.forEach((cb) => cb())

  // Refresh the app when the signed-in user changes outside the adapter
  // (expiry, another tab). Not on the first event of a page load, nor on
  // token refreshes or a tab regaining focus for the same user: those used
  // to reload every query for nothing. The adapter's own sign-in and
  // sign-out call bump() themselves.
  // The first event is whatever supabase-js found on starting: usually
  // SIGNED_IN (or TOKEN_REFRESHED) for the stored sign-in, before
  // INITIAL_SESSION. Every read waits for that start anyway, so it changes
  // nothing already asked (2027-01-02: it used to count as a change of
  // person, which repeated the session lookup after an expired token, and
  // would throw away the reads started as the app opens, prefetch.ts).
  let knownUser: string | null | undefined
  sb.auth.onAuthStateChange((event, session) => {
    const user = session?.user.id ?? null
    // Signed out anywhere (expiry, another tab): no copy stays on the phone,
    // nor the role last used. Signed in, as anyone: only that person's
    // copies stay (signing in over another account, on /login, sends no
    // SIGNED_OUT).
    if (event === 'SIGNED_OUT') {
      clearCopies()
      try {
        localStorage.removeItem(GRANT_KEY)
      } catch {
        // storage unavailable: nothing kept
      }
    } else if (user) copiesBelongTo(user)
    const changed = knownUser !== undefined && user !== knownUser
    knownUser = user
    if (changed) bump()
  })

  // Back online after a failed token refresh (an offline start with an
  // expired token, typically): ask again now, not when supabase-js's minute
  // of repeating the failure is up (refreshCooldown.ts). Before 2026-12-30,
  // My family was live about 56 s after the connection came back. Registered
  // before any page's own `online` listener, so their reloads ask too; the
  // bump reloads anything that has none.
  const askAgain = () => {
    if (forgetFailedRefresh(sb.auth)) bump()
  }
  if (typeof window !== 'undefined') window.addEventListener('online', askAgain)

  // Realtime invalidation (§4.2.2): RLS scopes what each client actually
  // receives; events are used purely as refresh triggers. These are the
  // tables in the supabase_realtime publication (00038); waitlist_entries
  // isn't (see there), so positions come from live views' refresh.
  // Inserts and updates only: Realtime sends deletes to every subscriber
  // without RLS (just the row's id), and the app never deletes these rows.
  // Coalesced: one change on the server touches several rows (accepting an
  // offer: the offer, an enrolment, notifications), each its own event, and
  // each refresh re-reads the page.
  let soon: ReturnType<typeof setTimeout> | undefined
  const bumpSoon = () => {
    clearTimeout(soon)
    soon = setTimeout(bump, 300)
  }
  for (const table of ['offers', 'notifications', 'enrolments']) {
    sb.channel(`idn-${table}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table }, bumpSoon)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table }, bumpSoon)
      .subscribe()
  }

  // No session, or one the server rejects (4xx), is "signed out". Anything
  // else, a dropped connection say, is an error to retry: reading it as
  // signed out would show a parent an empty My family while offline, as if
  // live (SPEC §7.3), or send them to the sign-in page (UX-6).
  function throwUnlessSignedOut(error: { status?: number } | null) {
    if (error && !isAuthSessionMissingError(error) && !(typeof error.status === 'number' && error.status >= 400 && error.status < 500)) {
      throw error
    }
  }

  // The signed-in user's id, from the stored session: no round trip to the
  // auth server (about 2 s on a slow connection) before each read. RLS
  // checks the token on every query anyway; an expired one is refreshed
  // here first. getSession() below still asks the server, once per load.
  async function uid(): Promise<string | null> {
    const { data, error } = await sb.auth.getSession()
    throwUnlessSignedOut(error)
    return data.session?.user.id ?? null
  }

  async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
    const { data, error } = await sb.rpc(fn, args)
    if (error) throw new Error(error.message)
    return data as T
  }

  async function select<T>(q: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
    const { data, error } = await q
    if (error) throw new Error(error.message)
    return (data ?? []) as T
  }

  async function daycareNames(): Promise<Map<string, string>> {
    const rows = await select<{ id: string; name: string }[]>(sb.from('daycares').select('id, name'))
    return new Map(rows.map((r) => [r.id, r.name]))
  }

  function activeGrantIndex(count: number): number {
    const stored = Number(localStorage.getItem(GRANT_KEY) ?? '0')
    return Math.min(Number.isFinite(stored) ? stored : 0, count - 1)
  }

  // Who Supabase has stored as signed in on this device, read straight from
  // storage: no network, and no waiting for supabase-js, which holds every
  // auth call while it retries an expired token's refresh.
  function storedUserId(): string | null {
    try {
      const raw = localStorage.getItem(storageKey)
      const id = raw ? (JSON.parse(raw) as { user?: { id?: unknown } } | null)?.user?.id : null
      return typeof id === 'string' ? id : null
    } catch {
      return null
    }
  }

  // Profile, grants and daycare names together: one round trip, not
  // three. The names (a small public table) are only needed for daycare
  // grants, but asking anyway costs a parent nothing in waiting.
  function sessionRows(userId: string) {
    return Promise.all([
      select<{ id: string; name: string; email: string; mobile: string | null; willing_to_start_daycare: string | null }[]>(
        sb.from('profiles').select('id, name, email, mobile, willing_to_start_daycare').eq('id', userId)
      ),
      select<{ role: SessionGrant['role']; daycare_id: string | null }[]>(
        sb.from('role_grants').select('role, daycare_id').eq('user_id', userId)
      ),
      daycareNames(),
    ])
  }

  // The session of the user the server says is signed in (getSession()
  // below asks, and adds the kept copy for when it can't be reached).
  // `rows`: that user's rows, if already asked for.
  async function sessionFor(user: User, rows = sessionRows(user.id)): Promise<SessionInfo> {
    const [profiles, grantRows, names] = await rows
    // Ensure the profile row exists (first sign-in), with the mobile number
    // given at sign-up if it's a real one (W-4; 00051 stores it as E.164).
    let profile = profiles[0]
    if (!profile) {
      const name = (user.user_metadata?.name as string) ?? user.email ?? 'New parent'
      const given = normalizeMobile(String(user.user_metadata?.mobile ?? ''))
      const mobile = given.ok ? given.value : null
      await sb.from('profiles').insert({ id: user.id, name, email: user.email ?? '', mobile })
      profile = { id: user.id, name, email: user.email ?? '', mobile, willing_to_start_daycare: null }
    }

    // No grants = parent: parents self-register; other roles are granted
    // by the IT Administrator (§7.5).
    const grants: SessionGrant[] =
      grantRows.length > 0
        ? grantRows.map((g) => ({
            role: g.role,
            daycareId: g.daycare_id ?? undefined,
            daycareName: g.daycare_id ? names.get(g.daycare_id) : undefined,
          }))
        : [{ role: 'parent' }]

    return {
      userId: user.id,
      name: profile.name,
      email: profile.email,
      mobile: profile.mobile ?? undefined,
      willingFlagAt: profile.willing_to_start_daycare,
      grants,
      grantIndex: activeGrantIndex(grants.length),
    }
  }

  return {
    mode: 'supabase',

    subscribe(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },

    // ------------------------------------------------------- session
    // The session, kept on the phone too (offlineCopy.ts): with no
    // connection the app opens as the family last signed in, and its pages
    // show their own kept copies, marked "As of …". A server that says
    // nobody is signed in clears every copy.
    //
    // Only the family role is kept (Will, 2026-12-26: My family and
    // notifications, and the session they belong to): a daycare or IT
    // account's grants and contact details aren't left on the device, and
    // those pages say they can't load, as before. The copy is used only for
    // the person signed in: the one the server just named, if it answered,
    // or else the one the latest auth event named.
    //
    // The auth server's answer and the profile and grants come in one round
    // trip, not two (2027-01-02: about 2 s sooner on every signed-in page on
    // a slow connection). The rows are asked for the person stored on this
    // device while the server says whether that sign-in still holds; nothing
    // is returned until it has, and then only for the person it named. With
    // the token passed in, getUser() asks the server directly rather than
    // through supabase-js's session handling, which the stored session above
    // has already been through (refreshed first if it had expired).
    async getSession(): Promise<SessionInfo | null> {
      const since = copyGeneration()
      let confirmed: string | undefined
      try {
        const { data: stored, error: storedError } = await sb.auth.getSession()
        throwUnlessSignedOut(storedError)
        if (!stored.session) {
          clearCopies()
          return null
        }
        const storedUser = stored.session.user.id
        const early = sessionRows(storedUser)
        // Handled below if it's used; not an unhandled rejection if it isn't.
        early.catch(() => {})
        const { data, error } = await sb.auth.getUser(stored.session.access_token)
        throwUnlessSignedOut(error)
        if (!data.user) {
          clearCopies()
          return null
        }
        confirmed = data.user.id
        copiesBelongTo(confirmed)
        const session = await sessionFor(data.user, confirmed === storedUser ? early : undefined)
        const parent = session.grants.filter((g) => g.role === 'parent')
        const kept: SessionCopy = {
          ...session,
          grants: parent,
          grantIndex: 0,
          parentIndex: session.grants.findIndex((g) => g.role === 'parent'),
          grantCount: session.grants.length,
        }
        if (parent.length > 0) writeCopy('session', kept, { since })
        else removeCopy('session')
        return session
      } catch (e) {
        const copy = readCopy<SessionCopy>('session')?.data
        const who = confirmed ?? copyOwner()
        const usable = !!copy && typeof copy.userId === 'string' && Array.isArray(copy.grants) && copy.grants.length > 0
        if (!usable || (typeof who === 'string' && copy.userId !== who)) {
          // Whose session failed to load, so the app doesn't go on showing a
          // previous person's name and details (auth.ts).
          throw typeof who === 'string' ? Object.assign(e instanceof Error ? e : new Error(String(e)), { userId: who }) : e
        }
        // The active role is the device's own choice, so it may have changed.
        const { parentIndex: _at, grantCount: _of, ...info } = copy
        return { ...info, grantIndex: activeGrantIndex(copy.grants.length) }
      }
    },
    // Before the lookup above has answered: the same copy, only for the
    // person Supabase has stored as signed in on this device (and named by
    // any auth event since the page loaded), and only when the parent role
    // is the one in use here. The lookup goes on and replaces it.
    keptSession() {
      const copy = sessionCopyFor<SessionCopy>(storedUserId())
      if (!copy || typeof copy.grantCount !== 'number' || activeGrantIndex(copy.grantCount) !== copy.parentIndex) return null
      const { parentIndex: _at, grantCount: _of, ...info } = copy
      return { ...info, grantIndex: 0 }
    },
    storedUserId,
    // On Wi-Fi with no internet behind it the browser never says it's back
    // online, so "Try again" is the way to ask before the minute is up. The
    // bump reloads every view: they all failed for the same reason.
    tryAgain: askAgain,
    async signOut() {
      // Copies first, so they're gone even if the sign-out request hangs.
      clearCopies()
      localStorage.removeItem(GRANT_KEY)
      await sb.auth.signOut()
      bump()
    },
    async setActiveGrant(index) {
      localStorage.setItem(GRANT_KEY, String(index))
      bump()
    },
    async listDemoUsers() {
      return []
    },
    async signInDemo() {
      throw new Error('demo sign-in is not available against Supabase')
    },
    async signInPassword(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password })
      if (error) throw new Error(error.message)
      bump()
    },
    // The email's link comes back to the sign-in page with `next` (W-4),
    // which sends a signed-in visitor on. The deployment's redirect allow-list
    // must include <site>/login (docs/DEPLOYMENT.md); if it doesn't, Supabase
    // falls back to the site's address.
    async signUp(email, password, name, mobile, next) {
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: { data: { name, mobile: mobile || undefined }, emailRedirectTo: backToLogin(next) },
      })
      if (error) throw new Error(error.message)
      bump()
      return { signedIn: !!data.session }
    },
    async signInMagicLink(email, next) {
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: backToLogin(next) } })
      if (error) throw new Error(error.message)
    },
    resetDemo() {
      /* no-op in production */
    },

    // ----------------------------------------------------- directory
    async listDaycares(): Promise<DaycareCard[]> {
      // Both RPCs are anon-callable definer functions (00007): statuses
      // only, and the list size, never enrolment or open-spot counts.
      const [daycares, availability, sizes] = await Promise.all([
        select<Record<string, unknown>[]>(sb.from('daycares').select('*')),
        rpc<{ daycare_id: string; infant: GroupStatus; toddler: GroupStatus; preschool: GroupStatus }[]>(
          'directory_availability'
        ),
        // Bands, not counts (00017).
        rpc<{ daycare_id: string; band: WaitlistBand }[]>('directory_waitlist_bands'),
      ])
      const statusById = new Map(availability.map((a) => [a.daycare_id, a]))
      const sizeById = new Map(sizes.map((s) => [s.daycare_id, s.band]))
      return daycares.map((d) => {
        const a = statusById.get(d.id as string)
        return {
          id: d.id as string,
          name: d.name as string,
          description: d.description as string,
          address: d.address as string,
          phone: d.phone as string,
          email: d.email as string,
          hours: d.hours as string,
          fees: d.fees as string,
          languages: (d.languages as string[]) ?? [],
          photoEmoji: d.photo_emoji as string,
          capacity: {
            infant: d.capacity_infant as number,
            toddler: d.capacity_toddler as number,
            preschool: d.capacity_preschool as number,
          },
          availability: {
            infant: a?.infant ?? 'waitlist',
            toddler: a?.toddler ?? 'waitlist',
            preschool: a?.preschool ?? 'waitlist',
          },
          waitlistBand: sizeById.get(d.id as string) ?? 'none',
        }
      })
    },

    // -------------------------------------------------------- shared
    async getSettings(): Promise<Settings> {
      const rows = await select<
        { offer_window_days: number; holding_fee_annual: number; grace_days: number }[]
      >(sb.from('settings').select('*'))
      const s = rows[0]
      return {
        offerWindowDays: s.offer_window_days,
        holdingFeeAnnual: Number(s.holding_fee_annual),
        graceDays: s.grace_days,
      }
    },
    async getFormSchema(): Promise<FormSchema> {
      const rows = await select<{ version: number; fields: FormSchema['fields'] }[]>(
        sb.from('form_schemas').select('version, fields').order('version', { ascending: false }).limit(1)
      )
      return rows[0]
    },
    async listTemplates() {
      const rows = await select<{ id: string; name: string; description: string; tiers: Omit<Tier, 'id'>[] }[]>(
        sb.from('policy_templates').select('*').order('name')
      )
      return rows
    },

    // -------------------------------------------------------- parent
    async getFamily(): Promise<FamilyChild[]> {
      const me = await uid()
      if (!me) return []
      const [children, applications, offerRows, places, holdingFees, feeEntries, enrolments, names, capacities, settings, familyPositions, answers] =
        await Promise.all([
          select<
            {
              id: string; name: string; dob: string; desired_start_date: string
              criteria_indigenous: boolean
              form_data: Record<string, string | boolean> | null
            }[]
          >(
            sb
              .from('children')
              .select('id, name, dob, desired_start_date, criteria_indigenous, form_data')
              .eq('parent_user_id', me)
          ),
          select<{ id: string; child_id: string; status: FamilyChild['applicationStatus']; submitted_at: string }[]>(
            sb.from('applications').select('id, child_id, status, submitted_at')
          ),
          select<
            { id: string; child_id: string; daycare_id: string; waitlist_entry_id: string; expires_at: string; status: string }[]
          >(sb.from('offers').select('*').in('status', ['open', 'expired'])),
          // RLS: a parent reads only their own children's places, and only
          // the columns 00010 grants: never the daycare's reason.
          select<
            { id: string; application_id: string; child_id: string; daycare_id: string; rank: number; status: string; skip_next_offer: boolean }[]
          >(
            sb
              .from('waitlist_entries')
              .select('id, application_id, child_id, daycare_id, rank, status, skip_next_offer')
              .in('status', ['active', 'ineligible', 'released'])
          ),
          // Paid, or due in its grace period (00033); one per child.
          select<{ id: string; child_id: string; status: 'paid' | 'due'; term_end: string }[]>(
            sb.from('holding_fees').select('*').in('status', ['paid', 'due']).order('term_end', { ascending: false })
          ),
          select<{ holding_fee_id: string; entry_id: string }[]>(
            sb.from('holding_fee_entries').select('*')
          ),
          select<{ child_id: string; daycare_id: string; status: string }[]>(
            sb.from('enrolments').select('child_id, daycare_id, status').eq('status', 'active')
          ),
          daycareNames(),
          // Public profile facts (§4.1): which age groups each daycare takes,
          // and how to reach the one a child is enrolled at (W-5).
          select<{ id: string; capacity_infant: number; capacity_toddler: number; capacity_preschool: number; phone: string | null; email: string | null }[]>(
            sb.from('daycares').select('id, capacity_infant, capacity_toddler, capacity_preschool, phone, email')
          ),
          // The grace period, for when a due fee must be renewed by.
          select<{ grace_days: number }[]>(sb.from('settings').select('grace_days')),
          // Per-daycare positions come from a definer RPC (§4.2.2): a parent
          // can't compute them under RLS. All children at once (00036).
          rpc<
            { application_id: string; daycare_id: string; rank: number; entry_id: string; list_position: number; total_active: number; open_spots: number }[]
          >('family_positions'),
          // Priority answers per daycare (00049). RLS: the parent's own
          // children only; no daycare can read this table.
          select<{ child_id: string; daycare_id: string; sibling: boolean; staff_child: boolean; neighbourhood: boolean }[]>(
            sb.from('priority_answers').select('child_id, daycare_id, sibling, staff_child, neighbourhood')
          ),
        ])

      const graceDays = settings[0]?.grace_days ?? 7
      const nowIso = new Date().toISOString()
      const offers = offerRows.filter((o) => o.status === 'open')
      const takes = (daycareId: string, g: AgeGroup) => {
        const d = capacities.find((c) => c.id === daycareId)
        return !!d && (g === 'infant' ? d.capacity_infant : g === 'toddler' ? d.capacity_toddler : d.capacity_preschool) > 0
      }
      // Offers that expired unanswered, newest first, for the missed-offer
      // notes and the second-offer warning (Will, 2026-12-17).
      const missed = offerRows
        .filter((o) => o.status === 'expired')
        .sort((a, b) => b.expires_at.localeCompare(a.expires_at))
      const passedOver = new Set(
        places.filter((e) => e.status === 'active' && e.skip_next_offer).map((e) => e.id)
      )

      const out: FamilyChild[] = []
      for (const child of children) {
        // The most recent application; earlier ones are closed (00015).
        const application =
          applications.filter((a) => a.child_id === child.id).sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0] ?? null
        let positions: PositionRow[] = []
        if (application) {
          const rows = familyPositions.filter((r) => r.application_id === application.id).sort((a, b) => a.rank - b.rank)
          const fee = holdingFees.find((h) => h.child_id === child.id)
          const held = new Set(
            fee ? feeEntries.filter((fe) => fe.holding_fee_id === fee.id).map((fe) => fe.entry_id) : []
          )
          // Same rule as SQL's app.age_group_needed (both use Iqaluit's date).
          const needed = ageGroupNeeded({ dob: child.dob, desiredStartDate: child.desired_start_date }, new Date().toISOString())
          positions = rows.map((r) => ({
            entryId: r.entry_id,
            daycareId: r.daycare_id,
            daycareName: names.get(r.daycare_id) ?? '',
            rank: r.rank,
            position: r.list_position,
            totalActive: Number(r.total_active),
            openSpots: Number(r.open_spots),
            groupNeeded: needed,
            groupOffered: takes(r.daycare_id, needed),
            heldByFee: held.has(r.entry_id),
            missedOffer: (() => {
              const m = missed.find((o) => o.waitlist_entry_id === r.entry_id)
              return m ? { expiredAt: m.expires_at, passedOver: passedOver.has(r.entry_id) } : null
            })(),
          }))
        }

        const childOffers: OfferView[] = offers
          .filter((o) => o.child_id === child.id)
          .map((o) => {
            const mine = positions.find((p) => p.entryId === o.waitlist_entry_id)
            const rank = mine?.rank ?? 0
            return {
              id: o.id,
              daycareId: o.daycare_id,
              daycareName: names.get(o.daycare_id) ?? '',
              rank,
              expiresAt: o.expires_at,
              lastChance: missed.some((m) => m.waitlist_entry_id === o.waitlist_entry_id),
              higherRanked: positions
                .filter((p) => p.rank < rank)
                .map((p) => ({
                  entryId: p.entryId,
                  daycareId: p.daycareId,
                  rank: p.rank,
                  daycareName: p.daycareName,
                  position: p.position,
                })),
              lowerRanked: positions
                .filter((p) => p.rank > rank)
                .map((p) => ({ entryId: p.entryId, daycareId: p.daycareId, rank: p.rank, daycareName: p.daycareName })),
            }
          })
          .sort((a, b) => a.rank - b.rank)

        const enrolment = enrolments.find((e) => e.child_id === child.id) ?? null
        const fee = holdingFees.find((h) => h.child_id === child.id) ?? null
        // Only places still on a list count (released ones keep their row).
        const activeIds = new Set(places.filter((p) => p.status === 'active').map((p) => p.id))
        const feeCount = fee ? feeEntries.filter((fe) => fe.holding_fee_id === fee.id && activeIds.has(fe.entry_id)).length : 0
        out.push({
          childId: child.id,
          name: child.name,
          dob: child.dob,
          desiredStartDate: child.desired_start_date,
          applicationId: application?.id ?? null,
          applicationStatus: application?.status ?? null,
          enrolledDaycareName: enrolment ? (names.get(enrolment.daycare_id) ?? '') : null,
          enrolledDaycare: enrolment
            ? (({ phone, email }) => ({ id: enrolment.daycare_id, phone: phone ?? '', email: email ?? '' }))(
                capacities.find((c) => c.id === enrolment.daycare_id) ?? { phone: '', email: '' }
              )
            : null,
          offers: childOffers,
          positions,
          // Marked ineligible: shown as inactive at that daycare (§4.3).
          inactivePlaces: application
            ? places
                .filter((e) => e.application_id === application.id && e.status === 'ineligible')
                .sort((a, b) => a.rank - b.rank)
                .map((e) => ({
                  entryId: e.id,
                  daycareId: e.daycare_id,
                  daycareName: names.get(e.daycare_id) ?? '',
                  rank: e.rank,
                }))
            : [],
          holdingFee:
            fee && feeCount > 0
              ? {
                  id: fee.id,
                  termEnd: fee.term_end,
                  retainedCount: feeCount,
                  status: fee.status,
                  graceEnds: feeGraceEnds(fee.term_end, graceDays),
                  renewable: feeRenewable({ status: fee.status, termEnd: fee.term_end }, graceDays, nowIso),
                }
              : null,
          // Same test accept_offer() uses to reuse a fee at no charge: paid, year not over.
          feePaidUntil:
            holdingFees.find((h) => h.child_id === child.id && h.status === 'paid' && new Date(h.term_end).getTime() > Date.now())
              ?.term_end ?? null,
          criteria: {
            indigenous: child.criteria_indigenous,
            sibling: answers.filter((a) => a.child_id === child.id && a.sibling).map((a) => a.daycare_id),
            staffChild: answers.filter((a) => a.child_id === child.id && a.staff_child).map((a) => a.daycare_id),
            neighbourhood: answers.filter((a) => a.child_id === child.id && a.neighbourhood).map((a) => a.daycare_id),
          },
          formData: child.form_data ?? {},
          leftDaycareIds: application
            ? places.filter((p) => p.application_id === application.id && p.status === 'released').map((p) => p.daycare_id)
            : [],
          leftPlaces: application
            ? places
                .filter((p) => p.application_id === application.id && p.status === 'released')
                .map((p) => ({ daycareId: p.daycare_id, daycareName: names.get(p.daycare_id) ?? '' }))
            : [],
          ineligibleDaycareIds: places.filter((p) => p.child_id === child.id && p.status === 'ineligible').map((p) => p.daycare_id),
        })
      }
      return out
    },

    async submitApplication(input: ApplicationInput) {
      // submit_application returns the new application's id.
      const id = await rpc<string>('submit_application', {
        p_name: input.name,
        p_dob: input.dob,
        p_desired_start: input.desiredStartDate,
        p_criteria: criteriaParam(input.criteria),
        p_form_data: input.formData,
        p_ranked_daycares: input.rankedDaycareIds,
        p_request_key: input.requestKey ?? null,
      })
      bump()
      return id
    },
    async reapply(childId, input) {
      const id = await rpc<string>('reapply', {
        p_child: childId,
        p_desired_start: input.desiredStartDate,
        p_criteria: criteriaParam(input.criteria),
        p_form_data: input.formData,
        p_ranked_daycares: input.rankedDaycareIds,
        p_request_key: input.requestKey ?? null,
      })
      bump()
      return id
    },
    async rerankApplication(applicationId, daycareIds, answers) {
      await rpc('rerank_application', { p_application: applicationId, p_daycares: daycareIds, p_criteria: criteriaParam(answers ?? {}) })
      bump()
    },
    async acceptOffer(offerId, retainedEntryIds) {
      await rpc('accept_offer', { p_offer: offerId, p_retained: retainedEntryIds })
      bump()
    },
    async declineOffer(offerId) {
      await rpc('decline_offer', { p_offer: offerId })
      bump()
    },
    async withdraw(applicationId, daycareIds) {
      await rpc('withdraw_application', { p_application: applicationId, p_daycares: daycareIds })
      bump()
    },
    async lapseHoldingFee(feeId) {
      await rpc('lapse_holding_fee', { p_fee: feeId })
      bump()
    },
    async renewHoldingFee(feeId) {
      const until = await rpc<string>('renew_holding_fee', { p_fee: feeId })
      // holding_fees isn't a realtime table, so the page refreshes from here.
      bump()
      return until
    },
    async setWillingFlag(flagged) {
      const me = await uid()
      if (!me) throw new Error('not signed in')
      const { error } = await sb
        .from('profiles')
        .update({ willing_to_start_daycare: flagged ? new Date().toISOString() : null })
        .eq('id', me)
      if (error) throw new Error(error.message)
      bump()
    },
    // Your details (W-2): the caller's own profile row (RLS profiles_update_own;
    // 00003 grants these columns). 00051's trigger stores the mobile number
    // one way and refuses one that isn't a phone number.
    async getMyDetails(): Promise<MyDetails> {
      const me = await uid()
      if (!me) throw new Error('not signed in')
      const rows = await select<{ name: string; email: string; mobile: string | null; notify_sms: boolean; notify_push: boolean; notify_email: boolean }[]>(
        sb.from('profiles').select('name, email, mobile, notify_sms, notify_push, notify_email').eq('id', me)
      )
      const p = rows[0]
      if (!p) throw new Error('not signed in')
      return { name: p.name, email: p.email, mobile: p.mobile ?? '', notify: { sms: p.notify_sms, push: p.notify_push, email: p.notify_email } }
    },
    async saveMyDetails(change) {
      const me = await uid()
      if (!me) throw new Error('not signed in')
      // Only the columns that changed (MyDetailsChange).
      const row: Record<string, string | boolean | null> = {}
      if (change.name !== undefined) {
        const name = change.name.trim()
        if (!name) throw new Error('name required')
        row.name = name
      }
      if (change.mobile !== undefined) {
        const mobile = normalizeMobile(change.mobile)
        if (!mobile.ok) throw new Error('mobile number not valid')
        row.mobile = mobile.value
      }
      for (const c of ['sms', 'push', 'email'] as const) if (change.notify?.[c] !== undefined) row[`notify_${c}`] = !!change.notify[c]
      if (Object.keys(row).length === 0) return
      const { error } = await sb.from('profiles').update(row).eq('id', me)
      if (error) throw new Error(error.message)
      bump()
    },
    async listMyNotifications(): Promise<NotificationRecord[]> {
      const me = await uid()
      if (!me) return []
      const rows = await select<
        {
          id: string
          user_id: string
          event: string
          body: string
          channels: { channel: 'sms' | 'push' | 'email'; status?: string; delivered?: boolean }[] | null
          created_at: string
          read: boolean
        }[]
      >(sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(100))
      return rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        event: r.event,
        body: r.body,
        // The notify Edge Function writes {channel, status}; normalize to
        // the delivered boolean the UI renders.
        channels: (r.channels ?? []).map((c) => ({
          channel: c.channel,
          delivered: c.delivered ?? c.status === 'sent',
        })),
        at: r.created_at,
        read: r.read,
      }))
    },
    async markNotificationsRead() {
      const me = await uid()
      if (!me) return
      await sb.from('notifications').update({ read: true }).eq('user_id', me).eq('read', false)
      bump()
    },
    async unreadCount() {
      const me = await uid()
      if (!me) return 0
      // A failed count is an error, like every other read, not "0 unread"
      // (review of 2027-01-02: a count started offline showed as a live 0).
      const { count, error } = await sb
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', me)
        .eq('read', false)
      if (error) throw new Error(error.message)
      return count ?? 0
    },

    // ------------------------------------------------------- daycare
    async getApplicant(entryId): Promise<Applicant> {
      // Definer function (00013): only for a child on the caller's own list.
      const rows = await rpc<
        {
          entry_id: string; child_name: string; dob: string; desired_start_date: string
          age_group_now: AgeGroup; age_group_needed: AgeGroup
          criteria_sibling: boolean; criteria_indigenous: boolean; criteria_staff_child: boolean; criteria_neighbourhood: boolean
          form_data: Record<string, string | boolean> | null; date_added: string
        }[]
      >('daycare_applicant', { p_entry: entryId })
      const r = rows[0]
      if (!r) throw new Error('not on your waitlist')
      return {
        entryId: r.entry_id,
        childName: r.child_name,
        dob: r.dob,
        desiredStartDate: r.desired_start_date,
        ageGroupNow: r.age_group_now,
        ageGroupNeeded: r.age_group_needed,
        criteria: {
          sibling: r.criteria_sibling,
          indigenous: r.criteria_indigenous,
          staffChild: r.criteria_staff_child,
          neighbourhood: r.criteria_neighbourhood,
        },
        formData: r.form_data ?? {},
        dateAdded: r.date_added,
      }
    },
    async getDaycareWaitlist(daycareId): Promise<DaycareWaitlist> {
      const [rows, notes, spotRows, openOfferRows, exits] = await Promise.all([
        rpc<
          {
            entry_id: string; child_name: string; age_group: AgeGroup; tier_label: string; date_added: string
            flagged: boolean; has_open_offer: boolean; list_position: number; passed_over: boolean; next_eligible: boolean
            tier_index: number; group_needed: AgeGroup
          }[]
        >('daycare_waitlist', { p_daycare: daycareId }),
        rpc<{ entry_id: string; body: string }[]>('daycare_entry_notes', { p_daycare: daycareId }),
        // Per age group, from app.group_counts() (00014).
        rpc<{ grp: AgeGroup; capacity: number; open_spots: number; waiting: number }[]>('daycare_group_spots', { p_daycare: daycareId }),
        // Staff read their own daycare's offers (offers_select_daycare).
        select<{ waitlist_entry_id: string; expires_at: string }[]>(
          sb.from('offers').select('waitlist_entry_id, expires_at').eq('daycare_id', daycareId).eq('status', 'open')
        ),
        // Their own offers' outcomes, last 30 days (00016).
        rpc<{ child_name: string; kind: RecentExit['kind']; at: string }[]>('daycare_recent_exits', { p_daycare: daycareId }),
      ])
      const groups = { infant: { capacity: 0, openSpots: 0, waiting: 0 }, toddler: { capacity: 0, openSpots: 0, waiting: 0 }, preschool: { capacity: 0, openSpots: 0, waiting: 0 } }
      for (const r of spotRows) groups[r.grp] = { capacity: r.capacity, openSpots: r.open_spots, waiting: r.waiting }
      const openOffers = openOfferRows.length
      const expiresAt = new Map(openOfferRows.map((o) => [o.waitlist_entry_id, o.expires_at]))
      return {
        rows: rows.map((r) => ({
          entryId: r.entry_id,
          childName: r.child_name,
          ageGroup: r.age_group,
          tierLabel: r.tier_label ?? '',
          tierIndex: r.tier_index,
          dateAdded: r.date_added,
          flagged: r.flagged,
          hasOpenOffer: r.has_open_offer,
          offerExpiresAt: expiresAt.get(r.entry_id) ?? null,
          passedOver: r.passed_over,
          groupNeeded: r.group_needed,
          nextEligible: r.next_eligible,
          notes: notes.filter((n) => n.entry_id === r.entry_id).map((n) => n.body),
        })),
        recentExits: exits.map((x) => ({ childName: x.child_name, kind: x.kind, at: x.at })),
        openSpots: groups.infant.openSpots + groups.toddler.openSpots + groups.preschool.openSpots,
        openOffers,
        groups,
      }
    },
    async makeOffer(entryId) {
      await rpc('make_offer', { p_entry: entryId })
      bump()
    },
    async markIneligible(entryId, reason) {
      await rpc('mark_ineligible', { p_entry: entryId, p_reason: reason })
      bump()
    },
    async moveEntry(_daycareId, entryId, direction) {
      await rpc('move_entry', { p_entry: entryId, p_direction: direction })
      bump()
    },
    async setEntryFlag(entryId, flagged) {
      await rpc('set_entry_flag', { p_entry: entryId, p_flagged: flagged })
      bump()
    },
    async addEntryNote(entryId, body) {
      await rpc('add_entry_note', { p_entry: entryId, p_body: body })
      bump()
    },
    async getTiers(daycareId): Promise<Tier[]> {
      const rows = await select<{ id: string; kind: Tier['kind']; label: string; description: string }[]>(
        sb.from('daycare_tiers').select('*').eq('daycare_id', daycareId).order('sort_order')
      )
      return rows.map((r) => ({ id: r.id, kind: r.kind, label: r.label, description: r.description }))
    },
    async saveTiers(daycareId, tiers, basedOn) {
      const ids = await rpc<string[]>('set_daycare_tiers', { p_daycare: daycareId, p_tiers: tiers, p_based_on: basedOn })
      bump()
      return ids ?? []
    },

    // -------------------------------------------------------- funder
    async funderOverview(): Promise<FunderOverview> {
      const o = await rpc<{
        totalCapacity: number
        totalEnrolled: number
        perDaycare: { daycareId: string; name: string; capacity: number; enrolled: number; waitlist: string }[]
        waitlistByAgeGroup: Partial<Record<AgeGroup, string>> | null
        indigenousEnrolledDisclosed: string
        childrenWaiting: string | null
        asOf: string
      }>('funder_overview')
      return {
        totalCapacity: Number(o.totalCapacity),
        totalEnrolled: Number(o.totalEnrolled),
        perDaycare: o.perDaycare ?? [],
        waitlistByAgeGroup: {
          infant: o.waitlistByAgeGroup?.infant ?? '0',
          toddler: o.waitlistByAgeGroup?.toddler ?? '0',
          preschool: o.waitlistByAgeGroup?.preschool ?? '0',
        },
        indigenousEnrolledDisclosed: o.indigenousEnrolledDisclosed,
        childrenWaiting: o.childrenWaiting,
        asOf: o.asOf,
      }
    },
    async listFlaggedParents() {
      const rows = await select<{ name: string; email: string; mobile: string | null; willing_to_start_daycare: string }[]>(
        sb.from('profiles').select('name, email, mobile, willing_to_start_daycare').not('willing_to_start_daycare', 'is', null)
      )
      return rows.map((r) => ({
        name: r.name,
        email: r.email,
        mobile: r.mobile ?? undefined,
        flaggedAt: r.willing_to_start_daycare,
      }))
    },
    async sendBroadcast(body) {
      const n = await rpc<number>('send_broadcast', { p_body: body })
      bump()
      return n
    },
    async listBroadcasts() {
      const [rows, recipients] = await Promise.all([
        select<{ id: string; body: string; created_at: string }[]>(
          sb.from('broadcast_messages').select('id, body, created_at').order('created_at', { ascending: false })
        ),
        // RLS: the funder who sent it (or IT) reads its recipient snapshot.
        select<{ broadcast_id: string }[]>(sb.from('broadcast_recipients').select('broadcast_id')),
      ])
      return rows.map((r) => ({
        body: r.body,
        at: r.created_at,
        recipients: recipients.filter((x) => x.broadcast_id === r.id).length,
      }))
    },

    // ------------------------------------------------------ IT admin
    async updateSettings(patch) {
      const { error } = await sb
        .from('settings')
        .update({
          ...(patch.offerWindowDays !== undefined && { offer_window_days: patch.offerWindowDays }),
          ...(patch.holdingFeeAnnual !== undefined && { holding_fee_annual: patch.holdingFeeAnnual }),
          ...(patch.graceDays !== undefined && { grace_days: patch.graceDays }),
        })
        .eq('id', true)
      if (error) throw new Error(error.message)
      bump()
    },
    async saveFormSchema(fields, basedOn) {
      // The version after the one the fields were built on: the database
      // refuses any other (00054), so a save built on an older version
      // changes nothing instead of replacing a newer one.
      const { error } = await sb.from('form_schemas').insert({ version: basedOn + 1, fields })
      if (error) throw new Error(error.message)
      bump()
    },
    async listUsers() {
      const [profiles, grants, names] = await Promise.all([
        select<{ id: string; name: string; email: string; mobile: string | null }[]>(
          sb.from('profiles').select('id, name, email, mobile')
        ),
        select<{ user_id: string; role: SessionGrant['role']; daycare_id: string | null }[]>(
          sb.from('role_grants').select('user_id, role, daycare_id')
        ),
        daycareNames(),
      ])
      return profiles.map((p) => ({
        id: p.id,
        name: p.name,
        email: p.email,
        mobile: p.mobile ?? undefined,
        grants: grants
          .filter((g) => g.user_id === p.id)
          .map((g) => ({
            role: g.role,
            daycareId: g.daycare_id ?? undefined,
            daycareName: g.daycare_id ? names.get(g.daycare_id) : undefined,
          })),
      }))
    },
    async saveDaycare(id, profile, basedOn) {
      const daycareId = await rpc<string>('save_daycare', { p_id: id, p_profile: profile, p_based_on: basedOn })
      bump()
      return daycareId
    },
    async saveTemplate(id, draft, basedOn) {
      const templateId = await rpc<string>('save_template', { p_id: id, p_template: draft, p_based_on: basedOn })
      bump()
      return templateId
    },
    async removeTemplate(id) {
      await rpc('remove_template', { p_id: id })
      bump()
    },
    async grantRole(userId, role, daycareId) {
      await rpc('grant_role', { p_user: userId, p_role: role, p_daycare: daycareId })
      bump()
    },
    async revokeRole(userId, role, daycareId) {
      await rpc('revoke_role', { p_user: userId, p_role: role, p_daycare: daycareId })
      bump()
    },
    async auditLog(filter, offset, limit) {
      return rpc<AuditPage>('audit_search', { p_filter: filter, p_offset: offset, p_limit: limit })
    },
    async exportAuditLog(filter) {
      const rows = await rpc<AuditRow[]>('audit_export', { p_filter: filter })
      bump()
      return rows
    },
  }
}

