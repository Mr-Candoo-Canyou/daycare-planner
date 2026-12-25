-- Offers are per age group (persona review #5).
--
-- Open spots were one number for the whole daycare, and "next eligible" was
-- the first child in list order whatever their age, so an infant could come
-- up when only the preschool room had room. Now:
--
--   app.next_eligible_entry(daycare, group): the same rule as before (list
--     order, no open offer, not enrolled here, children passed over after an
--     unanswered offer last unless nobody else is left), among children who
--     need that age group (app.age_group_needed: their group on the desired
--     start date, or today once that's passed, §4.2.7). The one-argument
--     version stays, unchanged, for callers that don't pick a room.
--   daycare_waitlist(): each row says which group the child needs
--     (group_needed), and next_eligible marks the next child for each group.
--   daycare_group_spots(): capacity, open spots and children waiting per age
--     group for the daycare's own staff, from the same app.group_counts()
--     that drives public availability. Nothing new is revealed: staff see
--     their own list, enrolments and offers already.
--   make_offer(): an offer ends pass-overs only among children who need the
--     same age group as the child it goes to. Will's rule passes a child over
--     for "the daycare's next offer after the expiry, which refills the spot
--     they missed"; with per-room offers, that refill is the next offer in
--     their group (asked to confirm in NIGHTLY.md).
--
-- Mirrors nextEligible(db, daycare, group) and makeOffer in
-- src/domain/waitlist.ts; npm run test:parity compares the two.

create function app.next_eligible_entry(p_daycare uuid, p_group app.age_group) returns uuid
language sql stable security definer set search_path = public, app as $$
  select o.entry_id
  from app.ordered_entries(p_daycare) o
  join public.waitlist_entries e on e.id = o.entry_id
  join public.children c on c.id = o.child_id
  where app.age_group_needed(c.dob, c.desired_start_date) = p_group
    and not exists (
      select 1 from public.offers f
      where f.waitlist_entry_id = o.entry_id and f.status = 'open')
    and not exists (
      select 1 from public.enrolments en
      where en.child_id = o.child_id and en.daycare_id = p_daycare and en.status = 'active')
  order by e.skip_next_offer, o.list_position
  limit 1
$$;

revoke execute on function app.next_eligible_entry(uuid, app.age_group) from public, anon, authenticated;

-- ----------------------------------------------------------- spots per group

create function public.daycare_group_spots(p_daycare uuid)
returns table (grp app.age_group, capacity int, open_spots int, waiting int)
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not app.works_at(p_daycare) then raise exception 'not your daycare'; end if;
  return query select g.grp, g.capacity, g.open_spots, g.waiting from app.group_counts(p_daycare) g;
end $$;

revoke execute on function public.daycare_group_spots(uuid) from public, anon;
grant execute on function public.daycare_group_spots(uuid) to authenticated;

-- ----------------------------------------------------------------- waitlist

drop function public.daycare_waitlist(uuid);

create function public.daycare_waitlist(p_daycare uuid)
returns table (
  entry_id uuid, child_id uuid, child_name text,
  age_group app.age_group, tier_label text,
  date_added timestamptz, flagged boolean, has_open_offer boolean,
  list_position bigint, passed_over boolean, next_eligible boolean,
  tier_index int, group_needed app.age_group
)
language plpgsql stable security definer set search_path = public, app as $$
declare v_next uuid[];
begin
  if not app.works_at(p_daycare) then raise exception 'not your daycare'; end if;
  v_next := array[
    app.next_eligible_entry(p_daycare, 'infant'),
    app.next_eligible_entry(p_daycare, 'toddler'),
    app.next_eligible_entry(p_daycare, 'preschool')];
  return query
  select o.entry_id, o.child_id, c.name,
    app.age_group(c.dob), app.tier_label(p_daycare, o.child_id),
    e.date_added, e.flagged,
    exists (select 1 from public.offers ofr
            where ofr.waitlist_entry_id = o.entry_id and ofr.status = 'open'),
    o.list_position,
    e.skip_next_offer,
    o.entry_id = any(v_next),
    app.tier_index(p_daycare, o.child_id),
    app.age_group_needed(c.dob, c.desired_start_date)
  from app.ordered_entries(p_daycare) o
  join public.waitlist_entries e on e.id = o.entry_id
  join public.children c on c.id = o.child_id
  order by o.list_position;
end $$;

-- ------------------------------------------------------------------ offers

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
  v_body := format('You have a daycare offer waiting. Sign in to respond by %s.',
    to_char(v_expires at time zone 'America/Iqaluit', 'YYYY-MM-DD'));
  if app.missed_offers(p_entry) > 0 then
    v_body := v_body || ' An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist.';
  end if;
  perform app.notify(v_parent, 'offer', v_body);
  return v_offer;
end $$;
