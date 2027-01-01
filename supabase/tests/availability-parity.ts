// Parity check: the SQL availability rules (00007, app.group_counts +
// directory_availability) against the engine (groupCounts /
// availabilityByGroup in src/domain/waitlist.ts). Both backends must agree
// (NIGHTLY.md, Will's note of 2026-12-11).
//
// Also compares who an offer goes to next (00008, app.next_eligible_entry
// against nextEligible): priority tiers, date order, open offers, and
// children passed over after an unanswered offer (Will, 2026-12-17).
//
// Loads the demo seed, then randomized data with birthdays clustered around
// the 18- and 36-month boundaries, into PGlite with every migration applied,
// and compares counts and statuses for every daycare and age group. Each run
// uses a different database time zone: "today" must be Iqaluit's date in
// both backends, never the server's.
//
// Also compares the offer deadline's wording (00023: app.offer_deadline_text
// against offerDeadlineText), which goes out by SMS from both backends, on
// moments across every month, both DST changes and midnight/noon, with the
// server in a far-off time zone.
// Run: npm run test:parity
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { buildSeed } from '../../src/domain/seed'
import { availabilityByGroup, groupCounts, nextEligible, offerDeadlineText, orderedWaitlist, tierIndexFor } from '../../src/domain/waitlist'
import { AGE_GROUPS, PER_DAYCARE_CRITERIA } from '../../src/domain/types'
import type { DB, GroupStatus } from '../../src/domain/types'

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations')
const RANDOM_RUNS = 15
// Far east and far west of Iqaluit, so the server's date differs from
// Iqaluit's for part of every day.
const SERVER_ZONES = ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Iqaluit']

