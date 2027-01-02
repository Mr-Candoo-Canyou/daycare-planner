import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, firstRead, useQuery, type Query } from '../../backend'
import type { FamilyChild, InactivePlace, OfferView, PositionRow, SessionInfo } from '../../backend/types'
import { withFamilyDefaults } from '../../backend/familyDefaults'
import { TimeLeft, useDeadlineWhen } from '../../components/Deadline'
import { LiveView } from '../../components/Freshness'
import { Badge, Button, buttonClass, Card, Checkbox, ConfirmDialog, EmptyState, Loading, Modal, Note, queryFallback, SectionTitle, SheetAction, Spinner, telHref, useToast } from '../../components/ui'
import { ageGroupNeeded, iqaluitDate } from '../../domain/waitlist'
import { PER_DAYCARE_CRITERIA } from '../../domain/types'
import type { AgeGroup, Settings } from '../../domain/types'
import { PriorityByDaycare, type PerDaycareAnswers } from '../../components/PriorityByDaycare'
import { groupNameWithAges } from '../../components/Availability'
import { formatDate, formatDay, formatWeekdayDate, timeLeft } from '../../i18n/dates'
import { usePageTitle } from '../../components/usePageTitle'

/** "A, B and C" in the UI language. */
// In the card's own sentences, the child's first name: the card's heading
// already says who (W-7: "Maata Qanatsiaq" came four times in one card).
// Dialogs and toasts, read on their own, keep the full name.
function firstName(child: FamilyChild): string {
  return child.name.trim().split(/\s+/)[0] || child.name
}

function listOf(lang: string, items: string[]): string {
  return new Intl.ListFormat(lang, { type: 'conjunction' }).format(items)
}

const DAY_MS = 24 * 60 * 60 * 1000

type Ranked = { entryId: string; daycareId: string; rank: number; daycareName: string }

// What an acceptance did, kept for the done view: the family data refreshes
// underneath it, so it's worked out from the choices made, not re-read.
interface Accepted {
  kept: string[]
  left: string[]
  feeCharged: boolean
  feeUntil: string | null
  previous: string | null
}

