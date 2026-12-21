import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, useQuery } from '../../backend'
import type { WaitlistRow } from '../../backend/types'
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, SectionTitle, Stat, useToast } from '../../components/ui'

// Daycare waitlist management (SPEC §4.3). Staff see the list and can add
// notes/flags; admins additionally reorder within tiers, mark ineligible,
// and trigger offers. Cross-daycare data (rankings, other applications) is
// never shown — data minimization (§5).
export function WaitlistPage() {
  const { t, i18n } = useTranslation()
  const { grant, session } = useSession()
  const daycareId = grant?.daycareId
  const q = useQuery(
    () => (daycareId ? backend.getDaycareWaitlist(daycareId) : Promise.resolve(null)),
    [daycareId]
  )
  const [noteFor, setNoteFor] = useState<WaitlistRow | null>(null)
  const [noteText, setNoteText] = useState('')
  const [ineligibleFor, setIneligibleFor] = useState<WaitlistRow | null>(null)
  const [ineligibleReason, setIneligibleReason] = useState('')
  // The child is fixed when the dialog opens: once the offer lands, "next
  // eligible" moves on, and the dialog must not follow it.
  const [offerTo, setOfferTo] = useState<WaitlistRow | null>(null)
  const settingsQ = useQuery(() => backend.getSettings())
  const toast = useToast()

  if (!daycareId || !session || !q.data) return null
  const isAdmin = grant.role === 'daycare_admin'
  const { rows, openSpots, openOffers } = q.data
  // Picked by the backend (nextEligible / app.next_eligible_entry): children
  // who didn't answer this daycare's last offer are passed over once.
  const next = rows.find((r) => r.nextEligible) ?? null
  // Named only when they sit above the child the offer goes to.
  const passedOver = next
    ? rows.slice(0, rows.indexOf(next)).filter((r) => r.passedOver && !r.hasOpenOffer).map((r) => r.childName)
    : []
  const windowDays = settingsQ.data?.offerWindowDays

  const ageLabel: Record<string, string> = {
    infant: t('ageGroup.infantShort', 'Infant'),
    toddler: t('ageGroup.toddlerShort', 'Toddler'),
    preschool: t('ageGroup.preschoolShort', 'Preschool'),
  }

  return (
    <div>
      <SectionTitle>
        {t('waitlist.title', 'Waitlist — {{daycare}}', { daycare: grant.daycareName ?? '' })}
      </SectionTitle>
      <div className="mb-4 flex flex-wrap gap-3">
        <Stat label={t('waitlist.statWaiting', 'children waiting')} value={rows.length} />
        <Stat
          label={t('waitlist.statSpots', 'open spots (capacity minus enrolled and pending offers)')}
          value={openSpots}
        />
        <Stat label={t('waitlist.statOffers', 'offers awaiting a reply')} value={openOffers} />
      </div>

      {isAdmin && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm">
              {next ? (
                <>
                  {t('waitlist.nextEligible', 'Next eligible child per your priority rules:')}{' '}
                  <span className="font-semibold">{next.childName}</span>{' '}
                  <Badge tone="arctic">{next.tierLabel || t('waitlist.noTier', 'Unmatched')}</Badge>
                </>
              ) : (
                t('waitlist.noneEligible', 'No eligible children without a pending offer.')
              )}
            </div>
            <Button disabled={!next || openSpots === 0 || offerTo !== null} onClick={() => next && setOfferTo(next)}>
              {t('waitlist.makeOffer', 'Offer the spot')}
            </Button>
          </div>
          {next && (next.passedOver || passedOver.length > 0) && (
            <p className="mt-1 text-sm text-slate-600">
              {next.passedOver
                ? t('waitlist.offeredAgain', '{{child}} didn’t answer your last offer, but nobody else is waiting for one, so the spot can go to them again.', {
                    child: next.childName,
                  })
                : t('waitlist.passedOver', '{{children}} didn’t answer your last offer, so the next offer passes them over. They keep their place and are back in line after it.', {
                    children: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(passedOver),
                  })}
            </p>
          )}
          {openSpots === 0 && (
            <p className="mt-1 text-xs text-slate-500">
              {t('waitlist.noSpots', 'No open spots right now — offers unlock when capacity frees up.')}
            </p>
          )}
        </Card>
      )}

      {rows.length === 0 ? (
        <EmptyState>{t('waitlist.empty', 'The waitlist is empty.')}</EmptyState>
      ) : (
        <Card>
          {/* Until phones get a card layout, the table scrolls inside its card. A page
              wider than the screen stretches every dialog off-screen with it. */}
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
                {rows.map((e, i) => (
                  <tr key={e.entryId} className="border-b border-slate-100 align-top">
                    <td className="py-2 font-semibold text-arctic-800">{i + 1}</td>
                    <td>
                      <div className="font-medium">{e.childName}</div>
                      {e.notes.length > 0 && (
                        <div className="mt-0.5 text-xs text-slate-500">
                          {e.notes.map((n, j) => (
                            <div key={j}>💬 {n}</div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>{ageLabel[e.ageGroup]}</td>
                    <td>
                      <Badge tone="arctic">{e.tierLabel || t('waitlist.noTier', 'Unmatched')}</Badge>
                    </td>
                    <td className="whitespace-nowrap">{new Date(e.dateAdded).toLocaleDateString('en-CA')}</td>
                    <td>
                      {e.hasOpenOffer && <Badge tone="green">{t('waitlist.offerPending', 'Offer out')}</Badge>}
                      {e.flagged && <Badge tone="amber">{t('waitlist.flagged', 'Flagged')}</Badge>}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {isAdmin && (
                        <>
                          <Button variant="secondary" className="mr-1 px-2" onClick={() => backend.moveEntry(daycareId, e.entryId, -1)}>
                            ↑
                          </Button>
                          <Button variant="secondary" className="mr-1 px-2" onClick={() => backend.moveEntry(daycareId, e.entryId, 1)}>
                            ↓
                          </Button>
                        </>
                      )}
                      <Button
                        variant="secondary"
                        className="mr-1"
                        onClick={() => {
                          setNoteFor(e)
                          setNoteText('')
                        }}
                      >
                        {t('waitlist.note', 'Note')}
                      </Button>
                      <Button variant="secondary" className="mr-1" onClick={() => backend.setEntryFlag(e.entryId, !e.flagged)}>
                        {e.flagged ? t('waitlist.unflag', 'Unflag') : t('waitlist.flag', 'Flag')}
                      </Button>
                      {isAdmin && (
                        <Button
                          variant="danger"
                          onClick={() => {
                            setIneligibleFor(e)
                            setIneligibleReason('')
                          }}
                        >
                          {t('waitlist.ineligible', 'Ineligible')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {t(
              'waitlist.privacyNote',
              'You see only applications to your centre. Family rankings and applications to other daycares are never shown; when a family leaves the list, no reason is attached.'
            )}
          </p>
        </Card>
      )}

      {offerTo && (
        <ConfirmDialog
          title={t('waitlist.offerTitle', 'Offer the spot to {{child}}?', { child: offerTo.childName })}
          confirmLabel={t('waitlist.offerConfirm', 'Offer the spot to {{child}}', { child: offerTo.childName })}
          cancelLabel={t('waitlist.offerCancel', 'Not yet')}
          onConfirm={async () => {
            await backend.makeOffer(offerTo.entryId)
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
              tier: offerTo.tierLabel || t('waitlist.noTier', 'Unmatched'),
              ageGroup: ageLabel[offerTo.ageGroup],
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
        <Modal title={t('waitlist.noteTitle', 'Add note for {{child}}', { child: noteFor.childName })} onClose={() => setNoteFor(null)}>
          <textarea
            className="w-full rounded-lg border border-slate-300 p-2 text-sm"
            rows={3}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
          />
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setNoteFor(null)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              disabled={!noteText.trim()}
              onClick={async () => {
                await backend.addEntryNote(noteFor.entryId, noteText.trim())
                setNoteFor(null)
              }}
            >
              {t('common.save', 'Save')}
            </Button>
          </div>
        </Modal>
      )}

      {ineligibleFor && (
        <Modal
          title={t('waitlist.ineligibleTitle', 'Mark {{child}} ineligible', { child: ineligibleFor.childName })}
          onClose={() => setIneligibleFor(null)}
        >
          <p className="text-sm text-slate-600">
            {t('waitlist.ineligibleBody', 'The child is removed from your waitlist. A reason is required and recorded in the audit log; the parent sees the entry as inactive at your centre.')}
          </p>
          <input
            className="mt-3 w-full rounded-lg border border-slate-300 p-2 text-sm"
            placeholder={t('waitlist.ineligibleReasonPh', 'Reason (internal, audited)')}
            value={ineligibleReason}
            onChange={(e) => setIneligibleReason(e.target.value)}
          />
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setIneligibleFor(null)}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              variant="danger"
              disabled={!ineligibleReason.trim()}
              onClick={async () => {
                await backend.markIneligible(ineligibleFor.entryId, ineligibleReason.trim())
                setIneligibleFor(null)
              }}
            >
              {t('waitlist.ineligibleConfirm', 'Mark ineligible')}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}
