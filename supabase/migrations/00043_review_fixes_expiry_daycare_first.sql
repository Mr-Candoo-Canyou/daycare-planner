-- Fixes from an independent review of 00041 and 00042 (2026-12-26).
--
-- 1. The expiry sweep against a daycare admin's reorder or offer at the same
--    daycare: the sweep keeps each expired offer's place locked until it
--    commits; move_entry rewrites every place in a tier, and make_offer
--    clears pass-over flags on other places. So the sweep could hold one
--    place and wait for another that the reorder held while it waited for
--    the first. The sweep's 500 ms limit doesn't always save the admin:
--    PostgreSQL checks for a deadlock in the call that has waited longest
--    (after 1 s by default), so the admin's reorder failed with "deadlock
--    detected" (reproduced on PostgreSQL 16 by the reviewer and again here,
--    on 00041 and on 00042). Now each step of the sweep takes the offer's
--    daycare row first, "for no key update", as make_offer and move_entry do
--    since 00042, so a reorder waits for the sweep before it locks any
--    place, and the sweep waits at most 500 ms for a reorder. Otherwise
--    expire_offers is unchanged from 00042.
-- 2. app.application_requests (00041) is looked up by application when an
--    application is deleted (its foreign key cascades): index it.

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
  -- next run. Lock order as everywhere: the daycare (00043), application,
  -- offer, place.
  perform set_config('lock_timeout', '500ms', true);
  for v_id in
    select o.id from public.offers o
    where o.status = 'open' and o.expires_at < now()
    order by o.expires_at
  loop
   begin
    -- The offer's daycare first (00043), like make_offer and move_entry: a
    -- reorder there waits for the sweep before touching any place, instead
    -- of holding the tier's places while the sweep, holding one, waits.
    perform 1 from public.daycares d
    where d.id = (select o.daycare_id from public.offers o where o.id = v_id)
    for no key update;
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

create index application_requests_application on app.application_requests (application_id);
