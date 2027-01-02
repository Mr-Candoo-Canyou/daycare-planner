// Migration + RLS + business-logic tests against a real PostgreSQL
// (PGlite, WASM Postgres 18). Stubs Supabase's auth.uid() with a session
// GUC, applies every migration verbatim, then exercises the RPCs and RLS
// policies as different users. Run: npm run test:db (from repo root).
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = (await import('node:module')).createRequire(import.meta.url)
let PGlite
try {
  ;({ PGlite } = await import('@electric-sql/pglite'))
} catch {
  console.error('Install the test dependency first: npm i -D @electric-sql/pglite')
  process.exit(2)
}

const here = dirname(fileURLToPath(import.meta.url))
const pg = new PGlite()

// --- Supabase environment stub -------------------------------------------
await pg.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create schema auth;
  -- Mirrors Supabase: uid comes from the JWT; here from a session GUC.
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  -- Supabase grants these to its API roles; mirror that.
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  -- Every Supabase instance has this (empty) publication for Realtime.
  create publication supabase_realtime;
  -- Supabase Auth's own log (GoTrue writes one row per auth event).
  create table auth.audit_log_entries (
    instance_id uuid, id uuid not null primary key, payload json,
    created_at timestamptz default now(), ip_address varchar(64) not null default ''
  );
`)

// --- apply migrations -----------------------------------------------------
const dir = join(here, '..', 'migrations')
for (const f of readdirSync(dir).sort()) {
  await pg.exec(readFileSync(join(dir, f), 'utf8'))
  console.log(`applied ${f}`)
}

// --- helpers ---------------------------------------------------------------
let passed = 0
let failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL ${name}: ${e.message.split('\n')[0]}`)
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}
async function as(uid, sql, params) {
  // Run one statement as an authenticated user; always restore superuser.
  await pg.exec(`set role authenticated; select set_config('test.uid', '${uid ?? ''}', false);`)
  try {
    return await pg.query(sql, params)
  } finally {
    await pg.exec(`reset role; select set_config('test.uid', '', false);`)
  }
}
async function expectError(promise, pattern) {
  try {
    await promise
  } catch (e) {
    assert(new RegExp(pattern, 'i').test(e.message), `wrong error: ${e.message.split('\n')[0]}`)
    return
  }
  throw new Error(`expected error matching /${pattern}/`)
}

// --- fixtures ---------------------------------------------------------------
const U = {
  leah: '00000000-0000-4000-8000-000000000001', // parent
  marc: '00000000-0000-4000-8000-000000000002', // parent
  rhoda: '00000000-0000-4000-8000-000000000003', // daycare admin @ aakuluk
  josh: '00000000-0000-4000-8000-000000000004', // staff @ aakuluk
  meeka: '00000000-0000-4000-8000-000000000005', // funder
  will: '00000000-0000-4000-8000-000000000006', // it admin
}
await pg.exec(`
  insert into public.profiles (id, name, email, mobile) values
    ('${U.leah}', 'Leah Qanatsiaq', 'leah@example.com', '+18672220001'),
    ('${U.marc}', 'Marc Tremblay', 'marc@example.com', null),
    ('${U.rhoda}', 'Rhoda Nauyuq', 'rhoda@aakuluk.example', null),
    ('${U.josh}', 'Josh Peters', 'josh@aakuluk.example', null),
    ('${U.meeka}', 'Meeka Arnaquq', 'meeka@gov.example', null),
    ('${U.will}', 'Will Thomas', 'will@example.com', null);

  insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values
    ('10000000-0000-4000-8000-000000000001', 'Aakuluk Daycare', 6, 10, 14),
    ('10000000-0000-4000-8000-000000000002', 'Tundra Buds', 4, 8, 12),
    ('10000000-0000-4000-8000-000000000003', 'Nanuq Playhouse', 2, 6, 8);

  insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values
    ('10000000-0000-4000-8000-000000000001', 'sibling', 'Siblings', 0),
    ('10000000-0000-4000-8000-000000000001', 'indigenous', 'Inuit community members', 1),
    ('10000000-0000-4000-8000-000000000001', 'general', 'General', 2),
    ('10000000-0000-4000-8000-000000000002', 'general', 'General', 0);

  insert into public.role_grants (user_id, role, daycare_id) values
    ('${U.leah}', 'parent', null),
    ('${U.marc}', 'parent', null),
    ('${U.rhoda}', 'daycare_admin', '10000000-0000-4000-8000-000000000001'),
    ('${U.josh}', 'staff', '10000000-0000-4000-8000-000000000001'),
    ('${U.meeka}', 'funder', null),
    ('${U.will}', 'it_admin', null);
`)
const AAKULUK = '10000000-0000-4000-8000-000000000001'
const TUNDRA = '10000000-0000-4000-8000-000000000002'
const NANUQ = '10000000-0000-4000-8000-000000000003'

// --- tests -------------------------------------------------------------------

let leahApp, marcApp

await test('parent submits ranked application via RPC', async () => {
  const r = await as(U.leah, `select public.submit_application(
    'Maata Qanatsiaq', '2025-05-01', '2026-09-01',
    '{"indigenous": true}', '{}', array['${AAKULUK}','${TUNDRA}']::uuid[]) as id`)
  leahApp = r.rows[0].id
  const entries = await as(U.leah, 'select count(*)::int n from waitlist_entries')
  assert(entries.rows[0].n === 2, 'expected 2 entries visible to parent')
})

await test('second parent applies; sees only own children (RLS)', async () => {
  const r = await as(U.marc, `select public.submit_application(
    'Sophie Tremblay', '2024-01-01', '2026-09-01',
    '{}', '{}', array['${AAKULUK}']::uuid[]) as id`)
  marcApp = r.rows[0].id
  const kids = await as(U.marc, 'select name from children')
  assert(kids.rows.length === 1 && kids.rows[0].name === 'Sophie Tremblay', 'marc must see only Sophie')
  const otherEntries = await as(U.marc, 'select count(*)::int n from waitlist_entries')
  assert(otherEntries.rows[0].n === 1, 'marc must not see leah entries')
})

await test('priority tiers order the waitlist (indigenous above general)', async () => {
  const r = await as(U.rhoda, `select child_name, tier_label, list_position from public.daycare_waitlist('${AAKULUK}')`)
  assert(r.rows.length === 2, 'two on list')
  assert(r.rows[0].child_name === 'Maata Qanatsiaq', 'Maata (indigenous tier) first despite later fixture order')
  assert(r.rows[0].tier_label === 'Inuit community members', 'tier label exposed')
  assert(!('rank' in r.rows[0]), 'rank must not be exposed to daycares')
})

await test('staff can read the waitlist view but cannot make offers', async () => {
  const r = await as(U.josh, `select count(*)::int n from public.daycare_waitlist('${AAKULUK}')`)
  assert(r.rows[0].n === 2, 'staff sees the list')
  const entry = await as(U.leah, `select id from waitlist_entries where daycare_id='${AAKULUK}'`)
  await expectError(as(U.josh, `select public.make_offer('${entry.rows[0].id}')`), 'admin')
})

await test('staff of another daycare cannot read this waitlist', () =>
  expectError(as(U.marc, `select * from public.daycare_waitlist('${AAKULUK}')`), 'not your daycare'))

let offerId
await test('admin makes an offer; expiry is server-computed', async () => {
  const entry = await as(U.leah, `select id from waitlist_entries where daycare_id='${TUNDRA}'`)
  const r = await as(U.rhoda, `select id from waitlist_entries`).catch(() => null)
  assert(r === null || r.rows.length === 0, 'daycare roles must not read waitlist_entries directly')
  // Tundra has no admin in fixtures; make Rhoda's offer at Aakuluk instead.
  const aEntry = await as(U.leah, `select id from waitlist_entries where daycare_id='${AAKULUK}' and application_id='${leahApp}'`)
  const off = await as(U.rhoda, `select public.make_offer('${aEntry.rows[0].id}') as id`)
  offerId = off.rows[0].id
  const check = await as(U.leah, `select status, expires_at > now() + interval '6 days' as ok from offers where id='${offerId}'`)
  assert(check.rows[0].status === 'open' && check.rows[0].ok, '7-day window from settings')
})

await test('offer notification queued for the parent', async () => {
  const n = await as(U.leah, `select count(*)::int n from notifications where event='offer'`)
  assert(n.rows[0].n === 1, 'parent has an offer notification')
})

await test('another parent cannot accept the offer', () =>
  expectError(as(U.marc, `select public.accept_offer('${offerId}')`), 'not your offer'))

await test('accepting rank-1 enrolls, releases other lists, no holding fee', async () => {
  await as(U.leah, `select public.accept_offer('${offerId}')`)
  const enr = await as(U.leah, `select count(*)::int n from enrolments where status='active'`)
  assert(enr.rows[0].n === 1, 'enrolled')
  const active = await as(U.leah, `select count(*)::int n from waitlist_entries where status='active'`)
  assert(active.rows[0].n === 0, 'tundra entry (rank 2) released')
  const fees = await as(U.leah, `select count(*)::int n from holding_fees`)
  assert(fees.rows[0].n === 0, 'no holding fee for a 1st-choice acceptance')
  const app = await as(U.leah, `select status from applications where id='${leahApp}'`)
  assert(app.rows[0].status === 'enrolled', 'application enrolled')
})

let offer2, marcChildEntry
await test('rank-2 acceptance keeps retained higher list with a holding fee', async () => {
  // Marc applies again for a second child ranked [Aakuluk, Tundra]; offer from Tundra (rank 2).
  const r = await as(U.marc, `select public.submit_application(
    'Theo Tremblay', '2025-08-01', '2026-09-01', '{}', '{}',
    array['${AAKULUK}','${TUNDRA}']::uuid[]) as id`)
  const app2 = r.rows[0].id
  const tEntry = await as(U.marc, `select id from waitlist_entries where application_id='${app2}' and daycare_id='${TUNDRA}'`)
  const aEntry = await as(U.marc, `select id from waitlist_entries where application_id='${app2}' and daycare_id='${AAKULUK}'`)
  marcChildEntry = aEntry.rows[0].id
  // No Tundra admin exists in fixtures; grant one to Will temporarily via superuser insert.
  await pg.exec(`insert into public.role_grants (user_id, role, daycare_id) values ('${U.will}', 'daycare_admin', '${TUNDRA}')`)
  const off = await as(U.will, `select public.make_offer('${tEntry.rows[0].id}') as id`)
  offer2 = off.rows[0].id
  await as(U.marc, `select public.accept_offer('${offer2}', array['${marcChildEntry}']::uuid[])`)
  const kept = await as(U.marc, `select status from waitlist_entries where id='${marcChildEntry}'`)
  assert(kept.rows[0].status === 'active', 'higher-ranked entry retained')
  const fee = await as(U.marc, `select count(*)::int n from holding_fees where status='paid'`)
  assert(fee.rows[0].n === 1, 'holding fee created')
})

await test('lapsing the holding fee releases retained entries', async () => {
  const fee = await as(U.marc, `select id from holding_fees where status='paid'`)
  await as(U.marc, `select public.lapse_holding_fee('${fee.rows[0].id}')`)
  const kept = await as(U.marc, `select status from waitlist_entries where id='${marcChildEntry}'`)
  assert(kept.rows[0].status === 'released', 'retained entry released on lapse')
})

await test('withdrawal releases entries and closes the application', async () => {
  await as(U.marc, `select public.withdraw_application('${marcApp}')`)
  const app = await as(U.marc, `select status from applications where id='${marcApp}'`)
  assert(app.rows[0].status === 'withdrawn', 'withdrawn')
})

await test('expire_offers is not callable by end users', () =>
  expectError(as(U.marc, 'select public.expire_offers()'), 'permission denied'))

await test('expire_offers sweeps overdue offers (as service role)', async () => {
  await pg.exec(`update public.offers set status='open', expires_at = now() - interval '1 hour' where id = '${offer2}'`)
  await pg.exec('set role service_role')
  const r = await pg.query('select public.expire_offers() as n')
  await pg.exec('reset role')
  assert(r.rows[0].n === 1, 'one offer expired')
})

await test('funder sees aggregates with small-cell suppression, not children', async () => {
  const r = await as(U.meeka, 'select public.funder_overview() as o')
  const o = r.rows[0].o
  assert(o.totalCapacity === 70, `capacity 70, got ${o.totalCapacity}`)
  assert(o.indigenousEnrolledDisclosed === '<5', 'small cell suppressed')
  const kids = await as(U.meeka, 'select count(*)::int n from children')
  assert(kids.rows[0].n === 0, 'funder must see zero child rows')
})

await test('funder sees flagged parents only after consent flag is set', async () => {
  const before = await as(U.meeka, `select count(*)::int n from profiles where id='${U.leah}'`)
  assert(before.rows[0].n === 0, 'unflagged parent invisible to funder')
  await as(U.leah, `update profiles set willing_to_start_daycare = now() where id = '${U.leah}'`)
  const after = await as(U.meeka, `select name, email from profiles where willing_to_start_daycare is not null`)
  assert(after.rows.length === 1 && after.rows[0].name === 'Leah Qanatsiaq', 'flagged parent visible with contact info')
})

await test('funder broadcast reaches flagged parents', async () => {
  const r = await as(U.meeka, `select public.send_broadcast('Planning meeting July 30.') as n`)
  assert(r.rows[0].n === 1, 'one recipient')
  const note = await as(U.leah, `select count(*)::int n from notifications where event='broadcast'`)
  assert(note.rows[0].n === 1, 'flagged parent notified')
})

await test('audit details and notification bodies never contain child names', async () => {
  // IT admins read the audit log but hold no child-level access (§3);
  // notification bodies travel over SMS. Names are PII leaks in both.
  const aud = await as(U.will,
    `select count(*)::int n from audit_log
     where detail ~* '(maata|sophie|theo|qanatsiaq|tremblay)'`)
  assert(aud.rows[0].n === 0, `audit rows leaking child names: ${aud.rows[0].n}`)
  await pg.exec('set role service_role')
  const ntf = await pg.query(
    `select count(*)::int n from notifications
     where body ~* '(maata|sophie|theo|qanatsiaq|tremblay)'`)
  await pg.exec('reset role')
  assert(ntf.rows[0].n === 0, `notification bodies leaking child names: ${ntf.rows[0].n}`)
})

await test('parents cannot read the audit log; IT admin can', async () => {
  const p = await as(U.leah, 'select count(*)::int n from audit_log')
  assert(p.rows[0].n === 0, 'parent sees nothing')
  const it = await as(U.will, 'select count(*)::int n from audit_log')
  assert(it.rows[0].n > 5, 'IT admin sees the log')
})

await test('audit log is append-only even for IT admin', () =>
  expectError(as(U.will, 'delete from audit_log'), 'permission denied'))

await test('mark_ineligible requires a reason and admin grant', async () => {
  const r = await as(U.marc, `select public.submit_application(
    'Nina Tremblay', '2024-03-01', '2026-09-01', '{}', '{}', array['${AAKULUK}']::uuid[]) as id`)
  const entry = await as(U.marc, `select id from waitlist_entries where application_id='${r.rows[0].id}'`)
  await expectError(as(U.rhoda, `select public.mark_ineligible('${entry.rows[0].id}', '')`), 'reason')
  await expectError(as(U.marc, `select public.mark_ineligible('${entry.rows[0].id}', 'x')`), 'admin')
  await as(U.rhoda, `select public.mark_ineligible('${entry.rows[0].id}', 'Outside licensed age range')`)
  const st = await as(U.marc, `select status from waitlist_entries where id='${entry.rows[0].id}'`)
  assert(st.rows[0].status === 'ineligible', 'marked')
})

await test('staff can write and read entry notes (RLS via definer helper)', async () => {
  const r = await as(U.marc, `select public.submit_application(
    'Pia Tremblay', '2024-05-01', '2026-09-01', '{}', '{}', array['${AAKULUK}']::uuid[]) as id`)
  const entry = await as(U.marc, `select id from waitlist_entries where application_id='${r.rows[0].id}'`)
  await as(U.josh, `select public.add_entry_note('${entry.rows[0].id}', 'called family, confirmed start date')`)
  const read = await as(U.josh, `select count(*)::int n from public.daycare_entry_notes('${AAKULUK}')`)
  assert(read.rows[0].n === 1, 'staff reads the note back')
  const direct = await as(U.josh, `select count(*)::int n from entry_notes`)
  assert(direct.rows[0].n === 1, 'direct select works under fixed policy')
  const parent = await as(U.marc, `select count(*)::int n from entry_notes`)
  assert(parent.rows[0].n === 0, 'parents never see staff notes')
})

await test('set_entry_flag works for staff, rejected for parents', async () => {
  const entry = await as(U.marc, `select id from waitlist_entries where status='active' limit 1`)
  await as(U.josh, `select public.set_entry_flag('${entry.rows[0].id}', true)`)
  // Staff read the flag through their waitlist; parents can't read it (00010).
  const flagged = await as(U.josh, `select flagged from public.daycare_waitlist('${AAKULUK}') where entry_id='${entry.rows[0].id}'`)
  assert(flagged.rows[0].flagged === true, 'flag set')
  await expectError(as(U.marc, `select public.set_entry_flag('${entry.rows[0].id}', false)`), 'not your daycare')
})

// --- daycare-internal columns stay with the daycare (00010) ----------------
// Parents read their own places from the table; these are the only columns
// they get. Everything else on the row is the daycare's.
const PARENT_ENTRY_COLUMNS = ['application_id', 'child_id', 'date_added', 'daycare_id', 'id', 'rank', 'skip_next_offer', 'status']

await test('parents can’t read the daycare’s flag, ineligible reason or manual order', async () => {
  const r = await as(U.marc, `select public.submit_application(
    'Tia Tremblay', '2024-06-01', '2026-09-01', '{}', '{}', array['${AAKULUK}']::uuid[]) as id`)
  const entry = (await as(U.marc, `select id from waitlist_entries where application_id='${r.rows[0].id}'`)).rows[0].id
  await as(U.josh, `select public.set_entry_flag('${entry}', true)`)
  await as(U.rhoda, `select public.move_entry('${entry}', -1)`) // sets manual_order across the tier
  await as(U.rhoda, `select public.mark_ineligible('${entry}', 'Lives outside our catchment')`)
  const row = (await pg.query(`select flagged, ineligible_reason, manual_order from public.waitlist_entries where id='${entry}'`)).rows[0]
  assert(row.flagged && row.ineligible_reason && row.manual_order !== null, 'fixture: all three are set')

  for (const col of ['flagged', 'ineligible_reason', 'manual_order', '*']) {
    await expectError(as(U.marc, `select ${col} from waitlist_entries where id='${entry}'`), 'permission denied')
  }
  // Nor can a filter on them be used to work the value out.
  await expectError(as(U.marc, `select id from waitlist_entries where flagged`), 'permission denied')
  await expectError(as(U.marc, `select id from waitlist_entries where ineligible_reason like 'L%'`), 'permission denied')
  await expectError(as(U.marc, `select id from waitlist_entries order by manual_order`), 'permission denied')

  // What the parent needs about the place still reads.
  const mine = await as(U.marc, `select ${PARENT_ENTRY_COLUMNS.join(', ')} from waitlist_entries where id='${entry}'`)
  assert(mine.rows.length === 1 && mine.rows[0].status === 'ineligible' && mine.rows[0].rank === 1, 'parent reads their own place')
  // The reason is still on record for IT, as SPEC §4.3 requires.
  const audit = await as(U.will, `select count(*)::int n from audit_log where action='entry.ineligible' and detail like '%outside our catchment%'`)
  assert(audit.rows[0].n === 1, 'reason in the audit log')
})

await test('client roles can select exactly the parent columns of waitlist_entries', async () => {
  const r = await pg.query(`
    select a.attname as col,
      has_column_privilege('authenticated', 'public.waitlist_entries', a.attname, 'SELECT') as authed,
      has_column_privilege('anon', 'public.waitlist_entries', a.attname, 'SELECT') as anon
    from pg_attribute a
    where a.attrelid = 'public.waitlist_entries'::regclass and a.attnum > 0 and not a.attisdropped`)
  const authed = r.rows.filter((x) => x.authed).map((x) => x.col).sort()
  assert(JSON.stringify(authed) === JSON.stringify(PARENT_ENTRY_COLUMNS), `authenticated can select: ${authed}`)
  const anon = r.rows.filter((x) => x.anon).map((x) => x.col)
  assert(anon.length === 0, `anon can select: ${anon}`)
})

await test('every waitlist_entries query in the Supabase adapter still runs for a parent', async () => {
  // Reads the adapter's source, so a new column in its select (or a
  // select('*')) fails here instead of in production.
  const src = readFileSync(join(here, '..', '..', 'src', 'backend', 'supabase.ts'), 'utf8')
  const queries = [...src.matchAll(/from\('waitlist_entries'\)\s*\.select\('([^']*)'\)((?:\s*\.\w+\('[^']*'[^)]*\))*)/g)]
  assert(queries.length >= 1, 'found no waitlist_entries query in src/backend/supabase.ts')
  for (const [, cols, chain] of queries) {
    const filtered = [...chain.matchAll(/\.\w+\('([^']*)'/g)].map((m) => m[1])
    const where = filtered.length ? `where ${filtered.map((c) => `${c} is not null`).join(' and ')}` : ''
    const res = await as(U.marc, `select ${cols} from waitlist_entries ${where}`)
    assert(res.rows.length > 0, `select ${cols} ${where}: no rows for a parent with places`)
  }
})

const currentTierIds = `(select coalesce(array_agg(id order by sort_order), '{}') from public.daycare_tiers where daycare_id = '${AAKULUK}')`

await test('set_daycare_tiers replaces atomically, admin-only', async () => {
  await expectError(
    as(U.josh, `select public.set_daycare_tiers('${AAKULUK}', '[]'::jsonb, ${currentTierIds})`),
    'admin'
  )
  await as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}',
    '[{"kind":"staff_child","label":"Staff kids"},{"kind":"general","label":"Everyone"}]'::jsonb, ${currentTierIds})`)
  const tiers = await as(U.rhoda, `select label from daycare_tiers where daycare_id='${AAKULUK}' order by sort_order`)
  assert(tiers.rows.length === 2 && tiers.rows[0].label === 'Staff kids', 'tiers replaced in order')
  await expectError(
    as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}', '[]'::jsonb, ${currentTierIds})`),
    'at least one tier'
  )
  await expectError(
    as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}', null, ${currentTierIds})`),
    'at least one tier'
  )
  assert((await pg.query(`select count(*)::int n from daycare_tiers where daycare_id='${AAKULUK}'`)).rows[0].n === 2, 'a null list wipes nothing')
})

