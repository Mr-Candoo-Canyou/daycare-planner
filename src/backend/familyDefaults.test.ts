import { describe, expect, it } from 'vitest'
import { withFamilyDefaults } from './familyDefaults'
import type { FamilyChild } from './types'

describe('a My family copy kept by an older build', () => {
  it('gets the fields added since, so the page can show it', () => {
    // As a build from before 2027-01-01 kept it: no leftPlaces or
    // enrolledDaycare, and yes/no priority answers.
    const old = {
      childId: 'c1',
      name: 'Maata Qanatsiaq',
      criteria: { indigenous: true, sibling: true, staffChild: false },
      positions: [],
      offers: [],
      inactivePlaces: [],
      leftDaycareIds: ['d2'],
    } as unknown as FamilyChild
    const c = withFamilyDefaults(old)
    expect(c.leftPlaces).toEqual([])
    expect(c.enrolledDaycare).toBeNull()
    expect(c.criteria).toEqual({ indigenous: true, sibling: [], staffChild: [], neighbourhood: [] })
    expect(c.leftDaycareIds).toEqual(['d2'])
  })
  it('leaves a current one as it is', () => {
    const now = withFamilyDefaults({
      childId: 'c1',
      criteria: { indigenous: false, sibling: ['d1'], staffChild: [], neighbourhood: ['d2'] },
      leftPlaces: [{ daycareId: 'd3', daycareName: 'Nanuq' }],
      enrolledDaycare: { id: 'd1', phone: '1', email: 'e' },
    } as unknown as FamilyChild)
    expect(now.criteria.sibling).toEqual(['d1'])
    expect(now.leftPlaces).toHaveLength(1)
    expect(now.enrolledDaycare?.id).toBe('d1')
  })
})
