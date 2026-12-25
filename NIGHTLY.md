# Nightly work plan

This file drives the scheduled overnight work sessions on this repo. Each session starts fresh with no memory of earlier ones, so **everything a session needs to know lives here**. Edit any part of it: the next session follows whatever it says.

## Goal

In Will's words: *"Make it really good. Right now it's kind of chunky and not necessarily something that I could see anyone using."*

Working interpretation (edit if it's wrong): the people this is for should be able to pick it up without help and want to keep using it. That means a parent on a phone in Iqaluit, often on a slow connection; a daycare director who has a few minutes between drop-offs; and a funder who needs a clear picture fast. The feature set from SPEC.md v1 is mostly there. The work now is making it feel simple, fast, clear and trustworthy, and closing the functional gaps people would actually hit.

## Notes from Will

Write instructions for the next session here. A session handles these first, then deletes the ones it has finished.

## How each session works

1. Read this whole file, then skim `README.md` and the parts of `SPEC.md` that relate to tonight's task.
2. If there's anything under **Notes from Will**, that comes first.
3. Otherwise take the first unchecked item under **Up next**. If it's already done in the code, tick it off, log that, and take the next one. If it's too big for one session, split it, do the first piece, and put the remaining pieces back at the top of the list.
4. **Do one task, then stop.** Don't start a second one, even if there's time left. (End-of-week sessions are the exception: see below.)
5. Check the work before committing:
   - `npm ci`, `npm test`, `npm run build`
   - `npm run test:db` if anything under `supabase/` changed
   - `npm run test:parity` if availability or age-group logic changed in either backend (it checks the engine and SQL give identical results)
   - `npm run i18n:extract` if any `t('key', '…')` text changed. The generated `src/i18n/en.json` wins over the inline default, so new copy doesn't show until you run it.
   - For UI changes, look at the affected screens at phone width (390 px) and desktop width (1280 px) in a headless browser if one can be installed. If not, say so in the log.
6. If every check passes, commit to `main` with a clear message and push.
7. If a check fails and you can't fix it in this session, leave `main` alone. Push the work to a branch named `claude/nightly-YYYY-MM-DD` and explain in the log what's broken.
8. In the same commit, update this file:
   - tick the task off
   - add a log entry at the top of **Log**: the date, what changed, and what should come next
   - add any new tasks you found to **Up next** or **Later**
   - put decisions that belong to Will under **Questions for Will** instead of guessing
9. Stop. End with a short summary: what changed, the commit or branch, and any question for Will.

### End-of-week sessions

Will's weekly Claude usage resets on Saturday at 7:00 am Iqaluit time, and whatever is unused is lost. Sessions on Friday evening and early Saturday morning use up what's left. They follow everything above, with these differences:

- After a task is checked, committed and pushed (steps 5 to 8), go back to step 3 and take the next one. Keep going until the stop time in the session's instructions, until only blocked items are left, or until usage runs out.
- Commit and push after every task, so nothing is lost if the session is cut off. Before each push, pull and rebase onto `origin/main`.
- Before starting each task, check the time with `TZ=America/Iqaluit date`. Don't start a new task after the stop time.
- If an item is waiting on Will, skip it and take the next one that isn't. If only blocked items are left, take something from **Later** that doesn't depend on an open question. If there isn't one, stop.
- Mark each log entry "(end-of-week)".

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
- [x] **Design foundations + phone header** (UX-9, UX-4). Done 2026-12-14. Turn `src/components/ui.tsx` into a small consistent kit:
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
- [x] **Safe actions** (UX-2, persona review #12). Done 2026-12-16. Use the kit's `ConfirmDialog` and `useToast()` for these (see the comments in `ui.tsx`: `onConfirm` can return a promise, and the dialog then blocks double taps and shows failures inline; `Button` has `busy` for in-flight requests outside a dialog):
  - declining an offer: say the spot goes to the next family and you stay on your other lists
  - "Offer the spot": name the child, and disable the button while the request is in flight so a double-tap can't send two offers
  - "share my contact info" with funders
  - priority-rule changes (✕, ↑/↓, add template, add custom tier)
  - funder broadcast: preview plus recipient count
  - IT form-field delete

  Replace every native `confirm()` (leave list, withdraw, stop fee). Show a success toast for each of these and for application submit. IT settings get an explicit Save instead of saving on each keystroke.
- [x] **Daycare waitlist on a phone** (UX-1, part of UX-8). Done 2026-12-22 (cards below 1024 px, not `sm`: see the log).
  - Below `sm`, show one card per child with an action sheet, instead of the 7-column table. Since 2026-12-16 the table scrolls sideways inside its card (the page no longer overflows, so dialogs fit), but its actions still need a sideways swipe to reach.
  - Disable ↑/↓ at tier boundaries and say why, instead of silently ignoring the tap.
  - Show the offer's expiry on "Offer out".
  - Tier names wrap into three-line pills in the table on phones (14 px badges since 2026-12-14). The card layout fixes this.
  - Give the remaining row actions the Safe-actions treatment: Flag/Unflag, ↑/↓, Note save and Mark ineligible have no busy state, no error handling and no toast.
  - Keep the "Next eligible" card and its one-line pass-over hint (2026-12-20) on the card layout. Rows carry `nextEligible` and `passedOver`; don't recompute who's next on the page.
- [x] **Keep daycare-internal columns away from parents** (found 2026-12-22). Done 2026-12-24 with a column grant (`00010`; see the log).
  - `entries_select_parent` lets a parent read their own `waitlist_entries` rows, and `grant select on all tables` in `00003_rls.sql` covers every column. So a parent can read `flagged` and the daycare's `ineligible_reason`, which SPEC §4.3 calls internal. Checked against PGlite: the parent's API query returned the flag and the reason text.
  - Fix with column grants (revoke table `select` on `waitlist_entries` from `authenticated`, grant only the columns parents need) or a parent-facing view. Check every `from('waitlist_entries')` in `src/backend/supabase.ts` still works (today there's one, selecting `id, skip_next_offer`). Add a DB test that a parent can't read either column. `npm run test:db` must pass.
- [x] **Ineligible places, parent side** (SPEC §4.3, found 2026-12-22). Done 2026-12-25 (`00011`; see the log). SPEC says the parent sees the place as *inactive at this daycare*. Today it just disappears from My family with no word. And if it was the child's last list, the application stays `pending` with no active list (checked in PGlite), unlike a decline, which calls `app.close_if_no_lists_left()`. Do both in both backends. Whether the family also gets a notification is under *Questions for Will*.
- [x] **Offer response** (UX-3). Done 2026-12-25 (see the log).
  - Show the deadline as weekday, date, time and days left (America/Iqaluit). `src/i18n/dates.ts` (2026-12-22) has `formatWeekdayDate`, `formatTime` and `timeLeft` (calendar days, plus `underADay`); the daycare waitlist's `OfferDeadline` shows how they read together.
  - Name the waitlists that accepting releases.
  - Make each notification open what it's about. Drop vendor names and per-channel badges from parent-facing copy.
  - After accepting, show next steps.
- [x] **Apply flow** (UX-7). Done 2026-12-25 (see the log), except picking an existing child, which moved to persona review #4 because it needs the same backend change as re-applying.
  - Keep the parent's intent through sign-in (return to `/apply`), and pre-add the daycare they came from.
  - Inline field errors, with focus on the first one.
  - A success toast, then scroll to the new child on My family.
  - Ranking cards already show availability per age group (2026-12-12). Once date of birth and start date are filled in, highlight the group this child needs (`ageGroupNeeded()`).
- [x] **My family clarity** (UX-10, UX-5). Done 2026-12-25 (`00012`; see the log). Whether to count each child ahead once is under *Questions for Will*.
  - Lead each child's card with one plain sentence ("Maata is #2 at Aakuluk, your first choice").
  - Replace the "children ahead / open spots" totals, which double-count and ignore age group. `application_positions()` still returns a whole-daycare open-spot total; the per-group counts now exist (`groupCounts()` / `app.group_counts()`).
  - Move Leave and Withdraw into a per-child "Manage" menu. The kit's `SheetAction` (2026-12-22) is built for this: a `Modal` listing `SheetAction`s, as in the daycare waitlist's `RowSheet`.
  - Move the outreach card to the bottom, styled as secondary.
  - The holding-fee line ("Covers N higher-ranked waitlists") counts places that were since released by Leave list or a decline, in both adapters. Count only active places.
  - Missed-offer notes (2026-12-20) sit above the positions table, one per daycare. Fold them into the per-child sentence if that reads better.
- [x] **Loading and error states on every page** (UX-6). Done 2026-12-25 (see the log). Use `Loading`/`ErrorState` wherever pages `return null` or ignore `query.error` (9 places left; the daycare waitlist was done 2026-12-22, notifications and the apply page 2026-12-25). Catch mutation errors and show them. Add an inline loading shell to `index.html`: it's a blank white page for about 7 s on Slow 3G.
- [x] **Applicant view for daycares** (UX-8). Done 2026-12-25 (`00013`; see the log). Narrowing staff's direct read of `children` waits on the retention question (now under *Later*). A row detail showing date of birth, desired start date and the application's form answers, limited to what SPEC §4.3 allows for the daycare's own applicants. If any Supabase query or RLS changes, `npm run test:db` must pass.
  - Same shape as the 2026-12-24 fix, other side (from reading `00002`/`00003`, not tested): `children_select` lets staff read whole `children` rows (every priority criterion, `form_data`, `parent_user_id`) for any child who was ever on their list, including after the family leaves, because `app.daycare_knows_child()` ignores the place's status. Once this view settles which fields a daycare needs, narrow the grant the way `00010` does. How long access should last after a family leaves is the retention question under *Questions for Will*.
- [x] Persona review #5 (done 2026-12-25, `00014`; see the log): make offers age-group aware (open spots per room; "next eligible" filtered to that room) in both `waitlist.ts` and SQL. Use the shared per-group helpers from 2026-12-12: `openSpotsByGroup()` / `groupCounts()` and `app.group_counts()` (internal; call it only from role-checked functions). Run `npm run test:parity`.
- [x] Persona review #4 (done 2026-12-25, `00015`; see the log): let a family re-apply after withdrawing (reusing the child record), and re-rank an active application without resetting `date_added`.
  - Also from UX-7: on the apply page, let the parent pick an existing child instead of re-typing. Both backends always create a new child today (`submit_application` inserts one), so this needs an "apply for this child" path in both, refusing a child who already has an open application.
  - The apply page's closing note mentions changing the ranking again (2026-12-25).
  - Since 2026-12-25 an application also closes when a daycare marks the child's last list ineligible, and My family says so ("isn't on any other waitlist, so the application is closed"). There's no next step offered yet; once re-applying exists, link it from that note and from the "Application closed" badge's card.
- [x] Persona review #7 (done 2026-12-25, `00016`; see the log): notifications for daycare admins (accepted, declined, expired, new application).
  - Will, 2026-12-21: **daycares must be told when a family declines their offer, and when a second unanswered offer takes the child off their list.** Both ways: a line on the waitlist page (e.g. "Maata's family declined your offer on Tue 22 Dec") and a notification to the daycare admin. Only these two exits are named; acceptance elsewhere, withdrawal and fee lapse still look like the list advancing. Will chose to keep this here in the queue rather than do it first.
  - The data is there: a decline leaves the offer `declined`, a second miss leaves it `expired` with the place released. On phones the waitlist is cards (2026-12-22); the line fits where the `RowStatus` badges go, or above the tier groups. Update the waitlist page's privacy note ("when a family leaves the list, no reason is attached") to match, and keep names out of notification bodies as for parents. SPEC §4.2.3, §5 and §8 already say this.
- [x] Persona review #8 (done 2026-12-25; see the log): flag waitlisted children who have aged out of what a daycare serves.
  - Not done: telling the family when it happens (a notification the day a child crosses into a group the daycare doesn't take). It needs a daily job on the server, like the offer-expiry sweep; the flag shows whenever they look.
- [x] Persona review #9 (done 2026-12-25, `00017`; see the log): band public waitlist sizes on the directory and detail pages (the SQL side is `directory_waitlist_sizes()`), and put "Apply" near the top of the daycare page on phones (UX-5). Per-age-group availability is done (2026-12-12).
- [x] **Funder dashboard clarity** (UX-11). Done 2026-12-25 (`00018`; see the log).
  - Add a headline count of unique children waiting.
  - Add a "data as of" time.
  - Say that per-daycare waitlist counts include children waiting at several daycares.
  - Add recipient counts to the broadcast history.
- [ ] Persona review #6: IT panel (§4.9). Split 2026-12-25; **Users & roles** (`00019`) and the **form editor** are done (see the log). Remaining pieces, in order:
  - **Daycare onboarding:** create and edit a daycare's profile and per-group capacity (`daycares_write_it` RLS exists; add a definer function or trigger so each change is audited), then name its first admin with the role editor.
  - **Template library editing:** add, edit and remove policy templates (`templates_write_it` exists), audited.
  - The audit log's phone overflow (+107 px) goes with persona review #14's filters and export.
- [ ] Persona review #13, #14, #15: wait-time explainer, audit log filters and export, and a seeded admin account for each daycare.
  - The demo audit log already names admins who don't exist (`u_admin_sikusiilaq`, and `u_admin_nanuq` since 2026-12-25), so the IT audit page shows those raw IDs as the actor. Seeding the admins fixes it.
- [ ] **Copy pass** (UX-13).
  - Remove SPEC section numbers and vendor names from user-facing text.
  - Friendly dates ("Tue 15 Dec") instead of ISO. Use `src/i18n/dates.ts`; the daycare waitlist, the offer banner and dialog, and notifications already do. Note that ICU's en-GB writes September as "Sept". Still ISO: the offer notification's body ("Sign in to respond by 2026-12-30"), which is the SMS text built in both backends (engine `makeOffer`, SQL `make_offer`'s `to_char`): change both and the DB tests that read the body. For a date-only value such as a desired start date, format it at noon UTC (see `formatDay` in `FamilyPage.tsx`), or Iqaluit's clock shows the day before.
  - `tel:`/`mailto:` links on daycare pages.
  - Per-route page titles.
  - A proper not-found page. The daycare page's is done (2026-12-25); an unknown route still redirects to the directory.

## Later

- Narrow staff's direct read of `public.children` once Will answers the retention question. `children_select` lets staff read whole rows (every criterion, `form_data`, `parent_user_id`) for any child ever on their list, including after the family leaves, because `app.daycare_knows_child()` ignores the place's status. Since 2026-12-25 the page reads applicants only through `daycare_applicant()` (`00013`, active places only), and the adapter has no daycare-side `from('children')`, so dropping `app.daycare_knows_child(id)` from the policy (or limiting it to active places, or to a retention window) breaks nothing on the page. `npm run test:db` must pass.
- Performance against the SPEC §7.8 budget (≤ 250 KB gzipped JS on the directory; interactive in under 5 s on throttled 3G).
- Daycare waitlist rows and the funder's waitlist-by-age-group still take "today" from the server in SQL (`current_date`) and from UTC in the engine, so the two can disagree for a few hours on a child's month-birthday. Switch both to `app.today()` / `iqaluitDate()`, as availability does.
- The blanket `grant execute on all functions in schema app` in `00003_rls.sql` also covers definer helpers like `app.release_entry()`. Harmless while PostgREST exposes only `public`, but revoke them from client roles for defence in depth (00007 and 00008 already revoke their own helpers). `npm run test:db` must pass.
- Accessibility pass (keyboard, screen reader labels, contrast). Also: modal semantics (`role="dialog"`, focus trap, Escape to close) and one `h1` per page.
- Funder items from SPEC §4.8 that don't exist yet: waitlist by neighbourhood, and PDF export.
- Real daycare photos in place of emoji (SPEC §4.1). This needs content from the daycares.
- Check the phone flows on real iOS Safari and Android. The audit used headless Chromium only.
- Route-level code splitting. One 115 KB chunk serves every role today; only worth doing if the §7.8 budget gets tight.
- Replacing simulated pieces with real ones: server-side offer-expiry schedule, SMS/push/email delivery, holding-fee payments.
- On the first live Supabase instance (staging), check that Realtime still delivers `waitlist_entries` changes to parents under the `00010` column grant, and that the payloads leave out `flagged`, `ineligible_reason` and `manual_order`. PGlite has no Realtime, so this is untested.
- v2 operations modules (SPEC §7.7): enrolled-child management, attendance, staff scheduling, subsidy tracking.

## Questions for Will

- How should a daycare leave the network (closing, or leaving the platform)? IT can now add and edit daycares (2026-12-25) but not remove them: deleting one would take its waitlists, offers and enrolment records with it, and SPEC doesn't say what families should see or whether the records must be kept. Options: no removal (today), a "closed" flag that hides it from the directory and closes its waitlists with a notice to families, or deletion after a retention period. (Asked 2026-12-25.)
- When a daycare marks a child ineligible, should that stop the family adding that daycare back later, on a new application or by re-ranking? SPEC §4.3 says "ineligible for their centre", so I made it stick (2026-12-25): the apply page and the ranking dialog don't offer that daycare and say why. The daycare has no way to undo it, though, so a child marked ineligible as a baby could never apply there as a preschooler. Keep it, let families apply again there, or let daycares lift it? (Asked 2026-12-25.)
- Offers are per age group now (2026-12-25). Your rule passes a child who didn't answer over for "the daycare's next offer after the expiry, which refills the spot they missed". With one offer button per room those can differ, so I made it the daycare's next offer **in that child's age group**: an infant who missed an infant offer stays passed over through a toddler offer, until the infant spot is refilled. Is that what you meant? (The other reading, any next offer at the daycare, is a one-line change in both backends.) (Asked 2026-12-25.)
- My family's "places ahead" figure (SPEC §4.2.2's "total children ahead … across all their ranked daycares") adds up the positions on each list, so a child who is ahead on two of the family's lists counts twice. It's labelled "all lists added up" now. Counting each child once is easy, but it tells the parent how many of the children ahead are on several of the same lists, which is cross-daycare application data (§5) in a small community. Keep the added-up figure, count each child once, or replace it with the closest list ("fewest ahead: 1, at Aakuluk")? (Asked 2026-12-25.)
- When a daycare marks a child ineligible, should the family get a notification? SPEC §4.3 only says they see the place as inactive at that daycare. The reason is internal, so it wouldn't be in the message. Today they're told nothing. (Asked 2026-12-22. The rest of that item doesn't wait on this.)
- Persona review #10 and #11 need a retention decision: how long should a daycare keep access to a family's record after they withdraw, and how long should broadcast recipient snapshots be kept? (Since 2026-12-25 the daycare's applicant view stops the moment the family leaves the list; the older direct table access doesn't, see *Later*.)
- Should daycares see the parent's name and contact details for children on their list? The applicant view (2026-12-25) shows the child's details, declared criteria and form answers, but not who the parents are or how to reach them; SPEC §4.3 doesn't say. Today a daycare reaches a family only through an offer. (Asked 2026-12-25.)

## Log

- **2026-12-25, Persona review #6, piece 2: the application form editor** (UX-12) (end-of-week).
  - **Labels in full:** each question is a labelled ("Question 4"), full-width box that wraps, so "Member of an Indigenous community (self-declared)" shows whole on a phone (it was a 288 px plain-looking input that truncated). Enter saves, Escape puts the old label back, an empty label is refused and reverted.
  - **Only actions that can apply:** no ✕ on built-in questions (it was a disabled ✕ that could never work). Name, date of birth and desired start date say "Always required" instead of a checkbox: the child record can't be stored without them, so making them optional would have broken every application. Types read "Text", "Date", "Tick box"; system fields say "Built in".
  - **Feedback for every change:** rename, required/optional, ↑/↓ and "Add field" each end with a toast ("“X” is now required.", "Moved “X” up.", "Added “X” to the form."), coalesced by key; controls lock while a save is in flight, so two quick edits can't build on a stale list. Delete still asks first (2026-12-16). The add row is a form with labelled "New question" and "Type"; Enter adds.
  - **Copy:** the intro drops "(SPEC §4.2.1)"; the version line explains why it matters ("Each application records the version it was sent under, so earlier answers keep their questions.").
  - **Measured:** phone tap targets under 44 px on the form: 42 of 52 → 1 of 42 (the hidden skip link). Across the walk: 9 % (65 of 736), was 19 %.
  - **Checks:** `npm ci`, 62 unit tests, build, i18n extract (561 strings). No backend change. Walk at 390 px and 1280 px: every step passes, no console errors. A throwaway Playwright script (not committed) ran 29 checks at both widths: full labels with nothing hidden, one delete button (the custom question), three "Always required", readable types; rename by Enter with its toast; empty label reverted; required toggle, move and add, each with its toast and the saved schema; the new question deletable; 44 px arrows; no overflow.
  - JS is +0.7 KB gzipped (148.2 KB).
  - Next: **Persona review #6, daycare onboarding**.
- **2026-12-25, Persona review #6, piece 1: Users & roles** (end-of-week).
  - **Split:** #6 is three features plus UX-12's fixes, so it's now pieces in *Up next*: Users & roles (this), the form editor, daycare onboarding, template editing.
  - **Grant and revoke from the panel:** each person is a card with readable role chips ("Daycare admin — Aakuluk Daycare", "IT Administrator"; no more `daycare_admin`), an ✕ on each removable role, and "Add a role…". Adding opens a dialog: pick the role (only ones they don't have yet), a daycare for staff/admin roles (Grant stays disabled until one is chosen), and it says what the role reaches ("Sees the funder dashboard (totals only) and the names and contact details of parents who offered to help start a daycare."). Removing asks first and says what they lose straight away. Toasts both ways.
  - **Rules, both backends** (engine `grantRole`/`revokeRole`; SQL `grant_role()`/`revoke_role()`, migration `00019`): IT administrators only; `parent` isn't granted or revoked (parents sign up themselves); daycare roles need a daycare and others take none; no duplicates; nobody removes their own IT role; **at least two IT administrators remain** (SPEC §7.5's "two IT admin accounts are required"). Every change is audited (`role.granted` / `role.revoked`, IDs only). The page hides what the backend would refuse.
  - **Also:** Users & roles fits a phone (it overflowed by 16 px); the IT panel's tab buttons are 44 px on touch and say which is selected (`aria-pressed`). Phone tap targets under 44 px across the walk: 19 % (147 of 756), was 24 %.
  - **Checks:** `npm ci`, 62 unit tests (3 new), `test:db` 65 (3 new: grant and revoke a daycare role with the audit detail; refusals for a non-IT caller, wrong scopes, parent, duplicates, an unknown role, and the internal helper; your own IT role and the two-admin floor), parity 0 mismatches, build, i18n extract (546 strings). Walk at 390 px and 1280 px: every step passes, no console errors. A throwaway Playwright script (not committed) ran 31 checks at both widths: readable names, no ✕ on your own IT role or on the other of two IT admins or on Parent, no overflow; granting Funder to Marc (the reach text, toast, chip); Daycare staff needing a daycare; removing it with its consequence; a third IT admin making Amber's removable but never Will's; the audit entries; 44 px remove buttons.
  - JS is +2.0 KB gzipped (147.5 KB).
  - Next: **Persona review #6, form editor** (UX-12).
- **2026-12-25, Funder dashboard clarity** (UX-11) (end-of-week).
  - **Headline:** the first stat is "children waiting for a spot, each counted once" (7 in the demo), small-cell suppressed like every other figure. Both backends: engine `funderAggregates().childrenWaiting`, SQL `funder_overview()` gains `childrenWaiting` and `asOf` (migration `00018_funder_overview_clarity.sql`, `create or replace`, the rest unchanged).
  - **As of:** "Figures as of Fri 25 Dec, 6:39 p.m., Iqaluit time." with a Refresh button, under the title. The CSV file name carries the date (`idn-aggregate-report-2026-12-25.csv`).
  - **Overlap said plainly:** under the per-daycare table, "A child waiting at several daycares counts once on each of their rows, so the waitlist column adds up to more than the children waiting above."
  - **Broadcast history** shows each message's reach: "Fri 25 Dec · went to 2: …", from the recipient snapshot (local: `recipientUserIds`; Supabase: `broadcast_recipients`, which RLS shows only to the sender and IT). Dates there are friendly now.
  - **Not done:** SPEC §4.8's waitlist by neighbourhood and PDF export are still under *Later*. The by-age table still counts children by their age today, not the group they need (see *Later*'s "today" item).
  - **Checks:** `npm ci`, 59 unit tests (1 new), `test:db` 62 (1 new: `childrenWaiting` matches the distinct count with suppression, the per-list total is larger, `asOf` is now, the funder reads her broadcast's recipients and a parent doesn't), `test:parity` 0 mismatches, build, i18n extract (527 strings). Walk at 390 px and 1280 px: every step passes, no console errors; phone tap targets under 44 px 24 % (177 of 739). A throwaway Playwright script (not committed) ran 14 checks at both widths: the as-of line, the headline value against the demo data and its place first, the overlap note, a broadcast's reach in the history, the dated CSV name, no overflow.
  - JS is +0.4 KB gzipped (145.5 KB).
  - Next: **Persona review #6** (IT panel: onboarding, role grants, templates, UX-12).
- **2026-12-25, Persona review #9: banded public waitlist sizes, Apply at the top** (end-of-week).
  - **Bands, not counts:** the directory cards and daycare pages show "No waitlist", "Fewer than 5 waiting", "5–9 waiting", "10–19 waiting" or "20 or more waiting", and the daycare page adds "Shown as a range so no family can be picked out." New migration `00017_banded_waitlist_sizes.sql` drops `directory_waitlist_sizes()` and adds `directory_waitlist_bands()`, so exact counts never reach anonymous visitors at all; engine twin `waitlistBand()`. "Under 5" matches the funder side's small-cell rule; zero stays exact (nobody to identify).
  - **Apply near the top:** the daycare page's one Apply button moved into the header card, right under the name and address: full width on phones and inside the first screen at 390 px (it was the last thing on a 1,228 px page).
  - **My call, easy to revisit:** the band edges (5, 10, 20).
  - **Checks:** `npm ci`, 58 unit tests (1 new), `test:db` 61 (1 new: bands match the real counts for every daycare, more than one band exercised; the anon test now checks band columns only and that the count function is gone), `test:parity` 0 mismatches, build, i18n extract (521 strings). Walk at 390 px and 1280 px: every step passes, no console errors. A throwaway Playwright script (not committed) ran 18 checks at both widths: bands on the directory (Aakuluk "5–9", Nanuq "No waitlist"), no exact count anywhere, one Apply link inside the first screen, the band line on the daycare page, no overflow.
  - JS is +0.3 KB gzipped (145.1 KB).
  - Next: **Funder dashboard clarity** (UX-11).
- **2026-12-25, Persona review #8: places at a daycare that doesn't take the child's age group** (end-of-week).
  - **Families:** when a daycare on the child's list has no room for the age group they need (on their start date, or today once it's passed, §4.2.7), My family keeps the place and flags it: the row says "No preschool room", and an amber note says "Aakuluk Daycare doesn’t take children in the Preschool (3–5 years) group, which Joanasie Qanatsiaq needs. Joanasie Qanatsiaq can stay on its list, but it can’t offer them a spot at this age. To leave the list, use Manage." (one note for several daycares). That covers both a child who ages out and one who applied for a group the daycare never had.
  - **Daycares:** the row gets "No room for their age group", and no "Next offer" (since 2026-12-25's per-room offers, they never come up for a spot there).
  - **Data, no SQL change:** `PositionRow` gains `groupNeeded` and `groupOffered`. The local adapter reads the daycare's capacity; the Supabase adapter reads the public capacity columns (§4.1) and works out the group with the engine's `ageGroupNeeded` (the twin of `app.age_group_needed`, both on Iqaluit's date).
  - **Not done:** a notification the day it happens (needs a server-side daily job); noted on the task.
  - **Checks:** `npm ci`, 57 unit tests, 60 DB tests (adapter changed), build, i18n extract (516 strings). No change to availability or parity logic. Walk at 390 px and 1280 px: every step passes, no console errors; phone tap targets under 44 px 24 % (177 of 737). The demo has no affected child, so a throwaway Playwright script (not committed) set Aakuluk's, then also Tundra's, preschool capacity to 0 and ran 18 checks at both widths: nothing flagged by default; the one-daycare note and row mark, the place kept with its position, Maata not flagged; the two-daycare note; 0 open preschool spots; Rhoda's row badge without "Next offer"; no overflow.
  - JS is +0.4 KB gzipped (144.8 KB).
  - Next: **Persona review #9** (banded public waitlist sizes, Apply near the top on phones).
- **2026-12-25, Persona review #7: daycares hear about their own offers** (end-of-week).
  - **Will's 2026-12-21 rule, both ways:** a "Your offers lately" card on the waitlist page (staff and admins, last 30 days, newest first): "Maata Qanatsiaq’s family declined your offer on Fri 25 Dec, so Maata Qanatsiaq is off your list.", "…didn’t answer a second offer, so … left your list on …", and "…accepted your offer on …". And a notification to the daycare's admins for each. Withdrawal, acceptance elsewhere and fee lapse produce neither. The page's privacy note now says "you’re told why only if they declined your offer or didn’t answer two of them."
  - **Notifications for admins** (not staff), with no names in the body: their offer accepted, declined, expired unanswered (first: "The child keeps their place, and your next offer for their age group passes them over."; second: "…so the child is off your waitlist."), and "A new family joined your waitlist." for any new place (application, applying again, a daycare added in a re-rank). Admins get the bell and `/notifications`; their cards are titled ("Offer declined", "New on your waitlist", …) and open the waitlist. The parent-only line about text messages is hidden for them.
  - **Both backends:** engine `notifyDaycareAdmins` calls in accept/decline/expiry/reapply/re-rank and the local submit, plus `recentExits()`; SQL migration `00016_daycare_notifications.sql` uses **triggers** on `offers` status changes and new `waitlist_entries` rows instead of editing six functions, so every path is covered, adds `offers.responded_at` (set when an offer is accepted or declined), and a definer `daycare_recent_exits(daycare)` (works-at check, names only for the daycare's own offers' outcomes). The notification texts match (`DAYCARE_NOTICE` in the engine).
  - **Demo:** an offline family's child, Tomasi Arreak, declined Aakuluk's offer 4 days ago, so Rhoda sees the line and an unread notification. README updated.
  - **My calls, easy to revisit:** acceptances of the daycare's own offer are a line too (it's their offer, and the child enrols with them); the card is visible to staff, notifications go to admins only (Will said "the daycare admin"); 30 days of history.
  - **Checks:** `npm ci`, 57 unit tests (5 new), `test:db` 60 (4 new: admins not staff notified of a new family; decline and acceptance notices, `responded_at`, and the line naming Zoe, Abe, Cal and Bea; withdrawal, ineligibility and a first miss stay silent while first/second miss notices go out; the function refuses other daycares, parents and anon, the helper is internal, no names in admin bodies), `test:parity` 0 mismatches, build, i18n extract (510 strings).
    - Walk at 390 px and 1280 px: every step passes, no console errors. New step `35-admin-notifications`. Phone tap targets under 44 px: 24 % (177 of 737).
    - A throwaway Playwright script (not committed) ran 38 checks at both widths: the admin bell; the seeded line; offers to Maata (infant) and Aput (toddler); Leah declining and Siula accepting; Marc leaving (no line, no notice); the decline and acceptance lines with dates; the privacy note; the infant spot going back to Elisapee and her second miss becoming a line; Rhoda's four notices, their titles, links and no names; Tundra's staff seeing a decline line with no bell. No overflow.
    - JS is +1.2 KB gzipped (144.4 KB).
  - Next: **Persona review #8** (children who've aged out of what a daycare serves).
- **2026-12-25, Persona review #4: re-rank, apply again, pick an existing child** (end-of-week).
  - **Re-rank an open application:** Manage → "Change your ranking…" opens a dialog listing the child's current lists with ↑/↓ and an "Add a daycare" row. It says what the ranking does ("decides which waitlists you can keep when you accept an offer. Daycares never see it, and Maata’s place on each list stays the same."), marks added daycares "New: … counts from today", and points to Manage for leaving a list. Save is disabled until something changes. Both backends: engine `rerankApplication`, SQL `rerank_application()` (`00015`): the new order must still include every current list (so nothing is dropped by omission) and may add daycares this application never had; existing places keep `date_added`; places no longer on a list sort after the ranked ones; audited.
  - **Apply again:** a closed application (and no spot) shows "Apply again for Elisapee Angutialuk" on the card, which opens `/apply?child=<id>`. Both backends: engine `reapply`, SQL `reapply()`: a **new application on the same child record**, every place from today, the closed application's places left released (§4.2.4, so a list left earlier can be rejoined from a new date), the start date and answers updated. Refused while the child has an open application or a spot. A child can now have several applications over time, at most one open; both adapters show the most recent.
  - **Pick an existing child (from UX-7):** when a parent has a child who can apply again, the apply page asks "Who is this application for?" (each such child, or "Another child"). Picking one hides the name and birthday fields, fills the start date, priority answers and form answers from last time ("Check the start date and answers below; they’re from last time."), and submits through `reapply`.
  - **Ineligible sticks (my call, question for Will):** neither path adds a daycare that marked the child ineligible on any earlier place; the apply page says "Not available for Nuka Alainga: Nanuq Playhouse, which marked their place inactive." and the ranking dialog doesn't offer it.
  - **Smaller:** the apply page's closing note mentions ranking again, now that it exists: "Afterwards you can change your ranking, leave individual waitlists, or withdraw, from My family." `FamilyChild` gains `criteria`, `formData`, `leftDaycareIds`, `ineligibleDaycareIds`; the Supabase adapter's one `waitlist_entries` query now also reads `child_id` and released places (all within `00010`'s grant; the adapter DB test covers it).
  - **Not done:** rejoining a list while the same application stays open (left Tundra, wants it back, still waiting elsewhere) still needs the whole application closed first, because `(application_id, daycare_id)` is unique. Rare; noted here rather than changing the schema.
  - **Checks:** `npm ci`, 52 unit tests (5 new), `test:db` 56 (4 new: dates kept and a new place dated now; can't drop, repeat or bring back a list, only the parent, not anon; applying again reuses the child and refuses an open application or a spot; the ineligible daycare refused both ways), `test:parity` 0 mismatches, build, i18n extract (500 strings).
    - Walk at 390 px and 1280 px: every step passes, no console errors. New steps `20c-parent-apply-again` and `20d-parent-rerank`. Phone tap targets under 44 px: 24 % (176 of 721).
    - A throwaway Playwright script (not committed) ran 48 checks at both widths: the ranking dialog (Save disabled until a change, Nanuq not addable, Aakuluk addable, the "New" line, the toast, the lead sentence and list order after, dates unchanged, still one application); Dora leaving and applying again (the card's link, Elisapee pre-picked, no name/birthday fields, start date and criteria filled, the note, the new place dated today with no pass-over or missed-offer note carried over, one child record and two applications); Nuka applying again without Nanuq, with Tundra rejoinable; "Another child" bringing the name field back; no picker for Leah. No overflow.
    - JS is +2.5 KB gzipped (143.2 KB).
  - Next: **Persona review #7** (notifications for daycare admins).
- **2026-12-25, Persona review #5: offers per age group** (end-of-week).
  - **The daycare's offer card is one row per room** it has capacity for: "Infant (0–17 months) · 1 open spot · next: Maata Qanatsiaq [Inuit community members]" with its own button ("Offer an infant spot"), and the passed-over line under the room it applies to. A room with no open spots says so and its button is disabled; a room nobody is waiting for says that. Rooms the daycare doesn't offer don't appear, and their children get no "Next offer" badge. Staff still see no offer buttons.
  - **Both backends:** `nextEligible(db, daycare, group, now)` and `app.next_eligible_entry(daycare, group)` (new two-argument version, internal) pick the next child among those who need that age group (`ageGroupNeeded` / `app.age_group_needed`: their group on the desired start date, as availability counts them). New `daycare_group_spots(daycare)` gives staff capacity, open spots and children waiting per group from `app.group_counts()`. `daycare_waitlist()` rows carry `group_needed`, and `next_eligible` marks the next child for each group (migration `00014_offers_by_age_group.sql`). The page's total "open spots" is now the sum of the rooms'.
  - **Pass-overs, my call (question for Will):** an offer ends pass-overs only for children who need the same age group as the child it goes to: the refill of the spot they missed. Before, any offer at the daycare ended them all, which with per-room offers would let a toddler offer put a passed-over infant straight back in line for the infant spot they'd just missed. The offer confirm dialog now names the age group the child needs, not their current one.
  - **Not done:** `make_offer()` still doesn't refuse an offer when a room has no open spot; the page disables the button, as before. Enforcing it server-side would be a rule change.
  - **Checks:** `npm ci`, 47 unit tests (3 new), `test:db` 52 (2 new: per-group spots and next children; an offer in another group leaves a pass-over standing and the infant refill ends it), `test:parity` now also compares the next child per (daycare, age group): 192 picks (10 with nobody, 29 offered back), 0 mismatches. Dropping the group filter from the SQL gives 126 mismatches; clearing pass-overs daycare-wide in SQL fails the new DB test. Build, i18n extract (482 strings).
    - Walk at 390 px and 1280 px: every step passes, no console errors; step 31 takes the first room with a spot. Phone tap targets under 44 px: 26 % (174 of 676).
    - A throwaway Playwright script (not committed) ran 28 checks at both widths: three rooms for Aakuluk; Maata next for infants with Elisapee passed over, Aput for toddlers; three "Next offer" badges; the toddler offer goes to Aput and names the toddler group, fills the room (Sophie next, button disabled) and leaves Elisapee passed over; the infant offer to Maata ends it; no preschool row or badge once preschool capacity is 0; staff see no offer buttons; no overflow.
    - JS is +0.5 KB gzipped (140.7 KB).
  - Next: **Persona review #4** (re-apply, re-rank, pick an existing child).
- **2026-12-25, Applicant view for daycares** (UX-8) (end-of-week).
  - **What a daycare sees:** tapping a child's name in the waitlist table, or "Applicant details" in a phone card's sheet, opens a dialog with the date of birth, the desired start date ("As soon as possible (asked for 1 Sept 2026)" once it's passed), the age group now and by the start date when they differ ("Infant (0–17 months) now; Toddler (18–35 months) by their start date"), the priority tier, the date added, the priority information the family declared (with the form's own labels, and "Declared by the family. Check it the way you usually do."), and the answers to the form's own questions (labelled by the current form; an answer to a question since removed shows under "A question no longer on the form"). It ends with "You don’t see where else this child applied or how the family ranked your daycare." Staff and admins both get it (SPEC §3: staff "can view … children who have applied to their own centre").
  - **Backend:** new definer function `daycare_applicant(entry)` (`00013`) returns exactly those fields, only to staff or an admin of that daycare, and only while the place is active; every refusal is the same "not on your waitlist". Executable by signed-in users only. Local twin: `getApplicant` in `local.ts`. New `Applicant` type and `Backend.getApplicant`.
  - **Not done, on purpose:** staff's broader direct read of `children` (whole rows, any child ever on their list) is unchanged, because how long a daycare keeps a family's record is the open retention question. The page no longer needs it, so narrowing it later breaks nothing (moved to *Later* with the details). Parent contact details aren't shown: new question for Will.
  - **Also:** `formatDay()` in `src/i18n/dates.ts` (a date-only value at noon UTC, so Iqaluit's clock doesn't show the day before), now shared with My family, with a unit test. Demo seed: Maata has an answer to "Anything else the daycares should know?" so the section shows.
  - **Checks:** `npm ci`, 44 unit tests (1 new), `test:db` 50 (2 new: what staff and admins see, with no rank/parent/flag columns and both age groups; refusals for another daycare's staff and admin, the parent, a funder, an unknown id, anon, and after the family leaves the list while the other daycare still sees them), `test:parity` 0 mismatches, build, i18n extract (474 strings).
    - Walk at 390 px and 1280 px: every step passes, no console errors. New step `32c-admin-applicant-details`. Phone tap targets under 44 px: 26 % (174 of 662).
    - A throwaway Playwright script (not committed) ran 35 checks at both widths: each field and its format, the declared criteria with the form's label, the answer with its question, the privacy line, nothing about rankings, other daycares or the parent; none declared and no answers; a passed start date; an age group that changes by the start date; staff opening it; the 44 px sheet item; no overflow.
    - JS is +1.5 KB gzipped (140.2 KB).
  - Next: **Persona review #5** (age-group-aware offers).
- **2026-12-25, Loading and error states on every page** (UX-6) (end-of-week).
  - **Kit:** `queryFallback(q)` returns `ErrorState` (with "Try again") for a query that failed before any data arrived, `Loading` while it's on its way, and null once there's data. Pages use it as `const wait = queryFallback(q); if (wait) return wait`. Data that loaded once stays up through a later failed refresh.
  - **Used on:** directory (the hero shows at once, the cards follow), daycare page, My family (no "No children on file yet" while loading), the accept dialog (waits for the fee instead of showing $0), funder dashboard and its flagged-parents list (plus an inline retry for sent messages), the priority-rules page, the five IT tabs, the demo sign-in list, and `RequireRole` while the session loads. With the waitlist, notifications and apply pages from earlier, no page returns a blank on load or error now.
    - **Priority rules wait for the real list.** Before, a rules change made while the list was still loading would have built on an empty list and saved it over the real rules.
  - **A failed session lookup isn't "signed out" any more.** The Supabase adapter's `getSession` now throws when the auth server or profile lookup fails (a missing session or a 4xx still means signed out), `useSession` exposes `error`/`reload`, and `RequireRole` shows the retry box instead of sending a signed-in parent to the sign-in page.
  - **Writes that could fail silently now say so:** IT form edits (rename, required, ↑/↓, Add field, which keeps what was typed if it didn't save), notifications' "Mark all read", role switching, and sign-out ("You’re still signed in: that didn’t go through…"). Every other write was already in a `ConfirmDialog` or a `try`.
  - **Daycare not found:** "We couldn’t find that daycare" with a "See all daycares" button, instead of a bare line.
  - **`index.html` has an inline shell:** the app's header and "Loading…", in inline styles, shown until the JavaScript runs (it was a blank white page for about 7 s on Slow 3G), plus a `<noscript>` line.
  - **How it was checked** (the demo store can't fail a read, so): a second build pointed at a fake Supabase host (`VITE_SUPABASE_URL=http://fake.supabase.test`), served on another port, with a fake session in `localStorage` (`sb-fake-auth-token`) and Playwright answering every request to that host, failing or delaying the data calls on demand. A throwaway script (not committed) ran 59 checks with it and the demo build: error and retry on each page and IT tab, loading while slow and no empty state meanwhile, the not-found page, no rule controls while rules can't load, failed demo writes (by making `localStorage.setItem` throw) for Mark all read, an IT form edit and sign-out, the shell before the JS arrives and its replacement, and the session cases (auth server down or profile lookup failing → retry box on `/family`; rejected token or no session → sign-in with `next`). Worth reusing for anything that depends on the production adapter.
  - **Checks:** `npm ci`, 43 unit tests, 48 DB tests, build, i18n extract (457 strings). Walk at 390 px and 1280 px: every step passes, no console errors; phone tap targets under 44 px unchanged at 27 % (173 of 648). JS is +0.5 KB gzipped (138.8 KB); `index.html` is 0.9 KB gzipped (was 0.4).
  - Next: **Applicant view for daycares**.
- **2026-12-25, My family clarity** (UX-10, UX-5) (end-of-week).
  - **One plain sentence per child,** under the name: "Joanasie Qanatsiaq is #4 of 5 at Tundra Buds Early Learning, your first choice. They’re on 1 other waitlist too." Or the offer ("Sikusiilaq Childcare Centre, your choice #2, has offered Maata Qanatsiaq a spot."), the enrolment ("… is enrolled at Sikusiilaq Childcare Centre, and still on the waitlist at Aakuluk Daycare."), or "… isn’t on any waitlist now." The badge is shorter ("Enrolled") since the sentence names the daycare. Dates in the card header are friendly.
  - **A compact list** replaces the table: one 48 px row per place (daycare, "Your first choice" / "Your choice #2", "kept on the holding fee" where it is, and "#2 of 5" or "Inactive"), each a link to the daycare's page.
  - **Leave, Withdraw and Stop the fee are under "Manage…"**, a sheet like the daycare waitlist's (kit `Modal` + `SheetAction`): "Leave Aakuluk Daycare’s waitlist…" per list with "Gives up place #2", "Withdraw from every waitlist…" when there are two or more, "Stop the holding fee…" when it keeps something. Each still opens the same confirm dialog. With one list, leaving it is the withdrawal, and its dialog says the application closes.
  - **The global view (SPEC §4.2.2) is honest now,** in one small box: "Places ahead, all lists added up" and "Open infant spots at these daycares", with "A child on several of your lists counts on each. Positions are a snapshot, not a guarantee: they can go down as well as up." That folds in the old separate snapshot note.
    - **Open spots are for the child's own age group, in both backends.** New migration `00012_positions_open_spots_by_group.sql` makes `application_positions().open_spots` the open spots at that daycare in the group the child needs (`app.group_counts()` at `app.age_group_needed()`); the local adapter uses `openSpotsByGroup()` at `ageGroupNeeded()`. In the demo, Maata (infant) went from 8 open spots to 2 and Joanasie (preschool) from 8 to 4, checked against the engine.
    - Places ahead are still added up list by list; counting each child once would reveal list overlap, so it's a new question for Will.
  - **Holding-fee fix, both adapters:** the fee counts only places still on a list (it counted released ones). The line names them: "Holding fee paid until 25 Dec 2027. It keeps Maata Qanatsiaq on the waitlist at Aakuluk Daycare." Once it keeps nothing, the line and "Stop the holding fee" go.
  - **Outreach** is last and quiet: a dashed box with a two-line invitation and a secondary "I’m willing to help…" button. The consent dialog still shows exactly what's shared (§4.8.1). When flagged: "Funders and government staff can see your name and contact details, since 13 Dec 2026."
  - **My calls, easy to revisit:**
    - Kept SPEC §4.2.2's two totals rather than dropping them (the audit's other option), since SPEC requires them.
    - The sentence leads with the best-ranked active list, not the shortest queue: it's the family's own preference.
    - Missed-offer notes stay as separate amber notes, not folded into the sentence: they carry a warning that should stand out.
    - Withdraw isn't offered separately for a single list (it would do the same as leaving it).
  - **Checks:** `npm ci`, 43 unit tests, `test:db` 48 (1 new; it fails without `00012`, showing the whole-daycare 4), `test:parity` 0 mismatches, build, i18n extract (452 strings).
    - Walk at 390 px and 1280 px: every step passes, no console errors. Step 20 goes through Manage (new shot `20b-parent-manage-sheet`; Dora has one list, so it's "Leave", which closes her application). My family screens are down to 1 tap target under 44 px each (the hidden skip link), from between 2 and 8; phone total 27 % (173 of 646), was 32 %.
    - Page height for Leah: phone 1,903 px (was 1,939), desktop 1,555 px (was 1,463: list rows are two lines where table rows were one).
    - A throwaway Playwright script (not committed) ran 58 checks at both widths: each kind of sentence; friendly dates; the per-group open spots (2 and 4) and the added-up places ahead; no Leave/Withdraw buttons outside Manage; list order, 44 px rows and links; outreach last and secondary; Manage's items and their confirms; accept keeping Aakuluk, then the enrolled sentence, fee line and "kept" row; leaving the kept list removes the fee line and Manage; a single list's Manage and closing confirm; the flagged outreach date; an inactive row. No sideways overflow.
    - JS is +0.8 KB gzipped (138.2 KB).
  - Next: **Loading and error states on every page**.
- **2026-12-25, Apply flow** (UX-7) (end-of-week).
  - **Intent survives sign-in.** A daycare page's Apply button now goes to `/apply?daycare=<id>`, or for a signed-out visitor to `/login?next=…`, which says "Sign in to apply. You’ll come straight back to your application." After signing in (demo picker or Supabase password sign-in) they land on the form with that daycare as choice #1 ("Tundra Buds Early Learning is your first choice. Add any others you’d like, in order of preference."). Any signed-out visit to a role page now goes to sign-in with `next` too, instead of to `/login` and then the role's home.
    - `next` only accepts paths in this app (`/…`, not `//host` or `/\host`, not `/login`), checked by `nextPath()` in `auth.ts`. A signed-in account that can't use the page is sent to its own home by `RequireRole`, as before.
    - The Apply button is a link styled as a button now (it was a `<button>` inside an `<a>`).
  - **Validation shows every problem at once,** under its field (the kit's `Field`, `inputClass` and `Checkbox`), with focus on the first; the ranking error sits in the ranking card and takes focus if it's the only one. Editing a field clears its error, and adding a daycare clears the ranking error. New checks: a birthday can't be in the future, and the start date can't be before it (also set as the date inputs' `max`/`min`). A failed submit shows inline with `role="alert"`.
  - **Age group:** once both dates make sense, the ranking card says "On the start date you chose, Test Child will need a spot in the Toddler (18–35 months) group. It’s outlined on each daycare below." and each card outlines that group (new `highlight` prop on `AvailabilityStrip`, with a screen-reader label). A daycare that doesn't offer it gets a warning: "Nanuq Playhouse doesn’t take children in the Infant group, so it can’t offer Test Child a spot for that start date." The parent can still apply, as SPEC §4.1 says every daycare accepts applications.
  - **After submitting:** the toast as before, then My family scrolls the new child's name into view below the sticky header, moves focus to it, and outlines the card for 4 seconds. `submitApplication` now resolves to the new application's id in both adapters (SQL `submit_application` already returned it). The history state is cleared, so Back or reload doesn't repeat it.
  - **Smaller fixes:** ↑/↓/✕ in the ranking have names ("Move Aakuluk Daycare up") and are 44 px on touch; the submit button is full width on phones (it wrapped to three lines); the note under it no longer promises "You can edit rankings", which doesn't exist yet (persona review #4); `Loading`/`ErrorState` instead of a blank page (one of UX-6's places).
  - **My calls, easy to revisit:**
    - Picking an existing child is moved to persona review #4: both backends always create a child, so it needs the same "apply for this child" path as re-applying.
    - Not done: the Supabase magic link doesn't carry `next` (it would need the deployment's redirect allow-list to include app paths); the "Sibling currently enrolled at a daycare you are applying to" label is IT-managed form text, so it's left to the IT panel item.
  - **Checks:** `npm ci`, 43 unit tests, 47 DB tests (the adapter changed), build, i18n extract (435 strings). No SQL or availability change.
    - Walk at 390 px and 1280 px: every step passes, no console errors. New step `04a-apply-from-daycare`; step 04 follows the link. Phone tap targets under 44 px on the apply page: 5 → 1 (empty), 11 → 1 (filled); phone total 32 % (219 of 682), was 36 %.
    - A throwaway Playwright script (not committed) ran 71 checks at both widths: the `next` round trip and its note, the daycare pre-added, the parent's direct link; all three required fields flagged at once with focus on the name, errors clearing as you type, the future-birthday and start-before-birthday checks, focus on the ranking error when it's the only one; the toddler line and outline, the Nanuq infant warning, arrow names and sizes, a one-line submit button, no overflow; after submitting, focus on the new child's name, in view below the header, outlined, then not; signed-out `/family` round trip, a daycare admin sent home; `//host` and `/\host` ignored; an unknown `?daycare=` ignored.
    - JS is +2.1 KB gzipped (137.4 KB).
  - Next: **My family clarity**.
- **2026-12-25, Offer response** (UX-3) (end-of-week).
  - **Deadline:** the offer banner reads "Reply by Wed 30 Dec, 5:27 p.m. · 5 days left" on Iqaluit's clock, amber "under a day left" in the last 24 hours, and "Your reply was due …" if the sweep hasn't run yet. The weekday-time-and-days-left pieces moved from the daycare waitlist into a shared `src/components/Deadline.tsx` (`useDeadlineWhen`, `TimeLeft`), so parents and daycares read deadlines the same way. The daycare's text is unchanged.
  - **The accept dialog names everything that changes**, and updates as boxes are ticked:
    - "Maata Qanatsiaq comes off these waitlists: Aakuluk Daycare and Tundra Buds Early Learning. Those places can’t be restored." Kept lists: "stays on the waitlist at …".
    - Offers on lists that go: "Your open offer from Tundra Buds Early Learning is cancelled too." Offers on kept lists: "… stays open, so you can still accept it" (SPEC §4.2.5).
    - An enrolled child (a kept list's offer): "Their spot at Sikusiilaq Childcare Centre is released."
    - The fee text is 14 px (was 12) and the boxes are the kit's `Checkbox` (44 px rows on touch), with the current position as the hint.
    - **Fix:** a child whose holding-fee term is still running isn't charged again by either backend, but the button said "Accept & pay $150 holding fee". It now says "Accept spot", and the box says the fee is paid until a date. New `FamilyChild.feePaidUntil` (paid, term not over, even with no list kept now); `OfferView` gains `lowerRanked`, and `higherRanked` items carry `daycareId`.
  - **After accepting,** the dialog turns into "Maata Qanatsiaq has a spot at Sikusiilaq Childcare Centre" with **What happens next**: contact the daycare to arrange the start ("You asked for 25 Feb 2027."), with Call and Email buttons (`tel:`/`mailto:`); a fee receipt ("You paid the $150 holding fee. It keeps Maata on the waitlist at Aakuluk Daycare until 25 Dec 2027."); and the lists left. Focus moves to **Done**. It replaces the accept toast.
  - **Notifications** are cards with a title per event ("Spot offered", "Offer not answered", "Spot accepted", "Application received", "Message about starting a daycare"), a friendly time, a dot for unread, and, except for funder messages, the whole card links to My family ("See the offer →"). The per-channel badges and the Twilio/Firebase/SPEC note are gone; a plain line says offers and reminders also go by text (if the mobile number is on file), app notification and email. The page has `Loading`/`ErrorState` now (one of UX-6's places). "Mark all read" is a full-size button.
  - **Kit:** `buttonClass()` for links that look like buttons; `Button` takes a `ref`.
  - **My calls, easy to revisit:**
    - "Contact the daycare to arrange when they start" rather than "the daycare will contact you": the platform doesn't promise what a daycare does next.
    - "You paid the $150 holding fee": payments are still simulated (marked paid on accept, see *Later*), and the card already said "Holding fee paid".
    - Notifications open My family, not the exact offer: notification records carry no child or offer reference. The offer banner sits at the top of the child's card, so it's one look away. Adding a reference would need a column in both backends.
    - Notification bodies still say "Sign in to …", since the same text goes by SMS and email. The title and link make the in-app card actionable.
  - **Checks:** `npm ci`, 43 unit tests, 47 DB tests (the adapter changed), build, i18n extract (422 strings). No availability or SQL change, so no parity run.
    - Walk at 390 px and 1280 px: every step passes, no console errors. Step 17 now captures the done view (`17a-parent-accept-done`) before closing it. Phone tap targets under 44 px: offer dialog 7 → 6, notifications 2 → 1; total 36 % (236 of 664).
    - A throwaway Playwright script (not committed) ran 87 checks at both widths: banner wording with no ISO date; released lists named by default and after ticking; the fee button only when a fee is charged; 14 px fee text and 44 px checkbox rows; the done view's title, start date, `tel:`/`mailto:` hrefs, receipt with next year's date, lists left and focus; a seamless transition from Sikusiilaq to Aakuluk; concurrent offers (one cancelled, one kept open, injected into the demo store); a fee term already running (no charge, one fee record); an offer with 5 hours left; notifications as links, tap size, friendly time, Mark all read, and tapping through to the offer. No sideways overflow.
    - JS is +1.9 KB gzipped (135.3 KB), mostly copy.
  - Next: **Apply flow**.
- **2026-12-25, Ineligible places, parent side** (SPEC §4.3) (end-of-week).
  - **What families see.** A place a daycare marked ineligible now stays on My family, at its rank in the positions table, greyed, with an "Inactive" badge where the position goes and no Leave button. Above the table, a blue note says "Nanuq Playhouse has marked Nuka Alainga’s place on its waitlist as inactive, so it won’t offer them a spot", then one of: their other waitlists aren't affected; they keep their spot at the daycare they're enrolled in; or they aren't on any other waitlist, so the application is closed. It ends "If you have questions, contact the daycare." Several inactive places share one note ("Aakuluk Daycare and Tundra Buds Early Learning have marked…"). The reason never appears.
    - The global stats, the "live snapshot" note and "Withdraw application everywhere" only show while there's an active place. The withdraw and decline dialogs still list active places only.
    - The card's red badge says **"Application closed"** instead of "Application withdrawn". An application now closes in four ways (withdraw, a decline or second missed offer on the last list, the last list marked inactive), and only one of them is the parent withdrawing.
  - **Both backends close the application** when the place was the child's last list, like a decline: engine `markIneligible` calls `closeIfNoListsLeft`; new migration `00011_ineligible_closes_application.sql` replaces `mark_ineligible()` to call `app.close_if_no_lists_left()`. An enrolled child stays enrolled.
  - **Only an active place can be marked** now, in both backends ("entry not active"). Before, an admin could mark a place the family had already left through the RPC, and it would have come back to them as "inactive". The grant check runs first, so someone without it learns nothing about the place's status.
  - **Data:** `FamilyChild.inactivePlaces` (entry, daycare, name, rank). The Supabase adapter's one `waitlist_entries` query now reads `id, application_id, daycare_id, rank, status, skip_next_offer` for active and ineligible places, all within `00010`'s column grant; the DB test that runs every adapter query as a parent covers it. No new RPC.
  - **Daycare side:** the Mark ineligible dialog adds "Their family sees the place as inactive at your daycare."
  - **Demo:** Pitseolak Alainga's Nuka now has a third choice, Nanuq Playhouse, marked ineligible 6 days ago (with an audit entry). Added to the README's demo accounts. Directory counts and parity are unaffected: neither backend counts ineligible places.
  - **My calls, easy to revisit:**
    - "Inactive" as the badge, from SPEC's wording, with the plain sentence doing the explaining.
    - "If you have questions, contact the daycare." The daycare name in the row links to its page, which has its phone and email. It doesn't promise the daycare will give a reason.
    - No date on the note ("since Tue 22 Dec"): the entry doesn't record when it was marked, only the audit log does. Easy to add with a column if wanted.
    - No repair for applications already stuck `pending` with no active list. There's no live instance yet (see *Later*), and the demo reseeds.
  - **Not done:** notifying the family. That's the open question under *Questions for Will*; the code for it would sit next to the `closeIfNoListsLeft` call in both backends.
  - **Checks:** `npm ci`, 43 unit tests (3 new, 1 extended), build, i18n extract (396 strings). `test:db`: 47 tests (4 new), all pass; without `00011`, 2 fail. Without the engine change, 1 unit test fails. `test:parity`: 0 mismatches (192 statuses, 64 picks).
    - Walk at 390 px and 1280 px: every step passes, no console errors. New step `21-parent-inactive-place`. Phone tap targets under 44 px: 36 % (233 of 643), unchanged in share; the new step's 4 small ones are the same inline daycare links as the other family pages.
    - A throwaway Playwright script (not committed) ran 56 checks at both widths: the seeded note, rows in rank order, no Leave button and no reason on the page; withdraw listing active places only; leaving the other lists closing the application with the inactive place still shown; an admin marking a last list (Sila), then the parent seeing "Application closed" and the closed sentence; two daycares marking Maata, the combined note, the accept dialog offering no inactive list to keep, and after accepting, "keeps their spot". No sideways overflow on any of those screens.
    - JS is +0.8 KB gzipped (133.4 KB).
  - Next: **Offer response**.
- **2026-12-24, Keep daycare-internal columns away from parents.**
  - **The fix:** new migration `00010_entry_columns_for_parents.sql`. Client roles lose table-wide `select` on `waitlist_entries`; signed-in users get back only `id, application_id, child_id, daycare_id, rank, date_added, status, skip_next_offer`. A parent can no longer select, filter on or sort by `flagged`, `ineligible_reason` or `manual_order`. RLS still picks which rows. Daycare roles still have no select policy on the table, anon gets no column at all, and the definer functions read the table as its owner, so nothing else changes.
  - **My calls, easy to revisit:**
    - A column grant, not a parent-facing view. Supabase Realtime (the adapter's live-position refresh) works on tables, not views, and it leaves out of change payloads the columns the subscriber can't select. It also means a column added later is hidden from clients until a migration grants it.
    - `manual_order` is hidden too. It's the admin's within-tier ordering (§4.3); the parent gets the resulting position from `application_positions()`, so nothing a parent sees uses it.
    - `status` stays readable, so a parent's own data still says `ineligible`. That's the only way a place becomes inactive, so masking the word wouldn't hide anything. How it's shown to families is the next item, *Ineligible places, parent side*.
  - **The adapter:** its one `from('waitlist_entries')` (`id, skip_next_offer` where `status = 'active'`) is covered. A new DB test reads `src/backend/supabase.ts`, finds every `from('waitlist_entries').select(…)` and runs it as a parent. So a later `select('*')` or a new column fails `test:db` instead of production.
  - **Daycare copy, now true in both builds:** the ineligible reason's hint says "The family won’t see it.", and the sheet's Flag action says "Only staff at your daycare see flags." (The 2026-12-22 session had held back from saying either.)
  - **Docs:** a new invariant in `docs/BACKEND.md`; README test count and guarantees.
  - **Checks:** `npm ci`, 40 unit tests, build, i18n extract (389 strings). `test:db`: 43 tests (3 new, 2 changed), all pass.
    - New: parents can't read, filter or sort by the three columns, and still read the rest (with the reason still in the audit log); `authenticated` can select exactly the 8 columns and `anon` none, checked with `has_column_privilege`; the adapter check.
    - Changed: the flag test now reads the flag as staff through `daycare_waitlist()`. The anon test now expects "permission denied" on `waitlist_entries` instead of zero rows.
    - Without `00010`, 3 tests fail. With `flagged` added to the adapter's select, the adapter test fails.
    - `test:parity`: 0 mismatches, though availability logic didn't change.
    - Walk at 390 px and 1280 px: every step passes, no console errors. Phone tap targets under 44 px unchanged at 36 % (229 of 631). Looked at the row sheet and the ineligible dialog at both widths: the new hints wrap cleanly.
  - **Not tested:** Realtime, since PGlite doesn't have it (added to *Later*).
  - **Found:** daycare staff can read whole `children` rows, including after a family leaves. Noted on *Applicant view for daycares*.
  - Next: **Ineligible places, parent side**, then **Offer response**.
- **2026-12-22, Daycare waitlist on a phone** (UX-1, part of UX-8).
  - **Cards below 1024 px.** One card per child, grouped under tier headings with a count. Each card shows the position, name, age group, date added, status badges and notes, plus one 44 px "⋯" button that opens an action sheet:
    - **Move up / Move down**, with who they'd pass ("Above Joanasie Qanatsiaq"), or why not.
    - **Add a note**, **Flag**, and **Mark ineligible…** (admins only). Staff get Note and Flag.
    - The sheet stays open after a move, so a child can go up several places in a row. Its summary updates ("#3 of 5") and a status line says where they went.
  - **My calls, easy to revisit:**
    - Moves live in the sheet rather than the audit's separate "Reorder mode". It's one pattern, and the sheet has room to say in plain text why a move is blocked. The trade-off: the sheet covers the list while you move someone, so the "Above …" hint names who they pass.
    - The switch is at `lg` (1024 px), not `sm`. The table needs about 900 px, more with touch-sized controls, and at 768 px it overflowed by 36 px. So portrait tablets get cards; iPad landscape (1024 px, touch) and desktops get the table, which fits.
    - The three stat cards (about 400 px on a phone) are one compact card now, with "open spots" explained once underneath.
  - **Tier boundaries.** ↑/↓ are disabled at a tier boundary and at the ends of the list, and say why ("Aput Ipeelie is last in “Inuit community members”. Children can’t move below a lower-priority tier."). In the sheet the reason is the item's hint. In the table the arrow is greyed with `aria-disabled`, shows the reason as a tooltip, and a tap shows it as a toast, so a tap is never silently ignored.
    - Two tiers can share a label, so labels can't mark the boundary. Rows now carry `tierIndex`: the engine's `tierIndexFor()`, and the new migration `00009_waitlist_tier_index.sql` adds `tier_index` to `daycare_waitlist()`. It reveals nothing new: daycares already see each child's tier label and their own rules. The new DB test uses two tiers with the same label.
  - **Offer expiry.** "Offer out" now reads "Reply due Tue 29 Dec, 10:45 p.m. · 7 days left" on Iqaluit time, turning amber ("under a day left") in the last 24 hours. Days are calendar days, so they agree with the weekday shown. My first version counted 24-hour periods, so a brand-new 7-day offer said "6 days left".
    - The Supabase adapter reads `expires_at` from `offers`, which staff could already read under `offers_select_daycare`. The new `src/i18n/dates.ts` has 5 unit tests and is there for *Offer response* and the *Copy pass* to reuse.
  - **Safe-actions treatment** for the remaining row actions:
    - **Flag / Unflag**: busy state, a toast with **Undo**, and on failure an error toast (table) or an inline error (sheet).
    - **↑/↓**: one move at a time, and the next tap waits until the reloaded list arrives (5 s fallback). On a slow connection the request can finish long before the new list does, and a tap in between would aim at a stale row: wrong position in the toast, or a boundary that has moved. A toast says "Maata Qanatsiaq moved up to #2." Rapid moves update one toast instead of stacking, via a new `key` option on toasts. Focus goes back to the arrow you used.
    - **Double-click hazard, found and fixed.** After a move, the next child slides under the pointer, so a double click moved two *different* children and they cancelled out. The table arrows now ignore the second click of a double click (`detail > 1`). Keyboard Enter still repeats.
    - **Note**: a labelled field with the hint "Only staff at your daycare can read notes" (true: `notes_select` is `works_at` only), an inline error when it's empty, a busy state and a toast.
    - **Mark ineligible**: says it's for good and can't be undone here, mentions a withdrawn offer if there is one, and requires a reason (inline error, focus). It opens on "Keep on the list", like other destructive dialogs, and ends with a toast. I didn't promise families can't see the reason or the flag, because in Supabase mode they can (see *Up next*).
  - **Also on this page:**
    - "Next offer" and "Passed over once" badges, so the list matches the Next eligible card.
    - Friendly dates.
    - `Loading` / `ErrorState` instead of a blank page (one of UX-6's 11).
    - The "No open spots" and privacy notes are at the 14 px floor.
    - New kit pieces: `SheetAction`, `MoreIcon`, and the toast `key`.
  - **Walk script**: on phones step 32 goes through the sheet. New shots: `32a-admin-row-sheet` and `32b-admin-ineligible-confirm`.
  - **Checks:** `npm ci`, 40 unit tests (5 new), 40 DB tests (2 new), build, i18n extract (388 strings). `test:parity` too, though availability logic didn't change: 0 mismatches.
    - Walk at 390 px and 1280 px: every step passes, no console errors.
    - Admin waitlist on a phone: tap targets under 44 px went from 11 of 30 to 1 of 10. The one left is the screen-reader-only skip link, measured while hidden. Phone total: 36 % (229 of 631), was 39 %.
    - A throwaway Playwright script (not committed) ran 53 checks at 390 px, 1280 px, and widths from 360 to 1280 px. It covered sheet moves and boundary reasons, focus, double tap and double click, flag with Undo, note and ineligible validation, the offer deadline, failures (with storage writes made to fail), staff seeing no admin actions, and no sideways overflow at any width. A separate run checked iPad landscape with touch.
    - JS is +4.5 KB gzipped (132.6 KB), mostly copy.
  - **Found:**
    - In the Supabase build, parents can read the daycare's `flagged` and `ineligible_reason` on their own entries. Confirmed in PGlite. It's the new first item in *Up next*.
    - SPEC §4.3's "inactive at this daycare" isn't implemented: the place vanishes, and an application whose last list was marked ineligible stays open. Added to *Up next*, with a question for Will about notifying the family.
  - Next: **Keep daycare-internal columns away from parents**, then **Offer response**.
- **2026-12-21**: Will answered the raw-offer-status question: daycares *should* know when their offer is declined, and when a second unanswered offer takes the child off their list. Nothing gets masked. They're to be told with a line on the waitlist page and a notification to the admin; acceptance elsewhere, withdrawal and fee lapse stay unexplained. Will chose to keep it in the queue: folded into persona review #7 in *Up next*. Updated SPEC §4.2.3, §5 and §8 and the engine comment to match. No code change yet.
- **2026-12-20, Will's note: declined and unanswered offers.**
  - **Decline** now takes the child off that daycare's list straight away, the same as Leave list: not restorable, and the application closes if it was the last list. Other lists are untouched. A declining child can't come up as "Next eligible" there again (the bug found on 2026-12-16).
  - **First unanswered offer:** the child keeps their place but is passed over for the daycare's next offer. Once that offer goes out (to anyone), they're back in their usual place. **Second unanswered offer on the same place:** same as a decline. Misses are counted per waitlist place, from the expired offers; the pass-over is a new `skip_next_offer` flag on the place.
  - **Both backends:** engine `declineOffer`, `expireOffers`, `nextEligible`, `makeOffer`, `missedOffers`; migration `00008_decline_and_expiry.sql` with `decline_offer`, `expire_offers`, `make_offer`, internal `app.next_eligible_entry()` / `app.missed_offers()` / `app.close_if_no_lists_left()` (revoked from client roles), and `daycare_waitlist()` gains `passed_over` and `next_eligible`. The admin page now takes "Next eligible" from the backend instead of `rows.find(r => !r.hasOpenOffer)`.
  - **Parents:** the decline dialog says the child leaves that list (with "Decline and leave the list" on the button) and what happens to the rest. The offer banner says what not answering means; on a second offer it warns, in bold amber, that not answering takes the child off that list. After a miss, My family shows a note per daycare: they missed it, kept their place, who gets the next spot, and the warning. Each expiry sends a notification (no names, as before), and a second offer's notification carries the warning. Deadline text in the banner is 14 px now (was 12).
  - **Daycares:** no reason is shown when a child leaves. The "Next eligible" card adds one line when it passes someone over ("Elisapee didn't answer your last offer, so the next offer passes them over…") or offers the spot back to them. It's only about the daycare's own offer, which it already sees expire. See the question above about raw offer statuses.
  - **My calls, easy to revisit:**
    - If nobody else is eligible for the refill, it goes back to the passed-over child (their second offer), rather than leave the spot empty.
    - Any offer the daycare makes after the expiry ends every pending pass-over there, so two children who each missed an offer are both passed over once, by the same next offer.
    - Passed-over children still count as waiting for the directory's Open/Waitlist status. The pass-over lasts one offer, so leaving them out would show "Open" when the spots are really spoken for. Parity unaffected.
    - A decline sent after the deadline but before the expiry sweep counts as a decline.
    - Demo seed: Elisapee missed Aakuluk's infant-spot offer 3 days ago, so Rhoda's next offer passes her over to Maata, and Dora (her parent) sees the note and a notification. Added to the README's demo accounts.
  - **SPEC §4.2.3** now states Will's rules for declines and expiry, and its "list advancing" line names both.
  - **Checks:** `npm ci`, 35 unit tests (8 new), 38 DB tests (9 new), build, i18n extract (343 strings).
    - `test:parity` now also loads tiers, priority criteria, dates and the pass-over flag, and compares who's next at every daycare: 64 picks (17 with someone passed over, 5 offered back, 1 with nobody), plus the 192 group statuses, 0 mismatches. Making the SQL ignore the flag, or reverse it, gives 17 and 53 mismatches; breaking the skip-clearing or the second-miss release in SQL fails a DB test each.
    - Walk at 390 px and 1280 px: every step passes, no console errors. Phone tap targets under 44 px: 39 % (267 of 689). Only overflow is the IT pages already on the list (audit log now +112 px).
    - A throwaway Playwright script (not committed) ran 32 checks at both widths: refill passes Elisapee over and then she's next again; second-offer warning; second miss closes her application and notifies; two first misses for Maata keep both places; offer-back when nobody else is eligible; no sideways overflow on any of those screens.
    - JS is +1.5 KB gzipped (128.1 KB).
  - **Found:** the holding-fee line counts released places (added to *My family clarity*); the `app` helpers' blanket execute grant (added to *Later*); the raw offer status question (answered 2026-12-21).
  - Next: **Daycare waitlist on a phone**.
- **2026-12-17**: Will answered the decline question. A declined offer takes the child off that daycare's list. An unanswered offer passes the child over for that spot but keeps their place, so they're offered the next spot that opens; a second unanswered offer counts as a decline. Recorded under *Notes from Will* (with Will's worked example from 2026-12-18) for the next session.
- **2026-12-16, Safe actions** (UX-2, persona review #12).
  - **Confirm first, with the consequence in plain words and a specific verb on the button.** Cancel buttons say what you keep ("Keep the offer", "Stay on the list"). Dialogs for destructive actions open with the focus on the cancel button.
    - Parent, **Decline**: the spot goes to the next family; the child stays on all their waitlists, in the same places.
    - Parent, **Leave list**: names the place given up (#2), says it can't be restored, and mentions when an open offer from that daycare is cancelled too, or when this is the last list and the application closes.
    - Parent, **Withdraw everywhere**: lists the daycares and mentions cancelled offers. **Stop the holding fee**: names the lists it releases and the spot kept, and says there's no refund (SPEC §4.2.4).
    - Parent, **share contact details**: the dialog shows the actual name, email and mobile that funders will see, and says they see nothing about the children. The button is now secondary, not primary. Removing the flag stays one tap, since it only takes privacy back.
    - Daycare, **Offer the spot**: names the child, tier and age group, and says how many days the family has. The child is fixed when the dialog opens, and the confirm ignores repeat taps. Checked: a double tap sends exactly one offer.
    - Funder, **broadcast**: a preview of the exact text and the recipient count. The toast reports how many it actually reached. The textarea now has a label.
    - IT, **delete a form field**: says the form changes for every parent at once, and that sent applications keep their answers.
  - **Priority rules.** Removing a tier, adding a template and adding a custom tier ask first. The dialog says where the new tier goes, how many children are in a tier being removed, and warns when the change leaves a tier that can never match anyone (a duplicate kind, or removing the only catch-all). ↑/↓ and renames save straight away. Every rules change ends with a toast that has an **Undo** button (added to the kit: `toast.success(msg, { action })`, shown for 10 s). Controls lock while a save is in flight, so two quick taps can't both build on a stale list.
    - My calls, easy to revisit: ↑/↓ use Undo rather than a confirm each time, because moving a tier from #5 to #1 would otherwise take four dialogs. Custom tiers now go in just above the catch-all, like templates already did, instead of at the top (the audit called that surprising).
    - On phones, tier rows now wrap, so names show in full and the buttons stay inside the card.
  - **IT settings** have an explicit **Save settings** button, plus "Discard changes" and a "Not saved yet" note. Clearing a box no longer snaps it back. Inline errors with focus on the first one, plain-language hints, and a toast when saved.
  - **Toasts** for every action above, plus accept and application submit. Accept and submit also block a second tap, so a double tap can't send two acceptances or create the child twice (both checked).
  - No native `confirm()` left anywhere.
  - **Page overflow.** Dialogs are fixed to the screen, and Chromium stretches the screen to fit a page that is too wide. So on the admin waitlist (+288 px) and the IT form (+102 px), the new dialogs were cut off and couldn't be confirmed on a phone. The waitlist table now scrolls sideways inside its card, and the form editor's rows wrap. Both pages are 0 px over now, and the walk's `32-admin-note-modal` step passes on phones. The card layout is still next.
  - **Walk script** follows the new dialogs and captures them: `18a`, `19a`, `20a`, `31a`, `33a`, `41`, `51a`.
  - **Checks:** `npm ci`, 28 unit tests, build, i18n extract (335 strings).
    - Walk at 390 px and 1280 px: every step passes, no native dialogs, no console errors. Phone tap targets under 44 px are 39 % (268 of 691). The total is higher because the walk now includes dialog screens.
    - A throwaway Playwright script (not committed) ran 40 behaviour checks at both widths and all passed: double taps on offer, accept, broadcast and submit; Escape; Undo; settings validation, persistence and discard; flag on and off; leave, withdraw and stop fee.
    - JS is +6.6 KB gzipped (126.6 KB), mostly new copy, which appears both inline and in `en.json`. No `supabase/` or availability changes, so `test:db` and `test:parity` weren't needed.
  - **Found:** after a decline, that child is "Next eligible" again at the same daycare (see *Questions for Will*). Also still without feedback: the waitlist's Flag, ↑/↓, Note and Ineligible, and the form editor's other edits. Both are added to their tasks.
  - Next: **Daycare waitlist on a phone**.
- **2026-12-14, Design foundations + phone header** (UX-9, UX-4).
  - **Kit** (`src/components/ui.tsx`, documented at the top of the file):
    - Type scale with a 14 px floor for must-read text. `Badge`, `Stat` hints and the new `Note` follow it; 12 px is kept for incidental metadata only.
    - Controls are 36 px with a mouse and 44 px on touch (`pointer: coarse`), so phones get full-size targets and desktop stays compact. Text inputs are 16 px on touch, which stops iOS zooming on focus.
    - New: `Field` (label, hint, inline error, wired with `aria-describedby`/`aria-invalid`), `inputClass`, `Checkbox` (whole row tappable), `ConfirmDialog`, `useToast()` (provider in `main.tsx`), `Loading` (appears after 300 ms so fast loads don't flash), `ErrorState` (with "Try again"), a richer `EmptyState`, `PageTitle`, `Note`, `Spinner`, and `Button` `busy`/`ghost`/`size="icon"`.
    - Dialogs (`Modal` and `ConfirmDialog`) now share one shell: a bottom sheet on phones, centred on wider screens, with Escape, a focus trap, scroll lock and focus restored on close. `ConfirmDialog` starts on Cancel when the action is destructive.
    - `danger` buttons are now quiet (grey border, red text); solid red (`dangerSolid`) is only for the final confirm. This is the UX-9 point that red buttons were the most colourful things on My family.
    - Toasts sit under dialogs: a dialog shows its own errors, and a toast over a bottom sheet hid its buttons.
  - **Layout**:
    - One 56 px header row on phones (logo, bell for parents, menu button). It's sticky.
    - The menu holds the name, role, the role's pages, role switching and sign-out. On phones it spans the screen under the header, so it can't be clipped. On 768 px and up, pages show inline and the account menu drops down on the right. Tapping outside, Escape, or following a link closes it.
    - I chose the menu over a bottom tab bar. It's one pattern for every role, costs no permanent screen space, and avoids fixed bars fighting the keyboard and toasts. Easy to revisit.
    - Demo banner: one line, "Demo — all data here is made up." "Reset" now asks first. It says it signs you out, and a toast confirms.
    - Also: skip-to-content link, SVG bell and menu icons instead of emoji, and a toast when switching role.
  - **Measured** with `scripts/ux-walk.cjs` against the audit (phone, 390 px):
    - Content now starts at 100 px. It was 156 px signed out and 228 px for parents and admins. Desktop: 84 → 88 px.
    - Tap targets under 44 px: 87 % → 40 % (192 of 484). The rest are page-level raw controls (IT form, native checkboxes, inline links) for later tasks.
    - Header and menu fit with nothing off-screen at 360, 390, 768, 1024 and 1280 px for all six demo accounts, with no console errors.
    - Keyboard checks pass: Escape, focus trap and restore, skip link, backdrop tap and the double-tap guard. I checked every kit piece on a throwaway preview page at both widths (not committed).
    - Directory load on Lighthouse 3G is unchanged against the previous build (3 runs each, about 1.7 s on this machine). JS is +3.9 KB gzipped (120 KB total).
  - **Side effects:** 14 px badges widen the tables that already overflow on phones: admin waitlist +278 → +288 px, IT form +86 → +102, audit log +61 → +75, IT users +2 → +16. Desktop has no overflow. Noted on the tasks that will fix these tables.
  - **Walk script fix:** Playwright's full-page screenshot drops Chromium's touch emulation, so phone pages were measured and pictured with mouse-sized controls. The walk now measures first, captures phones by stretching the viewport, and switches touch back on. It also adds a menu shot (`10b`), a reset-confirm shot (`06`) and a `menuClipped` metric. The audit's own numbers predate any touch-only styles, so they still stand.
  - Checks: `npm ci`, 28 unit tests, build. No `supabase/` or availability changes, so `test:db` and `test:parity` weren't needed.
  - Next: **Safe actions**.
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
