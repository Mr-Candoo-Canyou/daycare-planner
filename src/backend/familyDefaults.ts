import type { FamilyChild } from './types'
import { PER_DAYCARE_CRITERIA } from '../domain/types'

// My family can open from a copy kept on the phone (offlineCopy.ts), and a
// copy written by an older build lacks what was added since. Shown as is,
// the page threw on the first missing field and went blank, offline, where
// the copy is meant to help (review of 2027-01-01). Fill them in:
// `leftPlaces` (W-7), `enrolledDaycare` (W-5), and per-daycare priority
// answers (W-1), where a plain yes from before doesn't say which daycare,
// so it counts as none until the next live load replaces the copy.
export function withFamilyDefaults(c: FamilyChild): FamilyChild {
  const criteria: FamilyChild['criteria'] = { indigenous: !!c.criteria?.indigenous }
  for (const k of PER_DAYCARE_CRITERIA) {
    const v = (c.criteria as Record<string, unknown> | undefined)?.[k]
    criteria[k] = Array.isArray(v) ? (v as string[]) : []
  }
  return {
    ...c,
    criteria,
    offers: c.offers ?? [],
    positions: c.positions ?? [],
    inactivePlaces: c.inactivePlaces ?? [],
    leftDaycareIds: c.leftDaycareIds ?? [],
    leftPlaces: c.leftPlaces ?? [],
    ineligibleDaycareIds: c.ineligibleDaycareIds ?? [],
    enrolledDaycare: c.enrolledDaycare ?? null,
    formData: c.formData ?? {},
  }
}
