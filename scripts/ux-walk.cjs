// UX walkthrough used for docs/UX-AUDIT.md.
//
// Visits each role's main flows in demo mode at phone (390 px) and desktop
// (1280 px) widths, saves full-page screenshots, records layout metrics per
// screen (tap targets under 44 px, horizontal overflow, text under 13 px,
// header height), and times the public directory's first load under two
// throttling profiles.
//
// Usage (needs Playwright with Chromium available; not a project dependency):
//   npm run build && npx vite preview --port 4173 &
//   node scripts/ux-walk.cjs /tmp/ux-shots
//
// Options via env: BASE (default http://localhost:4173), VPS=phone,desktop,
// PERF=0 to skip the load timing.
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')

const BASE = process.env.BASE || 'http://localhost:4173'
const OUT = process.argv[2] || 'ux-shots'
fs.mkdirSync(OUT, { recursive: true })

const VIEWPORTS = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
}

const results = []
const consoleErrors = []

function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth
    const doc = document.documentElement
    const visible = (el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }
    const targets = [...document.querySelectorAll('a[href], button, input, select, textarea')].filter(visible)
    const small = []
    for (const el of targets) {
      // A control inside a label is tapped via the label.
      const hit = el.tagName === 'INPUT' && el.closest('label') ? el.closest('label') : el
      const r = hit.getBoundingClientRect()
      if (r.height < 44 || r.width < 44) {
        small.push({
          tag: el.tagName.toLowerCase() + (el.type ? `[${el.type}]` : ''),
          text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40),
          w: Math.round(r.width),
          h: Math.round(r.height),
        })
      }
    }
    let tinyText = 0
    for (const el of document.querySelectorAll('body *')) {
      if (!visible(el)) continue
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      if (own && parseFloat(getComputedStyle(el).fontSize) < 13) tinyText++
    }
    const header = document.querySelector('header')
    const main = document.querySelector('main')
    return {
      overflowX: doc.scrollWidth - doc.clientWidth,
      pageHeight: doc.scrollHeight,
      headerH: header ? Math.round(header.getBoundingClientRect().height) : 0,
      contentTop: main ? Math.round(main.getBoundingClientRect().top + window.scrollY) : 0,
      targets: targets.length,
      smallTargets: small.length,
      smallSamples: small.slice(0, 12),
      tinyText,
      offRight: [...document.querySelectorAll('main *')].filter((el) => visible(el) && el.getBoundingClientRect().right > vw + 1).length,
      // The account menu, when open, must sit fully on screen.
      menuClipped: [...document.querySelectorAll('#account-menu *')].filter((el) => {
        const r = el.getBoundingClientRect()
        return visible(el) && (r.left < -1 || r.right > vw + 1)
      }).length,
    }
  })
}

// Chromium drops touch emulation, and with it `(pointer: coarse)`, while
// Playwright takes a fullPage screenshot, so phone pages would be measured
// and pictured with desktop-sized controls. On phones: measure first, then
// capture the whole page by stretching the viewport, and switch touch back on.
async function keepTouch(page) {
  if (!page._idnCdp) page._idnCdp = await page.context().newCDPSession(page)
  await page._idnCdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
}

async function fullShot(page, vp, file) {
  const overlay = await page.$('[role="dialog"], [role="alertdialog"], #account-menu')
  if (vp !== 'phone') return page.screenshot({ path: file, fullPage: true })
  // With a dialog or the menu open, the screen as the person sees it.
  if (overlay) return page.screenshot({ path: file })
  const size = page.viewportSize()
  const height = await page.evaluate(() => document.documentElement.scrollHeight)
  await page.setViewportSize({ width: size.width, height: Math.max(height, size.height) })
  await keepTouch(page)
  await page.waitForTimeout(100)
  await page.screenshot({ path: file })
  await page.setViewportSize(size)
  await keepTouch(page)
}

async function shot(page, vp, name, note = '') {
  await page.waitForTimeout(250)
  const file = `${vp}-${name}.png`
  const m = await measure(page)
  await fullShot(page, vp, path.join(OUT, file))
  results.push({ vp, name, url: page.url().replace(BASE, ''), note, file, ...m })
  console.log(`[${vp}] ${name.padEnd(30)} small ${m.smallTargets}/${m.targets}  overflowX ${m.overflowX}  contentTop ${m.contentTop}${m.menuClipped ? `  menuClipped ${m.menuClipped}` : ''}`)
}

