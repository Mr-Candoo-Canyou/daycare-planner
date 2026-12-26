-- Race fixes from an independent review (2026-12-25). The demo engine runs
-- one call at a time, so these only matter in production.
--
-- 1. reapply (00015): two calls at once for the same child (a double tap, or
--    a retry on a slow connection) could both pass "no open application"
--    and create two, putting the child twice on the same lists. It now locks
--    the child's row first; a unique index backs it up.
-- 2. accept_offer (00002): a re-rank adding a daycare while the parent
--    accepted elsewhere could commit after the acceptance had read the other
--    places, leaving the child on the new list. accept_offer now also locks
--    the application, which re-rank already locks, so they take turns.
-- 3. revoke_role (00019): two IT administrators each removing a different
--    third one at the same moment could both count three and leave one. The
--    count now runs with the IT rows locked.
-- Otherwise the three functions are unchanged.

create unique index applications_one_open_per_child on public.applications (child_id)
  where status <> 'withdrawn';

create or replace function public.reapply(
  p_child uuid, p_desired_start date, p_criteria jsonb, p_form_data jsonb, p_ranked_daycares uuid[]
) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  v_app uuid; v_daycare uuid; v_rank int := 0; v_version int; v_n int;
begin
  if not app.is_parent_of(p_child) then raise exception 'not your child'; end if;
  -- One at a time per child (00031): a double tap or a retry waits here, then
  -- finds the first call's application and is refused below.
  perform 1 from public.children where id = p_child for update;
  if exists (select 1 from public.applications where child_id = p_child and status <> 'withdrawn') then
    raise exception 'already has an open application';
  end if;
  if exists (select 1 from public.enrolments where child_id = p_child and status = 'active') then
    raise exception 'already enrolled';
  end if;
  v_n := coalesce(array_length(p_ranked_daycares, 1), 0);
  if v_n = 0 then raise exception 'rank at least one daycare'; end if;
  if (select count(distinct d) from unnest(p_ranked_daycares) d) <> v_n then
    raise exception 'rank each daycare once';
  end if;
  if exists (
    select 1 from public.waitlist_entries e
    where e.child_id = p_child and e.status = 'ineligible' and e.daycare_id = any(p_ranked_daycares)
  ) then
    raise exception 'that daycare marked this child ineligible';
  end if;

  select coalesce(max(version), 1) into v_version from public.form_schemas;
  update public.children set
    desired_start_date = p_desired_start,
    criteria_sibling = coalesce((p_criteria->>'sibling')::boolean, false),
    criteria_indigenous = coalesce((p_criteria->>'indigenous')::boolean, false),
    criteria_staff_child = coalesce((p_criteria->>'staffChild')::boolean, false),
    criteria_neighbourhood = coalesce((p_criteria->>'neighbourhood')::boolean, false),
    form_data = coalesce(p_form_data, '{}'),
    form_schema_version = v_version
  where id = p_child;

  insert into public.applications (child_id) values (p_child) returning id into v_app;
  foreach v_daycare in array p_ranked_daycares loop
    v_rank := v_rank + 1;
    insert into public.waitlist_entries (application_id, child_id, daycare_id, rank)
    values (v_app, p_child, v_daycare, v_rank);
  end loop;

  -- IDs only in the audit; no names in notification bodies (they go by SMS).
  perform app.audit('application.submitted', format('Child %s: applied again to %s daycare(s)', p_child, v_rank));
  perform app.notify(app.uid(), 'application',
    format('Application received — you are on %s waitlist(s). No fee applies.', v_rank));
  return v_app;
end $$;

create or replace function public.accept_offer(p_offer uuid, p_retained uuid[] default '{}')
returns void language plpgsql security definer set search_path = public, app as $$
declare
  v_offer public.offers%rowtype;
  v_entry public.waitlist_entries%rowtype;
  v_sib public.waitlist_entries%rowtype;
  v_fee uuid;
  v_retained_count int := 0;
  v_daycare_name text;
