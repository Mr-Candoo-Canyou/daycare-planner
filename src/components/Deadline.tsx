import { useTranslation } from 'react-i18next'
import { formatTime, formatWeekdayDate, timeLeft } from '../i18n/dates'
import { useLive } from './Freshness'

// Offer deadlines, read the same way by parents and daycares: a weekday,
// date and time on Iqaluit's clock (SPEC §4.2.3 computes them server-side
// in America/Iqaluit), then the calendar days left.

/** "Tue 29 Dec, 10:45 p.m.". */
export function useDeadlineWhen(): (iso: string) => string {
  const { t, i18n } = useTranslation()
  return (iso) => t('deadline.when', '{{day}}, {{time}}', { day: formatWeekdayDate(iso, i18n.language), time: formatTime(iso, i18n.language) })
}

/**
 * "7 days left", "1 day left", or "under a day left" in amber. Nothing
 * while the data around it may be out of date (SPEC §7.3: countdowns are
 * never shown from a copy as if live); the deadline itself still shows.
 */
export function TimeLeft({ iso, separated = false }: { iso: string; separated?: boolean }) {
  const { t } = useTranslation()
  const live = useLive()
  const left = timeLeft(iso)
  if (left.passed || !live) return null
  return (
    <>
      {/* The dot goes with the countdown, so nothing dangles when it's hidden. */}
      {separated && ' · '}
      <span className={`whitespace-nowrap ${left.underADay ? 'font-medium text-amber-800' : ''}`}>
        {left.underADay
          ? t('deadline.underADay', 'under a day left')
          : left.days === 1
            ? t('deadline.oneDay', '1 day left')
            : t('deadline.days', '{{days}} days left', { days: left.days })}
      </span>
    </>
  )
}