// Accepting a spot (SPEC §4.2.3–4.2.5). Everything it changes is named
// before the parent confirms: lists ranked below this daycare always go,
// higher ones go unless kept on the holding fee, and offers on lists that
// go are cancelled. Afterwards the dialog says what happens next.
// `settings`: the page's, loaded with the family, so the dialog opens on the
// decision rather than on a wait for the fee (2 s on Slow 3G, 2027-01-02).
// `onAccepted`: the card shows it's updating until the family reloads.
function OfferModal({
  offer,
  child,
  settings,
  onAccepted,
  onClose,
}: {
  offer: OfferView
  child: FamilyChild
  settings: Query<Settings>
  onAccepted: () => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  // The page's settings failed (an offline start, say): ask again now,
  // rather than open on "This didn't load" (review of 2027-01-02).
  useEffect(() => {
    if (settings.error) settings.reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const daycares = useQuery(() => backend.listDaycares())
  // Opt-in (Will, 2026-12-11): no higher-ranked list is kept, and no holding
  // fee is charged, unless the parent ticks one.
  const [retained, setRetained] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [done, setDone] = useState<Accepted | null>(null)
  const inFlight = useRef(false)
  const doneButton = useRef<HTMLButtonElement>(null)
  const fee = settings.data?.holdingFeeAnnual ?? 0
  const name = child.name
  const daycare = offer.daycareName
  const names = (xs: Ranked[]) => listOf(lang, xs.map((x) => x.daycareName))

  const kept = offer.higherRanked.filter((e) => retained.includes(e.entryId))
  const leaving: Ranked[] = [...offer.higherRanked.filter((e) => !retained.includes(e.entryId)), ...offer.lowerRanked].sort(
    (a, b) => a.rank - b.rank
  )
  const leavingDaycares = new Set(leaving.map((e) => e.daycareId))
  const keptDaycares = new Set(kept.map((e) => e.daycareId))
  const otherOffers = child.offers.filter((o) => o.id !== offer.id)
  const cancelled = otherOffers.filter((o) => leavingDaycares.has(o.daycareId)).map((o) => o.daycareName)
  const stayOpen = otherOffers.filter((o) => keptDaycares.has(o.daycareId)).map((o) => o.daycareName)
  // A fee term that's still running is reused, not charged again (§4.2.4).
  const charges = kept.length > 0 && !child.feePaidUntil

  useEffect(() => {
    if (done) doneButton.current?.focus()
  }, [done])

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
    inFlight.current = false
    setBusy(false)
    onAccepted()
    setDone({
      kept: kept.map((e) => e.daycareName),
      left: leaving.map((e) => e.daycareName),
      feeCharged: charges,
      // Both backends start a new term at one year from now.
      feeUntil: kept.length === 0 ? null : charges ? new Date(Date.now() + 365 * DAY_MS).toISOString() : child.feePaidUntil,
      previous: child.enrolledDaycareName,
    })
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }

  // The fee is part of the decision: don't show a $0 while settings load.
  const settingsWait = queryFallback(settings)
  if (settingsWait && !done)
    return (
      <Modal title={t('offer.modalTitle', 'Accept the spot at {{daycare}}?', { daycare })} onClose={close}>
        {settingsWait}
      </Modal>
    )

  if (done) {
    const contact = daycares.data?.find((d) => d.id === offer.daycareId)
    const today = iqaluitDate(new Date().toISOString())
    return (
      <Modal title={t('offer.doneTitle', '{{child}} has a spot at {{daycare}}', { child: name, daycare })} onClose={onClose}>
        <div role="status" className="space-y-3 text-base text-slate-700">
          <div>
            <h3 className="font-semibold text-slate-900">{t('offer.doneNext', 'What happens next')}</h3>
            <p className="mt-1">
              {t('offer.doneContact', 'Contact {{daycare}} to arrange when {{child}} starts.', { daycare, child: name })}{' '}
              {child.desiredStartDate >= today &&
                t('offer.doneStartAsked', 'You asked for {{date}}.', { date: formatDay(child.desiredStartDate, lang) })}
            </p>
            {contact && (
              <div className="mt-2 flex flex-wrap gap-2">
                <a className={buttonClass('secondary')} href={telHref(contact.phone)}>
                  {t('offer.doneCall', 'Call {{phone}}', { phone: contact.phone })}
                </a>
                <a className={buttonClass('secondary')} href={`mailto:${contact.email}`}>
                  {t('offer.doneEmail', 'Email {{email}}', { email: contact.email })}
                </a>
              </div>
            )}
          </div>
          {done.previous && (
            <p>{t('offer.doneEnded', '{{child}}’s spot at {{current}} is released.', { child: name, current: done.previous })}</p>
          )}
          {done.kept.length > 0 && done.feeUntil && (
            <p>
              {done.feeCharged
                ? t('offer.donePaid', 'You paid the ${{fee}} holding fee. It keeps {{child}} on the waitlist at {{daycares}} until {{date}}.', {
                    fee,
                    child: name,
                    daycares: listOf(lang, done.kept),
                    date: formatDate(done.feeUntil, lang),
                  })
                : t('offer.doneKeptCovered', 'Your holding fee keeps {{child}} on the waitlist at {{daycares}} until {{date}}.', {
                    child: name,
                    daycares: listOf(lang, done.kept),
                    date: formatDate(done.feeUntil, lang),
                  })}{' '}
              {t('offer.doneKeptOffer', 'If a spot opens there, you’ll get an offer as usual.')}
            </p>
          )}
          {done.left.length > 0 && (
            <p>{t('offer.doneLeft', '{{child}} is off these waitlists: {{daycares}}.', { child: name, daycares: listOf(lang, done.left) })}</p>
          )}
        </div>
        <div className="mt-4 flex justify-end">
          <Button ref={doneButton} onClick={onClose}>
            {t('offer.doneButton', 'Done')}
          </Button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={t('offer.modalTitle', 'Accept the spot at {{daycare}}?', { daycare })} onClose={close}>
      <p className="text-base text-slate-700">
        {t('offer.acceptEnrols', '{{child}} will be enrolled at {{daycare}}.', { child: name, daycare })}{' '}
        {child.enrolledDaycareName &&
          t('offer.acceptEndsCurrent', 'Their spot at {{current}} is released.', { current: child.enrolledDaycareName })}
      </p>
      {offer.higherRanked.length > 0 && (
        <fieldset className="mt-4 rounded-lg bg-amber-50 p-3">
          <legend className="sr-only">{t('offer.retainTitle', 'Keep your place at higher-ranked daycares?')}</legend>
          <div aria-hidden="true" className="text-sm font-medium text-amber-950">
            {t('offer.retainTitle', 'Keep your place at higher-ranked daycares?')}
          </div>
          <p className="mt-1 text-sm text-amber-950">
            {child.feePaidUntil
              ? t('offer.retainCovered', 'Your holding fee is paid until {{date}}, so keeping places costs nothing more.', {
                  date: formatDate(child.feePaidUntil, lang),
                })
              : t('offer.retainFeeYear', 'Keeping any of them costs a holding fee of ${{fee}} a year for {{child}}, however many you keep. If you stop paying, the places you kept are released.', {
                  fee,
                  child: name,
                })}
          </p>
          <div className="mt-1">
            {offer.higherRanked.map((e) => (
              <Checkbox
                key={e.entryId}
                label={t('offer.retainChoiceShort', 'Choice #{{rank}}: {{daycare}}', { rank: e.rank, daycare: e.daycareName })}
                hint={e.position !== null ? t('offer.retainPosition', '#{{pos}} on its waitlist now', { pos: e.position }) : undefined}
                checked={retained.includes(e.entryId)}
                onChange={(ev) => setRetained((r) => (ev.target.checked ? [...r, e.entryId] : r.filter((x) => x !== e.entryId)))}
              />
            ))}
          </div>
        </fieldset>
      )}
      <div className="mt-4 space-y-1 text-base text-slate-700" aria-live="polite">
        {leaving.length > 0 && (
          <p>
            {t('offer.acceptLeaves', '{{child}} comes off these waitlists: {{daycares}}.', { child: name, daycares: names(leaving) })}{' '}
            {t('offer.acceptLeavesPermanent', 'Those places can’t be restored.')}
          </p>
        )}
        {kept.length > 0 && (
          <p>{t('offer.acceptKeeps', '{{child}} stays on the waitlist at {{daycares}}.', { child: name, daycares: names(kept) })}</p>
        )}
        {cancelled.length > 0 && (
          <p>
            {cancelled.length === 1
              ? t('offer.acceptCancelsOne', 'Your open offer from {{daycare}} is cancelled too.', { daycare: cancelled[0] })
              : t('offer.acceptCancelsMany', 'Your open offers from {{daycares}} are cancelled too.', { daycares: listOf(lang, cancelled) })}
          </p>
        )}
        {stayOpen.length > 0 && (
          <p>
            {stayOpen.length === 1
              ? t('offer.acceptOfferStaysOne', 'Your offer from {{daycare}} stays open, so you can still accept it.', { daycare: stayOpen[0] })
              : t('offer.acceptOfferStaysMany', 'Your offers from {{daycares}} stay open, so you can still accept them.', { daycares: listOf(lang, stayOpen) })}
          </p>
        )}
      </div>
      {failed && (
        <Note tone="error" className="mt-4">
          <p role="alert">{t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')}</p>
        </Note>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={close} disabled={busy}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button onClick={accept} busy={busy}>
          {charges ? t('offer.acceptWithFee', 'Accept & pay ${{fee}} holding fee', { fee }) : t('offer.acceptPlain', 'Accept spot')}
        </Button>
      </div>
    </Modal>
  )
}

// One pending consequential action per child card, confirmed in a dialog.
type Pending =
  // `add`: a daycare to add, from the apply page (W-3); `fromLink`: opened
  // by that page's link, so closing it puts focus on the child's card.
  | { kind: 'rerank'; add?: string; fromLink?: boolean }
  | { kind: 'decline'; offer: OfferView }
  | { kind: 'leave'; position: PositionRow }
  | { kind: 'withdraw' }
  | { kind: 'stopFee' }
  | { kind: 'renewFee' }

function ChildConfirm({
  child,
  pending,
  settings,
  onChanged,
  onClose,
}: {
  child: FamilyChild
  pending: Pending
  settings: Query<Settings>
  // Says how to tell the card's data still predates the change just made.
  onChanged: (stillOld: (c: FamilyChild) => boolean) => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const toast = useToast()
  const name = child.name

  switch (pending.kind) {
    case 'rerank':
      return <RerankDialog child={child} add={pending.add} onClose={onClose} />
    case 'renewFee':
      return <RenewFeeDialog child={child} settings={settings} onClose={onClose} />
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
            const offerId = pending.offer.id
            onChanged((c) => c.offers.some((o) => o.id === offerId))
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
            onChanged((c) => c.positions.some((x) => x.entryId === p.entryId))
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
            onChanged((c) => c.applicationStatus === 'pending')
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
            const feeId = child.holdingFee!.id
            await backend.lapseHoldingFee(feeId)
            onChanged((c) => c.holdingFee?.id === feeId)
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

// Renewing the holding fee (SPEC §4.2.4): another year from the end of the
// current one, so renewing early loses nothing and renewing late gains
// nothing (both backends). Payment is simulated, as at acceptance.
function RenewFeeDialog({ child, settings, onClose }: { child: FamilyChild; settings: Query<Settings>; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const toast = useToast()
  // As in the offer dialog: failed settings are asked for again on opening.
  useEffect(() => {
    if (settings.error) settings.reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const fee = child.holdingFee
  // A refresh can take the fee away while this is open (it lapsed, or its
  // last kept place went): close rather than renew something that's gone.
  useEffect(() => {
    if (!fee) onClose()
  }, [fee, onClose])
  const held = child.positions.filter((p) => p.heldByFee).map((p) => p.daycareName)
  const title = t('family.renewFeeTitle', 'Renew the holding fee?')
  if (!fee) return null
  // The amount is the decision: don't show a $0 while settings load.
  const wait = queryFallback(settings)
  if (wait)
    return (
      <Modal title={title} onClose={onClose}>
        {wait}
      </Modal>
    )
  const amount = settings.data!.holdingFeeAnnual
  const newEnd = new Date(new Date(fee.termEnd).getTime() + 365 * DAY_MS).toISOString()
  return (
    <ConfirmDialog
      title={title}
      confirmLabel={t('family.renewFeeConfirm', 'Renew for ${{fee}}', { fee: amount })}
      cancelLabel={t('family.renewFeeCancel', 'Not now')}
      onConfirm={async () => {
        const until = await backend.renewHoldingFee(fee.id)
        toast.success(t('family.renewFeeToast', 'Holding fee renewed until {{date}}.', { date: formatDate(until, lang) }))
      }}
      onClose={onClose}
    >
      <p>
        {t('family.renewFeeBody', '${{fee}} for another year, until {{date}}. It keeps {{child}} on the waitlist at {{daycares}}.', {
          fee: amount,
          date: formatDate(newEnd, lang),
          child: child.name,
          daycares: listOf(lang, held),
        })}
      </p>
      {fee.status === 'paid' && (
        <p>{t('family.renewFeeEarly', 'The new year starts when the current one ends, so renewing now loses nothing.')}</p>
      )}
    </ConfirmDialog>
  )
}

// What the holding fee keeps, and what's needed to keep it (§4.2.4): a
// plain line while the year runs; an offer to renew in its last 30 days;
// a warning with the deadline once the year has ended and the grace period
// runs.
function FeeNote({ child, held, onRenew }: { child: FamilyChild; held: string[]; onRenew: () => void }) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const deadlineWhen = useDeadlineWhen()
  const fee = child.holdingFee!
  const daycares = listOf(lang, held)
  const renew = fee.renewable && (
    <div className="mt-2">
      <Button variant={fee.status === 'due' ? 'primary' : 'secondary'} aria-haspopup="dialog" onClick={onRenew}>
        {t('family.renewFee', 'Renew the holding fee…')}
      </Button>
    </div>
  )
  if (fee.status === 'due')
    return (
      <Note tone="warning" className="mt-3">
        <p>
          {t('family.feeDue', 'The holding fee year ended on {{date}}. Renew it by {{deadline}}, or {{child}} comes off the waitlist at {{daycares}}.', {
            date: formatDate(fee.termEnd, lang),
            deadline: deadlineWhen(fee.graceEnds),
            child: firstName(child),
            daycares,
          })}
        </p>
        {renew}
      </Note>
    )
  return (
    <Note className="mt-3">
      <p>
        {t('family.feeLine', 'Holding fee paid until {{date}}. It keeps {{child}} on the waitlist at {{daycares}}.', {
          date: formatDate(fee.termEnd, lang),
          child: firstName(child),
          daycares,
        })}
        {fee.renewable && <> {t('family.feeRenewNow', 'You can renew it now for another year.')}</>}
      </p>
      {renew}
    </Note>
  )
}

// A daycare marked the child ineligible (SPEC §4.3). The family sees the
// place as inactive there; the daycare's reason is internal, so it isn't
// shown, and isn't guessed at here either.
function InactiveNote({ child }: { child: FamilyChild }) {
  const { t, i18n } = useTranslation()
  const name = firstName(child)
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

// A daycare on the child's list that doesn't take the age group they need:
// SPEC §4.2.7 says to flag it to the family, not remove it, so they can
// decide (persona review #8). The place stays; the family can leave it.
function NoRoomNote({ child }: { child: FamilyChild }) {
  const { t, i18n } = useTranslation()
  const places = child.positions.filter((p) => !p.groupOffered)
  if (places.length === 0) return null
  const group = groupNameWithAges(t, places[0].groupNeeded)
  const name = firstName(child)
  return (
    <Note tone="warning" className="mt-3">
      {places.length === 1
        ? t('family.noRoomOne', '{{daycare}} doesn’t take children in the {{group}} group, which {{child}} needs. {{child}} can stay on its list, but it can’t offer them a spot at this age. To leave the list, use Manage.', {
            daycare: places[0].daycareName,
            group,
            child: name,
          })
        : t('family.noRoomMany', '{{daycares}} don’t take children in the {{group}} group, which {{child}} needs. {{child}} can stay on those lists, but they can’t offer them a spot at this age. To leave one, use Manage.', {
            daycares: listOf(i18n.language, places.map((p) => p.daycareName)),
            group,
            child: name,
          })}
    </Note>
  )
}

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-arctic-600'

// After an acceptance, the next step stays on the card (W-5): it used to be
// only in the dialog that closes with "Done". While the start date the
// family asked for is ahead, say what to call about; after that, just how
// to reach the daycare.
function EnrolledNext({ child }: { child: FamilyChild }) {
  const { t, i18n } = useTranslation()
  const d = child.enrolledDaycare
  if (!d || !child.enrolledDaycareName) return null
  const daycare = child.enrolledDaycareName
  const upcoming = child.desiredStartDate >= iqaluitDate(new Date().toISOString())
  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="text-base text-slate-700">
        {upcoming
          ? t('family.enrolledNextStart', 'Next: contact {{daycare}} to arrange when {{child}} starts. You asked for {{date}}.', {
              daycare,
              child: firstName(child),
              date: formatDay(child.desiredStartDate, i18n.language),
            })
          : t('family.enrolledContact', 'To reach {{daycare}}:', { daycare })}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {d.phone && (
          <a className={buttonClass('secondary')} href={telHref(d.phone)}>
            {t('offer.doneCall', 'Call {{phone}}', { phone: d.phone })}
          </a>
        )}
        {d.email && (
          <a className={buttonClass('secondary')} href={`mailto:${d.email}`}>
            {t('offer.doneEmail', 'Email {{email}}', { email: d.email })}
          </a>
        )}
        <Link className={buttonClass('ghost')} to={`/daycare/${d.id}`}>
          {t('family.enrolledAbout', 'About {{daycare}}', { daycare })}
        </Link>
      </div>
    </div>
  )
}

// One plain sentence that says where the child stands (UX-10), before any
// detail: the offer if there is one, else their best-ranked list.
function LeadSentence({ child }: { child: FamilyChild }) {
  const { t, i18n } = useTranslation()
  const name = firstName(child)
  const choice = (rank: number) => (rank === 1 ? t('family.yourFirstChoice', 'your first choice') : t('family.yourChoiceN', 'your choice #{{rank}}', { rank }))
  let text: string | null = null
  if (!child.applicationId) return null
  if (child.enrolledDaycareName) {
    const kept = child.positions.map((p) => p.daycareName)
    text =
      kept.length > 0
        ? t('family.leadEnrolledKept', '{{child}} is enrolled at {{daycare}}, and still on the waitlist at {{kept}}.', {
            child: name,
            daycare: child.enrolledDaycareName,
            kept: listOf(i18n.language, kept),
          })
        : t('family.leadEnrolled', '{{child}} is enrolled at {{daycare}}.', { child: name, daycare: child.enrolledDaycareName })
  } else if (child.applicationStatus === 'withdrawn') {
    text = t('family.leadClosed', '{{child}} isn’t on any waitlist now.', { child: name })
  } else if (child.offers.length > 0) {
    // The offer's own box, right under, says it (W-7).
    return null
  } else if (child.positions.length > 0) {
    const p = child.positions[0]
    const lead =
      p.position !== null
        ? t('family.leadPosition', '{{child}} is #{{pos}} of {{total}} at {{daycare}}, {{choice}}.', {
            child: name,
            pos: p.position,
            total: p.totalActive,
            daycare: p.daycareName,
            choice: choice(p.rank),
          })
        : t('family.leadOnList', '{{child}} is on the waitlist at {{daycare}}, {{choice}}.', { child: name, daycare: p.daycareName, choice: choice(p.rank) })
    const others = child.positions.length - 1
    text =
      others === 0
        ? lead
        : `${lead} ${others === 1 ? t('family.leadOneOther', 'They’re on 1 other waitlist too.') : t('family.leadOthers', 'They’re on {{count}} other waitlists too.', { count: others })}`
  }
  return text ? <p className="mt-2 text-base text-slate-800">{text}</p> : null
}

// Every place in the family's own ranking, active and inactive. A row is
// one big link to the daycare's page; leaving a list is under Manage.
function PlacesList({ child }: { child: FamilyChild }) {
  const { t } = useTranslation()
  const noRoom: Record<AgeGroup, string> = {
    infant: t('family.noInfantRoom', 'No infant room'),
    toddler: t('family.noToddlerRoom', 'No toddler room'),
    preschool: t('family.noPreschoolRoom', 'No preschool room'),
  }
  const rows: PlaceRow[] = [
    ...child.positions.map((place): PlaceRow => ({ kind: 'active', place })),
    ...child.inactivePlaces.map((place): PlaceRow => ({ kind: 'inactive', place })),
  ].sort((a, b) => a.place.rank - b.place.rank)
  return (
    <ul className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200" aria-label={t('family.placesLabel', '{{child}}’s waitlists', { child: firstName(child) })}>
      {rows.map((row) => {
        const p = row.place
        const held = row.kind === 'active' && row.place.heldByFee
        return (
          <li key={p.entryId}>
            <Link to={`/daycare/${p.daycareId}`} className={`flex min-h-12 items-center justify-between gap-3 px-3 py-2 hover:bg-slate-50 ${focusRing}`}>
              <span className="min-w-0">
                <span className={`block font-medium ${row.kind === 'inactive' ? 'text-slate-500' : 'text-arctic-700'}`}>{p.daycareName}</span>
                <span className="block text-sm text-slate-600">
                  {p.rank === 1 ? t('family.firstChoiceLabel', 'Your first choice') : t('family.choiceLabel', 'Your choice #{{rank}}', { rank: p.rank })}
                  {held && ` · ${t('family.keptOnFee', 'kept on the holding fee')}`}
                </span>
                {row.kind === 'active' && !row.place.groupOffered && (
                  <span className="block text-sm font-medium text-amber-900">{noRoom[row.place.groupNeeded]}</span>
                )}
              </span>
              <span className="shrink-0 text-right">
                {row.kind === 'inactive' ? (
                  <Badge>{t('family.inactiveBadge', 'Inactive')}</Badge>
                ) : row.place.position !== null ? (
                  <span className="font-semibold text-slate-900">
                    {t('family.positionOf', '#{{pos}} of {{total}}', { pos: row.place.position, total: row.place.totalActive })}
                  </span>
                ) : (
                  '—'
                )}
              </span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

// SPEC §4.2.2's global view, labelled for what it is. Places ahead are
// added up list by list; open spots are in the child's own age group only
// (both backends, 00012). Whether to count each child ahead once is a
// question for Will (it would reveal how many share the family's lists).
function GlobalView({ child, estimatesNote }: { child: FamilyChild; estimatesNote: boolean }) {
  const { t } = useTranslation()
  const ahead = child.positions.reduce((s, p) => s + Math.max(0, (p.position ?? 1) - 1), 0)
  const open = child.positions.reduce((s, p) => s + p.openSpots, 0)
  const group = ageGroupNeeded(child, new Date().toISOString())
  const openLabel =
    group === 'infant'
      ? t('family.openInfantShort', 'Open infant spots at these daycares')
      : group === 'toddler'
        ? t('family.openToddlerShort', 'Open toddler spots at these daycares')
        : t('family.openPreschoolShort', 'Open preschool spots at these daycares')
  return (
    <div className="mt-3 rounded-lg bg-slate-50 p-3">
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-sm text-slate-600">{t('family.aheadShort', 'Places ahead, all lists added up')}</dt>
          <dd className="text-xl font-semibold text-slate-900">{ahead}</dd>
        </div>
        <div>
          <dt className="text-sm text-slate-600">{openLabel}</dt>
          <dd className="text-xl font-semibold text-slate-900">{open}</dd>
        </div>
      </dl>
      {/* SPEC §4.2.2: a position is a snapshot, never a promise of steady progress. */}
      <p className="mt-2 text-sm text-slate-600">
        {t('family.globalHintShort', 'A child on several of your lists counts on each. Positions are a snapshot, not a guarantee: they can go down as well as up.')}
      </p>
      {/* §4.2.2: projections stay hidden until each daycare has a year of turnover history (persona review #13). Said once per page. */}
      {estimatesNote && (
        <p className="mt-1 text-sm text-slate-600">
          {t('family.estimatesLater', 'No wait-time estimates yet: they’ll appear here once each daycare has a full year of history on the platform.')}
        </p>
      )}
    </div>
  )
}

// Change the order of an open application, or add daycares (SPEC
// §4.2.1(5), persona review #4). Places never change: daycares don't see
// the ranking. It decides which lists an acceptance keeps (§4.2.3). New
// daycares start a place today. Leaving a list stays under Manage. A
// daycare added here is asked the per-daycare priority questions (W-1),
// starting from what the family answered for it before, if ever.
function RerankDialog({ child, add, onClose }: { child: FamilyChild; add?: string; onClose: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const daycares = useQuery(() => backend.listDaycares())
  const schema = useQuery(() => backend.getFormSchema())
  const start = child.positions.map((p) => p.daycareId)
  // From the apply page, the daycare the parent came from is added at the end,
  // unless it's already ranked or can't come back on this application.
  const [order, setOrder] = useState<string[]>(() =>
    add && !start.includes(add) && !child.leftDaycareIds.includes(add) && !child.ineligibleDaycareIds.includes(add) ? [...start, add] : start
  )
  // An address with a daycare that doesn't exist adds nothing.
  useEffect(() => {
    if (daycares.data) setOrder((o) => o.filter((id) => start.includes(id) || daycares.data!.some((d) => d.id === id)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daycares.data])
  const [answers, setAnswers] = useState<PerDaycareAnswers>(() => ({
    sibling: child.criteria.sibling ?? [],
    staffChild: child.criteria.staffChild ?? [],
    neighbourhood: child.criteria.neighbourhood ?? [],
  }))
  const perDaycareFields = (schema.data?.fields ?? []).filter((f) => (PER_DAYCARE_CRITERIA as string[]).includes(f.id))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const inFlight = useRef(false)
  const all = daycares.data ?? []
  const nameOf = (id: string) => all.find((d) => d.id === id)?.name ?? child.positions.find((p) => p.daycareId === id)?.daycareName ?? ''
  const isNew = (id: string) => !start.includes(id)
  // Rejoining a list this application left needs a new application (§4.2.4);
  // a daycare that marked the child ineligible can't be added back.
  const blocked = new Set([...start, ...child.leftDaycareIds, ...child.ineligibleDaycareIds])
  const addable = all.filter((d) => !order.includes(d.id) && !blocked.has(d.id))
  const changed = order.join() !== start.join()
  const move = (i: number, dir: -1 | 1) =>
    setOrder((o) => {
      const j = i + dir
      if (j < 0 || j >= o.length) return o
      const copy = [...o]
      ;[copy[i], copy[j]] = [copy[j], copy[i]]
      return copy
    })

  const save = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setFailed(false)
    try {
      // Only the added daycares' answers are saved (both backends).
      await backend.rerankApplication(child.applicationId!, order, answers)
    } catch {
      inFlight.current = false
      setBusy(false)
      setFailed(true)
      return
    }
    toast.success(t('family.rerankSaved', 'Your ranking for {{child}} is saved.', { child: child.name }))
    onClose()
  }
  const close = () => {
    if (!inFlight.current) onClose()
  }

  // Opened to add a daycare (W-3's link): until its name and the questions
  // for it have loaded, the row would read "#4" with nothing after it.
  if (add && order.includes(add) && ((!daycares.data && !daycares.error) || (!schema.data && !schema.error)))
    return (
      <Modal title={t('family.rerankTitle', 'Your ranking for {{child}}', { child: child.name })} onClose={close}>
        <Loading />
      </Modal>
    )

  return (
    <Modal title={t('family.rerankTitle', 'Your ranking for {{child}}', { child: child.name })} onClose={close}>
      <p className="text-base text-slate-700">
        {t('family.rerankWhat', 'Your ranking decides which waitlists you can keep when you accept an offer. Daycares never see it, and {{child}}’s place on each list stays the same.', {
          child: child.name,
        })}
      </p>
      <ol className="mt-3 space-y-2">
        {order.map((id, i) => (
          <li key={id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2">
            <span className="min-w-0">
              <span className="block font-medium text-slate-900">
                #{i + 1} {nameOf(id)}
              </span>
              {isNew(id) && (
                <span className="block text-sm text-emerald-800">
                  {t('family.rerankNew', 'New: {{child}}’s place counts from today', { child: child.name })}
                </span>
              )}
            </span>
            <span className="flex shrink-0 gap-1">
              <Button
                variant="secondary"
                size="icon"
                disabled={i === 0 || busy}
                onClick={() => move(i, -1)}
                aria-label={t('family.rerankUp', 'Move {{daycare}} up', { daycare: nameOf(id) })}
              >
                ↑
              </Button>
              <Button
                variant="secondary"
                size="icon"
                disabled={i === order.length - 1 || busy}
                onClick={() => move(i, 1)}
                aria-label={t('family.rerankDown', 'Move {{daycare}} down', { daycare: nameOf(id) })}
              >
                ↓
              </Button>
              {isNew(id) && (
                <Button
                  variant="danger"
                  size="icon"
                  disabled={busy}
                  onClick={() => setOrder((o) => o.filter((x) => x !== id))}
                  aria-label={t('family.rerankRemoveNew', 'Don’t add {{daycare}}', { daycare: nameOf(id) })}
                >
                  ✕
                </Button>
              )}
            </span>
          </li>
        ))}
      </ol>
      {addable.length > 0 && (
        <div className="mt-3">
          <div className="text-sm font-medium text-slate-800">{t('family.rerankAdd', 'Add a daycare')}</div>
          <div className="mt-1 flex flex-wrap gap-2">
            {addable.map((d) => (
              <Button key={d.id} variant="secondary" disabled={busy} onClick={() => setOrder((o) => [...o, d.id])}>
                + {d.name}
              </Button>
            ))}
          </div>
        </div>
      )}
      {order.some(isNew) && perDaycareFields.length > 0 && (
        <section className="mt-4">
          <h3 className="text-base font-semibold text-slate-900">{t('family.rerankPriority', 'Priority at the daycares you’re adding')}</h3>
          <p className="mb-2 text-sm text-slate-700">
            {t('family.rerankPriorityNote', 'Tick each one it’s true for. Each daycare sees only what you tick for it.')}
          </p>
          <PriorityByDaycare
            fields={perDaycareFields}
            daycares={order.filter(isNew).map((id) => ({ id, name: nameOf(id) }))}
            answers={answers}
            onChange={setAnswers}
            disabled={busy}
          />
        </section>
      )}
      <Note className="mt-3">{t('family.rerankLeaveNote', 'To leave a waitlist, use “Leave” under Manage.')}</Note>
      {failed && (
        <Note tone="error" className="mt-3">
          <p role="alert">{t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.')}</p>
        </Note>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={close} disabled={busy}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button onClick={save} busy={busy} disabled={!changed}>
          {t('family.rerankSave', 'Save ranking')}
        </Button>
      </div>
    </Modal>
  )
}

// Leaving lists, withdrawing and stopping the fee, kept out of the way of
// the page's information (UX-10). Each choice still asks first.
function ManageSheet({ child, onPick, onClose }: { child: FamilyChild; onPick: (p: Pending) => void; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <Modal title={t('family.manageTitle', 'Manage {{child}}’s waitlists', { child: child.name })} onClose={onClose}>
      <div className="-mx-3 divide-y divide-slate-100">
        {child.applicationStatus === 'pending' && (
          <div className="pb-1">
            <SheetAction hint={t('family.rerankHint', 'Reorder, or add daycares. Places on the lists stay the same.')} onClick={() => onPick({ kind: 'rerank' })}>
              {t('family.rerank', 'Change your ranking…')}
            </SheetAction>
          </div>
        )}
        {child.positions.length > 0 && (
          <div className="py-1">
            {child.positions.map((p) => (
              <SheetAction
                key={p.entryId}
                tone="danger"
                hint={p.position !== null ? t('family.leaveHintPos', 'Gives up place #{{pos}}', { pos: p.position }) : undefined}
                onClick={() => onPick({ kind: 'leave', position: p })}
              >
                {t('family.leaveNamed', 'Leave {{daycare}}’s waitlist…', { daycare: p.daycareName })}
              </SheetAction>
            ))}
          </div>
        )}
        {child.applicationStatus === 'pending' && child.positions.length > 1 && (
          <div className="py-1">
            <SheetAction
              tone="danger"
              hint={t('family.withdrawHint', 'Leaves all {{count}} waitlists', { count: child.positions.length })}
              onClick={() => onPick({ kind: 'withdraw' })}
            >
              {t('family.withdrawEverywhere', 'Withdraw from every waitlist…')}
            </SheetAction>
          </div>
        )}
        {child.holdingFee && (
          <div className="pt-1">
            {child.holdingFee.renewable && (
              <SheetAction hint={t('family.renewFeeHint', 'Another year, from the end of this one')} onClick={() => onPick({ kind: 'renewFee' })}>
                {t('family.renewFee', 'Renew the holding fee…')}
              </SheetAction>
            )}
            <SheetAction tone="danger" hint={t('family.stopFeeHint', 'Releases the places it keeps')} onClick={() => onPick({ kind: 'stopFee' })}>
              {t('family.stopFeeShort', 'Stop the holding fee…')}
            </SheetAction>
          </div>
        )}
      </div>
    </Modal>
  )
}

function ChildCard({
  child,
  highlighted = false,
  estimatesNote = false,
  openRerank,
  onRerankOpened,
  twinApplying = false,
  settings,
  failedAt = null,
}: {
  settings: Query<Settings>
  // When the family's latest load failed (Query.failedAt): after a change,
  // an update won't come by itself then.
  failedAt?: number | null
  child: FamilyChild
  highlighted?: boolean
  estimatesNote?: boolean
  // Open the ranking dialog at once, adding this daycare ('' for none) (W-3).
  openRerank?: string
  onRerankOpened?: () => void
  // Another record for the same child is applying or has a spot: no "apply
  // again" on this one (both backends refuse it since 00052).
  twinApplying?: boolean
}) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const deadlineWhen = useDeadlineWhen()
  const [offerModal, setOfferModal] = useState<OfferView | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  useEffect(() => {
    if (openRerank === undefined) return
    setPending({ kind: 'rerank', add: openRerank || undefined, fromLink: true })
    onRerankOpened?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRerank])
  const [managing, setManaging] = useState(false)
  // A dialog closed over a button that's gone (the card is updating, or
  // changed): focus fell to the page, so it goes to the child's name. The
  // dialog's own restore has run by now (unmount cleanups come first).
  const dialogOpen = !!offerModal || !!pending || managing
  const wasOpen = useRef(false)
  useEffect(() => {
    if (wasOpen.current && !dialogOpen) {
      const active = document.activeElement
      if (!active || active === document.body) document.getElementById(`child-${child.childId}`)?.focus()
    }
    wasOpen.current = dialogOpen
  }, [dialogOpen, child.childId])
  // After an offer is answered, a list left, the application withdrawn or
  // the fee stopped here, until the family's reload shows it: on Slow 3G the
  // card went on showing what was just answered or left, with its buttons,
  // for about 2 s (2027-01-02). `stillOld` says whether the card's data
  // predates the change. At most 15 s, in case the server saw it otherwise.
  const [stillOld, setStillOld] = useState<{ test: (c: FamilyChild) => boolean; at: number } | null>(null)
  // Not once a load after the change has failed: the card shows what it has,
  // marked by the page's note. A failure from before the change doesn't
  // count; the reload the change started is still on its way (reviews of
  // 2027-01-02).
  const failedSince = stillOld !== null && failedAt !== null && failedAt >= stillOld.at
  const updating = stillOld !== null && !failedSince && stillOld.test(child)
  const waitFor = (test: (c: FamilyChild) => boolean) => setStillOld({ test, at: Date.now() })
  useEffect(() => {
    if (stillOld && !stillOld.test(child)) setStillOld(null)
  }, [child, stillOld])
  useEffect(() => {
    if (!stillOld) return
    const timer = setTimeout(() => setStillOld(null), 15_000)
    return () => clearTimeout(timer)
  }, [stillOld])
  const held = child.positions.filter((p) => p.heldByFee).map((p) => p.daycareName)
  const canManage = child.positions.length > 0 || !!child.holdingFee

  return (
    <Card className={`mb-4 transition-shadow ${highlighted ? 'ring-2 ring-arctic-600' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          {/* scroll-mt clears the sticky header when a new application is brought into view. */}
          <h2 id={`child-${child.childId}`} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold text-arctic-800 focus:outline-none">
            {child.name}
          </h2>
          <div className="text-sm text-slate-600">
            {t('family.dobLine', 'Born {{dob}} · desired start {{start}}', { dob: formatDay(child.dob, lang), start: formatDay(child.desiredStartDate, lang) })}
          </div>
        </div>
        {child.enrolledDaycareName ? (
          <Badge tone="green">{t('family.enrolled', 'Enrolled')}</Badge>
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

      {/* Always there, so screen readers announce the line when it appears. */}
      <div role="status">
        {updating && (
          <p className="mt-3 flex items-center gap-2 text-base text-slate-700">
            <Spinner className="size-4 text-arctic-700" />
            {t('family.updatingAfterAnswer', 'Updating {{child}}’s places…', { child: firstName(child) })}
          </p>
        )}
      </div>
      {!updating && (
      <>
      <LeadSentence child={child} />
      <EnrolledNext child={child} />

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
              <p className="text-sm text-emerald-900">
                {timeLeft(offer.expiresAt).passed ? (
                  t('offer.bannerReplyWasDue', 'Your reply was due {{when}}.', { when: deadlineWhen(offer.expiresAt) })
                ) : (
                  <>
                    {t('offer.bannerReplyBy', 'Reply by {{when}}', { when: deadlineWhen(offer.expiresAt) })}
                    <TimeLeft iso={offer.expiresAt} separated />
                  </>
                )}
              </p>
              {!offer.lastChance && (
                <p className="text-sm text-emerald-800">
                  {t('offer.bannerIfUnanswered', 'If you don’t answer by then, the spot goes to the next family and {{child}} keeps their place on the list.', {
                    child: firstName(child),
                  })}
                </p>
              )}
              {offer.lastChance && (
                <p className="mt-1 text-sm font-medium text-amber-900">
                  {t('offer.bannerLastChance', 'You didn’t answer an earlier offer from {{daycare}}, so if this one isn’t answered by then, {{child}} comes off {{daycare}}’s waitlist.', {
                    child: firstName(child),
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
                  child: firstName(child),
                  daycare: p.daycareName,
                  date: formatWeekdayDate(p.missedOffer!.expiredAt, lang),
                })}
              </p>
            ) : (
              <p>
                {t('family.missedEarlier', 'You missed an earlier offer from {{daycare}} for {{child}}. They kept their place.', {
                  child: firstName(child),
                  daycare: p.daycareName,
                })}
              </p>
            )}
            <p className="font-medium">
              {t('family.missedWarning', 'If another offer from {{daycare}} goes unanswered, {{child}} comes off its waitlist.', {
                child: firstName(child),
                daycare: p.daycareName,
              })}
            </p>
          </Note>
        ))}

      {child.inactivePlaces.length > 0 && <InactiveNote child={child} />}
      <NoRoomNote child={child} />

      {child.applicationId && (child.positions.length > 0 || child.inactivePlaces.length > 0) && (
        <div className="mt-4">
          <PlacesList child={child} />
          {/* A list left by declining or leaving used to vanish without a trace (W-7). */}
          {child.applicationStatus === 'pending' && !child.enrolledDaycareName && child.leftPlaces.length > 0 && (
            <p className="mt-2 text-sm text-slate-600">
              {t('family.leftLists', '{{child}} is no longer on the waitlist at {{daycares}}.', {
                child: firstName(child),
                daycares: listOf(lang, child.leftPlaces.map((p) => p.daycareName)),
              })}
            </p>
          )}
          {child.positions.length > 0 && <GlobalView child={child} estimatesNote={estimatesNote} />}
        </div>
      )}

      {child.holdingFee && held.length > 0 && <FeeNote child={child} held={held} onRenew={() => setPending({ kind: 'renewFee' })} />}

      {child.applicationStatus === 'withdrawn' && !child.enrolledDaycareName && !twinApplying && (
        <div className="mt-3">
          {/* Persona review #4: reuses this child's record; every place starts from today. */}
          <Link to={`/apply?child=${child.childId}`} className={buttonClass('primary')}>
            {t('family.applyAgain', 'Apply again for {{child}}', { child: child.name })}
          </Link>
        </div>
      )}

      {canManage && (
        <div className="mt-3 flex justify-end">
          <Button variant="secondary" aria-haspopup="dialog" onClick={() => setManaging(true)}>
            {t('family.manage', 'Manage…')}
          </Button>
        </div>
      )}

      {!child.applicationId && (
        <div className="mt-3">
          <Link to="/apply" className={buttonClass('primary')}>
            {t('family.startApplication', 'Start an application')}
          </Link>
        </div>
      )}
      </>
      )}

      {managing && (
        <ManageSheet
          child={child}
          onPick={(p) => {
            setManaging(false)
            setPending(p)
          }}
          onClose={() => setManaging(false)}
        />
      )}
      {offerModal && (
        <OfferModal offer={offerModal} child={child} settings={settings} onAccepted={() => waitFor((c) => c.offers.some((o) => o.id === offerModal.id))} onClose={() => setOfferModal(null)} />
      )}
      {pending && (
        <ChildConfirm
          child={child}
          pending={pending}
          settings={settings}
          onChanged={waitFor}
          onClose={() => {
            // Opened from a link, there's no button to return focus to.
            if (pending.kind === 'rerank' && pending.fromLink) document.getElementById(`child-${child.childId}`)?.focus()
            setPending(null)
          }}
        />
      )}
    </Card>
  )
}

// Sharing contact details with funders (SPEC §4.8.1) is consent, so it's
// asked for in a dialog that shows exactly what is shared. Removing the
// flag only takes privacy back, so it happens straight away. It's an
// invitation, not part of the family's waitlists, so it sits last and
// quiet (UX-10).
function OutreachCard({ session }: { session: SessionInfo }) {
  const { t, i18n } = useTranslation()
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
    <section className="mt-8 rounded-xl border border-dashed border-slate-300 p-4" aria-labelledby="outreach-title">
      <h2 id="outreach-title" className="text-base font-semibold text-slate-800">
        {t('outreach.title', 'Help start a new daycare in Iqaluit')}
      </h2>
      <p className="mt-1 max-w-xl text-sm text-slate-600">
        {flagged
          ? t('outreach.activeSinceShort', 'Funders and government staff can see your name and contact details, since {{date}}. Remove your flag to hide them straight away.', {
              date: formatDate(session.willingFlagAt!, i18n.language),
            })
          : t('outreach.bodyShort', 'Iqaluit needs more childcare. If you’d like to help start a new daycare, you can let funders and government staff contact you about planning meetings and grants.')}
      </p>
      <div className="mt-3">
        {flagged ? (
          <Button variant="danger" busy={removing} onClick={remove}>
            {t('outreach.remove', 'Remove my flag')}
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => setAsking(true)}>
            {t('outreach.setShort', 'I’m willing to help…')}
          </Button>
        )}
      </div>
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
    </section>
  )
}

export function FamilyPage() {
  const { t } = useTranslation()
  const { session } = useSession()
  // Kept on the phone for opening with no connection (SPEC §7.1), shown "As of …".
  const family = useQuery(() => backend.getFamily(), [session?.userId], {
    live: true,
    keep: session ? `family:${session.userId}` : undefined,
    prefetched: session ? firstRead.family(session.userId) : undefined,
  })
  // The holding fee, for the offer and renewal dialogs: loaded with the page.
  const settings = useQuery(() => backend.getSettings(), [], { prefetched: firstRead.settings() })
  usePageTitle(t('family.title', 'My family'))
  const location = useLocation()
  const navigate = useNavigate()
  // From the apply page for a child who already has an application (W-3):
  // /family?rerank=<child>&add=<daycare> opens that child's ranking with the
  // daycare added. Taken once; the address is tidied straight away.
  const [params] = useSearchParams()
  const [rerankFor, setRerankFor] = useState(() => (params.get('rerank') ? { child: params.get('rerank')!, add: params.get('add') ?? '' } : null))
  useEffect(() => {
    if (params.has('rerank')) navigate(location.pathname, { replace: true, state: location.state })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The link named a child whose application has closed since: say so,
  // rather than nothing (review of 2027-01-01).
  const toast = useToast()
  useEffect(() => {
    if (!rerankFor || !family.data) return
    const c = family.data.find((x) => x.childId === rerankFor.child)
    if (c && c.applicationStatus !== 'pending') {
      toast.info(t('family.rerankClosed', '{{child}}’s application isn’t open, so there’s no ranking to change.', { child: c.name }))
      setRerankFor(null)
    }
  }, [rerankFor, family.data, toast, t])
  // Arriving from the apply page: bring the new child into view, move focus
  // to their name, and outline the card for a few seconds (UX-7).
  const [highlight, setHighlight] = useState<string | null>(
    () => (location.state as { newApplicationId?: string } | null)?.newApplicationId ?? null
  )
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!highlight || shown || !family.data) return
    const child = family.data.find((c) => c.applicationId === highlight)
    if (!child) return
    const heading = document.getElementById(`child-${child.childId}`)
    heading?.scrollIntoView({ block: 'start' })
    heading?.focus({ preventScroll: true })
    setShown(true)
    // Not again on reload or Back.
    navigate(location.pathname, { replace: true, state: null })
  }, [highlight, shown, family.data, navigate, location.pathname])
  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => setHighlight(null), 4000)
    return () => clearTimeout(timer)
  }, [shown])

  if (!session) return null
  // A copy kept by an older build lacks newer fields (familyDefaults.ts).
  const children = (family.data ?? []).map(withFamilyDefaults)
  const wait = queryFallback(family)

  return (
    <div className="mx-auto max-w-3xl">
      <SectionTitle level={1}>{t('family.title', 'My family')}</SectionTitle>
      {wait}
      {!wait && children.length === 0 && (
        <EmptyState>
          {t('family.empty', 'No children on file yet.')}{' '}
          <Link to="/apply" className="text-arctic-600 underline">
            {t('family.emptyCta', 'Start your first application')}
          </Link>
        </EmptyState>
      )}
      {/* Offers go by text first (§4.2.3); without a number they can't (W-2). */}
      {!session.mobile && children.some((c) => c.applicationStatus === 'pending') && (
        <Note tone="info" className="mb-4">
          {t('family.noMobile', 'A spot offer is sent by text message first, and there’s no mobile number on file for you.')}
          <Link to="/account" className="mt-1 flex w-fit items-center font-medium text-arctic-700 underline pointer-coarse:min-h-11">
            {t('family.addMobile', 'Add one in Your details')}
          </Link>
        </Note>
      )}
      {/* SPEC §7.3: positions and offer countdowns are never shown from an out-of-date copy as if live. */}
      <LiveView q={family} changed={t('fresh.familyChanged', 'Places on the waitlists and offers may have changed since.')}>
        {children.map((c) => (
          <ChildCard
            key={c.childId}
            child={c}
            settings={settings}
            failedAt={family.failedAt}
            highlighted={!!highlight && c.applicationId === highlight}
            estimatesNote={c === children.find((x) => x.applicationId && x.positions.length > 0)}
            openRerank={rerankFor?.child === c.childId && c.applicationStatus === 'pending' ? rerankFor.add : undefined}
            onRerankOpened={() => setRerankFor(null)}
            twinApplying={children.some(
              (x) =>
                x.childId !== c.childId &&
                x.name.trim().toLowerCase() === c.name.trim().toLowerCase() &&
                x.dob === c.dob &&
                (x.applicationStatus === 'pending' || !!x.enrolledDaycareName)
            )}
          />
        ))}
      </LiveView>

      <OutreachCard session={session} />
    </div>
  )
}
