import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, useQuery } from '../../backend'
import type { Tier, TierKind } from '../../domain/types'
import { TIER_KINDS } from '../../domain/types'
import { tierKindLabel, tierKindShort } from '../../components/tierKinds'
import { Badge, Button, Card, ConfirmDialog, Field, inputClass, Note, queryFallback, SectionTitle, Spinner, useToast } from '../../components/ui'
import { usePageTitle } from '../../components/usePageTitle'

type PlainTier = Omit<Tier, 'id'>

// A change waiting for the admin to confirm it.
interface PendingChange {
  title: string
  body: ReactNode
  confirmLabel: string
  tone: 'primary' | 'danger'
  next: PlainTier[]
  // The ids of the list `next` was built from, taken when the change was
  // asked: a reload while the dialog is open mustn't become its base.
  basedOn: string[]
  done: string
  clearCustom?: boolean
}

// The server refused a save built on an older list (both backends, 00053).
const changedElsewhere = (e: unknown) => e instanceof Error && /priority rules changed/.test(e.message)

// Priority rule configuration from platform templates (SPEC §4.3):
// combine, reorder, relabel tiers, or add custom tiers from scratch.
// Every change is saved as a whole-list replace (atomic on the backend).
//
// Each change re-sorts the whole waitlist, so: removing or adding a tier
// asks first and says what happens; every change confirms with a toast that
// can undo it; and controls are locked while a save is in flight, so two
// quick taps can't each build on the same stale list. Each save names the
// list it was built on, so one built before someone else's save (another
// admin, another device) is refused and the page shows theirs instead
// (2027-01-02).
export function PoliciesPage() {
  const { t } = useTranslation()
  const toast = useToast()
  const { grant, session } = useSession()
  const daycareId = grant?.daycareId
  usePageTitle(t('policies.title', 'Priority rules — {{daycare}}', { daycare: grant?.daycareName ?? '' }))
  const tiersQ = useQuery(() => (daycareId ? backend.getTiers(daycareId) : Promise.resolve([])), [daycareId])
  const templatesQ = useQuery(() => backend.listTemplates())
  // Only for "how many children are in this tier" when removing one.
  const waitlistQ = useQuery(() => (daycareId ? backend.getDaycareWaitlist(daycareId) : Promise.resolve(null)), [daycareId])
  const [customLabel, setCustomLabel] = useState('')
  const [customKind, setCustomKind] = useState<TierKind>('general')
  const [pending, setPending] = useState<PendingChange | null>(null)
  const [saving, setSaving] = useState(false)
  // After a save, until the list on screen has been read again. Every change
  // is built on that list, so one made in between (on Slow 3G, the 2 s after
  // a save returned) saved over the change before it, or brought a removed
  // tier back (2027-01-02). The save's own reload replaces any read already
  // on its way, so the first answer after the save is the saved list.
  const [savedAt, setSavedAt] = useState<number | null>(null)
  // The same wait after a save refused because the rules had changed
  // elsewhere: nothing can be changed until their list is on screen.
  const [refused, setRefused] = useState(false)
  const awaitingList = savedAt !== null && !(tiersQ.syncedAt !== null && tiersQ.syncedAt >= savedAt)
  useEffect(() => {
    if (savedAt !== null && !awaitingList) {
      setSavedAt(null)
      setRefused(false)
    }
  }, [savedAt, awaitingList])
  const busy = saving || awaitingList
  // For Undo, whose toast keeps the closure of the render it was made in;
  // a save sets it at once, before React renders (a rename saved on blur
  // just before Undo is tapped).
  const busyRef = useRef(false)
  busyRef.current = busy
  // The arrow last used, to put focus back on once the saved list is on
  // screen: every save replaces the tiers (new ids), so their rows are drawn
  // anew and a keyboard user's focus fell to the page (review of 2027-01-02).
  // By position, not label: two tiers can share a label (second review of
  // 2027-01-02). `at` is where the tier went, or where it stayed if the
  // move didn't save.
  const refocus = useRef<{ at: number; from: number; dir: 'up' | 'down' } | null>(null)
  useEffect(() => {
    if (awaitingList || !refocus.current) return
    const { at, dir } = refocus.current
    refocus.current = null
    const active = document.activeElement
    if (active && active !== document.body) return
    const row = document.querySelectorAll<HTMLElement>('[data-tier-row]')[at]
    if (!row) return
    const target = [`[data-tier-move="${dir}"]`, `[data-tier-move="${dir === 'up' ? 'down' : 'up'}"]`, 'input']
      .map((sel) => row.querySelector<HTMLButtonElement | HTMLInputElement>(sel))
      .find((el) => el && !el.disabled)
    target?.focus()
  }, [awaitingList, tiersQ.data])
  // Only a load that failed after the save: an earlier failure stays in
  // `error` while the save's reload is on its way (review of 2027-01-02).
  const reloadFailed = awaitingList && tiersQ.failedAt !== null && tiersQ.failedAt >= savedAt

  if (!daycareId || !session) return null
  // Every rules change builds on the current list, so nothing is editable
  // until it has loaded: an empty list saved over the real one would wipe it.
  const wait = queryFallback(tiersQ) ?? queryFallback(templatesQ)
  if (wait) return wait
  const tiers = tiersQ.data ?? []
  const templates = templatesQ.data ?? []

  const kindLabel = Object.fromEntries(TIER_KINDS.map((k) => [k, tierKindLabel(t, k)])) as Record<TierKind, string>

  const asPlain = (list: Tier[]): PlainTier[] => list.map(({ kind, label, description }) => ({ kind, label, description }))

  const ids = (list: Tier[]) => list.map((x) => x.id)
  const save = (next: PlainTier[], basedOn: string[]) =>
    backend.saveTiers(daycareId, next.map(({ kind, label, description }) => ({ kind, label, description })), basedOn)

  // Someone else's save came first: say so, and read their list. The
  // controls wait for it, as after a save of one's own.
  const showChangedElsewhere = (message: string) => {
    busyRef.current = true
    setRefused(true)
    setSavedAt(Date.now())
    tiersQ.reload()
    toast.error(message, { key: 'policies' })
  }

  // Undo saves the list from before its change. So only the latest change
  // has one (the rules toasts share a key, and a newer one replaces the
  // older), and never while a save or its reload is under way: an older
  // Undo, or one tapped while a rename saved, used to throw away the changes
  // made since (review of 2027-01-02).
  // It names the list its change saved, so an Undo after someone else's
  // save is refused rather than taking their change out too.
  const undoAction = (previous: PlainTier[], saved: string[]) => ({
    label: t('policies.undo', 'Undo'),
    onClick: async () => {
      if (busyRef.current) {
        toast.info(t('policies.undoBusy', 'Not undone: your rules were changing at that moment. Change them back by hand if you need to.'), { key: 'policies' })
        return
      }
      busyRef.current = true
      setSaving(true)
      try {
        await save(previous, saved)
        setSavedAt(Date.now())
        toast.info(t('policies.undone', 'Change undone. Your waitlist is re-sorted.'), { key: 'policies' })
      } catch (e) {
        if (changedElsewhere(e)) {
          showChangedElsewhere(
            t('policies.undoChangedElsewhere', 'Not undone: your rules were changed somewhere else since (by another admin, or on another device). Here they are now. Change them back by hand if you still need to.')
          )
        } else {
          toast.error(t('policies.undoFailed', 'Couldn’t undo that. Check your connection and try again.'), { key: 'policies' })
        }
      } finally {
        setSaving(false)
      }
    },
  })

  const changedElsewhereMessage = t(
    'policies.changedElsewhere',
    'Not saved: your rules were changed somewhere else just before (by another admin, or on another device). Here they are now. Make your change again if you still need it.'
  )

  // Saves straight away (no dialog), then offers Undo.
  // `next` is built from `tiers` in the same render, so it's based on them.
  const saveNow = async (next: PlainTier[], done: string) => {
    const previous = asPlain(tiers)
    busyRef.current = true
    setSaving(true)
    try {
      const saved = await save(next, ids(tiers))
      setSavedAt(Date.now())
      toast.success(done, { action: undoAction(previous, saved), key: 'policies' })
    } catch (e) {
      if (refocus.current) refocus.current.at = refocus.current.from
      if (changedElsewhere(e)) showChangedElsewhere(changedElsewhereMessage)
      else toast.error(t('policies.saveFailed', 'Your rules didn’t change: that didn’t save. Check your connection and try again.'), { key: 'policies' })
    } finally {
      setSaving(false)
    }
  }

  // New tiers go just above a trailing catch-all, so they can match someone.
  const insertAt = (list: PlainTier[]) => (list.at(-1)?.kind === 'general' ? list.length - 1 : list.length)
  const placeNote = (list: PlainTier[], at: number) =>
    at < list.length
      ? t('policies.placeAboveCatchAll', 'It goes in at #{{pos}}, just above your catch-all tier. You can move it afterwards.', { pos: at + 1 })
      : t('policies.placeBottom', 'It goes in at #{{pos}}, at the bottom. You can move it afterwards.', { pos: at + 1 })
  const resortNote = t('policies.resortNote', 'Your waitlist is re-sorted straight away, and families see their new places.')

  // Children go into the first tier they match, so a second tier of the same
  // kind below the first never gets anyone.
  const duplicateNote = (kinds: TierKind[]) => {
    const existing = tiers.find((x) => kinds.includes(x.kind))
    return existing ? (
      <Note tone="warning">
        {t(
          'policies.duplicateKind',
          'You already have “{{existing}}”, which matches the same children. Children go into the first tier they match, so the lower of the two will stay empty.',
          { existing: existing.label }
        )}
      </Note>
    ) : null
  }

  // Waitlist rows carry the tier label, so counts are only exact when labels are unique.
  const childrenInTier = (label: string): number | null => {
    const rows = waitlistQ.data?.rows
    if (!rows || new Set(tiers.map((x) => x.label)).size !== tiers.length) return null
    return rows.filter((r) => r.tierLabel === label).length
  }

  const askRemove = (i: number) => {
    const tier = tiers[i]
    const count = childrenInTier(tier.label)
    const isLastCatchAll = tier.kind === 'general' && tiers.filter((x) => x.kind === 'general').length === 1
    setPending({
      title: t('policies.removeTitle', 'Remove the “{{tier}}” tier?', { tier: tier.label }),
      confirmLabel: t('policies.removeConfirm', 'Remove the tier'),
      tone: 'danger',
      next: asPlain(tiers).filter((_, j) => j !== i),
      basedOn: ids(tiers),
      done: t('policies.removed', 'Removed “{{tier}}”. Your waitlist is re-sorted.', { tier: tier.label }),
      body: (
        <>
          <p>
            {count === 0
              ? t('policies.removeEmpty', 'No children are in this tier right now.')
              : count !== null
                ? `${t('policies.removeCount', 'Children in this tier now: {{count}}.', { count })} ${t('policies.removeBody', 'They move to the next tier they match.')}`
                : t('policies.removeBodyAny', 'Children in this tier move to the next tier they match.')}
          </p>
          {isLastCatchAll && (
            <Note tone="warning">
              {t(
                'policies.removeCatchAll',
                'This is your only catch-all tier. Without it, children who match no tier are listed as “Unmatched”, after everyone else.'
              )}
            </Note>
          )}
          <p>{resortNote}</p>
        </>
      ),
    })
  }

  const move = (i: number, dir: -1 | 1) => {
    refocus.current = { at: i + dir, from: i, dir: dir < 0 ? 'up' : 'down' }
    const next = asPlain(tiers)
    const j = i + dir
    ;[next[i], next[j]] = [next[j], next[i]]
    saveNow(next, t('policies.moved', '“{{tier}}” is now #{{pos}}. Your waitlist is re-sorted.', { tier: tiers[i].label, pos: j + 1 }))
  }

  const rename = (i: number, label: string) => {
    const next = asPlain(tiers)
    next[i] = { ...next[i], label }
    saveNow(next, t('policies.renamed', 'Renamed to “{{tier}}”.', { tier: label }))
  }

  const askTemplate = (tpl: (typeof templates)[number]) => {
    const next = asPlain(tiers)
    const at = insertAt(next)
    next.splice(at, 0, ...tpl.tiers)
    setPending({
      title: t('policies.addTemplateTitle', 'Add “{{template}}” to your rules?', { template: tpl.name }),
      confirmLabel: t('policies.addTemplateConfirm', 'Add to my rules'),
      tone: 'primary',
      next,
      basedOn: ids(tiers),
      done: t('policies.addedTemplate', 'Added “{{template}}”. Your waitlist is re-sorted.', { template: tpl.name }),
      body: (
        <>
          <ul className="list-disc space-y-1 pl-6">
            {tpl.tiers.map((x, k) => (
              <li key={k}>
                <span className="font-medium text-slate-900">{x.label}</span> <span className="text-sm text-slate-600">({kindLabel[x.kind]})</span>
              </li>
            ))}
          </ul>
          <p>{placeNote(asPlain(tiers), at)}</p>
          {duplicateNote(tpl.tiers.map((x) => x.kind))}
          <p>{resortNote}</p>
        </>
      ),
    })
  }

  const askCustom = () => {
    const label = customLabel.trim()
    const next = asPlain(tiers)
    const at = insertAt(next)
    next.splice(at, 0, { kind: customKind, label })
    setPending({
      title: t('policies.addCustomTitle', 'Add the “{{tier}}” tier?', { tier: label }),
      confirmLabel: t('policies.addCustomConfirm', 'Add the tier'),
      tone: 'primary',
      next,
      basedOn: ids(tiers),
      done: t('policies.addedCustom', 'Added “{{tier}}” at #{{pos}}. Your waitlist is re-sorted.', { tier: label, pos: at + 1 }),
      clearCustom: true,
      body: (
        <>
          <p>{kindLabel[customKind]}</p>
          <p>{placeNote(asPlain(tiers), at)}</p>
          {duplicateNote([customKind])}
          <p>{resortNote}</p>
        </>
      ),
    })
  }

  return (
    <div className="mx-auto max-w-3xl">
      <SectionTitle level={1}>{t('policies.title', 'Priority rules — {{daycare}}', { daycare: grant.daycareName ?? '' })}</SectionTitle>
      <p className="mb-4 text-sm text-slate-600">
        {t(
          'policies.intro',
          'Children are grouped into the first tier they match, top to bottom; within a tier, order defaults to application date. Your rules apply only to your own waitlist — the platform never overrides them.'
        )}
      </p>

      {/* Always there, so screen readers announce the line when it appears. */}
      <div role="status">
        {awaitingList && !reloadFailed && (
          <p className="mb-3 flex items-center gap-2 text-base text-slate-700">
            <Spinner className="size-4 text-arctic-700" />
            {refused
              ? t('policies.loadingTheirs', 'Your rules were changed somewhere else. Loading them…')
              : t('policies.updatingList', 'Saved. Updating your tiers…')}
          </p>
        )}
        {reloadFailed && (
          <Note tone="warning" className="mb-3">
            {refused
              ? t('policies.theirsNotShown', 'Your rules were changed somewhere else, and the new list couldn’t be loaded, so the tiers can’t be changed yet.')
              : t('policies.savedNotShown', 'Your change is saved, but the list couldn’t be brought up to date, so the tiers can’t be changed again yet.')}
          </Note>
        )}
      </div>
      {reloadFailed && (
        <Button variant="secondary" className="mb-3" onClick={tiersQ.reload}>
          {t('policies.tryAgain', 'Try again')}
        </Button>
      )}
      <Card>
        <h2 className="mb-2 font-semibold text-arctic-800">{t('policies.currentTiers', 'Your tiers (highest priority first)')}</h2>
        <ol className="space-y-2">
          {tiers.map((tier, i) => (
            // Wraps on phones, so the name gets the full width and the buttons go underneath.
            <li key={tier.id} data-tier-row={tier.label} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-2">
              <div className="flex min-w-48 flex-1 items-center gap-2">
                <Badge tone="arctic">#{i + 1}</Badge>
                <div className="min-w-0 flex-1 sm:max-w-md">
                  <input
                    className={`${inputClass} font-medium`}
                    aria-label={t('policies.tierName', 'Name of tier #{{pos}}', { pos: i + 1 })}
                    defaultValue={tier.label}
                    disabled={busy}
                    onBlur={(e) => {
                      const label = e.target.value.trim()
                      if (label && label !== tier.label) rename(i, label)
                      else e.target.value = tier.label
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                  />
                  <div className="mt-1 px-1 text-sm text-slate-600">{kindLabel[tier.kind]}</div>
                </div>
              </div>
              <div className="ml-auto flex shrink-0 gap-1">
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={t('policies.moveUp', 'Move “{{tier}}” up', { tier: tier.label })}
                  data-tier-move="up"
                  // While busy: aria-disabled, so a keyboard user's focus stays here.
                  disabled={i === 0}
                  aria-disabled={busy || undefined}
                  className="aria-disabled:cursor-not-allowed aria-disabled:text-slate-400"
                  onClick={() => !busyRef.current && move(i, -1)}
                >
                  ↑
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={t('policies.moveDown', 'Move “{{tier}}” down', { tier: tier.label })}
                  data-tier-move="down"
                  disabled={i === tiers.length - 1}
                  aria-disabled={busy || undefined}
                  className="aria-disabled:cursor-not-allowed aria-disabled:text-slate-400"
                  onClick={() => !busyRef.current && move(i, 1)}
                >
                  ↓
                </Button>
                <Button
                  variant="danger"
                  size="icon"
                  aria-label={t('policies.remove', 'Remove “{{tier}}”', { tier: tier.label })}
                  disabled={tiers.length === 1 || busy}
                  onClick={() => askRemove(i)}
                >
                  ✕
                </Button>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-sm text-slate-600">
          {t('policies.tierNote', 'Tip: keep a “General waitlist” catch-all tier last so every applicant lands in a tier.')}
        </p>
      </Card>

      <Card className="mt-4">
        <h2 className="mb-2 font-semibold text-arctic-800">{t('policies.templates', 'Add from platform templates')}</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {templates.map((tpl) => (
            <div key={tpl.id} className="rounded-lg border border-slate-200 p-3">
              <div className="text-sm font-medium">{tpl.name}</div>
              <div className="mb-2 text-sm text-slate-600">{tpl.description}</div>
              <Button variant="secondary" disabled={busy} onClick={() => askTemplate(tpl)}>
                {t('policies.addTemplate', 'Add tiers')}
              </Button>
            </div>
          ))}
        </div>
      </Card>

      <Card className="mt-4">
        <h2 className="mb-2 font-semibold text-arctic-800">{t('policies.custom', 'Create a custom tier')}</h2>
        {/* A form, so Enter in the label adds the tier. */}
        <form
          className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault()
            if (customLabel.trim() && !busy) askCustom()
          }}
        >
          <Field label={t('policies.customLabel', 'Tier label')}>
            <input className={inputClass} value={customLabel} onChange={(e) => setCustomLabel(e.target.value)} autoComplete="off" />
          </Field>
          <Field label={t('policies.customMatch', 'Who it matches')}>
            <select className={inputClass} value={customKind} onChange={(e) => setCustomKind(e.target.value as TierKind)}>
              {TIER_KINDS.map((k) => (
                <option key={k} value={k}>
                  {tierKindShort(t, k)}
                </option>
              ))}
            </select>
          </Field>
          <Button type="submit" disabled={!customLabel.trim() || busy}>
            {t('policies.addCustom', 'Add tier')}
          </Button>
        </form>
      </Card>

      {pending && (
        <ConfirmDialog
          title={pending.title}
          confirmLabel={pending.confirmLabel}
          tone={pending.tone}
          onConfirm={async () => {
            const previous = asPlain(tiers)
            let saved: string[]
            try {
              saved = await save(pending.next, pending.basedOn)
            } catch (e) {
              // Closes the dialog: its change was built on a list that's gone.
              if (changedElsewhere(e)) return showChangedElsewhere(changedElsewhereMessage)
              throw e
            }
            setSavedAt(Date.now())
            if (pending.clearCustom) setCustomLabel('')
            toast.success(pending.done, { action: undoAction(previous, saved), key: 'policies' })
          }}
          onClose={() => setPending(null)}
        >
          {pending.body}
        </ConfirmDialog>
      )}
    </div>
  )
}
