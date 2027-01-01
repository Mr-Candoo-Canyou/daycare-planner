# Deployment — self-hosted Supabase on Hetzner (SPEC §7)

This guide takes the platform from this repository to a production instance:
one Hetzner Cloud VM running self-hosted Supabase (PostgreSQL, Auth, PostgREST,
Realtime, Storage, Edge Functions) plus the static PWA behind Caddy with TLS.

> **Data residency (SPEC §7.4):** Hetzner hosts in Germany/Finland/US. This is
> an accepted v1 risk. If Canadian residency becomes a funder requirement,
> repeat these steps on OVH Canada or Vultr Montreal — nothing in the
> application changes, only this infrastructure layer.

## 1. Server

- Hetzner Cloud **CX32** (4 vCPU / 8 GB) is ample for community scale; start
  smaller (CX22) if budget-bound.
- Ubuntu 24.04 LTS. Create a non-root user, disable password SSH, enable
  unattended-upgrades, and open only 22/80/443 in the Hetzner firewall.

## 2. Self-hosted Supabase

Follow the official self-hosting guide (https://supabase.com/docs/guides/self-hosting/docker):

```bash
git clone --depth 1 https://github.com/supabase/supabase
cd supabase/docker
cp .env.example .env
```

Edit `.env` — at minimum:

- `POSTGRES_PASSWORD`, `JWT_SECRET`, `ANON_KEY`, `SERVICE_ROLE_KEY` — generate
  fresh values per the guide; never keep the examples.
- `SITE_URL` / `API_EXTERNAL_URL` — your public domain.
- `SMTP_*` — required for Supabase Auth emails (magic links, §7.5).
- `ADDITIONAL_REDIRECT_URLS` — include `https://<your domain>/login**`. The
  sign-up confirmation and the sign-in link bring people back to
  `/login?next=…` (the application they were on); the sign-in page sends a
  signed-in visitor on to it. Without this, Supabase sends them to
  `SITE_URL` instead, signed in but on the directory.
- Disable public signups for non-parent roles: roles are granted only via
  `role_grants` by an IT Administrator, so leave signups open (parents
  self-register) and rely on RLS — a fresh account has no grants and can
  only see the public directory and its own profile.

Then `docker compose up -d`.

## 3. Apply this repository's migrations

```bash
# from the repo root, with the Supabase CLI pointed at the instance:
supabase db push --db-url "postgresql://postgres:<password>@<host>:5432/postgres"
# or apply supabase/migrations/*.sql in order with psql.
```

Migration `00045` stops with an explanation if the database already holds a child with two current (paid or due) holding-fee records, which only code before `00033` could leave; a fresh instance never does. If it stops, decide which record each family keeps, mark the others `lapsed`, and apply it again.

Migration `00038` adds `offers`, `notifications` and `enrolments` to the `supabase_realtime` publication (Realtime sends changes only for tables in it, filtered by each subscriber's RLS); nothing else needs setting up for live updates.

The migrations are self-contained and idempotence-safe to apply once in
order: schema → functions → RLS → baseline data → push tokens. They are
tested end-to-end by `npm run test:db` (runs against an in-process
PostgreSQL 18 with RLS enforced — no Docker needed).

**Bootstrap accounts (§7.5):** after the first two people sign up, insert
their IT Administrator grants once, directly in SQL:

```sql
insert into public.role_grants (user_id, role)
select id, 'it_admin' from public.profiles where email in ('admin1@…', 'admin2@…');
```

Two IT admin accounts minimum — single point of failure is a spec violation.

## 4. Edge Functions & schedules

```bash
supabase functions deploy notify
supabase functions deploy expire-offers
```

Secrets (`supabase secrets set`): `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
`TWILIO_FROM_NUMBER`, `FCM_PROJECT_ID`, `FCM_ACCESS_TOKEN`, `RESEND_API_KEY`,
`EMAIL_FROM`. Unset credentials degrade gracefully: that channel records
`skipped` and the next channel is attempted (§4.2.3).

Deploy the app together with migration `00049` (or later): it drops
`children.criteria_sibling`, `criteria_staff_child` and
`criteria_neighbourhood`, which the app before 2027-01-01 reads for My
family, so an old copy of the app still open on a phone shows My family
from its kept copy ("couldn't be brought up to date") until it reloads and
gets the new one.

`notify` imports `supabase/functions/_shared/channels.ts` (the CLI bundles
`_shared` with the function). Channels follow each person's choice in "Your
details", except a spot offer (`offer`) and its deadline reminder
(`offer_reminder`), which go to every channel the person has. Mobile numbers
reach the function as E.164 (`+18672220001`): a trigger on `profiles`
(00051) stores them that way. A number stored before 00051 keeps its old
form until its owner next saves it; check with
`select id from profiles where mobile !~ '^\+[1-9][0-9]{7,14}$'`.

Both functions answer only a request carrying the service-role key (anything else gets 403), so only the schedule can run them. Schedule with pg_cron (bundled in Supabase Postgres):

```sql
select cron.schedule('expire-offers', '0 * * * *',   -- hourly: expiry, deadline reminders, holding fees, age-outs
  $$select net.http_post('https://<host>/functions/v1/expire-offers',
    headers := '{"Authorization": "Bearer <SERVICE_ROLE_KEY>"}'::jsonb)$$);
select cron.schedule('notify', '* * * * *',          -- every minute
  $$select net.http_post('https://<host>/functions/v1/notify',
    headers := '{"Authorization": "Bearer <SERVICE_ROLE_KEY>"}'::jsonb)$$);
```

## 5. The PWA

```bash
VITE_SUPABASE_URL=https://<your-domain> \
VITE_SUPABASE_ANON_KEY=<anon key from .env> \
npm run build        # emits dist/ wired to your instance
```

(Without the env vars the build is the local-data demo — fine for
stakeholder previews, wrong for production.)

Serve `dist/` with Caddy (automatic TLS):

```
idn.example.ca {
  root * /srv/idn/dist
  file_server
  try_files {path} /index.html   # SPA routing
}
```

See docs/BACKEND.md for the adapter architecture and the RPC mapping.
After deploying, run one smoke pass as each role against the live instance —
the Supabase adapter is type-checked against the migrations but only a live
instance exercises PostgREST/GoTrue end to end.

## 6. Backups & retention (SPEC §7.8)

- Nightly `pg_dump` to Hetzner Storage Box or S3-compatible bucket,
  encrypted (age/gpg), **30-day retention**; quarterly restore drill.
- `audit_log` is append-only and retained ≥ 7 years — exclude it from any
  data-pruning jobs.
- Uptime target 99.5%/month: a single region is acceptable; monitor with an
  external ping (UptimeRobot or similar) on `/` and the Supabase health
  endpoint.

## 7. Pre-launch checklist

- [ ] Privacy review completed (SPEC §7.4 — gates launch, not development).
- [ ] Two IT Administrator accounts exist and can both reach the admin panel.
- [ ] Twilio sender verified for Canadian carriers; test SMS to an Iqaluit number.
- [ ] Offer-expiry cron observed to run (check `audit_log` for `offer.expired`).
- [ ] Deadline reminder observed: an offer with under a day left gets `reminded_at` set and an `offer_reminder` notification.
- [ ] Holding-fee sweep observed: a fee in its last 30 days gets `reminded_at` and a `fee_renewal` notification (move a test fee's `term_end` on staging to see `due` and `lapsed` too).
- [ ] Restore drill performed from a real nightly backup.
- [ ] Sign-in events reach the app's audit log: sign in once and find `auth.login` under your name in the IT panel's audit log. Migrations `00047` and `00048` add a trigger to Supabase Auth's `auth.audit_log_entries`; if applying them printed "not allowed to add a trigger", run `00048` again as `supabase_admin` (it can be run again; `00047` can't). Check this again after every Supabase upgrade, since it relies on Supabase's internal table and action names.
- [ ] `expire_offers()` denied for a signed-in non-admin (run `npm run test:db`).
- [ ] The lock-order races pass on the PostgreSQL version staging runs: `supabase/tests/lock-races/setup.sh` then `races.sh` on a scratch database there or on a matching local server (every scenario "no deadlock").
