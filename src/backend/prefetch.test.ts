import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { clearPrefetched, prefetch, PREFETCH_FRESH_MS, takePrefetched } from './prefetch'
import { clearCopies, copiesBelongTo } from './offlineCopy'
import { LIVE_REFRESH_MS, STALE_AFTER_MS } from '../components/freshnessRule'

describe('first reads started as the app opens (2027-01-02)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-02T04:00:00Z') })
    clearPrefetched()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is taken once, by its own key only', async () => {
    const fetcher = vi.fn(async () => ['Maata'])
    prefetch('family:u1', fetcher)
    expect(takePrefetched('family:u2')).toBeNull()
    const taken = takePrefetched<string[]>('family:u1')
    expect(await taken?.promise).toEqual(['Maata'])
    expect(takePrefetched('family:u1')).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('says when it answered, not when it was taken', async () => {
    let answer: (v: number) => void = () => {}
    prefetch('unread:u1', () => new Promise<number>((r) => (answer = r)))
    await vi.advanceTimersByTimeAsync(2_000)
    answer(3)
    await vi.advanceTimersByTimeAsync(0)
    const answeredAt = Date.now()
    await vi.advanceTimersByTimeAsync(5_000)
    const taken = takePrefetched<number>('unread:u1')
    expect(await taken?.promise).toBe(3)
    expect(taken?.answeredAt()).toBe(answeredAt)
  })

  it('not once it is older than the limit, which keeps "As of" off a working connection', async () => {
    // Taken at the limit, its first refresh (45 s after the page mounts)
    // still comes before the 60 s after which data is marked out of date.
    expect(PREFETCH_FRESH_MS + LIVE_REFRESH_MS).toBeLessThanOrEqual(STALE_AFTER_MS)
    prefetch('family:u1', async () => [])
    await vi.advanceTimersByTimeAsync(PREFETCH_FRESH_MS + 1)
    expect(takePrefetched('family:u1')).toBeNull()
  })

  it('not after a sign-out, or once someone else is signed in', async () => {
    copiesBelongTo('u1', null)
    prefetch('family:u1', async () => [])
    clearCopies(null)
    expect(takePrefetched('family:u1')).toBeNull()

    copiesBelongTo('u1', null)
    prefetch('family:u1', async () => [])
    copiesBelongTo('u2', null)
    expect(takePrefetched('family:u1')).toBeNull()
  })

  it('still good when the server names the person it was started for', async () => {
    clearCopies(null)
    prefetch('family:u1', async () => ['Maata'])
    // The session lookup answers: the same person.
    copiesBelongTo('u1', null)
    expect(await takePrefetched('family:u1')?.promise).toEqual(['Maata'])
  })

  it('not after it has failed, and a failure raises nothing meanwhile', async () => {
    const unhandled = vi.fn()
    const proc = (globalThis as unknown as { process: { on(e: string, f: () => void): void; off(e: string, f: () => void): void } }).process
    proc.on('unhandledRejection', unhandled)
    // Real timers: Node reports an unhandled rejection after a real tick.
    vi.useRealTimers()
    try {
      prefetch('family:u1', async () => {
        throw new Error('offline')
      })
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).not.toHaveBeenCalled()
      // The page asks again itself (after an offline start, it used to show the failure).
      expect(takePrefetched('family:u1')).toBeNull()
    } finally {
      proc.off('unhandledRejection', unhandled)
    }
  })
})
