import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { landingFor, useSession } from '../auth'
import { backend, firstRead, useQuery } from '../backend'
import type { SessionGrant, SessionInfo } from '../backend/types'
import { Badge, BellIcon, CloseIcon, ConfirmDialog, MenuIcon, useToast } from './ui'

type T = (k: string, d: string, o?: Record<string, unknown>) => string

export function roleLabel(t: T, grant: Pick<SessionGrant, 'role'>): string {
  switch (grant.role) {
    case 'parent':
      return t('role.parent', 'Parent')
    case 'staff':
      return t('role.staff', 'Daycare staff')
    case 'daycare_admin':
      return t('role.daycareAdmin', 'Daycare admin')
    case 'funder':
      return t('role.funder', 'Funder / Government')
    case 'it_admin':
      return t('role.itAdmin', 'IT Administrator')
  }
}

export function grantLabel(t: T, grant: SessionGrant): string {
  return grant.daycareName ? `${roleLabel(t, grant)} — ${grant.daycareName}` : roleLabel(t, grant)
}

interface Destination {
  to: string
  label: string
  end?: boolean
}

// Where each role goes. Shown inline on wide screens and in the menu on phones.
function destinationsFor(t: T, grant: SessionGrant | null): Destination[] {
  const list: Destination[] = [{ to: '/', label: t('nav.directory', 'Directory'), end: true }]
  switch (grant?.role) {
    case 'parent':
      list.push({ to: '/family', label: t('nav.family', 'My family') }, { to: '/apply', label: t('nav.apply', 'Apply') })
      break
    case 'staff':
      list.push({ to: '/waitlist', label: t('nav.waitlist', 'Waitlist') })
      break
    case 'daycare_admin':
      list.push({ to: '/waitlist', label: t('nav.waitlist', 'Waitlist') }, { to: '/policies', label: t('nav.policies', 'Priority rules') })
      break
    case 'funder':
      list.push({ to: '/funder', label: t('nav.funder', 'Dashboard') })
      break
    case 'it_admin':
      list.push({ to: '/it', label: t('nav.itAdmin', 'Administration') })
      break
  }
  return list
}

const headerControl =
  'flex min-h-10 min-w-10 pointer-coarse:min-h-11 pointer-coarse:min-w-11 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white'

