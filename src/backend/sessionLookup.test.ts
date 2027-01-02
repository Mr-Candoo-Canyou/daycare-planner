import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

// The production adapter's session lookup, against the installed
// supabase-js with a stand-in server (2027-01-02): the auth server's answer
// and the profile and grants come in one round trip, and nothing that
// depends on the server's answer happens before it.

const URL_ = 'https://test.supabase.co'
const KEY = 'sb-test-auth-token'
const UID = 'u1'
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const user = { id: UID, aud: 'authenticated', role: 'authenticated', email: 'ana@example.test', app_metadata: {}, user_metadata: { name: 'Ana' }, created_at: '2026-01-01T00:00:00Z' }
function storedSession() {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: UID, exp, role: 'authenticated', session_id: 's1' })}.sig`
  return { access_token: jwt, refresh_token: 'rt', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }
}

interface Pending {
  method: string
  path: string
  answer: (status: number, body: unknown) => void
}

// A server that answers only when the test says so, so the test can see
// which requests were sent before any answer came.
function server() {
  const pending: Pending[] = []
  const sent: { method: string; path: string }[] = []
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const path = url.pathname.replace('/rest/v1/', '').replace('/auth/v1/', 'auth:')
    sent.push({ method, path })
    return new Promise<Response>((resolve) => {
      pending.push({
        method,
        path,
        answer: (status, body) =>
          resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' } })),
      })
    })
  })
  // Answers every request waiting now (not those sent in reply).
  const answerAll = (reply: (p: Pending) => [number, unknown]) => {
    for (const p of pending.splice(0)) p.answer(...reply(p))
  }
  return { fetch, sent, pending, answerAll }
}

const rows = (p: Pending): [number, unknown] => {
  if (p.path === 'auth:user') return [200, user]
  if (p.path === 'profiles') return [200, p.method === 'GET' ? [{ id: UID, name: 'Ana Kilabuk', email: 'ana@example.test', mobile: null, willing_to_start_daycare: null }] : null]
  if (p.path === 'daycares') return [200, [{ id: 'dc1', name: 'Aakuluk Daycare' }]]
  return [200, []]
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

async function backendWith(fetch: typeof globalThis.fetch) {
  const store = new Map<string, string>([[KEY, JSON.stringify(storedSession())]])
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  }
  // supabase-js keeps the sign-in in localStorage only in a browser, which
  // it recognises by `window` and `document`.
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: new URL('http://localhost/family'), localStorage: storage }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }))
  vi.stubGlobal('fetch', fetch)
  // Realtime isn't under test: a socket that never opens.
  vi.stubGlobal(
    'WebSocket',
    class {
      readyState = 0
      close() {}
      send() {}
    }
  )
  vi.resetModules()
  const { createSupabaseBackend } = await import('./supabase')
  return { backend: createSupabaseBackend(URL_, 'anon-key'), store }
}

describe('session lookup, production adapter (2027-01-02)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('asks the auth server and reads the profile and grants at the same time', async () => {
    const s = server()
    const { backend } = await backendWith(s.fetch)
    const lookup = backend.getSession()
    await flush()
    // Before any answer: all four are on their way.
    expect(s.sent.map((r) => r.path).sort()).toEqual(['auth:user', 'daycares', 'profiles', 'role_grants'])
    s.answerAll(rows)
    const session = await lookup
    expect(session?.name).toBe('Ana Kilabuk')
    expect(session?.grants).toEqual([{ role: 'parent' }])
    // One round trip: nothing more was asked for.
    expect(s.sent).toHaveLength(4)
  })

  it('nothing is returned before the auth server has answered', async () => {
    const s = server()
    const { backend } = await backendWith(s.fetch)
    let settled = false
    const lookup = backend.getSession().then((v) => ((settled = true), v))
    await flush()
    // The rows arrive first; the auth server is still thinking.
    for (const p of s.pending.splice(0).filter((p) => p.path !== 'auth:user' || (s.pending.push(p), false))) p.answer(...rows(p))
    await flush()
    expect(settled).toBe(false)
    s.answerAll(rows)
    expect((await lookup)?.userId).toBe(UID)
  })

  it('a first sign-in creates the profile only once the auth server has answered', async () => {
    const s = server()
    const { backend } = await backendWith(s.fetch)
    const lookup = backend.getSession()
    await flush()
    // No profile row yet; the auth server hasn't answered.
    for (const p of s.pending.splice(0).filter((p) => p.path !== 'auth:user' || (s.pending.push(p), false)))
      p.answer(...(p.path === 'profiles' ? ([200, []] as [number, unknown]) : rows(p)))
    await flush()
    expect(s.sent.filter((r) => r.method === 'POST')).toHaveLength(0)
    s.answerAll(rows)
    await flush()
    expect(s.sent.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['profiles'])
    s.answerAll(rows)
    expect((await lookup)?.name).toBe('Ana')
  })

  it('a sign-in the server no longer holds is nobody, and no profile is created', async () => {
    const s = server()
    const { backend, store } = await backendWith(s.fetch)
    const lookup = backend.getSession()
    await flush()
    s.answerAll((p) => (p.path === 'auth:user' ? [403, { code: 'session_not_found', msg: 'Session not found' }] : p.path === 'profiles' ? [200, []] : rows(p)))
    expect(await lookup).toBeNull()
    await flush()
    expect(s.sent.filter((r) => r.method === 'POST')).toHaveLength(0)
    expect(store.has(KEY)).toBe(false)
  })

  it('the sign-in supabase-js finds on starting isn’t a change: nothing reloads, started reads are kept', async () => {
    const s = server()
    const { backend } = await backendWith(s.fetch)
    const changed = vi.fn()
    backend.subscribe(changed)
    const lookup = backend.getSession()
    await flush()
    s.answerAll(rows)
    expect((await lookup)?.userId).toBe(UID)
    await flush()
    expect(changed).not.toHaveBeenCalled()
  })

  it('an unread count that fails is an error, not "0 unread"', async () => {
    const s = server()
    const { backend } = await backendWith(s.fetch)
    const count = backend.unreadCount()
    const failed = expect(count).rejects.toBeTruthy()
    for (let i = 0; i < 50 && !s.pending.length; i++) await flush()
    // 400: not retried by supabase-js.
    s.answerAll(() => [400, { message: 'bad request' }])
    await failed
  })

  it('when the auth server can’t be reached, the lookup fails (not signed out) and the early reads raise nothing', async () => {
    const s = server()
    const { backend } = await backendWith(s.fetch)
    const unhandled = vi.fn()
    // Node's, under vitest (the app's types are the browser's).
    const proc = (globalThis as unknown as { process: { on(e: string, f: () => void): void; off(e: string, f: () => void): void } }).process
    proc.on('unhandledRejection', unhandled)
    try {
      const lookup = backend.getSession()
      await flush()
      for (const p of s.pending.splice(0)) p.answer(p.path === 'auth:user' ? 503 : 500, { message: 'down' })
      await expect(lookup).rejects.toBeTruthy()
      await flush()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      proc.off('unhandledRejection', unhandled)
    }
  })
})
