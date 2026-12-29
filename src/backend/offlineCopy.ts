// A copy of a family's data kept on the phone, so the app opens with no
// connection at all (SPEC §7.1: "viewing waitlist positions, reading
// notifications"; Will, 2026-12-26: yes). Pages use it only when loading
// fails, and show it marked "As of …" with countdowns hidden (§7.3,
// LiveView). Everything here is removed on sign-out, or as soon as the
// server says nobody is signed in, so the next person on a shared phone
// doesn't see it once the family has signed out.
//
// localStorage, not the service worker's cache: it's explicit, small, and
// cleared by the app itself. Storage can be unavailable (private browsing)
// or full; then nothing is kept and nothing breaks.
//
// Copies belong to one person: every name but `session` ends in the user's
// id (`family:<id>`), and the session copy carries it. Whenever the device's
// signed-in user changes (an auth event), only that person's copies are
// kept, so someone who signs in over another account never gets the first
// one's copies, even if their own first load fails. A read that was already
// on its way when copies were cleared (signing out on a slow connection) or
// when the person changed is not written when it lands: writes carry the
// `copyGeneration()` from when their read started.

const PREFIX = 'idn-copy-v1:'

// Bumped by every clear and every change of person.
let generation = 0
// The signed-in user as of the latest auth event: null after a sign-out,
// undefined before the first event of this page load (and in the demo).
let owner: string | null | undefined

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

function store(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readCopy<T>(name: string, s: Store | null = store()): { data: T; at: number } | null {
  try {
    const raw = s?.getItem(PREFIX + name)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { data: T; at: number }
    return typeof parsed?.at === 'number' && 'data' in parsed ? parsed : null
  } catch {
    return null
  }
}

/** Whether a copy is this user's: its name ends in their id, or it's their session. */
function isFor(userId: string, name: string, data: unknown): boolean {
  if (name === 'session') return (data as { userId?: unknown } | null)?.userId === userId
  return name.endsWith(':' + userId)
}

/**
 * Keep `data` under `name`. `since`: the copyGeneration() read when the
 * fetch started; if copies were cleared or the person changed since, the
 * answer is someone else's now and isn't kept. A copy that isn't the
 * current person's (once an auth event has said who that is) isn't either.
 */
export function writeCopy<T>(name: string, data: T, opts: { at?: number; since?: number; store?: Store | null } = {}): void {
  const s = 'store' in opts ? opts.store : store()
  if (opts.since !== undefined && opts.since !== generation) return
  if (typeof owner === 'string' && !isFor(owner, name, data)) return
  try {
    s?.setItem(PREFIX + name, JSON.stringify({ data, at: opts.at ?? Date.now() }))
  } catch {
    // Full or unavailable: keep nothing.
  }
}

/** For writeCopy's `since`: read it when a fetch starts. */
export function copyGeneration(): number {
  return generation
}

/** Who the copies are for, as of the latest auth event (see `owner`). */
export function copyOwner(): string | null | undefined {
  return owner
}

export function removeCopy(name: string, s: Store | null = store()): void {
  try {
    s?.removeItem(PREFIX + name)
  } catch {
    // nothing to do
  }
}

function removeWhere(s: Store | null, drop: (name: string) => boolean): void {
  if (!s) return
  try {
    const keys: string[] = []
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i)
      if (k?.startsWith(PREFIX) && drop(k.slice(PREFIX.length))) keys.push(k)
    }
    for (const k of keys) s.removeItem(k)
  } catch {
    // nothing to do
  }
}

/** Remove every copy (sign-out, or the server says nobody is signed in). */
export function clearCopies(s: Store | null = store()): void {
  generation++
  owner = null
  removeWhere(s, () => true)
}

/**
 * The kept session, for showing at once while the server can't be reached
 * (reachability.ts), before supabase-js has said who's signed in: only if
 * it's for `signedIn`, the user Supabase has stored on this device, and no
 * auth event in this page load has named anyone else or a sign-out. Null if
 * not, or if it's malformed.
 */
export function sessionCopyFor<T extends { userId: string; grants: unknown[] }>(
  signedIn: string | null,
  s: Store | null = store()
): T | null {
  const copy = readCopy<T>('session', s)?.data
  if (!copy || typeof copy.userId !== 'string' || !Array.isArray(copy.grants) || copy.grants.length === 0) return null
  if (copy.userId !== signedIn) return null
  if (owner !== undefined && owner !== copy.userId) return null
  return copy
}

/**
 * The device's signed-in user is `userId` now (an auth event, or the server
 * confirming who's signed in): remove every copy that isn't theirs. A change
 * from one person to another also drops reads still on their way.
 */
export function copiesBelongTo(userId: string, s: Store | null = store()): void {
  if (owner !== userId) {
    if (typeof owner === 'string') generation++
    owner = userId
  }
  removeWhere(s, (name) => !isFor(userId, name, name === 'session' ? readCopy('session', s)?.data : null))
}

/**
 * A short fingerprint of a text (64-bit FNV-1a, hex), for keeping "which
 * child this was" without keeping the child's name and birthday in it.
 * Not secret against someone holding the phone, who could try names, but
 * nothing readable is stored.
 */
export function fingerprint(text: string): string {
  let h = 0xcbf29ce484222325n
  for (const ch of new TextEncoder().encode(text)) {
    h ^= BigInt(ch)
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return h.toString(16).padStart(16, '0')
}