// --- a save built on an older list is refused (00053) -------------------------
await test('set_daycare_tiers refuses a list built before another save, and returns the new ids', async () => {
  const read = async () => (await pg.query(`select id, label from daycare_tiers where daycare_id='${AAKULUK}' order by sort_order`)).rows
  const loaded = (await read()).map((r) => r.id)
  // Rhoda and another admin both have the rules open. Rhoda saves first.
  const ids = (await as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}', $1::jsonb, $2::uuid[]) as ids`,
    [JSON.stringify([{ kind: 'general', label: 'Everyone' }, { kind: 'staff_child', label: 'Staff kids' }]), loaded])).rows[0].ids
  const after = await read()
  assert(ids.length === 2 && ids.every((id, i) => id === after[i].id), `returns the new ids in order: ${JSON.stringify(ids)}`)
  assert(ids.every((id) => !loaded.includes(id)), 'every save gives the tiers new ids')
  // The other save, built on the list both loaded, is refused and changes nothing.
  const audits = Number((await pg.query(`select count(*) from audit_log where action = 'policy.updated'`)).rows[0].count)
  await expectError(
    as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}', $1::jsonb, $2::uuid[])`,
      [JSON.stringify([{ kind: 'sibling', label: 'Siblings' }, { kind: 'general', label: 'Everyone' }]), loaded]),
    'priority rules changed'
  )
  assert(JSON.stringify(await read()) === JSON.stringify(after), 'the refused save changed nothing')
  assert(Number((await pg.query(`select count(*) from audit_log where action = 'policy.updated'`)).rows[0].count) === audits, 'nor audited a change')
  // Same ids in another order, one missing, none, or null: refused too.
  for (const basedOn of [[...ids].reverse(), ids.slice(0, 1), [], null]) {
    await expectError(
      as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}', '[{"kind":"general","label":"Everyone"}]'::jsonb, $1::uuid[])`, [basedOn]),
      'priority rules changed'
    )
  }
  // IT assisting is checked the same way.
  await expectError(
    as(U.will, `select public.set_daycare_tiers('${AAKULUK}', '[{"kind":"general","label":"Everyone"}]'::jsonb, $1::uuid[])`, [loaded]),
    'priority rules changed'
  )
  // Built on the current list (an Undo naming what its change saved): saved.
  await as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}', $1::jsonb, $2::uuid[])`,
    [JSON.stringify([{ kind: 'staff_child', label: 'Staff kids' }, { kind: 'general', label: 'Everyone' }]), ids])
  assert((await read()).map((r) => r.label).join(',') === 'Staff kids,Everyone', 'saved on the current list')
  // Only the three-argument function exists.
  const overloads = (await pg.query(`select pg_get_function_identity_arguments(p.oid) a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'set_daycare_tiers'`)).rows.map((r) => r.a)
  assert(overloads.length === 1 && /uuid\[\]/.test(overloads[0]), `overloads: ${overloads}`)
})

// --- derived availability per age group (00007) -----------------------------
// A fresh daycare so earlier tests' rows don't blur the arithmetic:
// no infant room, 2 toddler spots, 1 preschool spot.
const QILAK = '10000000-0000-4000-8000-000000000004'
const ANA = '00000000-0000-4000-8000-000000000007' // parent
await pg.exec(`
  insert into public.profiles (id, name, email) values ('${ANA}', 'Ana Kilabuk', 'ana@example.com');
  insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool)
    values ('${QILAK}', 'Qilak Test Centre', 0, 2, 1);
  insert into public.daycare_tiers (daycare_id, kind, label, sort_order)
    values ('${QILAK}', 'general', 'General', 0);
  insert into public.role_grants (user_id, role, daycare_id)
    values ('${U.will}', 'daycare_admin', '${QILAK}');
`)
// Ages relative to today in Iqaluit; desired starts in the past unless a test says otherwise.
const TODDLER_DOB = `(app.today() - interval '24 months')::date`
const PRESCHOOL_DOB = `(app.today() - interval '48 months')::date`
const PAST_START = `(app.today() - 30)::date`

async function qilakStatus() {
  const r = await pg.query(`select infant, toddler, preschool from public.directory_availability() where daycare_id = '${QILAK}'`)
  return r.rows[0]
}
async function applyToQilak(name, dobSql) {
  const r = await as(ANA, `select public.submit_application(
    '${name}', ${dobSql}, ${PAST_START}, '{}', '{}', array['${QILAK}']::uuid[]) as id`)
  return r.rows[0].id
}

await test('the stored availability column and the closed check are gone', async () => {
  const col = await pg.query(`select count(*)::int n from information_schema.columns
    where table_schema = 'public' and table_name = 'daycares' and column_name = 'availability'`)
  assert(col.rows[0].n === 0, 'daycares.availability must be dropped')
  const fn = await pg.query(`select prosrc from pg_proc where proname = 'submit_application'`)
  assert(!/closed/i.test(fn.rows[0].prosrc), 'submit_application must not check a closed state')
})

await test('age group needed follows the desired start date (§4.2.7)', async () => {
  // 14 months old today (infant), 20 months on a start date 6 months out (toddler).
  const r = await pg.query(`select
    app.age_group((app.today() - interval '14 months')::date, app.today()) as today,
    app.age_group_needed((app.today() - interval '14 months')::date, (app.today() + interval '6 months')::date) as at_start,
    app.age_group_needed((app.today() - interval '14 months')::date, ${PAST_START}) as started`)
  const a = r.rows[0]
  assert(a.today === 'infant' && a.at_start === 'toddler' && a.started === 'infant', JSON.stringify(a))
})

await test('status rules: not offered, open, then waitlist once spots are spoken for', async () => {
  let s = await qilakStatus()
  assert(s.infant === 'not_offered', `capacity 0 → not_offered, got ${s.infant}`)
  assert(s.toddler === 'open' && s.preschool === 'open', `empty groups are open: ${JSON.stringify(s)}`)

  // Fill the one preschool spot with an enrolled child.
  await pg.exec(`
    insert into public.children (id, parent_user_id, name, dob, desired_start_date)
      values ('20000000-0000-4000-8000-000000000001', '${ANA}', 'Enrolled Preschooler', ${PRESCHOOL_DOB}, ${PAST_START});
    insert into public.enrolments (child_id, daycare_id)
      values ('20000000-0000-4000-8000-000000000001', '${QILAK}');`)
  s = await qilakStatus()
  assert(s.preschool === 'waitlist', `full group → waitlist, got ${s.preschool}`)
  assert(s.toddler === 'open', 'other groups unaffected')

  // One toddler waiting, two spots: a new family could still get one.
  const app1 = await applyToQilak('Toddler One', TODDLER_DOB)
  s = await qilakStatus()
  assert(s.toddler === 'open', `2 spots > 1 waiting → open, got ${s.toddler}`)

  // Offer that toddler a spot: 1 spot left, nobody else waiting. The offered
  // child counts against the spots, not also as waiting.
  const entry = await as(ANA, `select id from waitlist_entries where application_id = '${app1}'`)
  await as(U.will, `select public.make_offer('${entry.rows[0].id}')`)
  s = await qilakStatus()
  assert(s.toddler === 'open', `1 spot > 0 waiting → open, got ${s.toddler}`)

  // A second toddler waits for the last spot: no room for a new family.
  await applyToQilak('Toddler Two', TODDLER_DOB)
  s = await qilakStatus()
  assert(s.toddler === 'waitlist', `1 spot, 1 waiting → waitlist, got ${s.toddler}`)
})

await test('a full daycare still accepts applications (onto its waitlist)', async () => {
  const s = await qilakStatus()
  assert(s.preschool === 'waitlist', 'precondition: preschool is full')
  const id = await applyToQilak('Late Preschooler', PRESCHOOL_DOB)
  const e = await as(ANA, `select status from waitlist_entries where application_id = '${id}'`)
  assert(e.rows[0].status === 'active', 'entry created on the waitlist')
})

await test('anon reads statuses only, and no child, entry, offer or enrolment rows', async () => {
  await pg.exec(`set role anon; select set_config('test.uid','',false);`)
  try {
    const avail = await pg.query('select * from public.directory_availability()')
    const sizes = await pg.query('select * from public.directory_waitlist_bands()')
    const rows = {}
    for (const t of ['children', 'applications', 'offers', 'enrolments']) {
      rows[t] = (await pg.query(`select count(*)::int n from ${t}`)).rows[0].n
    }
    // Since 00010 anon can't select from waitlist_entries at all.
    await expectError(pg.query('select count(*) from waitlist_entries'), 'permission denied')
    assert(avail.rows.length === 4 && sizes.rows.length === 4, 'one row per daycare')
    // Bands, not counts (00017).
    assert(sizes.fields.map((f) => f.name).sort().join(',') === 'band,daycare_id', 'band columns only')
    const bands = new Set(['none', 'under5', 'from5to9', 'from10to19', 'from20'])
    assert(sizes.rows.every((r) => bands.has(r.band)), `bands: ${JSON.stringify(sizes.rows)}`)
    await expectError(pg.query('select * from public.directory_waitlist_sizes()'), 'does not exist')
    const cols = avail.fields.map((f) => f.name).sort().join(',')
    assert(cols === 'daycare_id,infant,preschool,toddler', `statuses only, got columns ${cols}`)
    const allowed = new Set(['open', 'waitlist', 'not_offered'])
    for (const r of avail.rows) {
      for (const g of ['infant', 'toddler', 'preschool']) assert(allowed.has(r[g]), `bad status ${r[g]}`)
    }
    const nanuq = avail.rows.find((r) => r.daycare_id === NANUQ)
    assert(nanuq.infant === 'open', 'an empty licensed group is open')
    for (const [t, n] of Object.entries(rows)) assert(n === 0, `anon must see zero ${t} rows, saw ${n}`)
    await expectError(pg.query(`select * from app.group_counts('${QILAK}')`), 'permission denied')
    await expectError(pg.query('select * from public.directory_stats()'), 'does not exist')
  } finally {
    await pg.exec('reset role')
  }
  // Signed-in users can't reach the exact counts either.
  await expectError(as(ANA, `select * from app.group_counts('${QILAK}')`), 'permission denied')
})

// --- declined and unanswered offers (00008; Will, 2026-12-17) ---------------
// Fresh daycares again. Will is their admin; Paul's children apply in order.
const SIKU = '10000000-0000-4000-8000-000000000005'
const UKIUQ = '10000000-0000-4000-8000-000000000006'
const PAUL = '00000000-0000-4000-8000-000000000008' // parent
await pg.exec(`
  insert into public.profiles (id, name, email, mobile) values ('${PAUL}', 'Paul Akavak', 'paul@example.com', '+18672220008');
  insert into public.role_grants (user_id, role, daycare_id) values ('${PAUL}', 'parent', null);
  insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values
    ('${SIKU}', 'Siku Test Centre', 4, 4, 4), ('${UKIUQ}', 'Ukiuq Test Centre', 4, 4, 4);
  insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values
    ('${SIKU}', 'general', 'General', 0), ('${UKIUQ}', 'general', 'General', 0);
  insert into public.role_grants (user_id, role, daycare_id) values
    ('${U.will}', 'daycare_admin', '${SIKU}'), ('${U.will}', 'daycare_admin', '${UKIUQ}');
`)
async function paulApplies(name, daycares) {
  const r = await as(PAUL, `select public.submit_application(
    '${name}', ${TODDLER_DOB}, ${PAST_START}, '{}', '{}', array[${daycares.map((d) => `'${d}'`).join(',')}]::uuid[]) as id`)
  const app = r.rows[0].id
  const e = await as(PAUL, `select id, daycare_id from waitlist_entries where application_id = '${app}'`)
  return { app, entry: Object.fromEntries(e.rows.map((x) => [x.daycare_id, x.id])) }
}
async function sikuList() {
  const r = await as(U.will, `select child_name, has_open_offer, passed_over, next_eligible from public.daycare_waitlist('${SIKU}')`)
  return r.rows
}
async function offer(entry) {
  return (await as(U.will, `select public.make_offer('${entry}') as id`)).rows[0].id
}
async function lapse(offerId) {
  await pg.exec(`update public.offers set expires_at = now() - interval '1 minute' where id = '${offerId}'`)
  await pg.exec('set role service_role')
  try {
    return (await pg.query('select public.expire_offers() as n')).rows[0].n
  } finally {
    await pg.exec('reset role')
  }
}
async function paulsLatest() {
  return (await as(PAUL, `select event, body from notifications order by created_at desc, id limit 1`)).rows[0]
}
const status = async (table, id) => (await as(PAUL, `select status from ${table} where id = '${id}'`)).rows[0].status

const aki = await paulApplies('Aki Akavak', [SIKU, UKIUQ])
const bea = await paulApplies('Bea Akavak', [SIKU])
const cal = await paulApplies('Cal Akavak', [SIKU])
const dan = await paulApplies('Dan Akavak', [SIKU])

await test('declining takes the child off that daycare’s list only', async () => {
  const o = await offer(aki.entry[SIKU])
  await as(PAUL, `select public.decline_offer('${o}')`)
  assert((await status('waitlist_entries', aki.entry[SIKU])) === 'released', 'Siku place released')
  assert((await status('waitlist_entries', aki.entry[UKIUQ])) === 'active', 'Ukiuq place untouched')
  assert((await status('applications', aki.app)) === 'pending', 'application still open')
  const list = await sikuList()
  assert(!list.some((r) => r.child_name === 'Aki Akavak'), 'Aki is off Siku’s list')
  assert(list.find((r) => r.next_eligible).child_name === 'Bea Akavak', 'the next child is up')
})

await test('declining the last list closes the application', async () => {
  const o = await offer(bea.entry[SIKU])
  await as(PAUL, `select public.decline_offer('${o}')`)
  assert((await status('applications', bea.app)) === 'withdrawn', 'application closed')
})

let calSecond
await test('a first unanswered offer passes the child over once; they keep their place', async () => {
  const o = await offer(cal.entry[SIKU])
  assert((await lapse(o)) === 1, 'one offer expired')
  assert((await status('waitlist_entries', cal.entry[SIKU])) === 'active', 'Cal keeps the place')
  const list = await sikuList()
  assert(list[0].child_name === 'Cal Akavak' && list[0].passed_over, `Cal still first, passed over: ${JSON.stringify(list[0])}`)
  assert(list.find((r) => r.next_eligible).child_name === 'Dan Akavak', 'the refill goes to Dan')
  const n = await paulsLatest()
  assert(n.event === 'offer_expired' && /keeps their place/.test(n.body), `parent told: ${n.body}`)
})

await test('once the refill goes out, the skipped child is next again', async () => {
  await offer(dan.entry[SIKU])
  const list = await sikuList()
  const calRow = list.find((r) => r.child_name === 'Cal Akavak')
  assert(!calRow.passed_over && calRow.next_eligible, `Cal back in his usual place: ${JSON.stringify(calRow)}`)
})

await test('a second offer warns; a second unanswered offer counts as a decline', async () => {
  calSecond = await offer(cal.entry[SIKU])
  const warn = await paulsLatest()
  assert(/if this one does too, your child comes off its waitlist/.test(warn.body), `second offer warns: ${warn.body}`)
  await lapse(calSecond)
  assert((await status('offers', calSecond)) === 'expired', 'offer expired')
  assert((await status('waitlist_entries', cal.entry[SIKU])) === 'released', 'Cal is off Siku’s list')
  assert((await status('applications', cal.app)) === 'withdrawn', 'his only list, so the application closes')
  const n = await paulsLatest()
  assert(/off that daycare’s waitlist/.test(n.body), `parent told: ${n.body}`)
})

await test('unanswered offers count per waitlist place, not per child', async () => {
  // Aki declined Siku earlier; his first miss at Ukiuq only passes him over there.
  const o = (await as(U.will, `select public.make_offer('${aki.entry[UKIUQ]}') as id`)).rows[0].id
  await lapse(o)
  assert((await status('waitlist_entries', aki.entry[UKIUQ])) === 'active', 'first miss on this place keeps it')
})

await test('with nobody else eligible, the skipped child is offered the spot again', async () => {
  const r = await as(U.will, `select child_name, passed_over, next_eligible from public.daycare_waitlist('${UKIUQ}')`)
  assert(r.rows.length === 1 && r.rows[0].passed_over && r.rows[0].next_eligible, JSON.stringify(r.rows))
})

await test('the new helpers are internal; parents can’t decline others’ offers', async () => {
  for (const fn of [`app.missed_offers('${aki.entry[UKIUQ]}')`, `app.close_if_no_lists_left('${aki.app}')`, `app.next_eligible_entry('${SIKU}')`]) {
    await expectError(as(PAUL, `select ${fn}`), 'permission denied')
  }
  const o = await offer(dan.entry[SIKU]).catch(() => null) // Dan already holds one
  assert(o === null, 'one open offer per place')
  const open = await as(PAUL, `select id from offers where waitlist_entry_id = '${dan.entry[SIKU]}' and status = 'open'`)
  await expectError(as(ANA, `select public.decline_offer('${open.rows[0].id}')`), 'not your offer')
  await expectError(as(PAUL, 'select public.expire_offers()'), 'permission denied')
})

await test('daycares see no reason, and notifications and audit carry no names', async () => {
  const cols = (await as(U.will, `select * from public.daycare_waitlist('${SIKU}')`)).fields.map((f) => f.name)
  assert(!cols.includes('rank') && !cols.some((c) => /declin|expir|missed|reason/.test(c)), `columns: ${cols}`)
  const aud = await as(U.will, `select count(*)::int n from audit_log where detail ~* 'akavak'`)
  assert(aud.rows[0].n === 0, 'audit rows leaking child names')
  const ntf = await as(PAUL, `select count(*)::int n from notifications where body ~* 'akavak|siku|ukiuq'`)
  assert(ntf.rows[0].n === 0, 'notification bodies leaking child or daycare names')
})

// --- tier boundaries on the daycare waitlist (00009; UX-1) ------------------
// Two tiers share a label here on purpose: the page must tell tiers apart by
// index, because an admin can name two tiers the same.
const QAJAQ = '10000000-0000-4000-8000-000000000007'
await pg.exec(`
  insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values
    ('${QAJAQ}', 'Qajaq Test Centre', 4, 4, 4);
  insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values
    ('${QAJAQ}', 'sibling', 'Priority families', 0),
    ('${QAJAQ}', 'indigenous', 'Priority families', 1),
    ('${QAJAQ}', 'neighbourhood', 'Neighbours', 2);
  insert into public.role_grants (user_id, role, daycare_id) values ('${U.will}', 'daycare_admin', '${QAJAQ}');
`)
async function paulAppliesWith(name, criteria) {
  await as(PAUL, `select public.submit_application(
    '${name}', ${TODDLER_DOB}, ${PAST_START}, '${JSON.stringify(criteria)}', '{}', array['${QAJAQ}']::uuid[])`)
}
await paulAppliesWith('Eva Akavak', { indigenous: true })
await paulAppliesWith('Finn Akavak', { sibling: true })
await paulAppliesWith('Gus Akavak', {})
await paulAppliesWith('Hal Akavak', { indigenous: true })
const qajaqList = async () =>
  (await as(U.will, `select entry_id, child_name, tier_label, tier_index from public.daycare_waitlist('${QAJAQ}')`)).rows

await test('waitlist rows carry their tier’s index, even when labels repeat', async () => {
  const list = await qajaqList()
  const seen = list.map((r) => `${r.child_name}:${r.tier_index}:${r.tier_label ?? ''}`)
  assert(
    JSON.stringify(seen) ===
      JSON.stringify(['Finn Akavak:0:Priority families', 'Eva Akavak:1:Priority families', 'Hal Akavak:1:Priority families', 'Gus Akavak:3:']),
    `tiers in list order: ${seen}`
  )
})

await test('reordering stops at the tier boundary the index shows', async () => {
  const [finn, eva, hal] = await qajaqList()
  // Same label, different tier: moving Eva above Finn does nothing.
  await as(U.will, `select public.move_entry('${eva.entry_id}', -1)`)
  assert((await qajaqList())[0].child_name === 'Finn Akavak', 'Eva stays below Finn')
  // Same tier: Hal can move above Eva.
  await as(U.will, `select public.move_entry('${hal.entry_id}', -1)`)
  const names = (await qajaqList()).map((r) => r.child_name)
  assert(JSON.stringify(names) === JSON.stringify(['Finn Akavak', 'Hal Akavak', 'Eva Akavak', 'Gus Akavak']), `order: ${names}`)
  assert(finn.tier_index === 0, 'unchanged')
})

// --- ineligible places, parent side (00011; SPEC §4.3) ----------------------
// Will is admin at Siku and Ukiuq (above); more of Paul's children apply.
const ivy = await paulApplies('Ivy Akavak', [SIKU, UKIUQ])
const jon = await paulApplies('Jon Akavak', [SIKU])
const kim = await paulApplies('Kim Akavak', [SIKU, UKIUQ])

await test('marking one of several lists ineligible leaves the others and the application open', async () => {
  await as(U.will, `select public.mark_ineligible('${ivy.entry[SIKU]}', 'Outside our catchment')`)
  assert((await status('waitlist_entries', ivy.entry[SIKU])) === 'ineligible', 'Siku place inactive')
  assert((await status('waitlist_entries', ivy.entry[UKIUQ])) === 'active', 'Ukiuq place untouched')
  assert((await status('applications', ivy.app)) === 'pending', 'application still open')
})

await test('marking the last list ineligible closes the application; the parent still sees the place', async () => {
  await as(U.will, `select public.mark_ineligible('${jon.entry[SIKU]}', 'Outside our catchment')`)
  assert((await status('applications', jon.app)) === 'withdrawn', 'application closed')
  // What My family reads to show it as inactive at that daycare (00010's columns).
  const mine = await as(PAUL, `select daycare_id, rank, status from waitlist_entries where application_id = '${jon.app}'`)
  assert(mine.rows.length === 1 && mine.rows[0].status === 'ineligible' && mine.rows[0].daycare_id === SIKU, JSON.stringify(mine.rows))
})

