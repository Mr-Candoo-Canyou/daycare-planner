-- Daycares hear about their own offers and new families (persona review
-- #7; Will, 2026-12-21; SPEC §4.2.3, §5).
--
--   Notifications to the daycare's admins (not staff), with no names in the
--   body, as for parents:
--     - their offer accepted or declined, or expired unanswered (first or
--       second time on that place);
--     - a new family on their list (any new active place: an application, a
--       re-application, or a daycare added in a re-rank).
--   daycare_recent_exits(daycare): what the daycare's own offers led to in
--     the last 30 days, with the child's name, for a line on its waitlist
--     page: accepted, declined (the child left), or a second unanswered
--     offer on one place (the child left). Acceptance elsewhere, withdrawal
--     and holding-fee lapse are never shown: they stay "the list advancing".
--   offers.responded_at: when the family accepted or declined.
--
-- Triggers rather than edits to accept_offer / decline_offer /
-- expire_offers / submit_application / reapply / rerank_application, so
-- every path that changes an offer's status or adds a place is covered.
-- Mirrors notifyDaycareAdmins / recentExits in src/domain/waitlist.ts;
-- the notification bodies match its DAYCARE_NOTICE.

alter table public.offers add column responded_at timestamptz;

create function app.notify_daycare_admins(p_daycare uuid, p_event text, p_body text)
returns void language sql security definer set search_path = public, app as $$
  insert into public.notifications (user_id, event, body)
  select g.user_id, p_event, p_body
  from public.role_grants g
  where g.role = 'daycare_admin' and g.daycare_id = p_daycare
$$;

revoke execute on function app.notify_daycare_admins(uuid, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------- offer outcomes

create function app.offer_responded_at() returns trigger
language plpgsql set search_path = public, app as $$
begin
  if old.status = 'open' and new.status in ('accepted', 'declined') then
    new.responded_at := now();
  end if;
  return new;
end $$;

create trigger offers_responded_at before update of status on public.offers
  for each row execute function app.offer_responded_at();

create function app.offer_outcome_notice() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare v_entry public.waitlist_entries%rowtype;
begin
  if old.status <> 'open' or new.status = old.status then return new; end if;
  if new.status = 'accepted' then
    perform app.notify_daycare_admins(new.daycare_id, 'daycare_offer_accepted',
      'A family accepted your offer. Sign in for details.');
  elsif new.status = 'declined' then
    perform app.notify_daycare_admins(new.daycare_id, 'daycare_offer_declined',
      'A family declined your offer, so their child is off your waitlist. Sign in for details.');
  elsif new.status = 'expired' then
    -- expire_offers() marks the offer first, then passes over or releases
    -- the place: so here the place is still active, and this offer counts.
    select * into v_entry from public.waitlist_entries where id = new.waitlist_entry_id;
    if found and v_entry.status = 'active' then
      if app.missed_offers(v_entry.id) >= 2 then
        perform app.notify_daycare_admins(new.daycare_id, 'daycare_offer_expired',
          'An offer you made expired without an answer for the second time, so the child is off your waitlist.');
      else
        perform app.notify_daycare_admins(new.daycare_id, 'daycare_offer_expired',
          'An offer you made expired without an answer. The child keeps their place, and your next offer for their age group passes them over.');
      end if;
    end if;
  end if;
  return new;
end $$;

create trigger offers_outcome_notice after update of status on public.offers
  for each row execute function app.offer_outcome_notice();

-- ---------------------------------------------------------- new families

create function app.new_place_notice() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if new.status = 'active' then
    perform app.notify_daycare_admins(new.daycare_id, 'daycare_new_application', 'A new family joined your waitlist.');
  end if;
  return new;
end $$;

create trigger waitlist_entries_new_place after insert on public.waitlist_entries
  for each row execute function app.new_place_notice();

revoke execute on function app.offer_responded_at() from public, anon, authenticated;
revoke execute on function app.offer_outcome_notice() from public, anon, authenticated;
revoke execute on function app.new_place_notice() from public, anon, authenticated;

-- ------------------------------------------------------ the waitlist line

create function public.daycare_recent_exits(p_daycare uuid)
returns table (child_name text, kind text, at timestamptz)
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not app.works_at(p_daycare) then raise exception 'not your daycare'; end if;
  return query
  select x.child_name, x.kind, x.at from (
    select c.name as child_name, o.status::text as kind, o.responded_at as at
    from public.offers o
    join public.children c on c.id = o.child_id
    where o.daycare_id = p_daycare and o.status in ('accepted', 'declined')
      and o.responded_at > now() - interval '30 days'
    union all
    -- A place released by its second unanswered offer (the release follows
    -- the second expiry straight away, so two expired offers on a released
    -- place means exactly that).
    select c.name, 'unanswered', max(o.expires_at)
    from public.offers o
    join public.waitlist_entries e on e.id = o.waitlist_entry_id
    join public.children c on c.id = o.child_id
    where o.daycare_id = p_daycare and o.status = 'expired' and e.status = 'released'
    group by e.id, c.name
    having count(*) >= 2 and max(o.expires_at) > now() - interval '30 days'
  ) x
  order by x.at desc;
end $$;

revoke execute on function public.daycare_recent_exits(uuid) from public, anon;
grant execute on function public.daycare_recent_exits(uuid) to authenticated;
