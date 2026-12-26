-- One lock order for everything that changes a child's places (the lock
-- audit from NIGHTLY.md's *Later*, 2026-12-26).
--
-- 00039 and 00040 made every path lock a place's open offer before the
-- place. But the application was still locked at different points: first
-- by re-ranking, after the offer by accepting, and last (if at all) by
-- leaving lists, declining, marking ineligible and the expiry sweep, which
-- reach it through app.close_if_no_lists_left(). The holding fee was locked
-- before the offer by "Stop the holding fee" and after it by accepting. All
-- eight of these deadlocked on PostgreSQL 16 (see NIGHTLY.md), one call
-- failing with "deadlock detected":
--   1. accepting two offers for one child at once (two tabs)
--   2. accepting an offer while leaving every list
--   3. leaving every list while re-ranking
--   4. stopping the holding fee while accepting an offer at a kept place
--   5. a daycare marking a child's only list ineligible while the family
--      re-ranks
--   6. declining the only list's offer while re-ranking
--   7. the hourly expiry (a second miss on the only list) while the family
--      re-ranks; the expiry failing also stopped that hour's other sweeps
--   8. two admins of one daycare reordering the same tier at once
--
-- The order now, everywhere:
--   the daycare (only for calls that rewrite several of its places:
--   reordering, and an offer, which clears pass-over flags)
--   → the child's application → the child's holding fee → a place's open
--   offer → the place.
-- A call may skip a level but never goes back up. Each function reads what
-- it needs to find those rows without locking, checks the caller may act,
-- then takes the locks in that order and re-checks the state it acts on.
-- The daycare row is taken "for no key update", which doesn't block the
-- key-share locks that adding a place, an offer or an enrolment takes on
-- it, so families applying or accepting never wait on a reorder.
--
-- The expiry sweep now yields to families like the fee and age-out sweeps
-- (00035): each offer is its own step, waits at most half a second for any
-- lock, and an offer it can't get to stays open for the next run.
--
-- What changes besides the locks: a caller who may not act on an offer,
-- fee or place is now told so before anything about its state (a parent
-- answering someone else's closed offer gets "not your offer", not "offer
-- not open"). Otherwise each function is unchanged from its last version
-- (accept_offer 00035, decline_offer 00008, withdraw_application 00002,
-- lapse_holding_fee 00033, mark_ineligible 00039, make_offer 00032,
-- move_entry 00002, expire_offers 00008).

-- ------------------------------------------------------- accept_offer

create or replace function public.accept_offer(p_offer uuid, p_retained uuid[] default '{}')
returns void language plpgsql security definer set search_path = public, app as $$
declare
  v_offer public.offers%rowtype;
  v_entry public.waitlist_entries%rowtype;
  v_sib public.waitlist_entries%rowtype;
  v_app uuid;
  v_fee uuid;
  v_running boolean;
  v_retained_count int := 0;
  v_daycare_name text;
begin
  select * into v_offer from public.offers where id = p_offer;
  if not found then raise exception 'offer not open'; end if;
  if not app.is_parent_of(v_offer.child_id) then raise exception 'not your offer'; end if;
  select application_id into v_app from public.waitlist_entries where id = v_offer.waitlist_entry_id;

  -- Lock order (00042): application, fee, offer, place. Taking the
  -- application first also waits for a re-rank in flight (00031), so the
  -- cascade below sees every place it adds.
  perform 1 from public.applications where id = v_app for update;
  -- The fee before any place (00035): the fee sweep locks a fee and then
  -- its places.
  select id, (status = 'paid' and term_end > now()) into v_fee, v_running
  from public.holding_fees
  where child_id = v_offer.child_id and status in ('paid', 'due')
  order by term_end desc
  limit 1
  for update;
  select * into v_offer from public.offers where id = p_offer for update;
  if v_offer.status <> 'open' then raise exception 'offer not open'; end if;
  if v_offer.expires_at < now() then raise exception 'offer expired'; end if;

  select * into v_entry from public.waitlist_entries where id = v_offer.waitlist_entry_id;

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

-- ------------------------------------------------------ decline_offer

create or replace function public.decline_offer(p_offer uuid)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_offer public.offers%rowtype; v_app uuid;
begin
  select * into v_offer from public.offers where id = p_offer;
  if not found then raise exception 'offer not open'; end if;
  if not app.is_parent_of(v_offer.child_id) then raise exception 'not your offer'; end if;
  select application_id into v_app from public.waitlist_entries where id = v_offer.waitlist_entry_id;
  -- Lock order (00042): application, offer, place.
  perform 1 from public.applications where id = v_app for update;
  select * into v_offer from public.offers where id = p_offer for update;
  if v_offer.status <> 'open' then raise exception 'offer not open'; end if;
  update public.offers set status = 'declined' where id = p_offer;
  -- Off this daycare's list, like leaving it; other lists are untouched.
  perform app.release_entry(v_offer.waitlist_entry_id);
  perform app.close_if_no_lists_left(v_app);
  perform app.audit('offer.declined',
    format('Offer %s declined; entry %s released', p_offer, v_offer.waitlist_entry_id));
end $$;

-- ----------------------------------------------- withdraw_application

create or replace function public.withdraw_application(p_application uuid, p_daycares uuid[] default null)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_entry record; v_child uuid;
begin
  select a.child_id into v_child from public.applications a where a.id = p_application;
  if v_child is null or not app.is_parent_of(v_child) then
    raise exception 'not your application';
  end if;
  -- Lock order (00042): the application before any offer or place.
  perform 1 from public.applications where id = p_application for update;
  for v_entry in
    select id from public.waitlist_entries
    where application_id = p_application and status = 'active'
      and (p_daycares is null or daycare_id = any(p_daycares))
  loop
    perform app.release_entry(v_entry.id);
  end loop;
  if not exists (
    select 1 from public.waitlist_entries
    where application_id = p_application and status = 'active'
  ) and not exists (
    select 1 from public.enrolments where child_id = v_child and status = 'active'
  ) then
    update public.applications set status = 'withdrawn' where id = p_application;
  end if;
  perform app.audit('application.withdrawn',
    format('Application %s: withdrew from %s', p_application,
      case when p_daycares is null then 'all waitlists' else 'selected waitlists' end));
end $$;

-- -------------------------------------------------- lapse_holding_fee

create or replace function public.lapse_holding_fee(p_fee uuid)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_child uuid; v_entry record;
begin
  select child_id into v_child from public.holding_fees where id = p_fee;
  if v_child is null then raise exception 'no active holding fee'; end if;
  if not (app.is_parent_of(v_child) or app.uid() is null) then
    raise exception 'not your holding fee';
  end if;
  -- Lock order (00042): the child's open application (at most one, 00031),
  -- then the fee, then the places it keeps.
  perform 1 from public.applications where child_id = v_child and status <> 'withdrawn' for update;
  select child_id into v_child from public.holding_fees
  where id = p_fee and status in ('paid', 'due') for update;
  if v_child is null then raise exception 'no active holding fee'; end if;
  update public.holding_fees set status = 'lapsed' where id = p_fee;
  for v_entry in
    select entry_id from public.holding_fee_entries where holding_fee_id = p_fee
  loop
    perform app.release_entry(v_entry.entry_id);
  end loop;
  perform app.audit('holdingFee.lapsed', format('Holding fee %s lapsed; retained entries released', p_fee));
end $$;

-- ---------------------------------------------------- mark_ineligible

create or replace function public.mark_ineligible(p_entry uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_entry public.waitlist_entries%rowtype; v_daycare uuid; v_app uuid;
begin
  select daycare_id, application_id into v_daycare, v_app from public.waitlist_entries where id = p_entry;
  if not found then raise exception 'no such entry'; end if;
  -- The grant check comes first, so nobody else learns a place's status.
  if not app.has_grant('daycare_admin', v_daycare) then
    raise exception 'only the daycare admin can mark ineligible';
  end if;
  -- Lock order (00042): the child's application, then the place's open
  -- offer (00039), then the place. A family answering that offer, leaving
  -- or re-ranking at this moment then finishes first.
  perform 1 from public.applications where id = v_app for update;
  perform 1 from public.offers where waitlist_entry_id = p_entry and status = 'open' for update;
  select * into v_entry from public.waitlist_entries where id = p_entry for update;
  if v_entry.status <> 'active' then raise exception 'entry not active'; end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'a reason is required (audited)'; -- §4.3
  end if;
  update public.waitlist_entries
  set status = 'ineligible', ineligible_reason = p_reason where id = p_entry;
  update public.offers set status = 'superseded'
  where waitlist_entry_id = p_entry and status = 'open';
  perform app.close_if_no_lists_left(v_entry.application_id);
  perform app.audit('entry.ineligible', format('Entry %s marked ineligible: %s', p_entry, p_reason));
end $$;

-- --------------------------------------------------------- make_offer

create or replace function public.make_offer(p_entry uuid)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_entry public.waitlist_entries%rowtype;
  v_offer uuid; v_window int; v_expires timestamptz;
  v_parent uuid; v_daycare_name text; v_body text; v_group app.age_group;
  v_daycare uuid;
begin
  select daycare_id into v_daycare from public.waitlist_entries where id = p_entry;
  if not found then raise exception 'entry not active'; end if;
  if not app.has_grant('daycare_admin', v_daycare) then
    raise exception 'only the daycare admin can make offers';
  end if;
  -- One offer or reorder at a time per daycare (00042): an offer clears
  -- pass-over flags on other places, a reorder rewrites the tier's order.
  perform 1 from public.daycares where id = v_daycare for no key update;
  select * into v_entry from public.waitlist_entries where id = p_entry for update;
  if v_entry.status <> 'active' then raise exception 'entry not active'; end if;
  -- §4.2.3: expiry computed here, server-side, from the configured window.
  select offer_window_days into v_window from public.settings;
  v_expires := now() + make_interval(days => v_window);
  insert into public.offers (waitlist_entry_id, child_id, daycare_id, expires_at)
  values (p_entry, v_entry.child_id, v_entry.daycare_id, v_expires)
  returning id into v_offer;

  -- The next offer in this child's age group refills any spot a passed-over
  -- child of that group missed, so they're back in their usual place.
  select app.age_group_needed(c.dob, c.desired_start_date), c.parent_user_id
    into v_group, v_parent
    from public.children c where c.id = v_entry.child_id;
  update public.waitlist_entries e set skip_next_offer = false
  from public.children c
  where c.id = e.child_id
    and e.daycare_id = v_entry.daycare_id and e.skip_next_offer
    and app.age_group_needed(c.dob, c.desired_start_date) = v_group;

  select name into v_daycare_name from public.daycares where id = v_entry.daycare_id;
  perform app.audit('offer.created',
    format('Offer created for child %s at %s', v_entry.child_id, v_daycare_name));
  v_body := format('You have a daycare offer waiting. Sign in to respond by %s',
    app.offer_deadline_text(v_expires));
  if app.missed_offers(p_entry) > 0 then
    v_body := v_body || ' An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist.';
  end if;
  perform app.notify(v_parent, 'offer', v_body);
  return v_offer;
end $$;

-- --------------------------------------------------------- move_entry

create or replace function public.move_entry(p_entry uuid, p_direction int)
returns void language plpgsql security definer set search_path = public, app as $$
declare
  v_entry public.waitlist_entries%rowtype;
  v_tier int; v_pos int; v_swap uuid; v_a int; v_b int;
  v_daycare uuid;
begin
  if p_direction not in (-1, 1) then raise exception 'direction must be -1 or 1'; end if;
  select daycare_id into v_daycare from public.waitlist_entries where id = p_entry;
  if not found then raise exception 'entry not active'; end if;
  if not app.has_grant('daycare_admin', v_daycare) then
    raise exception 'only the daycare admin can reorder';
  end if;
  -- One reorder or offer at a time per daycare (00042): two admins
  -- reordering the same tier at once each rewrote the other's rows.
  perform 1 from public.daycares where id = v_daycare for no key update;
  select * into v_entry from public.waitlist_entries where id = p_entry for update;
  if v_entry.status <> 'active' then raise exception 'entry not active'; end if;
  v_tier := app.tier_index(v_entry.daycare_id, v_entry.child_id);

  -- Materialize manual order for the whole tier from the current ordering.
  with tier_entries as (
    select o.entry_id,
      row_number() over (order by o.list_position) - 1 as pos
    from app.ordered_entries(v_entry.daycare_id) o
    join public.waitlist_entries e on e.id = o.entry_id
    where app.tier_index(e.daycare_id, e.child_id) = v_tier
  )
  update public.waitlist_entries e set manual_order = t.pos
  from tier_entries t where e.id = t.entry_id;

  select manual_order into v_pos from public.waitlist_entries where id = p_entry;
  select id into v_swap from public.waitlist_entries e
  where e.daycare_id = v_entry.daycare_id and e.status = 'active'
    and app.tier_index(e.daycare_id, e.child_id) = v_tier
    and e.manual_order = v_pos + p_direction;
  if v_swap is null then return; end if; -- at the tier boundary

  select manual_order into v_a from public.waitlist_entries where id = p_entry;
  select manual_order into v_b from public.waitlist_entries where id = v_swap;
  update public.waitlist_entries set manual_order = v_b where id = p_entry;
  update public.waitlist_entries set manual_order = v_a where id = v_swap;
  perform app.audit('waitlist.reordered', format('Manual reorder at daycare %s', v_entry.daycare_id));
end $$;

-- ------------------------------------------------------ expire_offers

create or replace function public.expire_offers()
returns integer language plpgsql security definer set search_path = public, app as $$
declare
  v_id uuid;
  v_offer record;
  v_entry public.waitlist_entries%rowtype;
  v_parent uuid;
  v_count int := 0;
begin
  -- A family acting on the child right now goes first (00042), as in the
  -- fee and age-out sweeps: each offer is its own step, waits at most half
  -- a second for any lock, and an offer it can't get to stays open for the
  -- next run. Lock order as everywhere: application, offer, place.
  perform set_config('lock_timeout', '500ms', true);
  for v_id in
    select o.id from public.offers o
    where o.status = 'open' and o.expires_at < now()
    order by o.expires_at
  loop
   begin
    perform 1 from public.applications a
    where a.id = (select e.application_id from public.offers o
                  join public.waitlist_entries e on e.id = o.waitlist_entry_id
                  where o.id = v_id)
    for update;
    -- Still open and overdue after any wait (answered or superseded meanwhile: skip).
    select o.id, o.waitlist_entry_id, o.child_id into v_offer from public.offers o
    where o.id = v_id and o.status = 'open' and o.expires_at < now()
    for update;
    continue when not found;
    update public.offers set status = 'expired' where id = v_offer.id;
    select * into v_entry from public.waitlist_entries where id = v_offer.waitlist_entry_id for update;
    select parent_user_id into v_parent from public.children where id = v_offer.child_id;

    if v_entry.status <> 'active' then
      perform app.audit('offer.expired', format('Offer %s expired unanswered', v_offer.id));
    elsif app.missed_offers(v_entry.id) >= 2 then
      -- Second unanswered offer on this place: the same as a decline.
      perform app.release_entry(v_entry.id);
      perform app.close_if_no_lists_left(v_entry.application_id);
      perform app.audit('offer.expired',
        format('Offer %s expired unanswered, the second on entry %s; entry released', v_offer.id, v_entry.id));
      perform app.notify(v_parent, 'offer_expired',
        'Another offer from the same daycare expired without an answer, so your child is off that daycare’s waitlist. Your other waitlists are unchanged.');
    else
      -- First: passed over for the daycare's next offer, place kept.
      update public.waitlist_entries set skip_next_offer = true where id = v_entry.id;
      perform app.audit('offer.expired',
        format('Offer %s expired unanswered; entry %s passed over for the next offer', v_offer.id, v_entry.id));
      perform app.notify(v_parent, 'offer_expired',
        'A daycare offer expired without an answer. Your child keeps their place on that waitlist. Sign in for details.');
    end if;
    v_count := v_count + 1;
   exception when lock_not_available or deadlock_detected then
    null; -- this offer waits for the next run
   end;
  end loop;
  return v_count;
end $$;
