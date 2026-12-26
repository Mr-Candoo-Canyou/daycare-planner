-- Policy template library editing from the IT panel (SPEC §4.3, §4.9;
-- persona review #6).
--
-- save_template(id, template): add (id null) or edit a template.
-- remove_template(id): take one out of the library. IT administrators only.
-- A template needs a name no other template has (ignoring case) and 1 to 6
-- tiers, each with a known kind and a label; text is trimmed and an empty
-- description dropped. Daycares copy a template's tiers into daycare_tiers
-- when they add it, so editing or removing a template never changes a
-- daycare's rules. Audited.
--
-- templates_write_it (00003) still lets IT write the table directly; the
-- panel goes through these so the rules and the audit entry always apply.
-- Mirrors saveTemplate() / removeTemplate() in src/domain/waitlist.ts.

create function public.save_template(p_id uuid, p_template jsonb)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_id uuid;
  v_name text := trim(coalesce(p_template->>'name', ''));
  v_tiers jsonb;
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if v_name = '' then raise exception 'a template needs a name'; end if;
  if exists (select 1 from public.policy_templates
             where lower(trim(name)) = lower(v_name) and id is distinct from p_id) then
    raise exception 'a template with that name already exists';
  end if;
  if jsonb_typeof(p_template->'tiers') is distinct from 'array'
     or jsonb_array_length(p_template->'tiers') not between 1 and 6 then
    raise exception 'a template needs 1 to 6 tiers';
  end if;
  if exists (select 1 from jsonb_array_elements(p_template->'tiers') e
             where jsonb_typeof(e) <> 'object' or coalesce(e->>'kind', '') = '') then
    raise exception 'unknown tier kind';
  end if;
  begin
    select jsonb_agg(
             jsonb_strip_nulls(jsonb_build_object(
               'kind', (e->>'kind')::app.tier_kind,
               'label', trim(coalesce(e->>'label', '')),
               'description', nullif(trim(coalesce(e->>'description', '')), '')))
             order by ord)
      into v_tiers
      from jsonb_array_elements(p_template->'tiers') with ordinality as x(e, ord);
  exception when invalid_text_representation then
    raise exception 'unknown tier kind';
  end;
  if exists (select 1 from jsonb_array_elements(v_tiers) e where e->>'label' = '') then
    raise exception 'every tier needs a label';
  end if;

  if p_id is null then
    insert into public.policy_templates (name, description, tiers)
      values (v_name, trim(coalesce(p_template->>'description', '')), v_tiers)
      returning id into v_id;
    perform app.audit('template.created', format('Template %s (%s) created', v_id, v_name));
  else
    update public.policy_templates set
      name = v_name,
      description = trim(coalesce(p_template->>'description', '')),
      tiers = v_tiers
    where id = p_id;
    if not found then raise exception 'no such template'; end if;
    v_id := p_id;
    perform app.audit('template.updated', format('Template %s (%s) updated', v_id, v_name));
  end if;
  return v_id;
end $$;

create function public.remove_template(p_id uuid)
returns void language plpgsql security definer set search_path = public, app as $$
declare
  v_name text;
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  delete from public.policy_templates where id = p_id returning name into v_name;
  if not found then raise exception 'no such template'; end if;
  perform app.audit('template.removed', format('Template %s (%s) removed', p_id, v_name));
end $$;

revoke execute on function public.save_template(uuid, jsonb) from public, anon;
revoke execute on function public.remove_template(uuid) from public, anon;
grant execute on function public.save_template(uuid, jsonb) to authenticated;
grant execute on function public.remove_template(uuid) to authenticated;
