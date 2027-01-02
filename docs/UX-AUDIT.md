# UX audit — 2026-12-10

**Question asked:** what makes this feel "chunky", and what would stop a real
parent, daycare director or funder from using it?

**Method.** Production build (`npm run build && vite preview`) in demo mode,
walked by a scripted headless Chromium session (`scripts/ux-walk.cjs`) at
**390 px phone** (touch, 2× pixels) and **1280 px desktop**. Every role's main
flow was exercised end to end with fresh demo data:

| Role | Account | Flow walked |
|---|---|---|
| Visitor | — | Directory → daycare page → closed daycare → "Apply" while signed out → unknown daycare URL |
| Parent | Leah | My family → offer → accept modal → notifications → apply (empty submit, then a full application) → accept with holding fee; separately, decline |
| Parent | Dora | Withdraw everywhere → what's left |
| Parent + staff | Siula | Header menu → switch to staff → waitlist |
| Daycare admin | Rhoda | Waitlist → "Offer the spot" → note → priority rules |
| Daycare staff | Josh | Waitlist |
| Funder | Meeka | Dashboard |
| IT admin | Will | All five tabs |

On every screen the script measured tap-target sizes, horizontal overflow and
text under 13 px. It also timed the directory's first load under throttled
network + 4× CPU. No console errors were raised on any screen.

**Limits.** Demo mode only: the Supabase build, real sign-in and real
notification delivery weren't exercised. Chromium only (no iOS Safari or
Android WebView). There was no screen-reader or keyboard pass; that's already
under *Later* in NIGHTLY.md. Findings are from scripted walks and reading the
code, not from watching real people, so the ranking is a judgement call.

Screenshots are in [`docs/ux-audit/`](./ux-audit/). Phone shots are full-page,
so they show the whole scroll.

## The short version

The desktop build is in decent shape. It's tidy, readable, and the core
mechanics work. The "chunky" feeling comes mostly from four things:

1. **On a phone, it's a desktop page squeezed narrow.** The header wraps into
   four rows and pushes content 228 px down. The account menu opens off the
   left edge of the screen. The daycare waitlist table runs 278 px past the
   right edge, with every action button out of reach. **87 % of tappable
   things on phone screens are smaller than 44 px.**
2. **Consequential actions happen on one tap, silently.** Declining an
   offer, offering a spot, sharing your contact details with government,
   deleting a priority tier, broadcasting to parents: none of these ask first,
   and nothing confirms they happened. Offering a spot can be double-tapped
   into two offers.
3. **The moment that matters most, responding to an offer, is under-explained.**
   The deadline is a bare ISO date. The accept dialog defaults to paying the
   $150 holding fee. The notification can't be tapped to reach the offer.
4. **Some numbers don't add up**, which undercuts the app's main promise of
   transparency. "5 children ahead … 6 open spots right now" invites the
   question "so why haven't we had an offer?"

## Measurements

| | Phone (390 px) | Desktop (1280 px) |
|---|---|---|
| Tap targets under 44 px | **420 of 484 (87 %)**. Most buttons are 32–34 px tall, nav links 28–32 px | n/a (pointer) |
| Pages wider than the screen | Daycare waitlist **+278 px**, staff waitlist +87–107 px, IT form +86 px, audit log +58 px, priority rules +51 px | none |
| Where content starts | 156 px when signed out; **228 px** for parents and daycare admins (demo banner 60 + header 168) | 84 px |
| Directory load, "Lighthouse 3G" (150 ms RTT, 1.6 Mbps, 4× CPU) | list visible at **1.4 s**, 119 KB transferred: within the SPEC §7.8 budget | — |
| Directory load, "Slow 3G" (2 s RTT, 400 kbps, 4× CPU) | **blank white screen for about 7 s** (6.7–7.0 s over two runs), then everything at once | — |
| JS bundle | 115 KB gzipped, one chunk for all roles | — |

## Findings, ranked

Each finding is tagged with how likely it is to stop someone using the app:

- 🔴 likely to stop someone, or cause real harm
- 🟠 serious friction that erodes trust
- 🟡 polish

