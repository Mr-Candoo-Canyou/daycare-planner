-- The age-out sweep against a daycare admin's reorder at the same daycare,
-- the deadlock 00043 and 00044 closed for the expiry and fee sweeps (from
-- *Later*, 2026-12-26). The sweep's one UPDATE marks places across
-- daycares and waits up to 500 ms on any it can't get; move_entry rewrites
-- every place in a tier. If families held two other places briefly while
-- the sweep went through, the sweep held one of the admin's places and
-- waited on another past the admin's 1 s deadlock check, and the admin's
-- reorder failed with "deadlock detected" (reproduced on PostgreSQL 16, 3
-- runs of 3: R8 in supabase/tests/lock-races). Now the sweep first takes
-- the daycares of the places it is about to mark, "for no key update" in id
-- order, inside the same 500 ms limit (a run that can't get them returns 0
-- and the next one sends the notices). Otherwise unchanged from 00035.

create or replace function public.notify_age_outs()
returns integer language plpgsql security definer set search_path = public, app as $$
declare
  v_children uuid[];
  v_child record;
  v_count int := 0;
begin
  -- As in the fee sweep: never make a family wait; retry next hour.
  perform set_config('lock_timeout', '500ms', true);
  begin
  -- The daycares of the places about to be marked first (00046), as the
  -- expiry and fee sweeps and make_offer and move_entry do: an admin
  -- reordering there waits for this run before touching any place, instead
  -- of holding the tier while this waits on one of its places. Read without
  -- a lock, with the same test as the update below, which re-checks each place.
  perform 1 from public.daycares d
  where d.id in (
    select e.daycare_id
    from public.waitlist_entries e
    join public.children c on c.id = e.child_id
    join public.daycares x on x.id = e.daycare_id
    where e.status = 'active' and e.age_out_notice_at is null
      and case app.age_group_needed(c.dob, c.desired_start_date)
            when 'infant' then x.capacity_infant when 'toddler' then x.capacity_toddler else x.capacity_preschool end = 0
      and case app.age_group(c.dob, greatest((e.date_added at time zone 'America/Iqaluit')::date, c.desired_start_date))
            when 'infant' then x.capacity_infant when 'toddler' then x.capacity_toddler else x.capacity_preschool end > 0)
  order by d.id
  for no key update;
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
    -- Re-checked on the row as it is after any wait (00035), so two runs at
    -- once can't both mark, and notify, the same place.
    where w.id = p.id and w.status = 'active' and w.age_out_notice_at is null
      and case p.now_group when 'infant' then p.capacity_infant when 'toddler' then p.capacity_toddler else p.capacity_preschool end = 0
      and case p.then_group when 'infant' then p.capacity_infant when 'toddler' then p.capacity_toddler else p.capacity_preschool end > 0
    returning w.child_id
  )
  select coalesce(array_agg(child_id), '{}') into v_children from crossed;
  exception when lock_not_available or deadlock_detected then
    return 0;
  end;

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
