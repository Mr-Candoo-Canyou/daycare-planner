// Supabase Auth's answers on the sign-in page (W-4), in plain words.
// Matched on supabase-js's messages (2.110); anything else shows as it came.
export function authMessage(t: (k: string, d: string, o?: Record<string, string>) => string, message: string): string {
  if (/invalid login credentials/i.test(message))
    return t('login.errCredentials', 'That email and password don’t match an account. Check them, or email yourself a sign-in link.')
  if (/email not confirmed/i.test(message))
    return t('login.errUnconfirmed', 'Confirm your email address first: open the link we sent when you created the account. Or email yourself a sign-in link.')
  if (/already registered|already exists/i.test(message)) return t('login.errExists', 'There’s already an account with that email. Sign in instead.')
  if (/password should be at least|password.*(short|characters)/i.test(message))
    return t('login.errPasswordShort', 'Use a password with at least 6 characters.')
  if (/rate limit|too many|seconds/i.test(message)) return t('login.errRate', 'Too many tries just now. Wait a minute, then try again.')
  if (/invalid.*email|email.*invalid|valid email/i.test(message)) return t('login.errEmail', 'Enter a whole email address, like name@example.com.')
  if (/failed to fetch|network|aborterror|no answer after/i.test(message))
    return t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')
  return t('login.errOther', 'That didn’t go through: {{message}}', { message })
}
