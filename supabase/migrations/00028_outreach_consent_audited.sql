-- A parent's outreach consent (SPEC §4.8.1: flagging lets funders see their
-- name and contact details) is recorded in the audit log, in production as
-- in the demo. The adapter sets profiles.willing_to_start_daycare directly
-- (profiles_update_own, 00003), which nothing audited. Same actions and
-- wording as the demo adapter's setWillingFlag.

create function app.outreach_flag_changed()
returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if old.willing_to_start_daycare is null and new.willing_to_start_daycare is not null then
    perform app.audit('outreach.flagged', 'Parent flagged as willing to start a daycare');
  elsif old.willing_to_start_daycare is not null and new.willing_to_start_daycare is null then
    perform app.audit('outreach.unflagged', 'Parent removed willing-to-start flag');
  end if;
  return new;
end $$;

create trigger profiles_outreach_audit after update of willing_to_start_daycare on public.profiles
  for each row execute function app.outreach_flag_changed();

revoke execute on function app.outreach_flag_changed() from public, anon, authenticated;
