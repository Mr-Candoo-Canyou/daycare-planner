import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { landingFor, nextPath, useSession } from '../auth'
import { backend, useQuery } from '../backend'
import { Badge, Button, buttonClass, Card, Field, inputClass, Note, queryFallback, SectionTitle } from '../components/ui'
import { normalizeMobile } from '../domain/phone'
import { authMessage } from '../components/authMessage'
import { usePageTitle } from '../components/usePageTitle'

// Says where signing in leads, when it leads back to an application.
function NextNote({ next }: { next: string | null }) {
  const { t } = useTranslation()
  if (!next?.startsWith('/apply')) return null
  return (
    <Note tone="info" className="mb-4">
      {t('login.toApplyAny', 'To apply, sign in or create an account. You’ll come straight back to your application.')}
    </Note>
  )
}

const roleTone: Record<string, string> = {
  parent: 'green',
  staff: 'blue',
  daycare_admin: 'arctic',
  funder: 'amber',
  it_admin: 'red',
}

// Demo mode: one-click seeded accounts. Production: Supabase Auth with
// email/password + magic link (SPEC §7.5). Role grants work identically.
export function LoginPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const next = nextPath(useLocation().search)

  if (backend.mode === 'supabase') return <SupabaseLogin next={next} />

  return <DemoLogin navigate={navigate} t={t} next={next} />
}

function DemoLogin({ navigate, t, next }: { navigate: (to: string) => void; t: (k: string, d: string) => string; next: string | null }) {
  usePageTitle(t('login.title', 'Sign in'))
  const users = useQuery(() => backend.listDemoUsers())
  return (
    <div className="mx-auto max-w-2xl">
      <SectionTitle level={1}>{t('login.title', 'Sign in')}</SectionTitle>
      <NextNote next={next} />
      <p className="mb-4 text-sm text-slate-600">
        {t(
          'login.demoNote',
          'This demo replaces email/password sign-in with one-click demo accounts so you can explore every role. Accounts with two badges hold multiple role grants — switch context from the header menu after signing in.'
        )}
      </p>
      {queryFallback(users)}
      <div className="grid gap-3">
        {(users.data ?? []).map((u) => (
          <Card key={u.id} className="cursor-pointer transition-shadow hover:shadow-md">
            <button
              className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 text-left"
              onClick={async () => {
                await backend.signInDemo(u.id)
                // A page this account can't use sends it on to its own home.
                navigate(next ?? landingFor(u.grants[0]))
              }}
            >
              <div>
                <div className="font-medium text-arctic-800">{u.name}</div>
                <div className="text-sm text-slate-600">{u.email}</div>
              </div>
              <div className="flex flex-wrap gap-1">
                {u.grants.map((g, i) => (
                  <Badge key={i} tone={roleTone[g.role]}>
                    {g.role === 'parent' && t('role.parent', 'Parent')}
                    {g.role === 'staff' && t('role.staff', 'Daycare staff')}
                    {g.role === 'daycare_admin' && t('role.daycareAdmin', 'Daycare admin')}
                    {g.role === 'funder' && t('role.funder', 'Funder / Government')}
                    {g.role === 'it_admin' && t('role.itAdmin', 'IT Administrator')}
                    {g.daycareName ? ` · ${g.daycareName}` : ''}
                  </Badge>
                ))}
              </div>
            </button>
          </Card>
        ))}
      </div>
    </div>
  )
}

// Production sign-in (W-4, 2027-01-01: it predated the UI kit). One form per
// mode, each with its own heading: signing in with a password is the main
// way; creating an account and a sign-in link by email are offered under
// it. A real form, so Enter submits; autocomplete, so password managers and
// email autofill work; Supabase's common answers in plain words. An email's
// link comes back here with `next`, and a visitor who is already signed in
// is sent on to it (UX-7's return to the application).
type Mode = 'signin' | 'signup' | 'magic'

