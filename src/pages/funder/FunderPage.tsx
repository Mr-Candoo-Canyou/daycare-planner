import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from '../../auth'
import { backend, firstRead, useQuery } from '../../backend'
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, queryFallback, SectionTitle, Stat, inputClass, useToast } from '../../components/ui'
import { downloadCsv } from '../../components/csv'
import { formatDate, formatTime, formatWeekdayDate } from '../../i18n/dates'
import { usePageTitle } from '../../components/usePageTitle'


// Funder & government dashboard (SPEC §4.8): aggregates only, small cells
// suppressed on every egress path (screen and CSV); the single
// identified-data exception is the self-flagged willing-to-start list
// (§4.8.1).
export function FunderPage() {
  const { t, i18n } = useTranslation()
  const { session } = useSession()
  // Started as the app opens, on /funder (startFirstReads).
  const overviewQ = useQuery(() => backend.funderOverview(), [session?.userId], {
    prefetched: session ? firstRead.funderOverview(session.userId) : undefined,
  })
  usePageTitle(t('funder.title', 'System-wide overview'))
  const flaggedQ = useQuery(() => backend.listFlaggedParents(), [session?.userId], {
    prefetched: session ? firstRead.flaggedParents(session.userId) : undefined,
  })
  const broadcastsQ = useQuery(() => backend.listBroadcasts(), [session?.userId], {
    prefetched: session ? firstRead.broadcasts(session.userId) : undefined,
  })
  const [message, setMessage] = useState('')
  // The message as it was when Send was tapped: the preview must match what goes out.
  const [toSend, setToSend] = useState<string | null>(null)
  const toast = useToast()
  if (!session) return null
  const wait = queryFallback(overviewQ)
  if (wait) return wait

  const agg = overviewQ.data!
  const flagged = flaggedQ.data ?? []
  const broadcasts = broadcastsQ.data ?? []

  const exportCsv = () =>
    // perDaycare.waitlist is already "<5"-suppressed by the backend, so the
    // CSV carries the same values as the on-screen table (SPEC §4.8).
    downloadCsv(`idn-aggregate-report-${agg.asOf.slice(0, 10)}.csv`, [
      ['daycare', 'licensed_capacity', 'enrolled', 'waitlist'],
      ...agg.perDaycare.map((p) => [p.name, p.capacity, p.enrolled, p.waitlist]),
    ])

  const sendBroadcast = async (body: string) => {
    // The backend counts recipients at send time; someone may have removed their flag meanwhile.
    const reached = await backend.sendBroadcast(body)
    setMessage('')
    toast.success(t('funder.broadcastSent', 'Message sent. Parents it went to: {{count}}.', { count: reached }))
  }

  return (
    <div>
      {/* Printed (or saved as PDF) for grant reports (SPEC §4.8): the aggregates only, under the network's name. */}
      <p className="mb-1 hidden text-sm font-semibold text-slate-700 print:block">{t('app.name', 'Iqaluit Daycare Network')}</p>
      <SectionTitle level={1}>{t('funder.title', 'System-wide overview')}</SectionTitle>
      {/* For grant reports: when these figures were read (UX-11). */}
      <p className="-mt-2 mb-3 text-sm text-slate-600">
        {t('funder.asOf', 'Figures as of {{when}}, Iqaluit time.', {
          when: t('funder.asOfWhen', '{{day}}, {{time}}', { day: formatWeekdayDate(agg.asOf, i18n.language), time: formatTime(agg.asOf, i18n.language) }),
        })}{' '}
        <Button variant="ghost" className="-my-2 align-middle print:hidden" onClick={overviewQ.reload}>
          {t('funder.refresh', 'Refresh')}
        </Button>
        <Button variant="ghost" className="-my-2 align-middle print:hidden" onClick={() => window.print()}>
          {t('funder.print', 'Print or save as PDF')}
        </Button>
      </p>
      <div className="mb-4 flex flex-wrap gap-3">
        <Stat
          label={t('funder.childrenWaiting', 'children waiting for a spot, each counted once')}
          value={agg.childrenWaiting ?? '—'}
          hint={
            agg.childrenWaiting === null
              ? t('funder.childrenWaitingHidden', 'Not shown today: with the age groups below, it would give away a count under 5.')
              : undefined
          }
        />
        <Stat label={t('funder.capacity', 'licensed spots across all daycares')} value={agg.totalCapacity} />
        <Stat label={t('funder.enrolled', 'children enrolled')} value={agg.totalEnrolled} />
        <Stat
          label={t('funder.utilization', 'utilization')}
          value={`${Math.round((agg.totalEnrolled / Math.max(1, agg.totalCapacity)) * 100)}%`}
        />
        <Stat
          label={t('funder.indigenousShare', 'enrolled children from Indigenous families (where disclosed)')}
          value={agg.indigenousEnrolledDisclosed}
          hint={t('funder.suppressionHint', 'Counts under 5 are shown as “<5” to protect privacy in a small community.')}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-1">
        <Card>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold text-arctic-800">{t('funder.perDaycare', 'Capacity vs. enrolment by daycare')}</h2>
            <Button variant="secondary" className="print:hidden" onClick={exportCsv}>
              {t('funder.exportCsv', 'Export CSV')}
            </Button>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                <th className="py-1.5">{t('funder.colDaycare', 'Daycare')}</th>
                <th className="pl-3 text-right">{t('funder.colCapacity', 'Capacity')}</th>
                <th className="pl-3 text-right">{t('funder.colEnrolled', 'Enrolled')}</th>
                <th className="pl-3 text-right">{t('funder.colWaitlist', 'Waitlist')}</th>
              </tr>
            </thead>
            <tbody>
              {agg.perDaycare.map((p) => (
                <tr key={p.daycareId} className="border-b border-slate-100">
                  <td className="py-1.5">{p.name}</td>
                  <td className="pl-3 text-right tabular-nums">{p.capacity}</td>
                  <td className="pl-3 text-right tabular-nums">{p.enrolled}</td>
                  <td className="pl-3 text-right tabular-nums">{p.waitlist}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-sm text-slate-600">
            {t('funder.perDaycareNote', 'A child waiting at several daycares counts once on each of their rows, so the waitlist column adds up to more than the children waiting above.')}
          </p>
        </Card>

        <Card>
          <h2 className="mb-2 font-semibold text-arctic-800">{t('funder.byAge', 'Waitlisted children by age group')}</h2>
          <table className="w-full text-sm">
            <tbody>
              <tr className="border-b border-slate-100">
                <td className="py-1.5">{t('ageGroup.infant', 'Infant (0–17 months)')}</td>
                <td className="text-right font-semibold">{agg.waitlistByAgeGroup.infant}</td>
              </tr>
              <tr className="border-b border-slate-100">
                <td className="py-1.5">{t('ageGroup.toddler', 'Toddler (18–35 months)')}</td>
                <td className="text-right font-semibold">{agg.waitlistByAgeGroup.toddler}</td>
              </tr>
              <tr>
                <td className="py-1.5">{t('ageGroup.preschool', 'Preschool (3–5 years)')}</td>
                <td className="text-right font-semibold">{agg.waitlistByAgeGroup.preschool}</td>
              </tr>
            </tbody>
          </table>
          <p className="mt-2 text-sm text-slate-600">
            {t('funder.aggregateNote', 'Each child is counted once even when waitlisted at several daycares. Individual child records are never accessible to funder accounts.')}
          </p>
        </Card>
      </div>

      {/* Names and contact details never go into a printed report. */}
      <p className="mt-4 hidden text-xs text-slate-600 print:block">
        {t('funder.printNote', 'Aggregate figures only, with no names. Counts under 5 are shown as “<5” to protect privacy in a small community.')}
      </p>
      <div className="print:hidden">
        <SectionTitle>
          <span className="mt-6 inline-block">{t('funder.outreachTitle', 'Unplaced family outreach')}</span>
        </SectionTitle>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <h3 className="mb-2 font-semibold text-arctic-800">
              {t('funder.flaggedTitle', 'Parents willing to help start a new daycare')}
            </h3>
            {queryFallback(flaggedQ) ??
              (flagged.length === 0 ? (
                <EmptyState>{t('funder.flaggedEmpty', 'No parents are currently flagged.')}</EmptyState>
              ) : (
                <ul className="space-y-2">
                  {flagged.map((u) => (
                    <li key={u.email} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-2 text-sm">
                      <div>
                        <div className="font-medium">{u.name}</div>
                        <div className="text-sm text-slate-600">
                          {u.email}
                          {u.mobile ? ` · ${u.mobile}` : ''}
                        </div>
                      </div>
                      <Badge tone="green">
                        {t('funder.flaggedSince', 'flagged {{date}}', { date: formatDate(u.flaggedAt, i18n.language) })}
                      </Badge>
                    </li>
                  ))}
                </ul>
              ))}
            <p className="mt-2 text-sm text-slate-600">
              {t('funder.consentNote', 'These parents explicitly consented to sharing their contact details by flagging themselves. Removing the flag hides them immediately.')}
            </p>
          </Card>

          <Card>
            <h3 className="mb-2 font-semibold text-arctic-800">{t('funder.broadcastTitle', 'Message flagged parents')}</h3>
            <Field label={t('funder.broadcastLabel', 'Message')}>
              <textarea
                className={inputClass}
                rows={4}
                placeholder={t('funder.broadcastPh', 'e.g. Invitation: community childcare planning meeting, grants available for starting new childcare organizations…')}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </Field>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-slate-600">
                {flagged.length === 1
                  ? t('funder.broadcastCountOne', 'Will reach 1 parent, the ways they chose.')
                  : t('funder.broadcastCountMany', 'Will reach {{count}} parents, the ways each chose.', { count: flagged.length })}
              </span>
              <Button disabled={!message.trim() || flagged.length === 0} onClick={() => setToSend(message.trim())}>
                {t('funder.broadcastSend', 'Send broadcast')}
              </Button>
            </div>
            <ConfirmDialog
              open={toSend !== null}
              title={t('funder.broadcastConfirmTitle', 'Send this message to every flagged parent?')}
              confirmLabel={t('funder.broadcastConfirm', 'Send the message')}
              cancelLabel={t('funder.broadcastKeepEditing', 'Keep editing')}
              onConfirm={() => sendBroadcast(toSend!)}
              onClose={() => setToSend(null)}
            >
              <p className="font-medium text-slate-900">
                {t('funder.broadcastRecipients', 'Parents who will get it: {{count}}', { count: flagged.length })}
              </p>
              <blockquote className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-900">
                {toSend}
              </blockquote>
              <p>
                {t(
                  'funder.broadcastHow',
                  'Each parent gets it by text message, app notification or email, depending on what they’ve set up. It can’t be unsent.'
                )}
              </p>
            </ConfirmDialog>
            {broadcastsQ.error && !broadcastsQ.data && (
              <p role="alert" className="mt-3 text-sm text-rose-700">
                {t('funder.historyFailed', 'Sent messages didn’t load.')}{' '}
                <button className="font-medium underline" onClick={broadcastsQ.reload}>
                  {t('ui.retry', 'Try again')}
                </button>
              </p>
            )}
            {broadcasts.length > 0 && (
              <div className="mt-3 border-t border-slate-100 pt-2">
                <div className="mb-1 text-xs font-medium text-slate-500">{t('funder.broadcastHistory', 'Sent messages')}</div>
                {broadcasts.map((b, i) => (
                  <div key={i} className="mb-1.5 text-sm text-slate-700">
                    <span className="text-slate-500">
                      {t('funder.historyMeta', '{{date}} · went to {{count}}:', { date: formatWeekdayDate(b.at, i18n.language), count: b.recipients })}
                    </span>{' '}
                    {b.body}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  )
}
