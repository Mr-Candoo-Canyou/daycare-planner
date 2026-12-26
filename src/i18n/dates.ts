// Friendly dates, always on Iqaluit's clock (America/Iqaluit), whatever
// time zone the device is set to. House style is day before month
// ("Thu 24 Dec"), so English uses the en-GB date pattern; times use the
// Canadian pattern ("10:34 p.m."). Other languages use their own patterns.

const TZ = 'America/Iqaluit'
const DAY_MS = 24 * 60 * 60 * 1000

function dateLocale(lang: string): string {
  return lang === 'en' || lang.startsWith('en-') ? 'en-GB' : lang
}

function timeLocale(lang: string): string {
  return lang === 'en' || lang.startsWith('en-') ? 'en-CA' : lang
}

/** "Thu 24 Dec". */
export function formatWeekdayDate(iso: string, lang: string): string {
  return new Intl.DateTimeFormat(dateLocale(lang), { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ }).format(new Date(iso))
}

/** "24 Dec 2026". */
export function formatDate(iso: string, lang: string): string {
  return new Intl.DateTimeFormat(dateLocale(lang), { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }).format(new Date(iso))
}

/**
 * A date-only value ("2027-02-25": a birthday, a desired start date) as
 * "25 Feb 2027". Read at noon UTC, so Iqaluit's clock doesn't turn it into
 * the day before.
 */
export function formatDay(day: string, lang: string): string {
  return formatDate(`${day.slice(0, 10)}T12:00:00Z`, lang)
}

/** "10:34 p.m.". */
export function formatTime(iso: string, lang: string): string {
  return new Intl.DateTimeFormat(timeLocale(lang), { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(iso))
}

const stamp = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: TZ,
})
/** "2026-12-24 22:49" on Iqaluit's clock, for files people sort and filter (a CSV). */
export function iqaluitStamp(iso: string): string {
  const p = Object.fromEntries(stamp.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`
}

const isoDay = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: TZ })
/** Days since 1970 of the date on Iqaluit's calendar at that moment. */
function iqaluitDayNumber(ms: number): number {
  return Date.parse(isoDay.format(ms)) / DAY_MS
}

/**
 * Time left before a deadline, for wording such as "2 days left".
 * `days` counts calendar days on Iqaluit's clock, so it agrees with the
 * weekday shown: an offer made Tuesday evening and due next Tuesday evening
 * has 7 days left. `underADay` is for the last 24 hours, when "1 day left"
 * would mislead.
 */
export function timeLeft(iso: string, nowMs: number = Date.now()): { passed: boolean; underADay: boolean; days: number } {
  const end = new Date(iso).getTime()
  const ms = end - nowMs
  if (ms <= 0) return { passed: true, underADay: false, days: 0 }
  return { passed: false, underADay: ms < DAY_MS, days: iqaluitDayNumber(end) - iqaluitDayNumber(nowMs) }
}