function SupabaseLogin({ next }: { next: string | null }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { session, grant, loading } = useSession()
  const [mode, setMode] = useState<Mode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [mobile, setMobile] = useState('')
  const [errors, setErrors] = useState<{ name?: string; email?: string; password?: string; mobile?: string }>({})
  const [failed, setFailed] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  const titles: Record<Mode, string> = {
    signin: t('login.title', 'Sign in'),
    signup: t('login.titleSignup', 'Create an account'),
    magic: t('login.titleMagic', 'Email me a sign-in link'),
  }
  usePageTitle(titles[mode])

  // Already signed in (back from an email's link, or another tab): on to
  // where they were going.
  useEffect(() => {
    if (!loading && session) navigate(next ?? landingFor(grant), { replace: true })
  }, [loading, session, grant, next, navigate])
  useEffect(() => {
    if (attempt > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [attempt])

  const switchTo = (m: Mode) => {
    setMode(m)
    setErrors({})
    setFailed(null)
    setSent(null)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    const found: typeof errors = {}
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) found.email = t('login.errEmail', 'Enter a whole email address, like name@example.com.')
    if (mode !== 'magic' && !password) found.password = t('login.needPassword', 'Enter your password.')
    if (mode === 'signup') {
      if (!name.trim()) found.name = t('login.needName', 'Enter your name.')
      if (password && password.length < 6) found.password = t('login.errPasswordShort', 'Use a password with at least 6 characters.')
      if (!normalizeMobile(mobile).ok) found.mobile = t('account.mobileInvalid', 'Enter a mobile number with its area code, like 867 222 0001.')
    }
    setErrors(found)
    setFailed(null)
    setSent(null)
    if (Object.keys(found).length > 0) {
      setAttempt((n) => n + 1)
      return
    }
    setBusy(true)
    const address = email.trim()
    try {
      if (mode === 'signin') {
        await backend.signInPassword(address, password)
        const now = await backend.getSession()
        // Replace: Back from where they land shouldn't return to a sign-in
        // page that sends a signed-in visitor straight on again.
        navigate(next ?? landingFor(now ? (now.grants[now.grantIndex] ?? null) : null), { replace: true })
        return
      }
      if (mode === 'signup') {
        const given = normalizeMobile(mobile)
        const { signedIn } = await backend.signUp(address, password, name.trim(), given.ok ? (given.value ?? undefined) : undefined, next ?? undefined)
        if (signedIn) {
          navigate(next ?? '/family', { replace: true })
          return
        }
        setSent(t('login.signupSent', 'Account created. We sent a link to {{email}}: open it to confirm your address, and you’ll come back here signed in.', { email: address }))
      } else {
        await backend.signInMagicLink(address, next ?? undefined)
        setSent(t('login.magicSent', 'We sent a sign-in link to {{email}}. Open it on this device to come back signed in.', { email: address }))
      }
    } catch (err) {
      setFailed(authMessage(t, (err as Error).message ?? ''))
    }
    setBusy(false)
  }

  const other = (m: Mode, label: string, lead?: string) => (
    <p className="flex flex-wrap items-center gap-x-1 text-sm text-slate-700">
      {lead && <span>{lead}</span>}
      <button type="button" className={buttonClass('ghost')} onClick={() => switchTo(m)}>
        {label}
      </button>
    </p>
  )

  return (
    <div className="mx-auto max-w-sm">
      <SectionTitle level={1}>{titles[mode]}</SectionTitle>
      <NextNote next={next} />
      {mode === 'signup' && (
        <p className="mb-3 text-base text-slate-700">
          {t('login.parentNote', 'New accounts are parent accounts. Daycare, funder, and administrator access is granted by the platform administrator.')}
        </p>
      )}
      <Card>
        <form ref={formRef} onSubmit={submit} noValidate className="space-y-4">
          {mode === 'signup' && (
            <Field label={t('login.name', 'Your name')} required error={errors.name}>
              <input className={inputClass} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}
          <Field label={t('login.email', 'Email')} required error={errors.email}>
            <input
              className={inputClass}
              type="email"
              inputMode="email"
              autoComplete={mode === 'signin' ? 'username' : 'email'}
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          {mode === 'signup' && (
            <Field
              label={t('login.mobile', 'Mobile number (optional)')}
              hint={t('login.mobileHint', 'A spot offer is sent by text message first. You can add or change it later in Your details.')}
              error={errors.mobile}
            >
              <input className={inputClass} type="tel" inputMode="tel" autoComplete="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            </Field>
          )}
          {mode !== 'magic' && (
            <Field
              label={t('login.password', 'Password')}
              required
              hint={mode === 'signup' ? t('login.passwordHint', 'At least 6 characters.') : undefined}
              error={errors.password}
            >
              <input
                className={inputClass}
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}
          {failed && (
            <Note tone="error">
              <p role="alert">{failed}</p>
            </Note>
          )}
          {sent && (
            <Note tone="success">
              <p role="status">{sent}</p>
            </Note>
          )}
          <Button type="submit" className="w-full" busy={busy}>
            {mode === 'signin' && t('login.submitSignin', 'Sign in')}
            {mode === 'signup' && t('login.submitSignup', 'Create account')}
            {mode === 'magic' && t('login.submitMagicLink', 'Email me the link')}
          </Button>
        </form>
      </Card>
      <div className="mt-3 space-y-1">
        {mode !== 'magic' && other('magic', t('login.toMagic', 'Email me a sign-in link instead'), mode === 'signin' ? t('login.forgot', 'Forgot your password?') : undefined)}
        {mode !== 'signin' && other('signin', t('login.toSignin', 'Sign in with a password'), mode === 'signup' ? t('login.haveAccount', 'Already have an account?') : undefined)}
        {mode !== 'signup' && other('signup', t('login.toSignup', 'Create an account'), t('login.newHere', 'New here?'))}
      </div>
    </div>
  )
}
