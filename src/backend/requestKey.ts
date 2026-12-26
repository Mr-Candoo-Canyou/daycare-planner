// A request key for one submission (00041): a random UUID, sent again with
// every retry of the same submission so the server makes one application.
// crypto.randomUUID() needs a secure context (the demo opened over plain
// http on a LAN address has none) and Safari before 15.4 lacks it, so fall
// back to getRandomValues(), which every supported browser has everywhere.
export function newRequestKey(c: Pick<Crypto, 'getRandomValues'> & { randomUUID?: () => string } = globalThis.crypto): string {
  if (typeof c.randomUUID === 'function') return c.randomUUID()
  const b = c.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40 // version 4
  b[8] = (b[8] & 0x3f) | 0x80 // RFC 4122 variant
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
