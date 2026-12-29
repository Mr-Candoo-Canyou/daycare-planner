import { describe, it, expect, vi } from 'vitest'
import { clearCopies, copiesBelongTo, copyGeneration, copyOwner, fingerprint, readCopy, removeCopy, writeCopy } from './offlineCopy'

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
    writeCopy('family:u1', [{ name: 'Maata' }], { at: 1700000000000, store: s })
    expect(readCopy('family:u1', s)).toEqual({ data: [{ name: 'Maata' }], at: 1700000000000 })
    expect(readCopy('family:u2', s)).toBeNull()
  })

  it('sign-out removes every copy and nothing else', () => {
    const s = memory()
    writeCopy('session', { userId: 'u1' }, { at: 1, store: s })
    writeCopy('family:u1', [], { at: 1, store: s })
    writeCopy('pending-request:u1', { key: 'k' }, { at: 1, store: s })
    s.setItem('idn-db-v1', 'the demo')
    s.setItem('sb-host-auth-token', 'supabase’s own')
    clearCopies(s)
    expect([...s.raw.keys()].sort()).toEqual(['idn-db-v1', 'sb-host-auth-token'])
    writeCopy('x', 1, { at: 1, store: s })
    removeCopy('x', s)
    expect(readCopy('x', s)).toBeNull()
  })

  it('never breaks the page: unreadable, full or missing storage means no copy', () => {
    const s = memory()
    s.setItem('idn-copy-v1:bad', '{not json')
    expect(readCopy('bad', s)).toBeNull()
    const full = { ...memory(), setItem: () => { throw new Error('QuotaExceededError') } }
    expect(() => writeCopy('family:u1', [1], { at: 1, store: full })).not.toThrow()
    expect(readCopy('family:u1', null)).toBeNull()
    expect(() => clearCopies(null)).not.toThrow()
  })

  it('keeps only the signed-in person’s copies: signing in over another account never shows the first one’s', () => {
    const s = memory()
    clearCopies(s)
    writeCopy('session', { userId: 'a', grants: [{ role: 'parent' }] }, { at: 1, store: s })
    writeCopy('family:a', ['Maata'], { at: 1, store: s })
    writeCopy('notifications:a', [], { at: 1, store: s })
    writeCopy('pending-request:a', { key: 'k' }, { at: 1, store: s })
    s.setItem('idn-active-grant', '0')
    copiesBelongTo('a', s)
    expect(s.raw.size).toBe(5)
    // B signs in on the same phone, with no sign-out in between.
    copiesBelongTo('b', s)
    expect(copyOwner()).toBe('b')
    expect([...s.raw.keys()]).toEqual(['idn-active-grant'])
    // And nothing of A's can be kept while B is signed in.
    writeCopy('family:a', ['Maata'], { store: s })
    writeCopy('session', { userId: 'a', grants: [] }, { store: s })
    expect(readCopy('family:a', s)).toBeNull()
    expect(readCopy('session', s)).toBeNull()
    writeCopy('family:b', ['Bobby'], { at: 2, store: s })
    expect(readCopy('family:b', s)).toEqual({ data: ['Bobby'], at: 2 })
    clearCopies(s)
    expect(copyOwner()).toBeNull()
  })

  it('an answer still on its way when copies are cleared, or the person changes, is not kept', () => {
    const s = memory()
    clearCopies(s)
    copiesBelongTo('a', s)
    // A read starts, then the family signs out before it lands.
    let since = copyGeneration()
    clearCopies(s)
    writeCopy('session', { userId: 'a', grants: [] }, { since, store: s })
    writeCopy('family:a', ['Maata'], { since, store: s })
    expect(s.raw.size).toBe(0)
    // A read starts, then someone else signs in before it lands.
    copiesBelongTo('a', s)
    since = copyGeneration()
    copiesBelongTo('b', s)
    writeCopy('family:a', ['Maata'], { since, store: s })
    expect(s.raw.size).toBe(0)
    // The same person again (a token refresh) drops nothing on its way.
    since = copyGeneration()
    copiesBelongTo('b', s)
    writeCopy('family:b', ['Bobby'], { since, store: s })
    expect(readCopy('family:b', s)?.data).toEqual(['Bobby'])
    clearCopies(s)
  })

  it('the kept session shows before the server answers only for the person Supabase has stored as signed in (2026-12-28)', async () => {
    // A fresh module: no auth event yet in this page load, as on a cold start offline.
    vi.resetModules()
    const m = await import('./offlineCopy')
    const s = memory()
    const put = (data: unknown) => s.setItem('idn-copy-v1:session', JSON.stringify({ data, at: 1 }))
    const a = { userId: 'a', grants: [{ role: 'parent' }] }
    put(a)
    expect(m.copyOwner()).toBeUndefined()
    expect(m.sessionCopyFor('a', s)).toEqual(a)
    // Someone else is stored as signed in, or nobody is.
    expect(m.sessionCopyFor('b', s)).toBeNull()
    expect(m.sessionCopyFor(null, s)).toBeNull()
    // Malformed copies never show.
    put({ userId: 'a', grants: [] })
    expect(m.sessionCopyFor('a', s)).toBeNull()
    put({ grants: [{ role: 'parent' }] })
    expect(m.sessionCopyFor('a', s)).toBeNull()
    put('a')
    expect(m.sessionCopyFor('a', s)).toBeNull()
    // An auth event in this page load decides: the same person, yes; after a
    // sign-out or someone else's sign-in, never, even if a copy were left.
    put(a)
    m.copiesBelongTo('a', s)
    expect(m.sessionCopyFor('a', s)).toEqual(a)
    m.clearCopies(s)
    put(a)
    expect(m.sessionCopyFor('a', s)).toBeNull()
    m.copiesBelongTo('b', s)
    put(a)
    expect(m.sessionCopyFor('a', s)).toBeNull()
    m.clearCopies(s)
  })

  it('fingerprints a child without keeping their name', () => {
    const a = fingerprint('new:maata qanatsiaq|2025-10-26')
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(a).toBe(fingerprint('new:maata qanatsiaq|2025-10-26'))
    expect(a).not.toBe(fingerprint('new:maata qanatsiaq|2025-10-27'))
    expect(a).not.toContain('maata')
  })
})
