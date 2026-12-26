-- Lock order (found by the 2026-12-26 reviews; NIGHTLY.md *Later*).
-- mark_ineligible locked the place and then superseded its open offer,
-- while accept_offer and decline_offer lock the offer and then the place.
-- A daycare marking a child ineligible at the moment the family accepted
-- or declined that daycare's offer could deadlock, and PostgreSQL would
-- fail one of them. Reproduced on PostgreSQL 16 before this change (see
-- NIGHTLY.md). Now mark_ineligible locks the open offer first; whichever
-- comes second sees the first's result ("entry not active" or "offer not
-- open"). Otherwise unchanged from 00011 (its grants from 00026 survive
-- create or replace).

create or replace function public.mark_ineligible(p_entry uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_entry public.waitlist_entries%rowtype; v_daycare uuid;
begin
  select daycare_id into v_daycare from public.waitlist_entries where id = p_entry;
  if not found then raise exception 'no such entry'; end if;
  -- The grant check comes first, so nobody else learns a place's status.
  if not app.has_grant('daycare_admin', v_daycare) then
    raise exception 'only the daycare admin can mark ineligible';
  end if;
  -- The place's open offer before the place itself (00039), the order
  -- accept_offer and decline_offer use: a family answering that offer at
  -- this moment then finishes first, instead of the two deadlocking.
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
