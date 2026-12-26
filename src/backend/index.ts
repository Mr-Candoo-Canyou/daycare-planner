// Backend selection (SPEC §7.2): a Supabase URL + anon key at build time
// selects the production adapter; otherwise the in-browser demo adapter.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Backend } from './types'
import { createLocalBackend } from './local'
import { createSupabaseBackend } from './supabase'
import { LIVE_REFRESH_MS } from '../components/freshnessRule'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const backend: Backend =
  url && anonKey ? createSupabaseBackend(url, anonKey) : createLocalBackend()

export interface Query<T> {
  data: T | undefined
  error: string | null
  loading: boolean
  reload: () => void
  // When the data shown last came back from the backend (ms since epoch),
  // or null before it first has. The freshness rule (SPEC §7.3) reads it.
  syncedAt: number | null
}

// Minimal data hook: re-runs on backend change events (store mutations,
// realtime), on manual reload, and when the connection comes back. Live
// views (waitlist positions, offers, notifications: SPEC §7.3) also refresh
// every LIVE_REFRESH_MS while the tab is visible, and on returning to it,
// so a working connection never shows them as out of date. Fine at
// community scale; swap for a query library if the app grows.
export function useQuery<T>(fetcher: () => Promise<T>, deps: unknown[] = [], options: { live?: boolean } = {}): Query<T> {
  const [state, setState] = useState<{ data?: T; error: string | null; loading: boolean; syncedAt: number | null }>({
    error: null,
    loading: true,
    syncedAt: null,
  })
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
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
    fetcher().then(
      (data) => {
        settle()
        if (current) setState({ data, error: null, loading: false, syncedAt: Date.now() })
      },
      (e: Error) => {
        settle()
        if (current) setState((s) => ({ ...s, error: e.message, loading: false }))
      }
    )
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps])

  return { data: state.data, error: state.error, loading: state.loading, reload, syncedAt: state.syncedAt }
}