async function tryStep(vp, name, fn) {
  try {
    await fn()
  } catch (e) {
    const msg = e.message.split('\n')[0]
    results.push({ vp, name, note: `FAILED: ${msg}` })
    console.log(`[${vp}] ${name}: FAILED — ${msg}`)
  }
}

async function persona(browser, vp, fn) {
  const ctx = await browser.newContext({ ...VIEWPORTS[vp], serviceWorkers: 'block' })
  const page = await ctx.newPage()
  page.on('console', (msg) => msg.type() === 'error' && consoleErrors.push(`[${vp}] ${page.url()}: ${msg.text()}`))
  page.on('pageerror', (e) => consoleErrors.push(`[${vp}] ${page.url()}: ${e.message}`))
  page.on('dialog', async (d) => {
    results.push({ vp, name: 'native-dialog', url: page.url().replace(BASE, ''), note: `${d.type()}: ${d.message()}` })
    await d.accept()
  })
  try {
    await fn(page)
  } catch (e) {
    results.push({ vp, name: 'PERSONA-ERROR', note: e.message.split('\n')[0] })
    console.log(`[${vp}] persona failed: ${e.message.split('\n')[0]}`)
  }
  await ctx.close()
}

async function signIn(page, name) {
  await page.goto(`${BASE}/login`)
  await page.getByRole('button', { name: new RegExp(name) }).click()
  await page.waitForURL((u) => !u.pathname.startsWith('/login'))
  await page.waitForLoadState('networkidle')
}