await test('a child enrolled elsewhere stays enrolled when a kept list marks them ineligible', async () => {
  const o = await offer(kim.entry[UKIUQ]) // rank 2; Kim keeps Siku (rank 1) on the holding fee
  await as(PAUL, `select public.accept_offer('${o}', array['${kim.entry[SIKU]}']::uuid[])`)
  await as(U.will, `select public.mark_ineligible('${kim.entry[SIKU]}', 'Outside our catchment')`)
  assert((await status('applications', kim.app)) === 'enrolled', 'still enrolled')
})

await test('only a place still on the list can be marked ineligible, and the grant is checked first', async () => {
  // Bea declined Siku's offer earlier, so her place there is released.
  await expectError(as(U.will, `select public.mark_ineligible('${bea.entry[SIKU]}', 'x')`), 'not active')
  // Someone without the grant learns nothing about the place's status.
  await expectError(as(PAUL, `select public.mark_ineligible('${bea.entry[SIKU]}', 'x')`), 'admin')
  assert((await status('waitlist_entries', bea.entry[SIKU])) === 'released', 'still released')
})

// --- open spots in the child's own age group (00012; UX-5) ------------------
// A fresh daycare: 1 infant spot, 3 toddler spots, no preschool room.
const UMIAQ = '10000000-0000-4000-8000-000000000008'
await pg.exec(`
  insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values
    ('${UMIAQ}', 'Umiaq Test Centre', 1, 3, 0);
  insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values ('${UMIAQ}', 'general', 'General', 0);
  insert into public.role_grants (user_id, role, daycare_id) values ('${U.will}', 'daycare_admin', '${UMIAQ}');
`)
async function umiaqApplies(name, dob) {
  const r = await as(PAUL, `select public.submit_application(
    '${name}', ${dob}, ${PAST_START}, '{}', '{}', array['${UMIAQ}']::uuid[]) as id`)
  return r.rows[0].id
}
const openFor = async (app) =>
  Number((await as(PAUL, `select open_spots from public.application_positions('${app}')`)).rows[0].open_spots)

await test('application_positions counts open spots in the child’s age group only', async () => {
  const lia = await umiaqApplies('Lia Akavak', TODDLER_DOB)
  const max = await umiaqApplies('Max Akavak', `(app.today() - interval '6 months')::date`)
  const ned = await umiaqApplies('Ned Akavak', PRESCHOOL_DOB)
  assert((await openFor(lia)) === 3, `toddler: 3 of the daycare's 4 spots, got ${await openFor(lia)}`)
  assert((await openFor(max)) === 1, `infant: 1, got ${await openFor(max)}`)
  assert((await openFor(ned)) === 0, `no preschool room: 0, got ${await openFor(ned)}`)
  // An offer to a toddler takes a toddler spot, not an infant one.
  const entry = (await as(PAUL, `select id from waitlist_entries where application_id = '${lia}'`)).rows[0].id
  await offer(entry)
  const ora = await umiaqApplies('Ora Akavak', TODDLER_DOB)
  assert((await openFor(ora)) === 2, `toddler after an offer: 2, got ${await openFor(ora)}`)
  assert((await openFor(max)) === 1, 'infant unchanged')
})

// --- offers per age group (00014; persona review #5) -------------------------
// Umiaq (above): 1 infant spot, 3 toddler, no preschool room. On its list:
// Lia (toddler, holding an offer), Max (infant), Ned (preschool), Ora (toddler).
const umiaqList = async () =>
  (await as(U.will, `select child_name, group_needed, next_eligible, passed_over from public.daycare_waitlist('${UMIAQ}')`)).rows
const umiaqEntry = async (name) =>
  (await as(U.will, `select entry_id from public.daycare_waitlist('${UMIAQ}') where child_name = '${name}'`)).rows[0].entry_id

await test('the daycare sees open spots and the next child per age group', async () => {
  const spots = (await as(U.will, `select grp, capacity, open_spots, waiting from public.daycare_group_spots('${UMIAQ}')`)).rows
  const by = Object.fromEntries(spots.map((r) => [r.grp, r]))
  assert(by.infant.open_spots === 1 && by.toddler.open_spots === 2 && by.preschool.capacity === 0, JSON.stringify(spots))
  const list = await umiaqList()
  const next = list.filter((r) => r.next_eligible).map((r) => `${r.child_name}:${r.group_needed}`).sort()
  assert(JSON.stringify(next) === JSON.stringify(['Max Akavak:infant', 'Ned Akavak:preschool', 'Ora Akavak:toddler']), `next per group: ${next}`)
  await expectError(as(PAUL, `select * from public.daycare_group_spots('${UMIAQ}')`), 'not your daycare')
  await expectError(as(PAUL, `select app.next_eligible_entry('${UMIAQ}', 'infant')`), 'permission denied')
})

await test('an offer in another age group leaves a passed-over child passed over', async () => {
  const max = await umiaqEntry('Max Akavak')
  await lapse(await offer(max)) // Max misses an infant offer
  assert((await umiaqList()).find((r) => r.child_name === 'Max Akavak').passed_over, 'Max passed over')
  await offer(await umiaqEntry('Ora Akavak')) // a toddler offer
  let list = await umiaqList()
  const maxRow = list.find((r) => r.child_name === 'Max Akavak')
  assert(maxRow.passed_over && maxRow.next_eligible, `still passed over, and offered again as the only infant: ${JSON.stringify(maxRow)}`)
  // Another infant applies: the infant refill goes to her, and that ends Max's pass-over.
  const pia = await umiaqApplies('Pia Akavak', `(app.today() - interval '4 months')::date`)
  list = await umiaqList()
  assert(list.find((r) => r.next_eligible && r.group_needed === 'infant').child_name === 'Pia Akavak', 'Pia is next for the infant room')
  const piaEntry = (await as(PAUL, `select id from waitlist_entries where application_id = '${pia}'`)).rows[0].id
  await offer(piaEntry)
  assert(!(await umiaqList()).find((r) => r.child_name === 'Max Akavak').passed_over, 'the infant refill ends it')
})

// --- the applicant view for daycares (00013; SPEC §4.3, UX-8) ---------------
await test('daycare staff and admins see an applicant on their list, and only what §4.3 allows', async () => {
  const r = await as(U.marc, `select public.submit_application(
    'Uma Tremblay', ${TODDLER_DOB}, (app.today() + interval '14 months')::date, '{"indigenous": true}', '{"notes": "Speaks Inuktitut at home"}',
    array['${AAKULUK}', '${TUNDRA}']::uuid[]) as id`)
  const entry = (await as(U.marc, `select id from waitlist_entries where application_id = '${r.rows[0].id}' and daycare_id = '${AAKULUK}'`)).rows[0].id
  for (const who of [U.josh, U.rhoda]) {
    const a = await as(who, `select * from public.daycare_applicant('${entry}')`)
    const row = a.rows[0]
    assert(a.rows.length === 1 && row.child_name === 'Uma Tremblay', 'one row, the child')
    assert(row.criteria_indigenous === true && row.form_data.notes === 'Speaks Inuktitut at home', 'criteria and answers')
    // 24 months old now, 38 on the start date.
    assert(row.age_group_now === 'toddler' && row.age_group_needed === 'preschool', `age groups: ${row.age_group_now} / ${row.age_group_needed}`)
    const cols = a.fields.map((f) => f.name)
    assert(!cols.some((c) => /rank|parent|daycare_id|application|email|mobile|reason|flag/.test(c)), `columns: ${cols}`)
  }
})

await test('the applicant view refuses other daycares, parents, anon, and places no longer on the list', async () => {
  const r = await as(U.marc, `select public.submit_application(
    'Vic Tremblay', ${TODDLER_DOB}, ${PAST_START}, '{}', '{}', array['${AAKULUK}', '${TUNDRA}']::uuid[]) as id`)
  const app = r.rows[0].id
  const aa = (await as(U.marc, `select id from waitlist_entries where application_id = '${app}' and daycare_id = '${AAKULUK}'`)).rows[0].id
  const tb = (await as(U.marc, `select id from waitlist_entries where application_id = '${app}' and daycare_id = '${TUNDRA}'`)).rows[0].id
  // Rhoda and Josh work at Aakuluk, not Tundra (Will is Tundra's admin since an earlier test).
  await expectError(as(U.rhoda, `select * from public.daycare_applicant('${tb}')`), 'not on your waitlist')
  await expectError(as(U.josh, `select * from public.daycare_applicant('${tb}')`), 'not on your waitlist')
  await expectError(as(U.marc, `select * from public.daycare_applicant('${aa}')`), 'not on your waitlist')
  await expectError(as(U.meeka, `select * from public.daycare_applicant('${aa}')`), 'not on your waitlist')
  await expectError(as(U.rhoda, `select * from public.daycare_applicant('00000000-0000-4000-8000-0000000000ff')`), 'not on your waitlist')
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select * from public.daycare_applicant('${aa}')`), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
  // Once the family leaves Aakuluk's list, Aakuluk no longer sees the applicant.
  await as(U.marc, `select public.withdraw_application('${app}', array['${AAKULUK}']::uuid[])`)
  await expectError(as(U.rhoda, `select * from public.daycare_applicant('${aa}')`), 'not on your waitlist')
  const still = await as(U.will, `select child_name from public.daycare_applicant('${tb}')`)
  assert(still.rows[0].child_name === 'Vic Tremblay', 'Tundra still sees them')
})

// --- re-rank and re-apply (00015; §4.2.1(5), persona review #4) --------------
await test('re-ranking keeps every date added; a new daycare starts a place today', async () => {
  const wes = await paulApplies('Wes Akavak', [SIKU, UKIUQ])
  await pg.exec(`update public.waitlist_entries set date_added = now() - interval '30 days' where application_id = '${wes.app}'`)
  const before = (await as(PAUL, `select daycare_id, date_added from waitlist_entries where application_id = '${wes.app}'`)).rows
  await as(PAUL, `select public.rerank_application('${wes.app}', array['${UKIUQ}', '${UMIAQ}', '${SIKU}']::uuid[])`)
  const after = Object.fromEntries(
    (await as(PAUL, `select daycare_id, rank, date_added, status from waitlist_entries where application_id = '${wes.app}'`)).rows.map((r) => [r.daycare_id, r])
  )
  assert(after[UKIUQ].rank === 1 && after[UMIAQ].rank === 2 && after[SIKU].rank === 3, JSON.stringify(after))
  for (const b of before) assert(after[b.daycare_id].date_added.getTime() === b.date_added.getTime(), 'date added unchanged')
  assert(Date.now() - after[UMIAQ].date_added.getTime() < 60_000 && after[UMIAQ].status === 'active', 'new place dated now')
  const aud = await as(U.will, `select count(*)::int n from audit_log where action = 'application.reranked' and detail like '%1 new%'`)
  assert(aud.rows[0].n === 1, 'audited')
})

await test('re-ranking can’t drop, repeat or bring back a list, and only the parent can do it', async () => {
  const xan = await paulApplies('Xan Akavak', [SIKU, UKIUQ])
  await expectError(as(PAUL, `select public.rerank_application('${xan.app}', array['${SIKU}']::uuid[])`), 'stay ranked')
  await expectError(as(PAUL, `select public.rerank_application('${xan.app}', array['${SIKU}', '${SIKU}', '${UKIUQ}']::uuid[])`), 'once')
  await expectError(as(U.marc, `select public.rerank_application('${xan.app}', array['${UKIUQ}', '${SIKU}']::uuid[])`), 'not your application')
  await expectError(as(U.rhoda, `select public.rerank_application('${xan.app}', array['${UKIUQ}', '${SIKU}']::uuid[])`), 'not your application')
  await as(PAUL, `select public.withdraw_application('${xan.app}', array['${UKIUQ}']::uuid[])`)
  await expectError(as(PAUL, `select public.rerank_application('${xan.app}', array['${SIKU}', '${UKIUQ}']::uuid[])`), 'already left')
  await as(PAUL, `select public.rerank_application('${xan.app}', array['${SIKU}']::uuid[])`)
  const left = (await as(PAUL, `select rank from waitlist_entries where application_id = '${xan.app}' and daycare_id = '${UKIUQ}'`)).rows[0]
  assert(left.rank === 2, `the place left sorts after: ${left.rank}`)
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select public.rerank_application('${xan.app}', array['${SIKU}']::uuid[])`), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
})

await test('applying again reuses the child, starts places now, and refuses an open application or a spot', async () => {
  // Bea declined Siku's offer on her only list earlier, so her application closed.
  const beaChild = (await as(PAUL, `select child_id from waitlist_entries where application_id = '${bea.app}'`)).rows[0].child_id
  const children = Number((await as(PAUL, `select count(*) from children`)).rows[0].count)
  const r = await as(PAUL, `select public.reapply('${beaChild}', ${PAST_START}, '{"sibling": true}', '{}', array['${SIKU}', '${UKIUQ}']::uuid[]) as id`)
  const app2 = r.rows[0].id
  assert(Number((await as(PAUL, `select count(*) from children`)).rows[0].count) === children, 'no new child record')
  assert((await status('applications', app2)) === 'pending' && (await status('applications', bea.app)) === 'withdrawn', 'new one open, old one closed')
  const places = (await as(PAUL, `select daycare_id, rank, status from waitlist_entries where application_id = '${app2}' order by rank`)).rows
  assert(places.length === 2 && places[0].daycare_id === SIKU && places.every((p) => p.status === 'active'), JSON.stringify(places))
  assert((await status('waitlist_entries', bea.entry[SIKU])) === 'released', 'the old place stays released')
  // The old shape, a plain true, counts at every daycare ranked in the call (00049).
  const crit = (await as(PAUL, `select daycare_id, sibling from priority_answers where child_id = '${beaChild}' order by daycare_id`)).rows
  assert(crit.length === 2 && crit.every((a) => a.sibling), `answers updated: ${JSON.stringify(crit)}`)
  await expectError(as(PAUL, `select public.reapply('${beaChild}', ${PAST_START}, '{}', '{}', array['${SIKU}']::uuid[])`), 'open application')
  await expectError(as(U.marc, `select public.reapply('${beaChild}', ${PAST_START}, '{}', '{}', array['${SIKU}']::uuid[])`), 'not your child')
  // Kim holds a spot at Ukiuq (accepted earlier): no new application.
  const kimChild = (await as(PAUL, `select child_id from waitlist_entries where application_id = '${kim.app}' limit 1`)).rows[0].child_id
  await pg.exec(`update public.applications set status = 'withdrawn' where id = '${kim.app}'`) // even if it were closed
  await expectError(as(PAUL, `select public.reapply('${kimChild}', ${PAST_START}, '{}', '{}', array['${SIKU}']::uuid[])`), 'enrolled')
})

await test('a daycare that marked the child ineligible can’t be added back', async () => {
  // Jon's only list, Siku, marked him ineligible earlier; his application closed.
  const jonChild = (await as(PAUL, `select child_id from waitlist_entries where application_id = '${jon.app}'`)).rows[0].child_id
  await expectError(as(PAUL, `select public.reapply('${jonChild}', ${PAST_START}, '{}', '{}', array['${UKIUQ}', '${SIKU}']::uuid[])`), 'ineligible')
  const app2 = (await as(PAUL, `select public.reapply('${jonChild}', ${PAST_START}, '{}', '{}', array['${UKIUQ}']::uuid[]) as id`)).rows[0].id
  await expectError(as(PAUL, `select public.rerank_application('${app2}', array['${UKIUQ}', '${SIKU}']::uuid[])`), 'ineligible')
})

// --- daycares hear about their own offers and new families (00016; PR-#7) ---
const inboxOf = async (uid, event) =>
  (await as(uid, `select body from notifications where event = '${event}' order by created_at desc, id`)).rows.map((r) => r.body)

await test('a new family on the list notifies the daycare’s admins, not its staff', async () => {
  const before = (await inboxOf(U.rhoda, 'daycare_new_application')).length
  await as(U.marc, `select public.submit_application('Yan Tremblay', '2025-01-01', '2026-09-01', '{}', '{}', array['${AAKULUK}']::uuid[])`)
  const after = await inboxOf(U.rhoda, 'daycare_new_application')
  assert(after.length === before + 1 && after[0] === 'A new family joined your waitlist.', `rhoda: ${after.length} vs ${before}`)
  const josh = await as(U.josh, `select count(*)::int n from notifications where event like 'daycare_%'`)
  assert(josh.rows[0].n === 0, 'staff get none')
})

await test('decline and acceptance: admins told, the time kept, and the waitlist line names the child', async () => {
  const zoe = await paulApplies('Zoe Akavak', [SIKU])
  const abe = await paulApplies('Abe Akavak', [SIKU])
  const o1 = await offer(zoe.entry[SIKU])
  await as(PAUL, `select public.decline_offer('${o1}')`)
  assert((await inboxOf(U.will, 'daycare_offer_declined'))[0].startsWith('A family declined your offer'), 'declined notice')
  const o2 = await offer(abe.entry[SIKU])
  await as(PAUL, `select public.accept_offer('${o2}')`)
  assert((await inboxOf(U.will, 'daycare_offer_accepted'))[0].startsWith('A family accepted your offer'), 'accepted notice')
  const times = (await as(PAUL, `select status, responded_at from offers where id in ('${o1}', '${o2}')`)).rows
  assert(times.every((r) => r.responded_at !== null), 'responded_at set')
  const exits = (await as(U.will, `select child_name, kind from public.daycare_recent_exits('${SIKU}')`)).rows.map((r) => `${r.child_name}:${r.kind}`)
  for (const x of ['Zoe Akavak:declined', 'Abe Akavak:accepted', 'Cal Akavak:unanswered', 'Bea Akavak:declined']) assert(exits.includes(x), `missing ${x} in ${exits}`)
})

await test('only a decline, an acceptance or a second miss is a line: other exits stay silent', async () => {
  const siku = (await as(U.will, `select child_name, kind from public.daycare_recent_exits('${SIKU}')`)).rows
  const ukiuq = (await as(U.will, `select child_name, kind from public.daycare_recent_exits('${UKIUQ}')`)).rows
  // Xan left Ukiuq by withdrawing; Ivy and Jon were marked ineligible at Siku; Aki's one miss at Ukiuq kept his place.
  assert(!ukiuq.some((r) => /Xan|Aki/.test(r.child_name)), `ukiuq: ${JSON.stringify(ukiuq)}`)
  assert(!siku.some((r) => /Ivy|Jon/.test(r.child_name)), `siku: ${JSON.stringify(siku)}`)
  const first = await inboxOf(U.will, 'daycare_offer_expired')
  assert(first.some((b) => b.includes('keeps their place')) && first.some((b) => b.includes('second time')), 'first and second miss notices')
})

