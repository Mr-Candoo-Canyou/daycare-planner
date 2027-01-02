// Ranked-choice waitlist engine — SPEC.md §4.2.2–4.2.7.
// Pure functions over the DB value; all mutation goes through here so the
// inter-daycare rules (cascade on acceptance, holding fees, concurrent
// offers) live in one tested place, independent of the storage backend.

import { AGE_GROUPS, PER_DAYCARE_CRITERIA, TIER_KINDS, criteriaAt } from './types'
import { channelsFor } from '../../supabase/functions/_shared/channels.ts'
import type {
  AgeGroup,
  AuditEntry,
  Channel,
  Child,
  CriteriaAt,
  DB,
  Daycare,
  GroupStatus,
  HoldingFeeRecord,
  Offer,
  PriorityCriteria,
  Role,
  Tier,
  User,
  WaitlistEntry,
} from './types'

let idCounter = 0
export function newId(prefix: string): string {
  idCounter += 1
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`
}

const DAY_MS = 24 * 60 * 60 * 1000

// Age group is derived, never stored (§4.2.7): infant < 18 months,
// toddler 18–35 months, preschool 36+ months. Whole months are counted the
// way PostgreSQL's age() counts them (a month isn't complete until the
// day-of-month is reached), on calendar dates, so app.age_group() in SQL
// agrees. `atIso` is a date ("2027-02-01") or a moment, which counts as its
// date in Iqaluit, like app.today() (00025); a moment's UTC date would be
// tomorrow already on Iqaluit evenings.
export function ageGroupFor(dobIso: string, atIso: string): AgeGroup {
  const dob = new Date(dobIso)
  const at = new Date(atIso.length > 10 ? iqaluitDate(atIso) : atIso)
  let months =
    (at.getUTCFullYear() - dob.getUTCFullYear()) * 12 + (at.getUTCMonth() - dob.getUTCMonth())
  if (at.getUTCDate() < dob.getUTCDate()) months -= 1
  if (months < 18) return 'infant'
  if (months < 36) return 'toddler'
  return 'preschool'
}

// The platform's "today" is the date in Iqaluit (SPEC §4.2.3 runs the
// clock in America/Iqaluit), whatever the device's or server's time zone.
// SQL twin: app.today().
const iqaluitDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Iqaluit',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
export function iqaluitDate(nowIso: string): string {
  const parts = Object.fromEntries(iqaluitDay.formatToParts(new Date(nowIso)).map((p) => [p.type, p.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

// An offer's deadline as people read it, on Iqaluit's clock: "Wed 30 Dec
// at 7:08 p.m." For notification text, which both backends build, so it is
// spelled out by hand rather than left to a locale (ICU's en-GB writes
// "Sept"; Postgres writes "Sep"). SQL twin: app.offer_deadline_text() (00023).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const deadlineParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Iqaluit',
  weekday: 'short',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})
export function offerDeadlineText(iso: string): string {
  const p = Object.fromEntries(deadlineParts.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return `${p.weekday} ${p.day} ${MONTHS[Number(p.month) - 1]} at ${p.hour}:${p.minute} ${p.dayPeriod === 'AM' ? 'a.m.' : 'p.m.'}`
}

// The age group a child needs a spot in (§4.2.7): their age group on their
// desired start date, or today once that date has passed. Used for every
// child in the availability counts (enrolled, offered and waiting) so a
// spot offered in one group is the spot the child fills on acceptance.
// SQL twin: app.age_group_needed().
export function ageGroupNeeded(child: Pick<Child, 'dob' | 'desiredStartDate'>, nowIso: string): AgeGroup {
  const today = iqaluitDate(nowIso)
  const at = child.desiredStartDate && child.desiredStartDate > today ? child.desiredStartDate : today
  return ageGroupFor(child.dob, at)
}

export function childById(db: DB, childId: string): Child {
  const c = db.children.find((c) => c.id === childId)
  if (!c) throw new Error(`unknown child ${childId}`)
  return c
}

export function daycareById(db: DB, daycareId: string): Daycare {
  const d = db.daycares.find((d) => d.id === daycareId)
  if (!d) throw new Error(`unknown daycare ${daycareId}`)
  return d
}

// Replace a daycare's priority rules (SPEC §4.3) with a list built on the
// one whose tier ids, in order, are `basedOn`. Every save gives the tiers new
// ids, so a list built before another save (another admin's, or this
// account's on another device) is refused instead of saved over it, and
// nothing changes (2027-01-02). Returns the new ids, for an Undo to name.
// Same as set_daycare_tiers (00053).
export const TIERS_CHANGED = 'priority rules changed since this list was loaded'
export function replaceTiers(db: DB, daycareId: string, tiers: Omit<Tier, 'id'>[], basedOn: string[]): string[] {
  const d = daycareById(db, daycareId)
  if (tiers.length < 1) throw new Error('at least one tier is required')
  const current = d.tiers.map((x) => x.id)
  if (current.length !== basedOn.length || current.some((id, i) => id !== basedOn[i])) throw new Error(TIERS_CHANGED)
  d.tiers = tiers.map(({ kind, label, description }) => ({ id: newId('t'), kind, label, description: description ?? '' }))
  return d.tiers.map((x) => x.id)
}

// Sibling, staff and neighbourhood answers count only at the daycare they
// were given for (W-1); community membership counts everywhere.
function tierMatches(tier: Tier, at: CriteriaAt): boolean {
  switch (tier.kind) {
    case 'sibling':
      return at.sibling
    case 'indigenous':
      return at.indigenous
    case 'staff_child':
      return at.staffChild
    case 'neighbourhood':
      return at.neighbourhood
    case 'general':
      return true
  }
}

// First matching tier in the daycare's configured order wins; a 'general'
// tier acts as the catch-all. Children matching no tier sort after all tiers.
// SQL twin: app.tier_index() (00049).
export function tierIndexFor(daycare: Daycare, child: Child): number {
  const at = criteriaAt(child.criteria, daycare.id)
  const i = daycare.tiers.findIndex((t) => tierMatches(t, at))
  return i === -1 ? daycare.tiers.length : i
}

// The per-daycare answers after a family answers for `daycareIds`: those
// daycares take the new answers, every other daycare keeps what it had.
// Answers for daycares outside `daycareIds` are ignored. SQL twin:
// app.save_priority_answers() (00049).
export function withAnswers(old: PriorityCriteria, input: PriorityCriteria, daycareIds: string[]): PriorityCriteria {
  const out: PriorityCriteria = { indigenous: !!old.indigenous }
  for (const k of PER_DAYCARE_CRITERIA) {
    const kept = (old[k] ?? []).filter((id) => !daycareIds.includes(id))
    const given = (input[k] ?? []).filter((id) => daycareIds.includes(id))
    out[k] = [...new Set([...kept, ...given])]
  }
  return out
}

// Demo data saved before 2027-01-01 has one yes/no for each of the three:
// a yes becomes every daycare the child has a place at, so nobody's order
// changes (the SQL migration 00049 does the same). Returns how many
// children changed.
export function upgradeCriteria(db: DB): number {
  let n = 0
  for (const child of db.children) {
    const c = child.criteria as Record<string, unknown>
    if (!PER_DAYCARE_CRITERIA.some((k) => typeof c[k] === 'boolean')) continue
    const daycares = [...new Set(db.entries.filter((e) => e.childId === child.id).map((e) => e.daycareId))]
    const next: PriorityCriteria = { indigenous: !!c.indigenous }
    for (const k of PER_DAYCARE_CRITERIA) next[k] = c[k] === true ? [...daycares] : Array.isArray(c[k]) ? (c[k] as string[]) : []
    child.criteria = next
    n += 1
  }
  return n
}

// Ordered active waitlist for one daycare: by tier, then admin manual order
// (when set), then date added (§4.3).
export function orderedWaitlist(db: DB, daycareId: string): WaitlistEntry[] {
  const daycare = daycareById(db, daycareId)
  const entries = db.entries.filter(
    (e) => e.daycareId === daycareId && e.status === 'active'
  )
  return [...entries].sort((a, b) => {
    const ta = tierIndexFor(daycare, childById(db, a.childId))
    const tb = tierIndexFor(daycare, childById(db, b.childId))
    if (ta !== tb) return ta - tb
    const ma = a.manualOrder ?? Number.POSITIVE_INFINITY
    const mb = b.manualOrder ?? Number.POSITIVE_INFINITY
    if (ma !== mb) return ma - mb
    return a.dateAdded.localeCompare(b.dateAdded)
  })
}

export function positionOf(db: DB, daycareId: string, childId: string): number | null {
  const i = orderedWaitlist(db, daycareId).findIndex((e) => e.childId === childId)
  return i === -1 ? null : i + 1
}

export function activeEnrolment(db: DB, childId: string) {
  return db.enrolments.find((e) => e.childId === childId && e.status === 'active') ?? null
}

export function enrolledCount(db: DB, daycareId: string, group?: AgeGroup, nowIso?: string): number {
  const now = nowIso ?? new Date().toISOString()
  return db.enrolments.filter(
    (e) =>
      e.daycareId === daycareId &&
      e.status === 'active' &&
      (!group || ageGroupFor(childById(db, e.childId).dob, now) === group)
  ).length
}

export function openSpots(db: DB, daycareId: string, nowIso?: string): number {
  const d = daycareById(db, daycareId)
  const cap = d.capacity.infant + d.capacity.toddler + d.capacity.preschool
  const pendingOffers = db.offers.filter(
    (o) => o.daycareId === daycareId && o.status === 'open'
  ).length
  return Math.max(0, cap - enrolledCount(db, daycareId, undefined, nowIso) - pendingOffers)
}

// ------------------------------------------------- availability by group

// Availability is derived, never set (Will, 2026-12-11; SPEC §4.1): every
// daycare always accepts applications, and each age group's status follows
// its open spots. SQL twin: app.group_counts() + app.group_status() in
// 00007_automatic_availability.sql — keep the two in step.

export interface GroupCounts {
  capacity: number
  // capacity − children enrolled in the group − open offers to children in it
  openSpots: number
  // active entries for children in the group, minus those already holding an
  // open offer here or enrolled here (the same children nextEligible skips).
  // A child passed over after an unanswered offer still counts: they keep
  // their place, and the pass-over lasts for one offer only.
  waiting: number
}

export function groupCounts(db: DB, daycareId: string, nowIso: string): Record<AgeGroup, GroupCounts> {
  const d = daycareById(db, daycareId)
  const groupOf = (childId: string) => ageGroupNeeded(childById(db, childId), nowIso)
  const out = {} as Record<AgeGroup, GroupCounts>
  for (const g of AGE_GROUPS) out[g] = { capacity: d.capacity[g], openSpots: 0, waiting: 0 }

  const taken: Record<AgeGroup, number> = { infant: 0, toddler: 0, preschool: 0 }
  for (const e of db.enrolments) {
    if (e.daycareId === daycareId && e.status === 'active') taken[groupOf(e.childId)] += 1
  }
  for (const o of db.offers) {
    if (o.daycareId === daycareId && o.status === 'open') taken[groupOf(o.childId)] += 1
  }
  for (const e of db.entries) {
    if (e.daycareId !== daycareId || e.status !== 'active') continue
    if (db.offers.some((o) => o.waitlistEntryId === e.id && o.status === 'open')) continue
    if (activeEnrolment(db, e.childId)?.daycareId === daycareId) continue
    out[groupOf(e.childId)].waiting += 1
  }
  for (const g of AGE_GROUPS) out[g].openSpots = Math.max(0, out[g].capacity - taken[g])
  return out
}

// Open spots per age group — shared with age-group-aware offers (persona
// review #5).
export function openSpotsByGroup(db: DB, daycareId: string, nowIso: string): Record<AgeGroup, number> {
  const c = groupCounts(db, daycareId, nowIso)
  return { infant: c.infant.openSpots, toddler: c.toddler.openSpots, preschool: c.preschool.openSpots }
}

// "open" only when a new family could actually get a spot: more open spots
// than children already waiting for that group.
export function groupStatus(c: GroupCounts): GroupStatus {
  if (c.capacity === 0) return 'not_offered'
  if (c.openSpots > c.waiting) return 'open'
  return 'waitlist'
}

// What the public sees: a status per age group, never the counts behind it.
export function availabilityByGroup(db: DB, daycareId: string, nowIso: string): Record<AgeGroup, GroupStatus> {
  const c = groupCounts(db, daycareId, nowIso)
  return { infant: groupStatus(c.infant), toddler: groupStatus(c.toddler), preschool: groupStatus(c.preschool) }
}

// Offers on this waitlist place that expired unanswered. Counted per place,
// not per child (Will, 2026-12-17). SQL twin: app.missed_offers().
export function missedOffers(db: DB, entryId: string): number {
  return db.offers.filter((o) => o.waitlistEntryId === entryId && o.status === 'expired').length
}

// Next eligible child for an offer: first active entry without an open offer
// whose child is not already enrolled at this daycare (§4.3).
// A child whose offer from this daycare just expired unanswered is passed
// over for the daycare's next offer (Will, 2026-12-17), keeping their place.
// If nobody else is eligible, the spot goes to them again rather than stay
// empty, and that counts as their second offer.
// SQL twin: app.next_eligible_entry() in 00008_decline_and_expiry.sql.
//
// With `group`, only children who need that age group (on their desired
// start date, §4.2.7) count: a spot in one room goes to the next child for
// that room (persona review #5). SQL twin: app.next_eligible_entry(), with
// the age group as a second argument (00014).
export function nextEligible(db: DB, daycareId: string, group?: AgeGroup, nowIso: string = new Date().toISOString()): WaitlistEntry | null {
  let passedOver: WaitlistEntry | null = null
  for (const e of orderedWaitlist(db, daycareId)) {
    if (group && ageGroupNeeded(childById(db, e.childId), nowIso) !== group) continue
    const hasOpenOffer = db.offers.some(
      (o) => o.waitlistEntryId === e.id && o.status === 'open'
    )
    if (hasOpenOffer) continue
    const enr = activeEnrolment(db, e.childId)
    if (enr && enr.daycareId === daycareId) continue
    if (e.skipNextOffer) {
      passedOver ??= e
      continue
    }
    return e
  }
  return passedOver
}

// ---------------------------------------------------------------- audit

export function audit(db: DB, actor: string, action: string, detail: string, atIso: string): void {
  db.audit.unshift({ id: newId('aud'), actor, action, detail, at: atIso })
}

// --------------------------------------------------------- notifications

// Simulated multi-channel dispatch, priority SMS → push → email (§4.2.3).
// The local adapter records the attempt per channel; the Supabase adapter
// would call Twilio / FCM from an Edge Function here.
// Channels follow the person's choice, except that a spot offer and its
// deadline reminder go to every channel they have (§4.2.3): the rule the
// notify Edge Function uses, from the same file.
export function notify(db: DB, user: User, event: string, body: string, atIso: string): void {
  const to = channelsFor(event, user.notificationPrefs, !!user.mobile)
  const channels: { channel: Channel; delivered: boolean }[] = [
    { channel: 'sms', delivered: to.sms },
    { channel: 'push', delivered: to.push },
    { channel: 'email', delivered: to.email },
  ]
  db.notifications.unshift({
    id: newId('ntf'),
    userId: user.id,
    event,
    body,
    channels,
    at: atIso,
    read: false,
  })
}

function notifyParentOfChild(db: DB, childId: string, event: string, body: string, atIso: string) {
  const child = childById(db, childId)
  const parent = db.users.find((u) => u.id === child.parentUserId)
  if (parent) notify(db, parent, event, body, atIso)
}

// Daycare admins hear about their own offers' outcomes and new families on
// their list (persona review #7; Will, 2026-12-21). Bodies carry no names,
// as for parents. Only a decline and a second unanswered offer are named as
// reasons a child left; acceptance elsewhere, withdrawal and fee lapse stay
// "the list advancing" (§4.2.3, §5). SQL twins: the triggers in 00016.
export const DAYCARE_NOTICE = {
  accepted: 'A family accepted your offer. Sign in for details.',
  declined: 'A family declined your offer, so their child is off your waitlist. Sign in for details.',
  missedFirst: 'An offer you made expired without an answer. The child keeps their place, and your next offer for their age group passes them over.',
  missedSecond: 'An offer you made expired without an answer for the second time, so the child is off your waitlist.',
  joined: 'A new family joined your waitlist.',
} as const

export function notifyDaycareAdmins(db: DB, daycareId: string, event: string, body: string, atIso: string) {
  for (const u of db.users) {
    if (u.grants.some((g) => g.role === 'daycare_admin' && g.daycareId === daycareId)) notify(db, u, event, body, atIso)
  }
}

export interface RecentExit {
  childId: string
  kind: 'accepted' | 'declined' | 'unanswered'
  at: string
}

// What the daycare's own offers led to in the last 30 days, for its
// waitlist page: accepted, declined (the child left), or a second
// unanswered offer on one place (the child left). Nothing else that takes
// a child off the list is shown (§5). SQL twin: daycare_recent_exits().
export function recentExits(db: DB, daycareId: string, nowIso: string, days = 30): RecentExit[] {
  const since = new Date(nowIso).getTime() - days * DAY_MS
  const out: RecentExit[] = []
  for (const o of db.offers) {
    if (o.daycareId !== daycareId || !o.respondedAt || new Date(o.respondedAt).getTime() <= since) continue
    if (o.status === 'accepted' || o.status === 'declined') out.push({ childId: o.childId, kind: o.status, at: o.respondedAt })
  }
  for (const e of db.entries) {
    if (e.daycareId !== daycareId || e.status !== 'released') continue
    const expired = db.offers.filter((o) => o.waitlistEntryId === e.id && o.status === 'expired')
    if (expired.length < 2) continue
    const last = expired.map((o) => o.expiresAt).sort().at(-1)!
    if (new Date(last).getTime() > since) out.push({ childId: e.childId, kind: 'unanswered', at: last })
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

// ---------------------------------------------------------------- offers

export function makeOffer(db: DB, entryId: string, actor: string, nowIso: string): Offer {
  const entry = db.entries.find((e) => e.id === entryId)
  if (!entry || entry.status !== 'active') throw new Error('entry not active')
  if (db.offers.some((o) => o.waitlistEntryId === entryId && o.status === 'open'))
    throw new Error('entry already has an open offer')
  const expiresAt = new Date(
    new Date(nowIso).getTime() + db.settings.offerWindowDays * DAY_MS
  ).toISOString()
  const offer: Offer = {
    id: newId('off'),
    waitlistEntryId: entry.id,
    childId: entry.childId,
    daycareId: entry.daycareId,
    createdAt: nowIso,
    expiresAt,
    status: 'open',
  }
  db.offers.unshift(offer)
  // This is the daycare's next offer in this child's age group, the one that
  // refills a spot a passed-over child of that group missed, so they're back
  // in their usual place (Will, 2026-12-18). Offers are per age group since
  // persona review #5; an offer in another room leaves them passed over.
  const group = ageGroupNeeded(childById(db, entry.childId), nowIso)
  for (const e of db.entries) {
    if (e.daycareId === entry.daycareId && e.skipNextOffer && ageGroupNeeded(childById(db, e.childId), nowIso) === group) {
      e.skipNextOffer = false
    }
  }
  const daycare = daycareById(db, entry.daycareId)
  // Audit details reference IDs, never child names — IT admins read this
  // log but hold no child-level access (SPEC §3; persona review #2).
  audit(db, actor, 'offer.created', `Offer created for child ${entry.childId} at ${daycare.name}`, nowIso)
  // Notification bodies are pushed over SMS/lock screens: no child or
  // daycare names — details live in the app (persona review #3).
  // The deadline ends in "a.m." or "p.m.", which ends the sentence too.
  const respondBy = `You have a daycare offer waiting. Sign in to respond by ${offerDeadlineText(expiresAt)}`
  notifyParentOfChild(
    db,
    entry.childId,
    'offer',
    missedOffers(db, entry.id) > 0 ? `${respondBy} ${LAST_CHANCE_NOTICE}` : respondBy,
    nowIso
  )
  return offer
}

// Notification copy shared with the SQL functions (00008); keep in step.
const LAST_CHANCE_NOTICE =
  'An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist.'
const MISSED_FIRST_NOTICE =
  'A daycare offer expired without an answer. Your child keeps their place on that waitlist. Sign in for details.'
const MISSED_SECOND_NOTICE =
  'Another offer from the same daycare expired without an answer, so your child is off that daycare’s waitlist. Your other waitlists are unchanged.'

// An application closes once the child has no list left and no spot (§4.2.6).
function closeIfNoListsLeft(db: DB, applicationId: string): void {
  const application = db.applications.find((a) => a.id === applicationId)
  if (!application) return
  const anyActive = db.entries.some((e) => e.applicationId === applicationId && e.status === 'active')
  if (!anyActive && !activeEnrolment(db, application.childId)) application.status = 'withdrawn'
}

function releaseEntry(db: DB, entry: WaitlistEntry): void {
  entry.status = 'released'
  // Cancel any open offer on a released entry; the daycare just sees its
  // list advance, no reason attached (§5 Data Minimization).
  for (const o of db.offers) {
    if (o.waitlistEntryId === entry.id && o.status === 'open') o.status = 'superseded'
  }
}

export interface AcceptResult {
  enrolledDaycareId: string
  releasedBelow: number
  retainedAbove: number
  holdingFeeCharged: boolean
}

// Accept an offer (§4.2.3–4.2.5). retainedEntryIds selects which
// higher-ranked waitlists to keep (holding fee applies when non-empty).
export function acceptOffer(
  db: DB,
  offerId: string,
  retainedEntryIds: string[],
  actor: string,
  nowIso: string
): AcceptResult {
  const offer = db.offers.find((o) => o.id === offerId)
  if (!offer || offer.status !== 'open') throw new Error('offer not open')
  if (new Date(offer.expiresAt) < new Date(nowIso)) throw new Error('offer expired')
  const accepted = db.entries.find((e) => e.id === offer.waitlistEntryId)
  if (!accepted) throw new Error('missing entry')
  const application = db.applications.find((a) => a.id === accepted.applicationId)
  if (!application) throw new Error('missing application')

  offer.status = 'accepted'
  offer.respondedAt = nowIso
  notifyDaycareAdmins(db, offer.daycareId, 'daycare_offer_accepted', DAYCARE_NOTICE.accepted, nowIso)

  // Seamless transition (§4.2.4): end any current enrolment at a lower-ranked daycare.
  const prev = activeEnrolment(db, accepted.childId)
  if (prev) prev.status = 'ended'
  db.enrolments.push({
    id: newId('enr'),
    childId: accepted.childId,
    daycareId: accepted.daycareId,
    startDate: nowIso,
    status: 'active',
  })
  // The accepted entry leaves the waitlist.
  accepted.status = 'released'

  const siblings = db.entries.filter(
    (e) =>
      e.applicationId === application.id && e.id !== accepted.id && e.status === 'active'
  )
  let releasedBelow = 0
  let retainedAbove = 0
  for (const e of siblings) {
    if (e.rank > accepted.rank) {
      releaseEntry(db, e)
      releasedBelow += 1
    } else if (retainedEntryIds.includes(e.id)) {
      retainedAbove += 1
    } else {
      releaseEntry(db, e)
    }
  }

  // Holding fee covers all retained higher-ranked lists, per child per year
  // (§4.2.4). One record per child: a year still running is reused at no
  // charge; one that has ended (in its grace period, or not yet swept)
  // starts a new paid year from now in place, so the sweep can't later lapse
  // it and release the places kept here. SQL twin: accept_offer (00033).
  let holdingFeeCharged = false
  const retained = siblings.filter((e) => e.rank < accepted.rank && retainedEntryIds.includes(e.id))
  const existing = currentFeeRecord(db, accepted.childId)
  const running = !!existing && existing.status === 'paid' && new Date(existing.termEnd) > new Date(nowIso)
  if (retained.length > 0) {
    if (existing && running) {
      existing.retainedEntryIds = retained.map((e) => e.id)
    } else if (existing) {
      existing.status = 'paid'
      existing.termStart = nowIso
      existing.termEnd = new Date(new Date(nowIso).getTime() + FEE_YEAR_MS).toISOString()
      existing.remindedAt = undefined
      existing.retainedEntryIds = retained.map((e) => e.id)
      holdingFeeCharged = true
    } else {
      db.holdingFees.push({
        id: newId('hf'),
        childId: accepted.childId,
        retainedEntryIds: retained.map((e) => e.id),
        status: 'paid',
        termStart: nowIso,
        termEnd: new Date(new Date(nowIso).getTime() + FEE_YEAR_MS).toISOString(),
      })
      holdingFeeCharged = true
    }
  } else if (existing) {
    existing.retainedEntryIds = []
  }

  application.status = 'enrolled'

  const daycare = daycareById(db, accepted.daycareId)
  audit(db, actor, 'offer.accepted', `Child ${accepted.childId} enrolled at ${daycare.name}`, nowIso)
  notifyParentOfChild(
    db,
    accepted.childId,
    'enrolment',
    'Enrolment confirmed — sign in for details.',
    nowIso
  )
  return {
    enrolledDaycareId: accepted.daycareId,
    releasedBelow,
    retainedAbove,
    holdingFeeCharged,
  }
}

// Declining takes the child off the offering daycare's list straight away,
// the same as leaving it: not restorable, and the application closes if it
// was the last list (Will, 2026-12-17). Other lists are untouched (§4.2.3).
// The daycare is told it was declined (Will, 2026-12-21; not built yet, see
// persona review #7 in NIGHTLY.md).
export function declineOffer(db: DB, offerId: string, actor: string, nowIso: string): void {
  const offer = db.offers.find((o) => o.id === offerId)
  if (!offer || offer.status !== 'open') throw new Error('offer not open')
  offer.status = 'declined'
  offer.respondedAt = nowIso
  notifyDaycareAdmins(db, offer.daycareId, 'daycare_offer_declined', DAYCARE_NOTICE.declined, nowIso)
  const entry = db.entries.find((e) => e.id === offer.waitlistEntryId)
  if (entry) {
    releaseEntry(db, entry)
    closeIfNoListsLeft(db, entry.applicationId)
  }
  const daycare = daycareById(db, offer.daycareId)
  audit(db, actor, 'offer.declined', `Child ${offer.childId} declined offer at ${daycare.name}; left that waitlist`, nowIso)
}

// Server-side expiry sweep (§7.3) — the local adapter runs it on every load.
// An unanswered offer passes the child over for the daycare's next offer but
// keeps their place; a second unanswered offer on the same place counts as a
// decline (Will, 2026-12-17). SQL twin: public.expire_offers().
export function expireOffers(db: DB, nowIso: string): number {
  let n = 0
  for (const o of db.offers) {
    if (o.status !== 'open' || new Date(o.expiresAt) >= new Date(nowIso)) continue
    o.status = 'expired'
    n += 1
    const entry = db.entries.find((e) => e.id === o.waitlistEntryId)
    if (!entry || entry.status !== 'active') {
      audit(db, 'system', 'offer.expired', `Offer ${o.id} expired unanswered`, nowIso)
    } else if (missedOffers(db, entry.id) >= 2) {
      releaseEntry(db, entry)
      closeIfNoListsLeft(db, entry.applicationId)
      audit(db, 'system', 'offer.expired', `Offer ${o.id} expired unanswered, the second on entry ${entry.id}; entry released`, nowIso)
      notifyParentOfChild(db, o.childId, 'offer_expired', MISSED_SECOND_NOTICE, nowIso)
      notifyDaycareAdmins(db, o.daycareId, 'daycare_offer_expired', DAYCARE_NOTICE.missedSecond, nowIso)
    } else {
      entry.skipNextOffer = true
      audit(db, 'system', 'offer.expired', `Offer ${o.id} expired unanswered; entry ${entry.id} passed over for the next offer`, nowIso)
      notifyParentOfChild(db, o.childId, 'offer_expired', MISSED_FIRST_NOTICE, nowIso)
      notifyDaycareAdmins(db, o.daycareId, 'daycare_offer_expired', DAYCARE_NOTICE.missedFirst, nowIso)
    }
  }
  return n
}

// Deadline reminder (§4.2.3: an expiring acceptance window is a critical
// event, like the offer itself). Once per offer: still open, less than 24
// hours left, and sent at least 24 hours ago, so a 1-day window gets none.
// Run after expireOffers(); the local adapter runs both on every load.
// SQL twin: public.remind_expiring_offers() (00032); keep the rule and the
// wording in step.
export function remindExpiringOffers(db: DB, nowIso: string): number {
  const now = new Date(nowIso).getTime()
  let n = 0
  for (const o of db.offers) {
    if (o.status !== 'open' || o.remindedAt) continue
    const left = new Date(o.expiresAt).getTime() - now
    if (left <= 0 || left > DAY_MS || now - new Date(o.createdAt).getTime() < DAY_MS) continue
    o.remindedAt = nowIso
    n += 1
    const body = `Reminder: you have less than a day to answer your daycare offer. Sign in to respond by ${offerDeadlineText(o.expiresAt)}`
    notifyParentOfChild(
      db,
      o.childId,
      'offer_reminder',
      missedOffers(db, o.waitlistEntryId) > 0 ? `${body} ${LAST_CHANCE_NOTICE}` : body,
      nowIso
    )
  }
  return n
}

// Age-out notice (§4.2.7, persona review #8). When a waitlisted child moves
// into an age group one of their daycares doesn't take, the place is kept
// and flagged on My family; this tells the family the first time, so they
// needn't open the app to find out. Only for a change of age group: a
// place at a daycare that already didn't take the group the child needed
// when it was added was the family's own choice ("Not offered" on that
// daycare's card). Once per place; one notice per child per run, no names.
// Run on load after the other sweeps. SQL twin: notify_age_outs() (00034).
export const AGE_OUT_NOTICE = {
  one: 'Your child has moved into an age group that a daycare on their list does not take. They keep their place on its waitlist, but it cannot offer them a spot at this age. Sign in for details, or to leave that list.',
  several: (n: number) =>
    `Your child has moved into an age group that ${n} daycares on their list do not take. They keep their places on those waitlists, but those daycares cannot offer them a spot at this age. Sign in for details, or to leave those lists.`,
} as const

export function notifyAgeOuts(db: DB, nowIso: string): number {
  const crossed = new Map<string, number>()
  for (const e of db.entries) {
    if (e.status !== 'active' || e.ageOutNoticeAt) continue
    const child = childById(db, e.childId)
    const { capacity } = daycareById(db, e.daycareId)
    if (capacity[ageGroupNeeded(child, nowIso)] > 0 || capacity[ageGroupNeeded(child, e.dateAdded)] === 0) continue
    e.ageOutNoticeAt = nowIso
    crossed.set(e.childId, (crossed.get(e.childId) ?? 0) + 1)
  }
  for (const [childId, n] of crossed) {
    notifyParentOfChild(db, childId, 'age_out', n === 1 ? AGE_OUT_NOTICE.one : AGE_OUT_NOTICE.several(n), nowIso)
  }
  return crossed.size
}

// ------------------------------------------------------------ withdrawal

// Withdraw from specific daycares, or everywhere when daycareIds is null (§4.2.6).
export function withdraw(
  db: DB,
  applicationId: string,
  daycareIds: string[] | null,
  actor: string,
  nowIso: string
): void {
  const application = db.applications.find((a) => a.id === applicationId)
  if (!application) throw new Error('missing application')
  const targets = db.entries.filter(
    (e) =>
      e.applicationId === applicationId &&
      e.status === 'active' &&
      (daycareIds === null || daycareIds.includes(e.daycareId))
  )
  for (const e of targets) releaseEntry(db, e)
  closeIfNoListsLeft(db, applicationId)
  audit(
    db,
    actor,
    'application.withdrawn',
    `Application ${applicationId}: withdrew from ${daycareIds ? daycareIds.length : 'all'} waitlist(s)`,
    nowIso
  )
}

// --------------------------------------------------- re-rank and re-apply

// Re-rank an open application (SPEC §4.2.1(5), persona review #4).
// `daycareIds` is the new order: every daycare the child is still waiting
// at, plus any new ones. Existing places keep their date added, so a new
// order never costs a place; a new daycare starts a place dated now.
// Leaving a list is withdraw(), with its own confirmation, so a place can't
// be dropped here by leaving it out. A daycare this application has already
// left can't come back in it: "rejoining means reapplying" (§4.2.4).
// A daycare added here comes with the family's priority answers for it
// (W-1); the answers for daycares already ranked don't change.
// SQL twin: public.rerank_application() (00015, the answers 00049).
export function rerankApplication(
  db: DB,
  applicationId: string,
  daycareIds: string[],
  actor: string,
  nowIso: string,
  answers: PriorityCriteria = {}
): void {
  const application = db.applications.find((a) => a.id === applicationId)
  if (!application || application.status !== 'pending') throw new Error('application not open')
  if (daycareIds.length === 0 || new Set(daycareIds).size !== daycareIds.length) throw new Error('rank each daycare once')
  const entries = db.entries.filter((e) => e.applicationId === applicationId)
  const active = entries.filter((e) => e.status === 'active')
  if (active.some((e) => !daycareIds.includes(e.daycareId))) throw new Error('every current waitlist must stay ranked')
  for (const id of daycareIds) {
    if (!db.daycares.some((d) => d.id === id)) throw new Error('unknown daycare')
    if (entries.some((e) => e.daycareId === id && e.status !== 'active')) throw new Error('this application has already left that waitlist')
    if (markedIneligible(db, application.childId, id)) throw new Error('that daycare marked this child ineligible')
  }
  const child = childById(db, application.childId)
  const newIds = daycareIds.filter((id) => !active.some((e) => e.daycareId === id))
  child.criteria = withAnswers(child.criteria, answers, newIds)
  let added = 0
  daycareIds.forEach((daycareId, i) => {
    const e = active.find((x) => x.daycareId === daycareId)
    if (e) e.rank = i + 1
    else {
      db.entries.push({ id: newId('we'), applicationId, childId: application.childId, daycareId, rank: i + 1, dateAdded: nowIso, status: 'active', notes: [] })
      notifyDaycareAdmins(db, daycareId, 'daycare_new_application', DAYCARE_NOTICE.joined, nowIso)
      added += 1
    }
  })
  // Places no longer on a list sort after the ranked ones.
  entries
    .filter((e) => e.status !== 'active')
    .sort((a, b) => a.rank - b.rank)
    .forEach((e, i) => (e.rank = daycareIds.length + i + 1))
  application.rankedDaycareIds = [...daycareIds]
  audit(db, actor, 'application.reranked', `Application ${applicationId}: ranked ${daycareIds.length} daycare(s), ${added} new`, nowIso)
}

// A daycare's "ineligible for our centre" (§4.3) outlasts the application
// it was made on: a new application or a re-rank can't add that daycare
// back (asked Will to confirm, NIGHTLY.md).
export function markedIneligible(db: DB, childId: string, daycareId: string): boolean {
  return db.entries.some((e) => e.childId === childId && e.daycareId === daycareId && e.status === 'ineligible')
}

export interface ReapplyInput {
  desiredStartDate: string
  criteria: PriorityCriteria
  formData: Record<string, string | boolean>
  rankedDaycareIds: string[]
  // Same for every retry of one submission (see replayedApplication).
  requestKey?: string
}

// A submission sent twice makes one application (SQL twin: 00041). The
// Apply page sends a request key, the same for every retry of one
// submission; the first call records it with the application it made. A
// later call by the same person with the same key makes nothing and gets
// that application's id back, as if it were the first. A key stands for
// one child only: reused for another (sameChild says no), it's refused.
export function replayedApplication(
  db: DB,
  userId: string,
  key: string | undefined,
  sameChild: (childId: string) => boolean
): string | null {
  if (!key) return null
  const seen = (db.applicationRequests ?? []).find((r) => r.userId === userId && r.key === key)
  if (!seen) return null
  const application = db.applications.find((a) => a.id === seen.applicationId)
  if (!application || !sameChild(application.childId)) throw new Error('request key already used')
  return application.id
}

export function recordRequest(db: DB, userId: string, key: string | undefined, applicationId: string): void {
  if (!key) return
  ;(db.applicationRequests ??= []).push({ userId, key, applicationId })
}

// The SQL's test for "the same child" on a new application: same parent,
// name (ignoring case and spaces around it) and date of birth.
export function sameNewChild(db: DB, userId: string, name: string, dob: string): (childId: string) => boolean {
  return (childId) => {
    const c = db.children.find((x) => x.id === childId)
    return !!c && c.parentUserId === userId && c.name.trim().toLowerCase() === name.trim().toLowerCase() && c.dob === dob
  }
}

// The parent's child with this name and date of birth (the test above) who
// already has an open application or a spot (W-3, 2027-01-01). A new
// application for them would make a second record on the same lists; the
// way to add daycares is the open application's ranking, and a child with a
// spot applies again only once it ends. SQL twin: submit_application (00050).
export function alreadyApplying(db: DB, userId: string, name: string, dob: string): 'open' | 'enrolled' | null {
  const same = sameNewChild(db, userId, name, dob)
  for (const c of db.children) {
    if (!same(c.id)) continue
    if (activeEnrolment(db, c.id)) return 'enrolled'
    if (db.applications.some((a) => a.childId === c.id && a.status === 'pending')) return 'open'
  }
  return null
}

// Apply again for a child whose application closed (persona review #4):
// a new application on the same child record, so nothing is typed twice.
// Every place starts from today; places from the closed application stay
// released (§4.2.4). Not while the child has an open application or a
// spot. The start date, priority answers and form answers may have
// changed, so they're updated. SQL twin: public.reapply() (00015, the
// request key 00041).
export function reapply(db: DB, childId: string, input: ReapplyInput, actor: string, nowIso: string): string {
  const replayed = replayedApplication(db, actor, input.requestKey, (id) => id === childId)
  if (replayed) return replayed
  const child = childById(db, childId)
  // One record per child (00052): not while another record for the same
  // child (typed in again while this one was closed) has a spot or is
  // applying, in that order, as SQL checks them.
  const same = sameNewChild(db, child.parentUserId, child.name, child.dob)
  const twins = db.children.filter((c) => c.id !== childId && same(c.id))
  if (twins.some((c) => activeEnrolment(db, c.id))) throw new Error('already enrolled')
  if (twins.some((c) => db.applications.some((a) => a.childId === c.id && a.status === 'pending'))) throw new Error('already has an open application')
  if (db.applications.some((a) => a.childId === childId && a.status !== 'withdrawn')) throw new Error('already has an open application')
  if (activeEnrolment(db, childId)) throw new Error('already enrolled')
  const ranked = input.rankedDaycareIds
  if (ranked.length === 0) throw new Error('rank at least one daycare')
  if (new Set(ranked).size !== ranked.length) throw new Error('rank each daycare once')
  if (ranked.some((id) => markedIneligible(db, childId, id))) throw new Error('that daycare marked this child ineligible')
  child.desiredStartDate = input.desiredStartDate
  // New answers for the daycares ranked now; others keep theirs (W-1).
  child.criteria = { ...withAnswers(child.criteria, input.criteria, ranked), indigenous: !!input.criteria.indigenous }
  child.formData = { ...input.formData }
  child.formSchemaVersion = db.formSchema.version
  const applicationId = newId('app')
  db.applications.push({ id: applicationId, childId, submittedAt: nowIso, status: 'pending', rankedDaycareIds: [...ranked] })
  ranked.forEach((daycareId, i) => {
    db.entries.push({ id: newId('we'), applicationId, childId, daycareId, rank: i + 1, dateAdded: nowIso, status: 'active', notes: [] })
    notifyDaycareAdmins(db, daycareId, 'daycare_new_application', DAYCARE_NOTICE.joined, nowIso)
  })
  recordRequest(db, actor, input.requestKey, applicationId)
  audit(db, actor, 'application.submitted', `Child ${childId}: applied again to ${ranked.length} daycare(s)`, nowIso)
  notifyParentOfChild(db, childId, 'application', `Application received — you are on ${ranked.length} waitlist(s). No fee applies.`, nowIso)
  return applicationId
}

// ----------------------------------------------------------- holding fee

// The year, renewal and grace (§4.2.4). A fee covers a year from
// acceptance. In its last 30 days the family is reminded and can renew; at
// the end of the year it is 'due', and the family has the grace period
// (settings.graceDays, 7 by default) to renew. After that it lapses and the
// places it kept are released. Renewing adds a year to the old end, so
// renewing early loses nothing and renewing late gains nothing. Payment is
// simulated, as at acceptance. SQL twins (00033): renew_holding_fee() and
// sweep_holding_fees(), run hourly by the expire-offers Edge Function.
export const FEE_RENEWAL_WINDOW_DAYS = 30
const FEE_YEAR_MS = 365 * DAY_MS

// The child's fee record that isn't over (one per child; the latest if an
// older database has two).
function currentFeeRecord(db: DB, childId: string): HoldingFeeRecord | undefined {
  return db.holdingFees
    .filter((h) => h.childId === childId && (h.status === 'paid' || h.status === 'due'))
    .sort((a, b) => b.termEnd.localeCompare(a.termEnd))[0]
}

/** When the grace period after a fee year ends. */
export function feeGraceEnds(termEnd: string, graceDays: number): string {
  return new Date(new Date(termEnd).getTime() + graceDays * DAY_MS).toISOString()
}

/** In the last 30 days of the year, or the grace period after it. */
export function feeRenewable(fee: Pick<HoldingFeeRecord, 'status' | 'termEnd'>, graceDays: number, nowIso: string): boolean {
  if (fee.status !== 'paid' && fee.status !== 'due') return false
  const now = new Date(nowIso).getTime()
  const end = new Date(fee.termEnd).getTime()
  return now >= end - FEE_RENEWAL_WINDOW_DAYS * DAY_MS && now < end + graceDays * DAY_MS
}

function keptActive(db: DB, fee: HoldingFeeRecord): WaitlistEntry[] {
  return db.entries.filter((e) => fee.retainedEntryIds.includes(e.id) && e.status === 'active')
}

// Notification copy, no names (persona review #3); SQL twins in 00033.
// Deadlines read as in offers ("Wed 30 Dec at 7:08 p.m.").
export const FEE_NOTICE = {
  renewal: (termEnd: string) =>
    `Your holding fee is due for renewal. Renew it by ${offerDeadlineText(termEnd)} to keep your child on the waitlists you chose to keep. Sign in to renew.`,
  due: (graceEnds: string) =>
    `Your holding fee year has ended. Renew it by ${offerDeadlineText(graceEnds)} or your child comes off the waitlists you chose to keep. Their daycare spot stays as it is.`,
  lapsed: 'Your holding fee was not renewed, so your child is off the waitlists it kept. Their daycare spot stays as it is.',
} as const

export function renewHoldingFee(db: DB, recordId: string, actor: string, nowIso: string): HoldingFeeRecord {
  const rec = db.holdingFees.find((h) => h.id === recordId)
  if (!rec) throw new Error('missing record')
  if (rec.status !== 'paid' && rec.status !== 'due') throw new Error('this holding fee has ended')
  if (!feeRenewable(rec, db.settings.graceDays, nowIso)) {
    throw new Error(new Date(nowIso) < new Date(rec.termEnd) ? 'too early to renew this holding fee' : 'the grace period for this holding fee is over')
  }
  if (keptActive(db, rec).length === 0) throw new Error('this holding fee keeps no waitlist')
  rec.termStart = rec.termEnd
  rec.termEnd = new Date(new Date(rec.termEnd).getTime() + FEE_YEAR_MS).toISOString()
  rec.status = 'paid'
  rec.remindedAt = undefined
  audit(db, actor, 'holdingFee.renewed', `Holding fee ${rec.id} renewed for another year`, nowIso)
  return rec
}

// The scheduled fee sweep; the local adapter runs it on every load, after
// the offer sweeps. Per fee, at most one step a run: lapse after the grace
// period (releasing the places still kept), else 'due' at the end of the
// year, else the renewal reminder in the last 30 days. Notices go only to
// a family whose fee still keeps a place.
export function sweepHoldingFees(db: DB, nowIso: string): number {
  const now = new Date(nowIso).getTime()
  const graceMs = db.settings.graceDays * DAY_MS
  let n = 0
  for (const fee of db.holdingFees) {
    if (fee.status !== 'paid' && fee.status !== 'due') continue
    const end = new Date(fee.termEnd).getTime()
    const kept = keptActive(db, fee)
    if (now >= end + graceMs) {
      fee.status = 'lapsed'
      for (const e of kept) releaseEntry(db, e)
      audit(db, 'system', 'holdingFee.lapsed', `Holding fee ${fee.id} lapsed after its grace period; retained entries released`, nowIso)
      if (kept.length > 0) notifyParentOfChild(db, fee.childId, 'fee_lapsed', FEE_NOTICE.lapsed, nowIso)
    } else if (fee.status === 'paid' && now >= end) {
      fee.status = 'due'
      if (kept.length > 0) notifyParentOfChild(db, fee.childId, 'fee_due', FEE_NOTICE.due(feeGraceEnds(fee.termEnd, db.settings.graceDays)), nowIso)
    } else if (fee.status === 'paid' && !fee.remindedAt && now >= end - FEE_RENEWAL_WINDOW_DAYS * DAY_MS && kept.length > 0) {
      fee.remindedAt = nowIso
      notifyParentOfChild(db, fee.childId, 'fee_renewal', FEE_NOTICE.renewal(fee.termEnd), nowIso)
    } else {
      continue
    }
    n += 1
  }
  return n
}

export function lapseHoldingFee(db: DB, recordId: string, actor: string, nowIso: string): void {
  const rec = db.holdingFees.find((h) => h.id === recordId)
  if (!rec) throw new Error('missing record')
  rec.status = 'lapsed'
  for (const id of rec.retainedEntryIds) {
    const e = db.entries.find((x) => x.id === id)
    if (e && e.status === 'active') releaseEntry(db, e)
  }
  audit(db, actor, 'holdingFee.lapsed', `Holding fee ${rec.id} lapsed; retained entries released`, nowIso)
}

// ---------------------------------------------------- role grants (§4.9)

// IT administrators grant and revoke roles (SPEC §4.9, §7.5; persona
// review #6). Parents sign up themselves, so 'parent' isn't granted here.
// Daycare roles name a daycare; funder and IT roles don't. Two IT
// administrators must remain, and nobody removes their own IT role (no
// lock-out). Every change is audited, with IDs only. SQL twins:
// public.grant_role() / public.revoke_role() (00019).
export type GrantableRole = Exclude<Role, 'parent'>

function requireItAdmin(db: DB, actor: string): void {
  const u = db.users.find((x) => x.id === actor)
  if (!u?.grants.some((g) => g.role === 'it_admin')) throw new Error('IT administrator role required')
}

function checkScope(db: DB, role: Role, daycareId: string | null): void {
  if (role === 'parent') throw new Error('parents sign up themselves')
  const scoped = role === 'staff' || role === 'daycare_admin'
  if (scoped !== !!daycareId) throw new Error('daycare roles need a daycare; other roles take none')
  if (daycareId && !db.daycares.some((d) => d.id === daycareId)) throw new Error('unknown daycare')
}

export function itAdminCount(db: DB): number {
  return db.users.filter((u) => u.grants.some((g) => g.role === 'it_admin')).length
}

export function grantRole(db: DB, userId: string, role: GrantableRole, daycareId: string | null, actor: string, nowIso: string): void {
  requireItAdmin(db, actor)
  // Not to yourself: a daycare role would open child records to IT (SPEC §3). SQL: 00030.
  if (userId === actor) throw new Error('you can’t grant yourself a role: ask another IT administrator')
  checkScope(db, role, daycareId)
  const user = db.users.find((u) => u.id === userId)
  if (!user) throw new Error('no such user')
  if (user.grants.some((g) => g.role === role && (g.daycareId ?? null) === daycareId)) throw new Error('already has that role')
  user.grants.push(daycareId ? { role, daycareId } : { role })
  audit(db, actor, 'role.granted', `User ${userId}: ${role}${daycareId ? ` at daycare ${daycareId}` : ''}`, nowIso)
}

export function revokeRole(db: DB, userId: string, role: GrantableRole, daycareId: string | null, actor: string, nowIso: string): void {
  requireItAdmin(db, actor)
  checkScope(db, role, daycareId)
  if (role === 'it_admin' && userId === actor) throw new Error('you can’t remove your own IT administrator role')
  if (role === 'it_admin' && itAdminCount(db) <= 2) throw new Error('at least two IT administrators are required')
  const user = db.users.find((u) => u.id === userId)
  const i = user ? user.grants.findIndex((g) => g.role === role && (g.daycareId ?? null) === daycareId) : -1
  if (!user || i === -1) throw new Error('no such role')
  user.grants.splice(i, 1)
  audit(db, actor, 'role.revoked', `User ${userId}: ${role}${daycareId ? ` at daycare ${daycareId}` : ''}`, nowIso)
}

// ------------------------------------------------- daycare onboarding (§4.9)

export interface DaycareProfile {
  name: string
  description: string
  address: string
  phone: string
  email: string
  hours: string
  fees: string
  languages: string[]
  photoEmoji: string
  capacity: Record<AgeGroup, number>
}

export const MAX_GROUP_CAPACITY = 500

// Create (id null) or update a daycare's public profile and licensed
// capacity (SPEC §4.9; persona review #6). IT administrators only. A new
// daycare starts with one catch-all tier so its list can be ordered; its
// admin then picks templates. Priority rules and the subsidy flag are left
// alone on an update. Audited. SQL twin: public.save_daycare() (00020).
// An edit names the profile its dialog showed (`basedOn`) and is refused,
// changing nothing, if the daycare no longer holds exactly that: another
// administrator saved it since (2027-01-02; SQL 00055).
export const DAYCARE_CHANGED = 'daycare changed since this dialog was opened'
export const TEMPLATE_CHANGED = 'template changed since this dialog was opened'
const sameList = (a: readonly unknown[], b: readonly unknown[] | undefined) => !!b && a.length === b.length && a.every((x, i) => x === b[i])
function sameProfile(d: Daycare, p: DaycareProfile | null | undefined): boolean {
  return (
    !!p &&
    (['name', 'description', 'address', 'phone', 'email', 'hours', 'fees', 'photoEmoji'] as const).every((k) => d[k] === p[k]) &&
    sameList(d.languages, p.languages) &&
    AGE_GROUPS.every((g) => d.capacity[g] === p.capacity?.[g])
  )
}
const tierJson = (tiers: Omit<Tier, 'id'>[] | undefined) =>
  JSON.stringify((tiers ?? []).map((x) => [x.kind, x.label, x.description ?? null]))

export function saveDaycare(db: DB, id: string | null, p: DaycareProfile, actor: string, nowIso: string, basedOn?: DaycareProfile | null): string {
  requireItAdmin(db, actor)
  if (id && basedOn !== undefined) {
    const d = db.daycares.find((x) => x.id === id)
    if (!d) throw new Error('no such daycare')
    if (!sameProfile(d, basedOn)) throw new Error(DAYCARE_CHANGED)
  }
  const name = p.name.trim()
  if (!name) throw new Error('a daycare needs a name')
  for (const g of AGE_GROUPS) {
    const n = p.capacity[g]
    if (!Number.isInteger(n) || n < 0 || n > MAX_GROUP_CAPACITY) throw new Error(`capacity must be a whole number from 0 to ${MAX_GROUP_CAPACITY}`)
  }
  const profile = {
    name,
    description: p.description.trim(),
    address: p.address.trim(),
    phone: p.phone.trim(),
    email: p.email.trim(),
    hours: p.hours.trim(),
    fees: p.fees.trim(),
    languages: p.languages.map((l) => l.trim()).filter(Boolean),
    photoEmoji: p.photoEmoji.trim() || '🏠',
    capacity: { ...p.capacity },
  }
  if (id) {
    const d = db.daycares.find((x) => x.id === id)
    if (!d) throw new Error('no such daycare')
    Object.assign(d, profile)
    audit(db, actor, 'daycare.updated', `Daycare ${id} (${name}): profile and capacity updated`, nowIso)
    return id
  }
  const newIdValue = newId('dc')
  db.daycares.push({ id: newIdValue, ...profile, subsidyAccepted: true, tiers: [{ id: newId('t'), kind: 'general', label: 'General waitlist' }] })
  audit(db, actor, 'daycare.created', `Daycare ${newIdValue} (${name}) created`, nowIso)
  return newIdValue
}

export interface TemplateDraft {
  name: string
  description: string
  tiers: Omit<Tier, 'id'>[]
}

export const MAX_TEMPLATE_TIERS = 6

// Add (id null) or edit a policy template in the platform library (SPEC
// §4.3, §4.9; persona review #6). IT administrators only. A template needs
// a name no other template has (ignoring case) and 1–6 tiers, each with a
// known kind and a label. Daycares copy a template's tiers when they add
// it, so editing or removing one never changes a daycare's rules. Audited.
// SQL twins: public.save_template() / public.remove_template() (00021).
export function saveTemplate(db: DB, id: string | null, draft: TemplateDraft, actor: string, nowIso: string, basedOn?: TemplateDraft | null): string {
  requireItAdmin(db, actor)
  if (id && basedOn !== undefined) {
    const tpl = db.templates.find((x) => x.id === id)
    if (!tpl) throw new Error('no such template')
    if (!basedOn || tpl.name !== basedOn.name || tpl.description !== basedOn.description || tierJson(tpl.tiers) !== tierJson(basedOn.tiers)) {
      throw new Error(TEMPLATE_CHANGED)
    }
  }
  const name = draft.name.trim()
  if (!name) throw new Error('a template needs a name')
  if (db.templates.some((x) => x.id !== id && x.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new Error('a template with that name already exists')
  }
  if (draft.tiers.length < 1 || draft.tiers.length > MAX_TEMPLATE_TIERS) throw new Error(`a template needs 1 to ${MAX_TEMPLATE_TIERS} tiers`)
  // Every kind before any label, in the same order as the SQL checks.
  if (draft.tiers.some((x) => !TIER_KINDS.includes(x.kind))) throw new Error('unknown tier kind')
  const tiers = draft.tiers.map((x) => {
    const label = (x.label ?? '').trim()
    if (!label) throw new Error('every tier needs a label')
    const description = (x.description ?? '').trim()
    return description ? { kind: x.kind, label, description } : { kind: x.kind, label }
  })
  const tpl = { name, description: draft.description.trim(), tiers }
  if (id) {
    if (!db.templates.some((x) => x.id === id)) throw new Error('no such template')
    db.templates = db.templates.map((x) => (x.id === id ? { id, ...tpl } : x))
    audit(db, actor, 'template.updated', `Template ${id} (${name}) updated`, nowIso)
    return id
  }
  const newTplId = newId('tpl')
  db.templates = [...db.templates, { id: newTplId, ...tpl }]
  audit(db, actor, 'template.created', `Template ${newTplId} (${name}) created`, nowIso)
  return newTplId
}

export function removeTemplate(db: DB, id: string, actor: string, nowIso: string): void {
  requireItAdmin(db, actor)
  const tpl = db.templates.find((x) => x.id === id)
  if (!tpl) throw new Error('no such template')
  db.templates = db.templates.filter((x) => x.id !== id)
  audit(db, actor, 'template.removed', `Template ${id} (${tpl.name}) removed`, nowIso)
}

// ------------------------------------------------------------ audit log

// Filters for the IT audit log (persona review #14). `actor` is a user id
// or 'system' (jobs such as offer expiry); `from` and `to` are days on
// Iqaluit's calendar, both included.
export interface AuditFilter {
  actor?: string
  action?: string
  from?: string
  to?: string
}
export interface AuditRow extends AuditEntry {
  actorName: string
}
export interface AuditPage {
  rows: AuditRow[]
  total: number
  // Every action in the log, for the filter menu.
  actions: string[]
}
export const AUDIT_PAGE_SIZE = 50
export const AUDIT_MAX_PAGE = 200

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function filteredAudit(db: DB, f: AuditFilter): AuditEntry[] {
  // A real calendar date, as SQL's ::date cast requires (no 30 February).
  const realDay = (d: string) => DAY_RE.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d
  for (const d of [f.from, f.to]) if (d && !realDay(d)) throw new Error('dates must be YYYY-MM-DD')
  return db.audit
    .filter(
      (a) =>
        (!f.actor || a.actor === f.actor) &&
        (!f.action || a.action === f.action) &&
        (!f.from || iqaluitDate(a.at) >= f.from) &&
        (!f.to || iqaluitDate(a.at) <= f.to)
    )
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)) // newest first, like the SQL
}

const withActorName = (db: DB, a: AuditEntry): AuditRow => ({ ...a, actorName: db.users.find((u) => u.id === a.actor)?.name ?? a.actor })

// One page of the log, newest first. IT administrators only. SQL twin:
// public.audit_search() (00022).
export function searchAudit(db: DB, f: AuditFilter, offset: number, limit: number, actor: string): AuditPage {
  requireItAdmin(db, actor)
  if (offset < 0 || limit < 1 || limit > AUDIT_MAX_PAGE) throw new Error('page out of range')
  const all = filteredAudit(db, f)
  return {
    rows: all.slice(offset, offset + limit).map((a) => withActorName(db, a)),
    total: all.length,
    actions: [...new Set(db.audit.map((a) => a.action))].sort(),
  }
}

export function auditFilterText(f: AuditFilter): string {
  const parts = (['actor', 'action', 'from', 'to'] as const).filter((k) => f[k]).map((k) => `${k}=${f[k]}`)
  return parts.length ? `; filters: ${parts.join(', ')}` : ''
}

// Every matching entry, newest first, for a CSV download. The export is
// itself audited (after the rows are read, so it isn't in the file). SQL
// twin: public.audit_export() (00022).
export function exportAudit(db: DB, f: AuditFilter, actor: string, nowIso: string): AuditRow[] {
  requireItAdmin(db, actor)
  const rows = filteredAudit(db, f).map((a) => withActorName(db, a))
  audit(db, actor, 'audit.exported', `Audit log exported: ${rows.length} entries${auditFilterText(f)}`, nowIso)
  return rows
}

// ------------------------------------------------------------ admin ops

// Only a place still on the list can be marked (§4.3). The family sees it as
// inactive at this daycare, never the reason, and if it was the child's last
// list the application closes, as after a decline. SQL twin:
// public.mark_ineligible() (00011).
export function markIneligible(db: DB, entryId: string, reason: string, actor: string, nowIso: string): void {
  const e = db.entries.find((x) => x.id === entryId)
  if (!e) throw new Error('missing entry')
  if (e.status !== 'active') throw new Error('entry not active')
  e.status = 'ineligible'
  e.ineligibleReason = reason
  for (const o of db.offers) {
    if (o.waitlistEntryId === e.id && o.status === 'open') o.status = 'superseded'
  }
  closeIfNoListsLeft(db, e.applicationId)
  audit(db, actor, 'entry.ineligible', `Entry ${entryId} marked ineligible: ${reason}`, nowIso)
}

export function moveEntry(db: DB, daycareId: string, entryId: string, direction: -1 | 1, actor: string, nowIso: string): void {
  const list = orderedWaitlist(db, daycareId)
  const daycare = daycareById(db, daycareId)
  const idx = list.findIndex((e) => e.id === entryId)
  const swapWith = idx + direction
  if (idx === -1 || swapWith < 0 || swapWith >= list.length) return
  // Manual reordering only applies within a tier (§4.3).
  const tierA = tierIndexFor(daycare, childById(db, list[idx].childId))
  const tierB = tierIndexFor(daycare, childById(db, list[swapWith].childId))
  if (tierA !== tierB) return
  // Materialize manual order for the whole tier from current visual order, then swap.
  const tierEntries = list.filter((e) => tierIndexFor(daycare, childById(db, e.childId)) === tierA)
  tierEntries.forEach((e, i) => (e.manualOrder = i))
  const a = list[idx]
  const b = list[swapWith]
  const tmp = a.manualOrder
  a.manualOrder = b.manualOrder
  b.manualOrder = tmp
  audit(db, actor, 'waitlist.reordered', `Manual reorder at ${daycare.name}`, nowIso)
}

// -------------------------------------------------------- parent views

export interface GlobalView {
  totalAhead: number
  totalOpenSpots: number
  perDaycare: { daycareId: string; rank: number; position: number | null; entryId: string }[]
}

// Global transparency view (§4.2.2): children ahead across all ranked
// daycares vs. open spots across those daycares.
export function globalView(db: DB, applicationId: string, nowIso?: string): GlobalView {
  const entries = db.entries.filter(
    (e) => e.applicationId === applicationId && e.status === 'active'
  )
  let totalAhead = 0
  let totalOpenSpots = 0
  const perDaycare = entries
    .sort((a, b) => a.rank - b.rank)
    .map((e) => {
      const position = positionOf(db, e.daycareId, e.childId)
      if (position) totalAhead += position - 1
      totalOpenSpots += openSpots(db, e.daycareId, nowIso)
      return { daycareId: e.daycareId, rank: e.rank, position, entryId: e.id }
    })
  return { totalAhead, totalOpenSpots, perDaycare }
}

// ------------------------------------------------------ funder aggregates

// Small-cell suppression (§4.8): buckets under 5 report as "<5".
// Public waitlist sizes are banded (persona review #9): logged-out
// visitors were the only audience shown exact counts, in a small community
// where the funder view already suppresses anything under 5. SQL twin:
// public.directory_waitlist_bands() (00017).
export type WaitlistBand = 'none' | 'under5' | 'from5to9' | 'from10to19' | 'from20'
export function waitlistBand(n: number): WaitlistBand {
  if (n <= 0) return 'none'
  if (n < 5) return 'under5'
  if (n < 10) return 'from5to9'
  if (n < 20) return 'from10to19'
  return 'from20'
}

export function suppressSmall(n: number): string {
  return n > 0 && n < 5 ? '<5' : String(n)
}

// The funder's "children waiting" headline, unless it would undo the "<5"
// on the age-group rows (an independent review, 2026-12-25). Each waiting
// child is in exactly one age group, so total − the visible groups = the sum
// S of the k suppressed groups, each 1–4. With one suppressed group that sum
// IS its count; with more, it can pin them down (two groups summing to 2 are
// both 1). The total is shown only when every suppressed group could still
// be anything from 1 to 4: k + 3 ≤ S ≤ 4k − 3. Otherwise null ("not shown").
// SQL twin: app.waiting_total_shown() (00030).
export function childrenWaitingShown(byGroup: Record<AgeGroup, number>, total: number): string | null {
  if (total < 5) return suppressSmall(total)
  const hidden = AGE_GROUPS.map((g) => byGroup[g]).filter((n) => n > 0 && n < 5)
  const k = hidden.length
  const s = hidden.reduce((a, b) => a + b, 0)
  return k === 0 || (s >= k + 3 && s <= 4 * k - 3) ? String(total) : null
}

export interface FunderAggregates {
  totalCapacity: number
  totalEnrolled: number
  waitlistByAgeGroup: Record<AgeGroup, number>
  perDaycare: { daycareId: string; capacity: number; enrolled: number; waitlist: number }[]
  indigenousShareDisclosed: string
  // Each child once, however many lists they're on (UX-11). Suppress
  // before showing it.
  childrenWaiting: number
}

export function funderAggregates(db: DB, nowIso: string): FunderAggregates {
  let totalCapacity = 0
  let totalEnrolled = 0
  const waitlistByAgeGroup: Record<AgeGroup, number> = { infant: 0, toddler: 0, preschool: 0 }
  const perDaycare = db.daycares.map((d) => {
    const capacity = d.capacity.infant + d.capacity.toddler + d.capacity.preschool
    const enrolled = enrolledCount(db, d.id, undefined, nowIso)
    const waitlist = orderedWaitlist(db, d.id).length
    totalCapacity += capacity
    totalEnrolled += enrolled
    return { daycareId: d.id, capacity, enrolled, waitlist }
  })
  const seen = new Set<string>()
  for (const e of db.entries) {
    if (e.status !== 'active' || seen.has(e.childId)) continue
    seen.add(e.childId)
    waitlistByAgeGroup[ageGroupFor(childById(db, e.childId).dob, nowIso)] += 1
  }
  const enrolledChildIds = db.enrolments.filter((e) => e.status === 'active').map((e) => e.childId)
  const indigenous = enrolledChildIds.filter((id) => childById(db, id).criteria.indigenous).length
  return {
    totalCapacity,
    totalEnrolled,
    waitlistByAgeGroup,
    perDaycare,
    indigenousShareDisclosed: suppressSmall(indigenous),
    childrenWaiting: seen.size,
  }
}
