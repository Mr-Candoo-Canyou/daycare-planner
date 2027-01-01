// Core data entities — SPEC.md §6

export type AgeGroup = 'infant' | 'toddler' | 'preschool'
export const AGE_GROUPS: AgeGroup[] = ['infant', 'toddler', 'preschool']

export type Role = 'parent' | 'staff' | 'daycare_admin' | 'funder' | 'it_admin'

export interface RoleGrant {
  role: Role
  daycareId?: string // required for staff / daycare_admin
}

export interface User {
  id: string
  name: string
  email: string
  mobile?: string
  grants: RoleGrant[]
  willingToStartDaycare?: string | null // ISO timestamp when flagged (§4.8.1)
  notificationPrefs: { sms: boolean; push: boolean; email: boolean }
}

// The family's priority answers (SPEC §4.2.1, §4.3). Community membership
// is about the child, so it's one answer. The other three are about a
// particular daycare (a sibling enrolled *there*, a parent working
// *there*, living in *its* neighbourhood), so each lists the daycares it's
// true for (W-1, 2027-01-01: one yes used to count at every daycare ranked).
// SQL: children.criteria_indigenous and public.priority_answers (00049),
// which only the parent can read: the lists name the other daycares.
export interface PriorityCriteria {
  indigenous?: boolean
  sibling?: string[]
  staffChild?: string[]
  neighbourhood?: string[]
}

export type PerDaycareCriterion = 'sibling' | 'staffChild' | 'neighbourhood'
export const PER_DAYCARE_CRITERIA: PerDaycareCriterion[] = ['sibling', 'staffChild', 'neighbourhood']

// The answers as one daycare matches and sees them: nothing about the others.
export interface CriteriaAt {
  indigenous: boolean
  sibling: boolean
  staffChild: boolean
  neighbourhood: boolean
}

export function criteriaAt(c: PriorityCriteria, daycareId: string): CriteriaAt {
  return {
    indigenous: !!c.indigenous,
    sibling: !!c.sibling?.includes(daycareId),
    staffChild: !!c.staffChild?.includes(daycareId),
    neighbourhood: !!c.neighbourhood?.includes(daycareId),
  }
}

export interface Child {
  id: string
  parentUserId: string
  name: string
  dob: string // ISO date
  desiredStartDate: string
  criteria: PriorityCriteria
  formData: Record<string, string | boolean>
  formSchemaVersion: number
}

export type ApplicationStatus = 'pending' | 'enrolled' | 'withdrawn'

export interface Application {
  id: string
  childId: string
  submittedAt: string
  status: ApplicationStatus
  rankedDaycareIds: string[] // index 0 = 1st choice
}

export type EntryStatus = 'active' | 'released' | 'ineligible'

export interface WaitlistEntry {
  id: string
  applicationId: string
  childId: string
  daycareId: string
  rank: number // parent's rank of this daycare, 1 = first choice
  dateAdded: string
  status: EntryStatus
  manualOrder?: number // admin override within tier (audited)
  notes: { by: string; text: string; at: string }[]
  flagged?: boolean
  ineligibleReason?: string
  // Set when an offer on this place expires unanswered for the first time:
  // the daycare's next offer passes over this child, then it clears (Will,
  // 2026-12-17). The count of unanswered offers is derived from the offers.
  skipNextOffer?: boolean
  // When the family was told the child has moved into an age group this
  // daycare doesn't take (SQL: waitlist_entries.age_out_notice_at, 00034).
  ageOutNoticeAt?: string
}

export type TierKind = 'sibling' | 'indigenous' | 'staff_child' | 'neighbourhood' | 'general'
export const TIER_KINDS: TierKind[] = ['sibling', 'indigenous', 'staff_child', 'neighbourhood', 'general']

export interface Tier {
  id: string
  kind: TierKind
  label: string
  description?: string
}

export interface Daycare {
  id: string
  name: string
  description: string
  address: string
  phone: string
  email: string
  hours: string
  fees: string
  subsidyAccepted: boolean
  languages: string[]
  photoEmoji: string
  capacity: Record<AgeGroup, number> // 0 = age group not offered
  tiers: Tier[] // ordered; a 'general' tier catches everyone
}

// Per-age-group availability, always derived from open spots and the
// waitlist (never set by hand). See groupStatus() in waitlist.ts.
export type GroupStatus = 'open' | 'waitlist' | 'not_offered'

export type OfferStatus = 'open' | 'accepted' | 'declined' | 'expired' | 'superseded'

export interface Offer {
  id: string
  waitlistEntryId: string
  childId: string
  daycareId: string
  createdAt: string
  expiresAt: string // server-computed at creation (§4.2.3)
  status: OfferStatus
  // When the family accepted or declined it (SQL: offers.responded_at, 00016).
  respondedAt?: string
  // When the deadline reminder went out (SQL: offers.reminded_at, 00032).
  remindedAt?: string
}

export interface Enrolment {
  id: string
  childId: string
  daycareId: string
  startDate: string
  status: 'active' | 'ended'
}

export interface HoldingFeeRecord {
  id: string
  childId: string
  retainedEntryIds: string[]
  // 'due': the year has ended and the grace period is running (§4.2.4).
  status: 'paid' | 'due' | 'lapsed'
  termStart: string
  termEnd: string
  // When the renewal reminder went out (SQL: holding_fees.reminded_at, 00033).
  remindedAt?: string
}

export type FormFieldType = 'text' | 'date' | 'checkbox' | 'select'

export interface FormField {
  id: string
  label: string
  type: FormFieldType
  required: boolean
  options?: string[]
  system?: boolean // system fields (name, dob…) cannot be removed, only relabelled
}

export interface FormSchema {
  version: number
  fields: FormField[]
}

export interface PolicyTemplate {
  id: string
  name: string
  description: string
  tiers: Omit<Tier, 'id'>[]
}

export interface Settings {
  offerWindowDays: number
  holdingFeeAnnual: number
  graceDays: number
}

export type Channel = 'sms' | 'push' | 'email'

export interface NotificationRecord {
  id: string
  userId: string
  event: string
  body: string
  channels: { channel: Channel; delivered: boolean }[]
  at: string
  read: boolean
}

export interface BroadcastMessage {
  id: string
  funderUserId: string
  recipientUserIds: string[]
  body: string
  at: string
}

export interface AuditEntry {
  id: string
  actor: string
  action: string
  detail: string
  at: string
}

export interface DB {
  users: User[]
  children: Child[]
  applications: Application[]
  entries: WaitlistEntry[]
  daycares: Daycare[]
  offers: Offer[]
  enrolments: Enrolment[]
  holdingFees: HoldingFeeRecord[]
  formSchema: FormSchema
  templates: PolicyTemplate[]
  settings: Settings
  notifications: NotificationRecord[]
  broadcasts: BroadcastMessage[]
  audit: AuditEntry[]
  session: { userId: string | null; grantIndex: number }
  // Request keys of submitted applications, so a submission sent twice
  // makes one (SQL twin: app.application_requests, 00041). Optional: demo
  // data saved before 2026-12-26 has none.
  applicationRequests?: ApplicationRequest[]
}

export interface ApplicationRequest {
  userId: string
  key: string
  applicationId: string
}
