-- Lock order, completed (a third review, 2026-12-26). 00039 made
-- mark_ineligible lock a place's open offer before the place, as
-- accept_offer and decline_offer do. But app.release_entry, used by
-- accept_offer's cascade over the child's other places and by
-- withdraw_application, still locked the place and then its offer, so
-- 00039 traded one deadlock for two: the family accepting one daycare's
-- offer, or leaving a list, while another daycare marked the child
-- ineligible there (both reproduced on PostgreSQL 16; see NIGHTLY.md).
-- Now release_entry also takes the open offer first, so every path locks
-- a place's offer before the place. Otherwise unchanged from 00002.

create or replace function app.release_entry(p_entry uuid)
returns void language plpgsql security definer set search_path = public, app as $$
begin
  perform 1 from public.offers where waitlist_entry_id = p_entry and status = 'open' for update;
  update public.waitlist_entries set status = 'released' where id = p_entry and status = 'active';
  update public.offers set status = 'superseded' where waitlist_entry_id = p_entry and status = 'open';
end $$;
