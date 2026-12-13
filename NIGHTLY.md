# Nightly work plan

This file drives the scheduled overnight work sessions on this repo. Each session starts fresh with no memory of earlier ones, so **everything a session needs to know lives here**. Edit any part of it: the next session follows whatever it says.

## Goal

In Will's words: *"Make it really good. Right now it's kind of chunky and not necessarily something that I could see anyone using."*

Working interpretation (edit if it's wrong): the people this is for should be able to pick it up without help and want to keep using it. That means a parent on a phone in Iqaluit, often on a slow connection; a daycare director who has a few minutes between drop-offs; and a funder who needs a clear picture fast. The feature set from SPEC.md v1 is mostly there. The work now is making it feel simple, fast, clear and trustworthy, and closing the functional gaps people would actually hit.

## Notes from Will

Write instructions for the next session here. A session handles these first, then deletes the ones it has finished.

(None right now.)

## How each session works

1. Read this whole file, then skim `README.md` and the parts of `SPEC.md` that relate to tonight's task.
2. If there's anything under **Notes from Will**, that comes first.
3. Otherwise take the first unchecked item under **Up next**. If it's already done in the code, tick it off, log that, and take the next one. If it's too big for one session, split it, do the first piece, and put the remaining pieces back at the top of the list.
4. **Do one task, then stop.** Don't start a second one, even if there's time left.
5. Check the work before committing:
   - `npm ci`, `npm test`, `npm run build`
   - `npm run test:db` if anything under `supabase/` changed
   - `npm run test:parity` if availability or age-group logic changed in either backend (it checks the engine and SQL give identical results)
   - For UI changes, look at the affected screens at phone width (390 px) and desktop width (1280 px) in a headless browser if one can be installed. If not, say so in the log.
6. If every check passes, commit to `main` with a clear message and push.
7. If a check fails and you can't fix it in this session, leave `main` alone. Push the work to a branch named `claude/nightly-YYYY-MM-DD` and explain in the log what's broken.
8. In the same commit, update this file:
   - tick the task off
   - add a log entry at the top of **Log**: the date, what changed, and what should come next
   - add any new tasks you found to **Up next** or **Later**
   - put decisions that belong to Will under **Questions for Will** instead of guessing
9. Stop. End with a short summary: what changed, the commit or branch, and any question for Will.

### Rules

- Never force-push, rewrite history, or delete branches.
- Don't change product decisions in `SPEC.md` on your own. Raise them under **Questions for Will**.
- Never weaken the privacy guarantees: RLS tests, small-cell suppression, and the role-scoping rules in SPEC §3 and §5. If a change touches them, `npm run test:db` must pass.
- Demo mode (`npm run dev` with no Supabase env vars) must keep working.
- No new paid services, external accounts, API keys or secrets.
- Don't machine-translate into Inuktitut. Leave translation for a human translator.
- Keep commits focused on the night's task. Don't reformat unrelated files.

## Up next

Ordered by `docs/UX-AUDIT.md` (UX-# numbers refer to its findings). To check UI work at both widths, run `scripts/ux-walk.cjs` (see the end of the audit) and compare against the audit's numbers.

- [x] **UX audit.** Done 2026-12-10: see `docs/UX-AUDIT.md` and the screenshots in `docs/ux-audit/`.
- [ ] **Design foundations + phone header** (UX-9, UX-4). Turn `src/components/ui.tsx` into a small consistent kit:
  - a type scale with a 14 px floor for anything a user must read before acting
  - controls at least 44 px tall on touch
  - `Field` (label, hint, inline error)
  - `ConfirmDialog` (states the consequence; the button uses a specific verb)
  - `Toast`
  - `Loading`, `ErrorState` (with retry) and `EmptyState`

  Apply the kit to `Layout.tsx` only:
  - a one-row phone header (logo + menu button), with the role's destinations in a menu sheet or bottom bar. The header is currently 168 px plus a 60 px banner.
  - an account menu that stays on screen at 390 px. It's currently clipped off the left edge.
  - a one-line, plain-language demo banner.

  Pages get restyled in later tasks.
- [ ] **Safe actions** (UX-2, persona review #12). Use the kit's `ConfirmDialog` and `Toast` for:
  - declining an offer: say the spot goes to the next family and you stay on your other lists
  - "Offer the spot": name the child, and disable the button while the request is in flight so a double-tap can't send two offers
  - "share my contact info" with funders
  - priority-rule changes (✕, ↑/↓, add template, add custom tier)
  - funder broadcast: preview plus recipient count
  - IT form-field delete

  Replace every native `confirm()` (leave list, withdraw, stop fee). Show a success toast for each of these and for application submit. IT settings get an explicit Save instead of saving on each keystroke.
- [ ] **Daycare waitlist on a phone** (UX-1, part of UX-8).
  - Below `sm`, show one card per child with an action sheet, instead of the 7-column table. The table is currently 278 px wider than the screen and its actions can't be reached.
  - Disable ↑/↓ at tier boundaries and say why, instead of silently ignoring the tap.
  - Show the offer's expiry on "Offer out".
- [ ] **Offer response** (UX-3).
  - Show the deadline as weekday, date, time and days left (America/Iqaluit).
  - Name the waitlists that accepting releases.
  - Make each notification open what it's about. Drop vendor names and per-channel badges from parent-facing copy.
  - After accepting, show next steps.
- [ ] **Apply flow** (UX-7).
  - Keep the parent's intent through sign-in (return to `/apply`), and pre-add the daycare they came from.
  - Inline field errors, with focus on the first one.
  - A success toast, then scroll to the new child on My family.
  - Ranking cards already show availability per age group (2026-12-12). Once date of birth and start date are filled in, highlight the group this child needs (`ageGroupNeeded()`).
  - Let the parent pick an existing child instead of re-typing.
- [ ] **My family clarity** (UX-10, UX-5).
  - Lead each child's card with one plain sentence ("Maata is #2 at Aakuluk, your first choice").
  - Replace the "children ahead / open spots" totals, which double-count and ignore age group. `application_positions()` still returns a whole-daycare open-spot total; the per-group counts now exist (`groupCounts()` / `app.group_counts()`).
  - Move Leave and Withdraw into a per-child "Manage" menu.
  - Move the outreach card to the bottom, styled as secondary.
- [ ] **Loading and error states on every page** (UX-6). Use `Loading`/`ErrorState` wherever pages `return null` or ignore `query.error` (11 places). Catch mutation errors and show them. Add an inline loading shell to `index.html`: it's a blank white page for about 7 s on Slow 3G.
- [ ] **Applicant view for daycares** (UX-8). A row detail showing date of birth, desired start date and the application's form answers, limited to what SPEC §4.3 allows for the daycare's own applicants. If any Supabase query or RLS changes, `npm run test:db` must pass.
- [ ] Persona review #5: make offers age-group aware (open spots per room; "next eligible" filtered to that room) in both `waitlist.ts` and SQL. Use the shared per-group helpers from 2026-12-12: `openSpotsByGroup()` / `groupCounts()` and `app.group_counts()` (internal; call it only from role-checked functions). Run `npm run test:parity`.
- [ ] Persona review #4: let a family re-apply after withdrawing (reusing the child record), and re-rank an active application without resetting `date_added`. The apply page already promises "You can edit rankings".
- [ ] Persona review #7: notifications for daycare admins (accepted, declined, expired, new application).
- [ ] Persona review #8: flag waitlisted children who have aged out of what a daycare serves.
- [ ] Persona review #9: band public waitlist sizes on the directory and detail pages (the SQL side is `directory_waitlist_sizes()`), and put "Apply" near the top of the daycare page on phones (UX-5). Per-age-group availability is done (2026-12-12).
- [ ] **Funder dashboard clarity** (UX-11).
  - Add a headline count of unique children waiting.
  - Add a "data as of" time.
  - Say that per-daycare waitlist counts include children waiting at several daycares.
  - Add recipient counts to the broadcast history.
- [ ] Persona review #6: IT panel for daycare onboarding, role grant and revoke, and template CRUD. Include UX-12: readable role names, untruncated form-field labels, and hiding actions that can never apply.
- [ ] Persona review #13, #14, #15: wait-time explainer, audit log filters and export, and a seeded admin account for each daycare.
- [ ] **Copy pass** (UX-13).
  - Remove SPEC section numbers and vendor names from user-facing text.
  - Friendly dates ("Tue 15 Dec") instead of ISO.
  - `tel:`/`mailto:` links on daycare pages.
  - Per-route page titles.
  - A proper not-found page.

## Later

- Performance against the SPEC §7.8 budget (≤ 250 KB gzipped JS on the directory; interactive in under 5 s on throttled 3G).
- Daycare waitlist rows and the funder's waitlist-by-age-group still take "today" from the server in SQL (`current_date`) and from UTC in the engine, so the two can disagree for a few hours on a child's month-birthday. Switch both to `app.today()` / `iqaluitDate()`, as availability does.
- Accessibility pass (keyboard, screen reader labels, contrast). Also: modal semantics (`role="dialog"`, focus trap, Escape to close) and one `h1` per page.
- Funder items from SPEC §4.8 that don't exist yet: waitlist by neighbourhood, and PDF export.
- Real daycare photos in place of emoji (SPEC §4.1). This needs content from the daycares.
- Check the phone flows on real iOS Safari and Android. The audit used headless Chromium only.
- Route-level code splitting. One 115 KB chunk serves every role today; only worth doing if the §7.8 budget gets tight.
- Replacing simulated pieces with real ones: server-side offer-expiry schedule, SMS/push/email delivery, holding-fee payments.
- v2 operations modules (SPEC §7.7): enrolled-child management, attendance, staff scheduling, subsidy tracking.

## Questions for Will

- Persona review #10 and #11 need a retention decision: how long should a daycare keep access to a family's record after they withdraw, and how long should broadcast recipient snapshots be kept?

## Log

- **2026-12-12, Will's notes: opt-in holding fee + automatic availability.** Did both notes in one session.
  - The accept dialog now starts with no lists kept. The default button is "Accept spot"; the fee applies only if the parent ticks a list.
  - Availability is derived per age group in both backends. The stored `availability` field and "Closed to applications" are gone (new migration `00007`). Directory cards, the daycare page and the apply page's ranking cards show Open / Waitlist / Not offered per group. The public sees statuses only. SPEC §4.1 and §6 updated to match.
  - How I read the note:
    - A child's group is their age group on their desired start date, or today once that's passed (SPEC §4.2.7). This applies to enrolled, offered and waiting children alike, so an accepted offer fills the same group it held.
    - "Waiting" leaves out children who already hold an open offer from that daycare, because they're counted against the spots. So 2 spots with 1 offer out and nobody else waiting reads Open: a new family could get the other spot.
  - Privacy: `directory_stats()` gave anonymous visitors exact enrolment counts per group, and with public capacity that meant exact open spots. It's replaced by `directory_availability()` (statuses only) and `directory_waitlist_sizes()`. The counts function `app.group_counts()` is revoked from every client role. A new test proves anon reads statuses only and no child, application, entry, offer or enrolment rows.
  - Fixed two places where the backends disagreed:
    - The engine counted months without the day-of-month, and in local time, unlike SQL's `age()`.
    - "Today" was UTC in the engine but the server's time zone in SQL.
    - Both now use the date in Iqaluit (`iqaluitDate()` / `app.today()`).
  - Added `npm run test:parity`. It loads the demo seed and randomized data, with birthdays near the age boundaries, into the real migrations and checks that both backends give identical counts and statuses. Result: 192 group statuses, 4 server time zones, 0 mismatches. It caught the "today" bug; mutating either fix makes it fail.
  - Demo seed: Tundra Buds preschool now has open spots and Nanuq has no infant room, so all three statuses show.
  - Checks: `npm ci`, 28 unit tests, 29 DB tests, parity, build. Checked directory, daycare page, apply ranking and the accept dialog at 390 px and 1280 px in headless Chromium: no horizontal overflow on those screens, no console errors. Status text wraps instead of truncating, so longer translations will fit.
  - Next: **Design foundations + phone header**.
- **2026-12-11**: Will answered both questions from the UX audit. The holding-fee box starts unchecked; availability is fully automatic and per age group, with no manual "Closed". Both are recorded under *Notes from Will* for the next session.
- **2026-12-10, UX audit**: Walked every role's main flows on the production build (demo mode) at 390 px and 1280 px in headless Chromium.
  - Wrote `docs/UX-AUDIT.md`: 13 findings ranked by how likely they are to stop someone, plus 15 screenshots in `docs/ux-audit/`.
  - Added `scripts/ux-walk.cjs` so later sessions can re-run the walk, its metrics and the throttled load timing.
  - Added `@source not "../docs"` to `src/index.css`. Tailwind v4 was reading class-like words in the docs and shipping about 1.3 kB of unused CSS. Layout is unchanged on all 29 desktop screens.
  - Biggest problems, all on phones and all in behaviour (desktop is mostly fine):
    - 87 % of tap targets on phone screens are under 44 px.
    - The daycare waitlist is 278 px wider than the screen, with its actions out of reach.
    - The account menu is clipped off-screen.
    - Consequential actions happen on one tap with no feedback. A double-tap on "Offer the spot" sends two offers.
    - The offer response is under-explained.
  - Rewrote *Up next* in that order. Folded persona review #12 into "Safe actions", and split "Parent experience on a phone" into Offer response, Apply flow and My family clarity.
  - Not covered: Supabase mode, iOS Safari, screen readers.
  - Next: **Design foundations + phone header**.
- **2026-12-10**: Nightly sessions set up. The first session starts with the UX audit.
