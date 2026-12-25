import { useTranslation } from 'react-i18next'
import { AGE_GROUPS } from '../domain/types'
import type { AgeGroup, GroupStatus } from '../domain/types'
import type { WaitlistBand } from '../domain/waitlist'

// Per-age-group availability (Will, 2026-12-11): always derived from open
// spots, shown to the public as a status only, never as counts.

// Same shape the pages already pass around for `t`.
type TFunction = (key: string, defaultValue: string) => string

const DOT: Record<GroupStatus, string> = {
  open: 'bg-emerald-500',
  waitlist: 'bg-amber-500',
  not_offered: 'bg-slate-300',
}

export function statusLabel(t: TFunction, s: GroupStatus): string {
  switch (s) {
    case 'open':
      return t('availability.open', 'Open')
    case 'waitlist':
      return t('availability.waitlist', 'Waitlist')
    case 'not_offered':
      return t('availability.notOffered', 'Not offered')
  }
}

export function statusMeaning(t: TFunction, s: GroupStatus): string {
  switch (s) {
    case 'open':
      return t('availability.openMeaning', 'Room for new families right now.')
    case 'waitlist':
      return t('availability.waitlistMeaning', 'No room for new families right now. You can still apply and join the waitlist.')
    case 'not_offered':
      return t('availability.notOfferedMeaning', 'This daycare doesn’t take children this age.')
  }
}

/** A public waitlist size, as a range (persona review #9). */
export function waitlistBandLabel(t: TFunction, b: WaitlistBand): string {
  switch (b) {
    case 'none':
      return t('waitlist.bandNone', 'No waitlist')
    case 'under5':
      return t('waitlist.bandUnder5', 'Fewer than 5 waiting')
    case 'from5to9':
      return t('waitlist.band5to9', '5–9 waiting')
    case 'from10to19':
      return t('waitlist.band10to19', '10–19 waiting')
    case 'from20':
      return t('waitlist.band20', '20 or more waiting')
  }
}

export function groupName(t: TFunction, g: AgeGroup): string {
  switch (g) {
    case 'infant':
      return t('ageGroup.infantShort', 'Infant')
    case 'toddler':
      return t('ageGroup.toddlerShort', 'Toddler')
    case 'preschool':
      return t('ageGroup.preschoolShort', 'Preschool')
  }
}

export function groupNameWithAges(t: TFunction, g: AgeGroup): string {
  switch (g) {
    case 'infant':
      return t('ageGroup.infant', 'Infant (0–17 months)')
    case 'toddler':
      return t('ageGroup.toddler', 'Toddler (18–35 months)')
    case 'preschool':
      return t('ageGroup.preschool', 'Preschool (3–5 years)')
  }
}

export function StatusDot({ status, className = '' }: { status: GroupStatus; className?: string }) {
  return <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT[status]} ${className}`} />
}

// Compact three-up strip for directory cards and apply ranking cards.
// Text wraps rather than truncating: cells are ~100 px wide on a phone,
// and translated labels will run longer than the English ones.
// `highlight` outlines the group a particular child needs (the apply page).
export function AvailabilityStrip({ availability, highlight }: { availability: Record<AgeGroup, GroupStatus>; highlight?: AgeGroup }) {
  const { t } = useTranslation()
  return (
    <dl className="grid grid-cols-3 gap-1.5" aria-label={t('availability.stripLabel', 'Availability by age group')}>
      {AGE_GROUPS.map((g) => (
        <div
          key={g}
          className={`min-w-0 rounded-lg px-2 py-1.5 leading-snug break-words ${
            g === highlight ? 'bg-white ring-2 ring-arctic-600' : 'bg-slate-50'
          }`}
        >
          <dt className={`text-sm ${g === highlight ? 'font-medium text-arctic-800' : 'text-slate-500'}`}>
            {groupName(t, g)}
            {g === highlight && <span className="sr-only"> {t('availability.yourGroup', '(your child’s group)')}</span>}
          </dt>
          <dd
            className={`mt-0.5 flex items-start gap-1.5 text-sm font-medium ${
              availability[g] === 'not_offered' ? 'text-slate-500' : 'text-slate-800'
            }`}
          >
            <StatusDot status={availability[g]} className="mt-[0.3rem]" />
            <span className="min-w-0">{statusLabel(t, availability[g])}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}
