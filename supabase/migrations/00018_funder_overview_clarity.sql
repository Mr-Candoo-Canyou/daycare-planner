-- The funder dashboard's headline numbers (UX-11).
--
-- funder_overview() adds:
--   childrenWaiting  children on at least one waitlist, each counted once
--                    however many lists they're on, small-cell suppressed
--                    like every other count here ("<5").
--   asOf             when the figures were read, for grant reports.
-- Everything else is unchanged. Mirrors funderAggregates() in
-- src/domain/waitlist.ts.

create or replace function public.funder_overview()
returns jsonb language plpgsql stable security definer set search_path = public, app as $$
begin
  if not (app.is_funder() or app.is_it_admin()) then
    raise exception 'funder role required';
  end if;
  return jsonb_build_object(
    'totalCapacity', (select coalesce(sum(capacity_infant + capacity_toddler + capacity_preschool), 0) from public.daycares),
    'totalEnrolled', (select count(*) from public.enrolments where status = 'active'),
    'perDaycare', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'daycareId', d.id, 'name', d.name,
        'capacity', d.capacity_infant + d.capacity_toddler + d.capacity_preschool,
        'enrolled', (select count(*) from public.enrolments en where en.daycare_id = d.id and en.status = 'active'),
        'waitlist', app.suppress_small((select count(*) from public.waitlist_entries e where e.daycare_id = d.id and e.status = 'active'))
      ) order by d.name), '[]') from public.daycares d
    ),
    'waitlistByAgeGroup', (
      select jsonb_object_agg(g, app.suppress_small(n)) from (
        select app.age_group(c.dob) as g, count(distinct c.id) as n
        from public.children c
        where exists (select 1 from public.waitlist_entries e where e.child_id = c.id and e.status = 'active')
        group by 1
      ) x
    ),
    'indigenousEnrolledDisclosed', app.suppress_small((
      select count(distinct c.id) from public.children c
      join public.enrolments en on en.child_id = c.id and en.status = 'active'
      where c.criteria_indigenous
    )),
    'childrenWaiting', app.suppress_small((
      select count(distinct e.child_id) from public.waitlist_entries e where e.status = 'active'
    )),
    'asOf', now()
  );
end $$;
