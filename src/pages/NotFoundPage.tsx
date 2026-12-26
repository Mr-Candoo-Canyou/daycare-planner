import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { landingFor, useSession } from '../auth'
import { buttonClass, EmptyState } from '../components/ui'
import { usePageTitle } from '../components/usePageTitle'

// An address that isn't a page (copy pass, UX-13): say so, instead of
// quietly showing the directory, and offer the way back.
export function NotFoundPage() {
  const { t } = useTranslation()
  const { grant } = useSession()
  const title = t('notFound.title', 'We couldn’t find that page')
  usePageTitle(title)
  const home = grant ? landingFor(grant) : '/'
  return (
    <div className="mx-auto max-w-3xl">
      <EmptyState
        title={title}
        titleTag="h1"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {home !== '/' && (
              <Link to={home} className={buttonClass('primary')}>
                {t('notFound.home', 'Go to my page')}
              </Link>
            )}
            <Link to="/" className={buttonClass(home !== '/' ? 'secondary' : 'primary')}>
              {t('notFound.directory', 'See all daycares')}
            </Link>
          </div>
        }
      >
        {t('notFound.body', 'The address may be mistyped or out of date.')}
      </EmptyState>
    </div>
  )
}