export function Layout({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const { session, grant } = useSession()
  const toast = useToast()
  const [confirmReset, setConfirmReset] = useState(false)
  const unreadQ = useQuery(() => (session ? backend.unreadCount() : Promise.resolve(0)), [session?.userId], {
    prefetched: session ? firstRead.unread(session.userId) : undefined,
  })
  const unread = unreadQ.data ?? 0
  const destinations = destinationsFor(t, grant)

  // Sign-out happens once the directory is on screen (the account menu
  // navigates there with { signOut: true }). Signing out first would let a
  // signed-in page see it before the navigation, which React Router runs as
  // a transition, and send them to the sign-in page instead.
  const location = useLocation()
  const navigate = useNavigate()
  const signingOut = (location.state as { signOut?: boolean } | null)?.signOut === true
  useEffect(() => {
    if (!signingOut) return
    navigate(location.pathname, { replace: true, state: null })
    backend.signOut().catch(() => {
      toast.error(t('session.signOutFailed', 'You’re still signed in: that didn’t go through. Check your connection and try again.'))
    })
  }, [signingOut, navigate, location.pathname, toast, t])

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `${headerControl} px-3 text-sm font-medium ${isActive ? 'bg-arctic-900 text-white' : 'text-arctic-50 hover:bg-arctic-600'}`

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main"
        className="sr-only rounded-lg bg-white px-4 py-2 font-medium text-arctic-800 shadow focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[70] print:hidden"
      >
        {t('nav.skip', 'Skip to content')}
      </a>

      {backend.mode === 'local' && (
        <aside aria-label={t('demo.label', 'Demo notice')} className="bg-amber-100 text-amber-950 print:hidden">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 text-sm">
            <p className="py-1.5">{t('demo.bannerShort', 'Demo — all data here is made up.')}</p>
            <button
              className="min-h-8 shrink-0 rounded px-2 font-semibold underline underline-offset-2 hover:bg-amber-200 focus-visible:outline-2 focus-visible:outline-amber-900 pointer-coarse:min-h-11"
              onClick={() => setConfirmReset(true)}
            >
              {t('demo.resetShort', 'Reset')}
            </button>
          </div>
        </aside>
      )}

      <header className="sticky top-0 z-30 bg-arctic-700 text-white shadow-sm print:hidden">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-1 px-4 md:gap-4">
          <Link
            to="/"
            className="mr-auto flex min-h-10 min-w-0 items-center gap-2 rounded-lg pr-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-coarse:min-h-11 md:mr-0"
          >
            <span aria-hidden="true" className="text-xl">
              ❄️
            </span>
            <span className="truncate font-semibold">{t('app.name', 'Iqaluit Daycare Network')}</span>
          </Link>

          <nav aria-label={t('nav.main', 'Main')} className="hidden flex-1 items-center gap-1 md:flex">
            {destinations.map((d) => (
              <NavLink key={d.to} to={d.to} end={d.end} className={navClass}>
                {d.label}
              </NavLink>
            ))}
          </nav>

          {session ? (
            <>
              {/* Parents and daycare admins get notifications (admins since 2026-12-25). */}
              {(grant?.role === 'parent' || grant?.role === 'daycare_admin') && (
                <Link
                  to="/notifications"
                  className={`${headerControl} relative text-arctic-50 hover:bg-arctic-600`}
                  aria-label={
                    unread > 0
                      ? t('nav.notificationsUnread', 'Notifications, {{count}} unread', { count: unread })
                      : t('nav.notifications', 'Notifications')
                  }
                >
                  <BellIcon />
                  {unread > 0 && (
                    <span aria-hidden="true" className="absolute right-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-xs font-bold text-white ring-2 ring-arctic-700">
                      {unread}
                    </span>
                  )}
                </Link>
              )}
              <AccountMenu session={session} grant={grant} destinations={destinations} unread={unread} />
            </>
          ) : (
            <Link
              to="/login"
              className="flex min-h-10 items-center rounded-lg bg-white px-4 text-sm font-medium text-arctic-800 hover:bg-arctic-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-coarse:min-h-11"
            >
              {t('session.signIn', 'Sign in')}
            </Link>
          )}
        </div>
      </header>

      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 outline-none sm:py-6">
        {children}
      </main>
      <footer className="mx-auto max-w-6xl px-4 pb-8 pt-4 text-center text-xs text-slate-500 print:hidden">
        {t('app.footer', 'Iqaluit Daycare Network — community childcare enrollment for Iqaluit, Nunavut.')}
      </footer>

      <ConfirmDialog
        open={confirmReset}
        title={t('demo.resetTitle', 'Start the demo over?')}
        confirmLabel={t('demo.resetConfirm', 'Reset demo')}
        tone="danger"
        onConfirm={() => {
          backend.resetDemo()
          toast.success(t('demo.resetDone', 'Demo reset. Everything is back to the starting sample data.'))
        }}
        onClose={() => setConfirmReset(false)}
      >
        <p>
          {t(
            'demo.resetBody',
            'Everything changed in this browser (applications, offers, notes and settings) goes back to the starting sample data, and you’ll be signed out.'
          )}
        </p>
      </ConfirmDialog>
    </div>
  )
}

