import { describe, expect, it } from 'vitest'
import { formatDate, formatDay, formatTime, formatWeekdayDate, iqaluitStamp, timeLeft } from './dates'

// Tue 22 Dec 2026, 10:49 p.m. in Iqaluit (UTC−5): already Wednesday in UTC.
const NOW = Date.parse('2026-12-23T03:49:00Z')

describe('friendly dates on Iqaluit time', () => {
  it('uses Iqaluit’s calendar, not the device’s or UTC', () => {
    expect(formatWeekdayDate('2026-12-23T03:49:00Z', 'en')).toBe('Tue 22 Dec')
    expect(formatDate('2026-12-23T03:49:00Z', 'en')).toBe('22 Dec 2026')
    expect(formatTime('2026-12-23T03:49:00Z', 'en')).toBe('10:49 p.m.')
  })
  it('stamps a CSV row in Iqaluit time, 24-hour', () => {
    expect(iqaluitStamp('2026-12-23T03:49:00Z')).toBe('2026-12-22 22:49')
    expect(iqaluitStamp('2026-07-01T04:05:00Z')).toBe('2026-07-01 00:05')
  })
  it('shows a date-only value (a birthday) as that day, not the day before', () => {
    // As an instant, 2025-10-25 is midnight UTC: still the 24th in Iqaluit.
    expect(formatDate('2025-10-25', 'en')).toBe('24 Oct 2025')
    expect(formatDay('2025-10-25', 'en')).toBe('25 Oct 2025')
  })
})

describe('timeLeft', () => {
  it('counts calendar days, so a new 7-day offer has 7 days left', () => {
    expect(timeLeft('2026-12-30T03:49:00Z', NOW)).toEqual({ passed: false, underADay: false, days: 7 })
  })
  it('says "under a day" for the last 24 hours, even across midnight', () => {
    expect(timeLeft('2026-12-23T14:00:00Z', NOW)).toEqual({ passed: false, underADay: true, days: 1 })
  })
  it('agrees with the weekday shown: due Thursday morning is 2 days from Tuesday night', () => {
    expect(timeLeft('2026-12-24T13:00:00Z', NOW)).toEqual({ passed: false, underADay: false, days: 2 })
  })
  it('reports a passed deadline', () => {
    expect(timeLeft('2026-12-23T03:48:00Z', NOW).passed).toBe(true)
  })
})