await test('the waitlist line and the helper are the daycare’s alone; no names in admin notices', async () => {
  await expectError(as(PAUL, `select * from public.daycare_recent_exits('${SIKU}')`), 'not your daycare')
  await expectError(as(U.rhoda, `select * from public.daycare_recent_exits('${SIKU}')`), 'not your daycare')
  await expectError(as(U.rhoda, `select app.notify_daycare_admins('${AAKULUK}', 'x', 'y')`), 'permission denied')
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select * from public.daycare_recent_exits('${SIKU}')`), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
  const leaky = await as(U.will, `select count(*)::int n from notifications where event like 'daycare_%' and body ~* 'akavak|tremblay|siku|ukiuq|umiaq'`)
  assert(leaky.rows[0].n === 0, 'no names in admin notification bodies')
})

// --- public waitlist bands (00017; persona review #9) -------------------------
await test('public waitlist bands match the real counts', async () => {
  const counts = (await pg.query(
    `select d.id, (select count(*)::int from public.waitlist_entries e where e.daycare_id = d.id and e.status = 'active') as n from public.daycares d`
  )).rows
  const bands = (await pg.query('select * from public.directory_waitlist_bands()')).rows
  const band = (n) => (n === 0 ? 'none' : n < 5 ? 'under5' : n < 10 ? 'from5to9' : n < 20 ? 'from10to19' : 'from20')
  for (const c of counts) {
    const b = bands.find((x) => x.daycare_id === c.id).band
    assert(b === band(c.n), `${c.id}: ${c.n} children, band ${b}`)
  }
  assert(new Set(bands.map((b) => b.band)).size >= 2, `more than one band exercised: ${bands.map((b) => b.band)}`)
})

// --- funder headline numbers (00018; UX-11) ----------------------------------
await test('funders get children waiting (each once, suppressed), a time, and broadcast reach', async () => {
  const o = (await as(U.meeka, 'select public.funder_overview() as o')).rows[0].o
  const n = (await pg.query(`select count(distinct child_id)::int n from public.waitlist_entries where status = 'active'`)).rows[0].n
  // Each child once; shown unless it would undo an age group's "<5" (00030).
  const want = (await pg.query(`
    select app.waiting_total_shown(count(*) filter (where g = 'infant'), count(*) filter (where g = 'toddler'),
                                   count(*) filter (where g = 'preschool'), count(*)) v
      from (select app.age_group(c.dob) g from public.children c
             where exists (select 1 from public.waitlist_entries e where e.child_id = c.id and e.status = 'active')) w`)).rows[0].v
  assert(o.childrenWaiting === want, `childrenWaiting ${o.childrenWaiting} vs ${want} (${n} children)`)
  const perList = (await pg.query(`select count(*)::int n from public.waitlist_entries where status = 'active'`)).rows[0].n
  assert(perList > n, 'the per-daycare figures overlap')
  assert(Math.abs(Date.now() - new Date(o.asOf).getTime()) < 60_000, `asOf ${o.asOf}`)
  const reach = (await as(U.meeka, 'select count(*)::int n from broadcast_recipients')).rows[0].n
  assert(reach >= 1, 'the funder reads the recipient snapshot of their own broadcasts')
  const parent = (await as(U.leah, 'select count(*)::int n from broadcast_recipients')).rows[0].n
  assert(parent === 0, 'parents do not')
})

// --- role grants from the IT panel (00019; persona review #6) ---------------
await test('IT grants and revokes a daycare role; each change is audited', async () => {
  await as(U.will, `select public.grant_role('${U.marc}', 'staff', '${TUNDRA}')`)
  const g = await pg.query(`select count(*)::int n from public.role_grants where user_id = '${U.marc}' and role = 'staff' and daycare_id = '${TUNDRA}'`)
  assert(g.rows[0].n === 1, 'granted')
  await as(U.will, `select public.revoke_role('${U.marc}', 'staff', '${TUNDRA}')`)
  const r = await pg.query(`select count(*)::int n from public.role_grants where user_id = '${U.marc}' and role = 'staff'`)
  assert(r.rows[0].n === 0, 'revoked')
  const aud = (await as(U.will, `select action, detail from audit_log where action in ('role.granted', 'role.revoked') order by id`)).rows
  assert(aud.length === 2 && aud[0].detail === `User ${U.marc}: staff at daycare ${TUNDRA}`, JSON.stringify(aud))
})

await test('role grants refuse non-IT callers, wrong scopes, parents and duplicates', async () => {
  await expectError(as(U.rhoda, `select public.grant_role('${U.marc}', 'funder')`), 'IT administrator')
  await expectError(as(U.will, `select public.grant_role('${U.marc}', 'staff')`), 'need a daycare')
  await expectError(as(U.will, `select public.grant_role('${U.marc}', 'funder', '${TUNDRA}')`), 'need a daycare')
  await expectError(as(U.will, `select public.grant_role('${U.marc}', 'parent')`), 'sign up themselves')
  await expectError(as(U.will, `select public.grant_role('${U.rhoda}', 'daycare_admin', '${AAKULUK}')`), 'already')
  await expectError(as(U.will, `select public.revoke_role('${U.marc}', 'funder')`), 'no such role')
  await expectError(as(U.rhoda, `select app.check_grant_scope('funder', null)`), 'permission denied')
})

await test('two IT administrators stay, and nobody removes their own IT role', async () => {
  await expectError(as(U.will, `select public.revoke_role('${U.will}', 'it_admin')`), 'your own')
  await as(U.will, `select public.grant_role('${U.meeka}', 'it_admin')`)
  // Will and Meeka: removing Meeka would leave one.
  await expectError(as(U.will, `select public.revoke_role('${U.meeka}', 'it_admin')`), 'at least two')
  await as(U.will, `select public.grant_role('${U.marc}', 'it_admin')`)
  await as(U.will, `select public.revoke_role('${U.marc}', 'it_admin')`)
  const n = await pg.query(`select count(distinct user_id)::int n from public.role_grants where role = 'it_admin'`)
  assert(n.rows[0].n === 2, `two left: ${n.rows[0].n}`)
})

// --- daycare onboarding (00020; persona review #6) ---------------------------
// A daycare or template as the IT lists read it: what an edit names as the
// values its dialog opened with (00055).
const daycareAsListed = async (id) => {
  const d = (await pg.query(`select * from public.daycares where id = $1`, [id])).rows[0]
  return { name: d.name, description: d.description, address: d.address, phone: d.phone, email: d.email, hours: d.hours, fees: d.fees, languages: d.languages, photoEmoji: d.photo_emoji, capacity: { infant: d.capacity_infant, toddler: d.capacity_toddler, preschool: d.capacity_preschool } }
}
const templateAsListed = async (id) => (await pg.query(`select name, description, tiers from public.policy_templates where id = $1`, [id])).rows[0]
const QIMMIQ = { name: ' Qimmiq Childcare ', address: '1 Road', languages: ['English', ' Inuktitut ', ''], capacity: { infant: 0, toddler: 8, preschool: 12 } }
await test('IT creates a daycare with a catch-all tier, then edits it without touching its rules', async () => {
  const id = (await as(U.will, `select public.save_daycare(null, $1::jsonb) as id`, [JSON.stringify(QIMMIQ)])).rows[0].id
  const d = (await pg.query(`select name, languages, photo_emoji, capacity_infant, capacity_toddler, capacity_preschool from public.daycares where id = '${id}'`)).rows[0]
  assert(d.name === 'Qimmiq Childcare' && d.languages.join() === 'English,Inuktitut' && d.photo_emoji === '🏠' && d.capacity_preschool === 12, JSON.stringify(d))
  const tiers = (await pg.query(`select kind, label from public.daycare_tiers where daycare_id = '${id}'`)).rows
  assert(tiers.length === 1 && tiers[0].kind === 'general', JSON.stringify(tiers))
  await pg.exec(`insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values ('${id}', 'sibling', 'Siblings', 1)`)
  await as(U.will, `select public.save_daycare('${id}', $1::jsonb, $2::jsonb)`, [JSON.stringify({ ...QIMMIQ, capacity: { infant: 4, toddler: 8, preschool: 12 } }), JSON.stringify(await daycareAsListed(id))])
  const after = (await pg.query(`select capacity_infant from public.daycares where id = '${id}'`)).rows[0]
  assert(after.capacity_infant === 4, 'capacity updated')
  assert(Number((await pg.query(`select count(*) from public.daycare_tiers where daycare_id = '${id}'`)).rows[0].count) === 2, 'rules untouched')
  const aud = (await as(U.will, `select action from audit_log where action like 'daycare.%' order by id`)).rows.map((r) => r.action)
  assert(aud.join() === 'daycare.created,daycare.updated', aud.join())
  // It shows in the public directory straight away.
  await pg.exec('set role anon')
  try {
    const pub = await pg.query(`select band from public.directory_waitlist_bands() where daycare_id = '${id}'`)
    assert(pub.rows[0].band === 'none', 'public sees it')
  } finally {
    await pg.exec('reset role')
  }
})

await test('daycare onboarding refuses non-IT callers, a missing name and impossible capacities', async () => {
  await expectError(as(U.rhoda, `select public.save_daycare(null, $1::jsonb)`, [JSON.stringify(QIMMIQ)]), 'IT administrator')
  await expectError(as(U.will, `select public.save_daycare(null, $1::jsonb)`, [JSON.stringify({ ...QIMMIQ, name: ' ' })]), 'needs a name')
  await expectError(as(U.will, `select public.save_daycare(null, $1::jsonb)`, [JSON.stringify({ ...QIMMIQ, capacity: { infant: -1 } })]), 'capacity')
  await expectError(as(U.will, `select public.save_daycare(null, $1::jsonb)`, [JSON.stringify({ ...QIMMIQ, capacity: { infant: 1.5 } })]), 'capacity')
  await expectError(as(U.will, `select public.save_daycare('10000000-0000-4000-8000-0000000000ff', $1::jsonb)`, [JSON.stringify(QIMMIQ)]), 'no such daycare')
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select public.save_daycare(null, '{}'::jsonb)`), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
})

// --- policy template library editing (00021; persona review #6) -------------
const ELDERS = { name: ' Elders First ', description: ' Grandchildren of elders ', tiers: [{ kind: 'general', label: ' Elders’ grandchildren ', description: ' ' }] }
await test('IT adds, edits and removes a policy template, audited, without touching daycare rules', async () => {
  const rulesBefore = (await pg.query(`select count(*)::int as n, string_agg(label, ',' order by daycare_id, sort_order) as l from public.daycare_tiers`)).rows[0]
  const id = (await as(U.will, `select public.save_template(null, $1::jsonb) as id`, [JSON.stringify(ELDERS)])).rows[0].id
  const row = (await pg.query(`select name, description, tiers from public.policy_templates where id = '${id}'`)).rows[0]
  assert(row.name === 'Elders First' && row.description === 'Grandchildren of elders', JSON.stringify(row))
  assert(JSON.stringify(row.tiers) === JSON.stringify([{ kind: 'general', label: 'Elders’ grandchildren' }]), JSON.stringify(row.tiers))
  const sib = (await pg.query(`select id, tiers from public.policy_templates where name = 'Siblings First'`)).rows[0]
  const edited = { name: 'siblings first', description: 'Siblings, then everyone', tiers: [...sib.tiers, { kind: 'general', label: 'Everyone else' }] }
  await as(U.will, `select public.save_template('${sib.id}', $1::jsonb, $2::jsonb)`, [JSON.stringify(edited), JSON.stringify(await templateAsListed(sib.id))])
  const sibAfter = (await pg.query(`select tiers from public.policy_templates where id = '${sib.id}'`)).rows[0]
  assert(sibAfter.tiers.length === 2 && sibAfter.tiers[1].label === 'Everyone else', JSON.stringify(sibAfter))
  await as(U.will, `select public.remove_template('${id}')`)
  assert(Number((await pg.query(`select count(*) from public.policy_templates where id = '${id}'`)).rows[0].count) === 0, 'removed')
  const rulesAfter = (await pg.query(`select count(*)::int as n, string_agg(label, ',' order by daycare_id, sort_order) as l from public.daycare_tiers`)).rows[0]
  assert(rulesAfter.n === rulesBefore.n && rulesAfter.l === rulesBefore.l, 'daycare rules untouched')
  const aud = (await as(U.will, `select action from audit_log where action like 'template.%' order by id`)).rows.map((r) => r.action)
  assert(aud.join() === 'template.created,template.updated,template.removed', aud.join())
  // Anyone can still read the library (daycares pick from it).
  await pg.exec('set role anon')
  try {
    const pub = await pg.query(`select name from public.policy_templates where id = '${sib.id}'`)
    assert(pub.rows[0].name === 'siblings first', 'anon reads templates')
  } finally {
    await pg.exec('reset role')
  }
})

await test('template editing refuses non-IT callers, missing names, duplicates and impossible tiers', async () => {
  const save = (who, t, id = 'null') => as(who, `select public.save_template(${id}, $1::jsonb)`, [JSON.stringify(t)])
  const anyId = (await pg.query(`select id from public.policy_templates limit 1`)).rows[0].id
  await expectError(save(U.rhoda, ELDERS), 'IT administrator')
  await expectError(as(U.rhoda, `select public.remove_template('${anyId}')`), 'IT administrator')
  await expectError(save(U.will, { ...ELDERS, name: '  ' }), 'needs a name')
  await expectError(save(U.will, { ...ELDERS, name: 'general fifo' }), 'already exists')
  await expectError(save(U.will, { ...ELDERS, tiers: [] }), '1 to 6 tiers')
  await expectError(save(U.will, { ...ELDERS, tiers: Array(7).fill(ELDERS.tiers[0]) }), '1 to 6 tiers')
  await expectError(save(U.will, { ...ELDERS, tiers: 'general' }), '1 to 6 tiers')
  await expectError(save(U.will, { ...ELDERS, tiers: [{ kind: 'vip', label: 'VIP' }] }), 'unknown tier kind')
  await expectError(save(U.will, { ...ELDERS, tiers: [{ label: 'No kind' }] }), 'unknown tier kind')
  await expectError(save(U.will, { ...ELDERS, tiers: ['general'] }), 'unknown tier kind')
  await expectError(save(U.will, { ...ELDERS, tiers: [{ kind: 'sibling', label: ' ' }] }), 'needs a label')
  await expectError(save(U.will, ELDERS, `'10000000-0000-4000-8000-0000000000ff'`), 'no such template')
  await expectError(as(U.will, `select public.remove_template('10000000-0000-4000-8000-0000000000ff')`), 'no such template')
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select public.save_template(null, '{}'::jsonb)`), 'permission denied')
    await expectError(pg.query(`select public.remove_template('${anyId}')`), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
})

// --- audit log search and export (00022; persona review #14) ----------------
await test('IT searches the audit log by actor, action and Iqaluit day, a page at a time', async () => {
  const stranger = '10000000-0000-4000-8000-0000000000aa'
  await pg.exec(`
    insert into public.audit_log (actor, action, detail, created_at) values
      ('${U.will}', 'test.boundary', 'late on the 14th in Iqaluit', '2026-01-15 04:30:00+00'),
      ('${U.will}', 'test.boundary', 'early on the 15th in Iqaluit', '2026-01-15 05:30:00+00'),
      (null, 'test.system', 'a job', '2026-01-16 12:00:00+00'),
      ('${stranger}', 'test.page', 'p1', '2026-01-17 12:00:00+00'),
      ('${U.will}', 'test.page', 'p2', '2026-01-17 12:01:00+00'),
      ('${U.will}', 'test.page', 'p3', '2026-01-17 12:02:00+00'),
      ('${U.will}', 'test.page', 'p4', '2026-01-17 12:03:00+00'),
      ('${U.will}', 'test.page', 'p5', '2026-01-17 12:04:00+00');
  `)
  const search = async (filter, offset = 0, limit = 50) =>
    (await as(U.will, `select public.audit_search($1::jsonb, $2, $3) as r`, [JSON.stringify(filter), offset, limit])).rows[0].r
  const from15 = await search({ action: 'test.boundary', from: '2026-01-15' })
  assert(from15.total === 1 && from15.rows[0].detail === 'early on the 15th in Iqaluit', JSON.stringify(from15))
  const to14 = await search({ action: 'test.boundary', to: '2026-01-14' })
  assert(to14.total === 1 && to14.rows[0].detail === 'late on the 14th in Iqaluit', JSON.stringify(to14))
  const sys = await search({ actor: 'system', action: 'test.system' })
  assert(sys.total === 1 && sys.rows[0].actor === 'system' && sys.rows[0].actorName === 'system', JSON.stringify(sys))
  const mine = await search({ actor: U.will, action: 'test.page' })
  assert(mine.total === 4 && mine.rows.every((r) => r.actorName === 'Will Thomas'), JSON.stringify(mine))
  const page = await search({ action: 'test.page' }, 2, 2)
  assert(page.total === 5 && page.rows.map((r) => r.detail).join() === 'p3,p2', JSON.stringify(page.rows))
  const last = await search({ action: 'test.page' }, 4, 2)
  assert(last.rows.length === 1 && last.rows[0].actorName === stranger, 'unknown actors show their id')
  assert(page.actions.includes('test.page') && page.actions.includes('test.system'), 'every action listed')
  assert(JSON.stringify(page.actions) === JSON.stringify([...page.actions].sort()), 'actions sorted')
  const everything = await search({})
  const n = Number((await pg.query('select count(*) from public.audit_log')).rows[0].count)
  assert(everything.total === n && everything.rows.length === Math.min(50, n), 'no filter: everything, one page')
})

await test('IT exports matching audit entries, and the export is itself audited', async () => {
  const rows = (await as(U.will, `select public.audit_export($1::jsonb) as r`, [JSON.stringify({ action: 'test.page', from: '2026-01-01' })])).rows[0].r
  assert(rows.length === 5 && rows[0].detail === 'p5' && rows[4].detail === 'p1', JSON.stringify(rows.map((r) => r.detail)))
  const logged = (await pg.query(`select actor, detail from public.audit_log where action = 'audit.exported' order by id desc limit 1`)).rows[0]
  assert(logged.actor === U.will && logged.detail === 'Audit log exported: 5 entries; filters: action=test.page, from=2026-01-01', JSON.stringify(logged))
  await as(U.will, `select public.audit_export('{}'::jsonb)`)
  const plain = (await pg.query(`select detail from public.audit_log where action = 'audit.exported' order by id desc limit 1`)).rows[0]
  assert(/^Audit log exported: \d+ entries$/.test(plain.detail), plain.detail)
})

await test('audit search and export are for IT only and refuse bad pages and dates', async () => {
  await expectError(as(U.rhoda, `select public.audit_search('{}'::jsonb)`), 'IT administrator')
  await expectError(as(U.josh, `select public.audit_export('{}'::jsonb)`), 'IT administrator')
  await expectError(as(U.will, `select public.audit_search('{}'::jsonb, -1, 50)`), 'page out of range')
  await expectError(as(U.will, `select public.audit_search('{}'::jsonb, 0, 0)`), 'page out of range')
  await expectError(as(U.will, `select public.audit_search('{}'::jsonb, 0, 201)`), 'page out of range')
  await expectError(as(U.will, `select public.audit_search('{"from": "2026-1-5"}'::jsonb)`), 'YYYY-MM-DD')
  await expectError(as(U.will, `select public.audit_search('{"to": "2026-02-30"}'::jsonb)`), 'YYYY-MM-DD')
  await expectError(as(U.will, `select * from app.audit_filtered('{}'::jsonb)`), 'permission denied')
  const before = Number((await pg.query(`select count(*) from public.audit_log where action = 'audit.exported'`)).rows[0].count)
  await expectError(as(U.rhoda, `select public.audit_export('{}'::jsonb)`), 'IT administrator')
  const after = Number((await pg.query(`select count(*) from public.audit_log where action = 'audit.exported'`)).rows[0].count)
  assert(before === after, 'a refused export leaves no entry')
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select public.audit_search('{}'::jsonb)`), 'permission denied')
    await expectError(pg.query(`select public.audit_export('{}'::jsonb)`), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
})

// --- friendly offer deadline (00023; copy pass) ------------------------------
await test('offer notifications give the deadline in words, on Iqaluit time, like the demo engine', async () => {
  const words = async (iso) => (await pg.query(`select app.offer_deadline_text($1::timestamptz) as t`, [iso])).rows[0].t
  // The same three cases as offerDeadlineText() in waitlist.test.ts.
  assert((await words('2026-12-31T00:08:00Z')) === 'Wed 30 Dec at 7:08 p.m.', await words('2026-12-31T00:08:00Z'))
  assert((await words('2026-09-15T16:00:00Z')) === 'Tue 15 Sep at 12:00 p.m.', await words('2026-09-15T16:00:00Z'))
  assert((await words('2026-07-01T04:05:00Z')) === 'Wed 1 Jul at 12:05 a.m.', await words('2026-07-01T04:05:00Z'))
  // Whatever the server's own time zone.
  await pg.exec(`set timezone = 'Asia/Tokyo'`)
  try {
    assert((await words('2026-12-31T00:08:00Z')) === 'Wed 30 Dec at 7:08 p.m.', 'server time zone ignored')
  } finally {
    await pg.exec(`reset timezone`)
  }
  const offers = (await pg.query(`select n.body, o.expires_at from public.notifications n
      join public.children c on c.parent_user_id = n.user_id
      join public.offers o on o.child_id = c.id
     where n.event = 'offer' and n.created_at >= o.created_at
     order by o.created_at desc, n.created_at limit 1`)).rows
  assert(offers.length === 1, 'an offer notification exists')
  // The deadline's "p.m." ends the sentence: no second full stop (00032).
  const expected = `Sign in to respond by ${await words(offers[0].expires_at.toISOString())}`
  assert(offers[0].body === `You have a daycare offer waiting. ${expected}` || offers[0].body.startsWith(`You have a daycare offer waiting. ${expected} An earlier`), `${offers[0].body} / ${expected}`)
  assert(!/\d{4}-\d{2}-\d{2}/.test(offers[0].body), 'no ISO date')
})

// --- app helpers closed to clients (00024) -----------------------------------
await test('clients cannot run the app schema’s definer helpers, only the RLS predicates', async () => {
  // The only security-definer functions in app that client roles may run:
  // the predicates RLS policies call as the caller.
  const PREDICATES = ['daycare_knows_child', 'entry_daycare', 'has_grant', 'is_funder', 'is_it_admin', 'is_parent_of', 'works_at']
  const open = (await pg.query(`
    select p.proname, has_function_privilege('anon', p.oid, 'execute') anon_x
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'app' and p.prosecdef
       and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
     order by 1`)).rows.map((r) => r.proname)
  assert(JSON.stringify(open) === JSON.stringify(PREDICATES), `open definer helpers: ${open.join(', ')}`)
  const entry = (await pg.query(`select id from public.waitlist_entries where status = 'active' limit 1`)).rows[0].id
  const daycare = (await pg.query(`select id from public.daycares limit 1`)).rows[0].id
  for (const sql of [
    `select app.release_entry('${entry}')`,
    `select app.audit('forged', 'not me')`,
    `select app.notify('${U.leah}', 'offer', 'fake offer')`,
    `select * from app.ordered_entries('${daycare}')`,
  ]) {
    await expectError(as(U.leah, sql), 'permission denied')
    await expectError(as(U.will, sql), 'permission denied')
  }
  assert((await pg.query(`select status from public.waitlist_entries where id = '${entry}'`)).rows[0].status === 'active', 'entry untouched')
  // The RPCs that use them still work (they run as the owner).
  const pos = await as(U.leah, `select count(*)::int n from public.waitlist_entries`)
  assert(pos.rows[0].n >= 0, 'RLS predicates still callable')
})

// --- age group "now" on Iqaluit's date (00025) -------------------------------
await test('a child’s age group now follows Iqaluit’s date, not the server’s', async () => {
  let distinguished = false
  try {
    for (const tz of ['Pacific/Kiritimati', 'Etc/GMT+12', 'Asia/Tokyo', 'UTC']) {
      await pg.exec(`set timezone = '${tz}'`)
      const r = (await pg.query(`select current_date::text cd, app.today()::text td`)).rows[0]
      if (r.cd === r.td) continue
      // 18 (or 36) months before the later date: the next group on that day,
      // not the day before. Both, because some dates have no such birthday
      // at 18 months (the evening of Dec 30, Iqaluit time: there's no June 31,
      // so "18 months before Dec 31" is June 30, already 18 months on Dec 30);
      // 36 months back is the same month, so one of the two always has one.
      const later = r.cd > r.td ? r.cd : r.td
      for (const months of [18, 36]) {
        const dob = (await pg.query(`select ($1::date - make_interval(months => $2))::date::text d`, [later, months])).rows[0].d
        const got = (await pg.query(
          `select app.age_group($1::date)::text g, app.age_group($1::date, app.today())::text want, app.age_group($1::date, current_date)::text server`,
          [dob]
        )).rows[0]
        assert(got.g === got.want, JSON.stringify({ tz, months, ...r, dob, ...got }))
        if (got.want !== got.server) distinguished = true
      }
    }
  } finally {
    await pg.exec('reset timezone')
  }
  assert(distinguished, 'no time zone put the server on a different date from Iqaluit')
})

