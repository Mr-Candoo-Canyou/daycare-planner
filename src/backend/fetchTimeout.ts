// A time limit for every request to Supabase. On a flaky mobile connection
// a request can hang with no answer and no error; a live view then waited
// for it indefinitely, its timed refresh held back, with nothing to tap.
// After the limit the request fails like any dropped connection, so the
// page says it couldn't be brought up to date and offers "Try again"
// (SPEC §7.3). Built from AbortController and setTimeout rather than
// AbortSignal.timeout()/any(), which Android WebView 100 (SPEC §7.8)
// doesn't have. Realtime uses a websocket and isn't affected.

export const REQUEST_TIMEOUT_MS = 30_000

export function fetchWithTimeout(
  base: typeof fetch = (...args) => fetch(...args),
  ms: number = REQUEST_TIMEOUT_MS
): typeof fetch {
  return (input, init = {}) => {
    const controller = new AbortController()
    const outer = init.signal
    const forward = () => controller.abort(outer?.reason)
    if (outer) {
      if (outer.aborted) forward()
      else outer.addEventListener('abort', forward, { once: true })
    }
    // An AbortError: supabase-js retries any other failed read three more
    // times (with 1, 2 and 4 s pauses), which made "30 s" about 2 minutes.
    const timer = setTimeout(() => controller.abort(new DOMException(`No answer after ${ms / 1000} s`, 'AbortError')), ms)
    return base(input, { ...init, signal: controller.signal }).finally(() => {
      clearTimeout(timer)
      outer?.removeEventListener('abort', forward)
    })
  }
}
