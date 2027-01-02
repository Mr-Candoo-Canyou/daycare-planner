// The backend interface (SPEC §7.2): every page talks to this, never to a
// storage layer directly. Two implementations:
//   local.ts    — in-browser demo adapter over src/domain (localStorage)
//   supabase.ts — production adapter over supabase-js (RLS + RPCs)
// Selection happens in index.ts from VITE_SUPABASE_URL/_ANON_KEY.

import type { AuditFilter, AuditPage, AuditRow, DaycareProfile, TemplateDraft, WaitlistBand } from '../domain/waitlist'
import type {
  AgeGroup,
  FormField,
  FormSchema,
  GroupStatus,
  NotificationRecord,
  PolicyTemplate,
  CriteriaAt,
  PriorityCriteria,
  Role,
  Settings,
  Tier,
} from '../domain/types'

// ------------------------------------------------------------- session

export interface SessionGrant {
  role: Role
  daycareId?: string
  daycareName?: string
}

export interface SessionInfo {
  userId: string
  name: string
  email: string
  mobile?: string
  willingFlagAt: string | null
  grants: SessionGrant[]
  grantIndex: number
}

// "Your details" (W-2): how the platform reaches this person. SPEC §6's
// User: contact info (email + optional mobile) and notification preferences.
export interface MyDetails {
  name: string
  // The sign-in email; changing it is an account matter, not done here.
  email: string
  // E.164 ("+18672220001"), or '' for none.
  mobile: string
  // Channels for everything but a spot offer and its deadline reminder, which
  // go to every channel the person has (§4.2.3).
  notify: { sms: boolean; push: boolean; email: boolean }
}

// What Your details changed, and only that: a field left out keeps what's
// saved, so a page open on another device since before a change there
// doesn't put it back (2027-01-02).
export interface MyDetailsChange {
  name?: string
  mobile?: string
  notify?: Partial<MyDetails['notify']>
}

export interface DemoUser {
  id: string
  name: string
  email: string
  grants: SessionGrant[]
}

// ------------------------------------------------------------ directory

export interface DaycareCard {
  id: string
  name: string
  description: string
  address: string
  phone: string
  email: string
  hours: string
  fees: string
  languages: string[]
  photoEmoji: string
  // Licensed capacity (public profile fact, SPEC §4.1); 0 = group not offered.
  capacity: Record<AgeGroup, number>
  // Derived per age group from open spots vs. children waiting. Statuses
  // only: the public never sees the enrolment or open-spot counts behind them.
  availability: Record<AgeGroup, GroupStatus>
  // A range, never the exact count (persona review #9; SQL 00017).
  waitlistBand: WaitlistBand
}

// --------------------------------------------------------------- parent

export interface PositionRow {
  entryId: string
  daycareId: string
  daycareName: string
  rank: number
  position: number | null
  totalActive: number
  // Open spots at that daycare in the age group this child needs (§4.2.7).
  openSpots: number
  // The age group the child needs (on their start date, or today once
  // that's passed), and whether this daycare takes it at all. When it
  // doesn't, the place is flagged to the family, not removed (§4.2.7,
  // persona review #8).
  groupNeeded: AgeGroup
  groupOffered: boolean
  heldByFee: boolean
  // The latest offer on this place that expired unanswered, if any. One
  // more unanswered offer from this daycare takes the child off its list;
  // passedOver: its next offer goes to the next family (Will, 2026-12-17).
  missedOffer: { expiredAt: string; passedOver: boolean } | null
}

export interface OfferView {
  id: string
  daycareId: string
  daycareName: string
  rank: number
  expiresAt: string
  // An earlier offer on this place went unanswered, so not answering this
  // one takes the child off this daycare's list.
  lastChance: boolean
  // higher-ranked active entries the parent may retain on accept (§4.2.4)
  higherRanked: { entryId: string; daycareId: string; rank: number; daycareName: string; position: number | null }[]
  // lower-ranked active entries, which accepting releases (§4.2.3)
  lowerRanked: { entryId: string; daycareId: string; rank: number; daycareName: string }[]
}

