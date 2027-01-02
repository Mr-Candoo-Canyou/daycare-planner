import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../auth'
import { backend, firstRead, useQuery } from '../backend'
import type { MyDetails, MyDetailsChange } from '../backend/types'
import { formatMobile, normalizeMobile } from '../domain/phone'
import { Button, Card, Checkbox, Field, inputClass, Note, queryFallback, SectionTitle, useToast } from '../components/ui'
import { usePageTitle } from '../components/usePageTitle'

type Draft = Omit<MyDetails, 'email'>

// "Your details" (W-2, 2027-01-01): the mobile number texts go to, and the
// channels for everything else. SPEC §4.2.3 sends a spot offer by text
// first, but nothing in the app used to ask for a number, so in production
// no offer could arrive by text. A spot offer and its deadline reminder go
// to every channel the person has, whatever they tick here
// (supabase/functions/_shared/channels.ts). For every signed-in account.
export function AccountPage() {
  const { t } = useTranslation()
  usePageTitle(t('account.title', 'Your details'))
  const { session } = useSession()
  const q = useQuery(() => backend.getMyDetails(), [], { prefetched: session ? firstRead.details(session.userId) : undefined })
  const toast = useToast()
  const [draft, setDraft] = useState<Draft | null>(null)
  // What's saved: from the server, or just now from this page (ahead of the
  // server's copy, which catches up in the background).
  const [base, setBase] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<{ name?: string; mobile?: string }>({})
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const [attempt, setAttempt] = useState(0)

  const loaded = q.data
  const start = (d: MyDetails): Draft => ({ name: d.name, mobile: d.mobile ? formatMobile(d.mobile) : '', notify: { ...d.notify } })
  // A field not changed here follows a newer saved value when a reload
  // brings one (a change made on another device); one changed here keeps
  // what was typed. Save sends only what changed here (2027-01-02).
  useEffect(() => {
    if (!loaded) return
    const now = start(loaded)
    const before = base
    setDraft((d) =>
      d && before
        ? {
            name: d.name === before.name ? now.name : d.name,
            mobile: d.mobile === before.mobile ? now.mobile : d.mobile,
            notify: {
              sms: d.notify.sms === before.notify.sms ? now.notify.sms : d.notify.sms,
              push: d.notify.push === before.notify.push ? now.notify.push : d.notify.push,
              email: d.notify.email === before.notify.email ? now.notify.email : d.notify.email,
            },
          }
        : now
    )
    setBase(now)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])
  useEffect(() => {
    if (attempt > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [attempt])

  const wait = queryFallback(q)
  if (wait) return wait
  if (!loaded || !draft || !base) return null

  const dirty = JSON.stringify(draft) !== JSON.stringify(base)
  const hasMobile = normalizeMobile(draft.mobile)
  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch })
    setFailed(null)
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !dirty) return
    // Only what changed here is checked (and sent): a number stored before
    // the format check (00052 kept those) mustn't block a name fix.
    const found: typeof errors = {}
    if (draft.name !== base.name && !draft.name.trim()) found.name = t('account.nameMissing', 'Enter your name.')
    if (draft.mobile !== base.mobile && !normalizeMobile(draft.mobile).ok)
      found.mobile = t('account.mobileInvalid', 'Enter a mobile number with its area code, like 867 222 0001.')
    setErrors(found)
    if (Object.keys(found).length > 0) {
      setAttempt((n) => n + 1)
      return
    }
    const sent = draft
    const change: MyDetailsChange = {}
    if (draft.name !== base.name) change.name = draft.name
    if (draft.mobile !== base.mobile) change.mobile = draft.mobile
    for (const c of ['sms', 'push', 'email'] as const) if (draft.notify[c] !== base.notify[c]) change.notify = { ...change.notify, [c]: draft.notify[c] }
    setBusy(true)
    setFailed(null)
    try {
      await backend.saveMyDetails(change)
    } catch (err) {
      setBusy(false)
      const message = (err as Error).message
      setFailed(
        /mobile number not valid/.test(message)
          ? t('account.mobileInvalid', 'Enter a mobile number with its area code, like 867 222 0001.')
          : t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')
      )
      return
    }
    setBusy(false)
    // Say so at once, and show the number as it was stored (one format),
    // worked out here rather than read back: on a slow connection a second
    // round trip kept "saved" waiting 2 s more (2027-01-01). The page's
    // copy catches up in the background.
    // Only the fields sent, and in the form only where they still show what
    // was sent: anything typed meanwhile, or brought up to date by a
    // reload, stays (seventh review of 2027-01-02).
    const stored = normalizeMobile(sent.mobile)
    const name = sent.name.trim()
    const mobile = stored.ok && stored.value ? formatMobile(stored.value) : ''
    setDraft((d) =>
      d && {
        ...d,
        name: change.name !== undefined && d.name === sent.name ? name : d.name,
        mobile: change.mobile !== undefined && d.mobile === sent.mobile ? mobile : d.mobile,
      }
    )
    setBase((b) =>
      b && {
        name: change.name !== undefined ? name : b.name,
        mobile: change.mobile !== undefined ? mobile : b.mobile,
        notify: {
          sms: change.notify?.sms ?? b.notify.sms,
          push: change.notify?.push ?? b.notify.push,
          email: change.notify?.email ?? b.notify.email,
        },
      }
    )
    toast.success(t('account.saved', 'Your details are saved.'))
    q.reload()
  }

  return (
    <div className="mx-auto max-w-2xl">
      <SectionTitle level={1}>{t('account.title', 'Your details')}</SectionTitle>
      <p className="mb-4 text-base text-slate-700">{t('account.intro', 'How the network reaches you.')}</p>
      <form ref={form} onSubmit={save} noValidate className="space-y-4">
        <Card>
          <div className="space-y-4">
            <Field label={t('account.name', 'Your name')} required error={errors.name}>
              <input className={inputClass} autoComplete="name" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <div>
              <div className="mb-1 text-sm font-medium text-slate-800">{t('account.email', 'Email')}</div>
              <div className="text-base text-slate-900">{loaded.email}</div>
              <div className="text-sm text-slate-600">{t('account.emailHint', 'You sign in with this address.')}</div>
            </div>
            <Field
              label={t('account.mobile', 'Mobile number')}
              hint={t('account.mobileHint', 'For text messages, like a spot offer for your child. Leave it empty for no texts.')}
              error={errors.mobile}
            >
              <input
                className={inputClass}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={draft.mobile}
                onChange={(e) => set({ mobile: e.target.value })}
              />
            </Field>
          </div>
        </Card>

        <Card>
          <fieldset>
            <legend className="text-base font-semibold text-slate-900">{t('account.channels', 'How we reach you')}</legend>
            <p className="mt-1 text-sm text-slate-700">{t('account.channelsNote', 'For updates like an application received or a holding fee coming due.')}</p>
            <div className="mt-2">
              <Checkbox
                label={t('account.bySms', 'Text message')}
                hint={hasMobile.ok && hasMobile.value ? undefined : t('account.smsNeedsMobile', 'Add a mobile number above to get texts.')}
                checked={draft.notify.sms}
                onChange={(e) => set({ notify: { ...draft.notify, sms: e.target.checked } })}
              />
              <Checkbox
                label={t('account.byPush', 'App notification')}
                checked={draft.notify.push}
                onChange={(e) => set({ notify: { ...draft.notify, push: e.target.checked } })}
              />
              <Checkbox
                label={t('account.byEmail', 'Email')}
                checked={draft.notify.email}
                onChange={(e) => set({ notify: { ...draft.notify, email: e.target.checked } })}
              />
            </div>
            <Note tone="info" className="mt-2">
              {t(
                'account.critical',
                'A spot offer, and a reminder when an offer is about to close, always come every way you have: by text if your mobile number is here, as an app notification and by email. That way a deadline isn’t missed.'
              )}
            </Note>
          </fieldset>
        </Card>

        {failed && (
          <Note tone="error">
            <p role="alert">{failed}</p>
          </Note>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          {/* aria-disabled, not disabled: after a save, a keyboard user's focus stays here. */}
          <Button type="submit" busy={busy} aria-disabled={!dirty || undefined} className={`w-full sm:w-auto ${dirty ? '' : 'cursor-not-allowed !bg-slate-200 !text-slate-500'}`}>
            {t('account.save', 'Save your details')}
          </Button>
          {dirty && !busy && (
            <>
              <span className="text-sm text-slate-600">{t('it.unsaved', 'Not saved yet')}</span>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setDraft(base)
                  setErrors({})
                  setFailed(null)
                }}
              >
                {t('account.discard', 'Discard changes')}
              </Button>
            </>
          )}
        </div>
      </form>
    </div>
  )
}