begin
  select * into v_offer from public.offers where id = p_offer for update;
  if not found or v_offer.status <> 'open' then raise exception 'offer not open'; end if;
  if v_offer.expires_at < now() then raise exception 'offer expired'; end if;
  if not app.is_parent_of(v_offer.child_id) then raise exception 'not your offer'; end if;

  select * into v_entry from public.waitlist_entries where id = v_offer.waitlist_entry_id;
  -- Wait for a re-rank of this application in flight (00031): the cascade
  -- below must see every place it adds. Lock order: offer, then application.
  perform 1 from public.applications where id = v_entry.application_id for update;

  update public.offers set status = 'accepted' where id = p_offer;

  -- Seamless transition (§4.2.4): end any current enrolment first.
  update public.enrolments set status = 'ended'
  where child_id = v_offer.child_id and status = 'active';
  insert into public.enrolments (child_id, daycare_id)
  values (v_offer.child_id, v_offer.daycare_id);

  update public.waitlist_entries set status = 'released' where id = v_entry.id;

  -- Cascade over the application's other entries (§4.2.3, §4.2.5).
  for v_sib in
    select * from public.waitlist_entries
    where application_id = v_entry.application_id
      and id <> v_entry.id and status = 'active'
  loop
    if v_sib.rank > v_entry.rank then
      perform app.release_entry(v_sib.id);          -- ranked below: always released
    elsif v_sib.id = any(p_retained) then
      v_retained_count := v_retained_count + 1;     -- ranked above + chosen: kept
    else
      perform app.release_entry(v_sib.id);          -- ranked above, not chosen
    end if;
  end loop;

  -- Holding fee: one per child per year covering all retained lists (§4.2.4).
  if v_retained_count > 0 then
    select id into v_fee from public.holding_fees
    where child_id = v_offer.child_id and status = 'paid' and term_end > now()
    limit 1;
    if v_fee is null then
      insert into public.holding_fees (child_id, term_end)
      values (v_offer.child_id, now() + interval '365 days')
      returning id into v_fee;
    else
      delete from public.holding_fee_entries where holding_fee_id = v_fee;
    end if;
    insert into public.holding_fee_entries (holding_fee_id, entry_id)
    select v_fee, e.id from public.waitlist_entries e
    where e.id = any(p_retained)
      and e.application_id = v_entry.application_id
      and e.rank < v_entry.rank and e.status = 'active';
  end if;

  update public.applications set status = 'enrolled' where id = v_entry.application_id;

  select name into v_daycare_name from public.daycares where id = v_offer.daycare_id;
  perform app.audit('offer.accepted', format('Child %s enrolled at %s', v_offer.child_id, v_daycare_name));
  perform app.notify(app.uid(), 'enrolment', 'Enrolment confirmed — sign in for details.');
end $$;

create or replace function public.revoke_role(p_user uuid, p_role app.role, p_daycare uuid default null)
returns void language plpgsql security definer set search_path = public, app as $$
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  perform app.check_grant_scope(p_role, p_daycare);
  if p_role = 'it_admin' and p_user = app.uid() then
    raise exception 'you can’t remove your own IT administrator role';
  end if;
  if p_role = 'it_admin' then
    -- Count with the IT rows locked (00031), so two removals at once can't
    -- both see three administrators and leave one.
    perform 1 from public.role_grants where role = 'it_admin' for update;
  end if;
  if p_role = 'it_admin' and (select count(distinct user_id) from public.role_grants where role = 'it_admin') <= 2 then
    raise exception 'at least two IT administrators are required';
  end if;
  delete from public.role_grants
  where user_id = p_user and role = p_role and daycare_id is not distinct from p_daycare;
  if not found then raise exception 'no such role'; end if;
  perform app.audit('role.revoked',
    format('User %s: %s%s', p_user, p_role, coalesce(' at daycare ' || p_daycare, '')));
end $$;
