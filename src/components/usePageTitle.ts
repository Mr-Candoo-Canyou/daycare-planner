import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

// The browser tab and history name the page ("My family · Iqaluit Daycare
// Network"), so a tab, bookmark or screen reader announcement says where
// you are. Pass undefined while the page's own name is still loading.
export function usePageTitle(title: string | undefined) {
  const { t } = useTranslation()
  const app = t('app.name', 'Iqaluit Daycare Network')
  useEffect(() => {
    document.title = title ? `${title} · ${app}` : app
  }, [title, app])
}
