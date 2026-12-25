-- Re-rank an open application, and apply again after one closed
-- (SPEC §4.2.1(5) and §4.2.4; persona review #4).
--
--   rerank_application(application, daycares[]): the new order. It must
--     still include every daycare the child is waiting at (leaving a list is
--     withdraw_application(), with its own confirmation); it may add daycares
--     the application has never had. Existing places keep date_added, so a
--     new order never costs a place, and daycares never see rank anyway
--     (§5). A new daycare starts a place dated now. A daycare the
--     application already left can't come back in it: rejoining means
--     reapplying (§4.2.4), and (application_id, daycare_id) is unique.
--   reapply(child, start, criteria, form_data, daycares[]): a new
--     application on the same child record, for a child whose applications
--     are all closed and who has no spot. Every place starts now; the closed
--     application's places stay released. The start date and the priority
--     and form answers are updated, since they may have changed.
--   Neither adds a daycare that marked this child ineligible on an earlier
--     place: "ineligible for their centre" (§4.3) outlasts the application
--     it was made on (asked Will to confirm).
--
-- A child can now have several applications over time, at most one open.
-- The adapters show the most recent. Mirrors rerankApplication and reapply
-- in src/domain/waitlist.ts.

create function public.rerank_application(p_application uuid, p_daycares uuid[])
returns void language plpgsql security definer set search_path = public, app as $$
declare
  v_app public.applications%rowtype;
  v_daycare uuid; v_rank int := 0; v_added int := 0; v_n int;
begin
  select * into v_app from public.applications where id = p_application for update;
  if not found or not app.is_parent_of(v_app.child_id) then raise exception 'not your application'; end if;
  if v_app.status <> 'pending' then raise exception 'application not open'; end if;
  v_n := coalesce(array_length(p_daycares, 1), 0);
  if v_n = 0 or (select count(distinct d) from unnest(p_daycares) d) <> v_n then
    raise exception 'rank each daycare once';
  end if;
  if exists (
    select 1 from public.waitlist_entries e
    where e.application_id = p_application and e.status = 'active' and not (e.daycare_id = any(p_daycares))
  ) then
    raise exception 'every current waitlist must stay ranked';
  end if;
  if exists (
    select 1 from public.waitlist_entries e
    where e.application_id = p_application and e.status <> 'active' and e.daycare_id = any(p_daycares)
  ) then
    raise exception 'this application has already left that waitlist';
  end if;
  if exists (
    select 1 from public.waitlist_entries e
    where e.child_id = v_app.child_id and e.status = 'ineligible' and e.daycare_id = any(p_daycares)
  ) then
    raise exception 'that daycare marked this child ineligible';
  end if;

  foreach v_daycare in array p_daycares loop
    v_rank := v_rank + 1;
    update public.waitlist_entries set rank = v_rank
    where application_id = p_application and daycare_id = v_daycare;
    if not found then
      insert into public.waitlist_entries (application_id, child_id, daycare_id, rank)
      values (p_application, v_app.child_id, v_daycare, v_rank);
      v_added := v_added + 1;
    end if;
  end loop;

  -- Places no longer on a list sort after the ranked ones.
  update public.waitlist_entries e set rank = v_n + s.n
  from (
    select x.id, row_number() over (order by x.rank, x.date_added) as n
    from public.waitlist_entries x
    where x.application_id = p_application and x.status <> 'active'
  ) s
  where e.id = s.id;

  perform app.audit('application.reranked',
    format('Application %s: ranked %s daycare(s), %s new', p_application, v_n, v_added));
end $$;

create function public.reapply(
  p_child uuid, p_desired_start date, p_criteria jsonb, p_form_data jsonb, p_ranked_daycares uuid[]
) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  v_app uuid; v_daycare uuid; v_rank int := 0; v_version int; v_n int;
begin
  if not app.is_parent_of(p_child) then raise exception 'not your child'; end if;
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

  -- IDs only in the audit; no names in notification bodies (they go by SMS).
  perform app.audit('application.submitted', format('Child %s: applied again to %s daycare(s)', p_child, v_rank));
  perform app.notify(app.uid(), 'application',
    format('Application received — you are on %s waitlist(s). No fee applies.', v_rank));
  return v_app;
end $$;

revoke execute on function public.rerank_application(uuid, uuid[]) from public, anon;
revoke execute on function public.reapply(uuid, date, jsonb, jsonb, uuid[]) from public, anon;
grant execute on function public.rerank_application(uuid, uuid[]) to authenticated;
grant execute on function public.reapply(uuid, date, jsonb, jsonb, uuid[]) to authenticated;
