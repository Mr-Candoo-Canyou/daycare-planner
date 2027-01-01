import { describe, expect, it } from 'vitest'
import { formatMobile, normalizeMobile } from './phone'
import { channelsFor } from '../../supabase/functions/_shared/channels.ts'

// The same cases as the DB test for app.normalize_mobile() (00051).
export const MOBILE_CASES: [string, string | null | false][] = [
  ['867-222-0001', '+18672220001'],
  ['(867) 222 0001', '+18672220001'],
  ['1 867 222 0001', '+18672220001'],
  ['+1 867.222.0001', '+18672220001'],
  ['+44 7700 900123', '+447700900123'],
  ['  ', null],
  ['', null],
  ['222 0001', false],
  ['067 222 0001', false],
  ['2 867 222 0001', false],
  ['+0 867 222 0001', false],
  ['867 222 0001 ext 4', false],
  ['+1234567', false],
  // 00052: +1 needs exactly 11 digits; Unicode spaces are spaces.
  ['+1 867 222 000', false],
  ['+1 867 222 00011', false],
  ['+1 067 222 0001', false],
  ['\t', null],
  ['\u00a0', null],
  ['867\u00a0222\u00a00001', '+18672220001'],
  ['867\u202f222\u202f0001', '+18672220001'],
  ['\ufeff867-222-0001', '+18672220001'],
]

describe('mobile numbers (W-2)', () => {
  it('are stored one way, whatever was typed', () => {
    for (const [input, want] of MOBILE_CASES) {
      const got = normalizeMobile(input)
      expect(want === false ? !got.ok : got.ok && got.value === want, `${JSON.stringify(input)} → ${JSON.stringify(got)}`).toBe(true)
    }
  })
  it('read back with spaces', () => {
    expect(formatMobile('+18672220001')).toBe('+1 867 222 0001')
    expect(formatMobile('+447700900123')).toBe('+447700900123')
  })
})

describe('notification channels (SPEC §4.2.3, W-2)', () => {
  const none = { sms: false, push: false, email: false }
  it('follow the person’s choice for ordinary events', () => {
    expect(channelsFor('application', { sms: true, push: false, email: true }, true)).toEqual({ sms: true, push: false, email: true })
    expect(channelsFor('fee_due', none, true)).toEqual(none)
  })
  it('go to every channel the person has for a spot offer and its deadline reminder', () => {
    expect(channelsFor('offer', none, true)).toEqual({ sms: true, push: true, email: true })
    expect(channelsFor('offer_reminder', none, false)).toEqual({ sms: false, push: true, email: true })
  })
  it('never text without a mobile number', () => {
    expect(channelsFor('application', { sms: true, push: true, email: true }, false).sms).toBe(false)
  })
})
