-- The IT daycare and template dialogs across two administrators (found
-- 2027-01-02, after the same fix for priority rules (00053) and the
-- application form (00054)).
--
-- save_daycare and save_template rewrite every field from the dialog. A
-- dialog opened before another administrator saved the same daycare or
-- template put that save's other changes back: a capacity raised by one
-- administrator went back down when the other fixed a phone number, and
-- open spots are counted from capacity. Neither was told.
--
-- Now an edit names what its dialog showed when it opened (p_based_on: the
-- profile or template as listed), and is refused with "daycare changed
-- since this dialog was opened" / "template changed since this dialog was
-- opened", changing nothing, unless the row still holds exactly that.
--
-- Why the fields and not a version column: the dialog already has every
-- field it writes, as the list read them, so nothing new has to be stored
-- or read (the directory, the demo's data and the IT lists stay as they
-- are), and the check asks the question that matters: is what I started
-- from still what's saved? A save that changed nothing, or changed a field
-- and back, stops nobody. Nothing else writes these rows.
--
-- The row is locked first ("for no key update" on the daycare, the top of
-- 00042's order; "for update" on the template, which nothing else locks),
-- so two saves at once take turns and the second is compared with the
-- first's result. Creating (p_id null) needs no p_based_on and is
-- unchanged. An edit without one is refused.
--
-- The checks wrap the functions as they were (00029), moved into app
-- (like the other definer helpers since 00024, out of clients' reach), so
-- their validation, tidying and audit entries are unchanged.

alter function public.save_daycare(uuid, jsonb) set schema app;
alter function app.save_daycare(uuid, jsonb) rename to save_daycare_unchecked;
alter function public.save_template(uuid, jsonb) set schema app;
alter function app.save_template(uuid, jsonb) rename to save_template_unchecked;
revoke execute on function app.save_daycare_unchecked(uuid, jsonb) from public, anon, authenticated;
revoke execute on function app.save_template_unchecked(uuid, jsonb) from public, anon, authenticated;

create function public.save_daycare(p_id uuid, p_profile jsonb, p_based_on jsonb default null)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_row public.daycares%rowtype;
  v_langs text[];
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if p_id is not null then
    select * into v_row from public.daycares where id = p_id for no key update;
    if not found then raise exception 'no such daycare'; end if;
    v_langs := case when jsonb_typeof(p_based_on->'languages') = 'array'
      then array(select l from jsonb_array_elements_text(p_based_on->'languages') with ordinality x(l, n) order by n) end;
    if v_row.name is distinct from p_based_on->>'name'
       or v_row.description is distinct from p_based_on->>'description'
       or v_row.address is distinct from p_based_on->>'address'
       or v_row.phone is distinct from p_based_on->>'phone'
       or v_row.email is distinct from p_based_on->>'email'
       or v_row.hours is distinct from p_based_on->>'hours'
       or v_row.fees is distinct from p_based_on->>'fees'
       or v_row.photo_emoji is distinct from p_based_on->>'photoEmoji'
       or v_row.languages is distinct from v_langs
       or v_row.capacity_infant::text is distinct from p_based_on->'capacity'->>'infant'
       or v_row.capacity_toddler::text is distinct from p_based_on->'capacity'->>'toddler'
       or v_row.capacity_preschool::text is distinct from p_based_on->'capacity'->>'preschool' then
      raise exception 'daycare changed since this dialog was opened';
    end if;
  end if;
  return app.save_daycare_unchecked(p_id, p_profile);
end $$;

create function public.save_template(p_id uuid, p_template jsonb, p_based_on jsonb default null)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare
  v_row public.policy_templates%rowtype;
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if p_id is not null then
    select * into v_row from public.policy_templates where id = p_id for update;
    if not found then raise exception 'no such template'; end if;
    if v_row.name is distinct from p_based_on->>'name'
       or v_row.description is distinct from p_based_on->>'description'
       or v_row.tiers is distinct from p_based_on->'tiers' then
      raise exception 'template changed since this dialog was opened';
    end if;
  end if;
  return app.save_template_unchecked(p_id, p_template);
end $$;

revoke execute on function public.save_daycare(uuid, jsonb, jsonb) from public, anon;
revoke execute on function public.save_template(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_daycare(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.save_template(uuid, jsonb, jsonb) to authenticated;
