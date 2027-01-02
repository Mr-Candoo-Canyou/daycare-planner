import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useSession } from '../../auth'
import { backend, firstRead, useQuery } from '../../backend'
import type { NotificationRecord } from '../../domain/types'
import { Button, EmptyState, ErrorState, Loading, Note, SectionTitle, useToast } from '../../components/ui'
import { formatTime, formatWeekdayDate } from '../../i18n/dates'
import { usePageTitle } from '../../components/usePageTitle'
import { LiveView } from '../../components/Freshness'

// What a notification is about, and where in the app it's dealt with.
// Bodies are the same text as the SMS and email (SPEC §4.2.3), so they
// carry no names; the title and the link make them useful in the app.
// Funder broadcasts are just messages: there's nothing to open.
function about(event: string, t: TFunction): { title: string; to?: string; action?: string } {
  switch (event) {
    case 'offer':
      return { title: t('notifications.offerTitle', 'Spot offered'), to: '/family', action: t('notifications.offerAction', 'See the offer') }
    case 'offer_reminder':
      return { title: t('notifications.reminderTitle', 'Offer closes soon'), to: '/family', action: t('notifications.offerAction', 'See the offer') }
    case 'offer_expired':
      return { title: t('notifications.expiredTitle', 'Offer not answered'), to: '/family', action: t('notifications.familyAction', 'Open My family') }
    // Holding fee year, renewal and grace (§4.2.4, 00033).
    case 'fee_renewal':
      return { title: t('notifications.feeRenewalTitle', 'Holding fee due for renewal'), to: '/family', action: t('notifications.feeAction', 'Renew on My family') }
    case 'fee_due':
      return { title: t('notifications.feeDueTitle', 'Holding fee year ended'), to: '/family', action: t('notifications.feeAction', 'Renew on My family') }
    case 'fee_lapsed':
      return { title: t('notifications.feeLapsedTitle', 'Holding fee not renewed'), to: '/family', action: t('notifications.familyAction', 'Open My family') }
    // A daycare on the list doesn't take the child's new age group (§4.2.7, 00034).
    case 'age_out':
      return { title: t('notifications.ageOutTitle', 'Age group not offered'), to: '/family', action: t('notifications.familyAction', 'Open My family') }
    case 'enrolment':
      return { title: t('notifications.enrolmentTitle', 'Spot accepted'), to: '/family', action: t('notifications.familyAction', 'Open My family') }
    case 'application':
      return { title: t('notifications.applicationTitle', 'Application received'), to: '/family', action: t('notifications.familyAction', 'Open My family') }
    case 'broadcast':
      return { title: t('notifications.broadcastTitle', 'Message about starting a daycare') }
    // For daycare admins (persona review #7).
    case 'daycare_offer_accepted':
      return { title: t('notifications.dcAcceptedTitle', 'Offer accepted'), to: '/waitlist', action: t('notifications.waitlistAction', 'Open your waitlist') }
    case 'daycare_offer_declined':
      return { title: t('notifications.dcDeclinedTitle', 'Offer declined'), to: '/waitlist', action: t('notifications.waitlistAction', 'Open your waitlist') }
    case 'daycare_offer_expired':
      return { title: t('notifications.dcExpiredTitle', 'Offer not answered'), to: '/waitlist', action: t('notifications.waitlistAction', 'Open your waitlist') }
    case 'daycare_new_application':
      return { title: t('notifications.dcNewTitle', 'New on your waitlist'), to: '/waitlist', action: t('notifications.waitlistAction', 'Open your waitlist') }
    default:
      return { title: t('notifications.otherTitle', 'Notification') }
  }
}

function NotificationCard({ n }: { n: NotificationRecord }) {
  const { t, i18n } = useTranslation()
  const { title, to, action } = about(n.event, t)
  const when = t('notifications.when', '{{day}}, {{time}}', { day: formatWeekdayDate(n.at, i18n.language), time: formatTime(n.at, i18n.language) })
  const body = (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          {!n.read && (
            <>
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-arctic-600" />
              <span className="sr-only">{t('notifications.unread', 'New:')}</span>
            </>
          )}
          {title}
        </h2>
        <span className="text-sm text-slate-600">{when}</span>
      </div>
      <p className="mt-1 text-sm text-slate-700">{n.body}</p>
      {to && (
        <span className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-arctic-700">
          {action}
          <span aria-hidden="true">→</span>
        </span>
      )}
    </>
  )
  const box = `block rounded-xl border p-4 shadow-sm ${n.read ? 'border-slate-200 bg-white' : 'border-arctic-600/30 bg-arctic-50'}`
  return (
    <li>
      {to ? (
        <Link to={to} className={`${box} transition-colors hover:border-arctic-600/50 hover:bg-arctic-100/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-arctic-600`}>
          {body}
        </Link>
      ) : (
        <div className={box}>{body}</div>
      )}
    </li>
  )
}

export function NotificationsPage() {
  const { t } = useTranslation()
  const { session, grant } = useSession()
  // Kept on the phone for reading with no connection (SPEC §7.1), shown "As of …".
  const q = useQuery(() => backend.listMyNotifications(), [session?.userId], {
    live: true,
    keep: session ? `notifications:${session.userId}` : undefined,
    prefetched: session ? firstRead.notifications(session.userId) : undefined,
  })
  const toast = useToast()
  usePageTitle(t('notifications.title', 'Notifications'))
  if (!session) return null
  const markRead = async () => {
    try {
      await backend.markNotificationsRead()
    } catch {
      toast.error(t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
    }
  }

  let content
  if (q.error && !q.data) content = <ErrorState onRetry={q.reload} />
  else if (!q.data) content = <Loading />
  else if (q.data.length === 0)
    content = <EmptyState>{t('notifications.empty', 'Nothing yet — offers and reminders will appear here.')}</EmptyState>
  else
    content = (
      <ul className="space-y-2">
        {q.data.map((n) => (
          <NotificationCard key={n.id} n={n} />
        ))}
      </ul>
    )

  return (
    <div className="mx-auto max-w-2xl">
      <div className="flex items-center justify-between gap-2">
        <SectionTitle level={1}>{t('notifications.title', 'Notifications')}</SectionTitle>
        {q.data?.some((n) => !n.read) && (
          <Button variant="ghost" className="-mt-3" onClick={markRead}>
            {t('notifications.markRead', 'Mark all read')}
          </Button>
        )}
      </div>
      <LiveView q={q} changed={t('fresh.notificationsChanged', 'Newer notifications may have arrived since.')}>
        {content}
      </LiveView>
      {/* SPEC §4.2.3: SMS first, then push, then email; every channel for offers and expiring windows. */}
      {grant?.role === 'parent' && (
        <Note className="mt-3">
          {t(
            'notifications.channelPlain',
            'Offers and deadline reminders are also sent by text message (if your mobile number is on file), app notification and email.'
          )}
          {/* The number and the other channels are set there (W-2). Its own line, touch-sized. */}
          <Link to="/account" className="mt-1 flex w-fit items-center font-medium text-arctic-700 underline pointer-coarse:min-h-11">
            {t('notifications.yourDetails', 'Your details')}
          </Link>
        </Note>
      )}
    </div>
  )
}
