import { useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, useQuery } from '../../backend'
import type { FormField, FormFieldType, Role, Settings } from '../../domain/types'
import type { DaycareCard, SessionGrant, UserRow } from '../../backend/types'
import { grantLabel, roleLabel } from '../../components/Layout'
import { Badge, Button, Card, ConfirmDialog, Field, Modal, Note, queryFallback, SectionTitle, inputClass, useToast } from '../../components/ui'

type Tab = 'settings' | 'form' | 'templates' | 'users' | 'audit'

// IT Administration (SPEC §4.9): system settings, the no-code application
// form editor, the policy template library, accounts, and the audit log.
export function ItAdminPage() {
  const { t } = useTranslation()
  const { session } = useSession()
  const [tab, setTab] = useState<Tab>('settings')
  if (!session) return null

  const tabs: { id: Tab; label: string }[] = [
    { id: 'settings', label: t('it.tabSettings', 'System settings') },
    { id: 'form', label: t('it.tabForm', 'Application form') },
    { id: 'templates', label: t('it.tabTemplates', 'Policy templates') },
    { id: 'users', label: t('it.tabUsers', 'Users & roles') },
    { id: 'audit', label: t('it.tabAudit', 'Audit log') },
  ]

  return (
    <div>
      <SectionTitle>{t('it.title', 'Platform administration')}</SectionTitle>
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
    if (busy) return
    const { values, errors: errs } = parse()
    setErrors(errs)
    if (!values) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    const patch: Partial<Settings> = {}
    for (const k of settingKeys) if (values[k] !== saved[k]) patch[k] = values[k]
    setBusy(true)
    try {
      await backend.updateSettings(patch)
      setDraft(toDraft({ ...saved, ...patch }))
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
          <Button type="submit" busy={busy} disabled={!dirty}>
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
          {t('it.credsNote', 'In production this tab also holds Twilio (SMS) and Firebase Cloud Messaging (push) credentials — omitted from the demo build.')}
        </p>
      </form>
    </Card>
  )
}

function FormTab() {
  const { t } = useTranslation()
  const toast = useToast()
  const q = useQuery(() => backend.getFormSchema())
  const [newFieldLabel, setNewFieldLabel] = useState('')
  const [newFieldType, setNewFieldType] = useState<FormFieldType>('text')
  const [deleting, setDeleting] = useState<FormField | null>(null)
  // The editor saves whole field lists, so it waits for the real one.
  const wait = queryFallback(q)
  if (wait) return wait
  const schema = q.data!
  const fields = schema.fields
  // These edits save straight away (feedback for them is part of the IT
  // panel item); a failed save at least says so (UX-6).
  const saveFields = async (next: FormField[]): Promise<boolean> => {
    try {
      await backend.saveFormSchema(next)
      return true
    } catch {
      toast.error(t('it.formSaveFailed', 'That change to the form didn’t save. Check your connection and try again.'))
      return false
    }
  }

  return (
    <Card className="max-w-2xl">
      <p className="mb-3 text-sm text-slate-600">
        {t('it.formIntro', 'These fields make up the unified application every parent completes. Changes apply to new applications immediately — no code deployment (SPEC §4.2.1). System fields can be relabelled but not removed.')}
      </p>
      <ol className="space-y-2">
        {fields.map((f, i) => (
          <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-2">
            {/* Wraps on phones: a page wider than the screen stretches dialogs off-screen. */}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <input
                className="w-72 max-w-full rounded border border-transparent px-1 text-sm font-medium hover:border-slate-300"
                defaultValue={f.label}
                onBlur={(e) => {
                  if (e.target.value.trim() && e.target.value !== f.label) {
                    const next = fields.map((x, j) => (j === i ? { ...x, label: e.target.value.trim() } : x))
                    void saveFields(next)
                  }
                }}
              />
              <Badge>{f.type}</Badge>
              {f.system && <Badge tone="blue">{t('it.systemField', 'system')}</Badge>}
            </div>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-xs text-slate-500">
                <input
                  type="checkbox"
                  checked={f.required}
                  onChange={(e) =>
                    void saveFields(fields.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)))
                  }
                />
                {t('it.required', 'required')}
              </label>
              <Button
                variant="secondary"
                className="px-2"
                disabled={i === 0}
                onClick={() => {
                  const next = [...fields]
                  ;[next[i - 1], next[i]] = [next[i], next[i - 1]]
                  void saveFields(next)
                }}
              >
                ↑
              </Button>
              <Button
                variant="secondary"
                className="px-2"
                disabled={i === fields.length - 1}
                onClick={() => {
                  const next = [...fields]
                  ;[next[i], next[i + 1]] = [next[i + 1], next[i]]
                  void saveFields(next)
                }}
              >
                ↓
              </Button>
              <Button
                variant="danger"
                disabled={f.system}
                aria-label={t('it.deleteField', 'Delete “{{field}}”', { field: f.label })}
                onClick={() => setDeleting(f)}
              >
                ✕
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
        <label className="text-sm">
          <span className="mb-1 block text-xs font-medium text-slate-500">{t('it.newFieldLabel', 'New field label')}</span>
          <input
            className="w-64 rounded-lg border border-slate-300 px-2 py-1.5"
            value={newFieldLabel}
            onChange={(e) => setNewFieldLabel(e.target.value)}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs font-medium text-slate-500">{t('it.newFieldType', 'Type')}</span>
          <select
            className="rounded-lg border border-slate-300 px-2 py-1.5"
            value={newFieldType}
            onChange={(e) => setNewFieldType(e.target.value as FormFieldType)}
          >
            <option value="text">text</option>
            <option value="date">date</option>
            <option value="checkbox">checkbox</option>
          </select>
        </label>
        <Button
          disabled={!newFieldLabel.trim()}
          onClick={async () => {
            const added = await saveFields([
              ...fields,
              { id: `fld_${Date.now().toString(36)}`, label: newFieldLabel.trim(), type: newFieldType, required: false },
            ])
            // Keep what was typed if it didn't save.
            if (added) setNewFieldLabel('')
          }}
        >
          {t('it.addField', 'Add field')}
        </Button>
      </div>
      <p className="mt-2 text-xs text-slate-400">
        {t('it.schemaVersion', 'Schema version {{v}} — applications record the version they were submitted under.', { v: schema.version })}
      </p>
      {deleting && (
        <ConfirmDialog
          title={t('it.deleteFieldTitle', 'Delete the “{{field}}” field?', { field: deleting.label })}
          confirmLabel={t('it.deleteFieldConfirm', 'Delete the field')}
          tone="danger"
          onConfirm={async () => {
            await backend.saveFormSchema(fields.filter((x) => x.id !== deleting.id))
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

function TemplatesTab() {
  const { t } = useTranslation()
  const q = useQuery(() => backend.listTemplates())
  const wait = queryFallback(q)
  if (wait) return wait
  return (
    <div className="grid max-w-3xl gap-3 sm:grid-cols-2">
      {(q.data ?? []).map((tpl) => (
        <Card key={tpl.id}>
          <div className="font-medium text-arctic-800">{tpl.name}</div>
          <div className="mt-1 text-xs text-slate-500">{tpl.description}</div>
          <div className="mt-2 flex flex-wrap gap-1">
            {tpl.tiers.map((tier, i) => (
              <Badge key={i} tone="arctic">
                {tier.label}
              </Badge>
            ))}
          </div>
        </Card>
      ))}
      <p className="text-xs text-slate-500 sm:col-span-2">
        {t('it.templatesNote', 'Daycare admins combine, reorder, and relabel these templates on their own waitlists; the library defines the starting points available to them (SPEC §4.3).')}
      </p>
    </div>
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
            <Button variant="secondary" onClick={() => setAdding(u)} aria-label={t('it.addRoleFor', 'Add a role for {{user}}', { user: u.name })}>
              {t('it.addRole', 'Add a role…')}
            </Button>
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

function AuditTab() {
  const { t } = useTranslation()
  const q = useQuery(() => backend.auditLog())
  const wait = queryFallback(q)
  if (wait) return wait
  return (
    <Card className="max-w-3xl">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
            <th className="py-1.5">{t('it.colWhen', 'When')}</th>
            <th>{t('it.colActor', 'Actor')}</th>
            <th>{t('it.colAction', 'Action')}</th>
            <th>{t('it.colDetail', 'Detail')}</th>
          </tr>
        </thead>
        <tbody>
          {(q.data ?? []).map((a) => (
            <tr key={a.id} className="border-b border-slate-100 align-top">
              <td className="whitespace-nowrap py-1.5 text-xs text-slate-500">{new Date(a.at).toLocaleString('en-CA')}</td>
              <td className="text-xs">{a.actorName}</td>
              <td>
                <Badge>{a.action}</Badge>
              </td>
              <td className="text-xs text-slate-600">{a.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-slate-500">{t('it.auditNote', 'Append-only; production retention is 7 years (SPEC §7.8).')}</p>
    </Card>
  )
}
