import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Layout } from './components/Layout'
import { landingFor, loginFor, useSession } from './auth'
import { ErrorState, Loading } from './components/ui'
import type { Role } from './domain/types'
import { DirectoryPage } from './pages/DirectoryPage'
import { DaycareDetailPage } from './pages/DaycareDetailPage'
import { LoginPage } from './pages/LoginPage'
import { FamilyPage } from './pages/parent/FamilyPage'
import { ApplyPage } from './pages/parent/ApplyPage'
import { NotificationsPage } from './pages/parent/NotificationsPage'
import { WaitlistPage } from './pages/daycare/WaitlistPage'
import { PoliciesPage } from './pages/daycare/PoliciesPage'
import { FunderPage } from './pages/funder/FunderPage'
import { ItAdminPage } from './pages/it/ItAdminPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { AccountPage } from './pages/AccountPage'
import { PageErrorBoundary } from './components/PageErrorBoundary'

function RequireRole({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { grant, loading, error, reload } = useSession()
  const location = useLocation()
  // Session resolution is async now — don't redirect while it loads.
  if (loading) return <Loading />
  // Couldn't tell who's signed in (a dropped connection, say): offer a
  // retry rather than treat it as signed out (UX-6).
  if (!grant && error) return <ErrorState onRetry={reload} />
  // Signed out: sign in, then come straight back here (UX-7).
  if (!grant) return <Navigate to={loginFor(location.pathname + location.search)} replace />
  // Signed-in users on a page their active grant can't see are sent to that
  // grant's home, not /login — this also settles the race when a dual-role
  // account switches context while viewing a role-restricted page.
  if (!grant || !roles.includes(grant.role)) return <Navigate to={landingFor(grant)} replace />
  return <>{children}</>
}

export default function App() {
  return (
    <Layout>
      <PageErrorBoundary>
      <Routes>
        <Route path="/" element={<DirectoryPage />} />
        <Route path="/daycare/:id" element={<DaycareDetailPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/family"
          element={
            <RequireRole roles={['parent']}>
              <FamilyPage />
            </RequireRole>
          }
        />
        <Route
          path="/apply"
          element={
            <RequireRole roles={['parent']}>
              <ApplyPage />
            </RequireRole>
          }
        />
        <Route
          path="/notifications"
          element={
            <RequireRole roles={['parent', 'daycare_admin']}>
              <NotificationsPage />
            </RequireRole>
          }
        />
        {/* Your details (W-2): every signed-in account. */}
        <Route
          path="/account"
          element={
            <RequireRole roles={['parent', 'staff', 'daycare_admin', 'funder', 'it_admin']}>
              <AccountPage />
            </RequireRole>
          }
        />
        <Route
          path="/waitlist"
          element={
            <RequireRole roles={['staff', 'daycare_admin']}>
              <WaitlistPage />
            </RequireRole>
          }
        />
        <Route
          path="/policies"
          element={
            <RequireRole roles={['daycare_admin']}>
              <PoliciesPage />
            </RequireRole>
          }
        />
        <Route
          path="/funder"
          element={
            <RequireRole roles={['funder']}>
              <FunderPage />
            </RequireRole>
          }
        />
        <Route
          path="/it"
          element={
            <RequireRole roles={['it_admin']}>
              <ItAdminPage />
            </RequireRole>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      </PageErrorBoundary>
    </Layout>
  )
}
