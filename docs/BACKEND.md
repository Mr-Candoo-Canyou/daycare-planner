# Backend mapping — local adapter ↔ Supabase

**Status: both adapters are implemented.** Every page consumes the `Backend`
interface (`src/backend/types.ts`); `src/backend/index.ts` selects the
implementation at build time:

- No env vars → `src/backend/local.ts` (in-browser demo over the domain
  engine; Vite dead-code-eliminates supabase-js from this build).
- `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` set → `src/backend/supabase.ts`
  (supabase-js over the RLS schema and RPCs below, Supabase Auth with
  password + magic-link sign-in, realtime invalidation on offers/entries/
  notifications per §4.2.2).

The frontend's domain layer (`src/domain/waitlist.ts` + `src/domain/store.ts`)
and the database layer (`supabase/migrations/`) implement the **same rules
twice, deliberately**: the TypeScript engine gives the demo and unit tests an
in-browser backend; the SQL functions are the production authority. Both are
tested (`npm test` — the engine's unit tests; `npm run test:db` — database
tests covering the same scenarios plus RLS; see the README for counts). The
Supabase adapter itself is type-checked against the column names, and a DB
test matches every `rpc()` call in `src/backend/supabase.ts` to a public
function with the same argument names that signed-in users may execute. It
has not been integration-tested against a live instance — do that on the
staging deploy (docs/DEPLOYMENT.md) before inviting users.

## Function mapping

