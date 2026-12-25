-- My family's "open spots" in the child's own age group (UX-5).
--
-- application_positions() gave each place the daycare's open spots over all
-- age groups, so a parent waiting for an infant spot was shown toddler and
-- preschool spots too, and My family added them up as "open spots across
-- those daycares". Now open_spots is the open spots at that daycare in the
-- group the child needs (app.age_group_needed: their group on the desired
-- start date, or today once that's passed, §4.2.7), from the same
-- app.group_counts() that drives availability.
--
-- What a parent learns stays within SPEC §4.2.2 (available spots at the
-- daycares they applied to), for one group instead of the total. The public
-- still sees statuses only, and app.group_counts() stays internal.
--
-- Mirrors getFamily in src/backend/local.ts (openSpotsByGroup at
-- ageGroupNeeded). create or replace keeps the signature and grants.

create or replace function public.application_positions(p_application uuid)
returns table (
  daycare_id uuid, rank int, entry_id uuid,
  list_position bigint, total_active bigint, open_spots bigint
)
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not exists (
    select 1 from public.applications a
    join public.children c on c.id = a.child_id
    where a.id = p_application and c.parent_user_id = app.uid()
  ) then
    raise exception 'not your application';
  end if;

  return query
  select e.daycare_id, e.rank, e.id,
    (select o.list_position from app.ordered_entries(e.daycare_id) o where o.entry_id = e.id),
    (select count(*) from public.waitlist_entries x
      where x.daycare_id = e.daycare_id and x.status = 'active'),
    coalesce((select gc.open_spots::bigint from app.group_counts(e.daycare_id) gc
      where gc.grp = app.age_group_needed(c.dob, c.desired_start_date)), 0)
  from public.waitlist_entries e
  join public.children c on c.id = e.child_id
  where e.application_id = p_application and e.status = 'active'
  order by e.rank;
end $$;
