import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, useQuery } from '../../backend'
import type { FamilyChild, InactivePlace, OfferView, PositionRow, SessionInfo } from '../../backend/types'
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Note, SectionTitle, Stat, useToast } from '../../components/ui'

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA')
}

/** "A, B and C" in the UI language. */
function listOf(lang: string, items: string[]): string {
  return new Intl.ListFormat(lang, { type: 'conjunction' }).format(items)
}

function OfferModal({ offer, child, onClose }: { offer: OfferView; child: FamilyChild; onClose: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const settings = useQuery(() => backend.getSettings())
  // Opt-in (Will, 2026-12-11): no higher-ranked list is kept, and no holding
  // fee is charged, unless the parent ticks one.
  const [retained, setRetained] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const fee = settings.data?.holdingFeeAnnual ?? 0

  const accept = async () => {
    // A double tap must not send a second acceptance.
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setFailed(false)
    try {
      await backend.acceptOffer(offer.id, retained)
    } catch {
      inFlight.current = false
      setBusy(false)
      setFailed(true)
      return
    }
    toast.success(t('offer.acceptedToast', '{{child}} has a spot at {{daycare}}.', { child: child.name, daycare: offer.daycareName }))
    onClose()
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }

  return (
    <Modal title={t('offer.modalTitle', 'Accept spot at {{daycare}}', { daycare: offer.daycareName })} onClose={close}>
      <p className="text-sm text-slate-600">
        {t('offer.acceptIntro', '{{child}} will be enrolled at {{daycare}}. Waitlists you ranked below this daycare are released automatically.', {
          child: child.name,
          daycare: offer.daycareName,
        })}
      </p>
      {offer.higherRanked.length > 0 && (
        <div className="mt-4 rounded-lg bg-amber-50 p-3">
          <div className="text-sm font-medium text-amber-900">
            {t('offer.retainTitle', 'Keep your place at higher-ranked daycares?')}
          </div>
          <p className="mt-1 text-xs text-amber-800">
            {t('offer.retainFee', 'Keeping any higher-ranked waitlist costs an annual holding fee of ${{fee}} per child (covers all lists you keep). If you stop paying, the kept places are released.', {
              fee,
            })}
          </p>
          <div className="mt-2 space-y-1">
            {offer.higherRanked.map((e) => (
              <label key={e.entryId} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={retained.includes(e.entryId)}
                  onChange={(ev) =>
                    setRetained((r) => (ev.target.checked ? [...r, e.entryId] : r.filter((x) => x !== e.entryId)))
                  }
                />
                <span>
                  {t('offer.retainChoice', 'Choice #{{rank}}: {{daycare}} (currently position {{pos}})', {
                    rank: e.rank,
                    daycare: e.daycareName,
                    pos: e.position ?? '—',
                  })}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
      {failed && (
        <Note tone="error" className="mt-4">
          <p role="alert">{t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')}</p>
        </Note>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={close} disabled={busy}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button onClick={accept} busy={busy}>
          {retained.length > 0
            ? t('offer.acceptWithFee', 'Accept & pay ${{fee}} holding fee', { fee })
            : t('offer.acceptPlain', 'Accept spot')}
        </Button>
      </div>
    </Modal>
  )
}

// One pending consequential action per child card, confirmed in a dialog.
type Pending =
  | { kind: 'decline'; offer: OfferView }
  | { kind: 'leave'; position: PositionRow }
  | { kind: 'withdraw' }
  | { kind: 'stopFee' }

function ChildConfirm({ child, pending, onClose }: { child: FamilyChild; pending: Pending; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const toast = useToast()
  const name = child.name

  switch (pending.kind) {
    case 'decline': {
      // Declining takes the child off that daycare's list, like leaving it
      // (Will, 2026-12-17). Other lists are untouched.
      const daycare = pending.offer.daycareName
      const others = child.positions.filter((p) => p.daycareId !== pending.offer.daycareId).length
      return (
        <ConfirmDialog
          title={t('offer.declineTitle', 'Decline the spot at {{daycare}}?', { daycare })}
          confirmLabel={t('offer.declineLeaveConfirm', 'Decline and leave the list')}
          cancelLabel={t('offer.declineCancel', 'Keep the offer')}
          tone="danger"
          onConfirm={async () => {
            await backend.declineOffer(pending.offer.id)
            toast.success(t('offer.declinedLeftToast', 'You declined the spot at {{daycare}}. {{child}} is off its waitlist.', { daycare, child: name }))
          }}
          onClose={onClose}
        >
          <p>
            {t('offer.declineLeaves', 'The spot goes to the next family, and {{child}} comes off {{daycare}}’s waitlist right away.', {
              child: name,
              daycare,
            })}{' '}
            {t('offer.declinePermanent', 'It can’t be undone: joining that list again later would count from the new date.')}
          </p>
          {others > 0 ? (
            <p>{t('offer.declineOthersStay', '{{child}} stays on your other waitlists, in the same places.', { child: name })}</p>
          ) : child.enrolledDaycareName ? (
            <p>{t('family.stopFeeKeepsSpot', '{{child}} keeps their spot at {{daycare}}.', { child: name, daycare: child.enrolledDaycareName })}</p>
          ) : (
            <p>{t('family.leaveLast', 'This is {{child}}’s last waitlist, so the application closes.', { child: name })}</p>
          )}
        </ConfirmDialog>
      )
    }
    case 'leave': {
      const p = pending.position
      const daycare = p.daycareName
      const hasOffer = child.offers.some((o) => o.daycareId === p.daycareId)
      const isLast = child.positions.length === 1 && !child.enrolledDaycareName
      return (
        <ConfirmDialog
          title={t('family.leaveTitle', 'Take {{child}} off {{daycare}}’s waitlist?', { child: name, daycare })}
          confirmLabel={t('family.leaveConfirm', 'Leave the waitlist')}
          cancelLabel={t('family.leaveCancel', 'Stay on the list')}
          tone="danger"
          onConfirm={async () => {
            await backend.withdraw(child.applicationId!, [p.daycareId])
            toast.success(t('family.leftToast', '{{child}} is off {{daycare}}’s waitlist.', { child: name, daycare }))
          }}
          onClose={onClose}
        >
          <p>
            {p.position !== null
              ? t('family.leaveBodyPos', '{{child}} gives up place #{{pos}} right away.', { child: name, pos: p.position })
              : t('family.leaveBody', '{{child}} gives up their place right away.', { child: name })}{' '}
            {t('family.leavePermanent', 'It can’t be restored: joining again later would count from the new date.')}
          </p>
          {hasOffer && <p>{t('family.leaveCancelsOffer', 'The open offer from {{daycare}} is cancelled too.', { daycare })}</p>}
          {isLast && <p>{t('family.leaveLast', 'This is {{child}}’s last waitlist, so the application closes.', { child: name })}</p>}
        </ConfirmDialog>
      )
    }
    case 'withdraw': {
      const daycares = listOf(i18n.language, child.positions.map((p) => p.daycareName))
      return (
        <ConfirmDialog
          title={t('family.withdrawTitle', 'Withdraw {{child}}’s application?', { child: name })}
          confirmLabel={t('family.withdrawConfirm', 'Withdraw from every waitlist')}
          cancelLabel={t('family.withdrawCancel', 'Keep the application')}
          tone="danger"
          onConfirm={async () => {
            await backend.withdraw(child.applicationId!, null)
            toast.success(t('family.withdrawnToast', '{{child}}’s application is withdrawn.', { child: name }))
          }}
          onClose={onClose}
        >
          <p>{t('family.withdrawBody', '{{child}} comes off every waitlist right away: {{daycares}}.', { child: name, daycares })}</p>
          {child.offers.length > 0 && <p>{t('family.withdrawCancelsOffers', 'Open offers are cancelled too.')}</p>}
          <p>{t('family.withdrawPermanent', 'Places can’t be restored: applying again later would count from the new date.')}</p>
        </ConfirmDialog>
      )
    }
    case 'stopFee': {
      const held = child.positions.filter((p) => p.heldByFee).map((p) => p.daycareName)
      return (
        <ConfirmDialog
          title={t('family.stopFeeTitle', 'Stop the holding fee?')}
          confirmLabel={t('family.stopFeeConfirm', 'Stop the fee and leave those lists')}
          cancelLabel={t('family.stopFeeCancel', 'Keep the fee')}
          tone="danger"
          onConfirm={async () => {
            await backend.lapseHoldingFee(child.holdingFee!.id)
            toast.success(t('family.stopFeeToast', 'Holding fee stopped. {{child}} is off the waitlists it kept.', { child: name }))
          }}
          onClose={onClose}
        >
          <p>
            {held.length > 0
              ? t('family.stopFeeBodyList', '{{child}} comes off the waitlists the fee keeps, right away: {{daycares}}.', {
                  child: name,
                  daycares: listOf(i18n.language, held),
                })
              : t('family.stopFeeBody', '{{child}} comes off the waitlists the fee keeps, right away.', { child: name })}
          </p>
          {child.enrolledDaycareName && (
            <p>{t('family.stopFeeKeepsSpot', '{{child}} keeps their spot at {{daycare}}.', { child: name, daycare: child.enrolledDaycareName })}</p>
          )}
          <p>{t('family.stopFeePermanent', 'Those places can’t be restored, and fees already paid aren’t refunded.')}</p>
        </ConfirmDialog>
      )
    }
  }
}

// A daycare marked the child ineligible (SPEC §4.3). The family sees the
// place as inactive there; the daycare's reason is internal, so it isn't
// shown, and isn't guessed at here either.
function InactiveNote({ child }: { child: FamilyChild }) {
  const { t, i18n } = useTranslation()
  const name = child.name
  const places = child.inactivePlaces
  return (
    <Note tone="info" className="mt-3 space-y-1">
      <p>
        {places.length === 1
          ? t('family.inactiveOne', '{{daycare}} has marked {{child}}’s place on its waitlist as inactive, so it won’t offer them a spot.', {
              daycare: places[0].daycareName,
              child: name,
            })
          : t('family.inactiveMany', '{{daycares}} have marked {{child}}’s places on their waitlists as inactive, so those daycares won’t make an offer.', {
              daycares: listOf(i18n.language, places.map((p) => p.daycareName)),
              child: name,
            })}{' '}
        {child.positions.length > 0
          ? t('family.inactiveOthersStay', '{{child}}’s other waitlists aren’t affected.', { child: name })
          : child.enrolledDaycareName
            ? t('family.stopFeeKeepsSpot', '{{child}} keeps their spot at {{daycare}}.', { child: name, daycare: child.enrolledDaycareName })
            : t('family.inactiveClosed', '{{child}} isn’t on any other waitlist, so the application is closed.', { child: name })}
      </p>
      <p>{t('family.inactiveAsk', 'If you have questions, contact the daycare.')}</p>
    </Note>
  )
}

type PlaceRow = { kind: 'active'; place: PositionRow } | { kind: 'inactive'; place: InactivePlace }

function ChildCard({ child }: { child: FamilyChild }) {
  const { t } = useTranslation()
  const [offerModal, setOfferModal] = useState<OfferView | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)

  const totalAhead = child.positions.reduce((s, p) => s + Math.max(0, (p.position ?? 1) - 1), 0)
  const totalOpenSpots = child.positions.reduce((s, p) => s + p.openSpots, 0)
  // Active and inactive places together, in the family's own ranking.
  const placeRows: PlaceRow[] = [
    ...child.positions.map((place): PlaceRow => ({ kind: 'active', place })),
    ...child.inactivePlaces.map((place): PlaceRow => ({ kind: 'inactive', place })),
  ].sort((a, b) => a.place.rank - b.place.rank)

  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-lg font-semibold text-arctic-800">{child.name}</div>
          <div className="text-xs text-slate-500">
            {t('family.dobLine', 'Born {{dob}} · desired start {{start}}', { dob: child.dob, start: child.desiredStartDate })}
          </div>
        </div>
        {child.enrolledDaycareName ? (
          <Badge tone="green">{t('family.enrolledAt', 'Enrolled at {{daycare}}', { daycare: child.enrolledDaycareName })}</Badge>
        ) : child.applicationStatus === 'withdrawn' ? (
          // Closed by the parent, or because no list was left (a decline, a
          // second missed offer, or the last place marked inactive).
          <Badge tone="red">{t('family.closed', 'Application closed')}</Badge>
        ) : child.applicationStatus ? (
          <Badge tone="amber">{t('family.waitlisted', 'On waitlists')}</Badge>
        ) : (
          <Badge>{t('family.noApplication', 'No application yet')}</Badge>
        )}
      </div>

      {child.offers.map((offer) => (
        <div key={offer.id} className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-medium text-emerald-900">
                {t('offer.bannerTitle', 'Spot offered at {{daycare}} (your choice #{{rank}})', {
                  daycare: offer.daycareName,
                  rank: offer.rank,
                })}
              </div>
              <div className="text-sm text-emerald-800">
                {t('offer.bannerRespondBy', 'Respond by {{date}}.', { date: fmtDate(offer.expiresAt) })}{' '}
                {!offer.lastChance &&
                  t('offer.bannerIfUnanswered', 'If you don’t answer by then, the spot goes to the next family and {{child}} keeps their place on the list.', {
                    child: child.name,
                  })}
              </div>
              {offer.lastChance && (
                <p className="mt-1 text-sm font-medium text-amber-900">
                  {t('offer.bannerLastChance', 'You didn’t answer an earlier offer from {{daycare}}, so if this one isn’t answered by then, {{child}} comes off {{daycare}}’s waitlist.', {
                    child: child.name,
                    daycare: offer.daycareName,
                  })}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <Button onClick={() => setOfferModal(offer)}>{t('offer.accept', 'Accept…')}</Button>
              <Button variant="secondary" onClick={() => setPending({ kind: 'decline', offer })}>
                {t('offer.decline', 'Decline')}
              </Button>
            </div>
          </div>
        </div>
      ))}

      {child.positions
        .filter((p) => p.missedOffer && !child.offers.some((o) => o.daycareId === p.daycareId))
        .map((p) => (
          <Note key={p.entryId} tone="warning" className="mt-3 space-y-1">
            {p.missedOffer!.passedOver ? (
              <p>
                {t('family.missedPassedOver', 'You missed {{daycare}}’s offer for {{child}}: it ran out on {{date}}. They kept their place, but the next spot there goes to the next family. After that, they’re back in line as usual.', {
                  child: child.name,
                  daycare: p.daycareName,
                  date: fmtDate(p.missedOffer!.expiredAt),
                })}
              </p>
            ) : (
              <p>
                {t('family.missedEarlier', 'You missed an earlier offer from {{daycare}} for {{child}}. They kept their place.', {
                  child: child.name,
                  daycare: p.daycareName,
                })}
              </p>
            )}
            <p className="font-medium">
              {t('family.missedWarning', 'If another offer from {{daycare}} goes unanswered, {{child}} comes off its waitlist.', {
                child: child.name,
                daycare: p.daycareName,
              })}
            </p>
          </Note>
        ))}

      {child.inactivePlaces.length > 0 && <InactiveNote child={child} />}

      {child.applicationId && placeRows.length > 0 && (
        <div className="mt-4">
          {child.positions.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-3">
              <Stat label={t('family.childrenAhead', 'children ahead of {{name}} across your ranked daycares', { name: child.name })} value={totalAhead} />
              <Stat label={t('family.openSpots', 'open spots across those daycares right now')} value={totalOpenSpots} />
            </div>
          )}
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                <th className="py-1.5">{t('family.colRank', 'Your rank')}</th>
                <th>{t('family.colDaycare', 'Daycare')}</th>
                <th>{t('family.colPosition', 'Waitlist position')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {placeRows.map((row) => {
                if (row.kind === 'inactive') {
                  const ip = row.place
                  return (
                    <tr key={ip.entryId} className="border-b border-slate-100 text-slate-500">
                      <td className="py-2">#{ip.rank}</td>
                      <td>
                        <Link className="text-arctic-600 hover:underline" to={`/daycare/${ip.daycareId}`}>
                          {ip.daycareName}
                        </Link>
                      </td>
                      <td>
                        <Badge>{t('family.inactiveBadge', 'Inactive')}</Badge>
                      </td>
                      <td></td>
                    </tr>
                  )
                }
                const p = row.place
                return (
                  <tr key={p.entryId} className="border-b border-slate-100">
                    <td className="py-2">#{p.rank}</td>
                    <td>
                      <Link className="text-arctic-600 hover:underline" to={`/daycare/${p.daycareId}`}>
                        {p.daycareName}
                      </Link>
                      {p.heldByFee && <Badge tone="amber">{t('family.heldBadge', 'held (fee paid)')}</Badge>}
                    </td>
                    <td>
                      {p.position !== null
                        ? t('family.positionOf', '#{{pos}} of {{total}}', { pos: p.position, total: p.totalActive })
                        : '—'}
                    </td>
                    <td className="text-right">
                      <Button variant="danger" onClick={() => setPending({ kind: 'leave', position: p })}>
                        {t('family.leaveList', 'Leave list')}
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {child.positions.length > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              {t(
                'family.volatilityNote',
                'Positions are a live snapshot, not a guarantee — they can move down as well as up when daycares apply priority rules (siblings, community priority) or new families join.'
              )}
            </p>
          )}
          {child.applicationStatus === 'pending' && child.positions.length > 0 && (
            <div className="mt-2">
              <Button variant="danger" onClick={() => setPending({ kind: 'withdraw' })}>
                {t('family.withdrawAll', 'Withdraw application everywhere')}
              </Button>
            </div>
          )}
        </div>
      )}

      {child.holdingFee && (
        <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t('family.holdingFeeStatus', 'Holding fee paid — term ends {{date}}. Covers {{count}} higher-ranked waitlist(s).', {
                date: fmtDate(child.holdingFee.termEnd),
                count: child.holdingFee.retainedCount,
              })}
            </span>
            <Button variant="danger" onClick={() => setPending({ kind: 'stopFee' })}>
              {t('family.stopFee', 'Stop paying / release held places')}
            </Button>
          </div>
        </div>
      )}

      {!child.applicationId && (
        <div className="mt-3">
          <Link to="/apply">
            <Button>{t('family.startApplication', 'Start an application')}</Button>
          </Link>
        </div>
      )}

      {offerModal && <OfferModal offer={offerModal} child={child} onClose={() => setOfferModal(null)} />}
      {pending && <ChildConfirm child={child} pending={pending} onClose={() => setPending(null)} />}
    </Card>
  )
}

// Sharing contact details with funders (SPEC §4.8.1) is consent, so it's
// asked for in a dialog that shows exactly what is shared. Removing the
// flag only takes privacy back, so it happens straight away.
function OutreachCard({ session }: { session: SessionInfo }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const [removing, setRemoving] = useState(false)
  const flagged = !!session.willingFlagAt

  const remove = async () => {
    setRemoving(true)
    try {
      await backend.setWillingFlag(false)
      toast.success(t('outreach.removedToast', 'Your contact details are hidden from funders.'))
    } catch {
      toast.error(t('outreach.removeFailed', 'Your details are still shared: that didn’t go through. Check your connection and try again.'))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <Card className="mt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl">
          <div className="font-semibold text-arctic-800">{t('outreach.title', 'Help start a new daycare in Iqaluit')}</div>
          <p className="mt-1 text-sm text-slate-600">
            {t(
              'outreach.body',
              'Iqaluit needs more childcare capacity. If you flag yourself here, you consent to funders and government bodies seeing your name and contact information so they can invite you to planning meetings and share grants for starting new childcare organizations. You can remove the flag at any time; removal immediately hides your details.'
            )}
          </p>
        </div>
        {flagged ? (
          <Button variant="danger" busy={removing} onClick={remove}>
            {t('outreach.remove', 'Remove my flag')}
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => setAsking(true)}>
            {t('outreach.set', 'I’m willing to help — share my contact info')}
          </Button>
        )}
      </div>
      {flagged && (
        <p className="mt-2 text-sm text-emerald-800">
          {t('outreach.activeSince', 'Flag active since {{date}}. Funders can see your name and contact details.', {
            date: fmtDate(session.willingFlagAt!),
          })}
        </p>
      )}
      <ConfirmDialog
        open={asking}
        title={t('outreach.confirmTitle', 'Share your contact details with funders?')}
        confirmLabel={t('outreach.confirm', 'Share my contact details')}
        cancelLabel={t('outreach.confirmCancel', 'Not now')}
        onConfirm={async () => {
          await backend.setWillingFlag(true)
          toast.success(t('outreach.sharedToast', 'Your contact details are now shared with funders.'))
        }}
        onClose={() => setAsking(false)}
      >
        <p>{t('outreach.confirmBody', 'Funders and government staff working on childcare will see:')}</p>
        <ul className="list-disc space-y-1 pl-6 font-medium text-slate-900">
          <li>{session.name}</li>
          <li>{session.email}</li>
          {session.mobile && <li>{session.mobile}</li>}
        </ul>
        <p>
          {t(
            'outreach.confirmUse',
            'They may contact you about planning meetings and grants for starting new childcare. They don’t see anything about your children.'
          )}
        </p>
        <p>{t('outreach.confirmRemove', 'You can remove this here at any time, and your details are hidden straight away.')}</p>
      </ConfirmDialog>
    </Card>
  )
}

export function FamilyPage() {
  const { t } = useTranslation()
  const { session } = useSession()
  const family = useQuery(() => backend.getFamily(), [session?.userId])

  if (!session) return null
  const children = family.data ?? []

  return (
    <div className="mx-auto max-w-3xl">
      <SectionTitle>{t('family.title', 'My family')}</SectionTitle>
      {!family.loading && children.length === 0 && (
        <EmptyState>
          {t('family.empty', 'No children on file yet.')}{' '}
          <Link to="/apply" className="text-arctic-600 underline">
            {t('family.emptyCta', 'Start your first application')}
          </Link>
        </EmptyState>
      )}
      {children.map((c) => (
        <ChildCard key={c.childId} child={c} />
      ))}

      <OutreachCard session={session} />
    </div>
  )
}
