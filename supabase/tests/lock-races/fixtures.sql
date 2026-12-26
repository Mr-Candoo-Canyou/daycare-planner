-- Fixtures for races.sh (setup.sh runs this once per scratch database, as
-- a superuser): a parent, two daycare admins, three daycares, and helpers
-- that make a family or an offer through the real RPCs.
insert into public.profiles (id, name, email) values
  ('00000000-0000-4000-8000-0000000000c1', 'Parent', 'p@example.com'),
  ('00000000-0000-4000-8000-0000000000c2', 'Admin', 'a@example.com'),
  ('00000000-0000-4000-8000-0000000000c3', 'Admin two', 'a2@example.com');
insert into public.daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values
  ('20000000-0000-4000-8000-000000000001', 'D1', 10, 10, 10),
  ('20000000-0000-4000-8000-000000000002', 'D2', 10, 10, 10),
  ('20000000-0000-4000-8000-000000000003', 'D3', 10, 10, 10);
insert into public.daycare_tiers (daycare_id, kind, label, sort_order)
  select id, 'general', 'General', 0 from public.daycares where name in ('D1', 'D2', 'D3');
insert into public.role_grants (user_id, role, daycare_id) values
  ('00000000-0000-4000-8000-0000000000c1', 'parent', null),
  ('00000000-0000-4000-8000-0000000000c2', 'daycare_admin', '20000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-0000000000c2', 'daycare_admin', '20000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-0000000000c2', 'daycare_admin', '20000000-0000-4000-8000-000000000003'),
  ('00000000-0000-4000-8000-0000000000c3', 'daycare_admin', '20000000-0000-4000-8000-000000000003');
create schema t;
-- A new child for the parent, ranked at the given daycares: application, places.
create function t.family(p_daycares uuid[], out app uuid, out e1 uuid, out e2 uuid, out e3 uuid)
language plpgsql as $$
begin
  perform set_config('test.uid', '00000000-0000-4000-8000-0000000000c1', true);
  app := public.submit_application('Kid ' || gen_random_uuid(), (now() - interval '2 years')::date,
           (now() - interval '10 days')::date, '{}', '{}', p_daycares);
  select id into e1 from public.waitlist_entries where application_id = app and rank = 1;
  select id into e2 from public.waitlist_entries where application_id = app and rank = 2;
  select id into e3 from public.waitlist_entries where application_id = app and rank = 3;
  perform set_config('test.uid', '', true);
end $$;
create function t.offer(p_entry uuid) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform set_config('test.uid', '00000000-0000-4000-8000-0000000000c2', true);
  v := public.make_offer(p_entry);
  perform set_config('test.uid', '', true);
  return v;
end $$;