// A place a daycare marked ineligible. The family sees it as inactive at
// that daycare and never the reason, which is internal (SPEC §4.3).
export interface InactivePlace {
  entryId: string
  daycareId: string
  daycareName: string
  rank: number
}

export interface FamilyChild {
  childId: string
  name: string
  dob: string
  desiredStartDate: string
  applicationId: string | null
  // The child's most recent application (they can have several over time,
  // at most one open). 'withdrawn' means closed: by the parent, or because
  // no list is left.
  applicationStatus: 'pending' | 'enrolled' | 'withdrawn' | null
  enrolledDaycareName: string | null
  // Where the family reaches that daycare (public profile facts, §4.1), so
  // My family keeps the next step after an acceptance (W-5), offline too.
  enrolledDaycare: { id: string; phone: string; email: string } | null
  offers: OfferView[]
  // Active places only, by rank.
  positions: PositionRow[]
  inactivePlaces: InactivePlace[]
  // The fee keeping places on higher-ranked lists, while it keeps one.
  // 'due': the year has ended and the grace period runs until graceEnds.
  // renewable: in the year's last 30 days or the grace period (§4.2.4).
  holdingFee: {
    id: string
    termEnd: string
    retainedCount: number
    status: 'paid' | 'due'
    graceEnds: string
    renewable: boolean
  } | null
  // What the family gave last time, to fill in an application again.
  criteria: PriorityCriteria
  formData: Record<string, string | boolean>
  // Daycares that can't be added by re-ranking: places this application
  // has left (rejoining means a new application, §4.2.4)...
  leftDaycareIds: string[]
  // The same places with names, for My family's "no longer on" line (W-7).
  leftPlaces: { daycareId: string; daycareName: string }[]
  // ...and, for any application, daycares that marked the child ineligible.
  ineligibleDaycareIds: string[]
  // End of a paid holding-fee term still running, even if it keeps no list
  // now. While it runs, keeping lists on a new acceptance costs nothing more
  // (both backends reuse it, §4.2.4).
  feePaidUntil: string | null
}

// Applying again for a child already on file (persona review #4): name
// and date of birth come from the child record.
export interface ReapplyInput {
  desiredStartDate: string
  criteria: PriorityCriteria
  formData: Record<string, string | boolean>
  rankedDaycareIds: string[]
  // The same for every retry of one submission, so one sent twice (an
  // answer lost on a slow connection) makes one application (00041).
  requestKey?: string
}

export interface ApplicationInput {
  name: string
  dob: string
  desiredStartDate: string
  criteria: PriorityCriteria
  formData: Record<string, string | boolean>
  rankedDaycareIds: string[]
  // As for ReapplyInput.
  requestKey?: string
}

// -------------------------------------------------------------- daycare

export interface WaitlistRow {
  entryId: string
  childName: string
  ageGroup: AgeGroup
  tierLabel: string
  // Where the child's tier sits in the daycare's rules: 0 is the first
  // tier; the number of tiers means they match none. Rows come in list
  // order, so neighbours with the same index share a tier, and manual
  // reordering only works inside one (§4.3). Labels can repeat; this can't.
  tierIndex: number
  dateAdded: string
  flagged: boolean
  hasOpenOffer: boolean
  // When the open offer to this child runs out, if one is out.
  offerExpiresAt: string | null
  // Didn't answer this daycare's last offer, so its next offer passes them
  // over; they keep their place.
  passedOver: boolean
  // The age group this child needs: on their desired start date, or today
  // once that has passed (§4.2.7). Offers are per age group (persona #5).
  groupNeeded: AgeGroup
  // Next for their age group's spot (engine nextEligible(db, daycare,
  // group) / SQL app.next_eligible_entry(daycare, group)); at most one row
  // per age group.
  nextEligible: boolean
  notes: string[]
}

// One child on the daycare's own list, as SPEC §4.3 allows it to see them:
// never the family's ranking, other daycares, or the parent's identity.
// Only while the place is active (SQL: daycare_applicant, 00013).
export interface Applicant {
  entryId: string
  childName: string
  dob: string
  desiredStartDate: string
  ageGroupNow: AgeGroup
  // On the desired start date, or today once that has passed (§4.2.7).
  ageGroupNeeded: AgeGroup
  // Self-declared; they decide the tier. The daycare verifies offline.
  // Only what the family answered for this daycare (W-1): never a list
  // that would name the others.
  criteria: CriteriaAt
  // Answers to the form's own questions, keyed by field id.
  formData: Record<string, string | boolean>
  dateAdded: string
}

