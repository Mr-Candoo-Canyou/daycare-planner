// Backend selection (SPEC §7.2): a Supabase URL + anon key at build time
// selects the production adapter; otherwise the in-browser demo adapter.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Backend } from './types'
import { createLocalBackend } from './local'
import { createSupabaseBackend } from './supabase'
import { LIVE_REFRESH_MS } from '../components/freshnessRule'
import { copyGeneration, readCopy, writeCopy } from './offlineCopy'
import { onUnreachable, unreachable } from './reachability'
import { clearPrefetched, prefetch, takePrefetched } from './prefetch'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const backend: Backend =
  url && anonKey ? createSupabaseBackend(url, anonKey) : createLocalBackend()

// The keys a page's first reads are started under as the app opens
// (prefetch.ts), each naming the person they were started for. Pages pass
// the same key as useQuery's `prefetched`.
export const firstRead = {
  unread: (userId: string) => `unread:${userId}`,
  family: (userId: string) => `family:${userId}`,
  notifications: (userId: string) => `notifications:${userId}`,
  details: (userId: string) => `details:${userId}`,
  // Not anyone's: the network's settings (the holding fee, for My family).
  settings: () => 'settings',
  // The funder's dashboard: role-checked on the server, so for anyone else
  // they're refused or empty, and never taken (the page isn't theirs).
  funderOverview: (userId: string) => `funder-overview:${userId}`,
  flaggedParents: (userId: string) => `funder-flagged:${userId}`,
  broadcasts: (userId: string) => `funder-broadcasts:${userId}`,
}

// Called once, as the app opens at `pathname` (main.tsx). Production only,
// and only with someone stored as signed in on this device: the page's
// main read, and the header's unread count, go out with the session lookup
// instead of after it (2027-01-02). The demo has nothing to wait for.
export function startFirstReads(pathname: string): void {
  if (backend.mode !== 'supabase') return
  const who = backend.storedUserId()
  if (!who) return
  // A change that lands before the page mounts (realtime, a sign-in) or the
  // connection coming back makes the started reads too old to take: the
  // page would have missed the change (review of 2027-01-02).
  // A dropped connection leaves them waiting in supabase-js's retries (up to
  // 4 s apart), which the page would wait out after the connection is back.
  backend.subscribe(clearPrefetched)
  window.addEventListener('online', clearPrefetched)
  onUnreachable(clearPrefetched)
  prefetch(firstRead.unread(who), () => backend.unreadCount())
  if (pathname === '/family') {
    prefetch(firstRead.family(who), () => backend.getFamily())
    prefetch(firstRead.settings(), () => backend.getSettings())
  }
  else if (pathname === '/notifications') prefetch(firstRead.notifications(who), () => backend.listMyNotifications())
  else if (pathname === '/account') prefetch(firstRead.details(who), () => backend.getMyDetails())
  else if (pathname === '/funder') {
    prefetch(firstRead.funderOverview(who), () => backend.funderOverview())
    prefetch(firstRead.flaggedParents(who), () => backend.listFlaggedParents())
    prefetch(firstRead.broadcasts(who), () => backend.listBroadcasts())
  }
}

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
  // When the latest load failed, or null once one has succeeded since.
  // `error` stays set while the next load is on its way, so a page waiting
  // for a load after a change compares this with the change's time.
  failedAt: number | null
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
// `prefetched`: the key the page's first read was started under as the app
// opened (startFirstReads). The first load takes that read, if it was
// started for this person and is still good, instead of asking again.
export function useQuery<T>(
  fetcher: () => Promise<T>,
  deps: unknown[] = [],
  options: { live?: boolean; keep?: string; prefetched?: string } = {}
): Query<T> {
  const keep = backend.mode === 'supabase' ? options.keep : undefined
  const prefetched = backend.mode === 'supabase' ? options.prefetched : undefined
  const [state, setState] = useState<{ data?: T; error: string | null; loading: boolean; syncedAt: number | null; kept: boolean; failedAt: number | null }>({
    error: null,
    loading: true,
    syncedAt: null,
    kept: false,
    failedAt: null,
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
      if (copy) setState((s) => (s.data === undefined ? { data: copy.data, error: null, loading: true, syncedAt: copy.at, kept: true, failedAt: s.failedAt } : s))
    }
    if (keep && unreachable()) showCopy()
    const stopListening = keep ? onUnreachable(showCopy) : undefined
    // Taken once: later loads (refreshes, Try again) ask as usual. If it
    // fails after being taken, the page asks once itself, as it would have.
    const taken = prefetched ? takePrefetched<T>(prefetched) : null
    ;(taken ? taken.promise.catch((e) => (current ? fetcher() : Promise.reject(e))) : fetcher()).then(
      (data) => {
        settle()
        if (!current) return
        // When it answered, not when this page took it (the freshness rule).
        const at = taken?.answeredAt() ?? Date.now()
        setState({ data, error: null, loading: false, syncedAt: at, kept: false, failedAt: null })
        if (keep) writeCopy(keep, data, { since, at })
      },
      (e: Error) => {
        settle()
        if (!current) return
        setState((s) => {
          const copy = s.data === undefined && keep ? readCopy<T>(keep) : null
          return copy
            ? { data: copy.data, error: e.message, loading: false, syncedAt: copy.at, kept: true, failedAt: Date.now() }
            : { ...s, error: e.message, loading: false, failedAt: Date.now() }
        })
      }
    )
    return () => {
      current = false
      stopListening?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps])

  return { data: state.data, error: state.error, loading: state.loading, reload: retry, syncedAt: state.syncedAt, kept: state.kept, failedAt: state.failedAt }
}
