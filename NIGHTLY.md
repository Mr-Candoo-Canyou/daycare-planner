# Nightly work plan

This file drives the scheduled overnight work sessions on this repo. Each session starts fresh with no memory of earlier ones, so **everything a session needs to know lives here**. Edit any part of it: the next session follows whatever it says.

## Goal

In Will's words: *"Make it really good. Right now it's kind of chunky and not necessarily something that I could see anyone using."*

Working interpretation (edit if it's wrong): the people this is for should be able to pick it up without help and want to keep using it. That means a parent on a phone in Iqaluit, often on a slow connection; a daycare director who has a few minutes between drop-offs; and a funder who needs a clear picture fast. The feature set from SPEC.md v1 is mostly there. The work now is making it feel simple, fast, clear and trustworthy, and closing the functional gaps people would actually hit.

## Notes from Will

Write instructions for the next session here. A session handles these first, then deletes the ones it has finished.

- (none yet)

## How each session works

1. Read this whole file, then skim `README.md` and the parts of `SPEC.md` that relate to tonight's task.
2. If there's anything under **Notes from Will**, that comes first.
3. Otherwise take the first unchecked item under **Up next**. If it's already done in the code, tick it off, log that, and take the next one. If it's too big for one session, split it, do the first piece, and put the remaining pieces back at the top of the list.
4. **Do one task, then stop.** Don't start a second one, even if there's time left.
5. Check the work before committing:
   - `npm ci`, `npm test`, `npm run build`
   - `npm run test:db` if anything under `supabase/` changed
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

- [ ] **UX audit.** Run the demo and walk each role's main flows (parent applying and responding to an offer; daycare admin working the waitlist; funder dashboard; IT admin) at phone and desktop widths. Take screenshots if a headless browser can be installed. Write `docs/UX-AUDIT.md` covering what feels clunky, confusing, slow or untrustworthy, ranked by how likely it is to stop someone using the app. Then reorder and rewrite the rest of this list so the most important fixes come first.
- [ ] **Design foundations.** Turn `src/components/ui.tsx` into a small consistent kit: type scale, spacing, buttons with tap targets of at least 44 px, form fields with labels and errors, empty states, loading states and confirm dialogs. Apply it to `Layout.tsx`.
- [ ] **Parent experience on a phone.** Make Directory → Apply → Family dashboard → offer response the smoothest path in the app.
- [ ] Persona review #12: confirm before declining an offer, and say what declining does.
- [ ] Persona review #4: let a family re-apply after withdrawing (reusing the child record), and re-rank an active application without resetting `date_added`.
- [ ] Persona review #5: make offers age-group aware (open spots per room; "next eligible" filtered to that room) in both `waitlist.ts` and `00002_functions.sql`.
- [ ] Persona review #7: notifications for daycare admins (accepted, declined, expired, new application).
- [ ] Persona review #8: flag waitlisted children who have aged out of what a daycare serves.
- [ ] Persona review #9: band public waitlist sizes on the directory and detail pages.
- [ ] Persona review #6: IT panel for daycare onboarding, role grant and revoke, and template CRUD.
- [ ] Persona review #13, #14, #15: wait-time explainer, audit log filters and export, and a seeded admin account for each daycare.

## Later

- Performance against the SPEC §7.8 budget (≤ 250 KB gzipped JS on the directory; interactive in under 5 s on throttled 3G).
- Accessibility pass (keyboard, screen reader labels, contrast).
- Replacing simulated pieces with real ones: server-side offer-expiry schedule, SMS/push/email delivery, holding-fee payments.
- v2 operations modules (SPEC §7.7): enrolled-child management, attendance, staff scheduling, subsidy tracking.

## Questions for Will

- Persona review #10 and #11 need a retention decision: how long should a daycare keep access to a family's record after they withdraw, and how long should broadcast recipient snapshots be kept?

## Log

- **2026-12-10**: Nightly sessions set up. The first session starts with the UX audit.
