-- Declined and unanswered offers (Will, 2026-12-17 and 2026-12-18; SPEC §4.2.3).
--
--   Decline: the child's place at the offering daycare is released straight
--     away, the same as leaving the list. It can't be restored, and if it
--     was the child's last list the application closes. Other lists are
--     untouched.
--   First unanswered offer on a place: the daycare's next offer passes over
--     the child, who keeps their place. Once that offer goes out, the child
--     is back in their usual order. If nobody else is eligible, the spot is
--     offered to the passed-over child again (that is their second offer).
--   Second unanswered offer on the same place: treated as a decline.
--     Unanswered offers are counted per waitlist place, not per child.
--
-- Daycares just see their list advance; no reason is attached (§5).
-- Mirrors declineOffer / expireOffers / nextEligible / makeOffer in
-- src/domain/waitlist.ts. Notification bodies match the engine's and carry
-- no child or daycare names (they go out over SMS).

alter table public.waitlist_entries
  add column skip_next_offer boolean not null default false;

-- ------------------------------------------------------------ helpers

-- Offers on this place that expired unanswered. Runs with its caller's
-- rights; only the definer functions below call it.
create function app.missed_offers(p_entry uuid) returns int
language sql stable set search_path = public, app as $$
  select count(*)::int from public.offers
  where waitlist_entry_id = p_entry and status = 'expired'
$$;

-- An application closes once the child has no list left and no spot (§4.2.6).
create function app.close_if_no_lists_left(p_application uuid) returns void
language sql security definer set search_path = public, app as $$
  update public.applications a set status = 'withdrawn'
  where a.id = p_application
    and not exists (
      select 1 from public.waitlist_entries e
      where e.application_id = a.id and e.status = 'active')
    and not exists (
      select 1 from public.enrolments en
      where en.child_id = a.child_id and en.status = 'active')
$$;

-- The entry an offer should go to next (§4.3): the first in list order
-- without an open offer whose child isn't enrolled here, passing over
-- children skipped after an unanswered offer unless nobody else is left.
create function app.next_eligible_entry(p_daycare uuid) returns uuid
language sql stable security definer set search_path = public, app as $$
  select o.entry_id
  from app.ordered_entries(p_daycare) o
  join public.waitlist_entries e on e.id = o.entry_id
  where not exists (
      select 1 from public.offers f
      where f.waitlist_entry_id = o.entry_id and f.status = 'open')
    and not exists (
      select 1 from public.enrolments en
      where en.child_id = o.child_id and en.daycare_id = p_daycare and en.status = 'active')
  order by e.skip_next_offer, o.list_position
  limit 1
$$;

-- Internal only, like app.group_counts: reached through the role-checked
-- functions below, never called by clients.
revoke execute on function app.missed_offers(uuid) from public, anon, authenticated;
revoke execute on function app.close_if_no_lists_left(uuid) from public, anon, authenticated;
revoke execute on function app.next_eligible_entry(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------ decline

create or replace function public.decline_offer(p_offer uuid)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_offer public.offers%rowtype; v_app uuid;
begin
  select * into v_offer from public.offers where id = p_offer for update;
  if not found or v_offer.status <> 'open' then raise exception 'offer not open'; end if;
  if not app.is_parent_of(v_offer.child_id) then raise exception 'not your offer'; end if;
  update public.offers set status = 'declined' where id = p_offer;
  -- Off this daycare's list, like leaving it; other lists are untouched.
  perform app.release_entry(v_offer.waitlist_entry_id);
  select application_id into v_app from public.waitlist_entries where id = v_offer.waitlist_entry_id;
  perform app.close_if_no_lists_left(v_app);
  perform app.audit('offer.declined',
    format('Offer %s declined; entry %s released', p_offer, v_offer.waitlist_entry_id));
end $$;

-- ------------------------------------------------------------- offers

create or replace function public.make_offer(p_entry uuid)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_entry public.waitlist_entries%rowtype;
  v_offer uuid; v_window int; v_expires timestamptz;
  v_parent uuid; v_daycare_name text; v_body text;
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

  -- This is the daycare's next offer, so any child it passed over after an
  -- unanswered offer is back in their usual place (Will, 2026-12-18).
  update public.waitlist_entries set skip_next_offer = false
  where daycare_id = v_entry.daycare_id and skip_next_offer;

  select c.parent_user_id into v_parent
    from public.children c where c.id = v_entry.child_id;
  select name into v_daycare_name from public.daycares where id = v_entry.daycare_id;
  perform app.audit('offer.created',
    format('Offer created for child %s at %s', v_entry.child_id, v_daycare_name));
  v_body := format('You have a daycare offer waiting. Sign in to respond by %s.',
    to_char(v_expires at time zone 'America/Iqaluit', 'YYYY-MM-DD'));
  if app.missed_offers(p_entry) > 0 then
    v_body := v_body || ' An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist.';
  end if;
  perform app.notify(v_parent, 'offer', v_body);
  return v_offer;
end $$;

-- ------------------------------------------------------------- expiry

-- Offer-expiry sweep (§7.3): run by pg_cron / scheduled Edge Function with
-- the service role. Never callable by end users (the revoke from 00002
-- survives create or replace).
create or replace function public.expire_offers()
returns int language plpgsql security definer set search_path = public, app as $$
declare
  v_offer record;
  v_entry public.waitlist_entries%rowtype;
  v_parent uuid;
  v_count int := 0;
begin
  for v_offer in
    select o.id, o.waitlist_entry_id, o.child_id from public.offers o
    where o.status = 'open' and o.expires_at < now()
    order by o.expires_at
    for update
  loop
    update public.offers set status = 'expired' where id = v_offer.id;
    v_count := v_count + 1;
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
  end loop;
  return v_count;
end $$;

-- ----------------------------------------------------- daycare-facing

-- Adds next_eligible (who "Offer the spot" goes to) and passed_over (this
-- child didn't answer the daycare's own last offer, so its next offer skips
-- them). Still no rank or cross-daycare data (§5).
drop function public.daycare_waitlist(uuid);

create function public.daycare_waitlist(p_daycare uuid)
returns table (
  entry_id uuid, child_id uuid, child_name text,
  age_group app.age_group, tier_label text,
  date_added timestamptz, flagged boolean, has_open_offer boolean,
  list_position bigint, passed_over boolean, next_eligible boolean
)
language plpgsql stable security definer set search_path = public, app as $$
declare v_next uuid;
begin
  if not app.works_at(p_daycare) then raise exception 'not your daycare'; end if;
  v_next := app.next_eligible_entry(p_daycare);
  return query
  select o.entry_id, o.child_id, c.name,
    app.age_group(c.dob), app.tier_label(p_daycare, o.child_id),
    e.date_added, e.flagged,
    exists (select 1 from public.offers ofr
            where ofr.waitlist_entry_id = o.entry_id and ofr.status = 'open'),
    o.list_position,
    e.skip_next_offer,
    o.entry_id is not distinct from v_next
  from app.ordered_entries(p_daycare) o
  join public.waitlist_entries e on e.id = o.entry_id
  join public.children c on c.id = o.child_id
  order by o.list_position;
end $$;
