// Backend selection (SPEC §7.2): a Supabase URL + anon key at build time
// selects the production adapter; otherwise the in-browser demo adapter.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Backend } from './types'
import { createLocalBackend } from './local'
import { createSupabaseBackend } from './supabase'
import { LIVE_REFRESH_MS } from '../components/freshnessRule'
import { copyGeneration, readCopy, writeCopy } from './offlineCopy'
import { onUnreachable, unreachable } from './reachability'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const backend: Backend =
  url && anonKey ? createSupabaseBackend(url, anonKey) : createLocalBackend()

export interface Query<T> {
  data: T | undefined
  error: string | null
  loading: boolean
  // For "Try again": asks the server even where the backend would hold
  // back after a recent failure (Backend.tryAgain), then loads again.
  reload: () => void
  // When the data shown last came back from the backend (ms since epoch),
  // or null before it first has. The freshness rule (SPEC §7.3) reads it.
  syncedAt: number | null
  // The data shown is the copy kept on the phone, and no answer has come
  // since: never shown as live, however recent the copy (freshnessRule.ts).
  kept: boolean
}

// Minimal data hook: re-runs on backend change events (store mutations,
// realtime), on manual reload, and when the connection comes back. Live
// views (waitlist positions, offers, notifications: SPEC §7.3) also refresh
// every LIVE_REFRESH_MS while the tab is visible, and on returning to it,
// so a working connection never shows them as out of date. Fine at
// community scale; swap for a query library if the app grows.
// `keep`: a name to keep the last good answer on the phone under, for when
// nothing is on screen and loading fails, or the server can't be reached
// (SPEC §7.1: the app opens with no connection; Will, 2026-12-26). The page
// then shows it, and LiveView marks it "As of …" from when it was fetched.
// While the server can't be reached it's shown at once, not after
// supabase-js has finished retrying, and the load goes on in the background
// (reachability.ts, 2026-12-28). Production only: the demo's data lives in
// the browser already. Cleared on sign-out (offlineCopy.ts).
export function useQuery<T>(
  fetcher: () => Promise<T>,
  deps: unknown[] = [],
  options: { live?: boolean; keep?: string } = {}
): Query<T> {
  const keep = backend.mode === 'supabase' ? options.keep : undefined
  const [state, setState] = useState<{ data?: T; error: string | null; loading: boolean; syncedAt: number | null; kept: boolean }>({
    error: null,
    loading: true,
    syncedAt: null,
    kept: false,
  })
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  const retry = useCallback(() => {
    backend.tryAgain()
    reload()
  }, [reload])
  // A timed refresh waits for the one in flight: on a slow connection,
  // starting another would discard it, and the data might never land.
  const inFlight = useRef(false)

  useEffect(() => backend.subscribe(reload), [reload])

  useEffect(() => {
    window.addEventListener('online', reload)
    return () => window.removeEventListener('online', reload)
  }, [reload])

  const live = !!options.live
  useEffect(() => {
    if (!live) return
    const ifVisible = () => {
      if (document.visibilityState === 'visible' && !inFlight.current) reload()
    }
    const timer = window.setInterval(ifVisible, LIVE_REFRESH_MS)
    document.addEventListener('visibilitychange', ifVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', ifVisible)
    }
  }, [live, reload])

  useEffect(() => {
    let current = true
    inFlight.current = true
    const settle = () => {
      if (current) inFlight.current = false
    }
    // An answer that lands after a sign-out or a change of person isn't kept.
    const since = copyGeneration()
    // Nothing on screen yet and the server can't be reached: the kept copy
    // now, while this load goes on trying.
    const showCopy = () => {
      if (!current || !keep) return
      const copy = readCopy<T>(keep)
      if (copy) setState((s) => (s.data === undefined ? { data: copy.data, error: null, loading: true, syncedAt: copy.at, kept: true } : s))
    }
    if (keep && unreachable()) showCopy()
    const stopListening = keep ? onUnreachable(showCopy) : undefined
    fetcher().then(
      (data) => {
        settle()
        if (!current) return
        setState({ data, error: null, loading: false, syncedAt: Date.now(), kept: false })
        if (keep) writeCopy(keep, data, { since })
      },
      (e: Error) => {
        settle()
        if (!current) return
        setState((s) => {
          const copy = s.data === undefined && keep ? readCopy<T>(keep) : null
          return copy
            ? { data: copy.data, error: e.message, loading: false, syncedAt: copy.at, kept: true }
            : { ...s, error: e.message, loading: false }
        })
      }
    )
    return () => {
      current = false
      stopListening?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps])

  return { data: state.data, error: state.error, loading: state.loading, reload: retry, syncedAt: state.syncedAt, kept: state.kept }
}
