import { Component, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Button, EmptyState } from './ui'

// A page that throws while rendering used to blank the whole app, header
// and all, with no way on (review of 2027-01-01: an old offline copy did
// it). Now only the page is replaced, with a way to try again; moving to
// another page starts fresh.
class Boundary extends Component<{ children: ReactNode; fallback: (retry: () => void) => ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: unknown) {
    console.error('page failed to render', error)
  }
  render() {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children
  }
}

export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  return (
    <Boundary
      key={pathname}
      fallback={(retry) => (
        <EmptyState
          titleTag="h1"
          title={t('ui.pageFailedTitle', 'This page didn’t load properly')}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => window.location.reload()}>{t('ui.reload', 'Reload')}</Button>
              <Button variant="secondary" onClick={retry}>
                {t('ui.retryPage', 'Try again')}
              </Button>
            </div>
          }
        >
          {t('ui.pageFailed', 'Something on it couldn’t be shown. Reloading usually fixes it.')}
        </EmptyState>
      )}
    >
      {children}
    </Boundary>
  )
}