// --- the IT panel's RPCs answer to the names the adapter sends ---------------
await test('IT RPCs accept the named arguments src/backend/supabase.ts sends (PostgREST calls by name)', async () => {
  // Same names and shapes as the adapter's rpc() calls, so renaming a
  // parameter in SQL breaks this test, not production.
  const id = (await as(U.will, `select public.save_daycare(p_id => null, p_profile => $1::jsonb) as id`, [JSON.stringify({ name: 'Named Args Daycare', capacity: { infant: 0, toddler: 1, preschool: 1 } })])).rows[0].id
  await as(U.will, `select public.save_daycare(p_id => $1::uuid, p_profile => $2::jsonb, p_based_on => $3::jsonb)`, [id, JSON.stringify({ name: 'Named Args Daycare', capacity: { infant: 1, toddler: 1, preschool: 1 } }), JSON.stringify(await daycareAsListed(id))])
  const tpl = (await as(U.will, `select public.save_template(p_id => null, p_template => $1::jsonb) as id`, [JSON.stringify({ name: 'Named Args Template', description: '', tiers: [{ kind: 'general', label: 'Everyone' }] })])).rows[0].id
  await as(U.will, `select public.remove_template(p_id => $1::uuid)`, [tpl])
  const page = (await as(U.will, `select public.audit_search(p_filter => $1::jsonb, p_offset => 0, p_limit => 50) as r`, [JSON.stringify({ action: 'template.removed' })])).rows[0].r
  assert(page.total >= 1 && Array.isArray(page.rows) && Array.isArray(page.actions), JSON.stringify(page).slice(0, 200))
  const rows = (await as(U.will, `select public.audit_export(p_filter => $1::jsonb) as r`, [JSON.stringify({ action: 'daycare.updated' })])).rows[0].r
  assert(Array.isArray(rows) && rows.length >= 1, 'export by name')
  await as(U.will, `select public.grant_role(p_user => $1::uuid, p_role => 'staff', p_daycare => $2::uuid)`, [U.marc, id])
  await as(U.will, `select public.revoke_role(p_user => $1::uuid, p_role => 'staff', p_daycare => $2::uuid)`, [U.marc, id])
})

// --- every rpc() in the Supabase adapter matches a real function -------------
await test('every rpc() call in src/backend/supabase.ts names a public function, its arguments, and is callable', async () => {
  const src = readFileSync(join(here, '..', '..', 'src', 'backend', 'supabase.ts'), 'utf8')
  const calls = []
  // A type argument never holds parentheses, so a match can't run on from
  // rpc<T>(fn…) in the helper's own definition to some later <X>('name').
  const re = /\brpc(?:<[^()]*?>)?\(\s*'([a-z_]+)'/g
  let m
  while ((m = re.exec(src))) {
    let i = re.lastIndex
    while (/\s/.test(src[i])) i++
    const keys = []
    if (src[i] === ',') {
      i++
      while (/\s/.test(src[i])) i++
      if (src[i] === '{') {
        // Top-level keys of the object literal.
        let depth = 0, seg = ''
        for (; i < src.length; i++) {
          const c = src[i]
          if ('{(['.includes(c)) { depth++; if (depth === 1) continue }
          if ('})]'.includes(c)) { depth--; if (depth === 0) { keys.push(seg); break } }
          if (depth === 1 && c === ',') { keys.push(seg); seg = ''; continue }
          if (depth >= 1) seg += c
        }
      }
    }
    calls.push({ fn: m[1], keys: keys.map((k) => k.trim()).filter(Boolean).map((k) => k.match(/^([A-Za-z_]\w*)/)[1]) })
  }
  assert(calls.length >= 25, `found only ${calls.length} rpc calls`)
  const problems = []
  for (const { fn, keys } of calls) {
    const procs = (await pg.query(`
      select p.oid, p.proargnames, p.proargmodes, p.pronargs, p.pronargdefaults,
             has_function_privilege('authenticated', p.oid, 'execute') auth_x,
             has_function_privilege('anon', p.oid, 'execute') anon_x
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = $1`, [fn])).rows
    if (!procs.length) { problems.push(`${fn}: no such public function`); continue }
    const fits = procs.some((pr) => {
      const names = (pr.proargnames ?? []).filter((_, k) => !pr.proargmodes || ['i', 'b', 'v'].includes(pr.proargmodes[k])).slice(0, pr.pronargs)
      const required = names.slice(0, names.length - pr.pronargdefaults)
      const anonOk = !fn.startsWith('directory_') || pr.anon_x
      return keys.every((k) => names.includes(k)) && required.every((r) => keys.includes(r)) && pr.auth_x && anonOk
    })
    if (!fits) problems.push(`${fn}(${keys.join(', ')}) vs ${procs.map((pr) => `(${(pr.proargnames ?? []).join(', ')}) defaults=${pr.pronargdefaults} auth=${pr.auth_x} anon=${pr.anon_x}`).join(' | ')}`)
  }
  assert(problems.length === 0, problems.join('; '))
})

// --- signed-out visitors can call only the directory's functions (00026) -----
await test('anon can execute only the directory functions in public', async () => {
  const open = (await pg.query(`
    select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') order by 1`)).rows.map((r) => r.proname)
  assert(JSON.stringify(open) === JSON.stringify(['directory_availability', 'directory_waitlist_bands']), `anon can run: ${open.join(', ')}`)
  const entry = (await pg.query(`select id from public.waitlist_entries where status = 'active' limit 1`)).rows[0].id
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select public.make_offer('${entry}')`), 'permission denied')
    await expectError(pg.query(`select public.funder_overview()`), 'permission denied')
    const dir = await pg.query(`select count(*)::int n from public.directory_waitlist_bands()`)
    assert(dir.rows[0].n > 0, 'the directory still answers visitors')
  } finally {
    await pg.exec('reset role')
  }
  // Signed-in users keep what they had.
  const pos = await as(U.leah, `select count(*)::int n from public.application_positions((select id from public.applications where child_id in (select id from public.children where parent_user_id = '${U.leah}') limit 1))`)
  assert(pos.rows[0].n >= 0, 'parents can still read their positions')
})

// --- IT changes always audited (00027) ---------------------------------------
await test('settings and form changes are audited; IT tables are written only through audited RPCs', async () => {
  const last = async (action) => (await pg.query(`select actor, detail from public.audit_log where action = $1 order by id desc limit 1`, [action])).rows[0]
  await as(U.will, `update public.settings set offer_window_days = 10, grace_days = grace_days where id`)
  let a = await last('settings.updated')
  assert(a && a.actor === U.will && a.detail === 'Settings: offerWindowDays 7 → 10', JSON.stringify(a))
  const before = Number((await pg.query(`select count(*) from public.audit_log where action = 'settings.updated'`)).rows[0].count)
  await as(U.will, `update public.settings set offer_window_days = 10 where id`)
  const after = Number((await pg.query(`select count(*) from public.audit_log where action = 'settings.updated'`)).rows[0].count)
  assert(before === after, 'no entry when nothing changed')
  await as(U.will, `update public.settings set offer_window_days = 7 where id`)
  const v = Number((await pg.query(`select max(version) v from public.form_schemas`)).rows[0].v) + 1
  await as(U.will, `insert into public.form_schemas (version, fields) select ${v}, fields from public.form_schemas order by version desc limit 1`)
  a = await last('form.updated')
  assert(a && a.actor === U.will && a.detail === `Form schema v${v}`, JSON.stringify(a))
  // No way round the audited RPCs.
  const dc = (await pg.query(`select id from public.daycares limit 1`)).rows[0].id
  for (const sql of [
    `update public.daycares set name = 'Sneaky' where id = '${dc}'`,
    `insert into public.policy_templates (name, tiers) values ('Sneaky', '[]')`,
    `insert into public.role_grants (user_id, role) values ('${U.marc}', 'it_admin')`,
    `delete from public.daycare_tiers where daycare_id = '${dc}'`,
  ]) await expectError(as(U.will, sql), 'permission denied')
  await expectError(as(U.rhoda, `delete from public.daycare_tiers where daycare_id = '${AAKULUK}'`), 'permission denied')
  assert((await pg.query(`select count(*)::int n from public.role_grants where user_id = '${U.marc}' and role = 'it_admin'`)).rows[0].n === 0, 'no sneaky grant')
  // The RPCs still write.
  await as(U.rhoda, `select public.set_daycare_tiers('${AAKULUK}', (select jsonb_agg(jsonb_build_object('kind', kind, 'label', label) order by sort_order) from public.daycare_tiers where daycare_id = '${AAKULUK}'), ${currentTierIds})`)
})

// --- outreach consent audited (00028) ----------------------------------------
await test('a parent flagging or unflagging outreach consent is audited under their name', async () => {
  const last = async () => (await pg.query(`select actor, action, detail from public.audit_log where action like 'outreach.%' order by id desc limit 1`)).rows[0]
  await as(U.marc, `update public.profiles set willing_to_start_daycare = null where id = '${U.marc}'`)
  const before = Number((await pg.query(`select count(*) from public.audit_log where action like 'outreach.%'`)).rows[0].count)
  await as(U.marc, `update public.profiles set willing_to_start_daycare = now() where id = '${U.marc}'`)
  let a = await last()
  assert(a.actor === U.marc && a.action === 'outreach.flagged' && a.detail === 'Parent flagged as willing to start a daycare', JSON.stringify(a))
  await as(U.marc, `update public.profiles set willing_to_start_daycare = now() where id = '${U.marc}'`)
  await as(U.marc, `update public.profiles set mobile = '+18670000000' where id = '${U.marc}'`)
  await as(U.marc, `update public.profiles set willing_to_start_daycare = null where id = '${U.marc}'`)
  a = await last()
  assert(a.actor === U.marc && a.action === 'outreach.unflagged', JSON.stringify(a))
  const after = Number((await pg.query(`select count(*) from public.audit_log where action like 'outreach.%'`)).rows[0].count)
  assert(after - before === 2, `one entry per change of consent, got ${after - before}`)
})

// --- review fixes (00029) ----------------------------------------------------
await test('daycare and template text is tidied like the engine; a missing capacity is refused', async () => {
  const id = (await as(U.will, `select public.save_daycare(null, $1::jsonb) as id`, [JSON.stringify({ name: ' Kiv Daycare\t', description: 'Line one\n\n', address: '\u00a02 Road ', languages: ['Inuktitut\n', ' '], capacity: { infant: 0, toddler: 2, preschool: 2 } })])).rows[0].id
  const d = (await pg.query(`select name, description, address, languages from public.daycares where id = '${id}'`)).rows[0]
  assert(d.name === 'Kiv Daycare' && d.description === 'Line one' && d.address === '2 Road' && d.languages.join() === 'Inuktitut', JSON.stringify(d))
  await expectError(as(U.will, `select public.save_daycare(null, $1::jsonb)`, [JSON.stringify({ name: 'No Capacity' })]), 'capacity')
  await expectError(as(U.will, `select public.save_daycare(null, $1::jsonb)`, [JSON.stringify({ name: 'Part Capacity', capacity: { infant: 1, toddler: 1 } })]), 'capacity')
  await as(U.will, `select public.save_template(null, $1::jsonb)`, [JSON.stringify({ name: 'Tidy Template\n', description: ' x \n', tiers: [{ kind: 'general', label: 'Everyone\t', description: '\n' }] })])
  const t = (await pg.query(`select name, description, tiers from public.policy_templates where name like 'Tidy%'`)).rows[0]
  assert(t.name === 'Tidy Template' && t.description === 'x' && JSON.stringify(t.tiers) === '[{"kind":"general","label":"Everyone"}]', JSON.stringify(t))
  await expectError(as(U.will, `select public.save_template(null, $1::jsonb)`, [JSON.stringify({ name: 'tidy template\t', tiers: [{ kind: 'general', label: 'E' }] })]), 'already exists')
})

// --- privacy fixes from an independent review (00030) ------------------------
await test('the funder’s waiting total never undoes an age group’s "<5"', async () => {
  const shown = async (i, t, p, total) => (await pg.query(`select app.waiting_total_shown($1, $2, $3, $4) v`, [i, t, p, total])).rows[0].v
  // The same cases as childrenWaitingShown() in waitlist.test.ts.
  assert((await shown(6, 5, 2, 13)) === null, 'one suppressed group')
  assert((await shown(6, 1, 1, 8)) === null, 'two summing to 2')
  assert((await shown(6, 4, 4, 14)) === null, 'two summing to 8')
  assert((await shown(6, 2, 3, 11)) === '11', 'two summing to 5')
  assert((await shown(2, 2, 3, 7)) === '7', 'three summing to 7')
  assert((await shown(1, 1, 1, 3)) === '<5', 'small total')
  assert((await shown(6, 5, 0, 11)) === '11', 'none suppressed')
  assert((await shown(0, 0, 0, 0)) === '0', 'nobody waiting')
  const o = (await as(U.meeka, `select public.funder_overview() o`)).rows[0].o
  const n = (k) => { const v = o.waitlistByAgeGroup?.[k]; return v === '<5' ? null : Number(v ?? 0) }
  const hidden = ['infant', 'toddler', 'preschool'].filter((k) => n(k) === null)
  if (o.childrenWaiting !== null && o.childrenWaiting !== '<5' && hidden.length) {
    const s = Number(o.childrenWaiting) - ['infant', 'toddler', 'preschool'].reduce((a, k) => a + (n(k) ?? 0), 0)
    assert(s >= hidden.length + 3 && s <= 4 * hidden.length - 3, `total ${o.childrenWaiting} would reveal: ${JSON.stringify(o.waitlistByAgeGroup)}`)
  }
})

await test('after re-applying, only the new application’s daycares can read the child', async () => {
  const SIKU_STAFF = '00000000-0000-4000-8000-0000000000a1'
  await pg.exec(`
    insert into public.profiles (id, name, email) values ('${SIKU_STAFF}', 'Siku Staff', 'staff@siku.example');
    insert into public.role_grants (user_id, role, daycare_id) values ('${SIKU_STAFF}', 'staff', '${SIKU}');`)
  // Jon was on Siku's list (marked ineligible), then re-applied to Ukiuq only.
  const jonChild = (await as(PAUL, `select child_id from waitlist_entries where application_id = '${jon.app}'`)).rows[0].child_id
  const sees = async (who, child) => (await as(who, `select count(*)::int n from public.children where id = '${child}'`)).rows[0].n === 1
  assert(!(await sees(SIKU_STAFF, jonChild)), 'Siku no longer reads Jon’s new answers')
  assert(await sees(U.will, jonChild), 'Ukiuq (Will is its admin) still does')
  // Bea re-applied to Siku and Ukiuq: Siku still knows her.
  const beaChild = (await as(PAUL, `select child_id from waitlist_entries where application_id = '${bea.app}'`)).rows[0].child_id
  assert(await sees(SIKU_STAFF, beaChild), 'a daycare on the latest application keeps access')
})

await test('an IT administrator can’t grant themselves a role', async () => {
  await expectError(as(U.will, `select public.grant_role('${U.will}', 'staff', '${AAKULUK}')`), 'grant yourself')
  await expectError(as(U.will, `select public.grant_role('${U.will}', 'funder')`), 'grant yourself')
  assert((await pg.query(`select count(*)::int n from public.role_grants where user_id = '${U.will}' and role = 'staff' and daycare_id = '${AAKULUK}'`)).rows[0].n === 0, 'no self-grant')
  // Another IT administrator still can (Meeka was made one earlier).
  await as(U.meeka, `select public.grant_role('${U.will}', 'staff', '${AAKULUK}')`)
  await as(U.meeka, `select public.revoke_role('${U.will}', 'staff', '${AAKULUK}')`)
})

// --- race fixes (00031) -----------------------------------------------------
await test('a child can’t end up with two open applications; racing RPCs take locks', async () => {
  // PGlite has one connection, so real concurrency can't run here: check the
  // backstop index, and that each function takes its lock.
  const open = (await pg.query(`select child_id from public.applications where status = 'pending' limit 1`)).rows[0].child_id
  await expectError(pg.query(`insert into public.applications (child_id) values ('${open}')`), 'applications_one_open_per_child')
  const def = async (sig) => (await pg.query(`select pg_get_functiondef($1::regprocedure) d`, [sig])).rows[0].d
  assert(/from public\.children where id = p_child for update/.test(await def('public.reapply(uuid, date, jsonb, jsonb, uuid[], uuid)')), 'reapply locks the child')
  assert(/from public\.applications where id = v_app for update/.test(await def('public.accept_offer(uuid, uuid[])')), 'accept_offer locks the application')
  assert(/where role = 'it_admin' for update/.test(await def('public.revoke_role(uuid, app.role, uuid)')), 'revoke_role locks the IT rows')
})

// --- offer deadline reminders (00032) ---------------------------------------
async function remindSweep() {
  await pg.exec('set role service_role')
  try {
    return (await pg.query('select public.remind_expiring_offers() as n')).rows[0].n
  } finally {
    await pg.exec('reset role')
  }
}
const offerTimes = (id, created, expires) =>
  pg.exec(`update public.offers set created_at = now() - interval '${created}', expires_at = now() + interval '${expires}' where id = '${id}'`)
const remindedAt = async (id) => (await pg.query(`select reminded_at from public.offers where id = '${id}'`)).rows[0].reminded_at
const paulsReminders = async () =>
  (await as(PAUL, `select body from notifications where event = 'offer_reminder' order by created_at, id`)).rows.map((r) => r.body)

const eva = await paulApplies('Evie Akavak', [UKIUQ]) // not 'Eva': one record per child (00050)
let evaOffer
await test('the reminder sweep is for the scheduled job only', async () => {
  await expectError(as(PAUL, 'select public.remind_expiring_offers()'), 'permission denied')
  await expectError(as(U.will, 'select public.remind_expiring_offers()'), 'permission denied')
})

await test('a deadline reminder goes out once, when less than a day is left', async () => {
  evaOffer = await offer(eva.entry[UKIUQ])
  await remindSweep()
  assert((await remindedAt(evaOffer)) === null, 'a fresh 7-day offer gets no reminder')
  await offerTimes(evaOffer, '6 days 1 hour', '23 hours')
  assert((await remindSweep()) >= 1, 'the sweep reminds')
  assert((await remindedAt(evaOffer)) !== null, 'reminded_at set')
  const deadline = (await pg.query(`select app.offer_deadline_text(expires_at) d from public.offers where id = '${evaOffer}'`)).rows[0].d
  const sent = await paulsReminders()
  assert(sent.length === 1, `one reminder: ${sent.length}`)
  assert(sent[0] === `Reminder: you have less than a day to answer your daycare offer. Sign in to respond by ${deadline}`, `wording: ${sent[0]}`)
  assert(!/Evie|Akavak|Ukiuq/.test(sent[0]), 'no names in the body')
  await remindSweep()
  assert((await paulsReminders()).length === 1, 'not sent twice')
  const doubled = (await pg.query(`select body from public.notifications where body like '%..%'`)).rows
  assert(doubled.length === 0, `no notification ends a sentence twice: ${doubled[0]?.body}`)
})

await test('reminder boundaries: exactly a day left and a day old, yes; a 1-day window, an answer or an overdue offer, no', async () => {
  const fia = await paulApplies('Fia Akavak', [UKIUQ])
  const o = await offer(fia.entry[UKIUQ])
  await offerTimes(o, '23 hours 59 minutes', '1 minute') // a 1-day window, near its end
  await remindSweep()
  assert((await remindedAt(o)) === null, '1-day window: no reminder')
  await pg.exec('begin')
  try {
    // A 2-day window, halfway: the same boundaries as the engine. One
    // transaction, so now() is the same moment on both sides of each boundary.
    await pg.exec(`update public.offers set created_at = now() - interval '24 hours', expires_at = now() + interval '24 hours' where id = '${o}'`)
    await pg.exec(`select public.remind_expiring_offers()`)
    assert((await remindedAt(o)) !== null, 'exactly a day left, sent exactly a day ago: reminded')
  } finally {
    await pg.exec('rollback')
  }
  await offerTimes(o, '6 days', '12 hours')
  await as(PAUL, `select public.decline_offer('${o}')`)
  await remindSweep()
  assert((await remindedAt(o)) === null, 'a declined offer gets no reminder')
  const gus = await paulApplies('Gil Akavak', [UKIUQ])
  const late = await offer(gus.entry[UKIUQ])
  await pg.exec(`update public.offers set created_at = now() - interval '8 days', expires_at = now() - interval '1 minute' where id = '${late}'`)
  await remindSweep()
  assert((await remindedAt(late)) === null, 'past the deadline, not yet swept: no reminder')
  assert((await status('offers', late)) === 'open', 'and the reminder sweep doesn’t expire it')
})

await test('a second offer’s reminder repeats the last-chance warning', async () => {
  await lapse(evaOffer) // Eva misses the first: passed over, keeps her place
  const second = await offer(eva.entry[UKIUQ])
  await offerTimes(second, '6 days 12 hours', '12 hours')
  await remindSweep()
  const sent = await paulsReminders()
  assert(sent.length === 2, `two reminders now: ${sent.length}`)
  assert(/^Reminder: .* An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist\.$/.test(sent[1]), `warning: ${sent[1]}`)
})

// --- holding-fee renewal and grace (00033) ------------------------------------
async function feeSweep() {
  await pg.exec('set role service_role')
  try {
    return (await pg.query('select public.sweep_holding_fees() as n')).rows[0].n
  } finally {
    await pg.exec('reset role')
  }
}
// Paul's child accepts a lower-ranked offer, keeping the places above it.
async function feeFor(name, ranked, accept, keep) {
  const kid = await paulApplies(name, ranked)
  const o = await offer(kid.entry[accept])
  await as(PAUL, `select public.accept_offer('${o}', array[${keep.map((d) => `'${kid.entry[d]}'`).join(',')}]::uuid[])`)
  const fee = (await as(PAUL, `select h.id from holding_fees h join applications a on a.child_id = h.child_id
    where a.id = '${kid.app}' and h.status = 'paid'`)).rows[0].id
  return { ...kid, fee }
}
const feeRow = async (id) => (await pg.query(`select status, term_start, term_end, reminded_at from public.holding_fees where id = '${id}'`)).rows[0]
const setFee = (id, sql) => pg.exec(`update public.holding_fees set ${sql} where id = '${id}'`)
const paulsFeeNotes = async (event) =>
  (await as(PAUL, `select body from notifications where event = '${event}' order by created_at, id`)).rows.map((r) => r.body)
const deadlineText = async (sql) => (await pg.query(`select app.offer_deadline_text(${sql}) d`)).rows[0].d

const hana = await feeFor('Hana Akavak', [SIKU, UKIUQ], UKIUQ, [SIKU])
await test('the fee sweep is for the scheduled job; only the family renews', async () => {
  await expectError(as(PAUL, 'select public.sweep_holding_fees()'), 'permission denied')
  await expectError(as(U.marc, `select public.renew_holding_fee('${hana.fee}')`), 'not your holding fee')
})

await test('a fee year: one reminder in the last 30 days, due at the end with the grace deadline', async () => {
  await setFee(hana.fee, `term_end = now() + interval '721 hours'`)
  await feeSweep()
  assert((await feeRow(hana.fee)).reminded_at === null, 'no reminder 30 days and an hour out')
  await setFee(hana.fee, `term_end = now() + interval '719 hours'`)
  await feeSweep()
  assert((await feeRow(hana.fee)).reminded_at !== null, 'reminded inside the last 30 days')
  const end = await deadlineText(`(select term_end from public.holding_fees where id = '${hana.fee}')`)
  await feeSweep()
  const reminders = await paulsFeeNotes('fee_renewal')
  assert(reminders.length === 1, `one reminder: ${reminders.length}`)
  assert(reminders[0] === `Your holding fee is due for renewal. Renew it by ${end} to keep your child on the waitlists you chose to keep. Sign in to renew.`, reminders[0])
  await setFee(hana.fee, `term_end = now() - interval '1 minute'`)
  await feeSweep()
  assert((await feeRow(hana.fee)).status === 'due', 'due once the year has ended')
  const graceEnd = await deadlineText(`(select term_end + interval '7 days' from public.holding_fees where id = '${hana.fee}')`)
  const due = await paulsFeeNotes('fee_due')
  assert(due.length === 1 && due[0] === `Your holding fee year has ended. Renew it by ${graceEnd} or your child comes off the waitlists you chose to keep. Their daycare spot stays as it is.`, due[0])
  assert((await status('waitlist_entries', hana.entry[SIKU])) === 'active', 'the place is kept through the grace period')
  for (const b of [...reminders, ...due]) assert(!/Hana|Akavak|Siku|Ukiuq/.test(b), `no names: ${b}`)
})

await test('once the grace period is over the fee lapses: the kept place is released, the family told', async () => {
  await setFee(hana.fee, `term_end = now() - interval '167 hours'`)
  await feeSweep()
  assert((await feeRow(hana.fee)).status === 'due', 'still in the grace period')
  await setFee(hana.fee, `term_end = now() - interval '168 hours'`)
  await feeSweep()
  assert((await feeRow(hana.fee)).status === 'lapsed', 'lapsed')
  assert((await status('waitlist_entries', hana.entry[SIKU])) === 'released', 'the kept place is released')
  assert((await paulsFeeNotes('fee_lapsed')).length === 1, 'the family is told')
  const a = (await pg.query(`select actor as actor_id, detail from public.audit_log where action = 'holdingFee.lapsed' order by id desc limit 1`)).rows[0]
  assert(a.actor_id === null && a.detail.includes(hana.fee) && /grace period/.test(a.detail), `audited as the system: ${JSON.stringify(a)}`)
  await expectError(as(PAUL, `select public.renew_holding_fee('${hana.fee}')`), 'has ended')
})

await test('fee boundaries match the engine: exactly 30 days left reminds, exactly the grace period lapses', async () => {
  const kim = await feeFor('Kit Akavak', [SIKU, UKIUQ], UKIUQ, [SIKU])
  // One transaction, so now() is the same moment on both sides.
  const inTx = async (sql, check) => {
    await pg.exec('begin')
    try {
      await pg.exec(sql)
      await pg.exec('set local role service_role; select public.sweep_holding_fees();')
      await pg.exec('reset role')
      await check()
    } finally {
      await pg.exec('rollback')
    }
  }
  await inTx(`update public.holding_fees set term_end = now() + interval '720 hours' where id = '${kim.fee}'`, async () =>
    assert((await feeRow(kim.fee)).reminded_at !== null, 'reminded at exactly 30 days left'))
  await inTx(`update public.holding_fees set term_end = now() where id = '${kim.fee}'`, async () =>
    assert((await feeRow(kim.fee)).status === 'due', 'due at exactly the end'))
  await inTx(`update public.holding_fees set status = 'due', term_end = now() - interval '168 hours' where id = '${kim.fee}'`, async () =>
    assert((await feeRow(kim.fee)).status === 'lapsed', 'lapsed at exactly 7 days after'))
  await inTx(`update public.holding_fees set status = 'due', term_end = now() - interval '168 hours' + interval '1 second' where id = '${kim.fee}'`, async () =>
    assert((await feeRow(kim.fee)).status === 'due', 'still due a second before'))
})

await test('renewing adds a year to the old end; too early, too late, or keeping nothing is refused', async () => {
  const ivy = await feeFor('Ida Akavak', [SIKU, UKIUQ], UKIUQ, [SIKU])
  await expectError(as(PAUL, `select public.renew_holding_fee('${ivy.fee}')`), 'too early')
  await setFee(ivy.fee, `term_end = now() + interval '10 days', reminded_at = now()`)
  const before = (await feeRow(ivy.fee)).term_end
  const until = (await as(PAUL, `select public.renew_holding_fee('${ivy.fee}') as t`)).rows[0].t
  const after = await feeRow(ivy.fee)
  assert(after.status === 'paid' && after.reminded_at === null, `renewed: ${JSON.stringify(after)}`)
  assert(after.term_start.getTime() === before.getTime(), 'the new year starts at the old end')
  assert(after.term_end.getTime() - before.getTime() === 365 * 86400000 && until.getTime() === after.term_end.getTime(), 'a year later, returned')
  const a = (await pg.query(`select actor as actor_id from public.audit_log where action = 'holdingFee.renewed' order by id desc limit 1`)).rows[0]
  assert(a.actor_id === PAUL, 'audited under the parent')
  // In the grace period: still from the old end.
  await setFee(ivy.fee, `status = 'due', term_end = now() - interval '3 days'`)
  const late = (await feeRow(ivy.fee)).term_end
  await as(PAUL, `select public.renew_holding_fee('${ivy.fee}')`)
  const r = await feeRow(ivy.fee)
  assert(r.status === 'paid' && r.term_end.getTime() - late.getTime() === 365 * 86400000, 'renewed late, from the old end')
  await setFee(ivy.fee, `status = 'due', term_end = now() - interval '8 days'`)
  await expectError(as(PAUL, `select public.renew_holding_fee('${ivy.fee}')`), 'grace period')
  // Leaving the kept list: nothing left to renew for.
  await setFee(ivy.fee, `status = 'paid', term_end = now() + interval '10 days'`)
  await as(PAUL, `select public.withdraw_application('${ivy.app}', array['${SIKU}']::uuid[])`)
  await expectError(as(PAUL, `select public.renew_holding_fee('${ivy.fee}')`), 'keeps no waitlist')
  // ...and its reminder, due notice and lapse stay quiet.
  const notes = async () => (await as(PAUL, `select count(*)::int n from notifications where event like 'fee_%'`)).rows[0].n
  const n0 = await notes()
  await feeSweep()
  await setFee(ivy.fee, `term_end = now() - interval '1 minute'`)
  await feeSweep()
  await setFee(ivy.fee, `term_end = now() - interval '8 days'`)
  await feeSweep()
  assert((await feeRow(ivy.fee)).status === 'lapsed' && (await notes()) === n0, 'lapsed without a notice')
})

await test('accepting in the grace period reuses the fee record: a new paid year, and no lapse of the kept place', async () => {
  const jo = await feeFor('Jo Akavak', [AAKULUK, SIKU, UKIUQ], UKIUQ, [AAKULUK, SIKU])
  await setFee(jo.fee, `term_end = now() - interval '2 days'`)
  await feeSweep()
  assert((await feeRow(jo.fee)).status === 'due', 'in its grace period')
  const o = await offer(jo.entry[SIKU])
  await as(PAUL, `select public.accept_offer('${o}', array['${jo.entry[AAKULUK]}']::uuid[])`)
  const fees = (await pg.query(`select id, status, term_end > now() + interval '364 days' as new_year from public.holding_fees
    where child_id = (select child_id from public.applications where id = '${jo.app}') and status <> 'lapsed'`)).rows
  assert(fees.length === 1 && fees[0].id === jo.fee && fees[0].status === 'paid' && fees[0].new_year, `one record, a new year: ${JSON.stringify(fees)}`)
  await setFee(jo.fee, `term_end = now() + interval '300 days'`) // as if the old year's grace had run out
  await feeSweep()
  assert((await status('waitlist_entries', jo.entry[AAKULUK])) === 'active', 'the place kept at this acceptance stays')
  // Stopping the fee works while it's due, too.
  await setFee(jo.fee, `status = 'due', term_end = now() - interval '1 day'`)
  await as(PAUL, `select public.lapse_holding_fee('${jo.fee}')`)
  assert((await feeRow(jo.fee)).status === 'lapsed', 'stopped while due')
  assert((await status('waitlist_entries', jo.entry[AAKULUK])) === 'released', 'its place released')
})

// --- age-out notices (00034) ---------------------------------------------------
const NATSIQ = '10000000-0000-4000-8000-0000000000c1'
const AMAROQ = '10000000-0000-4000-8000-0000000000c2'
await pg.exec(`
  insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values
    ('${NATSIQ}', 'Natsiq Infants', 4, 0, 4), ('${AMAROQ}', 'Amaroq Infants', 4, 0, 4);
  insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values
    ('${NATSIQ}', 'general', 'General', 0), ('${AMAROQ}', 'general', 'General', 0);`)
async function ageOutSweep() {
  await pg.exec('set role service_role')
  try {
    return (await pg.query('select public.notify_age_outs() as n')).rows[0].n
  } finally {
    await pg.exec('reset role')
  }
}
// Paul's child, born dobMonths ago, whose places were added addedMonths ago
// with a start date before that.
async function childAt(name, ranked, dobMonths, addedMonths) {
  const r = await as(PAUL, `select public.submit_application(
    '${name}', (app.today() - interval '${dobMonths} months')::date, (app.today() - interval '${addedMonths + 1} months')::date,
    '{}', '{}', array[${ranked.map((d) => `'${d}'`).join(',')}]::uuid[]) as id`)
  await pg.exec(`update public.waitlist_entries set date_added = now() - interval '${addedMonths} months' where application_id = '${r.rows[0].id}'`)
  return r.rows[0].id
}
const paulsAgeOuts = async () => (await as(PAUL, `select body from notifications where event = 'age_out' order by created_at, id`)).rows.map((r) => r.body)
const ONE_AGE_OUT = 'Your child has moved into an age group that a daycare on their list does not take. They keep their place on its waitlist, but it cannot offer them a spot at this age. Sign in for details, or to leave that list.'

await test('age-out notices are for the scheduled job only', async () => {
  await expectError(as(PAUL, 'select public.notify_age_outs()'), 'permission denied')
})

await test('an age-out notice goes once, when the child moves into a group a daycare on their list doesn’t take', async () => {
  await ageOutSweep() // anything earlier tests left behind
  const before = (await paulsAgeOuts()).length
  // 20 months old now (toddler); 14 months when the place was added (infant).
  const mia = await childAt('Mia Akavak', [NATSIQ], 20, 6)
  assert((await ageOutSweep()) === 1, 'one family told')
  const sent = (await paulsAgeOuts()).slice(before)
  assert(sent.length === 1 && sent[0] === ONE_AGE_OUT, `wording: ${sent[0]}`)
  const place = (await pg.query(`select status, age_out_notice_at from public.waitlist_entries where application_id = '${mia}'`)).rows[0]
  assert(place.status === 'active' && place.age_out_notice_at !== null, `place kept and marked: ${JSON.stringify(place)}`)
  assert((await ageOutSweep()) === 0 && (await paulsAgeOuts()).length === before + 1, 'not again')
  // Parents can't read the marker (00010's column grants).
  await expectError(as(PAUL, `select age_out_notice_at from waitlist_entries where application_id = '${mia}'`), 'permission denied')
})

await test('one age-out notice for several daycares; none for a group the daycare already didn’t take, or a place left', async () => {
  const before = (await paulsAgeOuts()).length
  await childAt('Nell Akavak', [NATSIQ, AMAROQ], 20, 6)
  await ageOutSweep()
  const sent = (await paulsAgeOuts()).slice(before)
  assert(sent.length === 1 && /that 2 daycares on their list do not take/.test(sent[0]), `one notice for two: ${JSON.stringify(sent)}`)
  // A toddler both then and now: Natsiq never took her group.
  await childAt('Oki Akavak', [NATSIQ], 26, 2)
  // Crossed, but left the list first.
  const pia = await childAt('Pia Akavak', [NATSIQ, UKIUQ], 20, 6)
  await as(PAUL, `select public.withdraw_application('${pia}', array['${NATSIQ}']::uuid[])`)
  assert((await ageOutSweep()) === 0, 'nobody else told')
  assert((await paulsAgeOuts()).length === before + 1, 'still one')
})

// --- review fixes to the sweeps (00035) ---------------------------------------
await test('the sweeps never make a family wait, and accept_offer takes the fee before any place', async () => {
  // PGlite has one connection, so the races themselves were reproduced on
  // PostgreSQL 16 (see NIGHTLY.md); here, check each fix is in place.
  const def = async (sig) => (await pg.query(`select pg_get_functiondef($1::regprocedure) d`, [sig])).rows[0].d
  const acc = await def('public.accept_offer(uuid, uuid[])')
  const feeLock = acc.search(/from public\.holding_fees\s+where child_id = v_offer\.child_id and status in \('paid', 'due'\)\s+order by term_end desc\s+limit 1\s+for update/)
  const firstPlace = acc.indexOf('update public.waitlist_entries')
  assert(feeLock > 0 && feeLock < firstPlace, 'accept_offer locks the fee before touching a place')
  assert(acc.includes("interval '8760 hours'") && !acc.includes("'365 days'"), 'a fee year in hours, as the engine counts it')
  const sweep = await def('public.sweep_holding_fees()')
  assert(/lock_timeout', '500ms'/.test(sweep) && /for update skip locked/.test(sweep) && /exception when lock_not_available or deadlock_detected/.test(sweep), 'the fee sweep yields, fee by fee')
  assert(/for update skip locked/.test(await def('public.remind_expiring_offers()')), 'reminders skip an offer being answered')
  const age = await def('public.notify_age_outs()')
  assert(/where w\.id = p\.id and w\.status = 'active' and w\.age_out_notice_at is null/.test(age) && /lock_timeout/.test(age), 'age-out marks re-checked after a wait')
  // The half-second limit ends with the sweep's own transaction.
  await feeSweep()
  await ageOutSweep()
  assert((await pg.query('show lock_timeout')).rows[0].lock_timeout === '0', 'lock_timeout back to the default afterwards')
})

// --- family positions in one call (00036) ---------------------------------
await test('family_positions() is every child’s application_positions(), and only the caller’s', async () => {
  const all = (await as(PAUL, `select * from public.family_positions()`)).rows
  const apps = (await as(PAUL, `select distinct a.id from applications a join waitlist_entries e on e.application_id = a.id where e.status = 'active'`)).rows
  assert(apps.length >= 2 && all.length > 0, `Paul has several applications with places (${apps.length})`)
  const each = []
  for (const { id } of apps) {
    for (const r of (await as(PAUL, `select * from public.application_positions('${id}')`)).rows) each.push({ application_id: id, ...r })
  }
  const key = (r) => [r.application_id, r.daycare_id, r.rank, r.entry_id, r.list_position, r.total_active, r.open_spots].join('|')
  assert(JSON.stringify(all.map(key).sort()) === JSON.stringify(each.map(key).sort()), 'the same rows as asking per application')
  const marcs = (await as(U.marc, `select * from public.family_positions()`)).rows
  assert(!marcs.some((r) => apps.some((a) => a.id === r.application_id)), 'another parent sees none of them')
  assert((await as(null, `select * from public.family_positions()`)).rows.length === 0, 'no session, no rows')
})

// --- second review of the fee sweep (00037) -----------------------------------
await test('the fee sweep re-checks its window per fee, and takes kept places’ offers without waiting', async () => {
  // Races reproduced and checked on PostgreSQL 16 (see NIGHTLY.md); here,
  // the fixes are in place and a renewed fee isn't reminded.
  const sweep = (await pg.query(`select pg_get_functiondef('public.sweep_holding_fees()'::regprocedure) d`)).rows[0].d
  assert(/where h\.id = v_id and h\.status in \('paid', 'due'\) and h\.term_end - interval '720 hours' <= now\(\)\s+for update skip locked/.test(sweep), 'per-fee select repeats the window')
  assert(/for update of o nowait/.test(sweep), 'lapsing takes the offers with NOWAIT')
  const rita = await feeFor('Rita Akavak', [SIKU, UKIUQ], UKIUQ, [SIKU])
  await setFee(rita.fee, `term_end = now() + interval '10 days', reminded_at = now()`)
  await as(PAUL, `select public.renew_holding_fee('${rita.fee}')`)
  const before = (await paulsFeeNotes('fee_renewal')).length
  await feeSweep()
  assert((await feeRow(rita.fee)).reminded_at === null && (await paulsFeeNotes('fee_renewal')).length === before, 'a just-renewed year gets no reminder')
})

// --- realtime publication (00038) -------------------------------------------
await test('Realtime publishes exactly the tables the app subscribes to, never waitlist_entries or children', async () => {
  const rows = (await pg.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' order by 1`)).rows
  assert(JSON.stringify(rows.map((r) => r.tablename)) === '["enrolments","notifications","offers"]', `published: ${JSON.stringify(rows)}`)
  // The adapter subscribes to the same list.
  const src = readFileSync(join(here, '..', '..', 'src', 'backend', 'supabase.ts'), 'utf8')
  const m = src.match(/for \(const table of \[([^\]]*)\]\)/)
  assert(m && JSON.stringify(m[1].match(/'([a-z_]+)'/g).map((x) => x.slice(1, -1)).sort()) === '["enrolments","notifications","offers"]', `adapter subscribes to: ${m && m[1]}`)
  // Running the migration again changes nothing.
  await pg.exec(readFileSync(join(here, '..', 'migrations', '00038_realtime_publication.sql'), 'utf8'))
  assert((await pg.query(`select count(*)::int n from pg_publication_tables where pubname = 'supabase_realtime'`)).rows[0].n === 3, 'idempotent')
})

