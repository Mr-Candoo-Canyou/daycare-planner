// Mobile numbers (W-2): texts need one number format (E.164, "+18672220001"),
// whatever the person typed ("867-222-0001", "(867) 222 0001", "1 867 …").
// Any Unicode space counts as a space (trim() and \s), as in SQL since 00052.
// SQL twin: app.normalize_mobile() (00051, 00052), which a trigger runs on every
// profile change, so a number saved any way is stored the same.

export type MobileInput = { ok: true; value: string | null } | { ok: false }

export function normalizeMobile(input: string): MobileInput {
  const raw = input.trim()
  if (raw === '') return { ok: true, value: null }
  if (!/^[0-9+()\s.-]+$/.test(raw)) return { ok: false }
  const digits = raw.replace(/[^0-9]/g, '')
  if (raw.startsWith('+')) {
    // North America (+1): exactly 11 digits, area code 2–9 (00052).
    if (digits[0] === '1') return /^1[2-9]\d{9}$/.test(digits) ? { ok: true, value: `+${digits}` } : { ok: false }
    // Any other country: 8 to 15 digits, no leading zero (E.164).
    return digits.length >= 8 && digits.length <= 15 && digits[0] !== '0' ? { ok: true, value: `+${digits}` } : { ok: false }
  }
  // Canada and the rest of North America: an area code can't start with 0 or 1.
  if (digits.length === 10 && /^[2-9]/.test(digits)) return { ok: true, value: `+1${digits}` }
  if (digits.length === 11 && /^1[2-9]/.test(digits)) return { ok: true, value: `+${digits}` }
  return { ok: false }
}

/** "+18672220001" → "+1 867 222 0001"; anything else as it is. */
export function formatMobile(value: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(value)
  return m ? `+1 ${m[1]} ${m[2]} ${m[3]}` : value
}
