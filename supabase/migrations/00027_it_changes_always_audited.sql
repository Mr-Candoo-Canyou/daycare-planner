-- Every change IT makes is in the audit log, in production as in the demo.
--
-- 1. System settings and the application form are written straight to
--    their tables by the adapter (settings_update_it, form_schemas_insert_it
--    in 00003), and nothing audited them: the demo did ("settings.updated",
--    "form.updated"), production didn't. Triggers now do, under the name of
--    whoever made the change. Same wording as the demo adapter.
-- 2. Daycares, policy templates, role grants and daycare tiers have audited
--    RPCs now (save_daycare, save_template / remove_template, grant_role /
--    revoke_role, set_daycare_tiers), and the adapter writes them only
--    through those. 00003's direct insert/update/delete grants let an IT
--    administrator (or a daycare admin, for tiers) skip the audit entry by
--    writing the table through the REST API, so they're revoked. The
--    definer RPCs write as the owner and are unaffected; service_role keeps
--    its grants.

create function app.settings_changed()
returns trigger language plpgsql security definer set search_path = public, app as $$
declare
  v_detail text := concat_ws('; ',
    case when new.offer_window_days is distinct from old.offer_window_days
      then format('offerWindowDays %s → %s', old.offer_window_days, new.offer_window_days) end,
    case when new.holding_fee_annual is distinct from old.holding_fee_annual
      then format('holdingFeeAnnual %s → %s', old.holding_fee_annual, new.holding_fee_annual) end,
    case when new.grace_days is distinct from old.grace_days
      then format('graceDays %s → %s', old.grace_days, new.grace_days) end);
begin
  if v_detail <> '' then
    perform app.audit('settings.updated', 'Settings: ' || v_detail);
  end if;
  return new;
end $$;

create trigger settings_audit after update on public.settings
  for each row execute function app.settings_changed();

create function app.form_schema_added()
returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  perform app.audit('form.updated', format('Form schema v%s', new.version));
  return new;
end $$;

create trigger form_schemas_audit after insert on public.form_schemas
  for each row execute function app.form_schema_added();

revoke execute on function app.settings_changed() from public, anon, authenticated;
revoke execute on function app.form_schema_added() from public, anon, authenticated;

revoke insert, update, delete on public.daycares from authenticated, anon;
revoke insert, update, delete on public.policy_templates from authenticated, anon;
revoke insert, update, delete on public.role_grants from authenticated, anon;
revoke insert, update, delete on public.daycare_tiers from authenticated, anon;