// The account button opens one panel: who you're signed in as, the role's
// destinations (phones only, since wide screens show them in the header),
// role switching and sign-out. On phones it spans the screen under the
// header, so it can't be clipped; on wide screens it drops down on the right.
function AccountMenu({
  session,
  grant,
  destinations,
  unread,
}: {
  session: SessionInfo
  grant: SessionGrant | null
  destinations: Destination[]
  unread: number
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const { switchGrant } = useSession()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)

  // Any navigation closes the menu.
  useEffect(() => setOpen(false), [location.pathname])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const item =
    'flex w-full items-center gap-2 rounded-lg px-3 text-left text-base md:text-sm min-h-11 pointer-coarse:min-h-12 focus-visible:outline-2 focus-visible:outline-arctic-600'
  const navItem = ({ isActive }: { isActive: boolean }) =>
    `${item} ${isActive ? 'bg-arctic-50 font-semibold text-arctic-800' : 'text-slate-800 hover:bg-slate-50'}`

  return (
    // Static on phones, so the panel positions against the full-width header.
    <div className="md:relative">
      <button
        ref={button}
        className={`${headerControl} gap-2 text-white hover:bg-arctic-600 md:bg-arctic-800 md:px-3 md:hover:bg-arctic-900`}
        aria-expanded={open}
        aria-controls="account-menu"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <CloseIcon className="size-6 md:hidden" /> : <MenuIcon className="size-6 md:hidden" />}
        <span className="sr-only md:hidden">{t('nav.menu', 'Menu')}</span>
        <span className="hidden max-w-48 truncate text-sm md:inline">{session.name}</span>
        {grant && (
          <span className="hidden lg:inline-flex">
            <Badge tone="arctic">{roleLabel(t, grant)}</Badge>
          </span>
        )}
      </button>

      {open && (
        <>
          {/* Below the header (z-30): dims the page on phones; on wide screens it's invisible and just closes the menu. */}
          {createPortal(<div className="fixed inset-0 z-20 bg-slate-900/40 md:bg-transparent" onClick={() => setOpen(false)} />, document.body)}
          <div
            id="account-menu"
            className="absolute inset-x-0 top-full max-h-[calc(100dvh-3.5rem)] overflow-y-auto border-t border-slate-200 bg-white p-2 text-slate-900 shadow-lg md:inset-x-auto md:right-0 md:mt-2 md:w-72 md:rounded-xl md:border"
          >
            <div className="px-3 pb-2 pt-1">
              <div className="text-sm text-slate-600">{t('session.signedInAs', 'Signed in as')}</div>
              <div className="font-semibold">{session.name}</div>
              {grant && <div className="text-sm text-slate-600">{grantLabel(t, grant)}</div>}
            </div>

            <nav aria-label={t('nav.main', 'Main')} className="border-t border-slate-100 py-1 md:hidden">
              {destinations.map((d) => (
                <NavLink key={d.to} to={d.to} end={d.end} className={navItem} onClick={() => setOpen(false)}>
                  {d.label}
                </NavLink>
              ))}
              {(grant?.role === 'parent' || grant?.role === 'daycare_admin') && (
                <NavLink to="/notifications" className={navItem} onClick={() => setOpen(false)}>
                  {t('nav.notifications', 'Notifications')}
                  {unread > 0 && (
                    <span className="ml-auto rounded-full bg-rose-100 px-2 text-sm font-semibold text-rose-800">
                      {t('nav.unreadCount', '{{count}} new', { count: unread })}
                    </span>
                  )}
                </NavLink>
              )}
            </nav>

            {session.grants.length > 1 && (
              <div className="border-t border-slate-100 py-1">
                <div className="px-3 pb-1 pt-2 text-sm font-medium text-slate-600">{t('session.switchTo', 'Use the app as')}</div>
                {session.grants.map((g, i) => {
                  const current = i === session.grantIndex
                  return (
                    <button
                      key={i}
                      aria-current={current ? 'true' : undefined}
                      className={`${item} ${current ? 'bg-arctic-50 font-semibold text-arctic-800' : 'text-slate-800 hover:bg-slate-50'}`}
                      onClick={async () => {
                        setOpen(false)
                        if (current) return
                        try {
                          await switchGrant(i)
                        } catch {
                          toast.error(t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
                          return
                        }
                        // Replace: the page has already moved there on its own once
                        // the grant switched, so a push would leave a dead Back step.
                        navigate(landingFor(g), { replace: true })
                        toast.info(t('session.switched', 'You’re now using the app as {{role}}.', { role: grantLabel(t, g) }))
                      }}
                    >
                      <span className="flex-1">{grantLabel(t, g)}</span>
                      {current && <span className="text-sm font-normal text-slate-600">{t('session.current', 'Current')}</span>}
                    </button>
                  )
                })}
              </div>
            )}

            <div className="border-t border-slate-100 pt-1">
              {/* The mobile number texts go to, and channels (W-2). */}
              <NavLink to="/account" className={navItem} onClick={() => setOpen(false)}>
                {t('nav.account', 'Your details')}
              </NavLink>
              <button
                className={`${item} text-slate-800 hover:bg-slate-50`}
                onClick={() => {
                  setOpen(false)
                  // To the directory first; Layout signs out once it's there.
                  navigate('/', { state: { signOut: true } })
                }}
              >
                {t('session.signOut', 'Sign out')}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
