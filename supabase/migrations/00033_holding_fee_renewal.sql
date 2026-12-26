-- Holding-fee renewal and grace (SPEC §4.2.4): "a 7-day grace period
-- applies to renewal payments; if the grace period lapses, the retained
-- entries are released." Until now a fee got a year at acceptance and
-- nothing happened at the end of it: the 'due' status (00001) and
-- settings.grace_days were never used.
--
-- The year, as in the demo engine (src/domain/waitlist.ts: feeRenewable,
-- renewHoldingFee, sweepHoldingFees; keep them in step):
--   * In the fee's last 30 days the family is reminded once, and can renew.
--   * At the end of the year it becomes 'due' and the grace period
--     (settings.grace_days, 7 by default) starts; the family is told by
--     when to renew.
--   * Once the grace period is over it lapses: the places it still kept are
--     released (daycares see the list advance, §5) and the family is told.
--   * Renewing adds a year to the old end, so renewing early loses nothing
--     and renewing late gains nothing. Payment stays simulated, as at
--     acceptance.
-- Notices go only to families whose fee still keeps a place, and carry no
-- names. sweep_holding_fees() runs from the hourly expire-offers Edge
-- Function, after the offer sweeps.
--
-- Also: accept_offer keeps one fee record per child. It used to look only
-- for a paid fee still running, so accepting another offer during the grace
-- period made a second record, and the old one's lapse would then have
-- released the places the new one keeps. It now reuses the record (a new
-- paid year from now if the old one had ended). Otherwise unchanged from
-- 00031. lapse_holding_fee ("Stop the holding fee") also works while a fee
-- is due; otherwise unchanged from 00002.
--
-- Durations are in hours, as the engine counts them (24 h a day).

alter table public.holding_fees add column reminded_at timestamptz;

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
    select id, (status = 'paid' and term_end > now()) into v_fee, v_running
    from public.holding_fees
    where child_id = v_offer.child_id and status in ('paid', 'due')
    order by term_end desc
    limit 1
    for update;
    if v_fee is null then
      insert into public.holding_fees (child_id, term_end)
      values (v_offer.child_id, now() + interval '365 days')
      returning id into v_fee;
    else
      if not v_running then
        update public.holding_fees
        set status = 'paid', term_start = now(), term_end = now() + interval '365 days', reminded_at = null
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

-- -------------------------------------------------- lapse_holding_fee

create or replace function public.lapse_holding_fee(p_fee uuid)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_child uuid; v_entry record;
begin
  select child_id into v_child from public.holding_fees
  where id = p_fee and status in ('paid', 'due') for update;
  if v_child is null then raise exception 'no active holding fee'; end if;
  if not (app.is_parent_of(v_child) or app.uid() is null) then
    raise exception 'not your holding fee';
  end if;
  update public.holding_fees set status = 'lapsed' where id = p_fee;
  for v_entry in
    select entry_id from public.holding_fee_entries where holding_fee_id = p_fee
  loop
    perform app.release_entry(v_entry.entry_id);
  end loop;
  perform app.audit('holdingFee.lapsed', format('Holding fee %s lapsed; retained entries released', p_fee));
end $$;

-- ---------------------------------------------------------- renewal

-- Places a fee still keeps (released ones keep their link row).
create function app.fee_kept_count(p_fee uuid) returns int
language sql stable set search_path = public, app as $$
  select count(*)::int from public.holding_fee_entries fe
  join public.waitlist_entries e on e.id = fe.entry_id
  where fe.holding_fee_id = p_fee and e.status = 'active'
$$;
revoke execute on function app.fee_kept_count(uuid) from public, anon, authenticated;

create function public.renew_holding_fee(p_fee uuid)
returns timestamptz language plpgsql security definer set search_path = public, app as $$
declare
  v_fee public.holding_fees%rowtype;
  v_grace interval;
  v_end timestamptz;
begin
  select * into v_fee from public.holding_fees where id = p_fee for update;
  if not found or not app.is_parent_of(v_fee.child_id) then raise exception 'not your holding fee'; end if;
  if v_fee.status not in ('paid', 'due') then raise exception 'this holding fee has ended'; end if;
  select make_interval(hours => 24 * grace_days) into v_grace from public.settings;
  if now() < v_fee.term_end - interval '720 hours' then
    raise exception 'too early to renew this holding fee';
  end if;
  if now() >= v_fee.term_end + v_grace then
    raise exception 'the grace period for this holding fee is over';
  end if;
  if app.fee_kept_count(p_fee) = 0 then raise exception 'this holding fee keeps no waitlist'; end if;
  update public.holding_fees
  set status = 'paid', term_start = term_end, term_end = term_end + interval '8760 hours', reminded_at = null
  where id = p_fee
  returning term_end into v_end;
  perform app.audit('holdingFee.renewed', format('Holding fee %s renewed for another year', p_fee));
  return v_end;
end $$;

revoke execute on function public.renew_holding_fee(uuid) from public, anon;
grant execute on function public.renew_holding_fee(uuid) to authenticated;

-- ------------------------------------------------------------ sweep

create function public.sweep_holding_fees()
returns int language plpgsql security definer set search_path = public, app as $$
declare
  v_fee record;
  v_grace interval;
  v_kept int;
  v_parent uuid;
  v_entry record;
  v_count int := 0;
begin
  select make_interval(hours => 24 * grace_days) into v_grace from public.settings;
  for v_fee in
    select h.id, h.child_id, h.status, h.term_end, h.reminded_at from public.holding_fees h
    where h.status in ('paid', 'due') and h.term_end - interval '720 hours' <= now()
    order by h.term_end
    for update
  loop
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
  end loop;
  return v_count;
end $$;

-- Like expire_offers: the scheduled job only, never a signed-in user.
revoke execute on function public.sweep_holding_fees() from public, anon, authenticated;
grant execute on function public.sweep_holding_fees() to service_role;
