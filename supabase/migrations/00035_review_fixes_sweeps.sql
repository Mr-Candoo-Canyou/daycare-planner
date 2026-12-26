-- Fixes from an independent review of tonight's work (00032-00034).
--
-- 1. Deadlock between the fee sweep and an acceptance (00033). The sweep
--    locked a fee and then its places; accept_offer locked the offer, the
--    application and the places, and only then the fee. Reproduced on
--    PostgreSQL 16: "deadlock detected", and when the sweep was the victim
--    every fee change in that run rolled back. Now accept_offer locks the
--    fee right after the application, before any place, and the sweep takes
--    each fee in its own block with "skip locked", waits at most 500 ms for
--    any lock, and leaves a fee it can't get to the next hourly run. A
--    family's action never waits on, or fails because of, the sweep.
-- 2. Duplicate age-out notices when two runs overlap (00034): the UPDATE
--    only re-checked the row id after waiting for a lock. It now re-checks
--    the marker and the status too. Same 500 ms rule.
-- 3. The reminder sweep (00032) skips an offer being answered at that
--    moment ("skip locked") instead of waiting on it.
-- 4. accept_offer counts a fee year in hours (8760), as renew_holding_fee
--    and the engine do; '365 days' depends on the session's time zone.
--
-- Each function is otherwise unchanged from 00032/00033/00034.

-- ------------------------------------------------------- accept_offer

create or replace function public.accept_offer(p_offer uuid, p_retained uuid[] default '{}')
returns void language plpgsql security definer set search_path = public, app as $$
declare
  v_offer public.offers%rowtype;
  v_entry public.waitlist_entries%rowtype;
  v_sib public.waitlist_entries%rowtype;
  v_fee uuid;
  v_running boolean;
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
  -- The child's fee record next, before any place (00035): the fee sweep
  -- locks the fee and then places, so taking it here first means one waits
  -- for the other instead of deadlocking.
  select id, (status = 'paid' and term_end > now()) into v_fee, v_running
  from public.holding_fees
  where child_id = v_offer.child_id and status in ('paid', 'due')
  order by term_end desc
  limit 1
  for update;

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
  -- One record per child (00033): a year still running is reused at no
  -- charge; one that has ended (in its grace period, or not yet swept)
  -- starts a new paid year from now in place, so the sweep can't later
  -- lapse it and release the places kept here.
  if v_retained_count > 0 then
    if v_fee is null then
      insert into public.holding_fees (child_id, term_end)
      values (v_offer.child_id, now() + interval '8760 hours')
      returning id into v_fee;
    else
      if not v_running then
        update public.holding_fees
        set status = 'paid', term_start = now(), term_end = now() + interval '8760 hours', reminded_at = null
        where id = v_fee;
      end if;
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

-- --------------------------------------------- remind_expiring_offers

create or replace function public.remind_expiring_offers()
returns int language plpgsql security definer set search_path = public, app as $$
declare
  v_offer record;
  v_parent uuid;
  v_body text;
  v_count int := 0;
begin
  for v_offer in
    select o.id, o.waitlist_entry_id, o.child_id, o.expires_at from public.offers o
    where o.status = 'open' and o.reminded_at is null
      and o.expires_at > now()
      and o.expires_at <= now() + interval '24 hours'
      and o.created_at <= now() - interval '24 hours'
    order by o.expires_at
    -- An offer being answered right now is skipped (00035): it's reminded
    -- next hour if it's still open, and the family never waits on this.
    for update skip locked
  loop
    update public.offers set reminded_at = now() where id = v_offer.id;
    v_count := v_count + 1;
    select parent_user_id into v_parent from public.children where id = v_offer.child_id;
    v_body := format('Reminder: you have less than a day to answer your daycare offer. Sign in to respond by %s',
      app.offer_deadline_text(v_offer.expires_at));
    if app.missed_offers(v_offer.waitlist_entry_id) > 0 then
      v_body := v_body || ' An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist.';
    end if;
    perform app.notify(v_parent, 'offer_reminder', v_body);
  end loop;
  return v_count;
end $$;

-- ------------------------------------------------- sweep_holding_fees

create or replace function public.sweep_holding_fees()
returns int language plpgsql security definer set search_path = public, app as $$
declare
  v_id uuid;
  v_fee record;
  v_grace interval;
  v_kept int;
  v_parent uuid;
  v_entry record;
  v_count int := 0;
begin
  -- A family acting on its fee or places right now goes first (00035):
  -- this waits at most half a second for any lock, then leaves that fee to
  -- the next run. Each fee is its own step, so one can't undo the others.
  perform set_config('lock_timeout', '500ms', true);
  select make_interval(hours => 24 * grace_days) into v_grace from public.settings;
  for v_id in
    select h.id from public.holding_fees h
    where h.status in ('paid', 'due') and h.term_end - interval '720 hours' <= now()
    order by h.term_end
  loop
   begin
    select h.id, h.child_id, h.status, h.term_end, h.reminded_at into v_fee
    from public.holding_fees h
    where h.id = v_id and h.status in ('paid', 'due')
    for update skip locked;
    continue when not found;
    v_kept := app.fee_kept_count(v_fee.id);
    select parent_user_id into v_parent from public.children where id = v_fee.child_id;
    if now() >= v_fee.term_end + v_grace then
      update public.holding_fees set status = 'lapsed' where id = v_fee.id;
      for v_entry in
        select fe.entry_id from public.holding_fee_entries fe
        join public.waitlist_entries e on e.id = fe.entry_id
        where fe.holding_fee_id = v_fee.id and e.status = 'active'
      loop
        perform app.release_entry(v_entry.entry_id);
      end loop;
      perform app.audit('holdingFee.lapsed',
        format('Holding fee %s lapsed after its grace period; retained entries released', v_fee.id));
      if v_kept > 0 then
        perform app.notify(v_parent, 'fee_lapsed',
          'Your holding fee was not renewed, so your child is off the waitlists it kept. Their daycare spot stays as it is.');
      end if;
    elsif v_fee.status = 'paid' and now() >= v_fee.term_end then
      update public.holding_fees set status = 'due' where id = v_fee.id;
      if v_kept > 0 then
        perform app.notify(v_parent, 'fee_due', format(
          'Your holding fee year has ended. Renew it by %s or your child comes off the waitlists you chose to keep. Their daycare spot stays as it is.',
          app.offer_deadline_text(v_fee.term_end + v_grace)));
      end if;
    elsif v_fee.status = 'paid' and v_fee.reminded_at is null and v_kept > 0 then
      update public.holding_fees set reminded_at = now() where id = v_fee.id;
      perform app.notify(v_parent, 'fee_renewal', format(
        'Your holding fee is due for renewal. Renew it by %s to keep your child on the waitlists you chose to keep. Sign in to renew.',
        app.offer_deadline_text(v_fee.term_end)));
    else
      continue;
    end if;
    v_count := v_count + 1;
   exception when lock_not_available or deadlock_detected then
    null; -- this fee waits for the next run
   end;
  end loop;
  return v_count;
end $$;

-- --------------------------------------------------- notify_age_outs

create or replace function public.notify_age_outs()
returns int language plpgsql security definer set search_path = public, app as $$
declare
  v_children uuid[];
  v_child record;
  v_count int := 0;
begin
  -- As in the fee sweep: never make a family wait; retry next hour.
  perform set_config('lock_timeout', '500ms', true);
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
