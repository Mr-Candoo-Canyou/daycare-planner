import { Link, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { backend, useQuery } from '../backend'
import { AGE_GROUPS } from '../domain/types'
import { Badge, Button, buttonClass, Card, EmptyState, queryFallback, SectionTitle, telHref, useToast } from '../components/ui'
import { StatusDot, groupNameWithAges, statusLabel, statusMeaning, waitlistBandLabel } from '../components/Availability'
import { loginFor, useSession } from '../auth'
import { usePageTitle } from '../components/usePageTitle'
import { grantLabel } from '../components/Layout'

// Phone and email open the dialler or mail app; tall enough to tap on a phone.
const contactLink = 'inline-flex items-center text-arctic-700 underline underline-offset-2 hover:text-arctic-800 pointer-coarse:min-h-11'

export function DaycareDetailPage() {
  const { t } = useTranslation()
  const { grant, session, switchGrant } = useSession()
  const navigate = useNavigate()
  const toast = useToast()
  const { id } = useParams()
  const daycares = useQuery(() => backend.listDaycares())
  const daycare = (daycares.data ?? []).find((d) => d.id === id)
  usePageTitle(daycare?.name ?? (daycares.data ? t('daycare.notFoundTitle', 'We couldn’t find that daycare') : undefined))
  const wait = queryFallback(daycares)
  if (wait) return wait
  const notListed = <span className="text-slate-500">{t('daycare.notListed', 'Not listed yet')}</span>
  if (!daycare)
    return (
      <div className="mx-auto max-w-3xl">
        <EmptyState
          titleTag="h1"
          title={t('daycare.notFoundTitle', 'We couldn’t find that daycare')}
          action={
            <Link to="/" className={buttonClass('secondary')}>
              {t('daycare.notFoundBack', 'See all daycares')}
            </Link>
          }
        >
          {t('daycare.notFoundBody', 'The link may be out of date. Every participating daycare is in the directory.')}
        </EmptyState>
      </div>
    )

  return (
    <div className="mx-auto max-w-3xl">
      <Link to="/" className="inline-flex items-center text-sm text-arctic-600 hover:underline pointer-coarse:min-h-11">
        ← {t('daycare.backToDirectory', 'Back to directory')}
      </Link>
      <Card className="mt-3">
        <div className="flex items-center gap-4">
          <span className="text-5xl">{daycare.photoEmoji}</span>
          <div>
            <h1 className="text-xl font-bold text-arctic-800">{daycare.name}</h1>
            <div className="text-sm text-slate-500">{daycare.address}</div>
          </div>
        </div>
        {/* Near the top, where a phone shows it without scrolling (UX-5, persona review #9).
            Every daycare always accepts applications; a full one takes them onto its waitlist.
            Starts the application with this daycare as first choice, through sign-in if needed (UX-7). */}
        {(() => {
          const to = `/apply?daycare=${daycare.id}`
          const label = t('daycare.applyTo', 'Apply to {{daycare}}', { daycare: daycare.name })
          // Signed in with another role in use: applying is a parent's (§7.5).
          // With a parent role too, switch to it on the way; without one, say
          // so rather than send them to sign in while signed in (2027-01-01).
          if (session && grant && grant.role !== 'parent') {
            const parentIndex = session.grants.findIndex((g) => g.role === 'parent')
            if (parentIndex === -1)
              return (
                <p className="mt-4 text-sm text-slate-700">
                  {t('daycare.applyParentsOnly', 'Applications are made from a parent account. You’re signed in as {{role}}.', { role: grantLabel(t, grant) })}
                </p>
              )
            return (
              <Button
                className="mt-4 w-full sm:w-auto"
                onClick={async () => {
                  try {
                    await switchGrant(parentIndex)
                  } catch {
                    toast.error(t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
                    return
                  }
                  toast.info(t('daycare.switchedToParent', 'You’re now using the app as a parent.'))
                  navigate(to)
                }}
              >
                {t('daycare.applyAsParent', 'Apply to {{daycare}} as a parent', { daycare: daycare.name })}
              </Button>
            )
          }
          return (
            <Link className={`${buttonClass('primary')} mt-4 w-full sm:w-auto`} to={grant?.role === 'parent' ? to : loginFor(to)}>
              {label}
            </Link>
          )
        })()}
        {/* "Unified application" was our word, not a parent's (W-7). */}
        <p className="mt-2 text-sm text-slate-600">{t('daycare.applyOnce', 'One free application covers every daycare you choose.')}</p>
        <p className="mt-4 text-sm text-slate-700">{daycare.description}</p>
        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-medium text-slate-500">{t('daycare.hours', 'Hours')}</dt>
            <dd>{daycare.hours || notListed}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-500">{t('daycare.fees', 'Fees & subsidies')}</dt>
            <dd>{daycare.fees || notListed}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-500">{t('daycare.contact', 'Contact')}</dt>
            <dd className="flex flex-wrap gap-x-4">
              {daycare.phone && (
                <a className={contactLink} href={telHref(daycare.phone)}>
                  {daycare.phone}
                </a>
              )}
              {daycare.email && (
                <a className={`${contactLink} break-all`} href={`mailto:${daycare.email}`}>
                  {daycare.email}
                </a>
              )}
              {!daycare.phone && !daycare.email && notListed}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-slate-500">{t('daycare.languages', 'Languages & cultural programming')}</dt>
            <dd className="flex flex-wrap gap-1 pt-1">
              {daycare.languages.map((l) => (
                <Badge key={l} tone="blue">
                  {l}
                </Badge>
              ))}
            </dd>
          </div>
        </dl>
      </Card>

      <div className="mt-4">
        <SectionTitle>{t('daycare.availabilityTitle', 'Availability by age group')}</SectionTitle>
        <Card>
          <ul className="divide-y divide-slate-100">
            {AGE_GROUPS.map((g) => (
              <li key={g} className="flex items-center justify-between gap-3 py-2.5 first:pt-0">
                <div>
                  <div className="font-medium text-slate-800">{groupNameWithAges(t, g)}</div>
                  {daycare.capacity[g] > 0 && (
                    <div className="text-sm text-slate-500">
                      {t('daycare.licensedFor', 'Licensed for {{count}} children', { count: daycare.capacity[g] })}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2 font-semibold text-arctic-800">
                  <StatusDot status={daycare.availability[g]} />
                  {statusLabel(t, daycare.availability[g])}
                </div>
              </li>
            ))}
          </ul>
          {/* Explain each status shown here once, in a fixed order. */}
          <div className="space-y-1 border-t border-slate-100 pt-3 text-sm text-slate-600">
            {(['open', 'waitlist', 'not_offered'] as const)
              .filter((s) => AGE_GROUPS.some((g) => daycare.availability[g] === s))
              .map((s) => (
                <p key={s}>
                  <span className="font-medium text-slate-800">{statusLabel(t, s)}:</span> {statusMeaning(t, s)}
                </p>
              ))}
          </div>
        </Card>
        <p className="mt-2 text-sm text-slate-600">
          {t('daycare.waitlistBand', 'Waitlist: {{band}}.', { band: waitlistBandLabel(t, daycare.waitlistBand) })}{' '}
          {t('daycare.waitlistBandWhy', 'Shown as a range so no family can be picked out.')}
        </p>
      </div>

    </div>
  )
}
