-- Offer deadline reminders (SPEC §4.2.3). The SPEC names two critical
-- events that go out on every channel: a spot offer, and an expiring
-- acceptance window. Offers have been sent since 00002; nothing reminded a
-- family whose window was running out, though the notifications page said
-- deadline reminders were sent.
--
-- Rule (the demo's remindExpiringOffers() in src/domain/waitlist.ts is the
-- twin; keep them in step): once per offer, when it is still open and less
-- than 24 hours are left, and only if it went out at least 24 hours ago.
-- With the default 7-day window the reminder goes on day 6; a 1-day window
-- gets none, since the offer itself has only just been sent. The scheduled
-- expire-offers Edge Function (hourly) calls this after expire_offers(), so
-- the reminder lands between 24 and 23 hours before the deadline.
--
-- The body carries no names (persona review #3), gives the deadline as the
-- offer does (app.offer_deadline_text, 00023), and repeats the last-chance
-- warning when an earlier offer on the same place went unanswered.
--
-- Also: since 00023 the offer notification itself ended "…by Wed 30 Dec at
-- 7:08 p.m..", a second full stop after the deadline's own "p.m.". make_offer
-- is redefined below without it, otherwise unchanged from 00023 (its grants
-- from 00026 survive create or replace).

alter table public.offers add column reminded_at timestamptz;

create function public.remind_expiring_offers()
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
    -- An offer answered meanwhile is re-checked after the lock and skipped.
    for update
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

-- Like expire_offers: the scheduled job only, never a signed-in user.
revoke execute on function public.remind_expiring_offers() from public, anon, authenticated;
grant execute on function public.remind_expiring_offers() to service_role;

-- ------------------------------------------- make_offer, one full stop

create or replace function public.make_offer(p_entry uuid)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_entry public.waitlist_entries%rowtype;
  v_offer uuid; v_window int; v_expires timestamptz;
  v_parent uuid; v_daycare_name text; v_body text; v_group app.age_group;
begin
  select * into v_entry from public.waitlist_entries where id = p_entry for update;
  if not found or v_entry.status <> 'active' then raise exception 'entry not active'; end if;
  if not app.has_grant('daycare_admin', v_entry.daycare_id) then
    raise exception 'only the daycare admin can make offers';
  end if;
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
