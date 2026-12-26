-- Age-out notices (SPEC §4.2.7, persona review #8). Since 2026-12-25 a
-- place at a daycare that doesn't take the age group the child now needs is
-- kept and flagged on My family. This tells the family the first time, so
-- they needn't open the app to find out, and can decide whether to leave
-- that list.
--
-- Rule (the demo's notifyAgeOuts() in src/domain/waitlist.ts is the twin;
-- keep them in step): an active place whose daycare has no capacity for the
-- group the child needs now (app.age_group_needed, on Iqaluit's date) but
-- did for the group they needed when the place was added. A place at a
-- daycare that already didn't take that group was the family's own choice
-- ("Not offered" on the daycare's card), so it gets no notice. Once per
-- place; one notice per child per run; no names. The hourly expire-offers
-- Edge Function calls this after the other sweeps.
--
-- age_out_notice_at is internal: 00010's column grants list exactly what a
-- parent reads of waitlist_entries, and this column isn't on it.

alter table public.waitlist_entries add column age_out_notice_at timestamptz;

create function public.notify_age_outs()
returns int language plpgsql security definer set search_path = public, app as $$
declare
  v_children uuid[];
  v_child record;
  v_count int := 0;
begin
  with places as (
    select e.id,
           app.age_group_needed(c.dob, c.desired_start_date) as now_group,
           app.age_group(c.dob, greatest((e.date_added at time zone 'America/Iqaluit')::date, c.desired_start_date)) as then_group,
           d.capacity_infant, d.capacity_toddler, d.capacity_preschool
    from public.waitlist_entries e
    join public.children c on c.id = e.child_id
    join public.daycares d on d.id = e.daycare_id
    where e.status = 'active' and e.age_out_notice_at is null
  ), crossed as (
    update public.waitlist_entries w set age_out_notice_at = now()
    from places p
    where w.id = p.id
      and case p.now_group when 'infant' then p.capacity_infant when 'toddler' then p.capacity_toddler else p.capacity_preschool end = 0
      and case p.then_group when 'infant' then p.capacity_infant when 'toddler' then p.capacity_toddler else p.capacity_preschool end > 0
    returning w.child_id
  )
  select coalesce(array_agg(child_id), '{}') into v_children from crossed;

  for v_child in
    select x.child_id, count(*)::int as n, c.parent_user_id
    from unnest(v_children) as x(child_id)
    join public.children c on c.id = x.child_id
    group by x.child_id, c.parent_user_id
  loop
    perform app.notify(v_child.parent_user_id, 'age_out', case when v_child.n = 1
      then 'Your child has moved into an age group that a daycare on their list does not take. They keep their place on its waitlist, but it cannot offer them a spot at this age. Sign in for details, or to leave that list.'
      else format('Your child has moved into an age group that %s daycares on their list do not take. They keep their places on those waitlists, but those daycares cannot offer them a spot at this age. Sign in for details, or to leave those lists.', v_child.n)
    end);
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- The scheduled job only, never a signed-in user.
revoke execute on function public.notify_age_outs() from public, anon, authenticated;
grant execute on function public.notify_age_outs() to service_role;
