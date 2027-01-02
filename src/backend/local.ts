// Local demo adapter: implements Backend over the in-browser store and the
// unit-tested engine in src/domain/waitlist.ts. Async in signature only —
// everything resolves synchronously from localStorage.

import type {
  Applicant,
  Backend,
  DaycareCard,
  DaycareWaitlist,
  FamilyChild,
  InactivePlace,
  OfferView,
  PositionRow,
  SessionGrant,
  SessionInfo,
  WaitlistRow,
  MyDetails,
} from './types'
import { loadDB, mutate, nowIso, resetDemo } from '../domain/store'
import { normalizeMobile } from '../domain/phone'
import { clearCopies } from './offlineCopy'
import { AGE_GROUPS, criteriaAt } from '../domain/types'
import type { DB, User } from '../domain/types'
import {
  acceptOffer,
  activeEnrolment,
  ageGroupFor,
  alreadyApplying,
  ageGroupNeeded,
  audit,
  availabilityByGroup,
  childById,
  daycareById,
  declineOffer,
  funderAggregates,
  grantRole as grantRoleIn,
  saveDaycare as saveDaycareIn,
  saveTemplate as saveTemplateIn,
  searchAudit as searchAuditIn,
  exportAudit as exportAuditIn,
  removeTemplate as removeTemplateIn,
  revokeRole as revokeRoleIn,
  lapseHoldingFee,
  renewHoldingFee,
  feeGraceEnds,
  feeRenewable,
  makeOffer,
  markIneligible,
  missedOffers,
  moveEntry,
  newId,
  nextEligible,
  notify,
  groupCounts,
  openSpotsByGroup,
  orderedWaitlist,
  positionOf,
  reapply as reapplyFor,
  recordRequest,
  replayedApplication,
  sameNewChild,
  recentExits,
  notifyDaycareAdmins,
  DAYCARE_NOTICE,
  rerankApplication,
  replaceTiers,
  suppressSmall,
  childrenWaitingShown,
  tierIndexFor,
  waitlistBand,
  withAnswers,
  withdraw,
} from '../domain/waitlist'

function grantView(db: DB, g: { role: User['grants'][number]['role']; daycareId?: string }): SessionGrant {
  return {
    role: g.role,
    daycareId: g.daycareId,
    daycareName: g.daycareId ? db.daycares.find((d) => d.id === g.daycareId)?.name : undefined,
  }
}

function currentUser(db: DB): User | null {
  return db.users.find((u) => u.id === db.session.userId) ?? null
}

function requireUser(db: DB): User {
  const u = currentUser(db)
  if (!u) throw new Error('not signed in')
  return u
}

const listeners = new Set<() => void>()
// store.ts emits via useSyncExternalStore subscribers; mirror mutations here.
function bump() {
  for (const cb of listeners) cb()
}
function change<T>(fn: (db: DB) => T): T {
  const r = mutate(fn)
  bump()
  return r
}

// The latest offer on a place that expired unanswered (Will, 2026-12-17).
function lastMissed(db: DB, entryId: string, passedOver: boolean): PositionRow['missedOffer'] {
  const missed = db.offers
    .filter((o) => o.waitlistEntryId === entryId && o.status === 'expired')
    .sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0]
  return missed ? { expiredAt: missed.expiresAt, passedOver } : null
}

