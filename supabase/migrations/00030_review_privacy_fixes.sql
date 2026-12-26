-- Privacy fixes from an independent review (2026-12-25).
--
-- 1. The funder's "children waiting" total (00018) could undo the "<5" on
--    the waitlist-by-age-group rows: every waiting child is in exactly one
--    group, so with one group suppressed, total − the others = its count.
--    app.waiting_total_shown() returns the total only when each suppressed
--    group could still be anything from 1 to 4 (with k suppressed groups
--    summing to S: k + 3 ≤ S ≤ 4k − 3), else null ("not shown"). Totals under
--    5 are "<5" as before. Engine twin: childrenWaitingShown().
-- 2. Re-applying (00015) updates the child's row in place, and
--    app.daycare_knows_child() let every daycare that ever had the child on a
--    list read it, so daycares from the earlier, closed application could
--    read the family's new answers. Now a daycare knows the child through a
--    place on the child's latest application, or an enrolment. For a child
--    with one application nothing changes (how long daycares keep access
--    after a family leaves is still Will's retention question).
-- 3. grant_role() let an IT administrator grant themselves a daycare role,
--    and with it the child records SPEC §3 keeps from IT. Nobody can grant
--    themselves a role now; another IT administrator has to, and it's
--    audited under their name. Engine twin: grantRole().

create function app.waiting_total_shown(p_infant bigint, p_toddler bigint, p_preschool bigint, p_total bigint)
returns text language sql immutable as $$
  select case
    when p_total < 5 then app.suppress_small(p_total)
    else (
      select case when k = 0 or (s >= k + 3 and s <= 4 * k - 3) then p_total::text end
      from (
        select count(*) as k, coalesce(sum(n), 0) as s
        from unnest(array[p_infant, p_toddler, p_preschool]) as n
        where n between 1 and 4
      ) x
    )
  end
$$;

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
    'childrenWaiting', (
      select app.waiting_total_shown(
        count(*) filter (where g = 'infant'), count(*) filter (where g = 'toddler'),
        count(*) filter (where g = 'preschool'), count(*))
      from (
        select app.age_group(c.dob) as g from public.children c
        where exists (select 1 from public.waitlist_entries e where e.child_id = c.id and e.status = 'active')
      ) w
    ),
    'asOf', now()
  );
end $$;

create or replace function app.daycare_knows_child(p_child uuid) returns boolean
language sql stable security definer set search_path = public, app as $$
  select exists (
    select 1 from public.waitlist_entries e
    where e.child_id = p_child and app.works_at(e.daycare_id)
      and e.application_id = (
        select a.id from public.applications a
        where a.child_id = p_child
        order by a.submitted_at desc, a.id desc
        limit 1
      )
  ) or exists (
    select 1 from public.enrolments en
    where en.child_id = p_child and app.works_at(en.daycare_id)
  )
$$;

create or replace function public.grant_role(p_user uuid, p_role app.role, p_daycare uuid default null)
returns void language plpgsql security definer set search_path = public, app as $$
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if p_user = app.uid() then raise exception 'you can’t grant yourself a role: ask another IT administrator'; end if;
  perform app.check_grant_scope(p_role, p_daycare);
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'no such user'; end if;
  if exists (
    select 1 from public.role_grants
    where user_id = p_user and role = p_role and daycare_id is not distinct from p_daycare
  ) then
    raise exception 'already has that role';
  end if;
  insert into public.role_grants (user_id, role, daycare_id) values (p_user, p_role, p_daycare);
  perform app.audit('role.granted',
    format('User %s: %s%s', p_user, p_role, coalesce(' at daycare ' || p_daycare, '')));
end $$;
