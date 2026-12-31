// Session hook over the backend (local demo picker or Supabase Auth —
// SPEC §7.5). The shape pages consume — user info plus an active role
// grant — is identical in both modes.

import { createContext, createElement, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { backend } from './backend'
import { onUnreachable, unreachable } from './backend/reachability'
import type { SessionGrant, SessionInfo } from './backend/types'

export interface Session {
  session: SessionInfo | null
  grant: SessionGrant | null
  loading: boolean
  // The session couldn't be looked up (not the same as signed out).
  error: string | null
  // For "Try again" (Backend.tryAgain, then the lookup again).
  reload: () => void
  // Switch the active role context (§7.5). Takes effect at once: which
  // grant is active is the device's own choice, so pages never see the
  // old one while the session is looked up again (which used to bounce a
  // switch through the old role's home page on a slow connection).
  switchGrant: (index: number) => Promise<void>
}

const SessionContext = createContext<Session | null>(null)

// One session lookup for the whole app (2026-12-26). Every component used
// to run its own, so a page load fetched the profile and grants three
// times, and a page that keyed its data on the user id fetched that twice,
// throwing the first away when its own lookup landed: about 18 s for My
// family on DevTools' Slow 3G instead of 8. Re-runs on backend change
// events (sign-in, sign-out, mutations) and when the connection returns.
export function SessionProvider({ children }: { children: ReactNode }) {
  // `answered`: which lookup the state answers. A newer one is pending as
  // soon as it's asked for, in the same render (a sign-in asks and
  // navigates together), not only once an effect has run.
  // While the server can't be reached, the session kept on the phone is on
  // screen at once (2026-12-28): with an expired sign-in token, supabase-js
  // spends about 26 s retrying before the lookup fails. The lookup goes on
  // in the background and replaces it when it answers.
  const [state, setState] = useState<{ data?: SessionInfo | null; error: string | null; answered: number }>(() => ({
    data: unreachable() ? (backend.keptSession() ?? undefined) : undefined,
    error: null,
    answered: -1,
  }))
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  useEffect(() => backend.subscribe(reload), [reload])
  useEffect(() => {
    window.addEventListener('online', reload)
    return () => window.removeEventListener('online', reload)
  }, [reload])
  useEffect(() => {
    let current = true
    // Only while nothing is on screen: never over a session (or a sign-out)
    // the server has answered with.
    const showKept = () => {
      const kept = current ? backend.keptSession() : null
      if (kept) setState((s) => (s.data === undefined ? { ...s, data: kept } : s))
    }
    if (unreachable()) showKept()
    const stopListening = onUnreachable(showKept)
    backend.getSession().then(
      (data) => current && setState({ data, error: null, answered: tick }),
      // A failed lookup leaves the last session on screen (a dropped
      // connection isn't a sign-out), unless the failure says someone else
      // is signed in now: after signing in over another account, the
      // previous person's name and details go (src/backend/supabase.ts).
      (e: Error & { userId?: string }) =>
        current &&
        setState((s) => ({
          data: e.userId && s.data && s.data.userId !== e.userId ? undefined : s.data,
          error: e.message,
          answered: tick,
        }))
    )
    return () => {
      current = false
      stopListening()
    }
  }, [tick])
  const session = state.data ?? null
  const grant = session ? (session.grants[session.grantIndex] ?? session.grants[0] ?? null) : null
  // Still loading before the first answer, and while nobody is signed in
  // and a lookup is under way (just after signing in, a protected page
  // mustn't send them back to the sign-in page before it lands).
  const pending = state.answered !== tick
  const loading = state.data === undefined ? state.error === null : pending && session === null
  const switchGrant = useCallback(
    async (index: number) => {
      setState((s) => (s.data ? { ...s, data: { ...s.data, grantIndex: index } } : s))
      try {
        await backend.setActiveGrant(index)
      } catch (e) {
        reload()
        throw e
      }
    },
    [reload]
  )
  const retry = useCallback(() => {
    backend.tryAgain()
    reload()
  }, [reload])
  const value: Session = { session, grant, loading, error: state.error, reload: retry, switchGrant }
  return createElement(SessionContext.Provider, { value }, children)
}

export function useSession(): Session {
  const s = useContext(SessionContext)
  if (!s) throw new Error('useSession() needs <SessionProvider> above it')
  return s
}

// Sign-in keeps the visitor's intent (UX-7): pages send them to
// /login?next=<path> and sign-in returns them there.
export function loginFor(path: string): string {
  return `/login?next=${encodeURIComponent(path)}`
}

/** The ?next= path to return to after sign-in, if it's a page of this app. */
export function nextPath(search: string): string | null {
  const next = new URLSearchParams(search).get('next')
  // Only same-app paths: "//host" and "/\host" would leave the site.
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || next.startsWith('/login')) return null
  return next
}

// Where each role context lands after sign-in or a context switch.
export function landingFor(grant: SessionGrant | null): string {
  switch (grant?.role) {
    case 'parent':
      return '/family'
    case 'staff':
    case 'daycare_admin':
      return '/waitlist'
    case 'funder':
      return '/funder'
    case 'it_admin':
      return '/it'
    default:
      return '/login'
  }
}
