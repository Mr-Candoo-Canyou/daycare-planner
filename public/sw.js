/* App-shell service worker (SPEC §7.1, §7.3).
   Caches the app itself (the page, its scripts and styles, the manifest
   and icons) so it opens without a connection. It never touches API
   requests (Supabase's REST, auth, realtime, functions), whether they go
   to another origin or are proxied under this one: those carry families'
   data, which mustn't be kept in the browser's cache after sign-out or
   served from it as if live. Pages say themselves when what they show may
   be out of date (LiveView, src/components/Freshness.tsx).
   v2 (2026-12-25): v1 cached every GET, API answers included; changing the
   name deletes that cache on activation. */
const CACHE = 'idn-shell-v2'
const SHELL = ['/', '/manifest.webmanifest']
const API = /^\/(rest|auth|realtime|functions|storage|graphql)\/v\d+\//

function isShell(req) {
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || API.test(url.pathname)) return false
  return (
    req.mode === 'navigate' ||
    url.pathname.startsWith('/assets/') ||
    SHELL.includes(url.pathname) ||
    /\.(png|svg|ico|webp|woff2?)$/.test(url.pathname)
  )
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)))
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  )
  self.clients.claim()
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  // Anything else goes to the network as if there were no service worker.
  if (req.method !== 'GET' || !isShell(req)) return
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {})
        }
        return res
      })
      // Offline: the cached copy, or the app's page for any route (SPA).
      .catch(() => caches.match(req).then((hit) => hit ?? caches.match('/')))
  )
})
