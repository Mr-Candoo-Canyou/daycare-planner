import { describe, it, expect, vi, afterEach } from 'vitest'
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
})
