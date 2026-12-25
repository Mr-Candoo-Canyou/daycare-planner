-- Daycare onboarding from the IT panel (SPEC §4.9; persona review #6).
--
-- save_daycare(id, profile): create (id null) or update a daycare's public
-- profile and licensed capacity per age group. IT administrators only. A
-- name is required; capacities are whole numbers from 0 to 500. A new
-- daycare starts with one catch-all tier, "General waitlist", so its list
-- can be ordered; its admin then picks templates. Priority rules and the
-- subsidy flag are left alone on an update. Audited.
--
-- daycares_write_it (00003) still lets IT write the table directly; the
-- panel goes through this so the rules and the audit entry always apply.
-- Mirrors saveDaycare() in src/domain/waitlist.ts.

create function public.save_daycare(p_id uuid, p_profile jsonb)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_id uuid;
  v_name text := trim(coalesce(p_profile->>'name', ''));
  v_infant int; v_toddler int; v_preschool int;
  v_languages text[];
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if v_name = '' then raise exception 'a daycare needs a name'; end if;
  begin
    v_infant := coalesce((p_profile->'capacity'->>'infant')::int, 0);
    v_toddler := coalesce((p_profile->'capacity'->>'toddler')::int, 0);
    v_preschool := coalesce((p_profile->'capacity'->>'preschool')::int, 0);
  exception when others then
    raise exception 'capacity must be a whole number from 0 to 500';
  end;
  if least(v_infant, v_toddler, v_preschool) < 0 or greatest(v_infant, v_toddler, v_preschool) > 500 then
    raise exception 'capacity must be a whole number from 0 to 500';
  end if;
  select coalesce(array_agg(trim(l)) filter (where trim(l) <> ''), '{}')
    into v_languages
    from jsonb_array_elements_text(coalesce(p_profile->'languages', '[]')) l;

  if p_id is null then
    insert into public.daycares (
      name, description, address, phone, email, hours, fees, languages, photo_emoji,
      capacity_infant, capacity_toddler, capacity_preschool
    ) values (
      v_name, trim(coalesce(p_profile->>'description', '')), trim(coalesce(p_profile->>'address', '')),
      trim(coalesce(p_profile->>'phone', '')), trim(coalesce(p_profile->>'email', '')),
      trim(coalesce(p_profile->>'hours', '')), trim(coalesce(p_profile->>'fees', '')), v_languages,
      coalesce(nullif(trim(p_profile->>'photoEmoji'), ''), '🏠'),
      v_infant, v_toddler, v_preschool
    ) returning id into v_id;
    insert into public.daycare_tiers (daycare_id, kind, label, sort_order) values (v_id, 'general', 'General waitlist', 0);
    perform app.audit('daycare.created', format('Daycare %s (%s) created', v_id, v_name));
  else
    update public.daycares set
      name = v_name,
      description = trim(coalesce(p_profile->>'description', '')),
      address = trim(coalesce(p_profile->>'address', '')),
      phone = trim(coalesce(p_profile->>'phone', '')),
      email = trim(coalesce(p_profile->>'email', '')),
      hours = trim(coalesce(p_profile->>'hours', '')),
      fees = trim(coalesce(p_profile->>'fees', '')),
      languages = v_languages,
      photo_emoji = coalesce(nullif(trim(p_profile->>'photoEmoji'), ''), '🏠'),
      capacity_infant = v_infant, capacity_toddler = v_toddler, capacity_preschool = v_preschool
    where id = p_id;
    if not found then raise exception 'no such daycare'; end if;
    v_id := p_id;
    perform app.audit('daycare.updated', format('Daycare %s (%s): profile and capacity updated', v_id, v_name));
  end if;
  return v_id;
end $$;

revoke execute on function public.save_daycare(uuid, jsonb) from public, anon;
grant execute on function public.save_daycare(uuid, jsonb) to authenticated;