// What the daycare's own offers led to lately (persona review #7; Will,
// 2026-12-21): accepted, declined (the child left), or a second unanswered
// offer (the child left). No other exit is ever shown (§5).
export interface RecentExit {
  childName: string
  kind: 'accepted' | 'declined' | 'unanswered'
  at: string
}

export interface DaycareWaitlist {
  rows: WaitlistRow[]
  // Last 30 days, newest first (SQL: daycare_recent_exits, 00016).
  recentExits: RecentExit[]
  // Added up over the age groups.
  openSpots: number
  openOffers: number
  // Per age group: licensed capacity (0 = not offered), open spots
  // (capacity − enrolled − open offers) and children waiting for one.
  groups: Record<AgeGroup, { capacity: number; openSpots: number; waiting: number }>
}

// --------------------------------------------------------------- funder

export interface FunderOverview {
  totalCapacity: number
  totalEnrolled: number
  perDaycare: { daycareId: string; name: string; capacity: number; enrolled: number; waitlist: string }[]
  waitlistByAgeGroup: Record<AgeGroup, string>
  indigenousEnrolledDisclosed: string
  // Each child once, small-cell suppressed (UX-11); null when showing it
  // would reveal an age group's count under 5 (00030).
  childrenWaiting: string | null
  // When the figures were read.
  asOf: string
}

export interface FlaggedParent {
  name: string
  email: string
  mobile?: string
  flaggedAt: string
}

export interface BroadcastView {
  body: string
  at: string
  // How many flagged parents it went to, counted when it was sent.
  recipients: number
}

// ------------------------------------------------------------- IT admin

export interface UserRow {
  id: string
  name: string
  email: string
  mobile?: string
  grants: SessionGrant[]
}

// -------------------------------------------------------------- backend

export interface Backend {
  readonly mode: 'local' | 'supabase'

  // change notifications (store mutation / realtime) → useQuery re-runs
  subscribe(cb: () => void): () => void

  // session & auth
  getSession(): Promise<SessionInfo | null>
  // The session kept on the phone for the person signed in on this device,
  // read without the network, for showing at once while the server can't
  // be reached (auth.ts). Null when there's none to show, and in the demo.
  keptSession(): SessionInfo | null
  // Who is stored as signed in on this device, read without the network and
  // not yet confirmed by the server: only for starting a page's first reads
  // alongside the session lookup (prefetch.ts). Null in the demo.
  storedUserId(): string | null
  // The person tapped "Try again": the next request asks the server, even
  // where the backend would hold back after a recent failure (supabase-js
  // repeats a failed sign-in refresh for a minute: refreshCooldown.ts).
  // The caller reloads; nothing to do in the demo.
  tryAgain(): void
  signOut(): Promise<void>
  setActiveGrant(index: number): Promise<void>
  // local mode
  listDemoUsers(): Promise<DemoUser[]>
  signInDemo(userId: string): Promise<void>
  // supabase mode
  signInPassword(email: string, password: string): Promise<void>
  // `next`: where the email's link brings them back to, signed in (W-4).
  // Resolves to whether they're signed in already (the deployment doesn't
  // ask new accounts to confirm their email first).
  signUp(email: string, password: string, name: string, mobile?: string, next?: string): Promise<{ signedIn: boolean }>
  signInMagicLink(email: string, next?: string): Promise<void>
  resetDemo(): void

  // public directory
  listDaycares(): Promise<DaycareCard[]>

  // shared
  getSettings(): Promise<Settings>
  getFormSchema(): Promise<FormSchema>
  listTemplates(): Promise<PolicyTemplate[]>