async function walk(browser, vp) {
  // Visitor
  await persona(browser, vp, async (page) => {
    await page.goto(BASE + '/')
    await page.waitForSelector('a[href^="/daycare/"]')
    await page.screenshot({ path: path.join(OUT, `${vp}-01-directory-first-screen.png`) })
    await shot(page, vp, '01-directory')
    await page.click('a[href="/daycare/dc_aakuluk"]')
    await page.waitForSelector('h1')
    await shot(page, vp, '02-daycare-detail')
    await page.goto(BASE + '/daycare/dc_nanuq')
    await page.waitForSelector('h1')
    await shot(page, vp, '03-daycare-detail-nanuq', 'Full toddler/preschool rooms, no infant room')
    await page.goto(BASE + '/daycare/dc_aakuluk')
    // A link since 2026-12-25; sign-in carries ?next= back to the application.
    await page.getByRole('link', { name: /^Apply to / }).click()
    await page.waitForURL((u) => u.pathname === '/login')
    await shot(page, vp, '04-login-from-apply', 'Signed-out visitor tapped Apply')
    await page.goto(BASE + '/daycare/does-not-exist')
    await page.waitForTimeout(400)
    await shot(page, vp, '05-daycare-not-found')
    await page.goto(BASE + '/no-such-page')
    await page.waitForTimeout(400)
    await shot(page, vp, '05a-page-not-found')
    await page.getByRole('button', { name: /^Reset$/ }).click()
    await page.waitForSelector('[role="alertdialog"]')
    await shot(page, vp, '06-demo-reset-confirm')
    await page.getByRole('button', { name: 'Cancel' }).click()
  })

  // Signing in from a daycare's Apply button lands on the application with that daycare first (2026-12-25)
  await persona(browser, vp, async (page) => {
    await page.goto(BASE + '/daycare/dc_tundra')
    await page.getByRole('link', { name: /^Apply to / }).click()
    await page.getByRole('button', { name: /Leah Qanatsiaq/ }).click()
    await page.waitForURL('**/apply?daycare=dc_tundra')
    await page.waitForSelector('main h2')
    await shot(page, vp, '04a-apply-from-daycare')
  })

  // Parent with an open offer: apply, then accept with the holding fee
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Leah Qanatsiaq')
    await shot(page, vp, '10-parent-family')
    await page.locator('header button[aria-controls="account-menu"]').click()
    await shot(page, vp, '10b-parent-menu')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /Accept…/ }).click()
    await page.waitForSelector('[role="dialog"]')
    await shot(page, vp, '11-parent-offer-modal')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.goto(BASE + '/notifications')
    await page.waitForTimeout(300)
    await shot(page, vp, '12-parent-notifications')
    // Your details (W-2, 2027-01-01): the mobile number and channels.
    await page.goto(BASE + '/account')
    await page.getByRole('textbox', { name: 'Mobile number' }).waitFor()
    await shot(page, vp, '12a-parent-details')
    await page.goto(BASE + '/apply')
    await page.waitForSelector('main h2')
    await shot(page, vp, '13-parent-apply-empty')
    await page.getByRole('button', { name: /Submit application/ }).click()
    await shot(page, vp, '14-parent-apply-validation', 'Submitted an empty form')
    // Leah's children already applying come first as choices (W-3, 2027-01-01).
    await page.locator('main input:not([type=radio])').nth(0).fill('Test Child')
    await page.locator('main input[type=date]').nth(0).fill('2025-06-01')
    await page.locator('main input[type=date]').nth(1).fill('2027-01-05')
    await page.getByRole('button', { name: /Tundra Buds/ }).click()
    await page.getByRole('button', { name: /Aakuluk/ }).click()
    await shot(page, vp, '15-parent-apply-filled')
    await page.getByRole('button', { name: /Submit application/ }).click()
    await page.waitForURL('**/family')
    await shot(page, vp, '16-parent-family-after-apply')
    await page.getByRole('button', { name: /Accept…/ }).click()
    await page.getByRole('button', { name: /Accept & pay|Accept spot/ }).click()
    // Since 2026-12-25 the dialog stays open to say what happens next.
    await page.getByRole('button', { name: 'Done' }).waitFor()
    await shot(page, vp, '17a-parent-accept-done')
    await page.getByRole('button', { name: 'Done' }).click()
    await page.waitForSelector('[role="dialog"]', { state: 'detached' })
    await shot(page, vp, '17-parent-family-after-accept')
  })

  // Parent declining (asks first since 2026-12-16)
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Leah Qanatsiaq')
    await page.getByRole('button', { name: /^Decline$/ }).click()
    await page.waitForSelector('[role="alertdialog"]')
    await shot(page, vp, '18a-parent-decline-confirm')
    await page.getByRole('button', { name: 'Decline and leave the list' }).click()
    await page.waitForSelector('[role="alertdialog"]', { state: 'detached' })
    await shot(page, vp, '18-parent-after-decline')
  })

  // Parent sharing contact details with funders, then leaving her only list
  // (under "Manage…" since 2026-12-25; with one list there's no separate
  // "withdraw everywhere", and leaving it closes the application)
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Dora Angutialuk')
    await shot(page, vp, '19-parent-dora-family')
    await page.getByRole('button', { name: /willing to help/ }).click()
    await page.waitForSelector('[role="alertdialog"]')
    await shot(page, vp, '19a-parent-outreach-confirm')
    await page.getByRole('button', { name: 'Not now' }).click()
    await page.getByRole('button', { name: 'Manage…' }).click()
    await page.waitForSelector('[role="dialog"]')
    await shot(page, vp, '20b-parent-manage-sheet')
    await page.getByRole('button', { name: /^Leave Aakuluk Daycare’s waitlist/ }).click()
    await page.waitForSelector('[role="alertdialog"]')
    await shot(page, vp, '20a-parent-withdraw-confirm', 'Leaving her last list')
    await page.getByRole('button', { name: 'Leave the waitlist' }).click()
    await page.waitForSelector('[role="alertdialog"]', { state: 'detached' })
    await shot(page, vp, '20-parent-after-withdraw')
    // Persona review #4 (2026-12-25): apply again, reusing the child's record.
    await tryStep(vp, '20c-parent-apply-again', async () => {
      await page.getByRole('link', { name: /^Apply again for / }).click({ timeout: 4000 })
      await page.getByText('Who is this application for?').waitFor()
      await shot(page, vp, '20c-parent-apply-again')
    })
  })

  // Re-ranking an open application (persona review #4, 2026-12-25)
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Leah Qanatsiaq')
    await page.getByRole('button', { name: 'Manage…' }).last().click()
    await page.getByRole('button', { name: /^Change your ranking/ }).click()
    await page.getByText('Your ranking decides').waitFor()
    await shot(page, vp, '20d-parent-rerank')
  })

  // Parent with a place a daycare marked ineligible: shown as inactive there (2026-12-25)
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Pitseolak Alainga')
    await page.getByText('Inactive', { exact: true }).waitFor({ timeout: 4000 })
    await shot(page, vp, '21-parent-inactive-place')
  })

  // Dual role: parent + staff
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Siula Ipeelie')
    await page.locator('header button[aria-controls="account-menu"]').click()
    await shot(page, vp, '25-dual-role-menu')
    await tryStep(vp, '26-staff-waitlist-aakuluk', async () => {
      await page.getByRole('button', { name: /Daycare staff — Aakuluk/ }).click({ timeout: 4000 })
      await page.waitForURL('**/waitlist')
      await shot(page, vp, '26-staff-waitlist-aakuluk')
    })
  })

  // Daycare admin
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Rhoda Nauyuq')
    await shot(page, vp, '30-admin-waitlist')
    // One button per age group since 2026-12-25; take the first with a spot.
    const offer = page.getByRole('button', { name: /^Offer an? (infant|toddler|preschool) spot$/, disabled: false }).first()
    if (await offer.count()) {
      await offer.click()
      await page.waitForSelector('[role="alertdialog"]')
      await shot(page, vp, '31a-admin-offer-confirm')
      await page.getByRole('button', { name: /^Offer the spot to / }).click()
      await page.waitForSelector('[role="alertdialog"]', { state: 'detached' })
      await shot(page, vp, '31-admin-after-offer')
    }
    // Each child's actions are in a "⋯" sheet (phones since 2026-12-22, the
    // table too since 2027-01-01); the 4th row is last in its tier, so the
    // sheet shows a disabled "Move down" and why.
    const openRowActions = async () => {
      await page.getByRole('button', { name: /^Actions for / }).nth(3).click({ timeout: 4000 })
      await page.waitForSelector('[role="dialog"]')
    }
    await tryStep(vp, '30a-admin-waitlist-filtered', async () => {
      // Only the children who need an infant spot (W-8).
      await page.getByRole('button', { name: /^Infant \(/ }).click({ timeout: 4000 })
      await shot(page, vp, '30a-admin-waitlist-filtered')
      await page.getByRole('button', { name: /^Any age group/ }).click()
    })
    await tryStep(vp, '32-admin-note-modal', async () => {
      await openRowActions()
      await shot(page, vp, '32a-admin-row-sheet')
      await page.getByRole('button', { name: 'Add a note' }).click()
      await page.waitForSelector('[role="dialog"]')
      await shot(page, vp, '32-admin-note-modal')
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.waitForSelector('[role="dialog"]', { state: 'detached' })
    })
    // The applicant view (2026-12-25): the name in the table, "Applicant details" in the sheet.
    await tryStep(vp, '32c-admin-applicant-details', async () => {
      if (vp === 'phone') {
        await openRowActions()
        await page.getByRole('button', { name: /^Applicant details/ }).click()
      } else {
        await page.getByRole('button', { name: 'Maata Qanatsiaq', exact: true }).click({ timeout: 4000 })
      }
      await page.getByText('Date of birth').waitFor()
      await shot(page, vp, '32c-admin-applicant-details')
      await page.getByRole('button', { name: 'Close', exact: true }).last().click()
      await page.waitForSelector('[role="dialog"]', { state: 'detached' })
    })
    await tryStep(vp, '32b-admin-ineligible-confirm', async () => {
      await openRowActions()
      await page.getByRole('button', { name: /^(Mark ineligible|Ineligible)…/ }).first().click({ timeout: 4000 })
      await page.waitForSelector('[role="dialog"]')
      await shot(page, vp, '32b-admin-ineligible-confirm')
      await page.getByRole('button', { name: 'Keep on the list' }).click()
      await page.waitForSelector('[role="dialog"]', { state: 'detached' })
    })
    await page.goto(BASE + '/policies')
    await page.waitForSelector('main h2')
    await shot(page, vp, '33-admin-policies')
    await page.getByRole('button', { name: /^Remove “/ }).first().click()
    await page.waitForSelector('[role="alertdialog"]')
    await shot(page, vp, '33a-admin-policy-remove-confirm')
    await page.getByRole('button', { name: 'Cancel' }).click()
    // Daycare admins get notifications since 2026-12-25 (persona review #7).
    await page.goto(BASE + '/notifications')
    await page.getByText('Offer declined').first().waitFor()
    await shot(page, vp, '35-admin-notifications')
  })

  // Daycare staff
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Josh Peters')
    await shot(page, vp, '34-staff-waitlist-tundra')
  })

  // Funder
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Meeka Arnaquq')
    await shot(page, vp, '40-funder-dashboard')
    await page.getByLabel('Message').fill('Planning meeting at the Elders Centre, Thursday 7 pm. Grants for new childcare organizations will be explained.')
    await page.getByRole('button', { name: 'Send broadcast' }).click()
    await page.waitForSelector('[role="alertdialog"]')
    await shot(page, vp, '41-funder-broadcast-confirm')
    await page.getByRole('button', { name: 'Keep editing' }).click()
  })

  // IT admin
  await persona(browser, vp, async (page) => {
    await signIn(page, 'Will Thomas')
    await shot(page, vp, '50-it-settings')
    for (const [label, slug] of [
      ['Daycares', '50b-it-daycares'],
      ['Application form', '51-it-form'],
      ['Policy templates', '52-it-templates'],
      ['Users & roles', '53-it-users'],
      ['Audit log', '54-it-audit'],
    ]) {
      await page.getByRole('button', { name: label, exact: true }).click()
      await shot(page, vp, slug)
      if (slug === '50b-it-daycares') {
        await page.getByRole('button', { name: 'Add a daycare' }).click()
        await page.waitForSelector('[role="dialog"]')
        await shot(page, vp, '50c-it-daycare-add')
        await page.getByRole('button', { name: 'Cancel' }).click()
      }
      if (slug === '52-it-templates') {
        await page.getByRole('button', { name: 'Add a template' }).click()
        await page.waitForSelector('[role="dialog"]')
        await page.getByRole('button', { name: '+ Add a tier' }).click()
        await shot(page, vp, '52a-it-template-add')
        await page.getByRole('button', { name: 'Cancel' }).click()
      }
      if (slug === '51-it-form') {
        await page.locator('button[aria-label^="Delete “"]:not([disabled])').first().click()
        await page.waitForSelector('[role="alertdialog"]')
        await shot(page, vp, '51a-it-field-delete-confirm')
        await page.getByRole('button', { name: 'Cancel' }).click()
      }
    }
  })
}

