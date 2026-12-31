// After a token refresh fails, supabase-js (@supabase/auth-js 2.110.5)
// answers every later refresh of the same token with that failure for 60 s
// (REFRESH_FAILURE_COOLDOWN_MS), without asking the server. With an expired
// sign-in token every read refreshes first, so once the connection came
// back after an offline start, every read still failed at once until the
// minute was up: measured 2026-12-28 and again 2026-12-30, about 56 s
// before My family was live.
//
// There's no public way past it in this version: refreshSession(), with or
// without the token, setSession() and the auto-refresh tick all take the
// same path, and only a successful refresh, another tab's or a sign-out
// clears it. So this drops the cached failure itself, from the auth
// client's `lastRefreshFailure` (a protected field), and only when there's
// reason to try again now: the browser says the connection is back, or the
// person tapped "Try again" (supabase.ts). refreshCooldown.test.ts runs it
// against the installed supabase-js and fails if the field, or the
// cooldown, changes.

type WithCooldown = { lastRefreshFailure?: { expiresAt?: unknown } | null }

/**
 * Forgets a failed token refresh that supabase-js is still repeating, so the
 * next call that needs the token asks the server. Says whether there was one.
 */
export function forgetFailedRefresh(auth: object): boolean {
  const client = auth as WithCooldown
  const failure = client.lastRefreshFailure
  if (!failure || typeof failure.expiresAt !== 'number' || failure.expiresAt <= Date.now()) return false
  client.lastRefreshFailure = null
  return true
}