  // parent
  getFamily(): Promise<FamilyChild[]>
  // Resolves to the new application's id, so My family can bring it into view.
  submitApplication(input: ApplicationInput): Promise<string>
  // Resolves to the new application's id.
  reapply(childId: string, input: ReapplyInput): Promise<string>
  // The new order of an open application: every current list, plus any new.
  // `answers` are the family's priority answers for the daycares it adds
  // (W-1); answers for daycares already ranked don't change.
  rerankApplication(applicationId: string, daycareIds: string[], answers?: PriorityCriteria): Promise<void>
  acceptOffer(offerId: string, retainedEntryIds: string[]): Promise<void>
  declineOffer(offerId: string): Promise<void>
  withdraw(applicationId: string, daycareIds: string[] | null): Promise<void>
  lapseHoldingFee(feeId: string): Promise<void>
  // Resolves to the new end of the fee year.
  renewHoldingFee(feeId: string): Promise<string>
  setWillingFlag(flagged: boolean): Promise<void>
  // Anyone signed in: their own name, mobile number and channels (W-2).
  getMyDetails(): Promise<MyDetails>
  // The mobile number is stored as E.164; one that isn't a phone number is
  // refused ('mobile number not valid'), in both backends.
  saveMyDetails(change: MyDetailsChange): Promise<void>
  listMyNotifications(): Promise<NotificationRecord[]>
  markNotificationsRead(): Promise<void>
  unreadCount(): Promise<number>

  // daycare staff/admin
  getDaycareWaitlist(daycareId: string): Promise<DaycareWaitlist>
  getApplicant(entryId: string): Promise<Applicant>
  makeOffer(entryId: string): Promise<void>
  markIneligible(entryId: string, reason: string): Promise<void>
  moveEntry(daycareId: string, entryId: string, direction: -1 | 1): Promise<void>
  setEntryFlag(entryId: string, flagged: boolean): Promise<void>
  addEntryNote(entryId: string, body: string): Promise<void>
  getTiers(daycareId: string): Promise<Tier[]>
  // Replaces the whole list. `basedOn` is the ids, in order, of the list the
  // new one was built from; if the rules have been saved since (another
  // admin, another device), nothing changes and it throws 'priority rules
  // changed' (2027-01-02). Resolves to the new list's ids, in order.
  saveTiers(daycareId: string, tiers: Omit<Tier, 'id'>[], basedOn: string[]): Promise<string[]>

  // funder
  funderOverview(): Promise<FunderOverview>
  listFlaggedParents(): Promise<FlaggedParent[]>
  sendBroadcast(body: string): Promise<number>
  listBroadcasts(): Promise<BroadcastView[]>

  // IT admin
  updateSettings(patch: Partial<Settings>): Promise<void>
  // Saves the version after `basedOn`, the version the fields were built
  // from; if the form has been saved since (another IT administrator,
  // another device), nothing changes and it throws 'application form
  // changed' (2027-01-02).
  saveFormSchema(fields: FormField[], basedOn: number): Promise<void>
  listUsers(): Promise<UserRow[]>
  // IT only; parents sign up themselves (persona review #6, SQL 00019).
  grantRole(userId: string, role: Exclude<Role, 'parent'>, daycareId: string | null): Promise<void>
  revokeRole(userId: string, role: Exclude<Role, 'parent'>, daycareId: string | null): Promise<void>
  // Create (id null) or edit a daycare; resolves to its id (SQL 00020).
  // An edit names the profile its dialog opened with (`basedOn`, null when
  // adding one); if the daycare was saved since with other values, nothing
  // changes and it throws 'daycare changed since this dialog was opened'.
  saveDaycare(id: string | null, profile: DaycareProfile, basedOn: DaycareProfile | null): Promise<string>
  // Add (id null) or edit a policy template; resolves to its id (SQL 00021).
  // The same for templates: 'template changed since this dialog was opened'.
  saveTemplate(id: string | null, draft: TemplateDraft, basedOn: TemplateDraft | null): Promise<string>
  removeTemplate(id: string): Promise<void>
  // One page of the audit log, newest first (SQL 00022).
  auditLog(filter: AuditFilter, offset: number, limit: number): Promise<AuditPage>
  // Every matching entry, for a CSV download; the export is itself audited.
  exportAuditLog(filter: AuditFilter): Promise<AuditRow[]>
}
