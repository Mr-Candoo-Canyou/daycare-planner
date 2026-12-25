// Session hook over the backend (local demo picker or Supabase Auth —
// SPEC §7.5). The shape pages consume — user info plus an active role
// grant — is identical in both modes.

import { backend, useQuery } from './backend'
import type { SessionGrant, SessionInfo } from './backend/types'

export interface Session {
  session: SessionInfo | null
  grant: SessionGrant | null
  loading: boolean
  // The session couldn't be looked up (not the same as signed out).
  error: string | null
  reload: () => void
}

export function useSession(): Session {
  const q = useQuery(() => backend.getSession())
  const session = q.data ?? null
  const grant = session ? (session.grants[session.grantIndex] ?? session.grants[0] ?? null) : null
  return { session, grant, loading: q.loading, error: q.error, reload: q.reload }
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
