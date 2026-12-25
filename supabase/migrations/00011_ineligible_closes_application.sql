-- Marking a child ineligible (SPEC §4.3), parent side.
--
--   The family sees the place as inactive at that daycare, never the reason.
--   They read it from their own waitlist_entries row (status 'ineligible',
--   under the 00010 column grant), so nothing new is exposed here.
--   If it was the child's last list, the application now closes, the same
--     as after a decline or leaving the list (app.close_if_no_lists_left,
--     00008). Before this, it stayed 'pending' with no list left.
--   Only a place still on the list can be marked. Before this, an admin
--     could mark a place the family had already left, and it would come back
--     to them as "inactive" instead of gone.
--
-- Mirrors markIneligible in src/domain/waitlist.ts. create or replace keeps
-- the function's existing grants.

create or replace function public.mark_ineligible(p_entry uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, app as $$
declare v_entry public.waitlist_entries%rowtype;
begin
  select * into v_entry from public.waitlist_entries where id = p_entry for update;
  if not found then raise exception 'no such entry'; end if;
  -- The grant check comes first, so nobody else learns a place's status.
  if not app.has_grant('daycare_admin', v_entry.daycare_id) then
    raise exception 'only the daycare admin can mark ineligible';
  end if;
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
