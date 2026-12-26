-- Defence in depth. The RPCs from 00002–00018 were left executable by
-- PUBLIC, so the anon role (anyone with the public API key, signed in or
-- not) could call them. Each one checks the caller inside and refuses a
-- visitor, but there is no reason to let a visitor reach them at all: the
-- only functions meant for signed-out visitors are the directory's
-- (directory_availability, directory_waitlist_bands). Supabase also grants
-- new functions to anon by default, so revoke from anon explicitly and grant
-- signed-in users (authenticated) what PUBLIC used to give them. RPCs from
-- 00013 on already revoke anon themselves. A DB test now fails if any
-- other public function is left callable by anon.

revoke execute on function public.accept_offer(uuid, uuid[]) from public, anon;
revoke execute on function public.add_entry_note(uuid, text) from public, anon;
revoke execute on function public.application_positions(uuid) from public, anon;
revoke execute on function public.daycare_entry_notes(uuid) from public, anon;
revoke execute on function public.daycare_waitlist(uuid) from public, anon;
revoke execute on function public.decline_offer(uuid) from public, anon;
revoke execute on function public.funder_overview() from public, anon;
revoke execute on function public.lapse_holding_fee(uuid) from public, anon;
revoke execute on function public.make_offer(uuid) from public, anon;
revoke execute on function public.mark_ineligible(uuid, text) from public, anon;
revoke execute on function public.move_entry(uuid, integer) from public, anon;
revoke execute on function public.send_broadcast(text) from public, anon;
revoke execute on function public.set_daycare_tiers(uuid, jsonb) from public, anon;
revoke execute on function public.set_entry_flag(uuid, boolean) from public, anon;
revoke execute on function public.submit_application(text, date, date, jsonb, jsonb, uuid[]) from public, anon;
revoke execute on function public.withdraw_application(uuid, uuid[]) from public, anon;

grant execute on function public.accept_offer(uuid, uuid[]) to authenticated;
grant execute on function public.add_entry_note(uuid, text) to authenticated;
grant execute on function public.application_positions(uuid) to authenticated;
grant execute on function public.daycare_entry_notes(uuid) to authenticated;
grant execute on function public.daycare_waitlist(uuid) to authenticated;
grant execute on function public.decline_offer(uuid) to authenticated;
grant execute on function public.funder_overview() to authenticated;
grant execute on function public.lapse_holding_fee(uuid) to authenticated;
grant execute on function public.make_offer(uuid) to authenticated;
grant execute on function public.mark_ineligible(uuid, text) to authenticated;
grant execute on function public.move_entry(uuid, integer) to authenticated;
grant execute on function public.send_broadcast(text) to authenticated;
grant execute on function public.set_daycare_tiers(uuid, jsonb) to authenticated;
grant execute on function public.set_entry_flag(uuid, boolean) to authenticated;
grant execute on function public.submit_application(text, date, date, jsonb, jsonb, uuid[]) to authenticated;
grant execute on function public.withdraw_application(uuid, uuid[]) to authenticated;
