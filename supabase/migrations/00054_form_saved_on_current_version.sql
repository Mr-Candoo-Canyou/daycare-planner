-- The application form edited by two IT administrators at the same moment
-- (found 2027-01-02, after the same fix for priority rules in 00053).
--
-- The form editor saves a whole new version, built from the fields on the
-- administrator's screen. The adapter read the newest version number just
-- before inserting the next one, so an administrator whose page showed v4
-- saved v6 over another's v5: v6 had v4's fields, v5's change was gone,
-- and neither was told. Every new application is asked this form.
--
-- Now the adapter inserts the version after the one its fields were built
-- on, and this trigger refuses any version that isn't the next one with
-- 'application form changed since this form was loaded', so a save built
-- on an older version changes nothing. Versions stay contiguous, which the
-- check relies on. The trigger takes a transaction-level advisory lock
-- first, so two saves at the same moment take turns and the second gets
-- that message rather than a duplicate-key error on the version.
--
-- Definer, so the check reads every version whoever inserts. Inserting
-- stays IT-only (form_schemas_insert_it in 00003), and audited (00027).

create function app.form_schema_in_order()
returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  perform pg_advisory_xact_lock(hashtext('public.form_schemas'));
  if new.version is distinct from coalesce((select max(version) from public.form_schemas), 0) + 1 then
    raise exception 'application form changed since this form was loaded';
  end if;
  return new;
end $$;

revoke execute on function app.form_schema_in_order() from public, anon, authenticated;

create trigger form_schemas_in_order before insert on public.form_schemas
  for each row execute function app.form_schema_in_order();
