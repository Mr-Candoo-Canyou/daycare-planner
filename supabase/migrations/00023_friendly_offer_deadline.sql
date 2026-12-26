-- Offer notifications give the deadline as people read it, on Iqaluit's
-- clock ("Wed 30 Dec at 7:08 p.m."), instead of an ISO date ("2026-12-30")
-- (copy pass, UX-13). The text goes out by SMS too, so it is spelled out
-- here; offerDeadlineText() in src/domain/waitlist.ts builds the same
-- string for the demo.
--
-- make_offer is otherwise unchanged from 00014.

create function app.offer_deadline_text(p_at timestamptz)
returns text language sql stable set search_path = public, app as $$
  select to_char(p_at at time zone 'America/Iqaluit', 'Dy FMDD Mon "at" FMHH12:MI a.m.')
$$;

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
    app.offer_deadline_text(v_expires));
  if app.missed_offers(p_entry) > 0 then
    v_body := v_body || ' An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist.';
  end if;
  perform app.notify(v_parent, 'offer', v_body);
  return v_offer;
end $$;
