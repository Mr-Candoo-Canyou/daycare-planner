import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, useQuery } from '../../backend'
import type { WaitlistRow } from '../../backend/types'
import { AGE_GROUPS } from '../../domain/types'
import type { AgeGroup } from '../../domain/types'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Loading,
  Modal,
  MoreIcon,
  Note,
  queryFallback,
  SectionTitle,
  SheetAction,
  Spinner,
  inputClass,
  useToast,
} from '../../components/ui'
import { formatDate, formatDay, formatWeekdayDate, timeLeft } from '../../i18n/dates'
import { groupNameWithAges } from '../../components/Availability'
import { TimeLeft, useDeadlineWhen } from '../../components/Deadline'
import { LiveView } from '../../components/Freshness'
import { usePageTitle } from '../../components/usePageTitle'

type Direction = -1 | 1
type Outcome = 'done' | 'failed' | 'skipped'

// Daycare waitlist management (SPEC §4.3). Staff see the list and can add
// notes/flags; admins additionally reorder within tiers, mark ineligible,
// and trigger offers. Cross-daycare data (rankings, other applications) is
// never shown — data minimization (§5).
//
// Phones get one card per child, grouped by tier, with everything you can
// do to that child in a "⋯" action sheet. Wider screens keep the table.
export function WaitlistPage() {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const { grant, session } = useSession()
  const daycareId = grant?.daycareId
  usePageTitle(t('waitlist.title', 'Waitlist — {{daycare}}', { daycare: grant?.daycareName ?? '' }))
  const q = useQuery(
    () => (daycareId ? backend.getDaycareWaitlist(daycareId) : Promise.resolve(null)),
    [daycareId],
    { live: true }
  )
  const settingsQ = useQuery(() => backend.getSettings())
  const toast = useToast()

  // The child is fixed when the dialog opens: once the offer lands, "next
  // eligible" moves on, and the dialog must not follow it.
  const [offerTo, setOfferTo] = useState<WaitlistRow | null>(null)
  // The child just offered a spot, until the reloaded list shows the offer:
  // on Slow 3G their room went on offering them the same spot for about 2 s
  // after the confirm closed (2027-01-02).
  // One per room: a second room's offer mustn't lift the first's (review).
  const [sentTo, setSentTo] = useState<string[]>([])
  const [lastSentAt, setLastSentAt] = useState(0)
  // The sheet follows the child, not the row index, so it stays right while they move.
  const [sheetFor, setSheetFor] = useState<string | null>(null)
  const [noteFor, setNoteFor] = useState<WaitlistRow | null>(null)
  // Notes just saved, shown in their row until the reloaded list has them:
  // on Slow 3G the row went without the new note for ~2 s after "Note
  // added", inviting a second, duplicate one (2027-01-02). Each counts the
  // notes with its text the row had before it, so a note repeating an
  // earlier one ("Called, no answer") shows too (review of 2027-01-02).
  const [justNoted, setJustNoted] = useState<{ entryId: string; body: string; had: number }[]>([])
  const [ineligibleFor, setIneligibleFor] = useState<WaitlistRow | null>(null)
  const [applicantFor, setApplicantFor] = useState<WaitlistRow | null>(null)
  // Only the children who need one age group (W-8): spots are offered per
  // age group, and a real list is long. Null: everyone.
  const [only, setOnly] = useState<AgeGroup | null>(null)
  // A filter that stops applying (the last child needing that group left)
  // is switched off for good, not just hidden: a new child needing it later
  // mustn't switch it back on (review, 2027-01-01).
  useEffect(() => {
    const d = q.data
    if (!only || !d) return
    if (!(d.groups[only].capacity > 0 || d.rows.some((r) => r.groupNeeded === only))) setOnly(null)
  }, [only, q.data])

  // One reorder or flag change at a time, and the next waits until the list
  // has reloaded. On a slow connection the request can finish well before
  // the new list arrives, and a tap in between would aim at a stale row
  // (wrong position in the toast, a tier boundary that has moved).
  const inFlight = useRef(false)
  const reloading = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [justMoved, setJustMoved] = useState<string | null>(null)
  const refocus = useRef<{ entryId: string; dir: Direction } | null>(null)

  const release = () => {
    if (reloading.current) clearTimeout(reloading.current)
    reloading.current = null
    inFlight.current = false
    setBusy(null)
  }
  // Waits for the reloaded list, or 5 s if it never comes.
  const holdUntilReload = () => {
    reloading.current = setTimeout(release, 5000)
  }
  useEffect(() => () => {
    if (reloading.current) clearTimeout(reloading.current)
  }, [])

  const data = q.data
  const copies = (notes: string[], body: string) => notes.filter((x) => x === body).length
  // Not in the list yet: it has no more copies of the text than before.
  const notYetIn = (row: WaitlistRow, n: (typeof justNoted)[number]) => n.entryId === row.entryId && copies(row.notes, n.body) <= n.had
  const notesFor = (row: WaitlistRow) => [...row.notes, ...justNoted.filter((n) => notYetIn(row, n)).map((n) => n.body)]
  useEffect(() => {
    if (!data || justNoted.length === 0) return
    const waiting = justNoted.filter((n) => data.rows.some((r) => notYetIn(r, n)))
    if (waiting.length < justNoted.length) setJustNoted(waiting)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])
  // Those the list doesn't show an offer for yet.
  const awaitingList = (entryId: string) => sentTo.includes(entryId) && !!data?.rows.some((r) => r.entryId === entryId && !r.hasOpenOffer)
  const stillAwaited = sentTo.filter(awaitingList)
  // Once the list shows it (or the child has left it), forget it: a later
  // offer to the same child mustn't be held back.
  useEffect(() => {
    if (data && stillAwaited.length < sentTo.length) setSentTo(stillAwaited)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, sentTo])
  const sheetRow = sheetFor ? (data?.rows.find((r) => r.entryId === sheetFor) ?? null) : null

  useEffect(() => {
    if (reloading.current) release()
    // Reordering in the table can move the focused row's DOM node, which
    // drops focus. Put it back on the arrow that was used.
    const f = refocus.current
    if (!f || !data) return
    refocus.current = null
    if (document.activeElement && document.activeElement !== document.body) return
    const arrows = document.querySelectorAll<HTMLElement>(`[data-move="${f.dir}"][data-entry="${f.entryId}"]`)
    ;[...arrows].find((el) => el.offsetParent !== null)?.focus()
  }, [data])

  useEffect(() => {
    if (!justMoved) return
    const timer = setTimeout(() => setJustMoved(null), 1500)
    return () => clearTimeout(timer)
  }, [justMoved])

  // The child left the list while their sheet was open (marked ineligible,
  // or their family accepted elsewhere).
  useEffect(() => {
    if (sheetFor && data && !sheetRow) setSheetFor(null)
  }, [sheetFor, data, sheetRow])

  if (!daycareId || !session) return null
  if (q.error && !data) return <ErrorState onRetry={q.reload} />
  if (!data) return <Loading />
  const dcId: string = daycareId
  const isAdmin = grant.role === 'daycare_admin'
  const { rows, openSpots, openOffers } = data
  // One row per age group the daycare offers (persona review #5). Who each
  // spot goes to is picked by the backend (nextEligible / SQL
  // app.next_eligible_entry, per group): children who didn't answer this
  // daycare's last offer for their group are passed over once.
  const rooms = AGE_GROUPS.filter((g) => data.groups[g].capacity > 0).map((g) => {
    const inGroup = rows.filter((r) => r.groupNeeded === g)
    const next = inGroup.find((r) => r.nextEligible) ?? null
    return {
      group: g,
      inGroup,
      next,
      spots: data.groups[g].openSpots,
      // Named only when they sit above the child the offer goes to.
      passedOver: next ? inGroup.slice(0, inGroup.indexOf(next)).filter((r) => r.passedOver && !r.hasOpenOffer).map((r) => r.childName) : [],
    }
  })
  const offerLabel: Record<AgeGroup, string> = {
    infant: t('waitlist.offerInfant', 'Offer an infant spot'),
    toddler: t('waitlist.offerToddler', 'Offer a toddler spot'),
    preschool: t('waitlist.offerPreschool', 'Offer a preschool spot'),
  }
  const windowDays = settingsQ.data?.offerWindowDays

  const ageLabel: Record<string, string> = {
    infant: t('ageGroup.infantShort', 'Infant'),
    toddler: t('ageGroup.toddlerShort', 'Toddler'),
    preschool: t('ageGroup.preschoolShort', 'Preschool'),
  }
  const tierName = (r: WaitlistRow) => r.tierLabel || t('waitlist.noTier', 'Unmatched')

  const needing = (g: AgeGroup) => rows.filter((r) => r.groupNeeded === g).length
  const filterGroups = AGE_GROUPS.filter((g) => data.groups[g].capacity > 0 || needing(g) > 0)
  // The filter in force: one that no longer applies (the last child needing
  // that group left the list) is off, so it can't hide everyone with no
  // control left to undo it (review of 2027-01-01).
  const filter = only && filterGroups.includes(only) ? only : null

  // Manual reordering stays inside a tier (§4.3). Rows come in list order, so
  // a neighbour with another tier index is a boundary.
  const blockedReason = (i: number, dir: Direction): string | null => {
    const row = rows[i]
    // The neighbour a move would pass may be hidden by the filter.
    if (filter) return t('waitlist.filteredNoMove', 'To move {{child}}, show every age group: a move passes the child next on the whole list.', { child: row.childName })
    const j = i + dir
    if (j < 0) return t('waitlist.atTop', '{{child}} is already first on your list.', { child: row.childName })
    if (j >= rows.length) return t('waitlist.atBottom', '{{child}} is already last on your list.', { child: row.childName })
    if (rows[j].tierIndex === row.tierIndex) return null
    return dir < 0
      ? t('waitlist.tierTop', '{{child}} is first in “{{tier}}”. Children can’t move above a higher-priority tier.', { child: row.childName, tier: tierName(row) })
      : t('waitlist.tierBottom', '{{child}} is last in “{{tier}}”. Children can’t move below a lower-priority tier.', { child: row.childName, tier: tierName(row) })
  }

  const move = async (row: WaitlistRow, dir: Direction): Promise<Outcome> => {
    if (inFlight.current) return 'skipped'
    inFlight.current = true
    setBusy(`${row.entryId}:${dir}`)
    try {
      await backend.moveEntry(dcId, row.entryId, dir)
    } catch {
      release()
      return 'failed'
    }
    holdUntilReload()
    setJustMoved(row.entryId)
    return 'done'
  }

  const movedMessage = (row: WaitlistRow, position: number, dir: Direction) =>
    dir < 0
      ? t('waitlist.movedUp', '{{child}} moved up to #{{position}}.', { child: row.childName, position })
      : t('waitlist.movedDown', '{{child}} moved down to #{{position}}.', { child: row.childName, position })

  const moveFromTable = async (row: WaitlistRow, i: number, dir: Direction) => {
    if (inFlight.current) return
    const reason = blockedReason(i, dir)
    if (reason) {
      toast.info(reason, { key: 'reorder' })
      return
    }
    refocus.current = { entryId: row.entryId, dir }
    const result = await move(row, dir)
    if (result === 'done') toast.success(movedMessage(row, i + 1 + dir, dir), { key: 'reorder' })
    if (result === 'failed') {
      refocus.current = null
      toast.error(t('waitlist.moveFailed', 'Couldn’t move {{child}}. Check your connection and try again.', { child: row.childName }), { key: 'reorder' })
    }
  }

  const flagFailed = (row: WaitlistRow) =>
    t('waitlist.flagFailed', 'Couldn’t change the flag on {{child}}. Check your connection and try again.', { child: row.childName })

  const setFlag = async (row: WaitlistRow, flagged: boolean): Promise<Outcome> => {
    if (inFlight.current) return 'skipped'
    inFlight.current = true
    setBusy(`${row.entryId}:flag`)
    try {
      await backend.setEntryFlag(row.entryId, flagged)
    } catch {
      release()
      return 'failed'
    }
    holdUntilReload()
    toast.success(
      flagged
        ? t('waitlist.flaggedToast', '{{child}} is flagged.', { child: row.childName })
        : t('waitlist.unflaggedToast', 'Flag removed from {{child}}.', { child: row.childName }),
      {
        action: {
          label: t('waitlist.undo', 'Undo'),
          onClick: async () => {
            if ((await setFlag(row, !flagged)) === 'failed') toast.error(flagFailed(row))
          },
        },
      }
    )
    return 'done'
  }

  // The rows shown, with their place on the whole list (numbers never change
  // with the filter).
  const shown = rows.map((row, i) => ({ row, i })).filter(({ row }) => !filter || row.groupNeeded === filter)

  // Consecutive rows with the same tier, for the phone layout's headings.
  const groups: { tierIndex: number; label: string; rows: { row: WaitlistRow; i: number }[] }[] = []
  shown.forEach(({ row, i }) => {
    const last = groups[groups.length - 1]
    if (last && last.tierIndex === row.tierIndex) last.rows.push({ row, i })
    else groups.push({ tierIndex: row.tierIndex, label: tierName(row), rows: [{ row, i }] })
  })

  return (
    <div>
      <SectionTitle level={1}>
        {t('waitlist.title', 'Waitlist — {{daycare}}', { daycare: grant.daycareName ?? '' })}
      </SectionTitle>

      {/* SPEC §7.3: positions and offer deadlines are never shown from an out-of-date copy as if live. */}
      <LiveView q={q} changed={t('fresh.waitlistChanged', 'The list and its offers may have changed since.')}>
      <Card className="mb-4">
        <dl className="grid grid-cols-3 gap-3">
          {(
            [
              ['waiting', rows.length, t('waitlist.statWaiting', 'children waiting')],
              ['spots', openSpots, t('waitlist.statOpenSpots', 'open spots')],
              ['offers', openOffers, t('waitlist.statOffers', 'offers awaiting a reply')],
            ] as const
          ).map(([key, value, label]) => (
            <div key={key} className="flex flex-col-reverse justify-end">
              <dt className="text-sm text-slate-600">{label}</dt>
              <dd className="text-2xl font-bold text-arctic-800">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-sm text-slate-600">
          {t('waitlist.statSpotsHintGroups', 'Open spots are your capacity minus enrolled children and offers awaiting a reply, counted per age group.')}
        </p>
      </Card>

      {isAdmin && (
        <Card className="mb-4">
          <h2 className="font-semibold text-arctic-800">{t('waitlist.offerCardTitle', 'Offer a spot')}</h2>
          <p className="mt-1 text-sm text-slate-600">
            {t('waitlist.offerCardHint', 'Each spot goes to the next child who needs that age group, under your priority rules.')}
          </p>
          <ul className="mt-2 divide-y divide-slate-100">
            {rooms.map((room) => (
              <li key={room.group} className="py-3 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 text-sm">
                    <div className="font-medium text-slate-900">{groupNameWithAges(t, room.group)}</div>
                    <div className="text-slate-700">
                      {room.next && awaitingList(room.next.entryId) ? (
                        // The offer exists either way; "updating" only while an update can come.
                        q.failedAt !== null && q.failedAt >= lastSentAt
                          ? t('waitlist.roomOffered', 'Offer sent to {{child}}.', { child: room.next.childName })
                          : t('waitlist.roomJustOffered', 'Offer sent to {{child}}. Updating the list…', { child: room.next.childName })
                      ) : (
                      <>
                      {room.spots === 0
                        ? t('waitlist.roomNoSpots', 'No open spots')
                        : room.spots === 1
                          ? t('waitlist.roomOneSpot', '1 open spot')
                          : t('waitlist.roomSpots', '{{count}} open spots', { count: room.spots })}
                      {' · '}
                      {room.next ? (
                        <>
                          {t('waitlist.roomNext', 'next:')} <span className="font-semibold">{room.next.childName}</span>{' '}
                          <Badge tone="arctic">{tierName(room.next)}</Badge>
                        </>
                      ) : room.inGroup.length === 0 ? (
                        t('waitlist.roomNobody', 'nobody is waiting for this age group')
                      ) : (
                        t('waitlist.roomAllOffered', 'everyone waiting for it has an offer')
                      )}
                      </>
                      )}
                    </div>
                  </div>
                  <Button
                    className="w-full sm:w-auto"
                    disabled={!room.next || room.spots === 0 || offerTo !== null || awaitingList(room.next.entryId)}
                    onClick={() => room.next && setOfferTo(room.next)}
                  >
                    {offerLabel[room.group]}
                  </Button>
                </div>
                {room.next && (room.next.passedOver || room.passedOver.length > 0) && (
                  <p className="mt-2 text-sm text-slate-600">
                    {room.next.passedOver
                      ? t('waitlist.offeredAgain', '{{child}} didn’t answer your last offer, but nobody else is waiting for one, so the spot can go to them again.', {
                          child: room.next.childName,
                        })
                      : t('waitlist.passedOver', '{{children}} didn’t answer your last offer, so the next offer passes them over. They keep their place and are back in line after it.', {
                          children: new Intl.ListFormat(lang, { type: 'conjunction' }).format(room.passedOver),
                        })}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {openSpots === 0 && (
            <Note className="mt-3">{t('waitlist.noSpots', 'No open spots right now — offers unlock when capacity frees up.')}</Note>
          )}
        </Card>
      )}

      {data.recentExits.length > 0 && (
        // What this daycare's own offers led to (persona review #7; Will,
        // 2026-12-21). Staff see it too: it's about the list they work from.
        <Card className="mb-4">
          <h2 className="font-semibold text-arctic-800">{t('waitlist.recentTitle', 'Your offers lately')}</h2>
          <ul className="mt-2 space-y-1.5 text-sm text-slate-800">
            {data.recentExits.map((x, i) => {
              const date = formatWeekdayDate(x.at, lang)
              return (
                <li key={`${x.childName}-${x.at}-${i}`}>
                  {x.kind === 'declined'
                    ? t('waitlist.recentDeclined', '{{child}}’s family declined your offer on {{date}}, so {{child}} is off your list.', { child: x.childName, date })
                    : x.kind === 'unanswered'
                      ? t('waitlist.recentUnanswered', '{{child}}’s family didn’t answer a second offer, so {{child}} left your list on {{date}}.', { child: x.childName, date })
                      : t('waitlist.recentAccepted', '{{child}}’s family accepted your offer on {{date}}.', { child: x.childName, date })}
                </li>
              )
            })}
          </ul>
          <p className="mt-2 text-sm text-slate-600">{t('waitlist.recentNote', 'From the last 30 days.')}</p>
        </Card>
      )}

      {rows.length === 0 ? (
        <EmptyState>{t('waitlist.empty', 'The waitlist is empty.')}</EmptyState>
      ) : (
        <>
          {/* The tier headings below sit under this one. */}
          <h2 className="sr-only">{t('waitlist.listTitle', 'Children waiting')}</h2>
          {/* Who needs which room (W-8): offers go per age group. */}
          {(filterGroups.length > 1 || filter) && (
            <div className="mb-3">
              <div role="group" aria-label={t('waitlist.filterLabel', 'Show children who need a spot in')} className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-sm text-slate-700">{t('waitlist.filterLead', 'Needs a spot in:')}</span>
                {[null, ...filterGroups].map((g) => (
                  <Button
                    key={g ?? 'all'}
                    variant={filter === g ? 'primary' : 'secondary'}
                    aria-pressed={filter === g}
                    onClick={() => setOnly(g)}
                  >
                    {g ? `${ageLabel[g]} (${needing(g)})` : t('waitlist.filterAll', 'Any age group ({{count}})', { count: rows.length })}
                  </Button>
                ))}
              </div>
              {filter && (
                <p className="mt-2 text-sm text-slate-600" role="status">
                  {t('waitlist.filterShowing', 'Showing {{shown}} of {{total}}, numbered by their place on the whole list. Moving children up or down needs the whole list.', {
                    shown: shown.length,
                    total: rows.length,
                  })}
                </p>
              )}
            </div>
          )}
          {filter && shown.length === 0 && <EmptyState>{t('waitlist.filterNobody', 'Nobody on your list needs a spot in this age group.')}</EmptyState>}
          {/* Phones and tablets: one card per child, grouped by priority tier.
              The table needs about 900 px, more with touch-sized controls. */}
          <div className="space-y-4 lg:hidden">
            {groups.map((g) => (
              <section key={g.rows[0].row.entryId} aria-labelledby={`tier-${g.rows[0].row.entryId}`}>
                <h3 id={`tier-${g.rows[0].row.entryId}`} className="mb-1.5 px-1 text-sm font-semibold text-slate-700">
                  {g.label} <span className="font-normal text-slate-500">({g.rows.length})</span>
                </h3>
                <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                  {g.rows.map(({ row, i }) => (
                    <li
                      key={row.entryId}
                      className={`flex items-start gap-3 py-3 pl-3 pr-1.5 transition-colors duration-700 ${justMoved === row.entryId ? 'bg-arctic-50' : ''}`}
                    >
                      <span className="min-w-6 pt-0.5 text-base font-semibold text-arctic-800">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-slate-900">{row.childName}</p>
                        <p className="text-sm text-slate-600">
                          {ageLabel[row.ageGroup]} · {t('waitlist.addedOn', 'added {{date}}', { date: formatDate(row.dateAdded, lang) })}
                        </p>
                        <RowStatus row={row} offerable={data.groups[row.groupNeeded].capacity > 0} />
                        <RowNotes notes={notesFor(row)} />
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="shrink-0 text-slate-600"
                        aria-haspopup="dialog"
                        aria-label={t('waitlist.actionsFor', 'Actions for {{child}}', { child: row.childName })}
                        onClick={() => setSheetFor(row.entryId)}
                      >
                        <MoreIcon className="size-5" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          {/* Wider screens: the table, with every action on the row. It scrolls
              inside its card if a long name or translation still won't fit:
              a page wider than the screen drags every dialog off-screen with it. */}
          <Card className={shown.length === 0 ? 'hidden' : 'hidden lg:block'}>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="py-1.5">#</th>
                    <th>{t('waitlist.colChild', 'Child')}</th>
                    <th>{t('waitlist.colAge', 'Age group')}</th>
                    <th>{t('waitlist.colTier', 'Priority tier')}</th>
                    <th>{t('waitlist.colAdded', 'Added')}</th>
                    <th>{t('waitlist.colStatus', 'Status')}</th>
                    <th className="text-right">{t('waitlist.colActions', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ row, i }) => (
                    <tr
                      key={row.entryId}
                      className={`border-b border-slate-100 align-top transition-colors duration-700 ${justMoved === row.entryId ? 'bg-arctic-50' : ''}`}
                    >
                      <td className="py-2 pr-2 font-semibold text-arctic-800">{i + 1}</td>
                      <td className="py-2 pr-3">
                        {/* Opens the applicant view (UX-8). */}
                        <button
                          className="rounded text-left font-medium text-arctic-700 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-arctic-600"
                          aria-haspopup="dialog"
                          onClick={() => setApplicantFor(row)}
                        >
                          {row.childName}
                        </button>
                        <RowNotes notes={notesFor(row)} />
                      </td>
                      <td className="py-2 pr-3">{ageLabel[row.ageGroup]}</td>
                      <td className="py-2 pr-3 text-slate-800">{tierName(row)}</td>
                      <td className="whitespace-nowrap py-2 pr-3">{formatDate(row.dateAdded, lang)}</td>
                      <td className="py-2 pr-3">
                        <RowStatus row={row} offerable={data.groups[row.groupNeeded].capacity > 0} />
                      </td>
                      <td className="whitespace-nowrap py-2 text-right">
                        <div className="inline-flex items-center gap-1">
                          {isAdmin &&
                            rows.length > 1 &&
                            !filter &&
                            ([-1, 1] as const).map((dir) => {
                              const reason = blockedReason(i, dir)
                              const label =
                                dir < 0
                                  ? t('waitlist.moveUpLabel', 'Move {{child}} up', { child: row.childName })
                                  : t('waitlist.moveDownLabel', 'Move {{child}} down', { child: row.childName })
                              return (
                                // aria-disabled, not disabled: a tap still says why, and focus stays put.
                                <Button
                                  key={dir}
                                  variant="secondary"
                                  size="icon"
                                  data-move={dir}
                                  data-entry={row.entryId}
                                  aria-label={label}
                                  aria-disabled={reason ? true : undefined}
                                  aria-busy={busy === `${row.entryId}:${dir}` || undefined}
                                  title={reason ?? label}
                                  className={reason ? 'cursor-not-allowed text-slate-300 hover:bg-white' : ''}
                                  onClick={(e) => {
                                    // The second click of a double click would land on whichever
                                    // child has just slid under the pointer. Keyboard clicks have
                                    // detail 0, so Enter can still be pressed again and again.
                                    if (e.detail > 1) return
                                    moveFromTable(row, i, dir)
                                  }}
                                >
                                  {busy === `${row.entryId}:${dir}` ? <Spinner className="size-4" /> : dir < 0 ? '↑' : '↓'}
                                </Button>
                              )
                            })}
                          {/* Note, flag, details and "ineligible" in the same sheet as on
                              phones (W-8): a red button on every row was the loudest
                              thing in the table. */}
                          <Button
                            variant="secondary"
                            size="icon"
                            className="ml-1"
                            aria-haspopup="dialog"
                            aria-label={t('waitlist.actionsFor', 'Actions for {{child}}', { child: row.childName })}
                            title={t('waitlist.actionsFor', 'Actions for {{child}}', { child: row.childName })}
                            onClick={() => setSheetFor(row.entryId)}
                          >
                            <MoreIcon className="size-5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Note className="mt-3">
            {t(
              'waitlist.privacyNoteExits',
              'You see only applications to your centre. Family rankings and applications to other daycares are never shown. When a family leaves your list, you’re told why only if they declined your offer or didn’t answer two of them.'
            )}
          </Note>
        </>
      )}

      {sheetRow && (
        <RowSheet
          row={sheetRow}
          index={rows.indexOf(sheetRow)}
          rows={rows}
          isAdmin={isAdmin}
          tierName={tierName(sheetRow)}
          ageGroup={ageLabel[sheetRow.ageGroup]}
          busy={busy}
          blockedReason={blockedReason}
          onMove={(dir) => move(sheetRow, dir)}
          onFlag={() => setFlag(sheetRow, !sheetRow.flagged)}
          onNote={() => {
            setSheetFor(null)
            setNoteFor(sheetRow)
          }}
          onDetails={() => {
            setSheetFor(null)
            setApplicantFor(sheetRow)
          }}
          onIneligible={() => {
            setSheetFor(null)
            setIneligibleFor(sheetRow)
          }}
          onClose={() => setSheetFor(null)}
        />
      )}

      {offerTo && (
        <ConfirmDialog
          title={t('waitlist.offerTitle', 'Offer the spot to {{child}}?', { child: offerTo.childName })}
          confirmLabel={t('waitlist.offerConfirm', 'Offer the spot to {{child}}', { child: offerTo.childName })}
          cancelLabel={t('waitlist.offerCancel', 'Not yet')}
          onConfirm={async () => {
            await backend.makeOffer(offerTo.entryId)
            const sent = offerTo.entryId
            setSentTo((ids) => [...ids, sent])
            setLastSentAt(Date.now())
            toast.success(
              windowDays
                ? t('waitlist.offerSent', 'Offer sent to {{child}}’s family. They have {{days}} days to reply.', { child: offerTo.childName, days: windowDays })
                : t('waitlist.offerSentShort', 'Offer sent to {{child}}’s family.', { child: offerTo.childName })
            )
          }}
          onClose={() => setOfferTo(null)}
        >
          <p>
            {t('waitlist.offerWho', '{{child}} is next under your priority rules: {{tier}}, {{ageGroup}}.', {
              child: offerTo.childName,
              tier: tierName(offerTo),
              ageGroup: ageLabel[offerTo.groupNeeded],
            })}
          </p>
          <p>
            {windowDays
              ? t('waitlist.offerWindow', 'Their family is told now and has {{days}} days to accept or decline.', { days: windowDays })
              : t('waitlist.offerWindowShort', 'Their family is told now and has a set number of days to accept or decline.')}{' '}
            {t('waitlist.offerAfter', 'If they decline or don’t answer in time, you can offer the spot to the next child.')}
          </p>
        </ConfirmDialog>
      )}

      {noteFor && (
        <NoteDialog
          row={noteFor}
          onSaved={(body) => {
            const row = data?.rows.find((r) => r.entryId === noteFor.entryId)
            // Copies in the list, and those just saved that it doesn't have yet.
            const had = (ns: typeof justNoted) =>
              row ? copies(row.notes, body) + ns.filter((n) => n.body === body && notYetIn(row, n)).length : 0
            setJustNoted((ns) => [...ns, { entryId: noteFor.entryId, body, had: had(ns) }])
          }}
          onClose={() => setNoteFor(null)}
        />
      )}
      {ineligibleFor && <IneligibleDialog row={ineligibleFor} onClose={() => setIneligibleFor(null)} />}
      {applicantFor && <ApplicantDialog row={applicantFor} tierName={tierName(applicantFor)} onClose={() => setApplicantFor(null)} />}
      </LiveView>
    </div>
  )
}

// ------------------------------------------------------------ row pieces

/** Badges for what's going on with this child, plus the offer's deadline. */
// `offerable`: the daycare has capacity in the age group this child needs,
// so "next" for that group means an offer could go to them.
function RowStatus({ row, offerable }: { row: WaitlistRow; offerable: boolean }) {
  const { t } = useTranslation()
  const badges = []
  if (row.hasOpenOffer) badges.push(<Badge key="offer" tone="green">{t('waitlist.offerPending', 'Offer out')}</Badge>)
  else if (row.nextEligible && offerable) badges.push(<Badge key="next" tone="arctic">{t('waitlist.nextOffer', 'Next offer')}</Badge>)
  else if (row.passedOver) badges.push(<Badge key="passed">{t('waitlist.passedOverBadge', 'Passed over once')}</Badge>)
  // Needs an age group this daycare has no room for (§4.2.7): they never
  // come up for an offer here, and their family is told on My family.
  if (!offerable) badges.push(<Badge key="group">{t('waitlist.noRoomForGroup', 'No room for their age group')}</Badge>)
  if (row.flagged) badges.push(<Badge key="flag" tone="amber">{t('waitlist.flagged', 'Flagged')}</Badge>)
  if (badges.length === 0) return null
  return (
    <div className="mt-1.5 space-y-1 lg:mt-0">
      <div className="flex flex-wrap gap-1.5 *:whitespace-nowrap">{badges}</div>
      {row.offerExpiresAt && <OfferDeadline iso={row.offerExpiresAt} />}
    </div>
  )
}

/** "Reply due Thu 24 Dec, 10:34 p.m. · 2 days left", on Iqaluit time. */
function OfferDeadline({ iso }: { iso: string }) {
  const { t } = useTranslation()
  const when = useDeadlineWhen()(iso)
  if (timeLeft(iso).passed) return <p className="text-sm text-slate-700">{t('waitlist.replyWasDue', 'Reply was due {{when}}.', { when })}</p>
  return (
    <p className="text-sm text-slate-700">
      {t('waitlist.replyDue', 'Reply due {{when}}', { when })}
      <TimeLeft iso={iso} separated />
    </p>
  )
}

function RowNotes({ notes }: { notes: string[] }) {
  const { t } = useTranslation()
  if (notes.length === 0) return null
  return (
    <ul className="mt-1.5 space-y-0.5 text-sm text-slate-600" aria-label={t('waitlist.notesLabel', 'Notes')}>
      {notes.map((n, j) => (
        <li key={j} className="break-words">
          <span aria-hidden="true">💬 </span>
          {n}
        </li>
      ))}
    </ul>
  )
}

// ------------------------------------------------------------ action sheet

/**
 * Everything you can do to one child, for phones. Moves happen here and the
 * sheet stays open, so a child can go up several places in a row; the
 * summary line shows where they are now.
 */
function RowSheet({
  row,
  index,
  rows,
  isAdmin,
  tierName,
  ageGroup,
  busy,
  blockedReason,
  onMove,
  onFlag,
  onNote,
  onDetails,
  onIneligible,
  onClose,
}: {
  row: WaitlistRow
  index: number
  rows: WaitlistRow[]
  isAdmin: boolean
  tierName: string
  ageGroup: string
  busy: string | null
  blockedReason: (i: number, dir: Direction) => string | null
  onMove: (dir: Direction) => Promise<Outcome>
  onFlag: () => Promise<Outcome>
  onNote: () => void
  onDetails: () => void
  onIneligible: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [status, setStatus] = useState('')
  const [failed, setFailed] = useState(false)
  const upRef = useRef<HTMLButtonElement>(null)
  const downRef = useRef<HTMLButtonElement>(null)
  const position = index + 1

  // A move to the top (or bottom) disables the button that had focus; move
  // focus to the other arrow so the keyboard isn't left outside the sheet.
  useEffect(() => {
    // Chrome moves focus off a newly disabled button only after this runs.
    const active = document.activeElement as HTMLButtonElement | null
    if (active && active !== document.body && !active.disabled) return
    const other = [upRef.current, downRef.current].find((b) => b && !b.disabled)
    other?.focus()
  }, [position])

  const move = async (dir: Direction) => {
    setFailed(false)
    const result = await onMove(dir)
    if (result === 'failed') setFailed(true)
    if (result === 'done')
      setStatus(
        dir < 0
          ? t('waitlist.sheetMovedUp', 'Moved up to #{{position}}.', { position: position + dir })
          : t('waitlist.sheetMovedDown', 'Moved down to #{{position}}.', { position: position + dir })
      )
  }

  const flag = async () => {
    setFailed(false)
    const result = await onFlag()
    if (result === 'failed') setFailed(true)
    if (result === 'done') onClose()
  }

  const moveItem = (dir: Direction) => {
    const reason = blockedReason(index, dir)
    const neighbour = rows[index + dir]
    return (
      <SheetAction
        ref={dir < 0 ? upRef : downRef}
        disabled={!!reason}
        busy={busy === `${row.entryId}:${dir}`}
        hint={
          reason ??
          (dir < 0
            ? t('waitlist.moveAbove', 'Above {{child}}', { child: neighbour.childName })
            : t('waitlist.moveBelow', 'Below {{child}}', { child: neighbour.childName }))
        }
        onClick={() => move(dir)}
      >
        {dir < 0 ? t('waitlist.moveUp', 'Move up') : t('waitlist.moveDown', 'Move down')}
      </SheetAction>
    )
  }

  return (
    <Modal title={row.childName} onClose={onClose}>
      <p className="-mt-2 text-sm text-slate-600">
        {t('waitlist.sheetSummary', '#{{position}} of {{total}} · {{ageGroup}} · {{tier}}', {
          position,
          total: rows.length,
          ageGroup,
          tier: tierName,
        })}
      </p>
      {/* Always in the page, so screen readers announce what's put in it. */}
      <p role="status" className="text-sm font-medium text-emerald-800">
        {status}
      </p>
      {failed && (
        <Note tone="error" className="mt-3">
          <p role="alert">{t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')}</p>
        </Note>
      )}
      <div className="-mx-3 mt-3 divide-y divide-slate-100">
        {isAdmin && rows.length > 1 && (
          <div className="pb-1">
            {moveItem(-1)}
            {moveItem(1)}
          </div>
        )}
        <div className="py-1">
          <SheetAction aria-haspopup="dialog" hint={t('waitlist.detailsHint', 'Date of birth, start date, priority information and their answers')} onClick={onDetails}>
            {t('waitlist.details', 'Applicant details')}
          </SheetAction>
          <SheetAction onClick={onNote}>{t('waitlist.addNote', 'Add a note')}</SheetAction>
          <SheetAction
            busy={busy === `${row.entryId}:flag`}
            hint={t('waitlist.flagHint', 'Only staff at your daycare see flags.')}
            onClick={flag}
          >
            {row.flagged ? t('waitlist.removeFlag', 'Remove flag') : t('waitlist.flag', 'Flag')}
          </SheetAction>
        </div>
        {isAdmin && (
          <div className="pt-1">
            <SheetAction
              tone="danger"
              hint={t('waitlist.ineligibleHint', 'Takes {{child}} off your waitlist.', { child: row.childName })}
              onClick={onIneligible}
            >
              {t('waitlist.markIneligible', 'Mark ineligible…')}
            </SheetAction>
          </div>
        )}
      </div>
    </Modal>
  )
}

// ----------------------------------------------------------------- dialogs

// The applicant view (SPEC §4.3, UX-8): what a daycare needs to decide,
// for a child on its own list only, while the place is active. Never the
// family's ranking, other daycares, or who the parents are.
const CRITERIA: { id: 'indigenous' | 'sibling' | 'staffChild' | 'neighbourhood'; fallback: string }[] = [
  { id: 'indigenous', fallback: 'Member of an Indigenous community (self-declared)' },
  { id: 'sibling', fallback: 'Sibling currently enrolled at a daycare they applied to' },
  { id: 'staffChild', fallback: 'Parent works at a daycare they applied to' },
  { id: 'neighbourhood', fallback: 'Resident of the daycare’s neighbourhood' },
]

function ApplicantDialog({ row, tierName, onClose }: { row: WaitlistRow; tierName: string; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const q = useQuery(() => backend.getApplicant(row.entryId), [row.entryId])
  // Labels for the answers come from the IT-managed form.
  const schemaQ = useQuery(() => backend.getFormSchema())
  const fields = schemaQ.data?.fields ?? []
  const a = q.data
  const label = (id: string, fallback: string) => fields.find((f) => f.id === id)?.label ?? fallback
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Iqaluit' }).format(new Date())

  let body = queryFallback(q)
  if (!body && a) {
    // Community membership reads as the form asks it. The other three were
    // answered for this daycare alone (W-1), so they say so, in the
    // daycare's words rather than the parent's.
    const here: Record<string, string> = {
      sibling: t('applicant.siblingHere', 'A brother or sister is enrolled at your daycare'),
      staffChild: t('applicant.staffHere', 'A parent works at your daycare'),
      neighbourhood: t('applicant.neighbourhoodHere', 'Lives in your daycare’s neighbourhood'),
    }
    const declared = CRITERIA.filter((c) => a.criteria[c.id]).map((c) => here[c.id] ?? label(c.id, c.fallback))
    // Answers to the form's own questions; one whose question was later
    // removed from the form still shows, under a plain heading.
    const answers = Object.entries(a.formData)
      .filter(([id, v]) => !CRITERIA.some((c) => c.id === id) && v !== '' && v !== false && v !== undefined && v !== null)
      .map(([id, v]) => ({
        id,
        question: fields.find((f) => f.id === id)?.label ?? t('applicant.removedQuestion', 'A question no longer on the form'),
        answer: v === true ? t('applicant.yes', 'Yes') : String(v),
      }))
    const group = (g: typeof a.ageGroupNow) => groupNameWithAges(t, g)
    body = (
      <div className="space-y-4 text-base text-slate-700">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-slate-600">{t('applicant.dob', 'Date of birth')}</dt>
            <dd className="font-medium text-slate-900">{formatDay(a.dob, lang)}</dd>
          </div>
          <div>
            <dt className="text-sm text-slate-600">{t('applicant.start', 'Wants to start')}</dt>
            <dd className="font-medium text-slate-900">
              {a.desiredStartDate >= today
                ? formatDay(a.desiredStartDate, lang)
                : t('applicant.startPassed', 'As soon as possible (asked for {{date}})', { date: formatDay(a.desiredStartDate, lang) })}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-slate-600">{t('applicant.ageGroup', 'Age group')}</dt>
            <dd className="font-medium text-slate-900">
              {a.ageGroupNow === a.ageGroupNeeded
                ? group(a.ageGroupNow)
                : t('applicant.ageGroupChanges', '{{now}} now; {{then}} by their start date', { now: group(a.ageGroupNow), then: group(a.ageGroupNeeded) })}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-slate-600">{t('applicant.tier', 'Priority tier')}</dt>
            <dd className="font-medium text-slate-900">{tierName}</dd>
          </div>
          <div>
            <dt className="text-sm text-slate-600">{t('applicant.since', 'On your list since')}</dt>
            <dd className="font-medium text-slate-900">{formatDate(a.dateAdded, lang)}</dd>
          </div>
        </dl>
        <section>
          <h3 className="font-semibold text-slate-900">{t('applicant.criteriaTitle', 'Priority information')}</h3>
          {declared.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {declared.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-1">{t('applicant.criteriaNone', 'None declared.')}</p>
          )}
          <p className="mt-1 text-sm text-slate-600">{t('applicant.criteriaNote', 'Declared by the family. Check it the way you usually do.')}</p>
        </section>
        {answers.length > 0 && (
          <section>
            <h3 className="font-semibold text-slate-900">{t('applicant.answersTitle', 'Their answers')}</h3>
            <dl className="mt-1 space-y-2">
              {answers.map((x) => (
                <div key={x.id}>
                  <dt className="text-sm text-slate-600">{x.question}</dt>
                  <dd className="break-words">{x.answer}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
        <Note>{t('applicant.privacy', 'You don’t see where else this child applied or how the family ranked your daycare.')}</Note>
      </div>
    )
  }

  return (
    <Modal title={row.childName} onClose={onClose}>
      {body}
      <div className="mt-4 flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          {t('common.close', 'Close')}
        </Button>
      </div>
    </Modal>
  )
}


function NoteDialog({ row, onSaved, onClose }: { row: WaitlistRow; onSaved: (body: string) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const field = useRef<HTMLTextAreaElement>(null)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (inFlight.current) return
    const body = text.trim()
    if (!body) {
      setError(t('waitlist.noteEmpty', 'Write the note first.'))
      field.current?.focus()
      return
    }
    inFlight.current = true
    setBusy(true)
    setFailed(false)
    try {
      await backend.addEntryNote(row.entryId, body)
    } catch {
      inFlight.current = false
      setBusy(false)
      setFailed(true)
      return
    }
    onSaved(body)
    toast.success(t('waitlist.noteSaved', 'Note added for {{child}}.', { child: row.childName }))
    onClose()
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }

  return (
    <Modal title={t('waitlist.noteTitle', 'Add a note for {{child}}', { child: row.childName })} onClose={close}>
      <form onSubmit={save} noValidate>
        <Field
          label={t('waitlist.noteLabel', 'Note')}
          hint={t('waitlist.noteHint', 'Only staff at your daycare can read notes.')}
          error={error ?? undefined}
        >
          <textarea
            ref={field}
            className={inputClass}
            rows={3}
            value={text}
            data-autofocus
            onChange={(e) => {
              setText(e.target.value)
              if (error) setError(null)
            }}
          />
        </Field>
        {failed && (
          <Note tone="error" className="mt-3">
            <p role="alert">{t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')}</p>
          </Note>
        )}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={close} disabled={busy}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button type="submit" busy={busy}>
            {t('waitlist.noteSave', 'Save note')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function IneligibleDialog({ row, onClose }: { row: WaitlistRow; onClose: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const field = useRef<HTMLInputElement>(null)

  const confirm = async (e: FormEvent) => {
    e.preventDefault()
    if (inFlight.current) return
    const why = reason.trim()
    if (!why) {
      setError(t('waitlist.ineligibleReasonMissing', 'Give a reason. It’s recorded in the audit log.'))
      field.current?.focus()
      return
    }
    inFlight.current = true
    setBusy(true)
    setFailed(false)
    try {
      await backend.markIneligible(row.entryId, why)
    } catch {
      inFlight.current = false
      setBusy(false)
      setFailed(true)
      return
    }
    toast.success(t('waitlist.ineligibleDone', '{{child}} is off your waitlist.', { child: row.childName }))
    onClose()
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }

  return (
    <Modal title={t('waitlist.ineligibleTitle', 'Mark {{child}} ineligible?', { child: row.childName })} onClose={close}>
      <div className="space-y-2 text-base text-slate-700">
        <p>{t('waitlist.ineligibleWhat', '{{child}} comes off your waitlist for good. You can’t undo this from here.', { child: row.childName })}</p>
        {row.hasOpenOffer && <p>{t('waitlist.ineligibleOffer', 'The offer you sent them is withdrawn.')}</p>}
        {/* What the family sees (SPEC §4.3); true in both builds. */}
        <p>{t('waitlist.ineligibleFamilySees', 'Their family sees the place as inactive at your daycare.')}</p>
      </div>
      <form onSubmit={confirm} noValidate className="mt-4">
        <Field
          label={t('waitlist.ineligibleReason', 'Reason')}
          hint={t('waitlist.ineligibleReasonHint', 'Recorded in the audit log, with your name. The family won’t see it.')}
          error={error ?? undefined}
          required
        >
          <input
            ref={field}
            className={inputClass}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value)
              if (error) setError(null)
            }}
          />
        </Field>
        {failed && (
          <Note tone="error" className="mt-3">
            <p role="alert">{t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')}</p>
          </Note>
        )}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {/* Destructive: start on the safe choice, as ConfirmDialog does. */}
          <Button type="button" variant="secondary" onClick={close} disabled={busy} data-autofocus>
            {t('waitlist.ineligibleKeep', 'Keep on the list')}
          </Button>
          <Button type="submit" variant="dangerSolid" busy={busy}>
            {t('waitlist.ineligibleConfirm', 'Mark ineligible')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