const PERF_PROFILES = {
  // Lighthouse mobile default: 150 ms RTT, 1.6 Mbps down, 4x CPU
  'lighthouse-3g': { latency: 150, down: (1.6 * 1024 * 1024) / 8, up: (750 * 1024) / 8, cpu: 4 },
  // DevTools "Slow 3G"-like: 2 s RTT, 400 kbps
  'slow-3g': { latency: 2000, down: (400 * 1024) / 8, up: (400 * 1024) / 8, cpu: 4 },
}

async function perf(browser) {
  const timings = {}
  for (const [name, p] of Object.entries(PERF_PROFILES)) {
    const ctx = await browser.newContext({ ...VIEWPORTS.phone, deviceScaleFactor: 1, serviceWorkers: 'block' })
    const page = await ctx.newPage()
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: p.latency, downloadThroughput: p.down, uploadThroughput: p.up })
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: p.cpu })
    let bytes = 0
    cdp.on('Network.loadingFinished', (e) => (bytes += e.encodedDataLength))
    const t0 = Date.now()
    await page.goto(BASE + '/', { waitUntil: 'commit' })
    // The inline shell in index.html (UX-6) has the app's name but no
    // <header>, so wait for the name: that's when the screen stops being blank.
    await page.waitForFunction(() => !!document.body && document.body.innerText.includes('Iqaluit Daycare Network'), null, { timeout: 120000 })
    const firstPaint = Date.now() - t0
    await page.waitForSelector('a[href^="/daycare/"]', { timeout: 120000 })
    const listVisible = Date.now() - t0
    await page.waitForLoadState('networkidle')
    timings[name] = { blankUntilMs: firstPaint, listVisibleMs: listVisible, transferredKB: Math.round(bytes / 1024) }
    console.log(`perf ${name}: blank until ${firstPaint} ms, list visible ${listVisible} ms, ${Math.round(bytes / 1024)} KB`)
    await ctx.close()
  }
  return timings
}

;(async () => {
  const browser = await chromium.launch()
  for (const vp of (process.env.VPS || 'phone,desktop').split(',')) await walk(browser, vp)
  const timings = process.env.PERF === '0' ? null : await perf(browser)
  await browser.close()
  fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify({ results, consoleErrors, timings }, null, 2))
  const phone = results.filter((r) => r.vp === 'phone' && r.targets)
  const t = phone.reduce((s, r) => s + r.targets, 0)
  const s = phone.reduce((s, r) => s + r.smallTargets, 0)
  if (t) console.log(`phone: ${s} of ${t} tap targets under 44 px (${Math.round((100 * s) / t)} %)`)
  console.log(`console errors: ${consoleErrors.length}`)
  consoleErrors.slice(0, 10).forEach((e) => console.log('  ' + e))
})()
