-- Realtime (SPEC §4.2.2, §7.3). The app subscribes to changes on offers,
-- notifications and enrolments, but no migration ever added a table to
-- Supabase's `supabase_realtime` publication, and Realtime only sends
-- changes for tables in it. So in production nothing arrived: a new
-- notification or a daycare's offer showed only on the next refresh
-- (since 2026-12-25 live views refresh every 45 s; the header's unread
-- count not at all until the next change of page).
--
-- Realtime checks each change against the subscriber's RLS policies, so a
-- subscriber receives only rows they can already read: a parent their own
-- children's offers and enrolments and their own notifications; daycare
-- staff their daycare's offers (no names); funders and IT nothing new.
--
-- waitlist_entries is deliberately left out. Daycare staff can't read it
-- directly (they use daycare_waitlist()), and a parent's own rows carry the
-- daycare's internal columns (flagged, ineligible_reason, manual_order),
-- which 00010 hides from them with column grants; whether Realtime
-- payloads honour column grants is unverified, and a parent's position
-- changes when other children's rows change, which RLS wouldn't send them
-- anyway. Live views refresh instead.
--
-- Guarded: the publication exists on every Supabase instance, but a plain
-- PostgreSQL may not have it; tables already in it are skipped.

do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'no supabase_realtime publication here; skipping';
    return;
  end if;
  foreach t in array array['offers', 'notifications', 'enrolments'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