Persona-review numbers (PR-#) are given where a finding overlaps
`docs/PERSONA-REVIEW.md`.

### 🔴 UX-1. The daycare waitlist can't be worked on a phone

*Who:* daycare admins and staff, i.e. "a director with a few minutes between
drop-offs".

The waitlist table is 278 px wider than a 390 px screen. Each row carries
↑ ↓ Note Flag Ineligible, all at 32 px, and they sit off the right edge,
outside the card. The scripted tap on "Note" couldn't land at all: other
elements intercepted it. Priority tier names wrap to three lines. "Ineligible",
a destructive action, sits flush against "Flag".

![Admin waitlist on a phone](./ux-audit/phone-30-admin-waitlist.webp)

**Fix:** below `sm`, render each child as a card (name, age group, tier, date
added, status) with one "⋯" action sheet. Show the reorder arrows only in a
"Reorder" mode. Keep the table for desktop. Size: M.

### 🔴 UX-2. One-tap actions with no confirmation and no feedback

*Who:* everyone.

| Action | What happens on one tap |
|---|---|
| Parent: **Decline** offer | Gone immediately. The spot moves to another family (PR-#12). |
| Parent: **"I'm willing to help — share my contact info"** | Name, email and phone become visible to government funders. It's styled as a primary button with the same weight as "Accept". |
| Daycare: **Offer the spot** | The offer goes out with no confirmation and no toast. "Next eligible" immediately shows the *next* child and the button stays enabled, so **a double-tap sends two offers** (seen in [desktop-31](./ux-audit/desktop-31-admin-after-offer.webp)). |
| Daycare: priority rules **✕ / ↑ / ↓ / Add tiers** | Re-sorts the whole waitlist instantly, with no preview of who moves and no undo. "Create a custom tier" inserts at the *top* (highest priority), which is surprising. Tier names are editable inputs that look like plain text and save on blur without feedback ([phone-33](./ux-audit/phone-33-admin-policies.webp)). |
| Funder: **Send broadcast** | Messages every flagged parent by SMS/push/email, with no preview and no "are you sure". |
| IT: settings number fields | Saves on every keystroke. Clearing a field snaps it straight back to its minimum (1 day, $0). There's no "saved" indicator. |
| IT: form field **✕** | Deletes the field from the live application form. |

Where a confirmation does exist (Leave list, Withdraw, Stop paying), it's the
browser's native `confirm()`. On a phone that shows a grey system alert
headed by the site's address, which reads as an error, not as part of the app.

Nothing anywhere confirms success. After submitting an application you land on
My family with no message, and the new child's card is the last one on the
page. On a phone it starts about 1,670 px down, roughly two screens below
where you land
([phone-16](./ux-audit/phone-16-parent-family-after-apply.webp)).

**Fix:** add a `ConfirmDialog` (plain-language consequence, specific verb on
the button: "Decline the spot", not "OK") and a `Toast` to the UI kit. Use
them for every row above. Disable "Offer the spot" while a request is in
flight, and show who it went to. After applying, scroll to and highlight the
new child. Size: M.

### 🔴 UX-3. Responding to an offer is under-explained

*Who:* parents. This is the moment the whole platform exists for
(SPEC §4.2.3–4.2.4, and success metric "≥ 90 % of offers answered in the
window").

- **Deadline:** "Respond by 2026-12-15" has no time of day, no "5 days
  left", and no timezone. SPEC says the countdown derives from the server's
  America/Iqaluit timestamp, so show it as "Tuesday 15 December, 10:36 pm
  (5 days left)".
- **The fee is the default.** In the accept dialog, the "keep my place at
  higher-ranked daycares" box starts *checked*, so the default button reads
  "Accept & pay $150 holding fee". The fee explanation is 12 px amber text.
  (Will decided 2026-12-11: start unchecked, so the fee is opt-in.)
- **Released lists aren't named.** "Waitlists you ranked below this daycare
  are released automatically": name them ("You'll leave the Tundra Buds
  waitlist").
- **The notification is a dead end.** "You have a daycare offer waiting. Sign
  in to respond by …" isn't a link, and it says "sign in" to someone who is
  signed in. Each notification should open the thing it's about
  ([phone-12](./ux-audit/phone-12-parent-notifications.webp)).
- **After accepting:** there's only a green "Enrolled at …" badge. No start
  date, no "Sikusiilaq will contact you", no receipt for the fee.
- Parent notification copy mentions "Twilio and Firebase Cloud Messaging
  (SPEC §7.2)" and shows per-channel ✓ badges, which is developer detail.

![Offer dialog on a phone](./ux-audit/phone-11-parent-offer-modal.webp)

Size: M.

### 🔴 UX-4. The phone header takes a quarter of the screen, and the account menu is clipped

*Who:* everyone on a phone.

The logo, nav links and account button wrap into four stacked rows. With the
demo banner, content starts at 228 px of an 844 px screen. The account menu is
anchored right, but the button sits on the left, so **the menu opens off the
left edge**: "Switch role context", "Parent" and "Sign out" are cut off
([phone-25](./ux-audit/phone-25-dual-role-menu.webp)).

The demo banner is 60 px and talks to developers ("connects to self-hosted
Supabase (SPEC §7)").

**Fix:** a compact phone header (logo and account/menu button on one 56 px
row). Put the role's 2–3 destinations in a bottom tab bar or the menu sheet.
Make the account menu a full-width sheet on phones. Use a one-line demo
banner in plain words ("Demo — made-up families, nothing here is real ·
Reset"). Size: S–M.

![Header on a phone](./ux-audit/phone-10-parent-family.webp)

### 🟠 UX-5. Numbers that don't add up

*Who:* parents and visitors. Transparency is the product's core promise
(SPEC §2, §5).

- **My family:** "*N* children ahead of Joanasie across your ranked
  daycares" adds up the positions on every list, so the same children are
  counted once per list. Next to it, "6 open spots across those daycares right
  now" ignores age group. Together they read as "you should have an offer by
  now". Either make both numbers age-group aware and de-duplicated, or drop
  the totals and lead with the per-daycare position.
- **Directory:** Aakuluk shows "Waitlist only" next to "27 of 30 spots
  filled", which reads as three open spots you can't have
  ([phone-01](./ux-audit/phone-01-directory-first-screen.webp)).
- **Daycare page:** capacity is shown as "spots filled" per age group. A
  parent wants "is there room for a 14-month-old?". Show open spots by age
  group, and put "Apply" near the top on phones. It's currently the last
  thing on a 1,228 px page
  ([phone-02](./ux-audit/phone-02-daycare-detail.webp)).

Size: S–M.

### 🟠 UX-6. Blank screens while loading, and forever on error

*Who:* everyone on the production build, especially on slow links.

Pages render nothing (`return null`) in 11 places until their data arrives,
and **no page reads the query's `error`**. Only two mutations are wrapped in `try`. In demo
mode the data is instant, so this is invisible. Against Supabase on a slow
connection, every screen will be blank until the round-trips finish, and a
failed request leaves it blank with no message. The app shell itself shows a
white page for about 7 s on Slow 3G, because `index.html` has nothing in it
until the JS runs.

**Fix:** a page-level `Loading` and `ErrorState` (with "Try again") in the UI
kit, used on every page. Put a lightweight inline header and "Loading…" in
`index.html`. Size: S–M.

### 🟠 UX-7. The apply flow loses context and gives weak feedback

*Who:* parents (success metric: median application under 15 minutes).

- Tapping "Apply" on a daycare's page while signed out goes to sign-in, then
  lands on **My family**, not the application. Even when signed in, that
  daycare isn't pre-added to the ranking.
- Validation shows **one error at a time, at the bottom of the page**. The
  field isn't highlighted and focus doesn't move
  ([phone-14](./ux-audit/phone-14-parent-apply-validation.webp)).
- The ranking step shows only daycare names. It doesn't show age groups
  served, availability, or whether the daycare takes a child of this age
  (§4.2.7), so parents rank from memory.
- The page promises "You can edit rankings …", but no re-rank control
  exists (PR-#4).
- Every application creates a new child, so a parent re-types their child's
  details. A withdrawn child can't re-apply at all: the card is a dead end
  ([phone-20](./ux-audit/phone-20-parent-after-withdraw.webp), PR-#4).
- "Sibling currently enrolled at a daycare you are applying to" doesn't say
  which daycare.
- The "Submit application — free" button wraps to three lines on a phone.

Size: M (with re-rank and re-apply as their own items).

### 🟠 UX-8. Daycares can't see what they need to decide

*Who:* daycare admins and staff.

- The waitlist row has name, age group, tier and date added only. There's
  **no applicant view**: no date of birth, no desired start date, and no
  answer to the parent's "Anything else the daycares should know?". SPEC §4.3
  says "Admins view each applicant's profile with only information relevant to
  their centre". That view doesn't exist yet. (Any query change must keep the
  RLS tests green.)
- "Offer out" has no expiry date or days remaining.
- ↑/↓ silently do nothing at a tier boundary, and are enabled on the first and
  last rows. Disable them, with a tooltip ("Can't move above a higher-priority
  tier").
- "Next eligible" ignores age group (PR-#5). Daycare roles get no
  notifications (PR-#7).

Size: M.

### 🟠 UX-9. Tap targets and type are sized for a mouse

*Who:* everyone on a phone.

Buttons are `py-1.5 text-sm` (32–34 px). Arrow and ✕ buttons are 32 px
squares. Nav links are 28–32 px. Native checkboxes are 13 px (their labels
are tappable, which helps). Important information is set in 12 px grey: the
offer deadline line, the holding-fee explanation, the "positions can move
backward" note, and the privacy notes.

**Fix:** the design-foundations task. A 44 px minimum for every control, a
type scale with a 14 px floor for anything a user must read before acting,
and a visual hierarchy so that destructive buttons aren't the most colourful
things on the page. On My family today, every row has a red "Leave list", and
each child has a red "Withdraw application everywhere".

### 🟠 UX-10. My family reads as a page of ways to lose your place

*Who:* parents.

On a phone, Leah's page is 2,000+ px. Per child it shows a status badge, two
stat tiles, a table with a red button per row, a grey note, and another red
button. Then comes a long outreach card whose primary-styled button shares
your contact details. The child's actual situation ("#2 of 5 at your first
choice") is buried in a table cell.

**Fix:** lead each child with one plain sentence ("Maata is #2 at Aakuluk,
your first choice"). Use a compact per-daycare list, and put Leave and
Withdraw behind a "Manage" menu. Move the outreach invitation below
everything, styled as secondary, with its own confirm step (see UX-2). Size: M.

### 🟡 UX-11. The funder dashboard misses the headline number

*Who:* funders ("needs a clear picture fast").

- There's no "children waiting for care" total. The per-daycare waitlist
  column counts a child at every daycare they applied to, and doesn't say so.
  The by-age table counts each child once, but in the demo every bucket is
  "<5", so it carries no information.
- No "data as of" timestamp, which matters for grant reports
  ([desktop-40](./ux-audit/desktop-40-funder-dashboard.webp)).
- SPEC §4.8 also calls for waitlist by **neighbourhood** and **PDF** export.
  Neither exists yet.
- Broadcasts: no preview or confirmation (UX-2). Sent history is 12 px text
  with no recipient count.

Size: S–M.

### 🟡 UX-12. IT administration rough edges

*Who:* IT admin.

- Form-editor label inputs look like plain text, are fixed at 288 px, and
  truncate ("Member of an Indigenous community (sel"). Long labels make their
  row wrap differently from the others. Disabled ✕ buttons are shown on
  system fields that can never be deleted
  ([desktop-51](./ux-audit/desktop-51-it-form.webp)).
- Users & roles shows raw codes (`daycare_admin`) and has no actions (PR-#6).
- The audit log shows raw action codes and, where no user matches, raw actor
  IDs (`u_admin_sikusiilaq`). No filters or export (PR-#14)
  ([desktop-54](./ux-audit/desktop-54-it-audit.webp)).
- Policy templates are read-only (PR-#6).

### 🟡 UX-13. Copy and small trust details

- SPEC section numbers and vendor names appear in user-facing copy (demo
  banner, notifications page, IT intro text).
- Dates are ISO everywhere (`2026-12-15`). Times include seconds
  (`10:36:46 p.m.`). Prefer "Tue 15 Dec" with relative times.
- Daycare phone and email aren't `tel:`/`mailto:` links.
- `document.title` never changes, so every tab and history entry says
  "Iqaluit Daycare Network".
- "Daycare not found." is bare text with no way back.
- Daycares are represented by emoji. That's fine for a demo, but SPEC §4.1
  calls for photos, and emoji render differently across Android versions.

## What already works and should be kept

- **The model is right.** One application, ranked choices, per-daycare
  positions, honest "positions can move backward" language. Parents get a
  view they can't get anywhere today.
- **Privacy copy is clear and in the right places.** Apply explains who sees
  what. The outreach card states exactly what consent means. The daycare view
  says what it can't see.
- **The desktop layouts are clean.** Funder and IT pages read well at
  1280 px.
- **Performance is within budget** on the Lighthouse 3G profile, and no
  screen walked at either width raised a console error.
- **Leave, Withdraw and Stop paying already confirm** and say what can't be
  undone. The wording is good and just needs a better container.

## Suggested order of work

Reflected in NIGHTLY.md *Up next*. Each item is sized for one session.

1. **Design foundations + phone header** (UX-9, UX-4, and the building blocks
   for UX-2 and UX-6). Covers the UI kit (type scale, 44 px controls, fields
   with inline errors, ConfirmDialog, Toast, Loading/Error/Empty states) and
   applies it to `Layout.tsx`: compact phone header, account sheet,
   plain-language demo banner.
2. **Safe actions** (UX-2, PR-#12). Confirm and give feedback on every
   consequential action. Double-tap guard on "Offer the spot". Replace native
   `confirm()`.
3. **Daycare waitlist on a phone** (UX-1, part of UX-8). Card layout, action
   sheet, tier-boundary arrows, offer expiry.
4. **Offer response** (UX-3). Deadline with countdown, named released lists,
   tappable notifications, after-accept next steps.
5. **Apply flow** (UX-7). Keep intent through sign-in, pre-add the daycare,
   inline errors, success state, richer ranking cards, reuse an existing
   child.
6. **My family clarity** (UX-10, UX-5 first bullet). One-sentence status,
   Manage menu, demoted outreach card, honest totals.
7. **Loading and error states everywhere** (UX-6).
8. **Applicant view for daycares** (UX-8).

The persona-review items follow, then the funder (UX-11), IT (UX-12) and copy
(UX-13) passes.

## Fresh walk — 2027-01-01

**Question asked:** every finding above (and in `PERSONA-REVIEW.md`) is done
or waiting on Will. Walking today's app as the three people in the Goal, what
still feels chunky or unclear, or would stop them?

**Method.** The same walk (`scripts/ux-walk.cjs`, production build in demo
mode, 390 px touch and 1280 px), read screen by screen as each persona: a
parent on a phone (directory → daycare → sign in → apply → My family → offer
→ accept or decline → notifications), a daycare director between drop-offs
(waitlist → offer → row actions → applicant → priority rules) and a funder
(dashboard → broadcast). Then the code behind whatever looked wrong. Plus the
production build's sign-in page at 390 px, which the demo walk never shows.

**Measured:** every step passes at both widths, no page overflows, console
errors 0, phone tap targets under 44 px 52 of 865 (all the hidden skip link).
Directory on Slow 3G: the loading shell shows at **2.1 s** and the list at
**8.1 s** (7.5 s on 2026-12-25: the JS grew to 163 KB gzipped); on
Lighthouse 3G, 0.3 s and 1.6 s. (The walk used to time the shell by waiting
for a `<header>`, which the shell doesn't have; it now waits for the app's
name, so "blank until" means what it says.)

**Verdict.** The mechanics are good and the surface is clean: nothing
overflows, every action asks first and confirms, and the daycare's phone view
works. What's left is less about polish than about three things a real family
would hit in the first week, which the demo hides: a priority answer that
counts at every daycare, no way to give the app a mobile number, and applying
twice for the same child.

### 🔴 W-1. One tick gives a child priority at every daycare

*Who:* every family and every daycare with a sibling, staff or neighbourhood
tier. This decides the order children are offered spots in.

The form asks three priority questions once per child: "Sibling currently
enrolled at a daycare you are applying to", "Parent works at a daycare you
are applying to" and "Resident of the daycare's neighbourhood (e.g. Apex)".
Each is one yes/no (`criteria.sibling`, `staffChild`, `neighbourhood`), and
each daycare's tier matches it as is (`tierMatches()` in `waitlist.ts`, and
the SQL twin). So a parent who works at Aakuluk gets "children of staff"
priority at every daycare they rank; a family with a child enrolled at Tundra
Buds jumps the "siblings" tier at Aakuluk; a Downtown family who ticks
"neighbourhood" for one daycare is also an "Apex resident" at Sikusiilaq.

It's in the demo: at Tundra Buds, **Aput is #1 as a child of staff**, but his
parent Siula works at Aakuluk
([phone-34](./ux-audit/2027-01-phone-34-staff-waitlist-tundra.webp)). The
daycare's applicant view repeats the parent's wording ("Parent works at a
daycare you are applying to"), so the director can't tell either.

**Fix:** ask these three per daycare: for each, the parent ticks which of the
daycares they're ranking it applies to (a sibling at Tundra Buds; works at
Aakuluk; lives in Apex). Store the daycares, match per daycare in both
backends, and show each daycare only its own answer. Size: M–L.

### 🔴 W-2. Nowhere to give a mobile number, so offers never arrive by text

*Who:* parents on the production build. SPEC §4.2.3 sends a spot offer by
SMS first; §6 gives every user "email + optional mobile, notification
preferences".

No screen asks for a mobile number or lets anyone change it, or choose
channels. Production sign-up asks for name, email and password only, so the
`notify` function skips SMS for every parent, and the notifications page's
"also sent by text message (if your mobile number is on file)" points at
something the parent can't do. The database is ready (`profiles.mobile`,
`notify_sms/push/email`, and parents may update their own row); only the
screen is missing. Related: `notify` also skips a channel the parent turned
off for *critical* events, where §4.2.3 says all three are tried.

**Fix:** a "Your details" page in the account menu: name, mobile number,
which channels to use for everything else, and a plain line that offers and
deadline reminders always go to every channel they have. Optionally a mobile
number field at sign-up. Size: M.

### 🔴 W-3. Applying for a child who already has an application makes a second child

*Who:* parents who find another daycare later, the usual case in a small
town where families add options as they hear about them.

A signed-in parent who taps Apply on a daycare's page gets a blank
new-child form
([phone-04a](./ux-audit/2027-01-phone-04a-apply-for-leah.webp)). "Who is
this application for?" lists only children whose application closed. If Leah
types Maata's name and birthday, both backends make a second Maata with a
second application, on the same lists twice, each with its own place and
date. The right path, adding the daycare to Maata's ranking, exists (Manage →
Change your ranking) but nothing leads there.

**Fix:** list children with an open application on the apply page too;
picking one offers "Add Nanuq Playhouse to Maata's ranking" (the re-rank
call, keeping every date). Refuse, in both backends, a new child whose name
and birthday match a child of the same parent with an open application, and
say where to go instead. Size: M.

### 🟠 W-4. The production sign-in page is behind the rest of the app

*Who:* every real user; it's their first screen.

It predates the UI kit
([production sign-up](./ux-audit/2027-01-phone-production-signup.webp)):
inputs are 34 px tall with 14 px text (iOS zooms in on focus), the three
tabs are plain buttons that wrap "Sign / in" onto two lines and don't say
which is selected, Enter doesn't submit (no `<form>`), there's no
`autocomplete`, so password managers and email autofill don't help, the
heading says "Sign in" while creating an account, and Supabase's raw English
errors ("Invalid login credentials", "Email not confirmed") show as they come.
After "Account created — check your email", the way back to the application
(`next`) is lost.

**Fix:** rebuild it with `Field`/`inputClass`/`Button`, a real form, a
segmented control with `aria-pressed`, `autocomplete` (`email`,
`current-password`, `new-password`, `name`), plain-language errors for the
common cases, a heading per mode. Size: S–M.

### 🟠 W-5. After accepting, the next steps vanish

*Who:* a parent whose child just got a spot.

The "What happens next" dialog after accepting (contact the daycare to
arrange the start, with Call and Email buttons, and the start date asked
for) is the only place those appear. Once it's closed, the card says only
"Maata Qanatsiaq is enrolled at Sikusiilaq Childcare Centre"
([phone-17](./ux-audit/2027-01-phone-17-enrolled-card.webp)), and the
daycare's name isn't even a link. A parent who tapped Done and comes back the
next day to call the daycare has to find it in the directory.

**Fix:** keep the daycare's phone and email (as Call / Email) and the asked-for
start date on the enrolled card, and link the daycare's name. Size: S.

### 🟠 W-6. A child's position counts children waiting for other rooms

*Who:* parents; this is the number the product exists to show.

Since 2026-12-25 offers go per age group, but "#2 of 3" still counts every
child on the daycare's list. At Sikusiilaq Nuka is "#2 of 3", while the
child ahead is an infant and Nuka is next for the toddler spot. At Tundra
Buds, where the preschool room shows "Open", Joanasie reads "#4 of 5", and
he moved up a place when Maata, an infant, accepted elsewhere. The figure
overstates the wait for most children. Showing the place among children who
need the same room says more, but also tells parents something about the
other children on the list (which room they need), so it's a question for
Will rather than a fix.

### 🟡 W-7. My family still reads heavy

*Who:* parents.

- Full names repeat: Maata's card says "Maata Qanatsiaq" four times (the
  heading, the sentence, the offer box, "…and Maata Qanatsiaq keeps their
  place"). After the heading, the first name reads more naturally.
- With an offer open, the lead sentence ("Sikusiilaq Childcare Centre, your
  choice #2, has offered Maata Qanatsiaq a spot.") says exactly what the green
  box under it says.
- A list left by declining or by Leave just disappears; a parent coming back
  a week later sees one place fewer and no trace of why, while an inactive
  place (marked by a daycare) is kept and explained.

Size: S.

### 🟡 W-8. Smaller things, by persona

- **Parent:** the daycare page's button says "Apply through the unified
  application", internal language; "Apply to Aakuluk Daycare" says it. Apply
  page errors say only "Fill this in."
- **Director:** on desktop every waitlist row carries a red "Ineligible…",
  the most colourful thing in the table (UX-9's point about My family, now
  here); a row menu like the phone's sheet would calm it. A real list can be
  long, and there's no way to show one age group's children, which is how
  offers now work.
- **Funder:** "Will reach 2 parent(s)" before a broadcast. The dashboard
  doesn't put supply next to demand by age group (open spots vs children
  waiting, network-wide), the question behind most childcare grants; it may
  need the same small-cell care as the rest.

### What's good and should stay

The daycare's phone view (cards, the ⋯ sheet, one offer button per room),
every consequential action confirming in plain words, the offer dialog naming
what changes, inactive places explained without a reason, and the funder's
one-screen summary. On a phone nothing overflows and every control is
touch-sized.

### Not covered

Real devices, screen readers, real sign-in and delivery, and the IT panel
(not one of the Goal's three people; its last pass was 2026-12-25).

## Slow-connection walk of the actions — 2027-01-02

**Question asked:** the fresh walk timed pages on a slow connection, not
what happens when someone acts. On the production build, with every
Supabase answer 2 s late (DevTools' Slow 3G round trip), what does each
person see between tapping and the page catching up?

**Method.** Throwaway Playwright harnesses (not committed) with a stateful
fake Supabase: the RPCs change what later reads return, so a page's
reload after an action shows the server's new state one round trip after
the action's own answer. Flows: a parent answering an offer (accept,
decline), leaving a list, withdrawing; a director offering a spot, moving a
child, changing priority rules; an IT administrator editing the
application form. Each finding was reproduced on the build before the fix
and rerun after; three independent reviews went over the fixes (see
`NIGHTLY.md`'s log for 2027-01-02).

**Pattern found.** Every action is one call, then every query on screen
reloads. In between, pages showed the state from before the action, with
its buttons live:

| Where | What happened | Now |
| --- | --- | --- |
| Signed-in pages | three round trips in a row before anything showed (6.4 s) | session, profile and the page's own reads together: 2.4 s (the daycare waitlist 4.5 s) |
| Accept… | the dialog waited 2.4 s for the holding fee | the fee loads with the page |
| After accepting, declining, leaving a list, withdrawing, stopping the fee | the card showed what was just answered or left, with Accept/Decline/Manage, for ~2 s | "Updating Maata’s places…" until the reload shows the change |
| Offer a spot (director) | the room offered the same child again for ~2 s | "Offer sent to Nuka. Updating the list…", button disabled |
| Priority rules, form editor | a second change within a round trip saved over the first; a removed tier came back | controls wait for the saved list; Undo only for the latest change, never while saving |

**Still open:** two admins of one daycare editing priority rules at the
same moment replace each other's lists (*Later*). Moves and flags on the
waitlist already held their buttons until the reload (2026-12-22); a note
is added with a toast and shows in the row after the reload (notes are only
ever added, so nothing can be lost).

## Re-running this audit

```bash
npm run build && npx vite preview --port 4173 &
node scripts/ux-walk.cjs /tmp/ux-shots   # needs Playwright + Chromium available
```

The script writes PNGs plus `metrics.json` (tap targets, overflow, small
text, header height per screen) and prints directory load timings for both
throttling profiles. Compare against the numbers above.
