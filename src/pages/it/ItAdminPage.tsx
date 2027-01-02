import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, useQuery } from '../../backend'
import type { AgeGroup, FormField, FormFieldType, PolicyTemplate, Role, Settings, Tier, TierKind } from '../../domain/types'
import { AGE_GROUPS, PER_DAYCARE_CRITERIA, TIER_KINDS } from '../../domain/types'
import { AUDIT_PAGE_SIZE, iqaluitDate, MAX_GROUP_CAPACITY, MAX_TEMPLATE_TIERS, type AuditFilter, type AuditRow, type DaycareProfile } from '../../domain/waitlist'
import { downloadCsv } from '../../components/csv'
import { formatDate, formatTime, iqaluitStamp } from '../../i18n/dates'
import { tierKindLabel, tierKindShort } from '../../components/tierKinds'
import { groupName } from '../../components/Availability'
import type { DaycareCard, SessionGrant, UserRow } from '../../backend/types'
import { grantLabel, roleLabel } from '../../components/Layout'
import { Badge, Button, Card, Checkbox, ConfirmDialog, EmptyState, Field, Modal, Note, queryFallback, SectionTitle, Spinner, inputClass, useToast } from '../../components/ui'
import type { ControlProps } from '../../components/ui'
import { usePageTitle } from '../../components/usePageTitle'

type Tab = 'settings' | 'daycares' | 'form' | 'templates' | 'users' | 'audit'

