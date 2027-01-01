import { describe, expect, it } from 'vitest'
import { authMessage } from './authMessage'

// The defaults stand in for t(): key ignored, {{message}} filled in.
const t = (_k: string, d: string, o?: Record<string, string>) => d.replace('{{message}}', o?.message ?? '')

describe('sign-in errors in plain words (W-4)', () => {
  it('turns Supabase Auth’s common answers into what to do', () => {
    expect(authMessage(t, 'Invalid login credentials')).toMatch(/don’t match an account/)
    expect(authMessage(t, 'Email not confirmed')).toMatch(/Confirm your email address first/)
    expect(authMessage(t, 'User already registered')).toMatch(/already an account/)
    expect(authMessage(t, 'Password should be at least 6 characters.')).toMatch(/at least 6 characters/)
    expect(authMessage(t, 'For security purposes, you can only request this after 42 seconds.')).toMatch(/Too many tries/)
    expect(authMessage(t, 'Unable to validate email address: invalid format')).toMatch(/whole email address/)
    expect(authMessage(t, 'TypeError: Failed to fetch')).toMatch(/Check your connection/)
  })
  it('shows anything else as it came', () => {
    expect(authMessage(t, 'Signups not allowed for this instance')).toBe('That didn’t go through: Signups not allowed for this instance')
  })
})
