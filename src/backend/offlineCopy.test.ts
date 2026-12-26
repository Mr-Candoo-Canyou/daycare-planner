import { describe, it, expect } from 'vitest'
import { clearCopies, fingerprint, readCopy, removeCopy, writeCopy } from './offlineCopy'

// An in-memory stand-in for localStorage.
function memory() {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  }
}

describe('the copy kept on the phone (SPEC §7.1; Will, 2026-12-26)', () => {
  it('keeps a copy with the time it was fetched, and gives it back', () => {
    const s = memory()
    writeCopy('family:u1', [{ name: 'Maata' }], 1700000000000, s)
    expect(readCopy('family:u1', s)).toEqual({ data: [{ name: 'Maata' }], at: 1700000000000 })
    expect(readCopy('family:u2', s)).toBeNull()
  })

  it('sign-out removes every copy and nothing else', () => {
    const s = memory()
    writeCopy('session', { userId: 'u1' }, 1, s)
    writeCopy('family:u1', [], 1, s)
    writeCopy('pending-request:u1', { key: 'k' }, 1, s)
    s.setItem('idn-db-v1', 'the demo')
    s.setItem('sb-host-auth-token', 'supabase’s own')
    clearCopies(s)
    expect([...s.raw.keys()].sort()).toEqual(['idn-db-v1', 'sb-host-auth-token'])
    writeCopy('x', 1, 1, s)
    removeCopy('x', s)
    expect(readCopy('x', s)).toBeNull()
  })

  it('never breaks the page: unreadable, full or missing storage means no copy', () => {
    const s = memory()
    s.setItem('idn-copy-v1:bad', '{not json')
    expect(readCopy('bad', s)).toBeNull()
    const full = { ...memory(), setItem: () => { throw new Error('QuotaExceededError') } }
    expect(() => writeCopy('family:u1', [1], 1, full)).not.toThrow()
    expect(readCopy('family:u1', null)).toBeNull()
    expect(() => clearCopies(null)).not.toThrow()
  })

  it('fingerprints a child without keeping their name', () => {
    const a = fingerprint('new:maata qanatsiaq|2025-10-26')
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(a).toBe(fingerprint('new:maata qanatsiaq|2025-10-26'))
    expect(a).not.toBe(fingerprint('new:maata qanatsiaq|2025-10-27'))
    expect(a).not.toContain('maata')
  })
})
