-- Applying for a child who already has an application (W-3, the fresh walk
-- of 2027-01-01).
--
-- The apply page asked "Who is this application for?" only about children
-- whose application had closed, so a parent who found another daycare later
-- typed the child in again, and submit_application made a second child
-- record with a second application: the same child twice on the same lists,
-- each with its own place and date. The page now leads to the open
-- application's ranking instead (rerank_application, dates kept); this
-- refuses the second record on the server too.
--
-- submit_application: unchanged from 00049 apart from the check after the
-- request key. "The same child" is the test 00041 uses for a key: the
-- caller's child with the same name (ignoring case and spaces around it)
-- and date of birth. A child whose application closed can still be typed
-- again (the page offers "apply again" instead; it makes no second place).
-- Mirrors alreadyApplying in src/domain/waitlist.ts.

create or replace function public.submit_application(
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

  -- One record per child (W-3): the same name and date of birth as one of
  -- the caller's children who already has an open application or a spot is
  -- that child. Their daycares are added through the open application's
  -- ranking; a child with a spot applies again once it ends. After the key
  -- check, so a resend still answers with its first application. The lock
  -- makes two of the caller's submissions take turns here, so both can't
  -- pass the check at once; only this function takes it, before any row.
  perform pg_advisory_xact_lock(hashtextextended('submit_application:' || app.uid()::text, 0));
  if exists (
    select 1 from public.children c join public.enrolments e on e.child_id = c.id
    where c.parent_user_id = app.uid() and lower(btrim(c.name)) = lower(btrim(p_name)) and c.dob = p_dob
      and e.status = 'active'
  ) then
    raise exception 'already enrolled';
  end if;
  if exists (
    select 1 from public.children c join public.applications a on a.child_id = c.id
    where c.parent_user_id = app.uid() and lower(btrim(c.name)) = lower(btrim(p_name)) and c.dob = p_dob
      and a.status = 'pending'
  ) then
    raise exception 'already has an open application';
  end if;

  if array_length(p_ranked_daycares, 1) is null then
    raise exception 'rank at least one daycare';
  end if;

  select coalesce(max(version), 1) into v_version from public.form_schemas;

  insert into public.children (
    parent_user_id, name, dob, desired_start_date,
    criteria_indigenous,
    form_data, form_schema_version
  ) values (
    app.uid(), p_name, p_dob, p_desired_start,
    coalesce((p_criteria->>'indigenous')::boolean, false),
    coalesce(p_form_data, '{}'), v_version
  ) returning id into v_child;

  insert into public.applications (child_id) values (v_child) returning id into v_app;

  foreach v_daycare in array p_ranked_daycares loop
    v_rank := v_rank + 1;
    insert into public.waitlist_entries (application_id, child_id, daycare_id, rank)
    values (v_app, v_child, v_daycare, v_rank);
  end loop;
  perform app.save_priority_answers(v_child, p_criteria, p_ranked_daycares);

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
