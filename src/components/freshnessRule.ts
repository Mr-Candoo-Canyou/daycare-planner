// The freshness rule (SPEC §7.3): data shown from a copy that may be out of
// date (offline, a refresh that failed, or more than 60 s since the last
// sync) is marked "as of <time>", and waitlist positions and offer
// countdowns are never shown as live. Nor is the copy kept on the phone,
// shown while the first answer is on its way (2026-12-28), however recent.
// Pure, so it's unit-tested; the note that shows it is <LiveView> in
// Freshness.tsx.

export const STALE_AFTER_MS = 60_000
// Live views refresh this often while visible, so a working connection
// never shows the note (realtime events refresh them in between too).
export const LIVE_REFRESH_MS = 45_000

export type Freshness = 'live' | 'offline' | 'failed' | 'old'

export function freshness(
  q: { syncedAt: number | null; error: string | null; kept?: boolean },
  nowMs: number,
  online: boolean
): Freshness {
  if (q.syncedAt === null) return 'live' // nothing shown yet: the page shows its loading or error state
  if (!online) return 'offline'
  if (q.error) return 'failed'
  if (q.kept || nowMs - q.syncedAt > STALE_AFTER_MS) return 'old'
  return 'live'
}
