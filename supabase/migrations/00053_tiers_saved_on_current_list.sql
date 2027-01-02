-- Priority rules edited by two admins of one daycare at the same moment
-- (NIGHTLY.md *Later*, 2027-01-02).
--
-- set_daycare_tiers replaces the whole list with one the page built from
-- the list on the admin's screen. Two admins (or one admin on two devices)
-- who had the rules open each saved over the other: the later save put back
-- whatever the earlier one had changed, and neither was told. These rules
-- decide the order children are offered spots. Since 2027-01-02 one page
-- can't do this to itself; across pages it needed the server to check.
--
-- Now the save names the list it was built on: the ids of its tiers, in
-- order. Every save deletes the tiers and inserts new rows, so each save
-- gives them new ids, and a list built before someone else's save no longer
-- matches: the call is refused with 'priority rules changed' and changes
-- nothing. (Nothing else writes tiers in place: the only other writer adds a
-- new daycare's first tier. Anything that ever updates tier rows in place
-- must keep this check working, say by giving them new ids too.)
--
-- It returns the new ids, in order, so the page's Undo names the list it is
-- undoing: an Undo after someone else's change is refused the same way,
-- instead of taking their change back out with it.
--
-- The daycare row is locked first, "for no key update" (the top of the lock
-- order in 00042; it doesn't block families adding places or accepting), so
-- two saves at once take turns and the second sees the first's tiers.
--
-- The two-argument version is dropped: it let any caller save without
-- naming the list it was built on.

drop function public.set_daycare_tiers(uuid, jsonb);

create function public.set_daycare_tiers(p_daycare uuid, p_tiers jsonb, p_based_on uuid[])
returns uuid[] language plpgsql security definer set search_path = public, app as $$
declare
  v_tier jsonb;
  v_order int := 0;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  if not (app.has_grant('daycare_admin', p_daycare) or app.is_it_admin()) then
    raise exception 'only the daycare admin can edit priority rules';
  end if;
  if p_tiers is null or jsonb_typeof(p_tiers) <> 'array' or jsonb_array_length(p_tiers) < 1 then
    raise exception 'at least one tier is required';
  end if;
  perform 1 from public.daycares where id = p_daycare for no key update;
  if (select coalesce(array_agg(id order by sort_order), '{}') from public.daycare_tiers where daycare_id = p_daycare)
       is distinct from coalesce(p_based_on, '{}') then
    raise exception 'priority rules changed since this list was loaded';
  end if;
  delete from public.daycare_tiers where daycare_id = p_daycare;
  for v_tier in select * from jsonb_array_elements(p_tiers) loop
    insert into public.daycare_tiers (daycare_id, kind, label, description, sort_order)
    values (
      p_daycare,
      (v_tier->>'kind')::app.tier_kind,
      v_tier->>'label',
      coalesce(v_tier->>'description', ''),
      v_order
    )
    returning id into v_id;
    v_ids := v_ids || v_id;
    v_order := v_order + 1;
  end loop;
  perform app.audit('policy.updated', format('Priority tiers replaced at daycare %s (%s tiers)', p_daycare, v_order));
  return v_ids;
end $$;

revoke execute on function public.set_daycare_tiers(uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.set_daycare_tiers(uuid, jsonb, uuid[]) to authenticated;
