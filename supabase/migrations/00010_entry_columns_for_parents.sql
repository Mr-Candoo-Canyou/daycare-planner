-- Parents read their own waitlist places straight from the table
-- (entries_select_parent in 00003), but 00003's blanket
-- `grant select on all tables` covered every column of those rows,
-- including the daycare's internal ones:
--
--   flagged            staff's own marker (SPEC §4.3)
--   ineligible_reason  the required internal reason (SPEC §4.3); it
--                      belongs in the audit log, not with the family
--   manual_order       the admin's within-tier adjustments (§4.3). A parent
--                      sees the resulting position, from
--                      application_positions(), not the raw ordering value.
--
-- RLS picks rows, not columns, so the fix is a column grant. Client roles
-- lose table-wide SELECT on waitlist_entries; signed-in users get back only
-- the columns about their own place that a parent needs. Daycare roles still
-- have no select policy here (they use daycare_waitlist()), anon has none
-- either, and every SECURITY DEFINER function reads the table as its owner,
-- so none of them are affected.
--
-- Columns added to this table later are not readable by clients unless a
-- migration grants them here. `npm run test:db` checks the exact list.
--
-- A plain column grant rather than a parent-facing view: Supabase Realtime
-- (the adapter's live-position refresh) works on tables, not views, and it
-- leaves out of change payloads the columns the subscriber can't select.

revoke select on public.waitlist_entries from anon, authenticated;

grant select (id, application_id, child_id, daycare_id, rank, date_added, status, skip_next_offer)
  on public.waitlist_entries to authenticated;