// IT Administration (SPEC §4.9): system settings, daycare onboarding, the no-code application
// form editor, the policy template library, accounts, and the audit log.
export function ItAdminPage() {
  const { t } = useTranslation()
  const { session } = useSession()
  const [tab, setTab] = useState<Tab>('settings')
  const tabs: { id: Tab; label: string }[] = [
    { id: 'settings', label: t('it.tabSettings', 'System settings') },
    { id: 'daycares', label: t('it.tabDaycares', 'Daycares') },
    { id: 'form', label: t('it.tabForm', 'Application form') },
    { id: 'templates', label: t('it.tabTemplates', 'Policy templates') },
    { id: 'users', label: t('it.tabUsers', 'Users & roles') },
    { id: 'audit', label: t('it.tabAudit', 'Audit log') },
  ]
  // The open tab names the browser tab: "Audit log · Platform administration · …".
  usePageTitle(`${tabs.find((x) => x.id === tab)!.label} · ${t('it.title', 'Platform administration')}`)
  if (!session) return null

  return (
    <div>
      <SectionTitle level={1}>{t('it.title', 'Platform administration')}</SectionTitle>
      <div className="mb-4 flex flex-wrap gap-1">
        {tabs.map((x) => (
          <button
            key={x.id}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium pointer-coarse:min-h-11 ${tab === x.id ? 'bg-arctic-700 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'}`}
            aria-pressed={tab === x.id}
            onClick={() => setTab(x.id)}
          >
            {x.label}
          </button>
        ))}
      </div>
      {tab === 'settings' && <SettingsTab />}
      {tab === 'daycares' && <DaycaresTab onNameAdmin={() => setTab('users')} />}
      {tab === 'form' && <FormTab />}
      {tab === 'templates' && <TemplatesTab />}
      {tab === 'users' && <UsersTab />}
      {tab === 'audit' && <AuditTab />}
    </div>
  )
}

function SettingsTab() {
  const q = useQuery(() => backend.getSettings())
  return queryFallback(q) ?? <SettingsForm saved={q.data!} />
}

type SettingsDraft = Record<keyof Settings, string>
const settingKeys: (keyof Settings)[] = ['offerWindowDays', 'holdingFeeAnnual', 'graceDays']
const toDraft = (s: Settings): SettingsDraft => ({
  offerWindowDays: String(s.offerWindowDays),
  holdingFeeAnnual: String(s.holdingFeeAnnual),
  graceDays: String(s.graceDays),
})

// Edits stay local until Save: clearing a box to retype it no longer saves
// (or snaps back to a minimum) on every keystroke.
function SettingsForm({ saved }: { saved: Settings }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [draft, setDraft] = useState<SettingsDraft>(() => toDraft(saved))
  const [errors, setErrors] = useState<Partial<Record<keyof Settings, string>>>({})
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  // A field this administrator hasn't touched follows the saved value when
  // a reload brings a newer one (another administrator's save). It used to
  // keep the value from when the form loaded, so the next Save sent it back
  // over theirs, and the form said "Not saved yet" about a change nobody
  // here made (sixth review of 2027-01-02). Save sends only what differs.
  const shown = useRef(toDraft(saved))
  useEffect(() => {
    const before = shown.current
    const now = toDraft(saved)
    shown.current = now
    setDraft((d) => {
      const next = { ...d }
      for (const k of settingKeys) if (d[k] === before[k]) next[k] = now[k]
      return next
    })
  }, [saved])
  const dirty = settingKeys.some((k) => draft[k].trim() !== String(saved[k]))

  const parse = (): { values: Settings | null; errors: Partial<Record<keyof Settings, string>> } => {
    const errs: Partial<Record<keyof Settings, string>> = {}
    const whole = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN)
    const offerWindowDays = whole(draft.offerWindowDays)
    if (!(offerWindowDays >= 1)) errs.offerWindowDays = t('it.errDaysMin1', 'Enter a whole number of days, 1 or more.')
    const fee = /^\d+(\.\d{1,2})?$/.test(draft.holdingFeeAnnual.trim()) ? Number(draft.holdingFeeAnnual.trim()) : NaN
    if (!(fee >= 0)) errs.holdingFeeAnnual = t('it.errFee', 'Enter an amount in dollars, 0 or more, like 150 or 150.50.')
    const graceDays = whole(draft.graceDays)
    if (!(graceDays >= 0)) errs.graceDays = t('it.errDaysMin0', 'Enter a whole number of days, 0 or more.')
    return Object.keys(errs).length ? { values: null, errors: errs } : { values: { offerWindowDays, holdingFeeAnnual: fee, graceDays }, errors: errs }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !dirty) return
    const { values, errors: errs } = parse()
    setErrors(errs)
    if (!values) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    const patch: Partial<Settings> = {}
    for (const k of settingKeys) if (values[k] !== saved[k]) patch[k] = values[k]
    const sent = draft
    setBusy(true)
    try {
      await backend.updateSettings(patch)
      // Only boxes still showing what was sent: one typed in meanwhile, or
      // brought up to date by a reload meanwhile, keeps that (seventh review
      // of 2027-01-02). The rest show what's saved, in its usual form.
      const mine = toDraft({ ...saved, ...patch })
      setDraft((d) => {
        const next = { ...d }
        for (const k of settingKeys) if (d[k] === sent[k]) next[k] = k in patch ? mine[k] : shown.current[k]
        return next
      })
      toast.success(t('it.settingsSaved', 'Settings saved.'))
    } catch {
      toast.error(t('it.settingsFailed', 'Settings weren’t saved. Check your connection and try again.'))
    } finally {
      setBusy(false)
    }
  }

  const input = (key: keyof Settings, mode: 'numeric' | 'decimal') => (
    <input
      className={`${inputClass} max-w-40`}
      inputMode={mode}
      autoComplete="off"
      value={draft[key]}
      onChange={(e) => {
        setDraft((d) => ({ ...d, [key]: e.target.value }))
        if (errors[key]) setErrors((x) => ({ ...x, [key]: undefined }))
      }}
    />
  )

  return (
    <Card className="max-w-xl">
      <form ref={form} noValidate onSubmit={submit} className="space-y-5">
        <Field
          label={t('it.offerWindow', 'Offer acceptance window (days)')}
          hint={t('it.offerWindowHint', 'How long a family has to answer an offer. Applies to offers made after you save; offers already sent keep their deadline.')}
          error={errors.offerWindowDays}
        >
          {input('offerWindowDays', 'numeric')}
        </Field>
        <Field
          label={t('it.holdingFee', 'Annual holding fee, per child ($)')}
          hint={t('it.holdingFeeHint', 'What a family pays each year to keep places on higher-ranked waitlists after accepting a spot.')}
          error={errors.holdingFeeAnnual}
        >
          {input('holdingFeeAnnual', 'decimal')}
        </Field>
        <Field
          label={t('it.graceDays', 'Holding fee renewal grace period (days)')}
          hint={t('it.graceDaysHint', 'Extra days a family has to renew the holding fee before their kept places are released.')}
          error={errors.graceDays}
        >
          {input('graceDays', 'numeric')}
        </Field>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
          {/* aria-disabled, not disabled: after a save, a keyboard user's focus stays here. */}
          <Button type="submit" busy={busy} aria-disabled={!dirty || undefined} className={dirty ? '' : 'cursor-not-allowed !bg-slate-200 !text-slate-500'}>
            {t('it.saveSettings', 'Save settings')}
          </Button>
          {dirty && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(toDraft(saved))
                setErrors({})
              }}
            >
              {t('it.discardSettings', 'Discard changes')}
            </Button>
          )}
          {dirty && !busy && <span className="text-sm text-slate-600">{t('it.unsaved', 'Not saved yet')}</span>}
        </div>
        <p className="text-xs text-slate-500">
          {t('it.credsNotePlain', 'Text-message and push-notification provider keys aren’t set on this page: they’re kept as server secrets, set when the platform is deployed.')}
        </p>
      </form>
    </Card>
  )
}

// Built-in questions every application must answer: the child record can't
// be stored without them, so they're always required.
const ALWAYS_REQUIRED = new Set(['name', 'dob', 'desiredStartDate'])

// The application form editor (SPEC §4.2.1, §4.9; persona review #6, UX-12).
// Every change saves straight away and says so. Each saves the whole list
// on screen, so controls stay locked after a save until that list has been
// read again: they used to unlock when the save returned, a round trip
// early, and a second edit then saved over the first (2027-01-02, as on the
// priority rules page). Each save names the version it was built on, so one
// built before someone else's save (another IT administrator, another
// device) is refused and the page shows theirs instead (00054).
function FormTab() {
  const { t } = useTranslation()
  const toast = useToast()
  const q = useQuery(() => backend.getFormSchema())
  const [newFieldLabel, setNewFieldLabel] = useState('')
  const [newFieldType, setNewFieldType] = useState<FormFieldType>('text')
  const [deleting, setDeleting] = useState<FormField | null>(null)
  const [saving, setSaving] = useState(false)
  // After a save, until the form is read again (the save's own reload
  // replaces any read already on its way, so the next answer is the saved form).
  const [savedAt, setSavedAt] = useState<number | null>(null)
  // The same wait after a save refused because the form had changed
  // elsewhere: nothing can be changed until the newer form is on screen.
  const [refused, setRefused] = useState(false)
  // Fields keep their ids across versions, so a refused rename would stay
  // typed in its box; once the newer form is here, the boxes are drawn anew.
  const [drawn, setDrawn] = useState(0)
  const awaitingForm = savedAt !== null && !(q.syncedAt !== null && q.syncedAt >= savedAt)
  useEffect(() => {
    if (savedAt !== null && !awaitingForm) {
      setSavedAt(null)
      if (refused) setDrawn((n) => n + 1)
      setRefused(false)
    }
  }, [savedAt, awaitingForm, refused])
  const busy = saving || awaitingForm
  // Only a load that failed after the save (as on the rules page).
  const reloadFailed = awaitingForm && q.failedAt !== null && q.failedAt >= savedAt
  // The editor saves whole field lists, so it waits for the real one.
  const wait = queryFallback(q)
  if (wait) return wait
  const schema = q.data!
  const fields = schema.fields
  const typeLabel: Record<FormFieldType, string> = {
    text: t('it.typeText', 'Text'),
    date: t('it.typeDate', 'Date'),
    checkbox: t('it.typeCheckbox', 'Tick box'),
    select: t('it.typeSelect', 'Choice'),
  }

  // Someone else's save came first: say so, and read their form. The
  // controls wait for it, as after a save of one's own.
  const changedElsewhere = (e: unknown) => {
    if (!(e instanceof Error && /application form changed/.test(e.message))) return false
    setRefused(true)
    setSavedAt(Date.now())
    q.reload()
    toast.error(
      t('it.formChangedElsewhere', 'Not saved: the form was changed somewhere else just before (by another IT administrator, or on another device). Here it is now. Make your change again if you still need it.'),
      { key: 'form' }
    )
    return true
  }
  // `next` is built from `fields` in the same render, so it's based on this version.
  const save = async (next: FormField[], done: string): Promise<boolean> => {
    setSaving(true)
    try {
      await backend.saveFormSchema(next, schema.version)
      setSavedAt(Date.now())
      toast.success(done, { key: 'form' })
      return true
    } catch (e) {
      if (!changedElsewhere(e)) toast.error(t('it.formSaveFailed', 'That change to the form didn’t save. Check your connection and try again.'), { key: 'form' })
      return false
    } finally {
      setSaving(false)
    }
  }
  const rename = (i: number, input: HTMLTextAreaElement) => {
    const f = fields[i]
    const label = input.value.trim()
    // The box shows what's saved (a phone keyboard leaves a space after a
    // suggested word), so it goes on following newer labels (QuestionLabel).
    input.value = label || input.value
    if (label === f.label) return
    if (!label) {
      input.value = f.label
      toast.error(t('it.labelEmpty', 'A question needs a label. Kept “{{field}}”.', { field: f.label }), { key: 'form' })
      return
    }
    void save(
      fields.map((x, j) => (j === i ? { ...x, label } : x)),
      t('it.renamed', 'Renamed to “{{field}}”. New applications show it straight away.', { field: label })
    )
  }
  const move = (i: number, dir: -1 | 1) => {
    const next = [...fields]
    ;[next[i], next[i + dir]] = [next[i + dir], next[i]]
    void save(next, dir < 0 ? t('it.movedUp', 'Moved “{{field}}” up.', { field: fields[i].label }) : t('it.movedDown', 'Moved “{{field}}” down.', { field: fields[i].label }))
  }

  return (
    <Card className="max-w-2xl">
      {/* Always there, so screen readers announce the line when it appears. */}
      <div role="status">
        {awaitingForm && !reloadFailed && (
          <p className="mb-3 flex items-center gap-2 text-base text-slate-700">
            <Spinner className="size-4 text-arctic-700" />
            {refused ? t('it.formLoadingTheirs', 'The form was changed somewhere else. Loading it…') : t('it.formUpdating', 'Saved. Updating the form…')}
          </p>
        )}
        {reloadFailed && (
          <Note tone="warning" className="mb-3">
            {refused
              ? t('it.formTheirsNotShown', 'The form was changed somewhere else, and the new version couldn’t be loaded, so it can’t be changed yet.')
              : t('it.formSavedNotShown', 'Your change is saved, but the form couldn’t be brought up to date, so it can’t be changed again yet.')}
          </Note>
        )}
      </div>
      {reloadFailed && (
        <Button variant="secondary" className="mb-3" onClick={q.reload}>
          {t('it.tryAgain', 'Try again')}
        </Button>
      )}
      <p className="mb-3 text-sm text-slate-600">
        {t('it.formIntroPlain', 'These questions make up the application every parent fills in. Changes apply to new applications straight away. Built-in questions can be renamed but not removed.')}
      </p>
      <ol className="space-y-2">
        {fields.map((f, i) => (
          <li key={`${f.id}:${drawn}`} className="rounded-lg border border-slate-200 p-3">
            <Field label={t('it.questionN', 'Question {{n}}', { n: i + 1 })}>
              {(control) => <QuestionLabel {...control} label={f.label} disabled={busy} onCommit={(input) => rename(i, input)} />}
            </Field>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-1.5">
                {/* Sibling, staff and neighbourhood are asked once per ranked daycare (W-1). */}
                <Badge>{(PER_DAYCARE_CRITERIA as string[]).includes(f.id) ? t('it.typePerDaycare', 'Tick per daycare') : typeLabel[f.type]}</Badge>
                {f.system && <Badge tone="blue">{t('it.builtIn', 'Built in')}</Badge>}
                {ALWAYS_REQUIRED.has(f.id) && <span className="text-sm text-slate-600">{t('it.alwaysRequired', 'Always required')}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-1">
                {!ALWAYS_REQUIRED.has(f.id) && (
                  <Checkbox
                    className="mr-2"
                    label={t('it.requiredLabel', 'Required')}
                    checked={f.required}
                    disabled={busy}
                    onChange={(e) =>
                      void save(
                        fields.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)),
                        e.target.checked
                          ? t('it.nowRequired', '“{{field}}” is now required.', { field: f.label })
                          : t('it.nowOptional', '“{{field}}” is now optional.', { field: f.label })
                      )
                    }
                  />
                )}
                <Button
                  variant="secondary"
                  size="icon"
                  disabled={i === 0 || busy}
                  aria-label={t('it.moveFieldUp', 'Move “{{field}}” up', { field: f.label })}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  disabled={i === fields.length - 1 || busy}
                  aria-label={t('it.moveFieldDown', 'Move “{{field}}” down', { field: f.label })}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </Button>
                {/* Built-in questions can never be deleted, so there's no button for it. */}
                {!f.system && (
                  <Button
                    variant="danger"
                    size="icon"
                    disabled={busy}
                    aria-label={t('it.deleteField', 'Delete “{{field}}”', { field: f.label })}
                    onClick={() => setDeleting(f)}
                  >
                    ✕
                  </Button>
                )}
              </span>
            </div>
          </li>
        ))}
      </ol>
      <form
        className="mt-4 grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-[1fr_auto_auto] sm:items-end"
        onSubmit={async (e) => {
          e.preventDefault()
          const label = newFieldLabel.trim()
          if (!label || busy) return
          const added = await save(
            [...fields, { id: `fld_${Date.now().toString(36)}`, label, type: newFieldType, required: false }],
            t('it.fieldAdded', 'Added “{{field}}” to the form.', { field: label })
          )
          // Keep what was typed if it didn't save.
          if (added) setNewFieldLabel('')
        }}
      >
        <Field label={t('it.newQuestion', 'New question')}>
          <input className={inputClass} value={newFieldLabel} onChange={(e) => setNewFieldLabel(e.target.value)} />
        </Field>
        <Field label={t('it.newFieldType', 'Type')}>
          <select className={inputClass} value={newFieldType} onChange={(e) => setNewFieldType(e.target.value as FormFieldType)}>
            <option value="text">{typeLabel.text}</option>
            <option value="date">{typeLabel.date}</option>
            <option value="checkbox">{typeLabel.checkbox}</option>
          </select>
        </Field>
        <Button type="submit" disabled={!newFieldLabel.trim() || busy} className="w-full sm:w-auto">
          {t('it.addField', 'Add field')}
        </Button>
      </form>
      <Note className="mt-3">
        {t('it.schemaVersionPlain', 'Form version {{v}}. Each application records the version it was sent under, so earlier answers keep their questions.', { v: schema.version })}
      </Note>
      {deleting && (
        <ConfirmDialog
          title={t('it.deleteFieldTitle', 'Delete the “{{field}}” field?', { field: deleting.label })}
          confirmLabel={t('it.deleteFieldConfirm', 'Delete the field')}
          tone="danger"
          onConfirm={async () => {
            try {
              await backend.saveFormSchema(fields.filter((x) => x.id !== deleting.id), schema.version)
            } catch (e) {
              // Closes the dialog: the form it would change is gone.
              if (changedElsewhere(e)) return
              throw e
            }
            setSavedAt(Date.now())
            toast.success(t('it.fieldDeleted', 'Deleted “{{field}}” from the application form.', { field: deleting.label }))
          }}
          onClose={() => setDeleting(null)}
        >
          <p>{t('it.deleteFieldBody', 'The application form changes for every parent straight away: new applications won’t ask this.')}</p>
          <p>{t('it.deleteFieldKept', 'Applications already sent keep their answers.')}</p>
        </ConfirmDialog>
      )}
    </Card>
  )
}

// A question's label: a wrapping box, so a long label shows in full on a
// phone (UX-12). Enter saves, Escape puts the old label back. It isn't
// redrawn while typed in; but when a reload brings a new label (another
// administrator's rename) and this box hasn't been typed in, it shows the
// new one. It used to keep the old one, and tabbing through it saved that
// back over theirs (second review of 2027-01-02).
function QuestionLabel({
  label,
  disabled,
  onCommit,
  ...control
}: ControlProps & { label: string; disabled: boolean; onCommit: (input: HTMLTextAreaElement) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const shown = useRef(label)
  useEffect(() => {
    const box = ref.current
    // Untouched only: a space typed so far is typing too (sixth review of
    // 2027-01-02). A rename writes its trimmed label back, so the box
    // matches what's saved again after one.
    if (box && box.value === shown.current) box.value = label
    shown.current = label
  }, [label])
  return (
    <textarea
      {...control}
      ref={ref}
      className={`${inputClass} resize-none [field-sizing:content]`}
      rows={label.length > 32 ? 2 : 1}
      defaultValue={label}
      disabled={disabled}
      onBlur={(e) => onCommit(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.currentTarget.blur()
        }
        if (e.key === 'Escape') {
          e.currentTarget.value = label
          e.currentTarget.blur()
        }
      }}
    />
  )
}

// The dialog a list's Edit opens, and the wait after a dialog saves until the
// list has been read again. A dialog opened from the list before that
// started from what was there before the save, so the save was refused as
// if someone else had made it (fifth review of 2027-01-02). An Edit tapped
// meanwhile waits and opens once the list is current; a dialog already open
// keeps its item whatever the list does later (a reload can't close it).
function useEditAfterSave<T extends { id: string }>(q: { data?: T[]; syncedAt: number | null; failedAt: number | null; reload: () => void }) {
  const { t } = useTranslation()
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [editing, setEditing] = useState<T | 'new' | null>(null)
  const [waiting, setWaiting] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const current = savedAt === null || (q.syncedAt !== null && q.syncedAt >= savedAt)
  const failed = !current && q.failedAt !== null && savedAt !== null && q.failedAt >= savedAt
  useEffect(() => {
    if (!waiting || !current || !q.data) return
    const item = q.data.find((x) => x.id === waiting)
    setWaiting(null)
    if (item) setEditing((open) => open ?? item)
  }, [waiting, current, q.data])
  const status = (
    // Focus comes here from Try again, which goes once the list is read.
    <div ref={box} tabIndex={-1} className="space-y-2 outline-none">
      {/* Always there, so screen readers announce the line when it appears. */}
      <div role="status">
        {!current && !failed && (
          <p className="flex items-center gap-2 text-base text-slate-700">
            <Spinner className="size-4 text-arctic-700" />
            {t('it.listUpdating', 'Saved. Updating the list…')}
          </p>
        )}
        {failed && <Note tone="warning">{t('it.listNotUpdated', 'Your change is saved, but the list couldn’t be brought up to date, so it can’t be edited again yet.')}</Note>}
      </div>
      {failed && (
        <Button
          variant="secondary"
          onClick={() => {
            box.current?.focus()
            q.reload()
          }}
        >
          {t('it.tryAgain', 'Try again')}
        </Button>
      )}
    </div>
  )
  return {
    editing,
    edit: (item: T) => (current ? setEditing(item) : setWaiting(item.id)),
    add: () => {
      setWaiting(null)
      setEditing('new')
    },
    // Another action on the list (Remove) drops an Edit still waiting.
    cancelWaiting: () => setWaiting(null),
    close: () => setEditing(null),
    saved: () => setSavedAt(Date.now()),
    status,
  }
}

// The platform library daycares build their priority rules from (§4.3).
// IT adds, edits and removes templates; daycares copy a template's tiers
// when they add it, so nothing here changes a daycare's rules.
function TemplatesTab() {
  const { t } = useTranslation()
  const toast = useToast()
  const q = useQuery(() => backend.listTemplates())
  const [removing, setRemoving] = useState<PolicyTemplate | null>(null)
  const list = useEditAfterSave(q)
  const editing = list.editing
  const wait = queryFallback(q)
  if (wait) return wait
  const templates = q.data!

  return (
    <div className="max-w-3xl space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">
          {templates.length === 1
            ? t('it.templatesOne', '1 template. Daycare admins add templates to their priority rules.')
            : t('it.templatesCount', '{{count}} templates. Daycare admins add templates to their priority rules.', { count: templates.length })}
        </p>
        <Button onClick={list.add}>{t('it.addTemplate', 'Add a template')}</Button>
      </div>
      {list.status}
      <div className="grid gap-3 sm:grid-cols-2">
        {templates.map((tpl) => (
          <Card key={tpl.id} className="flex flex-col">
            <div className="font-medium text-arctic-800">{tpl.name}</div>
            {tpl.description && <div className="mt-1 text-sm text-slate-600">{tpl.description}</div>}
            <ol className="mt-2 flex-1 space-y-1 text-sm" aria-label={t('it.tiersOf', 'Tiers in {{template}}', { template: tpl.name })}>
              {tpl.tiers.map((tier, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                  <Badge tone="arctic">{tier.label}</Badge>
                  <span className="text-slate-500">{tierKindLabel(t, tier.kind)}</span>
                </li>
              ))}
            </ol>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => list.edit(tpl)} aria-label={t('it.editTemplateFor', 'Edit {{template}}', { template: tpl.name })}>
                {t('it.editTemplate', 'Edit')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  list.cancelWaiting()
                  setRemoving(tpl)
                }}
                aria-label={t('it.removeTemplateFor', 'Remove {{template}}', { template: tpl.name })}>
                {t('it.removeTemplate', 'Remove')}
              </Button>
            </div>
          </Card>
        ))}
      </div>
      {templates.length === 0 && (
        <EmptyState title={t('it.noTemplates', 'The library is empty')}>
          {t('it.noTemplatesBody', 'Daycare admins can still make their own tiers, but a template gives them a ready-made start.')}
        </EmptyState>
      )}
      <Note>
        {t(
          'it.templatesNotePlain',
          'Daycare admins add templates to their own priority rules, then reorder and rename what they added. Editing or removing a template here doesn’t change any daycare’s rules: each daycare keeps its own copy. Every change is recorded in the audit log.'
        )}
      </Note>
      {editing && (
        <TemplateDialog
          key={editing === 'new' ? 'new' : editing.id}
          template={editing === 'new' ? null : editing}
          otherNames={templates.filter((x) => editing === 'new' || x.id !== editing.id).map((x) => x.name.trim().toLowerCase())}
          onSaved={list.saved}
          onClose={list.close}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={t('it.removeTemplateTitle', 'Remove “{{template}}” from the library?', { template: removing.name })}
          confirmLabel={t('it.removeTemplateConfirm', 'Remove the template')}
          cancelLabel={t('it.removeTemplateCancel', 'Keep it')}
          tone="danger"
          onConfirm={async () => {
            await backend.removeTemplate(removing.id)
            toast.success(t('it.templateRemoved', 'Removed “{{template}}” from the library.', { template: removing.name }))
          }}
          onClose={() => setRemoving(null)}
        >
          <p>{t('it.removeTemplateWhat', 'Daycare admins won’t be able to add it any more. Daycares that already added its tiers keep them.')}</p>
          <p>{t('it.roleAuditNote', 'The change is recorded in the audit log, with your name.')}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

type TierDraft = Omit<Tier, 'id'>

// A dialog's save refused because someone else saved the same daycare or
// template after it opened (00055). Their changes to fields this dialog
// hadn't touched are taken into it; where both changed a field, what was
// typed here stays and theirs is named. The next save is based on theirs.
interface Conflict {
  taken: string[]
  kept: { field: string; theirs: string }[]
}
const changedElsewhere = (e: unknown) => e instanceof Error && /changed since this dialog was opened/.test(e.message)

function ConflictNote({ conflict, what }: { conflict: Conflict; what: string }) {
  const { t } = useTranslation()
  return (
    <Note tone="warning">
      <div role="alert" className="space-y-1">
        <p className="font-medium">
          {t('it.dialogChangedElsewhere', 'Not saved: {{what}} was saved by someone else after you opened this (another IT administrator, or on another device).', { what })}
        </p>
        {conflict.taken.length > 0 && (
          <p>{t('it.dialogTheirsTaken', 'Their changes are in the form now: {{fields}}.', { fields: conflict.taken.join(', ') })}</p>
        )}
        {conflict.kept.map((k) => (
          <p key={k.field}>
            {t('it.dialogBothChanged', 'You both changed {{field}}. Yours is in the form; theirs is “{{theirs}}”.', k)}
          </p>
        ))}
        <p>{t('it.dialogSaveAgain', 'Check the form, then save again.')}</p>
      </div>
    </Note>
  )
}

function defaultTierLabel(t: TFunction, kind: TierKind): string {
  switch (kind) {
    case 'sibling':
      return t('it.tierDefaultSibling', 'Siblings of enrolled children')
    case 'indigenous':
      return t('it.tierDefaultIndigenous', 'Indigenous community members')
    case 'staff_child':
      return t('it.tierDefaultStaff', 'Children of staff')
    case 'neighbourhood':
      return t('it.tierDefaultNeighbourhood', 'Neighbourhood residents')
    case 'general':
      return t('it.tierDefaultGeneral', 'General waitlist')
  }
}

function TemplateDialog({
  template,
  otherNames,
  onSaved,
  onClose,
}: {
  template: PolicyTemplate | null
  otherNames: string[]
  onSaved: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [name, setName] = useState(template?.name ?? '')
  const [description, setDescription] = useState(template?.description ?? '')
  const [tiers, setTiersNow] = useState<TierDraft[]>(() =>
    template ? template.tiers.map((x) => ({ ...x })) : [{ kind: 'sibling', label: defaultTierLabel(t, 'sibling') }]
  )
  const [showErrors, setShowErrors] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The template as saved when the dialog opened (or when a refusal read it
  // again): what an edit says it was built on.
  const [base, setBase] = useState(template)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const inFlight = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  // The fields as they are now, for a refusal to merge with: they stay
  // editable while a save is on its way, and what was typed meanwhile
  // counts (third review of 2027-01-02).
  const latest = useRef({ name, description, tiers })
  latest.current = { name, description, tiers }

  const trimmed = name.trim()
  const nameError = !trimmed
    ? t('it.templateNameRequired', 'Enter a name for the template.')
    : otherNames.includes(trimmed.toLowerCase())
      ? t('it.templateNameTaken', 'Another template already has this name.')
      : undefined
  const labelError = (x: TierDraft) => (x.label.trim() ? undefined : t('it.tierLabelRequired', 'Enter a label parents and staff will see.'))
  const valid = !nameError && tiers.every((x) => !labelError(x))

  // While a save is on its way nothing changes: the text fields are read
  // only (focus stays), and the tier controls wait. Whatever changed then
  // wasn't in the save, and was lost when it closed (sixth review of
  // 2027-01-02).
  const setTiers = (next: TierDraft[]) => {
    if (!inFlight.current) setTiersNow(next)
  }
  const setTier = (i: number, patch: Partial<TierDraft>) => setTiers(tiers.map((x, k) => (k === i ? { ...x, ...patch } : x)))
  const changeKind = (i: number, kind: TierKind) => {
    const x = tiers[i]
    // Keep a label someone typed; swap one that was only the old default.
    const relabel = !x.label.trim() || x.label === defaultTierLabel(t, x.kind)
    setTier(i, relabel ? { kind, label: defaultTierLabel(t, kind) } : { kind })
  }
  const move = (i: number, d: -1 | 1) => {
    const next = [...tiers]
    ;[next[i], next[i + d]] = [next[i + d], next[i]]
    setTiers(next)
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (inFlight.current) return
    if (!valid) {
      setShowErrors(true)
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    inFlight.current = true
    setBusy(true)
    setError(null)
    setConflict(null)
    try {
      await backend.saveTemplate(template?.id ?? null, { name, description, tiers }, base && { name: base.name, description: base.description, tiers: base.tiers })
    } catch (err) {
      if (base && changedElsewhere(err)) await takeTheirs(base)
      else setError((err as Error).message || t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
      inFlight.current = false
      setBusy(false)
      return
    }
    toast.success(
      template
        ? t('it.templateSaved', '“{{template}}” is updated.', { template: trimmed })
        : t('it.templateAdded', '“{{template}}” is in the library. Daycare admins can add it now.', { template: trimmed })
    )
    onSaved()
    onClose()
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }
  const tierText = (list: TierDraft[]) => list.map((x) => x.label).join(' › ')
  const sameTiers = (a: TierDraft[], b: TierDraft[]) =>
    JSON.stringify(a.map((x) => [x.kind, x.label, x.description ?? ''])) === JSON.stringify(b.map((x) => [x.kind, x.label, x.description ?? '']))
  const takeTheirs = async (was: PolicyTemplate) => {
    const now = (await backend.listTemplates().catch(() => null))?.find((x) => x.id === was.id)
    if (!now) {
      setError(t('it.templateGoneOrUnread', 'Not saved: someone else changed or removed this template after you opened it, and it couldn’t be read again. Close this and open it again.'))
      return
    }
    const next: Conflict = { taken: [], kept: [] }
    const merge = <T,>(field: string, mine: T, old: T, theirs: T, same: (a: T, b: T) => boolean, show: (v: T) => string, set: (v: T) => void) => {
      if (same(theirs, old)) return
      if (same(mine, old)) {
        set(theirs)
        next.taken.push(field)
      } else if (!same(mine, theirs)) next.kept.push({ field, theirs: show(theirs) })
    }
    const eq = (a: string, b: string) => a === b
    const mine = latest.current
    merge(t('it.templateName', 'Name'), mine.name, was.name, now.name, eq, (v) => v, setName)
    merge(t('it.templateDescription', 'Description'), mine.description, was.description, now.description, eq, (v) => v, setDescription)
    merge(t('it.templateTiersShort', 'Tiers'), mine.tiers, was.tiers, now.tiers, sameTiers, tierText, (v) => setTiersNow(v.map((x) => ({ ...x }))))
    setBase(now)
    setConflict(next)
  }

  return (
    <Modal title={template ? t('it.editTemplateTitle', 'Edit “{{template}}”', { template: template.name }) : t('it.addTemplateTitle', 'Add a template')} onClose={close}>
      <form ref={formRef} onSubmit={save} noValidate className="space-y-4">
        <Field label={t('it.templateName', 'Name')} required error={showErrors ? nameError : undefined}>
          <input className={inputClass} readOnly={busy} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
        <Field label={t('it.templateDescription', 'Description')} hint={t('it.templateDescriptionHint', 'One line daycare admins see under the name.')}>
          <input className={inputClass} readOnly={busy} value={description} onChange={(e) => setDescription(e.target.value)} autoComplete="off" />
        </Field>
        <fieldset>
          <legend className="text-sm font-medium text-slate-800">{t('it.templateTiers', 'Tiers, highest priority first')}</legend>
          <ol className="mt-2 space-y-3">
            {tiers.map((x, i) => (
              <li key={i} className="rounded-lg border border-slate-200 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-700">{t('it.tierN', 'Tier {{n}}', { n: i + 1 })}</span>
                  <div className="flex gap-1">
                    {tiers.length > 1 && (
                      <>
                        <Button type="button" variant="ghost" size="icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('it.tierUp', 'Move tier {{n}} up', { n: i + 1 })}>
                          ↑
                        </Button>
                        <Button type="button" variant="ghost" size="icon" disabled={i === tiers.length - 1} onClick={() => move(i, 1)} aria-label={t('it.tierDown', 'Move tier {{n}} down', { n: i + 1 })}>
                          ↓
                        </Button>
                        <Button type="button" variant="ghost" size="icon" className="text-slate-600" onClick={() => setTiers(tiers.filter((_, k) => k !== i))} aria-label={t('it.tierRemove', 'Remove tier {{n}}', { n: i + 1 })}>
                          ✕
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('it.tierKind', 'Who it matches')}>
                    <select className={inputClass} value={x.kind} aria-disabled={busy || undefined} onChange={(e) => changeKind(i, e.target.value as TierKind)}>
                      {TIER_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {tierKindShort(t, k)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t('it.tierLabel', 'Label')} required error={showErrors ? labelError(x) : undefined}>
                    <input className={inputClass} readOnly={busy} value={x.label} onChange={(e) => setTier(i, { label: e.target.value })} autoComplete="off" />
                  </Field>
                </div>
              </li>
            ))}
          </ol>
          {tiers.length < MAX_TEMPLATE_TIERS ? (
            <Button type="button" variant="ghost" className="mt-2 -ml-3" onClick={() => setTiers([...tiers, { kind: 'general', label: defaultTierLabel(t, 'general') }])}>
              {t('it.addTier', '+ Add a tier')}
            </Button>
          ) : (
            <p className="mt-2 text-sm text-slate-600">{t('it.tiersMax', 'A template can have up to {{max}} tiers.', { max: MAX_TEMPLATE_TIERS })}</p>
          )}
        </fieldset>
        {conflict && <ConflictNote conflict={conflict} what={t('it.thisTemplate', 'this template')} />}
        {error && (
          <Note tone="error">
            <p role="alert">{error}</p>
          </Note>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close} disabled={busy}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="submit" busy={busy}>
            {template ? t('it.saveTemplate', 'Save changes') : t('it.createTemplate', 'Add the template')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

// ------------------------------------------------------------ daycares

// Onboarding (persona review #6): IT adds a daycare and keeps its public
// profile and licensed capacity current. Its rules (tiers, subsidy) stay
// with the daycare's own admin, who IT names under Users & roles.
function DaycaresTab({ onNameAdmin }: { onNameAdmin: () => void }) {
  const { t } = useTranslation()
  const q = useQuery(() => backend.listDaycares())
  const usersQ = useQuery(() => backend.listUsers())
  const list = useEditAfterSave(q)
  const editing = list.editing
  const wait = queryFallback(q)
  if (wait) return wait
  const daycares = q.data!
  const adminsOf = (id: string) =>
    (usersQ.data ?? []).filter((u) => u.grants.some((g) => g.role === 'daycare_admin' && g.daycareId === id)).map((u) => u.name)

  return (
    <div className="max-w-3xl space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <p className="text-sm text-slate-600">
          {daycares.length === 1
            ? t('it.daycaresOne', '1 daycare in the directory.')
            : t('it.daycaresCount', '{{count}} daycares in the directory.', { count: daycares.length })}
        </p>
        <Button onClick={list.add}>{t('it.addDaycare', 'Add a daycare')}</Button>
      </div>
      {list.status}
      {daycares.map((d) => {
        const admins = adminsOf(d.id)
        return (
          <Card key={d.id}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium text-slate-900">
                  <span aria-hidden="true">{d.photoEmoji} </span>
                  {d.name}
                </div>
                {d.address && <div className="break-words text-sm text-slate-600">{d.address}</div>}
              </div>
              <Button variant="secondary" onClick={() => list.edit(d)} aria-label={t('it.editDaycareFor', 'Edit {{daycare}}', { daycare: d.name })}>
                {t('it.editDaycare', 'Edit')}
              </Button>
            </div>
            <p className="mt-2 text-sm text-slate-700">
              <span className="font-medium">{t('it.capacityShort', 'Licensed spaces:')}</span>{' '}
              {AGE_GROUPS.map((g) =>
                d.capacity[g] > 0
                  ? t('it.capacityGroup', '{{group}} {{count}}', { group: groupName(t, g), count: d.capacity[g] })
                  : t('it.capacityNone', '{{group}} not offered', { group: groupName(t, g) })
              ).join(' · ')}
            </p>
            <div className="mt-1 flex min-h-6 flex-wrap items-center gap-x-2 text-sm text-slate-700">
              {/* Only once accounts have loaded: "none yet" must not show by default. */}
              {usersQ.data && (
                <span>
                  <span className="font-medium">{t('it.adminsShort', 'Admins:')}</span>{' '}
                  {admins.length > 0 ? admins.join(', ') : <span className="text-amber-800">{t('it.noAdminYet', 'none yet')}</span>}
                </span>
              )}
              {!usersQ.data && usersQ.error && (
                <span role="alert" className="text-rose-700">
                  {t('it.adminsFailed', 'Admins didn’t load.')}{' '}
                  <button className="font-medium underline" onClick={usersQ.reload}>
                    {t('ui.retry', 'Try again')}
                  </button>
                </span>
              )}
              {usersQ.data && admins.length === 0 && (
                <Button
                  variant="ghost"
                  className="-ml-2"
                  onClick={onNameAdmin}
                  aria-label={t('it.nameAdminFor', 'Name an admin for {{daycare}} in Users & roles', { daycare: d.name })}
                >
                  {t('it.nameAdmin', 'Name one in Users & roles')}
                </Button>
              )}
            </div>
          </Card>
        )
      })}
      <Note className="pt-1">
        {t(
          'it.daycaresNote',
          'Licensed spaces set how many open spots and offers each age group can have; children already enrolled keep their places if a number goes down. Each daycare’s admin sets its priority rules and subsidy details. Every change here is recorded in the audit log.'
        )}
      </Note>
      {editing && (
        <DaycareDialog key={editing === 'new' ? 'new' : editing.id} daycare={editing === 'new' ? null : editing} onSaved={list.saved} onClose={list.close} />
      )}
    </div>
  )
}

interface DaycareDraft {
  name: string
  address: string
  phone: string
  email: string
  hours: string
  fees: string
  languages: string
  description: string
  capacity: Record<AgeGroup, string>
}

const toDaycareDraft = (d: DaycareCard | null): DaycareDraft => ({
  name: d?.name ?? '',
  address: d?.address ?? '',
  phone: d?.phone ?? '',
  email: d?.email ?? '',
  hours: d?.hours ?? '',
  fees: d?.fees ?? '',
  languages: d?.languages.join(', ') ?? '',
  description: d?.description ?? '',
  capacity: {
    infant: String(d?.capacity.infant ?? 0),
    toddler: String(d?.capacity.toddler ?? 0),
    preschool: String(d?.capacity.preschool ?? 0),
  },
})

// What an edit says it was built on: the daycare as the dialog had it.
const profileOf = (d: DaycareCard): DaycareProfile => ({
  name: d.name,
  description: d.description,
  address: d.address,
  phone: d.phone,
  email: d.email,
  hours: d.hours,
  fees: d.fees,
  languages: d.languages,
  photoEmoji: d.photoEmoji,
  capacity: { ...d.capacity },
})

const capacityOk = (s: string) => /^\d+$/.test(s.trim()) && Number(s) <= MAX_GROUP_CAPACITY

function DaycareDialog({ daycare, onSaved, onClose }: { daycare: DaycareCard | null; onSaved: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [draft, setDraft] = useState(() => toDaycareDraft(daycare))
  const [showErrors, setShowErrors] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The daycare as saved when the dialog opened (or when a refusal read it
  // again): what an edit says it was built on.
  const [base, setBase] = useState(daycare)
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const inFlight = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  // The fields as they are now, for a refusal to merge with (as in the
  // template dialog; third review of 2027-01-02).
  const latest = useRef(draft)
  latest.current = draft
  const set = (k: Exclude<keyof DaycareDraft, 'capacity'>) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value })

  const nameError = !draft.name.trim() ? t('it.daycareNameRequired', 'Enter the daycare’s name.') : undefined
  const capError = (g: AgeGroup) =>
    capacityOk(draft.capacity[g])
      ? undefined
      : t('it.capacityInvalid', 'Enter a whole number from 0 to {{max}}.', { max: MAX_GROUP_CAPACITY })
  const valid = !nameError && AGE_GROUPS.every((g) => !capError(g))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (inFlight.current) return
    if (!valid) {
      setShowErrors(true)
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    inFlight.current = true
    setBusy(true)
    setError(null)
    const profile: DaycareProfile = {
      name: draft.name,
      address: draft.address,
      phone: draft.phone,
      email: draft.email,
      hours: draft.hours,
      fees: draft.fees,
      description: draft.description,
      languages: draft.languages.split(',').map((l) => l.trim()).filter(Boolean),
      photoEmoji: base?.photoEmoji ?? '🏠',
      capacity: {
        infant: Number(draft.capacity.infant),
        toddler: Number(draft.capacity.toddler),
        preschool: Number(draft.capacity.preschool),
      },
    }
    setConflict(null)
    try {
      await backend.saveDaycare(daycare?.id ?? null, profile, base && profileOf(base))
    } catch (err) {
      if (base && changedElsewhere(err)) await takeTheirs(base)
      else setError((err as Error).message || t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
      inFlight.current = false
      setBusy(false)
      return
    }
    toast.success(
      daycare
        ? t('it.daycareSaved', '{{daycare}} is updated.', { daycare: profile.name.trim() })
        : t('it.daycareAdded', '{{daycare}} is in the directory. Next, name its admin in Users & roles.', { daycare: profile.name.trim() })
    )
    onSaved()
    onClose()
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }
  const takeTheirs = async (was: DaycareCard) => {
    const now = (await backend.listDaycares().catch(() => null))?.find((x) => x.id === was.id)
    if (!now) {
      setError(t('it.daycareUnread', 'Not saved: someone else saved this daycare after you opened it, and it couldn’t be read again. Close this and open it again.'))
      return
    }
    const old = toDaycareDraft(was)
    const theirs = toDaycareDraft(now)
    const mine = latest.current
    const next: DaycareDraft = { ...mine, capacity: { ...mine.capacity } }
    const found: Conflict = { taken: [], kept: [] }
    const merge = (field: string, mine: string, before: string, after: string, set: (v: string) => void) => {
      if (after === before) return
      if (mine === before) {
        set(after)
        found.taken.push(field)
      } else if (mine !== after) found.kept.push({ field, theirs: after })
    }
    const labels: Record<Exclude<keyof DaycareDraft, 'capacity'>, string> = {
      name: t('it.daycareName', 'Name'),
      address: t('it.daycareAddress', 'Address'),
      phone: t('it.daycarePhone', 'Phone'),
      email: t('it.daycareEmail', 'Email'),
      hours: t('it.daycareHours', 'Hours'),
      fees: t('it.daycareFees', 'Fees'),
      languages: t('it.daycareLanguages', 'Languages'),
      description: t('it.daycareDescription', 'Description'),
    }
    for (const k of Object.keys(labels) as (keyof typeof labels)[]) merge(labels[k], mine[k], old[k], theirs[k], (v) => (next[k] = v))
    for (const g of AGE_GROUPS) {
      const field = t('it.capacityOf', '{{group}} spaces', { group: groupName(t, g) })
      merge(field, mine.capacity[g], old.capacity[g], theirs.capacity[g], (v) => (next.capacity[g] = v))
    }
    setDraft(next)
    setBase(now)
    setConflict(found)
  }

  return (
    <Modal title={daycare ? t('it.editDaycareTitle', 'Edit {{daycare}}', { daycare: daycare.name }) : t('it.addDaycareTitle', 'Add a daycare')} onClose={close}>
      <form ref={formRef} onSubmit={save} noValidate className="space-y-4">
        <Field label={t('it.daycareName', 'Name')} required error={showErrors ? nameError : undefined}>
          <input className={inputClass} readOnly={busy} value={draft.name} onChange={set('name')} autoComplete="off" />
        </Field>
        <Field label={t('it.daycareAddress', 'Address')}>
          <input className={inputClass} readOnly={busy} value={draft.address} onChange={set('address')} autoComplete="off" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('it.daycarePhone', 'Phone')}>
            <input className={inputClass} readOnly={busy} type="tel" value={draft.phone} onChange={set('phone')} autoComplete="off" />
          </Field>
          <Field label={t('it.daycareEmail', 'Email')}>
            <input className={inputClass} readOnly={busy} type="email" value={draft.email} onChange={set('email')} autoComplete="off" />
          </Field>
        </div>
        <Field label={t('it.daycareHours', 'Hours')} hint={t('it.daycareHoursHint', 'For example: Mon–Fri 7:30–17:30')}>
          <input className={inputClass} readOnly={busy} value={draft.hours} onChange={set('hours')} autoComplete="off" />
        </Field>
        <Field label={t('it.daycareFees', 'Fees')} hint={t('it.daycareFeesHint', 'As parents should read them, for example: $15/day')}>
          <input className={inputClass} readOnly={busy} value={draft.fees} onChange={set('fees')} autoComplete="off" />
        </Field>
        <Field label={t('it.daycareLanguages', 'Languages')} hint={t('it.daycareLanguagesHint', 'Separate with commas, for example: Inuktitut, English')}>
          <input className={inputClass} readOnly={busy} value={draft.languages} onChange={set('languages')} autoComplete="off" />
        </Field>
        <Field label={t('it.daycareDescription', 'Description')}>
          <textarea className={`${inputClass} min-h-20`} readOnly={busy} rows={3} value={draft.description} onChange={set('description')} />
        </Field>
        <fieldset>
          <legend className="text-sm font-medium text-slate-800">{t('it.capacityLegend', 'Licensed spaces')}</legend>
          <p className="mb-2 text-sm text-slate-600">{t('it.capacityHint', 'Enter 0 for an age group this daycare doesn’t take.')}</p>
          <div className="grid grid-cols-3 gap-3">
            {AGE_GROUPS.map((g) => (
              <Field key={g} label={groupName(t, g)} error={showErrors ? capError(g) : undefined}>
                <input
                  className={inputClass}
                  readOnly={busy}
                  inputMode="numeric"
                  value={draft.capacity[g]}
                  onChange={(e) => setDraft({ ...draft, capacity: { ...draft.capacity, [g]: e.target.value } })}
                  autoComplete="off"
                />
              </Field>
            ))}
          </div>
        </fieldset>
        {conflict && <ConflictNote conflict={conflict} what={base?.name ?? ''} />}
        {error && (
          <Note tone="error">
            <p role="alert">{error}</p>
          </Note>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close} disabled={busy}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="submit" busy={busy}>
            {daycare ? t('it.saveDaycare', 'Save changes') : t('it.createDaycare', 'Add the daycare')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

type Grantable = Exclude<Role, 'parent'>
const GRANTABLE: Grantable[] = ['staff', 'daycare_admin', 'funder', 'it_admin']
const scoped = (r: Role) => r === 'staff' || r === 'daycare_admin'

// What each role can do, said before it's granted or removed.
function roleReach(t: TFunction, role: Grantable, daycare: string): string {
  switch (role) {
    case 'staff':
      return t('it.reachStaff', 'Sees {{daycare}}’s waitlist and applicants, and can add notes and flags.', { daycare })
    case 'daycare_admin':
      return t('it.reachAdmin', 'Manages {{daycare}}’s waitlist, offers and priority rules.', { daycare })
    case 'funder':
      return t('it.reachFunder', 'Sees the funder dashboard (totals only) and the names and contact details of parents who offered to help start a daycare.')
    case 'it_admin':
      return t('it.reachIt', 'Uses this administration panel: settings, the application form, roles and the audit log. Never child records.')
  }
}

// Users & roles (SPEC §4.9; persona review #6, UX-12): readable role names,
// and grants and removals that say what they change and ask first. The
// backend refuses what this hides (removing your own IT role, or leaving
// fewer than two IT administrators), and audits every change.
function UsersTab() {
  const { t } = useTranslation()
  const toast = useToast()
  const { session } = useSession()
  const q = useQuery(() => backend.listUsers())
  const daycaresQ = useQuery(() => backend.listDaycares())
  const [adding, setAdding] = useState<UserRow | null>(null)
  const [removing, setRemoving] = useState<{ user: UserRow; grant: SessionGrant } | null>(null)
  const wait = queryFallback(q)
  if (wait) return wait
  const users = q.data!
  const itAdmins = users.filter((u) => u.grants.some((g) => g.role === 'it_admin')).length
  const canRemove = (u: UserRow, g: SessionGrant) =>
    g.role !== 'parent' && !(g.role === 'it_admin' && (u.id === session?.userId || itAdmins <= 2))

  return (
    <div className="max-w-3xl space-y-2">
      {users.map((u) => (
        <Card key={u.id}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium text-slate-900">{u.name}</div>
              <div className="break-words text-sm text-slate-600">
                {u.email}
                {u.mobile && ` · ${u.mobile}`}
              </div>
            </div>
            {u.id === session?.userId ? (
              <span className="text-sm text-slate-600">{t('it.ownRolesNote', 'Another IT administrator adds roles to your account.')}</span>
            ) : (
              <Button variant="secondary" onClick={() => setAdding(u)} aria-label={t('it.addRoleFor', 'Add a role for {{user}}', { user: u.name })}>
                {t('it.addRole', 'Add a role…')}
              </Button>
            )}
          </div>
          <ul className="mt-2 flex flex-wrap gap-2" aria-label={t('it.rolesOf', 'Roles of {{user}}', { user: u.name })}>
            {(u.grants.length > 0 ? u.grants : [{ role: 'parent' as const }]).map((g, i) => (
              <li key={i} className="inline-flex min-h-9 items-center gap-1 rounded-full bg-slate-100 pl-3 text-sm text-slate-800">
                <span className={canRemove(u, g) ? '' : 'pr-3'}>{grantLabel(t, g)}</span>
                {canRemove(u, g) && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-full text-slate-600"
                    aria-label={t('it.removeRoleLabel', 'Remove {{role}} from {{user}}', { role: grantLabel(t, g), user: u.name })}
                    onClick={() => setRemoving({ user: u, grant: g })}
                  >
                    ✕
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ))}
      <Note className="pt-1">
        {t(
          'it.usersNotePlain',
          'Parents sign up themselves; every other role is granted here, and each change is recorded in the audit log. IT administrators never see child records. At least two IT administrator accounts always remain, so nobody can be locked out alone.'
        )}
      </Note>
      {adding && <AddRoleDialog user={adding} daycares={daycaresQ.data ?? []} onClose={() => setAdding(null)} />}
      {removing && (
        <ConfirmDialog
          title={t('it.removeRoleTitle', 'Remove {{role}} from {{user}}?', { role: grantLabel(t, removing.grant), user: removing.user.name })}
          confirmLabel={t('it.removeRoleConfirm', 'Remove the role')}
          cancelLabel={t('it.removeRoleCancel', 'Keep it')}
          tone="danger"
          onConfirm={async () => {
            const g = removing.grant
            await backend.revokeRole(removing.user.id, g.role as Grantable, g.daycareId ?? null)
            toast.success(t('it.roleRemoved', '{{user}} no longer has {{role}}.', { user: removing.user.name, role: grantLabel(t, g) }))
          }}
          onClose={() => setRemoving(null)}
        >
          <p>
            {t('it.removeRoleWhat', 'They lose this straight away:')} {roleReach(t, removing.grant.role as Grantable, removing.grant.daycareName ?? '')}
          </p>
          <p>{t('it.roleAuditNote', 'The change is recorded in the audit log, with your name.')}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

function AddRoleDialog({ user, daycares, onClose }: { user: UserRow; daycares: DaycareCard[]; onClose: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const has = (r: Grantable, d: string | null) => user.grants.some((g) => g.role === r && (g.daycareId ?? null) === d)
  // Roles that could still be granted: a daycare role at a daycare they
  // don't already have it at, or a funder/IT role they don't have.
  const options = GRANTABLE.filter((r) => (scoped(r) ? daycares.some((d) => !has(r, d.id)) : !has(r, null)))
  const [role, setRole] = useState<Grantable | ''>(options[0] ?? '')
  const [daycareId, setDaycareId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const choices = role && scoped(role) ? daycares.filter((d) => !has(role, d.id)) : []
  const daycareName = daycares.find((d) => d.id === daycareId)?.name ?? ''
  const ready = !!role && (!scoped(role) || !!daycareId)

  const grant = async () => {
    if (!role || !ready || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await backend.grantRole(user.id, role, scoped(role) ? daycareId : null)
    } catch (e) {
      inFlight.current = false
      setBusy(false)
      setError((e as Error).message || t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
      return
    }
    const label = grantLabel(t, { role, daycareName: scoped(role) ? daycareName : undefined })
    toast.success(t('it.roleGranted', '{{user}} now has {{role}}.', { user: user.name, role: label }))
    onClose()
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }

  return (
    <Modal title={t('it.addRoleTitle', 'Add a role for {{user}}', { user: user.name })} onClose={close}>
      {options.length === 0 ? (
        <p className="text-base text-slate-700">{t('it.noRolesLeft', '{{user}} already has every role that can be granted.', { user: user.name })}</p>
      ) : (
        <div className="space-y-4">
          <fieldset>
            <legend className="mb-1 text-sm font-medium text-slate-800">{t('it.roleLegend', 'Role')}</legend>
            {options.map((r) => (
              <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-800">
                <input
                  type="radio"
                  name="grant-role"
                  className="size-5 shrink-0 accent-arctic-700"
                  checked={role === r}
                  onChange={() => {
                    setRole(r)
                    setDaycareId('')
                  }}
                />
                {roleLabel(t, { role: r })}
              </label>
            ))}
          </fieldset>
          {role && scoped(role) && (
            <Field label={t('it.daycareLabel', 'Daycare')} required>
              <select className={inputClass} value={daycareId} onChange={(e) => setDaycareId(e.target.value)}>
                <option value="">{t('it.chooseDaycare', 'Choose a daycare')}</option>
                {choices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {role && (!scoped(role) || daycareId) && (
            <Note tone="info">
              {roleReach(t, role, daycareName)} {t('it.roleAuditNote', 'The change is recorded in the audit log, with your name.')}
            </Note>
          )}
        </div>
      )}
      {error && (
        <Note tone="error" className="mt-4">
          <p role="alert">{error}</p>
        </Note>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={close} disabled={busy}>
          {t('common.cancel', 'Cancel')}
        </Button>
        {options.length > 0 && (
          <Button onClick={grant} busy={busy} disabled={!ready}>
            {role ? t('it.grantConfirm', 'Grant {{role}}', { role: roleLabel(t, { role }) }) : t('it.grant', 'Grant')}
          </Button>
        )}
      </div>
    </Modal>
  )
}

const FULL_DAY = /^\d{4}-\d{2}-\d{2}$/

// The audit log (§4.9, §7.8; persona review #14): filter by who, what and
// when, page through it, and download what matches as CSV. Read-only; the
// download is itself recorded.
function AuditTab() {
  const { t, i18n } = useTranslation()
  const toast = useToast()
  const [filter, setFilter] = useState<AuditFilter>({})
  const [offset, setOffset] = useState(0)
  const [exporting, setExporting] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  // What's typed in the date boxes; a filter only once it's a full date.
  const [dates, setDates] = useState({ from: '', to: '' })
  const q = useQuery(() => backend.auditLog(filter, offset, AUDIT_PAGE_SIZE), [JSON.stringify(filter), offset])
  const usersQ = useQuery(() => backend.listUsers())
  const wait = queryFallback(q)
  if (wait) return wait
  const { rows, total, actions } = q.data!
  const filtered = Object.values(filter).some(Boolean)
  const users = [...(usersQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name))

  const change = (patch: Partial<AuditFilter>) => {
    const next = { ...filter, ...patch }
    for (const k of Object.keys(next) as (keyof AuditFilter)[]) if (!next[k]) delete next[k]
    setFilter(next)
    setOffset(0)
  }
  const setDate = (k: 'from' | 'to', v: string) => {
    setDates({ ...dates, [k]: v })
    // A browser's date box allows five-digit years; the log can't take them.
    if (!v || FULL_DAY.test(v)) change({ [k]: v })
  }
  const dateError = (k: 'from' | 'to') =>
    dates[k] && !FULL_DAY.test(dates[k]) ? t('it.auditDateInvalid', 'Enter a full date with a four-digit year.') : undefined
  const goTo = (o: number) => {
    setOffset(o)
    requestAnimationFrame(() => listRef.current?.scrollIntoView({ block: 'start' }))
  }
  const who = (r: AuditRow) =>
    r.actor === 'system' ? t('it.actorSystem', 'System') : r.actor === 'offline_record' ? t('it.actorOffline', 'A family on a paper record') : r.actorName

  const download = async () => {
    setExporting(true)
    try {
      const all = await backend.exportAuditLog(filter)
      downloadCsv(`idn-audit-log-${iqaluitDate(new Date().toISOString())}${filtered ? '-filtered' : ''}.csv`, [
        [
          t('it.csvWhenIqaluit', 'When (Iqaluit time)'),
          t('it.csvWhenUtc', 'When (UTC)'),
          t('it.csvWho', 'Who'),
          t('it.csvWhoId', 'Who (account id)'),
          t('it.csvAction', 'Action'),
          t('it.csvDetail', 'Detail'),
        ],
        ...all.map((r) => [iqaluitStamp(r.at), new Date(r.at).toISOString(), who(r), r.actor, r.action, r.detail]),
      ])
      toast.success(
        all.length === 1
          ? t('it.auditExportedOne', 'Downloaded 1 entry. The download is recorded in the log.')
          : t('it.auditExported', 'Downloaded {{count}} entries. The download is recorded in the log.', { count: all.length })
      )
    } catch (e) {
      toast.error((e as Error).message || t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
    } finally {
      setExporting(false)
    }
  }

  const countLine =
    total === 0
      ? t('it.auditNone', 'No entries match.')
      : filtered
        ? total === 1
          ? t('it.auditMatchOne', '1 entry matches.')
          : t('it.auditMatch', '{{count}} entries match.', { count: total })
        : total === 1
          ? t('it.auditTotalOne', '1 entry.')
          : t('it.auditTotal', '{{count}} entries.', { count: total })

  return (
    <div className="max-w-4xl space-y-3">
      <Card>
        <form role="search" aria-label={t('it.auditFilters', 'Filter the audit log')} className="grid grid-cols-2 gap-3 lg:grid-cols-4" onSubmit={(e) => e.preventDefault()}>
          <Field label={t('it.auditWho', 'Who')} className="col-span-2 sm:col-span-1">
            <select className={inputClass} value={filter.actor ?? ''} onChange={(e) => change({ actor: e.target.value })}>
              <option value="">{t('it.auditAnyone', 'Anyone')}</option>
              <option value="system">{t('it.auditSystem', 'System (automatic jobs)')}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('it.auditAction', 'Action')} className="col-span-2 sm:col-span-1">
            <select className={inputClass} value={filter.action ?? ''} onChange={(e) => change({ action: e.target.value })}>
              <option value="">{t('it.auditAnyAction', 'Any action')}</option>
              {actions.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('it.auditFrom', 'From')} error={dateError('from')}>
            <input type="date" className={inputClass} value={dates.from} max={filter.to} onChange={(e) => setDate('from', e.target.value)} />
          </Field>
          <Field label={t('it.auditTo', 'To')} error={dateError('to')}>
            <input type="date" className={inputClass} value={dates.to} min={filter.from} onChange={(e) => setDate('to', e.target.value)} />
          </Field>
        </form>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-slate-700" aria-live="polite">
            {!q.error && countLine}
          </p>
          <div className="flex flex-wrap gap-2">
            {filtered && (
              <Button
                variant="ghost"
                onClick={() => {
                  setDates({ from: '', to: '' })
                  change({ actor: '', action: '', from: '', to: '' })
                }}
              >
                {t('it.auditClear', 'Clear filters')}
              </Button>
            )}
            <Button variant="secondary" busy={exporting} disabled={total === 0 || !!q.error} onClick={download}>
              {filtered ? t('it.auditDownloadMatching', 'Download these as CSV') : t('it.auditDownload', 'Download CSV')}
            </Button>
          </div>
        </div>
      </Card>

      {/* A failed page or filter must not leave the last results looking current. */}
      <div ref={listRef} className={`scroll-mt-20 transition-opacity ${q.loading ? 'opacity-60' : ''}`} aria-busy={q.loading || undefined}>
        {q.error ? (
          <Note tone="error">
            <p role="alert">
              {t('it.auditFailed', 'These entries didn’t load: {{reason}}', { reason: q.error })}{' '}
              <button className="font-medium underline" onClick={q.reload}>
                {t('ui.retry', 'Try again')}
              </button>
            </p>
          </Note>
        ) : rows.length === 0 ? (
          <EmptyState>{t('it.auditEmpty', 'No entries match these filters.')}</EmptyState>
        ) : (
          <Card>
            <div aria-hidden="true" className="hidden gap-3 border-b border-slate-200 pb-1.5 text-xs font-medium text-slate-500 sm:grid sm:grid-cols-[11.5rem_9rem_11rem_1fr]">
              <span>{t('it.colWhen', 'When')}</span>
              <span>{t('it.colActor', 'Who')}</span>
              <span>{t('it.colAction', 'Action')}</span>
              <span>{t('it.colDetail', 'Detail')}</span>
            </div>
            <ol className="divide-y divide-slate-100">
              {rows.map((r) => (
                <li key={r.id} className="py-2 sm:grid sm:grid-cols-[11.5rem_9rem_11rem_1fr] sm:gap-3">
                  <div className="flex flex-wrap gap-x-2 text-sm sm:contents">
                    <time dateTime={r.at} className="text-slate-500">
                      {formatDate(r.at, i18n.language)}, {formatTime(r.at, i18n.language)}
                    </time>
                    <span className="font-medium text-slate-800 [overflow-wrap:anywhere]">{who(r)}</span>
                  </div>
                  <div className="mt-1 sm:mt-0">
                    <Badge>{r.action}</Badge>
                  </div>
                  <p className="mt-1 text-sm text-slate-600 [overflow-wrap:anywhere] sm:mt-0">{r.detail}</p>
                </li>
              ))}
            </ol>
          </Card>
        )}
      </div>

      {!q.error && total > AUDIT_PAGE_SIZE && (
        <nav aria-label={t('it.auditPages', 'Audit log pages')} className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="secondary" disabled={offset === 0} onClick={() => goTo(Math.max(0, offset - AUDIT_PAGE_SIZE))}>
            {t('it.auditNewer', '← Newer')}
          </Button>
          <span className="text-sm text-slate-600">
            {t('it.auditRange', '{{first}}–{{last}} of {{total}}', { first: offset + 1, last: Math.min(offset + AUDIT_PAGE_SIZE, total), total })}
          </span>
          <Button variant="secondary" disabled={offset + AUDIT_PAGE_SIZE >= total} onClick={() => goTo(offset + AUDIT_PAGE_SIZE)}>
            {t('it.auditOlder', 'Older →')}
          </Button>
        </nav>
      )}
      <Note>
        {t('it.auditNotePlain', 'Times are Iqaluit time. Entries can’t be changed or deleted, and are kept for 7 years. Downloading a CSV is recorded here too.')}
      </Note>
    </div>
  )
}