export function createLocalBackend(): Backend {
  return {
    mode: 'local',

    subscribe(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },

    // ------------------------------------------------------- session
    async getSession(): Promise<SessionInfo | null> {
      const db = loadDB()
      const u = currentUser(db)
      if (!u) return null
      return {
        userId: u.id,
        name: u.name,
        email: u.email,
        mobile: u.mobile,
        willingFlagAt: u.willingToStartDaycare ?? null,
        grants: u.grants.map((g) => grantView(db, g)),
        grantIndex: Math.min(db.session.grantIndex, u.grants.length - 1),
      }
    },
    // The demo's data is in the browser already: nothing to wait for.
    keptSession() {
      return null
    },
    storedUserId() {
      return null
    },
    tryAgain() {},
    async signOut() {
      // Nothing of a family's stays on the phone after sign-out (offlineCopy.ts).
      clearCopies()
      change((db) => {
        if (db.session.userId) audit(db, db.session.userId, 'auth.logout', 'Signed out', nowIso())
        db.session = { userId: null, grantIndex: 0 }
      })
    },
    async setActiveGrant(index) {
      change((db) => {
        db.session.grantIndex = index
      })
    },
    async listDemoUsers() {
      const db = loadDB()
      return db.users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        grants: u.grants.map((g) => grantView(db, g)),
      }))
    },
    async signInDemo(userId) {
      change((db) => {
        db.session = { userId, grantIndex: 0 }
        audit(db, userId, 'auth.login', 'Signed in (demo)', nowIso())
      })
    },
    async signInPassword() {
      throw new Error('demo mode uses the account picker')
    },
    async signUp(): Promise<{ signedIn: boolean }> {
      throw new Error('demo mode uses the account picker')
    },
    async signInMagicLink() {
      throw new Error('demo mode uses the account picker')
    },
    resetDemo() {
      // A fresh demo keeps nothing from before, a pending application's key included.
      clearCopies()
      resetDemo()
      bump()
    },

    // ----------------------------------------------------- directory
    async listDaycares(): Promise<DaycareCard[]> {
      const db = loadDB()
      const now = nowIso()
      return db.daycares.map((d) => ({
        id: d.id,
        name: d.name,
        description: d.description,
        address: d.address,
        phone: d.phone,
        email: d.email,
        hours: d.hours,
        fees: d.fees,
        languages: d.languages,
        photoEmoji: d.photoEmoji,
        capacity: d.capacity,
        availability: availabilityByGroup(db, d.id, now),
        waitlistBand: waitlistBand(orderedWaitlist(db, d.id).length),
      }))
    },

    // -------------------------------------------------------- shared
    async getSettings() {
      return loadDB().settings
    },
    async getFormSchema() {
      return loadDB().formSchema
    },
    async listTemplates() {
      return [...loadDB().templates].sort((a, b) => a.name.localeCompare(b.name))
    },

    // -------------------------------------------------------- parent
    async getFamily(): Promise<FamilyChild[]> {
      const db = loadDB()
      const u = requireUser(db)
      const now = nowIso()
      return db.children
        .filter((c) => c.parentUserId === u.id)
        .map((child) => {
          // The most recent application; earlier ones are closed.
          const application =
            db.applications.filter((a) => a.childId === child.id).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))[0] ?? null
          const enrolment = activeEnrolment(db, child.id)
          // One fee record per child that isn't over (paid, or due in its grace period).
          const holdingFee =
            db.holdingFees
              .filter((h) => h.childId === child.id && (h.status === 'paid' || h.status === 'due'))
              .sort((a, b) => b.termEnd.localeCompare(a.termEnd))[0] ?? null
          const keptActive = holdingFee
            ? holdingFee.retainedEntryIds.filter((id) => db.entries.some((e) => e.id === id && e.status === 'active')).length
            : 0

          const positions: PositionRow[] = application
            ? db.entries
                .filter((e) => e.applicationId === application.id && e.status === 'active')
                .sort((a, b) => a.rank - b.rank)
                .map((e) => ({
                  entryId: e.id,
                  daycareId: e.daycareId,
                  daycareName: daycareById(db, e.daycareId).name,
                  rank: e.rank,
                  position: positionOf(db, e.daycareId, child.id),
                  totalActive: db.entries.filter(
                    (x) => x.daycareId === e.daycareId && x.status === 'active'
                  ).length,
                  // In the group this child needs (SQL: application_positions, 00012).
                  openSpots: openSpotsByGroup(db, e.daycareId, now)[ageGroupNeeded(child, now)],
                  groupNeeded: ageGroupNeeded(child, now),
                  groupOffered: daycareById(db, e.daycareId).capacity[ageGroupNeeded(child, now)] > 0,
                  heldByFee: !!holdingFee?.retainedEntryIds.includes(e.id),
                  missedOffer: lastMissed(db, e.id, !!e.skipNextOffer),
                }))
            : []

          const inactivePlaces: InactivePlace[] = application
            ? db.entries
                .filter((e) => e.applicationId === application.id && e.status === 'ineligible')
                .sort((a, b) => a.rank - b.rank)
                .map((e) => ({
                  entryId: e.id,
                  daycareId: e.daycareId,
                  daycareName: daycareById(db, e.daycareId).name,
                  rank: e.rank,
                }))
            : []

          const offers: OfferView[] = db.offers
            .filter((o) => o.childId === child.id && o.status === 'open')
            .map((o) => {
              const entry = db.entries.find((e) => e.id === o.waitlistEntryId)!
              const higherRanked = application
                ? db.entries
                    .filter(
                      (e) =>
                        e.applicationId === application.id &&
                        e.status === 'active' &&
                        e.rank < entry.rank
                    )
                    .sort((a, b) => a.rank - b.rank)
                    .map((e) => ({
                      entryId: e.id,
                      daycareId: e.daycareId,
                      rank: e.rank,
                      daycareName: daycareById(db, e.daycareId).name,
                      position: positionOf(db, e.daycareId, child.id),
                    }))
                : []
              const lowerRanked = application
                ? db.entries
                    .filter((e) => e.applicationId === application.id && e.status === 'active' && e.rank > entry.rank)
                    .sort((a, b) => a.rank - b.rank)
                    .map((e) => ({
                      entryId: e.id,
                      daycareId: e.daycareId,
                      rank: e.rank,
                      daycareName: daycareById(db, e.daycareId).name,
                    }))
                : []
              return {
                id: o.id,
                daycareId: o.daycareId,
                daycareName: daycareById(db, o.daycareId).name,
                rank: entry.rank,
                expiresAt: o.expiresAt,
                lastChance: missedOffers(db, entry.id) > 0,
                higherRanked,
                lowerRanked,
              }
            })
            .sort((a, b) => a.rank - b.rank)

          return {
            childId: child.id,
            name: child.name,
            dob: child.dob,
            desiredStartDate: child.desiredStartDate,
            applicationId: application?.id ?? null,
            applicationStatus: application?.status ?? null,
            enrolledDaycareName: enrolment ? daycareById(db, enrolment.daycareId).name : null,
            enrolledDaycare: enrolment
              ? { id: enrolment.daycareId, phone: daycareById(db, enrolment.daycareId).phone, email: daycareById(db, enrolment.daycareId).email }
              : null,
            offers,
            positions,
            inactivePlaces,
            // Only places still on a list count; a kept place can be left,
            // marked inactive or accepted since.
            holdingFee: holdingFee && keptActive > 0
              ? {
                  id: holdingFee.id,
                  termEnd: holdingFee.termEnd,
                  retainedCount: keptActive,
                  status: holdingFee.status === 'due' ? 'due' : 'paid',
                  graceEnds: feeGraceEnds(holdingFee.termEnd, db.settings.graceDays),
                  renewable: feeRenewable(holdingFee, db.settings.graceDays, now),
                }
              : null,
            feePaidUntil:
              db.holdingFees.find((h) => h.childId === child.id && h.status === 'paid' && h.termEnd > now)?.termEnd ?? null,
            criteria: { ...child.criteria },
            formData: { ...child.formData },
            leftDaycareIds: application
              ? db.entries.filter((e) => e.applicationId === application.id && e.status === 'released').map((e) => e.daycareId)
              : [],
            leftPlaces: application
              ? db.entries
                  .filter((e) => e.applicationId === application.id && e.status === 'released')
                  .map((e) => ({ daycareId: e.daycareId, daycareName: daycareById(db, e.daycareId).name }))
              : [],
            ineligibleDaycareIds: db.entries.filter((e) => e.childId === child.id && e.status === 'ineligible').map((e) => e.daycareId),
          }
        })
    },

    async submitApplication(input) {
      return change((db) => {
        const u = requireUser(db)
        // Sent before with this key: its application, nothing new (00041).
        const replayed = replayedApplication(db, u.id, input.requestKey, sameNewChild(db, u.id, input.name, input.dob))
        if (replayed) return replayed
        // One record per child (W-3; SQL: 00050).
        const applying = alreadyApplying(db, u.id, input.name, input.dob)
        if (applying === 'open') throw new Error('already has an open application')
        if (applying === 'enrolled') throw new Error('already enrolled')
        const now = nowIso()
        const child = {
          id: newId('c'),
          parentUserId: u.id,
          name: input.name,
          dob: input.dob,
          desiredStartDate: input.desiredStartDate,
          // Answers only for the daycares ranked (W-1; SQL: 00049).
          criteria: { ...withAnswers({}, input.criteria, input.rankedDaycareIds), indigenous: !!input.criteria.indigenous },
          formData: input.formData,
          formSchemaVersion: db.formSchema.version,
        }
        db.children.push(child)
        const appId = newId('app')
        db.applications.push({
          id: appId,
          childId: child.id,
          submittedAt: now,
          status: 'pending',
          rankedDaycareIds: input.rankedDaycareIds,
        })
        input.rankedDaycareIds.forEach((daycareId, i) => {
          db.entries.push({
            id: newId('we'),
            applicationId: appId,
            childId: child.id,
            daycareId,
            rank: i + 1,
            dateAdded: now,
            status: 'active',
            notes: [],
          })
          // SQL: the new-place trigger in 00016.
          notifyDaycareAdmins(db, daycareId, 'daycare_new_application', DAYCARE_NOTICE.joined, now)
        })
        recordRequest(db, u.id, input.requestKey, appId)
        audit(db, u.id, 'application.submitted', `Child ${child.id}: applied to ${input.rankedDaycareIds.length} daycare(s)`, now)
        notify(
          db,
          u,
          'application',
          `Application received — you are on ${input.rankedDaycareIds.length} waitlist(s). No fee applies.`,
          now
        )
        return appId
      })
    },

    async reapply(childId, input) {
      return change((db) => {
        const u = requireUser(db)
        if (childById(db, childId).parentUserId !== u.id) throw new Error('not your child')
        return reapplyFor(db, childId, input, u.id, nowIso())
      })
    },
    async rerankApplication(applicationId, daycareIds, answers) {
      change((db) => {
        const u = requireUser(db)
        const application = db.applications.find((a) => a.id === applicationId)
        if (!application || childById(db, application.childId).parentUserId !== u.id) throw new Error('not your application')
        rerankApplication(db, applicationId, daycareIds, u.id, nowIso(), answers)
      })
    },
    async acceptOffer(offerId, retainedEntryIds) {
      change((db) => acceptOffer(db, offerId, retainedEntryIds, requireUser(db).id, nowIso()))
    },
    async declineOffer(offerId) {
      change((db) => declineOffer(db, offerId, requireUser(db).id, nowIso()))
    },
    async withdraw(applicationId, daycareIds) {
      change((db) => withdraw(db, applicationId, daycareIds, requireUser(db).id, nowIso()))
    },
    async lapseHoldingFee(feeId) {
      change((db) => lapseHoldingFee(db, feeId, requireUser(db).id, nowIso()))
    },
    async renewHoldingFee(feeId) {
      return change((db) => {
        const u = requireUser(db)
        const rec = db.holdingFees.find((h) => h.id === feeId)
        if (!rec || !db.children.some((c) => c.id === rec.childId && c.parentUserId === u.id)) throw new Error('not your holding fee')
        return renewHoldingFee(db, feeId, u.id, nowIso()).termEnd
      })
    },
    async setWillingFlag(flagged) {
      change((db) => {
        const u = requireUser(db)
        // Audited only when consent actually changes, like the SQL trigger (00028).
        const changed = !!u.willingToStartDaycare !== flagged
        if (!changed) return
        u.willingToStartDaycare = flagged ? nowIso() : null
        audit(
          db,
          u.id,
          flagged ? 'outreach.flagged' : 'outreach.unflagged',
          flagged ? 'Parent flagged as willing to start a daycare' : 'Parent removed willing-to-start flag',
          nowIso()
        )
      })
    },
    // Your details (W-2); SQL: the parent's own profile row, with 00051's
    // trigger storing the mobile number one way.
    async getMyDetails(): Promise<MyDetails> {
      const u = requireUser(loadDB())
      return { name: u.name, email: u.email, mobile: u.mobile ?? '', notify: { ...u.notificationPrefs } }
    },
    async saveMyDetails(edit) {
      // Only what changed, as the Supabase adapter does (MyDetailsChange).
      const name = edit.name?.trim()
      if (name !== undefined && !name) throw new Error('name required')
      const mobile = edit.mobile !== undefined ? normalizeMobile(edit.mobile) : null
      if (mobile && !mobile.ok) throw new Error('mobile number not valid')
      change((db) => {
        const u = requireUser(db)
        if (name !== undefined) u.name = name
        if (mobile?.ok) u.mobile = mobile.value ?? undefined
        const prefs = { ...u.notificationPrefs }
        for (const c of ['sms', 'push', 'email'] as const) if (edit.notify?.[c] !== undefined) prefs[c] = !!edit.notify[c]
        u.notificationPrefs = prefs
      })
    },
    async listMyNotifications() {
      const db = loadDB()
      const u = requireUser(db)
      return db.notifications.filter((n) => n.userId === u.id)
    },
    async markNotificationsRead() {
      change((db) => {
        const u = requireUser(db)
        for (const n of db.notifications) if (n.userId === u.id) n.read = true
      })
    },
    async unreadCount() {
      const db = loadDB()
      const u = currentUser(db)
      if (!u) return 0
      return db.notifications.filter((n) => n.userId === u.id && !n.read).length
    },

    // ------------------------------------------------------- daycare
    // SQL twin: daycare_applicant() (00013). Staff or admin of that daycare,
    // place still active; one error for every refusal.
    async getApplicant(entryId): Promise<Applicant> {
      const db = loadDB()
      const u = requireUser(db)
      const e = db.entries.find((x) => x.id === entryId)
      const works = !!e && u.grants.some((g) => (g.role === 'staff' || g.role === 'daycare_admin') && g.daycareId === e.daycareId)
      if (!e || e.status !== 'active' || !works) throw new Error('not on your waitlist')
      const child = childById(db, e.childId)
      const now = nowIso()
      return {
        entryId: e.id,
        childName: child.name,
        dob: child.dob,
        desiredStartDate: child.desiredStartDate,
        ageGroupNow: ageGroupFor(child.dob, now),
        ageGroupNeeded: ageGroupNeeded(child, now),
        // This daycare's answers only: the lists name the family's others.
        criteria: criteriaAt(child.criteria, e.daycareId),
        formData: { ...child.formData },
        dateAdded: e.dateAdded,
      }
    },
    async getDaycareWaitlist(daycareId): Promise<DaycareWaitlist> {
      const db = loadDB()
      const daycare = daycareById(db, daycareId)
      const now = new Date().toISOString()
      // The next child for each age group's spot (persona review #5).
      const next = new Set(AGE_GROUPS.map((g) => nextEligible(db, daycareId, g, now)?.id).filter(Boolean))
      const counts = groupCounts(db, daycareId, now)
      const rows: WaitlistRow[] = orderedWaitlist(db, daycareId).map((e) => {
        const child = childById(db, e.childId)
        const tierIndex = tierIndexFor(daycare, child)
        const offer = db.offers.find((o) => o.waitlistEntryId === e.id && o.status === 'open')
        return {
          entryId: e.id,
          childName: child.name,
          ageGroup: ageGroupFor(child.dob, now),
          tierLabel: daycare.tiers[tierIndex]?.label ?? '',
          tierIndex,
          dateAdded: e.dateAdded,
          flagged: !!e.flagged,
          hasOpenOffer: !!offer,
          offerExpiresAt: offer?.expiresAt ?? null,
          passedOver: !!e.skipNextOffer,
          groupNeeded: ageGroupNeeded(child, now),
          nextEligible: next.has(e.id),
          notes: e.notes.map((n) => n.text),
        }
      })
      return {
        rows,
        recentExits: recentExits(db, daycareId, now).map((x) => ({ childName: childById(db, x.childId).name, kind: x.kind, at: x.at })),
        openSpots: AGE_GROUPS.reduce((n, g) => n + counts[g].openSpots, 0),
        openOffers: db.offers.filter((o) => o.daycareId === daycareId && o.status === 'open').length,
        groups: counts,
      }
    },
    async makeOffer(entryId) {
      change((db) => makeOffer(db, entryId, requireUser(db).id, nowIso()))
    },
    async markIneligible(entryId, reason) {
      change((db) => markIneligible(db, entryId, reason, requireUser(db).id, nowIso()))
    },
    async moveEntry(daycareId, entryId, direction) {
      change((db) => moveEntry(db, daycareId, entryId, direction, requireUser(db).id, nowIso()))
    },
    async setEntryFlag(entryId, flagged) {
      change((db) => {
        const e = db.entries.find((x) => x.id === entryId)
        if (e) e.flagged = flagged
      })
    },
    async addEntryNote(entryId, body) {
      change((db) => {
        const e = db.entries.find((x) => x.id === entryId)
        if (e) e.notes.push({ by: requireUser(db).id, text: body, at: nowIso() })
      })
    },
    async getTiers(daycareId) {
      return daycareById(loadDB(), daycareId).tiers
    },
    async saveTiers(daycareId, tiers, basedOn) {
      return change((db) => {
        const ids = replaceTiers(db, daycareId, tiers, basedOn)
        audit(db, requireUser(db).id, 'policy.updated', `Priority tiers replaced at daycare ${daycareId} (${tiers.length} tiers)`, nowIso())
        return ids
      })
    },

    // -------------------------------------------------------- funder
    async funderOverview() {
      const db = loadDB()
      const agg = funderAggregates(db, nowIso())
      return {
        totalCapacity: agg.totalCapacity,
        totalEnrolled: agg.totalEnrolled,
        perDaycare: agg.perDaycare.map((p) => ({
          daycareId: p.daycareId,
          name: daycareById(db, p.daycareId).name,
          capacity: p.capacity,
          enrolled: p.enrolled,
          waitlist: suppressSmall(p.waitlist),
        })),
        waitlistByAgeGroup: {
          infant: suppressSmall(agg.waitlistByAgeGroup.infant),
          toddler: suppressSmall(agg.waitlistByAgeGroup.toddler),
          preschool: suppressSmall(agg.waitlistByAgeGroup.preschool),
        },
        childrenWaiting: childrenWaitingShown(agg.waitlistByAgeGroup, agg.childrenWaiting),
        asOf: nowIso(),
        indigenousEnrolledDisclosed: agg.indigenousShareDisclosed,
      }
    },
    async listFlaggedParents() {
      const db = loadDB()
      return db.users
        .filter((u) => u.willingToStartDaycare)
        .map((u) => ({
          name: u.name,
          email: u.email,
          mobile: u.mobile,
          flaggedAt: u.willingToStartDaycare!,
        }))
    },
    async sendBroadcast(body) {
      return change((db) => {
        const u = requireUser(db)
        const recipients = db.users.filter((x) => x.willingToStartDaycare)
        db.broadcasts.unshift({
          id: newId('bc'),
          funderUserId: u.id,
          recipientUserIds: recipients.map((r) => r.id),
          body,
          at: nowIso(),
        })
        for (const r of recipients) notify(db, r, 'broadcast', body, nowIso())
        audit(db, u.id, 'broadcast.sent', `Broadcast to ${recipients.length} flagged parent(s)`, nowIso())
        return recipients.length
      })
    },
    async listBroadcasts() {
      const db = loadDB()
      const u = requireUser(db)
      return db.broadcasts
        .filter((b) => b.funderUserId === u.id)
        .map((b) => ({ body: b.body, at: b.at, recipients: b.recipientUserIds.length }))
    },

    // ------------------------------------------------------ IT admin
    async updateSettings(patch) {
      change((db) => {
        // Same wording as the SQL trigger (00027): only what changed, old → new.
        const changed = (['offerWindowDays', 'holdingFeeAnnual', 'graceDays'] as const)
          .filter((k) => patch[k] !== undefined && patch[k] !== db.settings[k])
          .map((k) => `${k} ${db.settings[k]} → ${patch[k]}`)
        Object.assign(db.settings, patch)
        if (changed.length) audit(db, requireUser(db).id, 'settings.updated', `Settings: ${changed.join('; ')}`, nowIso())
      })
    },
    async saveFormSchema(fields, basedOn) {
      change((db) => {
        // As form_schema_in_order() (00054).
        if (db.formSchema.version !== basedOn) throw new Error('application form changed since this form was loaded')
        db.formSchema = { version: basedOn + 1, fields }
        audit(db, requireUser(db).id, 'form.updated', `Form schema v${db.formSchema.version}`, nowIso())
      })
    },
    async listUsers() {
      const db = loadDB()
      return db.users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        mobile: u.mobile,
        grants: u.grants.map((g) => grantView(db, g)),
      }))
    },
    async saveDaycare(id, profile, basedOn) {
      return change((db) => saveDaycareIn(db, id, profile, requireUser(db).id, nowIso(), basedOn))
    },
    async saveTemplate(id, draft, basedOn) {
      return change((db) => saveTemplateIn(db, id, draft, requireUser(db).id, nowIso(), basedOn))
    },
    async removeTemplate(id) {
      change((db) => removeTemplateIn(db, id, requireUser(db).id, nowIso()))
    },
    async grantRole(userId, role, daycareId) {
      change((db) => grantRoleIn(db, userId, role, daycareId, requireUser(db).id, nowIso()))
    },
    async revokeRole(userId, role, daycareId) {
      change((db) => revokeRoleIn(db, userId, role, daycareId, requireUser(db).id, nowIso()))
    },
    async auditLog(filter, offset, limit) {
      const db = loadDB()
      return searchAuditIn(db, filter, offset, limit, requireUser(db).id)
    },
    async exportAuditLog(filter) {
      return change((db) => exportAuditIn(db, filter, requireUser(db).id, nowIso()))
    },
  }
}
