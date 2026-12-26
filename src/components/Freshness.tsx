import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { backend, type Query } from '../backend'
import { formatTime, formatWeekdayDate, iqaluitStamp } from '../i18n/dates'
import { freshness } from './freshnessRule'
import { Button, Note } from './ui'

// Whether the data on screen is live. Countdowns read it, so a copy that
// may be out of date never shows "2 days left" as if it were current
// (SPEC §7.3).
const LiveContext = createContext(true)
export function useLive(): boolean {
  return useContext(LiveContext)
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs)
    return () => window.clearInterval(timer)
  }, [everyMs])
  return now
}

/**
 * Wraps a live view (waitlist positions, offers, notifications). While the
 * data may be out of date, it says so above the content, with the time it
 * was last brought up to date and a way to try again, and tells countdowns
 * inside not to run. The demo keeps its data in the browser, so it is
 * always live there.
 */
export function LiveView({ q, changed, children }: { q: Query<unknown>; changed: string; children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const online = useOnline()
  const now = useNow(10_000)
  const state = backend.mode === 'local' || q.data === undefined ? 'live' : freshness(q, now, online)
  const live = state === 'live'
  let note: ReactNode = null
  if (!live && q.syncedAt !== null) {
    const at = new Date(q.syncedAt).toISOString()
    const sameDay = iqaluitStamp(at).slice(0, 10) === iqaluitStamp(new Date(now).toISOString()).slice(0, 10)
    const when = sameDay
      ? formatTime(at, lang)
      : t('fresh.when', '{{day}}, {{time}}', { day: formatWeekdayDate(at, lang), time: formatTime(at, lang) })
    // The time ends in "a.m."/"p.m.", so the sentence goes on after a dash.
    const why =
      state === 'offline'
        ? t('fresh.offlineAfterDash', 'you’re offline.')
        : state === 'failed'
          ? t('fresh.failedAfterDash', 'it couldn’t be brought up to date.')
          : t('fresh.oldAfterDash', 'bringing it up to date…')
    note = (
      <Note tone="warning" className="mb-4">
        <p>
          <span className="font-medium">{t('fresh.asOf', 'As of {{when}}', { when })}</span> — {why} {changed}
        </p>
        {/* Also while it's being brought up to date: a stuck request can be retried. */}
        <div className="mt-2">
          <Button variant="secondary" onClick={q.reload}>
            {t('fresh.retry', 'Try again')}
          </Button>
        </div>
      </Note>
    )
  }
  return (
    <LiveContext.Provider value={live}>
      {/* A status region that's always there, so the change is announced. */}
      <div role="status">{note}</div>
      {children}
    </LiveContext.Provider>
  )
}
