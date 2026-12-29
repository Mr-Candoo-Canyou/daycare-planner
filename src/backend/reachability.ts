// Whether the server can be reached, as far as the app can tell without
// waiting for it. While it can't, pages show the copies kept on the phone
// (offlineCopy.ts) at once, marked "As of …", and their loads go on trying
// in the background. Before this (measured 2026-12-26), a copy showed only
// once supabase-js had given up: about 26 s when the sign-in token had
// expired (it retries the token refresh eight times, and holds every other
// call meanwhile) and about 7 s for a table read (three more attempts).
//
// Unreachable: the browser says it's offline, or the latest request failed
// without an answer (a dropped connection, or none within STALLED_MS: a
// stalled connection, the usual way a weak signal fails) and nothing has
// answered since. Any answer, an error status included, means the server
// was reached. `navigator.onLine` alone isn't enough: on Wi-Fi with no
// internet behind it, it stays true.

export const STALLED_MS = 8_000

let failing = false
const listeners = new Set<() => void>()

export function unreachable(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  return failing
}

function setFailing(value: boolean) {
  if (failing === value) return
  failing = value
  if (value) listeners.forEach((cb) => cb())
}

/** Calls `cb` whenever the server becomes unreachable, or the browser goes offline. */
export function onUnreachable(cb: () => void): () => void {
  listeners.add(cb)
  const w = typeof window === 'undefined' ? null : window
  w?.addEventListener('offline', cb)
  return () => {
    listeners.delete(cb)
    w?.removeEventListener('offline', cb)
  }
}

/**
 * Wraps fetch so every request says whether the server answered. A request
 * its caller cancelled says nothing. Put it outside fetchWithTimeout(), so
 * a request that times out there counts as unanswered.
 */
export function watchReachability(base: typeof fetch): typeof fetch {
  return (input, init) => {
    const stalled = setTimeout(() => setFailing(true), STALLED_MS)
    return base(input, init).then(
      (res) => {
        clearTimeout(stalled)
        setFailing(false)
        return res
      },
      (e: unknown) => {
        clearTimeout(stalled)
        if (!init?.signal?.aborted) setFailing(true)
        throw e
      }
    )
  }
}
