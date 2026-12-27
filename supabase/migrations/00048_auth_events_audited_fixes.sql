-- Fixes to 00047 (sign-in events in the app's audit log) from an independent
-- review, 2026-12-26:
--
-- 1. Nothing the copy does can stop an auth event any more. 00047 read the
--    payload's action before its error guard, for every auth event, token
--    refreshes included. On a json payload, ->> decodes the escapes of the
--    whole document, so an escape PostgreSQL can't hold anywhere in it
--    (\u0000, a lone \ud800) raised there, and GoTrue's insert, the sign-in
--    or refresh, failed with it. Reproduced on PostgreSQL 16 with a
--    token_refreshed row; no current GoTrue path writes one, but the payload
--    changes between versions. Everything now runs inside the guard, and a
--    lock wait (a schema change on audit_log) gives up after a second
--    instead of holding the sign-in.
--
-- 2. user_recovery_requested is "A sign-in or password-reset link was
--    requested" (auth.link_requested), no longer "Asked to reset the
--    password" (auth.password_reset). GoTrue writes that event for a
--    sign-in link (signInWithOtp, the app's magic-link mode) as well as for
--    a password reset, and the payload can't tell them apart. Anyone who
--    types an address can make GoTrue send one, so the wording says what
--    happened to the account, not that its holder asked. Rows already
--    copied under the old name are left as they are: an audit log isn't
--    rewritten.
--
-- 3. This file can be run again. 00047 used `create function`, so running
--    it a second time as supabase_admin (what its notice said to do where
--    the migration's role may not add the trigger) failed with "already
--    exists" and left no trigger. Here the function is replaced and the
--    trigger added only if missing, so run this file again instead
--    (docs/DEPLOYMENT.md).

create or replace function app.audit_auth_event() returns trigger
language plpgsql security definer
set search_path = public, app
set lock_timeout = '1s'
as $$
declare
  v_action text;
  v_detail text;
  v_actor uuid;
begin
  begin
    case new.payload ->> 'action'
      when 'login' then v_action := 'auth.login'; v_detail := 'Signed in';
      when 'logout' then v_action := 'auth.logout'; v_detail := 'Signed out';
      when 'user_signedup' then v_action := 'auth.signup'; v_detail := 'Created an account';
      when 'user_recovery_requested' then v_action := 'auth.link_requested'; v_detail := 'A sign-in or password-reset link was requested';
      when 'user_updated_password' then v_action := 'auth.password_changed'; v_detail := 'Changed the password';
      else return new;
    end case;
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
  raise notice 'not allowed to add a trigger to auth.audit_log_entries; run 00048 again as supabase_admin';
end $$;