// --- lock order: ineligible vs answering an offer (00039) ----------------------
await test('mark_ineligible locks the open offer before the place, as accepting and declining do', async () => {
  // The race itself was reproduced on PostgreSQL 16 (NIGHTLY.md).
  const def = (await pg.query(`select pg_get_functiondef('public.mark_ineligible(uuid, text)'::regprocedure) d`)).rows[0].d
  const offerLock = def.indexOf("from public.offers where waitlist_entry_id = p_entry and status = 'open' for update")
  const placeLock = def.indexOf('from public.waitlist_entries where id = p_entry for update')
  const grant = def.indexOf("has_grant('daycare_admin'")
  assert(grant > 0 && grant < offerLock && offerLock < placeLock, 'grant check, then the offer, then the place')
})

// --- lock order: release_entry too (00040) ----------------------------------
await test('release_entry locks the place’s open offer before the place, like every other path', async () => {
  // The two races it closes were reproduced on PostgreSQL 16 (NIGHTLY.md).
  const def = (await pg.query(`select pg_get_functiondef('app.release_entry(uuid)'::regprocedure) d`)).rows[0].d
  const offerLock = def.indexOf("from public.offers where waitlist_entry_id = p_entry and status = 'open' for update")
  const placeUpdate = def.indexOf('update public.waitlist_entries')
  assert(offerLock > 0 && offerLock < placeUpdate, 'offer, then place')
  // Still closed to clients (00024).
  await expectError(as(PAUL, `select app.release_entry('${eva.entry[UKIUQ]}')`), 'permission denied')
})

// --- a submission sent twice makes one application (00041) ---------------
const NUKA = '00000000-0000-4000-8000-0000000000b1' // parent
const NUKA2 = '00000000-0000-4000-8000-0000000000b2' // another parent
await pg.exec(`
  insert into public.profiles (id, name, email, mobile) values
    ('${NUKA}', 'Nuka Kilabuk', 'nuka@example.com', null), ('${NUKA2}', 'Ida Kilabuk', 'ida@example.com', null);
  insert into public.role_grants (user_id, role, daycare_id) values ('${NUKA}', 'parent', null), ('${NUKA2}', 'parent', null);
`)
const KEY1 = 'a1111111-1111-4111-8111-111111111111'
const submitWithKey = (uid, name, dob, daycares, key) =>
  as(uid, `select public.submit_application(p_name => $1, p_dob => $2::date, p_desired_start => ${PAST_START}, p_criteria => '{}', p_form_data => '{}',
             p_ranked_daycares => $3::uuid[], p_request_key => $4::uuid) as id`, [name, dob, daycares, key])
const nukaCounts = async () =>
  (await pg.query(`select (select count(*)::int from children where parent_user_id = '${NUKA}') c,
                          (select count(*)::int from applications a join children ch on ch.id = a.child_id where ch.parent_user_id = '${NUKA}') a,
                          (select count(*)::int from notifications where user_id = '${NUKA}') n,
                          (select count(*)::int from audit_log where actor = '${NUKA}') l`)).rows[0]

await test('a submission sent again with its request key answers with the first application and makes nothing', async () => {
  const first = (await submitWithKey(NUKA, 'Ane Kilabuk', '2024-05-01', [SIKU, UKIUQ], KEY1)).rows[0].id
  const before = await nukaCounts()
  assert(before.c === 1 && before.a === 1, JSON.stringify(before))
  // Same key, same child (name differs only in case and spaces), even with another ranking: the first one's id.
  const again = (await submitWithKey(NUKA, '  ane KILABUK ', '2024-05-01', [UKIUQ], KEY1)).rows[0].id
  assert(again === first, `${again} vs ${first}`)
  assert(JSON.stringify(await nukaCounts()) === JSON.stringify(before), `nothing new: ${JSON.stringify(await nukaCounts())}`)
  const places = (await pg.query(`select daycare_id from waitlist_entries where application_id = $1 order by rank`, [first])).rows.map((r) => r.daycare_id)
  assert(JSON.stringify(places) === JSON.stringify([SIKU, UKIUQ]), 'the first ranking stands')
  // Another child under the same key is refused, not answered with Ane's application.
  await expectError(submitWithKey(NUKA, 'Ane Kilabuk', '2024-05-02', [SIKU], KEY1), 'request key already used')
  await expectError(submitWithKey(NUKA, 'Tomasi Kilabuk', '2024-05-01', [SIKU], KEY1), 'request key already used')
  // Another parent's key of the same value is theirs: a new application.
  const ida = (await submitWithKey(NUKA2, 'Ane Kilabuk', '2024-05-01', [SIKU], KEY1)).rows[0].id
  assert(ida !== first, 'keys are per person')
  // No key: still one record, since the child already has an open application (00050).
  await expectError(as(NUKA, `select public.submit_application('Ane Kilabuk', '2024-05-01', ${PAST_START}, '{}', '{}', array['${SIKU}']::uuid[])`), 'already has an open application')
  assert((await nukaCounts()).c === 1, 'no second record without a key either')
})

