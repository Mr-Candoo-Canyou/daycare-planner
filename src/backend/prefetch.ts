// A page's first reads, started as the app opens, alongside the session
// lookup, instead of after it (2027-01-02). Production only: on Slow 3G's
// 2 s round trip, My family waited 2 s for the session before even asking
// for the family.
//
// Nothing is shown any sooner than before: the page still mounts only once
// the server has answered who is signed in and the role allows the page
// (App.tsx). When it does, its query takes the read started for that person
// instead of asking again (useQuery's `prefetched`). A read is taken once,
// only by the key it was started under (which names the person), only if
// it started recently, only if it hasn't failed, and only if nothing was
// cleared since (a sign-out, or someone else signing in: offlineCopy.ts's
// generation). Anything that would make a page load again (a change on the
// server, a sign-in, the connection coming back) forgets every started read
// (startFirstReads). Otherwise the page asks as it always did.

import { LIVE_REFRESH_MS, STALE_AFTER_MS } from '../components/freshnessRule'
import { copyGeneration } from './offlineCopy'

// A page's first timed refresh comes LIVE_REFRESH_MS after it mounts, and
// data older than STALE_AFTER_MS is marked "As of …" (SPEC §7.3). A read no
// older than the difference (15 s) is refreshed before it would be, so a
// working connection never shows the note (review of 2027-01-02). Plenty
// for a session lookup with a token refresh on a slow connection.
export const PREFETCH_FRESH_MS = STALE_AFTER_MS - LIVE_REFRESH_MS

interface Entry {
  promise: Promise<unknown>
  startedAt: number
  // When it answered (the freshness rule's "synced at", SPEC §7.3).
  answeredAt?: number
  since: number
  failed?: boolean
}

const entries = new Map<string, Entry>()

export function prefetch<T>(key: string, fetcher: () => Promise<T>): void {
  const entry: Entry = { promise: Promise.resolve(), startedAt: Date.now(), since: copyGeneration() }
  entry.promise = fetcher().then((data) => {
    entry.answeredAt = Date.now()
    return data
  })
  // A failed read isn't handed to a page, which asks again itself (after an
  // offline start, the page used to show the start's failure: review of
  // 2027-01-02).
  entry.promise.catch(() => {
    entry.failed = true
  })
  entries.set(key, entry)
}

export interface Taken<T> {
  promise: Promise<T>
  // When it answered, once it has.
  answeredAt: () => number | undefined
}

export function takePrefetched<T>(key: string): Taken<T> | null {
  const entry = entries.get(key)
  entries.delete(key)
  for (const [k, e] of entries) if (Date.now() - e.startedAt > PREFETCH_FRESH_MS) entries.delete(k)
  if (!entry || entry.failed || Date.now() - entry.startedAt > PREFETCH_FRESH_MS || entry.since !== copyGeneration()) return null
  return { promise: entry.promise as Promise<T>, answeredAt: () => entry.answeredAt }
}

// Forget every started read.
export function clearPrefetched(): void {
  entries.clear()
}
