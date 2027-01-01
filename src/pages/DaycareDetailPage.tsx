import { Link, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { backend, useQuery } from '../backend'
import { AGE_GROUPS } from '../domain/types'
import { Badge, buttonClass, Card, EmptyState, queryFallback, SectionTitle, telHref } from '../components/ui'
import { StatusDot, groupNameWithAges, statusLabel, statusMeaning, waitlistBandLabel } from '../components/Availability'
import { loginFor, useSession } from '../auth'
import { usePageTitle } from '../components/usePageTitle'

// Phone and email open the dialler or mail app; tall enough to tap on a phone.
const contactLink = 'inline-flex items-center text-arctic-700 underline underline-offset-2 hover:text-arctic-800 pointer-coarse:min-h-11'

export function DaycareDetailPage() {
  const { t } = useTranslation()
  const { grant } = useSession()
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
        <Link
          className={`${buttonClass('primary')} mt-4 w-full sm:w-auto`}
          to={grant?.role === 'parent' ? `/apply?daycare=${daycare.id}` : loginFor(`/apply?daycare=${daycare.id}`)}
        >
          {t('daycare.applyTo', 'Apply to {{daycare}}', { daycare: daycare.name })}
        </Link>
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
