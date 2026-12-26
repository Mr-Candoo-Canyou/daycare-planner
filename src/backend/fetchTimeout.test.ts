import { describe, it, expect, vi, afterEach } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { fetchWithTimeout } from './fetchTimeout'

// A fetch that never answers on its own, but rejects when its signal aborts.
const hanging: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
  })

describe('request time limit (SPEC §7.3)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('fails a request that gets no answer within the limit', async () => {
    vi.useFakeTimers()
    const p = fetchWithTimeout(hanging, 30_000)('https://example.test/rest/v1/children')
    const caught = p.catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(29_999)
    let settled = false
    void caught.then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(String(await caught)).toMatch(/No answer after 30 s/)
  })

  it('passes answers through, and still honours the caller’s own abort', async () => {
    const ok = fetchWithTimeout(async () => new Response('[]'), 30_000)
    expect(await (await ok('https://example.test/')).text()).toBe('[]')
    const own = new AbortController()
    const p = fetchWithTimeout(hanging, 30_000)('https://example.test/', { signal: own.signal })
    own.abort(new Error('cancelled by caller'))
    await expect(p).rejects.toThrow('cancelled by caller')
  })

  it('makes supabase-js give up at the limit, without its read retries', async () => {
    // supabase-js retries a failed read three more times (1, 2 and 4 s
    // apart) unless the failure is an AbortError: 30 s became about 127 s.
    let attempts = 0
    const counting: typeof fetch = (input, init) => {
      attempts++
      return hanging(input, init)
    }
    const sb = createClient('https://example.test', 'anon-key', {
      global: { fetch: fetchWithTimeout(counting, 50) },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const t0 = Date.now()
    const { error } = await sb.from('notifications').select('*')
    expect(error?.message).toMatch(/No answer after 0\.05 s/)
    expect(attempts).toBe(1)
    expect(Date.now() - t0).toBeLessThan(900)
  })
})
