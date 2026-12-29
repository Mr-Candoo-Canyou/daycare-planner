import { describe, it, expect } from 'vitest'
import { freshness, LIVE_REFRESH_MS, STALE_AFTER_MS } from './freshnessRule'

describe('freshness rule (SPEC §7.3)', () => {
  const now = Date.parse('2026-12-25T23:00:00Z')

  it('is live within 60 s of the last sync, online, with no failed refresh', () => {
    expect(freshness({ syncedAt: now - STALE_AFTER_MS, error: null }, now, true)).toBe('live')
    expect(freshness({ syncedAt: now - STALE_AFTER_MS - 1, error: null }, now, true)).toBe('old')
  })

  it('is out of date while offline or after a refresh failed, however recent the data', () => {
    expect(freshness({ syncedAt: now, error: null }, now, false)).toBe('offline')
    expect(freshness({ syncedAt: now, error: 'Failed to fetch' }, now, true)).toBe('failed')
    expect(freshness({ syncedAt: now, error: 'Failed to fetch' }, now, false)).toBe('offline')
  })

  it('never shows the copy kept on the phone as live, however recent, until an answer comes (2026-12-28)', () => {
    expect(freshness({ syncedAt: now, error: null, kept: true }, now, true)).toBe('old')
    expect(freshness({ syncedAt: now, error: null, kept: true }, now, false)).toBe('offline')
    expect(freshness({ syncedAt: now, error: 'Failed to fetch', kept: true }, now, true)).toBe('failed')
    expect(freshness({ syncedAt: now, error: null, kept: false }, now, true)).toBe('live')
  })

  it('leaves a page that has shown nothing yet to its own loading or error state', () => {
    expect(freshness({ syncedAt: null, error: 'Failed to fetch' }, now, false)).toBe('live')
  })

  it('refreshes live views often enough that a working connection never reads as stale', () => {
    expect(LIVE_REFRESH_MS).toBeLessThan(STALE_AFTER_MS)
  })
})