// Deterministic UUIDs for the seed's readable IDs.
const uuid = (s: string) => {
  const h = createHash('sha1').update(s).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const lit = (s: string | number) => (typeof s === 'number' ? String(s) : `'${s.replace(/'/g, "''")}'`)
const row = (table: string, values: Record<string, string | number>) =>
  `insert into public.${table} (${Object.keys(values).join(', ')}) values (${Object.values(values).map(lit).join(', ')});`

async function freshDatabase(zone: string): Promise<PGlite> {
  const pg = new PGlite()
  await pg.exec(`set time zone '${zone}'`)
  // Same Supabase stub as run-pg-tests.mjs.
  await pg.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;`)
  for (const f of readdirSync(MIGRATIONS).sort()) await pg.exec(readFileSync(join(MIGRATIONS, f), 'utf8'))
  return pg
}

async function load(pg: PGlite, db: DB): Promise<void> {
  const sql: string[] = []
  for (const p of new Set(db.children.map((c) => c.parentUserId)))
    sql.push(row('profiles', { id: uuid(p), name: p, email: 'parent@example.com' }))
  for (const d of db.daycares) {
    sql.push(row('daycares', { id: uuid(d.id), name: d.name, capacity_infant: d.capacity.infant, capacity_toddler: d.capacity.toddler, capacity_preschool: d.capacity.preschool }))
    d.tiers.forEach((t, i) => sql.push(row('daycare_tiers', { daycare_id: uuid(d.id), kind: t.kind, label: t.label, sort_order: i })))
  }
  const flag = (b?: boolean) => (b ? 'true' : 'false')
  for (const c of db.children) {
    sql.push(row('children', {
      id: uuid(c.id), parent_user_id: uuid(c.parentUserId), name: c.name, dob: c.dob, desired_start_date: c.desiredStartDate,
      criteria_indigenous: flag(c.criteria.indigenous),
    }))
    // Per-daycare answers (00049): one row for each daycare answered for.
    const answered = new Set(PER_DAYCARE_CRITERIA.flatMap((k) => c.criteria[k] ?? []))
    for (const d of answered)
      sql.push(row('priority_answers', {
        child_id: uuid(c.id), daycare_id: uuid(d),
        sibling: flag(c.criteria.sibling?.includes(d)), staff_child: flag(c.criteria.staffChild?.includes(d)),
        neighbourhood: flag(c.criteria.neighbourhood?.includes(d)),
      }))
  }
  for (const a of db.applications) sql.push(row('applications', { id: uuid(a.id), child_id: uuid(a.childId), status: a.status }))
  for (const e of db.entries)
    sql.push(row('waitlist_entries', {
      id: uuid(e.id), application_id: uuid(e.applicationId), child_id: uuid(e.childId), daycare_id: uuid(e.daycareId), rank: e.rank, status: e.status,
      date_added: e.dateAdded, skip_next_offer: flag(e.skipNextOffer),
    }))
  for (const o of db.offers)
    sql.push(row('offers', { id: uuid(o.id), waitlist_entry_id: uuid(o.waitlistEntryId), child_id: uuid(o.childId), daycare_id: uuid(o.daycareId), expires_at: o.expiresAt, status: o.status }))
  for (const e of db.enrolments)
    sql.push(row('enrolments', { id: uuid(e.id), child_id: uuid(e.childId), daycare_id: uuid(e.daycareId), status: e.status }))
  await pg.exec(sql.join('\n'))
}

const seen: Record<GroupStatus, number> = { open: 0, waitlist: 0, not_offered: 0 }
// How often the next-eligible comparison exercised each case.
const nextSeen = { compared: 0, nobody: 0, passedOver: 0, offeredAgain: 0 }
const groupNextSeen = { compared: 0, nobody: 0, offeredAgain: 0 }
// Whole lists in order (W-1, 00049), and how often a per-daycare answer made
// a child's tier differ between two daycares with the same rules.
const orderSeen = { lists: 0, children: 0, answeredElsewhere: 0 }

async function compare(pg: PGlite, db: DB, label: string): Promise<number> {
  const now = new Date().toISOString()
  const statuses = await pg.query<Record<string, string>>('select * from public.directory_availability()')
  let mismatches = 0
  for (const d of db.daycares) {
    const engine = groupCounts(db, d.id, now)
    const engineStatus = availabilityByGroup(db, d.id, now)
    const sqlStatus = statuses.rows.find((r) => r.daycare_id === uuid(d.id))!
    const sqlCounts = await pg.query<{ grp: string; capacity: number; open_spots: number; waiting: number }>(
      `select * from app.group_counts(${lit(uuid(d.id))})`
    )
    for (const g of AGE_GROUPS) {
      const c = sqlCounts.rows.find((r) => r.grp === g)!
      const sqlView = { status: sqlStatus[g], capacity: c.capacity, openSpots: c.open_spots, waiting: c.waiting }
      const engineView = { status: engineStatus[g], ...engine[g] }
      seen[engineStatus[g]] += 1
      if (JSON.stringify(sqlView) !== JSON.stringify(engineView)) {
        mismatches += 1
        console.log(`MISMATCH ${label} ${d.name} ${g}: sql ${JSON.stringify(sqlView)} engine ${JSON.stringify(engineView)}`)
      }
    }

    // The whole list, in order: tiers, manual order, date added.
    const engineOrder = orderedWaitlist(db, d.id).map((e) => uuid(e.id))
    const sqlOrder = (await pg.query<{ entry_id: string }>(`select entry_id from app.ordered_entries(${lit(uuid(d.id))}) order by list_position`)).rows.map((r) => r.entry_id)
    orderSeen.lists += 1
    orderSeen.children += engineOrder.length
    if (JSON.stringify(engineOrder) !== JSON.stringify(sqlOrder)) {
      mismatches += 1
      console.log(`MISMATCH ${label} ${d.name} order: sql ${sqlOrder.length} entries, engine ${engineOrder.length}; first difference at ${engineOrder.findIndex((x, i) => x !== sqlOrder[i])}`)
    }
    for (const c of db.children) {
      if (!db.entries.some((e) => e.childId === c.id && e.daycareId === d.id && e.status === 'active')) continue
      const other = db.daycares.find((o) => o.id !== d.id && JSON.stringify(o.tiers) === JSON.stringify(d.tiers))
      if (other && tierIndexFor(d, c) !== tierIndexFor(other, c)) orderSeen.answeredElsewhere += 1
    }

    const engineNext = nextEligible(db, d.id)
    const sqlNext = (await pg.query<{ id: string | null }>(`select app.next_eligible_entry(${lit(uuid(d.id))}) as id`)).rows[0].id
    nextSeen.compared += 1
    if (!engineNext) nextSeen.nobody += 1
    else if (engineNext.skipNextOffer) nextSeen.offeredAgain += 1
    else if (nextEligible({ ...db, entries: db.entries.map((e) => ({ ...e, skipNextOffer: false })) }, d.id)?.id !== engineNext.id)
      nextSeen.passedOver += 1
    if ((engineNext ? uuid(engineNext.id) : null) !== sqlNext) {
      mismatches += 1
      console.log(`MISMATCH ${label} ${d.name} next eligible: sql ${sqlNext} engine ${engineNext ? uuid(engineNext.id) : null} (${engineNext?.id})`)
    }
    // Per age group (00014, persona review #5): who an offer for each room goes to.
    for (const g of AGE_GROUPS) {
      const engineG = nextEligible(db, d.id, g, now)
      const sqlG = (await pg.query<{ id: string | null }>(`select app.next_eligible_entry(${lit(uuid(d.id))}, ${lit(g)}) as id`)).rows[0].id
      groupNextSeen.compared += 1
      if (!engineG) groupNextSeen.nobody += 1
      else if (engineG.skipNextOffer) groupNextSeen.offeredAgain += 1
      if ((engineG ? uuid(engineG.id) : null) !== sqlG) {
        mismatches += 1
        console.log(`MISMATCH ${label} ${d.name} next eligible (${g}): sql ${sqlG} engine ${engineG ? uuid(engineG.id) : null} (${engineG?.id})`)
      }
    }
  }
  return mismatches
}

// ------------------------------------------------------ random scenarios

let state = 20261212
const rnd = () => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]
const day = (d: Date) => d.toISOString().slice(0, 10)

function randomDb(run: number): DB {
  const today = new Date()
  const id = (s: string) => `r${run}_${s}`
  const db = { ...buildSeed(), children: [], applications: [], entries: [], daycares: [], offers: [], enrolments: [] } as DB
  const seedTiers = buildSeed().daycares.map((d) => d.tiers)
  for (let i = 0; i < 4; i++) {
    db.daycares.push({
      ...buildSeed().daycares[0],
      id: id(`d${i}`),
      name: `Daycare ${i}`,
      capacity: { infant: pick([0, 1, 2, 3]), toddler: pick([0, 1, 2, 3]), preschool: pick([0, 1, 2, 4]) },
      // Sometimes without a catch-all, so some children match no tier.
      // Daycares 0 and 1 share rules, so a per-daycare answer shows as a
      // different tier for the same child at the two (W-1).
      tiers: i === 1 ? db.daycares[0].tiers : pick([...seedTiers, seedTiers[0].filter((t) => t.kind !== 'general')]),
    })
  }
  const openEntries = new Set<string>()
  for (let i = 0; i < 40; i++) {
    const months = pick([5, 17, 18, 24, 35, 36, 50]) + pick([-1, 0, 0, 1])
    const dob = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - months, 1 + Math.floor(rnd() * 28)))
    const start = new Date(today.getTime() + pick([-200, -1, 0, 1, 15, 40, 120, 300]) * 86400000)
    const childId = id(`c${i}`)
    const appId = id(`a${i}`)
    // Per-daycare answers (W-1): each true for some daycares, not others,
    // and sometimes for a daycare the child isn't on (it must not count).
    const some = (p: number) => db.daycares.filter(() => rnd() < p).map((d) => d.id)
    const criteria = { indigenous: rnd() < 0.5, sibling: some(0.2), staffChild: some(0.15), neighbourhood: some(0.2) }
    db.children.push({ id: childId, parentUserId: id('parent'), name: childId, dob: day(dob), desiredStartDate: day(start), criteria, formData: {}, formSchemaVersion: 1 })
    db.applications.push({ id: appId, childId, submittedAt: today.toISOString(), status: 'pending', rankedDaycareIds: [] })
    db.daycares
      .filter(() => rnd() < 0.5)
      .forEach((d, k) => {
        const entryId = id(`e${i}_${k}`)
        // Distinct dates, so both backends break ties the same way.
        const dateAdded = new Date(today.getTime() - (400 - i * 7 - k) * 3600000).toISOString()
        db.entries.push({ id: entryId, applicationId: appId, childId, daycareId: d.id, rank: k + 1, dateAdded, status: pick(['active', 'active', 'active', 'released', 'ineligible']), notes: [], skipNextOffer: rnd() < 0.3 })
        if (rnd() < 0.25) {
          const status = pick(['open', 'open', 'declined', 'expired'] as const)
          if (status === 'open' && openEntries.has(entryId)) return
          if (status === 'open') openEntries.add(entryId)
          db.offers.push({ id: id(`o${i}_${k}`), waitlistEntryId: entryId, childId, daycareId: d.id, createdAt: today.toISOString(), expiresAt: new Date(today.getTime() + 5 * 86400000).toISOString(), status })
        }
      })
    // Sometimes enrolled where the child is also listed (retained lists).
    if (rnd() < 0.4)
      db.enrolments.push({ id: id(`en${i}`), childId, daycareId: pick(db.daycares).id, startDate: today.toISOString(), status: pick(['active', 'active', 'ended']) })
  }
  // Every third run, everyone at one daycare was passed over: the spot must
  // go back to the first of them.
  if (run % 3 === 0) for (const e of db.entries) if (e.daycareId === id('d3')) e.skipNextOffer = true
  // Every fourth run, nobody has applied to one daycare: there's no one to
  // offer a spot to. (The demo seed had this case at Nanuq until it got a
  // waiting child for persona review #15.)
  if (run % 4 === 1) {
    db.entries = db.entries.filter((e) => e.daycareId !== id('d2'))
    db.offers = db.offers.filter((o) => o.daycareId !== id('d2'))
  }
  return db
}

// ------------------------------------------------------------------ run

let mismatches = 0
let compared = 0
const seedDb = buildSeed()
{
  const pg = await freshDatabase('UTC')
  await load(pg, seedDb)
  mismatches += await compare(pg, seedDb, 'demo seed')
  compared += seedDb.daycares.length * AGE_GROUPS.length
  await pg.close()
}
for (let run = 0; run < RANDOM_RUNS; run++) {
  const zone = SERVER_ZONES[run % SERVER_ZONES.length]
  const pg = await freshDatabase(zone)
  const db = randomDb(run)
  await load(pg, db)
  mismatches += await compare(pg, db, `random #${run} (server time zone ${zone})`)
  compared += db.daycares.length * AGE_GROUPS.length
  await pg.close()
}
// Offer deadline wording, the same in both backends whatever the server's zone.
let deadlineMismatches = 0
const moments: string[] = []
{
  // Every 97 minutes through 2026–2027 (all months, hours and both DST
  // changes in each year), plus the minutes either side of each DST change.
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2028, 0, 1); t += 97 * 60000) moments.push(new Date(t).toISOString())
  for (const iso of ['2026-03-08T06:59:00Z', '2026-03-08T07:00:00Z', '2026-11-01T05:59:00Z', '2026-11-01T06:00:00Z', '2027-03-14T06:59:00Z', '2027-03-14T07:00:00Z'])
    moments.push(iso)
  const pg = await freshDatabase('Pacific/Kiritimati')
  const sql = (await pg.query<{ t: string; w: string }>(
    `select t::text, app.offer_deadline_text(t) w from unnest($1::timestamptz[]) with ordinality as x(t, i) order by i`,
    [moments]
  )).rows
  sql.forEach((r, i) => {
    const want = offerDeadlineText(moments[i])
    if (r.w !== want) {
      deadlineMismatches += 1
      if (deadlineMismatches <= 5) console.log(`MISMATCH deadline ${moments[i]}: sql "${r.w}" engine "${want}"`)
    }
  })
  await pg.close()
}
console.log(`${moments.length} offer deadlines worded (${deadlineMismatches} mismatches)`)
mismatches += deadlineMismatches
console.log(`${compared} age-group statuses compared (${JSON.stringify(seen)})`)
console.log(`${nextSeen.compared} next-eligible picks compared (${JSON.stringify(nextSeen)})`)
console.log(`${groupNextSeen.compared} per-age-group picks compared (${JSON.stringify(groupNextSeen)})`)
console.log(`${orderSeen.lists} whole lists compared in order (${JSON.stringify(orderSeen)})`)
console.log(`${mismatches} mismatches`)
const allStatusesCovered = Object.values(seen).every((n) => n > 0)
if (!allStatusesCovered) console.log('FAIL: the scenarios did not exercise every status')
const allPicksCovered = Object.values(nextSeen).every((n) => n > 0) && orderSeen.answeredElsewhere > 0
if (!allPicksCovered) console.log('FAIL: the scenarios did not exercise every next-eligible case')
process.exit(mismatches === 0 && allStatusesCovered && allPicksCovered ? 0 : 1)