| Frontend (src/domain) | Database (RPC / view) | Access enforced |
|---|---|---|
| `submit_application` (local adapter; a request key sent again answers with its first application: `replayedApplication`; the same child already applying or with a spot is refused: `alreadyApplying`) | `public.submit_application(name, dob, start, criteria, form_data, ranked[], request_key?)` (key since 00041; one record per child since 00050) | signed-in parent; a key is the caller's own and stands for one child; not the caller's child with the same name and birthday who has an open application or a spot (the apply page leads to that application's ranking instead) |
| `globalView` / `positionOf`; open spots in the child's age group (`openSpotsByGroup` at `ageGroupNeeded`, 00012) | `public.application_positions(application_id)`; My family reads every child's at once through `public.family_positions()` (00036), which gathers the same rows | parent of the application (`family_positions`: the caller's own children only) |
| `orderedWaitlist` + tier labels and tier index (00009) | `public.daycare_waitlist(daycare_id)`; open offers' `expires_at` read from `offers` under `offers_select_daycare` | staff/admin of that daycare; **rank never exposed** |
| `makeOffer` | `public.make_offer(entry_id)` | daycare admin of the entry's daycare |
| `acceptOffer` | `public.accept_offer(offer_id, retained[])` | parent of the child |
| `declineOffer` (releases that place) | `public.decline_offer(offer_id)` | parent of the child |
| `nextEligible` (per age group since 00014) | `daycare_waitlist().next_eligible` / `.group_needed` via `app.next_eligible_entry(daycare, group)` (internal) | staff/admin of that daycare |
| `groupCounts` for the daycare's own rooms | `public.daycare_group_spots(daycare)` (00014) | staff/admin of that daycare |
| `withdraw` | `public.withdraw_application(application_id, daycares[]?)` | parent |
| `rerankApplication` (keeps every date added; may add daycares never on this application, with the family's priority answers for them: `withAnswers`) | `public.rerank_application(application_id, daycares[], criteria?)` (00015, answers since 00049) | parent; open applications only |
| `reapply` (new application on the same child; places start now; request key as for `submit_application`) | `public.reapply(child_id, start, criteria, form_data, daycares[], request_key?)` (00015, key since 00041) | parent; no open application or spot, on this record or on another record for the same child (name and birthday, 00052); not at a daycare that marked the child ineligible |
| `lapseHoldingFee` ("Stop the holding fee"; paid or due) | `public.lapse_holding_fee(fee_id)` (00033) | parent (or system) |
| `renewHoldingFee` (another year from the old end; last 30 days of the year or the grace period; keeps at least one place) | `public.renew_holding_fee(fee_id)` (00033), returns the new end | parent of the child; audited; payment simulated, as at acceptance |
| `sweepHoldingFees` (on load, after the offer sweeps: renewal reminder 30 days out, `due` at the end of the year, lapse after `grace_days`, releasing kept places) | `public.sweep_holding_fees()` (00033), called by the `expire-offers` Edge Function | **service role only** (pg_cron); notices only while a place is kept; no names |
| applicant view (`getApplicant`: date of birth, start date, age groups, declared criteria for this daycare only (`criteriaAt`), form answers, date added) | `public.daycare_applicant(entry_id)` (00013; this daycare's answers since 00049) | staff/admin of that daycare, **active place only**; no rank, other daycares or parent identity |
| `tierIndexFor` (sibling, staff and neighbourhood tiers match the answer given for that daycare; community membership counts everywhere) | `app.tier_index(daycare, child)` over `children.criteria_indigenous` and `public.priority_answers` (00049) | internal; `npm run test:parity` compares whole lists in order |
| "Your details" (`getMyDetails` / `saveMyDetails`: name, mobile number, channels; mobile stored as E.164 by `normalizeMobile`) | the caller's own `profiles` row, read and updated directly (00003's column grant and `profiles_update_own`); trigger `profiles_mobile` runs `app.normalize_mobile()` (00051) | anyone signed in, their own row only; a number that isn't one is refused |
| channels per notification (`notify` in the engine; `channelsFor`) | the `notify` Edge Function, from the same file: `supabase/functions/_shared/channels.ts` | a spot offer and its deadline reminder go to every channel the person has (§4.2.3); anything else to the channels they chose; a text only with a mobile number |
| role grants from the IT panel (`grantRole` / `revokeRole`) | `public.grant_role(user, role, daycare?)` / `public.revoke_role(...)` (00019) | IT admin; not `parent`; two IT admins remain; not your own IT role; audited |
| template library editing from the IT panel (`saveTemplate` / `removeTemplate`) | `public.save_template(id?, template jsonb)` / `public.remove_template(id)` (00021) | IT admin; unique name (ignoring case); 1–6 tiers, each a known kind with a label; daycares' own tiers are copies, so never touched; audited |
| audit log (`searchAudit` / `exportAudit`): filter by actor, action and Iqaluit days; pages of 50; CSV of every match | `public.audit_search(filter jsonb, offset, limit)` / `public.audit_export(filter jsonb)` (00022) | IT admin; limit 1–200; dates `YYYY-MM-DD`; the export is itself audited (`audit.exported`) |
| daycare onboarding from the IT panel (`saveDaycare`) | `public.save_daycare(id?, profile jsonb)` (00020) | IT admin; name required; capacity whole numbers 0–500 per age group; a new daycare gets a general waitlist tier; tiers and subsidy are left to its admin; audited |
| `markIneligible` (active places only; closes the application if it was the last list, 00011) | `public.mark_ineligible(entry_id, reason)` | daycare admin; reason required |
| `moveEntry` | `public.move_entry(entry_id, direction)` | daycare admin; within-tier only |
| `expireOffers` (on load; 1st miss passes over, 2nd releases) | `public.expire_offers()` | **service role only** (pg_cron) |
| `remindExpiringOffers` (on load, after expiry; one deadline reminder per offer once < 24 h are left, if sent ≥ 24 h ago) | `public.remind_expiring_offers()` (00032), called by the `expire-offers` Edge Function after `expire_offers()` | **service role only** (pg_cron); no names in the body |
| `notifyAgeOuts` (on load, after the fee sweep: once per place, when the daycare doesn't take the child's group now but did when the place was added; one notice per child) | `public.notify_age_outs()` (00034), called by the `expire-offers` Edge Function; marker `waitlist_entries.age_out_notice_at`, not granted to clients | **service role only** (pg_cron); no names |
| `funderAggregates` (incl. children waiting, each once, and `asOf`, 00018) | `public.funder_overview()` | funder/IT; small cells pre-suppressed |
| broadcast (FunderPage inline) | `public.send_broadcast(body)` | funder; recipients snapshotted |
| `notify` (simulated channels) | `notify` Edge Function drains `public.notifications` | service role |
| `notifyDaycareAdmins` (own offer accepted/declined/expired, new family) | triggers on `offers` status and new `waitlist_entries` (00016) | daycare admins only; no names in bodies |
| `recentExits` ("Your offers lately") | `public.daycare_recent_exits(daycare)` (00016) | staff/admin of that daycare; last 30 days; only accepted, declined, second miss |
| flag/unflag an entry | `public.set_entry_flag(entry, bool)` | staff/admin of the daycare |
| add/read staff notes | `public.add_entry_note`, `public.daycare_entry_notes` | staff/admin of the daycare |
| tier editor (whole-list save) | `public.set_daycare_tiers(daycare, tiers)` | daycare admin; atomic replace |
| `availabilityByGroup` (directory, daycare page, apply ranking) | `public.directory_availability()` | anon-callable definer; **statuses only** (`app.group_counts()` behind it is not callable by any client role) |
| `groupCounts` / `openSpotsByGroup` | `app.group_counts(daycare)` | internal; exact per-group counts, for use inside role-checked functions |
| directory waitlist size | `public.directory_waitlist_bands()` (00017; was `directory_waitlist_sizes()`) | anon-callable definer; a band (`none`, `under5`, `from5to9`, `from10to19`, `from20`), never the count |

Plain-table reads (directory, own children, own offers, notifications,
settings) go through the Supabase client directly — RLS in
`00003_rls.sql` scopes every row.

## Building for each mode

```bash
npm run build                                    # demo build (local adapter)
VITE_SUPABASE_URL=https://idn.example.ca \
VITE_SUPABASE_ANON_KEY=<anon key> npm run build  # production build
```

Accounts with no role grants are parents (parents self-register; every other
role is granted by an IT Administrator via `role_grants`). The active role
context for multi-grant accounts is client-side state; data access is
enforced per-grant by RLS regardless of the selected context.

## Design invariants (must survive any refactor)

- Daycare roles never read `waitlist_entries` directly; `daycare_waitlist()`
  is their only surface, and it omits the parent's rank (SPEC §5).
- Parents read their own `waitlist_entries` rows, but only the columns
  granted in `00010` (id, application, child, daycare, rank, date added,
  status, pass-over flag). The daycare's `flagged`, `ineligible_reason` and
  `manual_order` stay internal (§4.3). A new column is unreadable by clients
  until a migration grants it; `test:db` checks the exact list and runs every
  `from('waitlist_entries')` select in `src/backend/supabase.ts` as a parent.
  My family reads a place marked ineligible from its `status` and shows it
  as inactive at that daycare, with no reason (§4.3).
- **Priority answers per daycare** (00049, W-1): "sibling enrolled", "parent
  works at" and "lives in the neighbourhood" are about one daycare, so they
  live in `public.priority_answers` (child, daycare, three yes/no), written
  only by `submit_application`, `reapply` and `rerank_application` for the
  daycares they rank or add. Only the parent can read the table: its rows
  name the family's other daycares, which no daycare may see (§5), so
  they must never go in a table staff can read (staff can read whole
  `children` rows). Daycares get their own answer through
  `daycare_applicant()`. `criteria` in the RPCs is `{"indigenous": bool,
  "sibling": [daycare ids], "staffChild": [...], "neighbourhood": [...]}`; a
  plain `true` (the shape before 00049) means every daycare in that call.
- Releases are indistinguishable: acceptance elsewhere, withdrawal, and
  holding-fee lapse all just advance the list (§4.2.3/§8).
- **Lock order** (reproduced deadlocks fixed in `00035`, `00037`, `00039`,
  `00040`, `00042`): every function that changes a child's places locks,
  in this order, **the child's application → the child's holding fee → a
  place's open offer → the place**, skipping levels it doesn't need but
  never going back up (`accept_offer`, `decline_offer`,
  `withdraw_application`, `rerank_application`, `lapse_holding_fee`,
  `mark_ineligible`, `expire_offers`, and `app.release_entry` for offer then
  place). Each reads what it needs to find those rows without locking,
  checks the caller may act, then locks and re-checks the state it acts on.
  Calls that rewrite several of one daycare's places (`make_offer`, which
  clears pass-over flags, and `move_entry`), each step of the expiry sweep
  (00043), each fee-lapse step of the fee sweep (00044) and the age-out
  sweep (00046), take the daycare row first,
  `for no key update`, which doesn't block the key-share locks that adding
  a place, an offer or an enrolment takes on it. Scheduled sweeps never make
  a family wait: they lock with `skip locked` or `nowait`, wait at most
  500 ms for anything else (`lock_timeout`), handle each row in its own
  exception block and leave what they can't get to the next hourly run. A
  new function that touches these rows should follow the same order;
  `test:db` checks the order in each definition, but PGlite can't run races
  (one connection), so check them on a real PostgreSQL:
  `supabase/tests/lock-races/` (`setup.sh`, then `races.sh`) runs the
  sixteen reproduced so far, with two connections each.
- Offer expiry timestamps are written at creation, server-side (§4.2.3);
  the sweep runs under the service role.
- A family's last good My family, notifications and session are kept on the
  phone (`src/backend/offlineCopy.ts`, production only), used only when
  loading fails, or at once while the server can't be reached
  (`src/backend/reachability.ts`: the browser says it's offline, the
  latest request got no answer, or none within 8 s), and shown "As of …"
  until the server answers; the load goes on in the background. Before a
  lookup answers, the session copy is used only for the user Supabase has
  stored as signed in on the device, and only when the parent role is the
  one in use there. Sign-out (here, in another tab, or the
  server saying nobody is signed in) removes every copy. Copies belong to
  one person: on any auth event naming a user (signing in over another
  account sends no sign-out) only that person's stay, the session copy is
  used only for the person signed in, and an answer that lands after a
  clear or a change of person isn't kept. Only the family role's session
  is kept; daycare, funder and IT sessions aren't. A pending
  application's request key is kept the same way until it's confirmed, the
  child as a fingerprint, not by name.
- After a token refresh fails, supabase-js answers every refresh of that
  token with the same failure for 60 s without asking the server, so with
  an expired token every read failed for up to a minute after the
  connection came back. There's no public way past it in 2.110.5, so
  `src/backend/refreshCooldown.ts` drops the cached failure (a protected
  field) when the browser says it's back online and when someone taps "Try
  again" (`Backend.tryAgain()`, the only way on Wi-Fi with no internet,
  where the browser never says so). Its test runs the installed supabase-js
  and fails if the field or the cooldown changes: recheck on every upgrade.
- The session lookup (`getSession()` in `src/backend/supabase.ts`) is one
  round trip: it reads the sign-in stored on the device (refreshing an
  expired token first), then asks the auth server whether it still holds
  (`auth.getUser(token)`) while reading that person's profile, grants and
  the daycare names. It returns nothing until the auth server has answered,
  and uses the rows only if the server named the same person; a first
  sign-in's profile row is created only after that answer. Reads are still
  made with the stored token and checked by RLS, as every read is
  (`src/backend/sessionLookup.test.ts`, 2027-01-02).
- A page's first reads go out with the session lookup, not after it
  (`startFirstReads()` in `src/backend/index.ts`, called from `main.tsx`;
  `src/backend/prefetch.ts`): on opening My family (with the settings),
  notifications, Your details or the funder's dashboard, and the header's
  unread count on any page, for the person
  stored as signed in on the device. The page still mounts only once the
  session has answered and the role allows it; its `useQuery` then takes
  the read (`prefetched`) instead of asking again, once, only under a key
  naming that person, only within 15 s of its start (so its first timed
  refresh comes before it would be marked "As of …"), only if it hasn't
  failed, and only if nothing was cleared since (a sign-out or a change of
  person). Any change event, the connection coming back, or the server
  becoming unreachable forgets every started read, so the page asks for
  itself then; one that fails after being taken is asked for once more by
  the page. Its freshness time is when it answered. The first auth event
  of a page load (supabase-js reporting the sign-in it found on starting)
  isn't a change. A new page can join by adding its read there and passing
  the same key.
- API answers are never cached by the service worker (`public/sw.js` caches
  only the app shell), and a failed connection is never read as "signed
  out" or "no data": the adapter throws, so live views keep the last copy
  and mark it "As of …" (SPEC §7.3, `LiveView` in
  `src/components/Freshness.tsx`) instead of showing an empty page.
- `audit_log` is append-only — there is no UPDATE/DELETE grant or policy.
- Every IT change is audited (00027): system settings and new form versions by triggers, under the caller's name; daycares, policy templates, role grants and daycare tiers have no direct write grant for client roles, only their audited RPCs.
- A parent's outreach consent (flag / unflag) is audited by a trigger on `profiles` (00028), as in the demo. Sign-ins, sign-outs, sign-ups and password resets (SPEC §7.5) are copied from Supabase Auth's own log (`auth.audit_log_entries`) into `audit_log` by a trigger (00047, 00048), with the demo's action names (`auth.login`, `auth.logout`, plus `auth.signup`, `auth.link_requested` for a sign-in or password-reset link, which GoTrue doesn't tell apart, and `auth.password_changed`); nothing in the copy can stop the auth event itself. It depends on Supabase internals, so check it after each upgrade.
- Availability is derived, never stored, and the public sees it as a status
  per age group only. No anon-callable function returns enrolment or
  open-spot counts (`app.group_counts()` is revoked from every client role).
- Funders see child data never, flagged-parent contact info only while the
  parent's consent flag is set (§4.8.1), aggregates only with `<5`
  suppression (§4.8).
