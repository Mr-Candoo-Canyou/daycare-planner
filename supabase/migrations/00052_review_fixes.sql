-- Fixes from an independent review of 00049–00051 (2027-01-01).
--
-- 1. One record per child, through "apply again" too. 00050 refused typing
--    in a child who already has an open application, but typing in a child
--    whose application had closed still made a second record, and "apply
--    again" on the old one then put the same child on the same lists twice
--    (reproduced on PostgreSQL 16, in turn and at once). reapply now refuses
--    while another of the caller's records for the same child (name and
--    date of birth, as 00050) has an open application or a spot, under the
--    same per-caller lock as submit_application. Otherwise unchanged from
--    00049. Mirrors reapply in src/domain/waitlist.ts.
-- 2. app.normalize_mobile() agrees with normalizeMobile (src/domain/phone.ts)
--    on spacing: no-break and other Unicode spaces (pasted numbers carry
--    them) count as spaces, as JavaScript's \s does. And a number written
--    with +1 must have 11 digits with an area code starting 2–9: "+1 867 222
--    000" was stored as +1867222000 and no text would have reached it.
-- 3. app.answer_for() matches a daycare id whatever its letter case or
--    braces, as the uuid[] of ranked daycares does.
-- 4. Numbers stored before 00051 are put in the one format where they can
--    be; one that isn't a phone number is left as it was, with a notice.

-- ------------------------------------------------------------ 1. reapply

create or replace function public.reapply(
  p_child uuid, p_desired_start date, p_criteria jsonb, p_form_data jsonb, p_ranked_daycares uuid[],
  p_request_key uuid default null
) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  v_app uuid; v_daycare uuid; v_rank int := 0; v_version int; v_n int;
begin
  if not app.is_parent_of(p_child) then raise exception 'not your child'; end if;

  -- Seen this key before: answer with its application (00041).
  if p_request_key is not null then
    insert into app.application_requests (user_id, request_key)
    values (app.uid(), p_request_key)
    on conflict do nothing;
    if not found then
      select r.application_id into v_app from app.application_requests r
      where r.user_id = app.uid() and r.request_key = p_request_key;
      if not exists (select 1 from public.applications a where a.id = v_app and a.child_id = p_child) then
        raise exception 'request key already used';
      end if;
      return v_app;
    end if;
  end if;

  -- One record per child (00050), here too: another of the caller's
  -- records for the same child (same name and date of birth, one typed in
  -- again while this one was closed) with an open application or a spot
  -- means this child is already applying. Under the caller's own lock, as
  -- submit_application takes it, before any row.
  perform pg_advisory_xact_lock(hashtextextended('submit_application:' || app.uid()::text, 0));
  if exists (
    select 1 from public.children me
    join public.children c on c.parent_user_id = me.parent_user_id and c.id <> me.id
      and lower(btrim(c.name)) = lower(btrim(me.name)) and c.dob = me.dob
    join public.enrolments e on e.child_id = c.id and e.status = 'active'
    where me.id = p_child
  ) then
    raise exception 'already enrolled';
  end if;
  if exists (
    select 1 from public.children me
    join public.children c on c.parent_user_id = me.parent_user_id and c.id <> me.id
      and lower(btrim(c.name)) = lower(btrim(me.name)) and c.dob = me.dob
    join public.applications a on a.child_id = c.id and a.status = 'pending'
    where me.id = p_child
  ) then
    raise exception 'already has an open application';
  end if;

  -- One at a time per child (00031): a double tap or a retry waits here, then
  -- finds the first call's application and is refused below.
  perform 1 from public.children where id = p_child for update;
  if exists (select 1 from public.applications where child_id = p_child and status <> 'withdrawn') then
    raise exception 'already has an open application';
  end if;
  if exists (select 1 from public.enrolments where child_id = p_child and status = 'active') then
    raise exception 'already enrolled';
  end if;
  v_n := coalesce(array_length(p_ranked_daycares, 1), 0);
  if v_n = 0 then raise exception 'rank at least one daycare'; end if;
  if (select count(distinct d) from unnest(p_ranked_daycares) d) <> v_n then
    raise exception 'rank each daycare once';
  end if;
  if exists (
    select 1 from public.waitlist_entries e
    where e.child_id = p_child and e.status = 'ineligible' and e.daycare_id = any(p_ranked_daycares)
  ) then
    raise exception 'that daycare marked this child ineligible';
  end if;

  select coalesce(max(version), 1) into v_version from public.form_schemas;
  update public.children set
    desired_start_date = p_desired_start,
    criteria_indigenous = coalesce((p_criteria->>'indigenous')::boolean, false),
    form_data = coalesce(p_form_data, '{}'),
    form_schema_version = v_version
  where id = p_child;

  insert into public.applications (child_id) values (p_child) returning id into v_app;
  foreach v_daycare in array p_ranked_daycares loop
    v_rank := v_rank + 1;
    insert into public.waitlist_entries (application_id, child_id, daycare_id, rank)
    values (v_app, p_child, v_daycare, v_rank);
  end loop;
  perform app.save_priority_answers(p_child, p_criteria, p_ranked_daycares);

  if p_request_key is not null then
    update app.application_requests set application_id = v_app
    where user_id = app.uid() and request_key = p_request_key;
  end if;

  -- IDs only in the audit; no names in notification bodies (they go by SMS).
  perform app.audit('application.submitted', format('Child %s: applied again to %s daycare(s)', p_child, v_rank));
  perform app.notify(app.uid(), 'application',
    format('Application received — you are on %s waitlist(s). No fee applies.', v_rank));
  return v_app;
end $$;

-- ------------------------------------------------------------ 2. mobile

create or replace function app.normalize_mobile(p text) returns text
language plpgsql immutable set search_path = public, app as $$
declare
  v_raw text := btrim(regexp_replace(coalesce(p, ''), '[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', ' ', 'g'));
  v_digits text;
begin
  if v_raw = '' then return null; end if;
  if v_raw !~ '^[0-9+() .-]+$' then raise exception 'mobile number not valid'; end if;
  v_digits := regexp_replace(v_raw, '[^0-9]', '', 'g');
  if left(v_raw, 1) = '+' then
    if left(v_digits, 1) = '1' then
      if v_digits ~ '^1[2-9][0-9]{9}$' then return '+' || v_digits; end if;
    elsif length(v_digits) between 8 and 15 and left(v_digits, 1) <> '0' then
      return '+' || v_digits;
    end if;
  elsif length(v_digits) = 10 and v_digits ~ '^[2-9]' then
    return '+1' || v_digits;
  elsif length(v_digits) = 11 and v_digits ~ '^1[2-9]' then
    return '+' || v_digits;
  end if;
  raise exception 'mobile number not valid';
end $$;

-- ------------------------------------------------------------- 3. answers

create or replace function app.answer_for(p_answer jsonb, p_daycare uuid) returns boolean
language sql immutable set search_path = public, app as $$
  select case jsonb_typeof(p_answer)
    when 'boolean' then p_answer::boolean
    when 'array' then exists (
      select 1 from jsonb_array_elements_text(p_answer) x
      where lower(btrim(x, '{} ')) = p_daycare::text
    )
    else false
  end
$$;

-- ----------------------------------------------- 4. numbers stored before

do $$
declare r record;
begin
  for r in select id from public.profiles where mobile is not null and mobile !~ '^\+[1-9][0-9]{7,14}$' loop
    begin
      update public.profiles set mobile = mobile where id = r.id;
    exception when others then
      raise notice 'profile % keeps its mobile number as it was: %', r.id, sqlerrm;
    end;
  end loop;
end $$;