await test('a submission that failed leaves its key unused, so the retry goes through', async () => {
  const KEY2 = 'a2222222-2222-4222-8222-222222222222'
  await expectError(submitWithKey(NUKA, 'Lucy Kilabuk', '2024-06-01', [], KEY2), 'at least one')
  const r = await submitWithKey(NUKA, 'Lucy Kilabuk', '2024-06-01', [SIKU], KEY2)
  assert(r.rows[0].id, 'made on the retry')
  assert((await pg.query(`select application_id from app.application_requests where user_id = $1 and request_key = $2`, [NUKA, KEY2])).rows[0].application_id === r.rows[0].id, 'key recorded with it')
})

await test('applying again with its request key answers with the same application; another child’s key is refused', async () => {
  const KEY3 = 'a3333333-3333-4333-8333-333333333333'
  const ane = (await pg.query(`select id from children where parent_user_id = $1 and name = 'Ane Kilabuk' order by created_at limit 1`, [NUKA])).rows[0].id
  const aneApp = (await pg.query(`select id from applications where child_id = $1`, [ane])).rows[0].id
  await as(NUKA, `select public.withdraw_application('${aneApp}', null)`)
  const reapplyWithKey = (child, daycares, key) =>
    as(NUKA, `select public.reapply(p_child => $1::uuid, p_desired_start => ${PAST_START}, p_criteria => '{}', p_form_data => '{}',
               p_ranked_daycares => $2::uuid[], p_request_key => $3::uuid) as id`, [child, daycares, key])
  const first = (await reapplyWithKey(ane, [UKIUQ], KEY3)).rows[0].id
  const n = (await nukaCounts()).a
  assert((await reapplyWithKey(ane, [SIKU, UKIUQ], KEY3)).rows[0].id === first, 'same application')
  assert((await nukaCounts()).a === n, 'nothing new')
  // Without the key, still refused as an open application (00031).
  await expectError(as(NUKA, `select public.reapply('${ane}', ${PAST_START}, '{}', '{}', array['${UKIUQ}']::uuid[])`), 'open application')
  // The key stands for Ane only.
  const lucy = (await pg.query(`select id from children where parent_user_id = $1 and name = 'Lucy Kilabuk'`, [NUKA])).rows[0].id
  await expectError(reapplyWithKey(lucy, [UKIUQ], KEY3), 'request key already used')
  // And another parent can't use it on Ane at all.
  await expectError(as(NUKA2, `select public.reapply(p_child => $1::uuid, p_desired_start => ${PAST_START}, p_criteria => '{}', p_form_data => '{}',
               p_ranked_daycares => $2::uuid[], p_request_key => $3::uuid)`, [ane, [UKIUQ], KEY3]), 'not your child')
})

