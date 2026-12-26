-- Fixes from an independent review of 00020/00021 (2026-12-25): make the
-- SQL validate and tidy text exactly as the demo engine does.
--
-- app.tidy(text): trims what JavaScript's trim() trims in practice (spaces,
-- tabs, line breaks, no-break spaces, the byte-order mark), not only spaces
-- as PostgreSQL's trim() does. A description typed with trailing new lines
-- was kept as is in production and trimmed in the demo; a template name
-- ending in a tab could pass one duplicate check and fail the other.
-- save_daycare now refuses a missing age group's capacity, as the engine
-- does, instead of storing 0. Otherwise both functions are unchanged.

create function app.tidy(p text) returns text language sql immutable as $$
  select btrim(p, E' \t\n\r\f\x0b\u00a0\ufeff\u2028\u2029')
$$;

create or replace function public.save_daycare(p_id uuid, p_profile jsonb)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_id uuid;
  v_name text := app.tidy(coalesce(p_profile->>'name', ''));
  v_infant int; v_toddler int; v_preschool int;
  v_languages text[];
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if v_name = '' then raise exception 'a daycare needs a name'; end if;
  begin
    -- Each age group must be given, as the engine requires (no silent zeros).
    v_infant := (p_profile->'capacity'->>'infant')::int;
    v_toddler := (p_profile->'capacity'->>'toddler')::int;
    v_preschool := (p_profile->'capacity'->>'preschool')::int;
  exception when others then
    raise exception 'capacity must be a whole number from 0 to 500';
  end;
  if v_infant is null or v_toddler is null or v_preschool is null
     or least(v_infant, v_toddler, v_preschool) < 0 or greatest(v_infant, v_toddler, v_preschool) > 500 then
    raise exception 'capacity must be a whole number from 0 to 500';
  end if;
  select coalesce(array_agg(app.tidy(l)) filter (where app.tidy(l) <> ''), '{}')
    into v_languages
    from jsonb_array_elements_text(coalesce(p_profile->'languages', '[]')) l;

  if p_id is null then
    insert into public.daycares (
      name, description, address, phone, email, hours, fees, languages, photo_emoji,
      capacity_infant, capacity_toddler, capacity_preschool
    ) values (
      v_name, app.tidy(coalesce(p_profile->>'description', '')), app.tidy(coalesce(p_profile->>'address', '')),
      app.tidy(coalesce(p_profile->>'phone', '')), app.tidy(coalesce(p_profile->>'email', '')),
      app.tidy(coalesce(p_profile->>'hours', '')), app.tidy(coalesce(p_profile->>'fees', '')), v_languages,
      coalesce(nullif(app.tidy(p_profile->>'photoEmoji'), ''), '🏠'),
      v_infant, v_toddler, v_preschool
    ) returning id into v_id;
    insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values (v_id, 'general', 'General waitlist', 0);
    perform app.audit('daycare.created', format('Daycare %s (%s) created', v_id, v_name));
  else
    update public.daycares set
      name = v_name,
      description = app.tidy(coalesce(p_profile->>'description', '')),
      address = app.tidy(coalesce(p_profile->>'address', '')),
      phone = app.tidy(coalesce(p_profile->>'phone', '')),
      email = app.tidy(coalesce(p_profile->>'email', '')),
      hours = app.tidy(coalesce(p_profile->>'hours', '')),
      fees = app.tidy(coalesce(p_profile->>'fees', '')),
      languages = v_languages,
      photo_emoji = coalesce(nullif(app.tidy(p_profile->>'photoEmoji'), ''), '🏠'),
      capacity_infant = v_infant, capacity_toddler = v_toddler, capacity_preschool = v_preschool
    where id = p_id;
    if not found then raise exception 'no such daycare'; end if;
    v_id := p_id;
    perform app.audit('daycare.updated', format('Daycare %s (%s): profile and capacity updated', v_id, v_name));
  end if;
  return v_id;
end $$;

create or replace function public.save_template(p_id uuid, p_template jsonb)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_id uuid;
  v_name text := app.tidy(coalesce(p_template->>'name', ''));
  v_tiers jsonb;
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if v_name = '' then raise exception 'a template needs a name'; end if;
  if exists (select 1 from public.policy_templates
             where lower(app.tidy(name)) = lower(v_name) and id is distinct from p_id) then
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
               'label', app.tidy(coalesce(e->>'label', '')),
               'description', nullif(app.tidy(coalesce(e->>'description', '')), '')))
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
      values (v_name, app.tidy(coalesce(p_template->>'description', '')), v_tiers)
      returning id into v_id;
    perform app.audit('template.created', format('Template %s (%s) created', v_id, v_name));
  else
    update public.policy_templates set
      name = v_name,
      description = app.tidy(coalesce(p_template->>'description', '')),
      tiers = v_tiers
    where id = p_id;
    if not found then raise exception 'no such template'; end if;
    v_id := p_id;
    perform app.audit('template.updated', format('Template %s (%s) updated', v_id, v_name));
  end if;
  return v_id;
end $$;
