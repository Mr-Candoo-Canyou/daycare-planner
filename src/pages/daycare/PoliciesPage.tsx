import { useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, useQuery } from '../../backend'
import type { Tier, TierKind } from '../../domain/types'
import { Badge, Button, Card, ConfirmDialog, Note, queryFallback, SectionTitle, useToast } from '../../components/ui'

type PlainTier = Omit<Tier, 'id'>

// A change waiting for the admin to confirm it.
interface PendingChange {
  title: string
  body: ReactNode
  confirmLabel: string
  tone: 'primary' | 'danger'
  next: PlainTier[]
  done: string
  clearCustom?: boolean
}

// Priority rule configuration from platform templates (SPEC §4.3):
// combine, reorder, relabel tiers, or add custom tiers from scratch.
// Every change is saved as a whole-list replace (atomic on the backend).
//
// Each change re-sorts the whole waitlist, so: removing or adding a tier
// asks first and says what happens; every change confirms with a toast that
// can undo it; and controls are locked while a save is in flight, so two
// quick taps can't each build on the same stale list.
export function PoliciesPage() {
  const { t } = useTranslation()
  const toast = useToast()
  const { grant, session } = useSession()
  const daycareId = grant?.daycareId
  const tiersQ = useQuery(() => (daycareId ? backend.getTiers(daycareId) : Promise.resolve([])), [daycareId])
  const templatesQ = useQuery(() => backend.listTemplates())
  // Only for "how many children are in this tier" when removing one.
  const waitlistQ = useQuery(() => (daycareId ? backend.getDaycareWaitlist(daycareId) : Promise.resolve(null)), [daycareId])
  const [customLabel, setCustomLabel] = useState('')
  const [customKind, setCustomKind] = useState<TierKind>('general')
  const [pending, setPending] = useState<PendingChange | null>(null)
  const [saving, setSaving] = useState(false)

  if (!daycareId || !session) return null
  // Every rules change builds on the current list, so nothing is editable
  // until it has loaded: an empty list saved over the real one would wipe it.
  const wait = queryFallback(tiersQ) ?? queryFallback(templatesQ)
  if (wait) return wait
  const tiers = tiersQ.data ?? []
  const templates = templatesQ.data ?? []

  const kindLabel: Record<TierKind, string> = {
    sibling: t('tierKind.sibling', 'Matches: sibling enrolled'),
    indigenous: t('tierKind.indigenous', 'Matches: Indigenous community member'),
    staff_child: t('tierKind.staff', 'Matches: child of staff'),
    neighbourhood: t('tierKind.neighbourhood', 'Matches: neighbourhood resident'),
    general: t('tierKind.general', 'Matches: everyone (catch-all)'),
  }

  const asPlain = (list: Tier[]): PlainTier[] => list.map(({ kind, label, description }) => ({ kind, label, description }))

  const save = (next: PlainTier[]) =>
    backend.saveTiers(daycareId, next.map(({ kind, label, description }) => ({ kind, label, description })))

  const undoAction = (previous: PlainTier[]) => ({
    label: t('policies.undo', 'Undo'),
    onClick: async () => {
      setSaving(true)
      try {
        await save(previous)
        toast.info(t('policies.undone', 'Change undone. Your waitlist is re-sorted.'))
      } catch {
        toast.error(t('policies.undoFailed', 'Couldn’t undo that. Check your connection and try again.'))
      } finally {
        setSaving(false)
      }
    },
  })

  // Saves straight away (no dialog), then offers Undo.
  const saveNow = async (next: PlainTier[], done: string) => {
    const previous = asPlain(tiers)
    setSaving(true)
    try {
      await save(next)
      toast.success(done, { action: undoAction(previous) })
    } catch {
      toast.error(t('policies.saveFailed', 'Your rules didn’t change: that didn’t save. Check your connection and try again.'))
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
      <SectionTitle>{t('policies.title', 'Priority rules — {{daycare}}', { daycare: grant.daycareName ?? '' })}</SectionTitle>
      <p className="mb-4 text-sm text-slate-600">
        {t(
          'policies.intro',
          'Children are grouped into the first tier they match, top to bottom; within a tier, order defaults to application date. Your rules apply only to your own waitlist — the platform never overrides them.'
        )}
      </p>

      <Card>
        <h3 className="mb-2 font-semibold text-arctic-800">{t('policies.currentTiers', 'Your tiers (highest priority first)')}</h3>
        <ol className="space-y-2">
          {tiers.map((tier, i) => (
            // Wraps on phones, so the name gets the full width and the buttons go underneath.
            <li key={tier.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-2">
              <div className="flex min-w-48 flex-1 items-center gap-2">
                <Badge tone="arctic">#{i + 1}</Badge>
                <div className="min-w-0">
                  <input
                    className="w-full rounded border border-transparent px-1 text-sm font-medium hover:border-slate-300"
                    aria-label={t('policies.tierName', 'Name of tier #{{pos}}', { pos: i + 1 })}
                    defaultValue={tier.label}
                    disabled={saving}
                    onBlur={(e) => {
                      const label = e.target.value.trim()
                      if (label && label !== tier.label) rename(i, label)
                      else e.target.value = tier.label
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                  />
                  <div className="px-1 text-xs text-slate-500">{kindLabel[tier.kind]}</div>
                </div>
              </div>
              <div className="ml-auto flex shrink-0 gap-1">
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={t('policies.moveUp', 'Move “{{tier}}” up', { tier: tier.label })}
                  disabled={i === 0 || saving}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={t('policies.moveDown', 'Move “{{tier}}” down', { tier: tier.label })}
                  disabled={i === tiers.length - 1 || saving}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </Button>
                <Button
                  variant="danger"
                  size="icon"
                  aria-label={t('policies.remove', 'Remove “{{tier}}”', { tier: tier.label })}
                  disabled={tiers.length === 1 || saving}
                  onClick={() => askRemove(i)}
                >
                  ✕
                </Button>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-slate-500">
          {t('policies.tierNote', 'Tip: keep a “General waitlist” catch-all tier last so every applicant lands in a tier.')}
        </p>
      </Card>

      <Card className="mt-4">
        <h3 className="mb-2 font-semibold text-arctic-800">{t('policies.templates', 'Add from platform templates')}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {templates.map((tpl) => (
            <div key={tpl.id} className="rounded-lg border border-slate-200 p-3">
              <div className="text-sm font-medium">{tpl.name}</div>
              <div className="mb-2 text-xs text-slate-500">{tpl.description}</div>
              <Button variant="secondary" disabled={saving} onClick={() => askTemplate(tpl)}>
                {t('policies.addTemplate', 'Add tiers')}
              </Button>
            </div>
          ))}
        </div>
      </Card>

      <Card className="mt-4">
        <h3 className="mb-2 font-semibold text-arctic-800">{t('policies.custom', 'Create a custom tier')}</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-500">{t('policies.customLabel', 'Tier label')}</span>
            <input
              className="rounded-lg border border-slate-300 px-2 py-1.5"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
            />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-500">{t('policies.customMatch', 'Who it matches')}</span>
            <select
              className="rounded-lg border border-slate-300 px-2 py-1.5"
              value={customKind}
              onChange={(e) => setCustomKind(e.target.value as TierKind)}
            >
              {(Object.keys(kindLabel) as TierKind[]).map((k) => (
                <option key={k} value={k}>
                  {kindLabel[k]}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={!customLabel.trim() || saving} onClick={askCustom}>
            {t('policies.addCustom', 'Add tier')}
          </Button>
        </div>
      </Card>

      {pending && (
        <ConfirmDialog
          title={pending.title}
          confirmLabel={pending.confirmLabel}
          tone={pending.tone}
          onConfirm={async () => {
            const previous = asPlain(tiers)
            await save(pending.next)
            if (pending.clearCustom) setCustomLabel('')
            toast.success(pending.done, { action: undoAction(previous) })
          }}
          onClose={() => setPending(null)}
        >
          {pending.body}
        </ConfirmDialog>
      )}
    </div>
  )
}