await test('request keys are out of every client’s reach', async () => {
  for (const uid of [NUKA, U.will, U.rhoda]) {
    await expectError(as(uid, `select * from app.application_requests`), 'permission denied')
    await expectError(as(uid, `insert into app.application_requests (user_id, request_key) values ('${uid}', gen_random_uuid())`), 'permission denied')
  }
  await pg.exec('set role anon')
  try {
    await expectError(pg.query(`select * from app.application_requests`), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
  // The old signatures are gone, so PostgREST can't pick a keyless overload.
  const sigs = (await pg.query(`select p.oid::regprocedure::text s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('submit_application', 'reapply') order by 1`)).rows.map((r) => r.s)
  assert(JSON.stringify(sigs) === JSON.stringify(['reapply(uuid,date,jsonb,jsonb,uuid[],uuid)', 'submit_application(text,date,date,jsonb,jsonb,uuid[],uuid)']), sigs.join('; '))
})

// --- one lock order for a child's rows (00042) --------------------------------
await test('every call that changes a child’s places locks application, fee, offer, place in that order', async () => {
  // The eight deadlocks this closes were reproduced on PostgreSQL 16
  // (NIGHTLY.md); PGlite has one connection, so check the order in each
  // definition. -1 = the function doesn't take that lock.
  const def = async (sig) => (await pg.query(`select pg_get_functiondef($1::regprocedure) d`, [sig])).rows[0].d
  const at = (d, re) => d.search(re)
  const APP = /from public\.applications( a)?\s+where (a\.)?(id|child_id) = [^;]*for update/
  const FEE = /from public\.holding_fees\s+where [^;]*for update/
  const OFFER = /from public\.offers( o)?\s+where (o\.)?(id|waitlist_entry_id) = [^;]*for update/
  const PLACE = /(from public\.waitlist_entries where id = [^;]*for update)|(perform app\.release_entry)|(update public\.waitlist_entries)/
  const order = {
    'public.accept_offer(uuid, uuid[])': [APP, FEE, OFFER, PLACE],
    'public.decline_offer(uuid)': [APP, OFFER, PLACE],
    'public.withdraw_application(uuid, uuid[])': [APP, PLACE],
    'public.lapse_holding_fee(uuid)': [APP, FEE, PLACE],
    'public.mark_ineligible(uuid, text)': [APP, OFFER, PLACE],
    'public.expire_offers()': [APP, OFFER, PLACE],
    'public.rerank_application(uuid, uuid[], jsonb)': [APP, PLACE],
  }
  for (const [sig, locks] of Object.entries(order)) {
    const d = await def(sig)
    const pos = locks.map((re) => at(d, re))
    assert(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), `${sig}: ${pos.join(' < ')}`)
  }
  // The checks that a caller may act come before any lock.
  for (const sig of ['public.accept_offer(uuid, uuid[])', 'public.decline_offer(uuid)']) {
    const d = await def(sig)
    assert(d.indexOf('not your offer') < at(d, APP), `${sig}: parent check first`)
  }
  // Calls that rewrite several of a daycare's places take the daycare first,
  // without blocking the key-share locks of new places, offers and enrolments.
  for (const sig of ['public.make_offer(uuid)', 'public.move_entry(uuid, integer)']) {
    const d = await def(sig)
    const dc = d.indexOf('from public.daycares where id = v_daycare for no key update')
    assert(dc > 0 && dc < d.indexOf('from public.waitlist_entries where id = p_entry for update') && d.indexOf('has_grant') < dc, `${sig}: grant, daycare, place`)
  }
  // The expiry sweep yields to families, offer by offer, like the others.
  const exp = await def('public.expire_offers()')
  assert(/lock_timeout', '500ms'/.test(exp) && /exception when lock_not_available or deadlock_detected/.test(exp), 'expire_offers yields')
})

await test('after 00042 the same calls still refuse strangers first, and the expiry sweep still expires', async () => {
  // Someone else's offer, open or not: "not your offer", before anything about its state.
  const anyOffer = (await pg.query(`select id from public.offers where status <> 'open' limit 1`)).rows[0].id
  await expectError(as(NUKA2, `select public.accept_offer('${anyOffer}', '{}')`), 'not your offer')
  await expectError(as(NUKA2, `select public.decline_offer('${anyOffer}')`), 'not your offer')
  await expectError(as(NUKA2, `select public.accept_offer(gen_random_uuid(), '{}')`), 'offer not open')
  // An overdue offer is expired by the sweep, and the half-second limit ends with it.
  const fam = (await submitWithKey(NUKA, 'Sweep Kilabuk', '2024-07-01', [SIKU], null)).rows[0].id
  const entry = (await pg.query(`select id from waitlist_entries where application_id = $1`, [fam])).rows[0].id
  const off = (await as(U.will, `select public.make_offer('${entry}') as id`)).rows[0].id
  await pg.exec(`update public.offers set expires_at = now() - interval '1 minute' where id = '${off}'`)
  await pg.exec('set role service_role')
  try {
    assert((await pg.query('select public.expire_offers() as n')).rows[0].n >= 1, 'expired at least this one')
  } finally {
    await pg.exec('reset role')
  }
  assert((await pg.query(`select status from offers where id = $1`, [off])).rows[0].status === 'expired', 'expired')
  assert((await pg.query(`select skip_next_offer from waitlist_entries where id = $1`, [entry])).rows[0].skip_next_offer === true, 'passed over, place kept')
  assert((await pg.query('show lock_timeout')).rows[0].lock_timeout === '0', 'lock_timeout back to the default')
})

await test('the expiry sweep takes each offer’s daycare before its application; request keys are indexed (00043)', async () => {
  const d = (await pg.query(`select pg_get_functiondef('public.expire_offers()'::regprocedure) d`)).rows[0].d
  const daycare = d.search(/from public\.daycares d\s+where d\.id = \(select o\.daycare_id from public\.offers o where o\.id = v_id\)\s+for no key update/)
  const application = d.search(/from public\.applications a\s+where a\.id = /)
  const begin = d.indexOf('   begin')
  assert(begin > 0 && daycare > begin && daycare < application, `daycare ${daycare}, application ${application}, step ${begin}`)
  const idx = (await pg.query(`select indexdef from pg_indexes where schemaname = 'app' and tablename = 'application_requests' and indexname = 'application_requests_application'`)).rows
  assert(idx.length === 1 && /\(application_id\)/.test(idx[0].indexdef), JSON.stringify(idx))
})

await test('a fee lapse step takes the daycares of its kept places before the fee (00044)', async () => {
  const d = (await pg.query(`select pg_get_functiondef('public.sweep_holding_fees()'::regprocedure) d`)).rows[0].d
  const daycares = d.search(/from public\.daycares d\s+where d\.id in \([^;]*now\(\) >= h\.term_end \+ v_grace[^;]*order by d\.id\s+for no key update/)
  const fee = d.search(/from public\.holding_fees h\s+[^;]*for update skip locked/)
  const begin = d.indexOf('   begin')
  assert(begin > 0 && daycares > begin && daycares < fee, `daycares ${daycares}, fee ${fee}`)
  // Still the yielding sweep of 00035/00037.
  assert(/lock_timeout', '500ms'/.test(d) && /exception when lock_not_available or deadlock_detected/.test(d), 'yields')
})

await test('a child has at most one current holding fee record (00045)', async () => {
  const fee = (await pg.query(`select child_id from public.holding_fees where status in ('paid', 'due') limit 1`)).rows[0]
  assert(fee, 'a fixture with a current fee')
  await expectError(pg.query(`insert into public.holding_fees (child_id, term_end) values ($1, now() + interval '1 year')`, [fee.child_id]), 'holding_fees_one_current_per_child')
  await expectError(pg.query(`insert into public.holding_fees (child_id, status, term_end) values ($1, 'due', now())`, [fee.child_id]), 'holding_fees_one_current_per_child')
  // Lapsed records stay as history beside the current one.
  await pg.query(`insert into public.holding_fees (child_id, status, term_end) values ($1, 'lapsed', now() - interval '1 year')`, [fee.child_id])
  // The migration refuses a database that already has two, with the reason.
  const sql = readFileSync(join(here, '..', 'migrations', '00045_one_current_fee_per_child.sql'), 'utf8')
  await pg.exec('begin')
  try {
    await pg.exec('drop index public.holding_fees_one_current_per_child')
    await pg.query(`insert into public.holding_fees (child_id, term_end) values ($1, now() + interval '1 year')`, [fee.child_id])
    await expectError(pg.exec(sql), 'more than one current .* holding fee record')
  } finally {
    await pg.exec('rollback')
  }
  const idx = (await pg.query(`select 1 from pg_indexes where indexname = 'holding_fees_one_current_per_child'`)).rows
  assert(idx.length === 1, 'index back after the rollback')
})

await test('the age-out sweep takes the daycares of the places it marks before marking them (00046)', async () => {
  const d = (await pg.query(`select pg_get_functiondef('public.notify_age_outs()'::regprocedure) d`)).rows[0].d
  const daycares = d.search(/from public\.daycares d\s+where d\.id in \([^;]*order by d\.id\s+for no key update/)
  const update = d.indexOf('update public.waitlist_entries w set age_out_notice_at')
  const begin = d.indexOf('  begin')
  assert(begin > 0 && daycares > begin && daycares < update, `daycares ${daycares}, update ${update}`)
  assert(/lock_timeout/.test(d) && /exception when lock_not_available or deadlock_detected then\s+return 0/.test(d), 'still yields')
})

// --- sign-in events in the audit log (00047) ----------------------------------
await test('Supabase Auth’s sign-in events reach the app’s audit log, under the account', async () => {
  const gotrue = (action, actor) => pg.query(
    `insert into auth.audit_log_entries (id, payload) values (gen_random_uuid(), $1::json)`,
    [JSON.stringify({ action, actor_id: actor, actor_username: 'leah@example.com', log_type: 'account', traits: { provider: 'email' } })])
  const before = (await pg.query(`select coalesce(max(id), 0) m from public.audit_log`)).rows[0].m
  await gotrue('login', U.leah)
  await gotrue('token_refreshed', U.leah)
  await gotrue('user_recovery_requested', U.leah)
  await gotrue('user_updated_password', U.leah)
  await gotrue('logout', U.leah)
  await gotrue('login', 'not-a-uuid')
  const rows = (await pg.query(`select actor, action, detail from public.audit_log where id > $1 order by id`, [before])).rows
  assert(JSON.stringify(rows.map((r) => [r.actor, r.action, r.detail])) === JSON.stringify([
    [U.leah, 'auth.login', 'Signed in'],
    // 00048: GoTrue writes this for a sign-in link too, and for anyone who types the address.
    [U.leah, 'auth.link_requested', 'A sign-in or password-reset link was requested'],
    [U.leah, 'auth.password_changed', 'Changed the password'],
    [U.leah, 'auth.logout', 'Signed out'],
  ]), `copied: ${JSON.stringify(rows)}`)
  // A bad actor id is skipped, and never stops the sign-in itself.
  assert((await pg.query(`select count(*)::int n from auth.audit_log_entries where payload->>'actor_id' = 'not-a-uuid'`)).rows[0].n === 1, 'the auth row still went in')
  // IT administrators see them; parents still read no audit log.
  const it = (await as(U.will, `select public.audit_search('{"action":"auth.login"}'::jsonb, 0, 50) r`)).rows[0].r
  assert(JSON.stringify(it).includes('auth.login'), 'IT finds it in the audit search')
  assert((await as(U.leah, `select count(*)::int n from public.audit_log`)).rows[0].n === 0, 'a parent reads none')
})

await test('nothing in an auth event’s payload can stop it, and 00048 can be run again (00048)', async () => {
  // On a json payload, ->> decodes the whole document: an escape PostgreSQL
  // can't hold anywhere in it raised before 00047's guard, failing GoTrue's
  // insert (the sign-in or token refresh itself).
  const before = (await pg.query(`select coalesce(max(id), 0) m from public.audit_log`)).rows[0].m
  for (const [action, traits] of [['token_refreshed', '"a\\u0000b"'], ['login', '"\\ud800"']]) {
    const payload = `{"action":"${action}","actor_id":"${U.leah}","traits":{"x":${traits}}}`
    await pg.query(`insert into auth.audit_log_entries (id, payload) values (gen_random_uuid(), $1::json)`, [payload])
  }
  assert((await pg.query(`select count(*)::int n from auth.audit_log_entries where payload::text like '%\\\\u0000%' or payload::text like '%\\\\ud800%'`)).rows[0].n === 2, 'both auth rows went in')
  assert((await pg.query(`select count(*)::int n from public.audit_log where id > $1`, [before])).rows[0].n === 0, 'and nothing was copied')
  // A lock wait gives up rather than hold the sign-in.
  const cfg = (await pg.query(`select proconfig from pg_proc where oid = 'app.audit_auth_event()'::regprocedure`)).rows[0].proconfig
  assert(cfg.some((c) => /^lock_timeout=/.test(c)) && cfg.some((c) => /^search_path=public, app$/.test(c)), `config ${cfg}`)
  // Its notice says to run it again as supabase_admin: that has to work.
  await pg.exec(readFileSync(join(here, '..', 'migrations', '00048_auth_events_audited_fixes.sql'), 'utf8'))
  const triggers = (await pg.query(`select count(*)::int n from pg_trigger where tgrelid = 'auth.audit_log_entries'::regclass and not tgisinternal`)).rows[0].n
  assert(triggers === 1, `triggers ${triggers}`)
  await pg.query(`insert into auth.audit_log_entries (id, payload) values (gen_random_uuid(), $1::json)`, [JSON.stringify({ action: 'login', actor_id: U.leah })])
  assert((await pg.query(`select count(*)::int n from public.audit_log where id > $1 and action = 'auth.login'`, [before])).rows[0].n === 1, 'still copied after the rerun')
})

// --- priority answers per daycare (00049; W-1, 2027-01-01) ---------------------
// "Sibling enrolled", "parent works at" and "lives in the neighbourhood" were
// one yes/no per child, and every daycare's tier matched it. Miki and Panik
// put staff children first, then siblings, then neighbours.
const MIKI = '10000000-0000-4000-8000-0000000000b1'
const PANIK = '10000000-0000-4000-8000-0000000000b2'
const MIKI_STAFF = '00000000-0000-4000-8000-0000000000b3'
await pg.exec(`
  insert into public.profiles (id, name, email) values ('${MIKI_STAFF}', 'Mia Staff', 'mia@miki.example');
  insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values
    ('${MIKI}', 'Miki Test Centre', 4, 4, 4), ('${PANIK}', 'Panik Test Centre', 4, 4, 4);
  insert into public.daycare_tiers (daycare_id, kind, label, sort_order)
    select d, k, k::text, o from unnest(array['${MIKI}', '${PANIK}']::uuid[]) d,
      unnest(array['staff_child', 'sibling', 'neighbourhood', 'general']::app.tier_kind[]) with ordinality as t(k, o);
  insert into public.role_grants (user_id, role, daycare_id) values
    ('${MIKI_STAFF}', 'staff', '${MIKI}'), ('${U.will}', 'daycare_admin', '${PANIK}');
`)
async function applyWithAnswers(name, criteria, daycares) {
  const app = (await as(PAUL, `select public.submit_application($1, ${TODDLER_DOB}, ${PAST_START}, $2::jsonb, '{}', $3::uuid[]) as id`,
    [name, JSON.stringify(criteria), daycares])).rows[0].id
  const rows = (await as(PAUL, `select id, child_id, daycare_id from waitlist_entries where application_id = $1`, [app])).rows
  return { app, child: rows[0].child_id, entry: Object.fromEntries(rows.map((r) => [r.daycare_id, r.id])) }
}
const answersOf = async (child) =>
  Object.fromEntries((await as(PAUL, `select daycare_id, sibling, staff_child, neighbourhood from priority_answers where child_id = $1`, [child])).rows
    .map((r) => [r.daycare_id, [r.sibling, r.staff_child, r.neighbourhood].map(Number).join('')]))
const tierAt = async (daycare, child) => (await pg.query(`select app.tier_index($1, $2) t`, [daycare, child])).rows[0].t

await test('sibling, staff and neighbourhood answers count only at the daycare they were given for (00049)', async () => {
  // Works at Miki, a sibling at Panik; Aakuluk isn't ranked, so its tick is ignored.
  const ivy = await applyWithAnswers('Iris Akavak', { indigenous: true, staffChild: [MIKI], sibling: [PANIK, AAKULUK] }, [MIKI, PANIK])
  assert((await tierAt(MIKI, ivy.child)) === 0 && (await tierAt(PANIK, ivy.child)) === 1, 'staff at Miki, sibling at Panik')
  assert(JSON.stringify(await answersOf(ivy.child)) === JSON.stringify({ [MIKI]: '010', [PANIK]: '100' }), JSON.stringify(await answersOf(ivy.child)))
  // The daycare's own list and applicant view say the same, and nothing about the other.
  const list = (await as(MIKI_STAFF, `select child_name, tier_index from public.daycare_waitlist('${MIKI}')`)).rows
  assert(list.some((r) => r.child_name === 'Iris Akavak' && r.tier_index === 0), JSON.stringify(list))
  const atMiki = (await as(MIKI_STAFF, `select criteria_staff_child s, criteria_sibling b, criteria_indigenous i from public.daycare_applicant('${ivy.entry[MIKI]}')`)).rows[0]
  assert(atMiki.s === true && atMiki.b === false && atMiki.i === true, `Miki sees ${JSON.stringify(atMiki)}`)
  const atPanik = (await as(U.will, `select criteria_staff_child s, criteria_sibling b from public.daycare_applicant('${ivy.entry[PANIK]}')`)).rows[0]
  assert(atPanik.s === false && atPanik.b === true, `Panik sees ${JSON.stringify(atPanik)}`)
  // The old shape, a plain true, is every daycare ranked in that call.
  const jo = await applyWithAnswers('Joy Akavak', { neighbourhood: true }, [MIKI, PANIK])
  assert(JSON.stringify(await answersOf(jo.child)) === JSON.stringify({ [MIKI]: '001', [PANIK]: '001' }), 'old shape')
})

await test('only the parent reads priority answers; nobody writes them directly (00049)', async () => {
  const pauls = (await pg.query(`select id from public.children where parent_user_id = $1`, [PAUL])).rows.map((r) => r.id)
  const n = async (uid) => (await as(uid, `select count(*)::int n from public.priority_answers where child_id = any($1::uuid[])`, [pauls])).rows[0].n
  assert((await n(PAUL)) > 0, 'Paul reads his children’s')
  for (const [who, uid] of [['Miki staff', MIKI_STAFF], ['a daycare admin', U.rhoda], ['a funder', U.meeka], ['IT', U.will], ['another parent', U.marc]])
    assert((await n(uid)) === 0, `${who} reads none of Paul’s`)
  const child = (await as(PAUL, `select child_id from public.priority_answers limit 1`)).rows[0].child_id
  await expectError(as(PAUL, `update public.priority_answers set sibling = true where child_id = '${child}'`), 'permission denied')
  await expectError(as(PAUL, `insert into public.priority_answers (child_id, daycare_id, sibling) values ('${child}', '${AAKULUK}', true)`), 'permission denied')
  await expectError(as(PAUL, `select app.save_priority_answers('${child}', '{"sibling": true}', array['${AAKULUK}']::uuid[])`), 'permission denied')
  await pg.exec('set role anon')
  try {
    await expectError(pg.query('select * from public.priority_answers'), 'permission denied')
  } finally {
    await pg.exec('reset role')
  }
  const cols = (await pg.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'children' and column_name like 'criteria%'`)).rows
  assert(JSON.stringify(cols.map((c) => c.column_name)) === '["criteria_indigenous"]', `children keeps only ${JSON.stringify(cols)}`)
  // The adapter's reads of both tables, as written in its source, run for a parent.
  const src = readFileSync(join(here, '..', '..', 'src', 'backend', 'supabase.ts'), 'utf8')
  for (const table of ['children', 'priority_answers']) {
    const selects = [...src.matchAll(new RegExp(`from\\('${table}'\\)\\s*\\.select\\('([^']*)'\\)`, 'g'))].map((m) => m[1])
    assert(selects.length >= 1, `no ${table} read in the adapter`)
    for (const c of selects) assert((await as(PAUL, `select ${c} from public.${table}`)).rows.length > 0, `select ${c} from ${table}`)
  }
})

await test('applying again and re-ranking answer for the daycares they rank or add; the others keep theirs (00049)', async () => {
  const kai = await applyWithAnswers('Kai Akavak', { staffChild: [MIKI] }, [MIKI])
  // Re-rank: Panik added with its answers; Miki's answer isn't touched, whatever is sent for it.
  await as(PAUL, `select public.rerank_application($1, $2::uuid[], $3::jsonb)`, [kai.app, [MIKI, PANIK], JSON.stringify({ sibling: [PANIK, MIKI], staffChild: [] })])
  assert(JSON.stringify(await answersOf(kai.child)) === JSON.stringify({ [MIKI]: '010', [PANIK]: '100' }), `after re-rank ${JSON.stringify(await answersOf(kai.child))}`)
  assert((await tierAt(PANIK, kai.child)) === 1, 'a sibling at Panik')
  // Without answers (an older client), an added daycare gets none.
  const lea = await applyWithAnswers('Lea Akavak', {}, [MIKI])
  await as(PAUL, `select public.rerank_application($1, $2::uuid[])`, [lea.app, [MIKI, PANIK]])
  assert((await tierAt(PANIK, lea.child)) === 3, 'general at Panik')
  // Apply again for Panik only: Panik's answers change, Miki's stay.
  await as(PAUL, `select public.withdraw_application($1, null)`, [kai.app])
  await as(PAUL, `select public.reapply($1, ${PAST_START}, $2::jsonb, '{}', $3::uuid[])`, [kai.child, JSON.stringify({ neighbourhood: [PANIK] }), [PANIK]])
  assert(JSON.stringify(await answersOf(kai.child)) === JSON.stringify({ [MIKI]: '010', [PANIK]: '001' }), `after applying again ${JSON.stringify(await answersOf(kai.child))}`)
})

await test('existing answers move to every daycare the child has a place at, so no list changes order (00049)', async () => {
  const old = new PGlite()
  try {
    await old.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated, service_role;
      grant execute on function auth.uid() to anon, authenticated, service_role;
      create publication supabase_realtime;
      create table auth.audit_log_entries (instance_id uuid, id uuid not null primary key, payload json, created_at timestamptz default now(), ip_address varchar(64) not null default '');
    `)
    const files = readdirSync(dir).sort()
    for (const f of files.filter((f) => f < '00049')) await old.exec(readFileSync(join(dir, f), 'utf8'))
    const A = '20000000-0000-4000-8000-000000000001'
    const B = '20000000-0000-4000-8000-000000000002'
    await old.exec(`
      insert into public.profiles (id, name, email) values ('${PAUL}', 'Paul', 'p@example.com');
      insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values ('${A}', 'A', 4, 4, 4), ('${B}', 'B', 4, 4, 4);
      insert into public.daycare_tiers (daycare_id, kind, label, sort_order)
        select d, k, k::text, o from unnest(array['${A}', '${B}']::uuid[]) d,
          unnest(array['staff_child', 'sibling', 'general']::app.tier_kind[]) with ordinality as t(k, o);
      insert into public.children (id, parent_user_id, name, dob, desired_start_date, criteria_staff_child, criteria_sibling)
        values ('30000000-0000-4000-8000-000000000001', '${PAUL}', 'Staff kid', '2025-06-01', '2026-09-01', true, false),
               ('30000000-0000-4000-8000-000000000002', '${PAUL}', 'Sibling kid', '2025-06-01', '2026-09-01', false, true),
               ('30000000-0000-4000-8000-000000000003', '${PAUL}', 'Plain kid', '2025-06-01', '2026-09-01', false, false);
      insert into public.applications (id, child_id) select ('40000000-0000-4000-8000-00000000000' || right(c.id::text, 1))::uuid, c.id from public.children c;
      insert into public.waitlist_entries (application_id, child_id, daycare_id, rank, status, date_added)
        select a.id, a.child_id, d.id, 1, case when d.id = '${B}' and a.child_id::text like '%1' then 'released' else 'active' end::app.entry_status,
          now() - (right(a.child_id::text, 1)::int * interval '1 day')
        from public.applications a, public.daycares d;
    `)
    const order = async () => (await old.query(`select d.name, string_agg(c.name, ', ' order by o.list_position) l from public.daycares d cross join lateral app.ordered_entries(d.id) o join public.children c on c.id = o.child_id group by d.name order by d.name`)).rows
    const before = await order()
    await old.exec(readFileSync(join(dir, files.find((f) => f.startsWith('00049'))), 'utf8'))
    const after = await order()
    assert(JSON.stringify(before) === JSON.stringify(after), `order changed: ${JSON.stringify(before)} → ${JSON.stringify(after)}`)
    assert(after[0].l === 'Staff kid, Sibling kid, Plain kid', `A: ${after[0].l}`)
    const rows = (await old.query(`select c.name, pa.daycare_id = '${A}' at_a, pa.sibling, pa.staff_child from public.priority_answers pa join public.children c on c.id = pa.child_id order by 1, 2 desc`)).rows
    // The staff kid's place at B was released: the answer still moves there, as it counted there before.
    assert(JSON.stringify(rows.map((r) => `${r.name}@${r.at_a ? 'A' : 'B'}:${Number(r.sibling)}${Number(r.staff_child)}`)) ===
      JSON.stringify(['Sibling kid@A:10', 'Sibling kid@B:10', 'Staff kid@A:01', 'Staff kid@B:01']), JSON.stringify(rows))
  } finally {
    await old.close()
  }
})

// --- one record per child (00050; W-3, 2027-01-01) ---------------------------
await test('a child who already has an application or a spot isn’t made twice (00050)', async () => {
  const kids = async () => Number((await as(PAUL, `select count(*) from children`)).rows[0].count)
  const moe = await paulApplies('Moe Akavak', [SIKU])
  const n = await kids()
  // The same child typed again, spaces and case aside, even for another daycare: refused, nothing made.
  await expectError(paulApplies('  moe AKAVAK ', [UKIUQ]), 'already has an open application')
  assert((await kids()) === n, 'no second record')
  // A child with a spot (Kim, enrolled at Ukiuq earlier): refused too.
  await expectError(paulApplies('Kim Akavak', [SIKU]), 'already enrolled')
  // Another birthday, or another family, is another child.
  await as(PAUL, `select public.submit_application('Moe Akavak', '2023-01-01', ${PAST_START}, '{}', '{}', array['${SIKU}']::uuid[])`)
  await as(U.marc, `select public.submit_application('Moe Akavak', ${TODDLER_DOB}, ${PAST_START}, '{}', '{}', array['${SIKU}']::uuid[])`)
  // Once the application closes, typing the child again still works (the page offers "apply again").
  await as(PAUL, `select public.withdraw_application($1, null)`, [moe.app])
  await paulApplies('Moe Akavak', [UKIUQ])
  // The check comes after the request key (a resend still gets its first
  // application) and before the child is made, under the caller's own lock.
  const d = (await pg.query(`select prosrc from pg_proc where proname = 'submit_application'`)).rows[0].prosrc
  const key = d.indexOf('request key already used'), lock = d.indexOf('pg_advisory_xact_lock'), check = d.indexOf("'already has an open application'"), make = d.indexOf('insert into public.children')
  assert(key > 0 && key < lock && lock < check && check < make, `order ${key} ${lock} ${check} ${make}`)
})

// --- your details: mobile numbers stored one way (00051; W-2, 2027-01-01) ------
await test('mobile numbers are stored one way, and what isn’t one is refused (00051)', async () => {
  // The same cases as src/domain/phone.test.ts (normalizeMobile).
  const cases = [
    ['867-222-0001', '+18672220001'], ['(867) 222 0001', '+18672220001'], ['1 867 222 0001', '+18672220001'],
    ['+1 867.222.0001', '+18672220001'], ['+44 7700 900123', '+447700900123'], ['  ', null], ['', null],
    ['222 0001', false], ['067 222 0001', false], ['2 867 222 0001', false], ['+0 867 222 0001', false],
    ['867 222 0001 ext 4', false], ['+1234567', false],
    // 00052: +1 needs exactly 11 digits; Unicode spaces are spaces.
    ['+1 867 222 000', false], ['+1 867 222 00011', false], ['+1 067 222 0001', false],
    ['\t', null], ['\u00a0', null], ['867\u00a0222\u00a00001', '+18672220001'],
    ['867\u202f222\u202f0001', '+18672220001'], ['\ufeff867-222-0001', '+18672220001'],
  ]
  for (const [input, want] of cases) {
    if (want === false) await expectError(pg.query('select app.normalize_mobile($1)', [input]), 'mobile number not valid')
    else {
      const got = (await pg.query('select app.normalize_mobile($1) m', [input])).rows[0].m
      assert(got === want, `${JSON.stringify(input)} → ${got}`)
    }
  }
  // A parent saving their own details, as the adapter does: stored as E.164.
  await as(PAUL, `update public.profiles set name = 'Paul Akavak', mobile = '(867) 222-0099', notify_sms = false, notify_email = true where id = '${PAUL}'`)
  const row = (await pg.query(`select mobile, notify_sms from public.profiles where id = $1`, [PAUL])).rows[0]
  assert(row.mobile === '+18672220099' && row.notify_sms === false, JSON.stringify(row))
  await expectError(as(PAUL, `update public.profiles set mobile = 'call me' where id = '${PAUL}'`), 'mobile number not valid')
  // Not someone else's: RLS leaves their row alone.
  const before = (await pg.query(`select mobile from public.profiles where id = $1`, [U.leah])).rows[0].mobile
  await as(PAUL, `update public.profiles set mobile = '867 222 0000' where id = '${U.leah}'`)
  assert((await pg.query(`select mobile from public.profiles where id = $1`, [U.leah])).rows[0].mobile === before, 'another parent’s number untouched')
  // A row written without a mobile number is left alone.
  await as(PAUL, `update public.profiles set notify_push = true where id = '${PAUL}'`)
  assert((await pg.query(`select mobile from public.profiles where id = $1`, [PAUL])).rows[0].mobile === '+18672220099', 'kept')
  // The adapter's read of "Your details", as written in its source, runs for the person.
  const src = readFileSync(join(here, '..', '..', 'src', 'backend', 'supabase.ts'), 'utf8')
  const cols = [...src.matchAll(/from\('profiles'\)\.select\('([^']*notify_sms[^']*)'\)/g)].map((m) => m[1])
  assert(cols.length === 1, `found ${cols.length} details reads`)
  const mine = (await as(PAUL, `select ${cols[0]} from public.profiles where id = '${PAUL}'`)).rows
  assert(mine.length === 1 && mine[0].mobile === '+18672220099', JSON.stringify(mine))
})

// --- fixes from the review of 00049–00051 (00052) --------------------------------
await test('applying again is refused while another record for the same child is applying or has a spot (00052)', async () => {
  // Typed in again while the first record was closed: the second record applies.
  const first = await paulApplies('Nia Akavak', [SIKU])
  await as(PAUL, `select public.withdraw_application($1, null)`, [first.app])
  const second = await paulApplies('Nia Akavak', [SIKU])
  const firstChild = (await as(PAUL, `select child_id from waitlist_entries where application_id = $1`, [first.app])).rows[0].child_id
  await expectError(as(PAUL, `select public.reapply($1, ${PAST_START}, '{}', '{}', $2::uuid[])`, [firstChild, [SIKU]]), 'already has an open application')
  const open = (await pg.query(`select count(*)::int n from waitlist_entries e join children c on c.id = e.child_id where c.name = 'Nia Akavak' and e.status = 'active'`)).rows[0].n
  assert(open === 1, `one place, not ${open}`)
  // Once the other record closes, the first can apply again.
  await as(PAUL, `select public.withdraw_application($1, null)`, [second.app])
  await as(PAUL, `select public.reapply($1, ${PAST_START}, '{}', '{}', $2::uuid[])`, [firstChild, [SIKU]])
  // Same per-caller lock as submit_application, before the child's row.
  const d = (await pg.query(`select prosrc from pg_proc where proname = 'reapply'`)).rows[0].prosrc
  const lock = d.indexOf('pg_advisory_xact_lock'), row = d.indexOf('from public.children where id = p_child for update')
  assert(lock > 0 && lock < row, `lock ${lock}, row ${row}`)
})

await test('priority answers match a daycare id whatever its case or braces (00052)', async () => {
  const id = '10000000-0000-4000-8000-0000000000b1'
  for (const form of [id, id.toUpperCase(), `{${id}}`])
    assert((await pg.query(`select app.answer_for($1::jsonb, $2::uuid) a`, [JSON.stringify([form]), id])).rows[0].a === true, form)
  assert((await pg.query(`select app.answer_for('["10000000-0000-4000-8000-0000000000b2"]'::jsonb, $1::uuid) a`, [id])).rows[0].a === false, 'another id')
})

await test('numbers stored before 00051 are put in one format where they can be (00052)', async () => {
  const old = new PGlite()
  try {
    await old.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated, service_role;
      grant execute on function auth.uid() to anon, authenticated, service_role;
      create publication supabase_realtime;
      create table auth.audit_log_entries (instance_id uuid, id uuid not null primary key, payload json, created_at timestamptz default now(), ip_address varchar(64) not null default '');
    `)
    const files = readdirSync(dir).sort()
    for (const f of files.filter((f) => f < '00051')) await old.exec(readFileSync(join(dir, f), 'utf8'))
    await old.exec(`insert into public.profiles (id, name, email, mobile) values
      ('50000000-0000-4000-8000-000000000001', 'A', 'a@example.com', '+1 867 222 0001'),
      ('50000000-0000-4000-8000-000000000002', 'B', 'b@example.com', '867-222-0001 ext 4'),
      ('50000000-0000-4000-8000-000000000003', 'C', 'c@example.com', null)`)
    for (const f of files.filter((f) => f >= '00051')) await old.exec(readFileSync(join(dir, f), 'utf8'))
    const rows = (await old.query(`select name, mobile from public.profiles order by name`)).rows.map((r) => `${r.name}:${r.mobile}`)
    assert(JSON.stringify(rows) === JSON.stringify(['A:+18672220001', 'B:867-222-0001 ext 4', 'C:null']), rows.join(', '))
  } finally {
    await old.close()
  }
})

await test('a form version built on an older one is refused; versions follow on (00054)', async () => {
  const max = async () => Number((await pg.query(`select max(version) v from public.form_schemas`)).rows[0].v)
  const audits = async () => Number((await pg.query(`select count(*) from public.audit_log where action = 'form.updated'`)).rows[0].count)
  const fields = JSON.stringify([{ id: 'childName', label: 'Child name', type: 'text', required: true }])
  const loaded = await max()
  // Two IT administrators have the form open at version `loaded`; one saves.
  await as(U.will, `insert into public.form_schemas (version, fields) values ($1, $2::jsonb)`, [loaded + 1, fields])
  assert((await max()) === loaded + 1, 'the first save is the next version')
  // The other's save, built on `loaded` too, is refused and changes nothing.
  const before = await audits()
  await expectError(
    as(U.will, `insert into public.form_schemas (version, fields) values ($1, '[]'::jsonb)`, [loaded + 1]),
    'application form changed'
  )
  // Skipping ahead or going back: refused the same way.
  for (const v of [loaded + 3, loaded, 1]) {
    await expectError(as(U.will, `insert into public.form_schemas (version, fields) values ($1, '[]'::jsonb)`, [v]), 'application form changed')
  }
  assert((await max()) === loaded + 1 && (await audits()) === before, 'nothing saved or audited')
  // Built on the newest version: saved.
  await as(U.will, `insert into public.form_schemas (version, fields) values ($1, $2::jsonb)`, [loaded + 2, fields])
  assert((await max()) === loaded + 2, 'saved on the newest version')
  // Still IT only.
  await expectError(as(U.rhoda, `insert into public.form_schemas (version, fields) values ($1, '[]'::jsonb)`, [loaded + 3]), 'row-level security')
  // The check can't be called directly.
  const x = (await pg.query(`select has_function_privilege('authenticated', 'app.form_schema_in_order()', 'execute') a, has_function_privilege('anon', 'app.form_schema_in_order()', 'execute') b`)).rows[0]
  assert(!x.a && !x.b, JSON.stringify(x))
})

await test('a daycare or template edit built on what was saved before another edit is refused (00055)', async () => {
  const id = (await as(U.will, `select public.save_daycare(null, $1::jsonb) as id`, [JSON.stringify({ name: 'Two Admins Daycare', phone: '867-1', capacity: { infant: 2, toddler: 4, preschool: 6 } })])).rows[0].id
  const opened = await daycareAsListed(id)
  const audits = async (like) => Number((await pg.query(`select count(*) from audit_log where action like $1`, [like])).rows[0].count)
  // One administrator raises the toddler spaces; the other, whose dialog
  // opened before that, fixes the phone number.
  await as(U.will, `select public.save_daycare($1, $2::jsonb, $3::jsonb)`, [id, JSON.stringify({ ...opened, capacity: { ...opened.capacity, toddler: 8 } }), JSON.stringify(opened)])
  const before = await audits('daycare.%')
  await expectError(
    as(U.will, `select public.save_daycare($1, $2::jsonb, $3::jsonb)`, [id, JSON.stringify({ ...opened, phone: '867-2' }), JSON.stringify(opened)]),
    'daycare changed since this dialog was opened'
  )
  let now = await daycareAsListed(id)
  assert(now.capacity.toddler === 8 && now.phone === '867-1' && (await audits('daycare.%')) === before, `the refused save changed nothing: ${JSON.stringify(now)}`)
  // No values named, or one field different (languages, emoji, a capacity): refused.
  for (const based of [null, { ...now, languages: [...now.languages, 'French'] }, { ...now, photoEmoji: '🌟' }, { ...now, capacity: { ...now.capacity, infant: 3 } }, { ...now, capacity: undefined }]) {
    await expectError(as(U.will, `select public.save_daycare($1, $2::jsonb, $3::jsonb)`, [id, JSON.stringify({ ...now, phone: '867-2' }), JSON.stringify(based)]), 'daycare changed')
  }
  // Built on what's saved now: saved, the raise kept.
  await as(U.will, `select public.save_daycare($1, $2::jsonb, $3::jsonb)`, [id, JSON.stringify({ ...now, phone: '867-2' }), JSON.stringify(now)])
  now = await daycareAsListed(id)
  assert(now.capacity.toddler === 8 && now.phone === '867-2', JSON.stringify(now))
  // The same for templates.
  const tpl = (await as(U.will, `select public.save_template(null, $1::jsonb) as id`, [JSON.stringify({ name: 'Two Admins Template', description: 'd', tiers: [{ kind: 'sibling', label: 'Siblings' }] })])).rows[0].id
  const topened = await templateAsListed(tpl)
  await as(U.will, `select public.save_template($1, $2::jsonb, $3::jsonb)`, [tpl, JSON.stringify({ ...topened, tiers: [...topened.tiers, { kind: 'general', label: 'Everyone' }] }), JSON.stringify(topened)])
  await expectError(
    as(U.will, `select public.save_template($1, $2::jsonb, $3::jsonb)`, [tpl, JSON.stringify({ ...topened, description: 'new' }), JSON.stringify(topened)]),
    'template changed since this dialog was opened'
  )
  await expectError(as(U.will, `select public.save_template($1, $2::jsonb)`, [tpl, JSON.stringify({ ...topened, description: 'new' })]), 'template changed')
  const tnow = await templateAsListed(tpl)
  assert(tnow.tiers.length === 2 && tnow.description === 'd', JSON.stringify(tnow))
  await as(U.will, `select public.save_template($1, $2::jsonb, $3::jsonb)`, [tpl, JSON.stringify({ ...tnow, description: 'new' }), JSON.stringify(tnow)])
  assert((await templateAsListed(tpl)).description === 'new', 'saved on the current template')
  // Still IT only, and the unchecked saves are out of clients' reach.
  await expectError(as(U.rhoda, `select public.save_daycare($1, $2::jsonb, $3::jsonb)`, [id, JSON.stringify(now), JSON.stringify(now)]), 'IT administrator')
  for (const fn of ['app.save_daycare_unchecked(uuid, jsonb)', 'app.save_template_unchecked(uuid, jsonb)']) {
    const x = (await pg.query(`select has_function_privilege('authenticated', $1, 'execute') a, has_function_privilege('anon', $1, 'execute') b`, [fn])).rows[0]
    assert(!x.a && !x.b, `${fn}: ${JSON.stringify(x)}`)
  }
  const overloads = (await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('save_daycare', 'save_template')`)).rows
  assert(overloads.length === 2 && overloads.every((r) => /p_based_on/.test(r.a)), JSON.stringify(overloads))
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
