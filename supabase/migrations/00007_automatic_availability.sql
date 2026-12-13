-- Availability is derived, never set (Will, 2026-12-11; SPEC §4.1).
--
-- Every daycare always accepts applications: a full daycare takes them onto
-- its waitlist. Each age group's status follows its open spots:
--   not_offered  the group's licensed capacity is 0
--   open         open spots > children actively waiting in that group
--   waitlist     otherwise
-- open spots = capacity − children enrolled in the group − open offers to
-- children in the group. A child's group is the one they need a spot in
-- (§4.2.7): their age group on their desired start date, or today (in
-- Iqaluit) once that date has passed.
--
-- Mirrors groupCounts() / groupStatus() in src/domain/waitlist.ts.

-- ------------------------------------------- 1. no manual availability

-- submit_application without the "closed to applications" check.
create or replace function public.submit_application(
  p_name text, p_dob date, p_desired_start date,
  p_criteria jsonb, p_form_data jsonb, p_ranked_daycares uuid[]
) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  v_child uuid; v_app uuid; v_daycare uuid; v_rank int := 0; v_version int;
begin
  if app.uid() is null then raise exception 'not signed in'; end if;
  if array_length(p_ranked_daycares, 1) is null then
    raise exception 'rank at least one daycare';
  end if;

  select coalesce(max(version), 1) into v_version from public.form_schemas;

  insert into public.children (
    parent_user_id, name, dob, desired_start_date,
    criteria_sibling, criteria_indigenous, criteria_staff_child, criteria_neighbourhood,
    form_data, form_schema_version
  ) values (
    app.uid(), p_name, p_dob, p_desired_start,
    coalesce((p_criteria->>'sibling')::boolean, false),
    coalesce((p_criteria->>'indigenous')::boolean, false),
    coalesce((p_criteria->>'staffChild')::boolean, false),
    coalesce((p_criteria->>'neighbourhood')::boolean, false),
    coalesce(p_form_data, '{}'), v_version
  ) returning id into v_child;

  insert into public.applications (child_id) values (v_child) returning id into v_app;

  foreach v_daycare in array p_ranked_daycares loop
    v_rank := v_rank + 1;
    insert into public.waitlist_entries (application_id, child_id, daycare_id, rank)
    values (v_app, v_child, v_daycare, v_rank);
  end loop;

  -- Audit details carry IDs, never child names (IT admins read this log
  -- but hold no child-level access, SPEC §3); notification bodies go over
  -- SMS/lock screens, so no names there either.
  perform app.audit('application.submitted',
    format('Child %s: applied to %s daycare(s)', v_child, v_rank));
  perform app.notify(app.uid(), 'application',
    format('Application received — you are on %s waitlist(s). No fee applies.', v_rank));
  return v_app;
end $$;

alter table public.daycares drop column availability;
drop type app.availability;

-- ------------------------------------------- 2. derived, per age group

-- The platform's "today": the date in Iqaluit (§4.2.3 runs the clock in
-- America/Iqaluit), whatever the server's time zone. Engine twin:
-- iqaluitDate() in waitlist.ts.
create function app.today() returns date
language sql stable as $$
  select (now() at time zone 'America/Iqaluit')::date
$$;

-- The age group a child needs a spot in (§4.2.7).
create function app.age_group_needed(p_dob date, p_desired_start date)
returns app.age_group language sql stable as $$
  select app.age_group(p_dob, greatest(app.today(), p_desired_start))
$$;

-- Exact per-group counts for one daycare. Internal only: the counts leave
-- the database solely as statuses (directory_availability below), so no
-- client role may call this. It runs with its caller's rights, so even if
-- a blanket grant ever reached it, RLS would hide the rows it counts.
create function app.group_counts(p_daycare uuid)
returns table (grp app.age_group, capacity int, open_spots int, waiting int)
language sql stable set search_path = public, app as $$
  with groups as (
    select g.grp, g.capacity
    from public.daycares d
    cross join lateral (values
      ('infant'::app.age_group, d.capacity_infant),
      ('toddler'::app.age_group, d.capacity_toddler),
      ('preschool'::app.age_group, d.capacity_preschool)
    ) as g(grp, capacity)
    where d.id = p_daycare
  ),
  taken as (
    -- children enrolled here + children holding an open offer from here
    select app.age_group_needed(c.dob, c.desired_start_date) as grp, count(*) as n
    from (
      select en.child_id from public.enrolments en
      where en.daycare_id = p_daycare and en.status = 'active'
      union all
      select o.child_id from public.offers o
      where o.daycare_id = p_daycare and o.status = 'open'
    ) t
    join public.children c on c.id = t.child_id
    group by 1
  ),
  waiting as (
    -- the children an offer could still go to (same skips as nextEligible)
    select app.age_group_needed(c.dob, c.desired_start_date) as grp, count(*) as n
    from public.waitlist_entries e
    join public.children c on c.id = e.child_id
    where e.daycare_id = p_daycare and e.status = 'active'
      and not exists (
        select 1 from public.offers o
        where o.waitlist_entry_id = e.id and o.status = 'open')
      and not exists (
        select 1 from public.enrolments en
        where en.child_id = e.child_id and en.daycare_id = p_daycare and en.status = 'active')
    group by 1
  )
  select g.grp, g.capacity,
    greatest(0, g.capacity - coalesce(t.n, 0))::int,
    coalesce(w.n, 0)::int
  from groups g
  left join taken t on t.grp = g.grp
  left join waiting w on w.grp = g.grp
  order by g.grp
$$;

revoke execute on function app.group_counts(uuid) from public, anon, authenticated;

create function app.group_status(p_capacity int, p_open_spots int, p_waiting int)
returns text language sql immutable as $$
  select case
    when p_capacity = 0 then 'not_offered'
    when p_open_spots > p_waiting then 'open'
    else 'waitlist'
  end
$$;

-- ------------------------------------------------- 3. public surface

-- The directory is browsable without an account (§4.1), but anon reads no
-- child, enrolment, entry or offer rows. These definer functions are its
-- only view onto them. directory_stats() exposed exact enrolment counts per
-- age group, which with public capacity gave away exact open spots; it is
-- replaced by statuses only, plus the list size the page already showed.

drop function public.directory_stats();

create function public.directory_availability()
returns table (daycare_id uuid, infant text, toddler text, preschool text)
language sql stable security definer set search_path = public, app as $$
  select d.id,
    max(app.group_status(gc.capacity, gc.open_spots, gc.waiting)) filter (where gc.grp = 'infant'),
    max(app.group_status(gc.capacity, gc.open_spots, gc.waiting)) filter (where gc.grp = 'toddler'),
    max(app.group_status(gc.capacity, gc.open_spots, gc.waiting)) filter (where gc.grp = 'preschool')
  from public.daycares d
  cross join lateral app.group_counts(d.id) gc
  group by d.id
$$;

-- Waitlist length per daycare (exact today; persona review #9 bands it).
create function public.directory_waitlist_sizes()
returns table (daycare_id uuid, waitlist bigint)
language sql stable security definer set search_path = public, app as $$
  select d.id,
    (select count(*) from public.waitlist_entries e
      where e.daycare_id = d.id and e.status = 'active')
  from public.daycares d
$$;
