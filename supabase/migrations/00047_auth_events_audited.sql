-- Sign-in events in the app's audit log (SPEC §7.5: "All authentication
-- events (login, password reset, role-grant change) are written to the
-- audit log, visible only to IT Administrators"; Will, 2026-12-26: yes).
-- Role-grant changes have been audited since 00019. Supabase Auth (GoTrue)
-- records sign-ins and the rest in its own auth.audit_log_entries, which
-- the IT panel doesn't show; a trigger now copies the ones SPEC names into
-- public.audit_log, under the account's own id, with the demo's action
-- names where there are any:
--   login                    -> auth.login               "Signed in"
--   logout                   -> auth.logout              "Signed out"
--   user_signedup            -> auth.signup              "Created an account"
--   user_recovery_requested  -> auth.password_reset      "Asked to reset the password"
--   user_updated_password    -> auth.password_changed    "Changed the password"
-- Token refreshes and the rest stay in Supabase's log only.
--
-- This depends on Supabase internals (the table and GoTrue's action names),
-- so check it after each Supabase upgrade (docs/DEPLOYMENT.md). A copy that
-- fails never stops a sign-in: the trigger catches its own errors. Where
-- the table doesn't exist (plain PostgreSQL), or the migration's role may
-- not add a trigger to it, the migration skips with a notice instead of
-- failing; run it again as supabase_admin then.

create function app.audit_auth_event() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare
  v_action text;
  v_detail text;
  v_actor uuid;
begin
  case new.payload ->> 'action'
    when 'login' then v_action := 'auth.login'; v_detail := 'Signed in';
    when 'logout' then v_action := 'auth.logout'; v_detail := 'Signed out';
    when 'user_signedup' then v_action := 'auth.signup'; v_detail := 'Created an account';
    when 'user_recovery_requested' then v_action := 'auth.password_reset'; v_detail := 'Asked to reset the password';
    when 'user_updated_password' then v_action := 'auth.password_changed'; v_detail := 'Changed the password';
    else return new;
  end case;
  begin
    v_actor := nullif(new.payload ->> 'actor_id', '')::uuid;
    insert into public.audit_log (actor, action, detail, created_at)
    values (v_actor, v_action, v_detail, coalesce(new.created_at, now()));
  exception when others then
    raise warning 'audit_auth_event: % (%)', sqlerrm, sqlstate;
  end;
  return new;
end $$;

revoke execute on function app.audit_auth_event() from public, anon, authenticated;

do $$
begin
  if to_regclass('auth.audit_log_entries') is null then
    raise notice 'no auth.audit_log_entries here; sign-in events stay out of the app''s audit log';
    return;
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'idn_audit_auth_events' and tgrelid = 'auth.audit_log_entries'::regclass
  ) then
    create trigger idn_audit_auth_events
      after insert on auth.audit_log_entries
      for each row execute function app.audit_auth_event();
  end if;
exception when insufficient_privilege then
  raise notice 'not allowed to add a trigger to auth.audit_log_entries; run 00047 again as supabase_admin';
end $$;
