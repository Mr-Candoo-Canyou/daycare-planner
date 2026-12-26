-- A submission sent twice makes one application (from NIGHTLY.md's *Later*,
-- 2026-12-26).
--
-- On a slow connection the Apply page can give up waiting (30 s) while the
-- server goes on to save the application. Since 2026-12-26 the page
-- re-reads My family and recognises it, but when that read fails too the
-- parent is told to check My family, and nothing on the server stopped a
-- second "Submit" from making a second child record with a second
-- application. reapply already refused a second open application for the
-- same child (00031), but with an error, not the first call's answer.
--
-- Now each submission carries a request key: a random id the Apply page
-- makes once and sends again with every retry of the same submission. The
-- first call with a key records it with the application it made; a later
-- call with the same key (from the same parent) makes nothing and answers
-- with that application's id, as if it were the first. Two calls with the
-- same key at once take turns on the key's row: the second waits for the
-- first to finish, then answers with its application (or, if the first
-- failed and rolled back, goes ahead itself).
--
-- A key only ever stands for one child: reused for another child (a new
-- name or date of birth, or another child record) it is refused rather
-- than answered with the wrong application. The key is optional, so a
-- client that sends none behaves as before.
--
-- The keys live in the app schema, which PostgREST doesn't expose, with no
-- grant to any client role and RLS on with no policy: only these two
-- functions (running as their owner) read or write them. A key goes with
-- its application if that is ever deleted.

create table app.application_requests (
  user_id uuid not null,
  request_key uuid not null,
  application_id uuid references public.applications (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, request_key)
);
alter table app.application_requests enable row level security;
revoke all on app.application_requests from public, anon, authenticated;

-- ------------------------------------------------- submit_application

-- Unchanged from 00007 apart from the key.
drop function public.submit_application(text, date, date, jsonb, jsonb, uuid[]);
create function public.submit_application(
  p_name text, p_dob date, p_desired_start date,
  p_criteria jsonb, p_form_data jsonb, p_ranked_daycares uuid[],
  p_request_key uuid default null
) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  v_child uuid; v_app uuid; v_daycare uuid; v_rank int := 0; v_version int;
begin
  if app.uid() is null then raise exception 'not signed in'; end if;

  -- Seen this key before: answer with its application (00041). A second
  -- call with it waits here until the first has finished.
  if p_request_key is not null then
    insert into app.application_requests (user_id, request_key)
    values (app.uid(), p_request_key)
    on conflict do nothing;
    if not found then
      select r.application_id into v_app from app.application_requests r
      where r.user_id = app.uid() and r.request_key = p_request_key;
      if not exists (
        select 1 from public.applications a join public.children c on c.id = a.child_id
        where a.id = v_app and c.parent_user_id = app.uid()
          and lower(btrim(c.name)) = lower(btrim(p_name)) and c.dob = p_dob
      ) then
        raise exception 'request key already used';
      end if;
      return v_app;
    end if;
  end if;

  if array_length(p_ranked_daycares, 1) is null then
    raise exception 'rank at least one daycare';
  end if;

  select coalesce(max(version), 1) into v_version from public.form_schemas;

  insert into public.children (
    parent_user_id, name, dob, desired_start_date,
    criteria_sibling, criteria_indigenous, criteria_staff_child, criteria_neighbourhood,
    form_data, form_schema_version
  ) values (
    app.uid(), p_name, p_dob, p_desired_start,
    coalesce((p_criteria->>'sibling')::boolean, false),
    coalesce((p_criteria->>'indigenous')::boolean, false),
    coalesce((p_criteria->>'staffChild')::boolean, false),
    coalesce((p_criteria->>'neighbourhood')::boolean, false),
    coalesce(p_form_data, '{}'), v_version
  ) returning id into v_child;

  insert into public.applications (child_id) values (v_child) returning id into v_app;

  foreach v_daycare in array p_ranked_daycares loop
    v_rank := v_rank + 1;
    insert into public.waitlist_entries (application_id, child_id, daycare_id, rank)
    values (v_app, v_child, v_daycare, v_rank);
  end loop;

  if p_request_key is not null then
    update app.application_requests set application_id = v_app
    where user_id = app.uid() and request_key = p_request_key;
  end if;

  -- Audit details carry IDs, never child names (IT admins read this log
  -- but hold no child-level access, SPEC §3); notification bodies go over
  -- SMS/lock screens, so no names there either.
  perform app.audit('application.submitted',
    format('Child %s: applied to %s daycare(s)', v_child, v_rank));
  perform app.notify(app.uid(), 'application',
    format('Application received — you are on %s waitlist(s). No fee applies.', v_rank));
  return v_app;
end $$;

revoke execute on function public.submit_application(text, date, date, jsonb, jsonb, uuid[], uuid) from public, anon;
grant execute on function public.submit_application(text, date, date, jsonb, jsonb, uuid[], uuid) to authenticated;

-- ------------------------------------------------------------ reapply

-- Unchanged from 00031 apart from the key. The key is taken before the
-- child's lock, so a retry of the same submission gets its application back
-- instead of "already has an open application". Only calls with the same
-- key wait on the key, and they take it first, so the two locks can't
-- deadlock.
drop function public.reapply(uuid, date, jsonb, jsonb, uuid[]);
create function public.reapply(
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
    criteria_sibling = coalesce((p_criteria->>'sibling')::boolean, false),
    criteria_indigenous = coalesce((p_criteria->>'indigenous')::boolean, false),
    criteria_staff_child = coalesce((p_criteria->>'staffChild')::boolean, false),
    criteria_neighbourhood = coalesce((p_criteria->>'neighbourhood')::boolean, false),
    form_data = coalesce(p_form_data, '{}'),
    form_schema_version = v_version
  where id = p_child;

  insert into public.applications (child_id) values (p_child) returning id into v_app;
  foreach v_daycare in array p_ranked_daycares loop
    v_rank := v_rank + 1;
    insert into public.waitlist_entries (application_id, child_id, daycare_id, rank)
    values (v_app, p_child, v_daycare, v_rank);
  end loop;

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

revoke execute on function public.reapply(uuid, date, jsonb, jsonb, uuid[], uuid) from public, anon;
grant execute on function public.reapply(uuid, date, jsonb, jsonb, uuid[], uuid) to authenticated;
