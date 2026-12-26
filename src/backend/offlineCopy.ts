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

const PREFIX = 'idn-copy-v1:'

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

export function writeCopy<T>(name: string, data: T, at: number = Date.now(), s: Store | null = store()): void {
  try {
    s?.setItem(PREFIX + name, JSON.stringify({ data, at }))
  } catch {
    // Full or unavailable: keep nothing.
  }
}

export function removeCopy(name: string, s: Store | null = store()): void {
  try {
    s?.removeItem(PREFIX + name)
  } catch {
    // nothing to do
  }
}

/** Remove every copy (sign-out). */
export function clearCopies(s: Store | null = store()): void {
  if (!s) return
  try {
    const keys: string[] = []
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i)
      if (k?.startsWith(PREFIX)) keys.push(k)
    }
    for (const k of keys) s.removeItem(k)
  } catch {
    // nothing to do
  }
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
