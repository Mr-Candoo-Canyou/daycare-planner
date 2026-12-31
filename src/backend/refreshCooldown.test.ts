import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { forgetFailedRefresh } from './refreshCooldown'

// Against the installed supabase-js, not a stand-in: this fails if a new
// version renames the field forgetFailedRefresh() clears, drops the
// cooldown, or offers a public way past it (then use that instead).

const KEY = 'sb-test-auth-token'
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const user = { id: 'u1', aud: 'authenticated', role: 'authenticated', email: 'ana@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
function session(expiresInS: number, refreshToken: string) {
  const exp = Math.floor(Date.now() / 1000) + expiresInS
  const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', exp, role: 'authenticated' })}.sig`
  return { access_token: jwt, refresh_token: refreshToken, token_type: 'bearer', expires_in: expiresInS, expires_at: exp, user }
}

// A client whose stored sign-in token expired ten minutes ago, and a
// connection that's down until `up` is set.
function setup() {
  const net = { up: false, refreshes: 0 }
  const store = new Map([[KEY, JSON.stringify(session(-600, 'rt-old'))]])
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('/auth/v1/token')) net.refreshes++
    if (!net.up) throw new TypeError('Failed to fetch')
    const body = url.includes('/auth/v1/token') ? session(3600, 'rt-new') : []
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  const sb = createClient('https://test.supabase.co', 'anon-key', {
    global: { fetch },
    auth: {
      storageKey: KEY,
      storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  return { sb, net, store }
}

// Offline: supabase-js tries the refresh several times over about 26 s,
// then gives up.
async function failedOffline({ sb, net }: ReturnType<typeof setup>) {
  const first = sb.auth.getSession()
  await vi.advanceTimersByTimeAsync(30_000)
  const { data, error } = await first
  expect(data.session).toBeNull()
  expect(error?.name).toBe('AuthRetryableFetchError')
  expect(net.refreshes).toBeGreaterThan(1)
  return net.refreshes
}

describe('a failed token refresh, once the connection is back (2026-12-30)', () => {
  beforeEach(() => {
    // supabase-js logs each failed request.
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('supabase-js repeats the failure without asking, by every public route; forgetting it asks at once', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z') })
    const env = setup()
    const { sb, net } = env
    const tries = await failedOffline(env)

    // Back online, a few seconds later: nothing reaches the server.
    net.up = true
    await vi.advanceTimersByTimeAsync(4_000)
    expect((await sb.auth.getSession()).data.session).toBeNull()
    expect((await sb.auth.getUser()).error).not.toBeNull()
    expect((await sb.auth.refreshSession()).error).not.toBeNull()
    expect((await sb.auth.refreshSession({ refresh_token: 'rt-old' })).error).not.toBeNull()
    const stored = JSON.parse(env.store.get(KEY)!)
    expect((await sb.auth.setSession({ access_token: stored.access_token, refresh_token: 'rt-old' })).error).not.toBeNull()
    expect(net.refreshes).toBe(tries)

    // Forgotten: the next call asks, and the session is live.
    expect(forgetFailedRefresh(sb.auth)).toBe(true)
    const { data } = await sb.auth.getSession()
    expect(net.refreshes).toBe(tries + 1)
    expect(data.session?.refresh_token).toBe('rt-new')
    // Nothing left to forget after a success.
    expect(forgetFailedRefresh(sb.auth)).toBe(false)
  })

  it('nothing to forget before a failure, or once the cooldown has run out', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z') })
    const env = setup()
    expect(forgetFailedRefresh(env.sb.auth)).toBe(false)
    const tries = await failedOffline(env)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(forgetFailedRefresh(env.sb.auth)).toBe(false)
    // And supabase-js asks again by itself then.
    env.net.up = true
    expect((await env.sb.auth.getSession()).data.session?.refresh_token).toBe('rt-new')
    expect(env.net.refreshes).toBe(tries + 1)
  })

  it('still offline: forgetting it means one more try, then the failure is kept again', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z') })
    const env = setup()
    const tries = await failedOffline(env)
    expect(forgetFailedRefresh(env.sb.auth)).toBe(true)
    const again = env.sb.auth.getSession()
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await again).error?.name).toBe('AuthRetryableFetchError')
    const after = env.net.refreshes
    expect(after).toBe(2 * tries)
    expect((await env.sb.auth.getSession()).data.session).toBeNull()
    expect(env.net.refreshes).toBe(after)
  })
})
