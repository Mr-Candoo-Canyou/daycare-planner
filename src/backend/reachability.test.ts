import { describe, it, expect, vi, afterEach } from 'vitest'
import { fetchWithTimeout } from './fetchTimeout'
import { STALLED_MS, onUnreachable, unreachable, watchReachability } from './reachability'

// A fetch that never answers on its own, but rejects when its signal aborts.
const hanging: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
  })
const answering = (status = 200): typeof fetch => async () => new Response('[]', { status })
const dropped: typeof fetch = async () => {
  throw new TypeError('Failed to fetch')
}

// Leaves the module's state as "reachable" for the next test.
async function answered() {
  await watchReachability(answering())('https://example.test/')
  expect(unreachable()).toBe(false)
}

describe('whether the server can be reached (offline start, 2026-12-28)', () => {
  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    await answered()
  })

  it('a dropped connection makes it unreachable, and says so once; any answer, even an error status, ends it', async () => {
    const heard = vi.fn()
    const off = onUnreachable(heard)
    await answered()
    await expect(watchReachability(dropped)('https://example.test/')).rejects.toThrow('Failed to fetch')
    expect(unreachable()).toBe(true)
    await expect(watchReachability(dropped)('https://example.test/')).rejects.toThrow()
    expect(heard).toHaveBeenCalledTimes(1)
    await watchReachability(answering(500))('https://example.test/')
    expect(unreachable()).toBe(false)
    off()
    await expect(watchReachability(dropped)('https://example.test/')).rejects.toThrow()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('a request with no answer after STALLED_MS makes it unreachable while it waits', async () => {
    vi.useFakeTimers()
    const heard = vi.fn()
    const off = onUnreachable(heard)
    let answer: (r: Response) => void = () => {}
    const slow: typeof fetch = () => new Promise((resolve) => (answer = resolve))
    const p = watchReachability(slow)('https://example.test/')
    await vi.advanceTimersByTimeAsync(STALLED_MS - 1)
    expect(unreachable()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(unreachable()).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
    answer(new Response('[]'))
    await p
    expect(unreachable()).toBe(false)
    off()
  })

  it('a request its caller cancelled says nothing; one fetchWithTimeout gave up on counts', async () => {
    const own = new AbortController()
    const p = watchReachability(fetchWithTimeout(hanging, 50))('https://example.test/', { signal: own.signal })
    own.abort(new Error('cancelled by caller'))
    await expect(p).rejects.toThrow('cancelled by caller')
    expect(unreachable()).toBe(false)
    await expect(watchReachability(fetchWithTimeout(hanging, 50))('https://example.test/')).rejects.toThrow(/No answer/)
    expect(unreachable()).toBe(true)
  })

  it('the browser saying it is offline is enough', () => {
    vi.stubGlobal('navigator', { onLine: false })
    expect(unreachable()).toBe(true)
    vi.stubGlobal('navigator', { onLine: true })
    expect(unreachable()).toBe(false)
  })
})
