-- Priority answers per daycare (W-1, the fresh walk of 2027-01-01).
--
-- The form's "Sibling currently enrolled at a daycare you are applying to",
-- "Parent works at a daycare you are applying to" and "Resident of the
-- daycare's neighbourhood" were one yes/no per child
-- (children.criteria_sibling, criteria_staff_child, criteria_neighbourhood),
-- and every daycare's tier matched it as is: one tick gave the child that
-- priority at every daycare the family ranked. A parent working at one
-- daycare was "children of staff" at all of them. Each of the three is
-- about a particular daycare, so each is now answered per daycare:
--
--   public.priority_answers (child, daycare, sibling, staff_child,
--     neighbourhood): one row per daycare the family has answered for. Only
--     the parent can read it: together the rows name the family's other
--     daycares, which no daycare may see (SPEC §5). Nobody writes it
--     directly; submit_application, reapply and rerank_application do,
--     through app.save_priority_answers().
--   app.tier_index(): sibling, staff and neighbourhood tiers match the
--     answer for that daycare. Community membership is about the child, so
--     it stays on children.criteria_indigenous and counts everywhere.
--   daycare_applicant(): the same columns as before, now the answers for
--     the caller's own daycare only.
--   p_criteria: {"indigenous": true, "sibling": [daycare ids], "staffChild":
--     [...], "neighbourhood": [...]}. A daycare not ranked in that call is
--     ignored. A plain true, the old shape, means every daycare ranked in
--     that call, so an older client behaves as before.
--   rerank_application(application, daycares, criteria default '{}'): the
--     answers for the daycares it adds; answers already given don't change.
--
-- Existing answers: a yes becomes a yes at every daycare the child has a
-- place at (any status), so no list's order changes; the demo's
-- upgradeCriteria() does the same. The three old columns are dropped.
--
-- Mirrors tierIndexFor, withAnswers and rerankApplication in
-- src/domain/waitlist.ts.

create table public.priority_answers (
  child_id uuid not null references public.children(id) on delete cascade,
  daycare_id uuid not null references public.daycares(id) on delete cascade,
  sibling boolean not null default false,
  staff_child boolean not null default false,
  neighbourhood boolean not null default false,
  primary key (child_id, daycare_id)
);
create index priority_answers_daycare_idx on public.priority_answers (daycare_id);

alter table public.priority_answers enable row level security;
create policy priority_answers_select_parent on public.priority_answers
  for select using (app.is_parent_of(child_id));
revoke all on public.priority_answers from public, anon, authenticated;
grant select on public.priority_answers to authenticated;
grant all on public.priority_answers to service_role;

insert into public.priority_answers (child_id, daycare_id, sibling, staff_child, neighbourhood)
select distinct e.child_id, e.daycare_id, c.criteria_sibling, c.criteria_staff_child, c.criteria_neighbourhood
from public.waitlist_entries e
join public.children c on c.id = e.child_id
where c.criteria_sibling or c.criteria_staff_child or c.criteria_neighbourhood
on conflict do nothing;

-- ------------------------------------------------------------- helpers

-- One answer for one daycare: a list of daycare ids, or the old plain
-- true/false, which counts for every daycare in the call.
create function app.answer_for(p_answer jsonb, p_daycare uuid) returns boolean
language sql immutable set search_path = public, app as $$
  select case jsonb_typeof(p_answer)
    when 'boolean' then p_answer::boolean
    when 'array' then p_answer ? p_daycare::text
    else false
  end
$$;

-- The answers for `p_daycares`; other daycares keep what they had.
create function app.save_priority_answers(p_child uuid, p_criteria jsonb, p_daycares uuid[])
returns void language plpgsql security definer set search_path = public, app as $$
declare v_daycare uuid;
begin
  foreach v_daycare in array coalesce(p_daycares, '{}') loop
    insert into public.priority_answers (child_id, daycare_id, sibling, staff_child, neighbourhood)
    values (
      p_child, v_daycare,
      app.answer_for(p_criteria->'sibling', v_daycare),
      app.answer_for(p_criteria->'staffChild', v_daycare),
      app.answer_for(p_criteria->'neighbourhood', v_daycare)
    )
    on conflict (child_id, daycare_id) do update set
      sibling = excluded.sibling,
      staff_child = excluded.staff_child,
      neighbourhood = excluded.neighbourhood;
  end loop;
end $$;
revoke execute on function app.save_priority_answers(uuid, jsonb, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------- tier_index

-- Unchanged from 00002 apart from reading the three answers for this
-- daycare. Keeps 00024's revoke (create or replace keeps grants).
create or replace function app.tier_index(p_daycare uuid, p_child uuid)
returns int language sql stable security definer set search_path = public, app as $$
  select coalesce(
    (
      select t.ord from (
        select dt.kind, row_number() over (order by dt.sort_order) - 1 as ord
        from public.daycare_tiers dt where dt.daycare_id = p_daycare
      ) t
      join public.children c on c.id = p_child
      left join public.priority_answers pa on pa.child_id = p_child and pa.daycare_id = p_daycare
      where case t.kind
        when 'sibling' then coalesce(pa.sibling, false)
        when 'indigenous' then c.criteria_indigenous
        when 'staff_child' then coalesce(pa.staff_child, false)
        when 'neighbourhood' then coalesce(pa.neighbourhood, false)
        when 'general' then true
      end
      order by t.ord
      limit 1
    ),
    (select count(*)::int from public.daycare_tiers where daycare_id = p_daycare)
  )
$$;

-- ------------------------------------------------- submit_application

-- Unchanged from 00041 apart from where the answers go.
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

-- ------------------------------------------------------------ reapply

-- Unchanged from 00041 apart from where the answers go: the daycares
-- ranked now get the new answers, others keep theirs.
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

-- ------------------------------------------------- rerank_application

-- Unchanged from 00015 apart from the answers for the daycares it adds.
-- A new parameter, so the old signature goes (PostgREST must not pick it).
drop function public.rerank_application(uuid, uuid[]);
create function public.rerank_application(p_application uuid, p_daycares uuid[], p_criteria jsonb default '{}')
returns void language plpgsql security definer set search_path = public, app as $$
declare
  v_app public.applications%rowtype;
  v_daycare uuid; v_rank int := 0; v_added int := 0; v_n int;
  v_new uuid[] := '{}';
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
      v_new := v_new || v_daycare;
    end if;
  end loop;
  perform app.save_priority_answers(v_app.child_id, coalesce(p_criteria, '{}'), v_new);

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

revoke execute on function public.rerank_application(uuid, uuid[], jsonb) from public, anon;
grant execute on function public.rerank_application(uuid, uuid[], jsonb) to authenticated;

-- ---------------------------------------------------- daycare_applicant

-- Unchanged from 00013 apart from the three answers: this daycare's only.
create or replace function public.daycare_applicant(p_entry uuid)
returns table (
  entry_id uuid, child_name text, dob date, desired_start_date date,
  age_group_now app.age_group, age_group_needed app.age_group,
  criteria_sibling boolean, criteria_indigenous boolean,
  criteria_staff_child boolean, criteria_neighbourhood boolean,
  form_data jsonb, date_added timestamptz
)
language plpgsql stable security definer set search_path = public, app as $$
declare v_entry public.waitlist_entries%rowtype;
begin
  select * into v_entry from public.waitlist_entries where id = p_entry;
  if not found or v_entry.status <> 'active' or not app.works_at(v_entry.daycare_id) then
    raise exception 'not on your waitlist';
  end if;
  return query
  select v_entry.id, c.name, c.dob, c.desired_start_date,
    app.age_group(c.dob, app.today()),
    app.age_group_needed(c.dob, c.desired_start_date),
    coalesce(pa.sibling, false), c.criteria_indigenous, coalesce(pa.staff_child, false), coalesce(pa.neighbourhood, false),
    c.form_data, v_entry.date_added
  from public.children c
  left join public.priority_answers pa on pa.child_id = c.id and pa.daycare_id = v_entry.daycare_id
  where c.id = v_entry.child_id;
end $$;

-- ------------------------------------------------------ the old columns

alter table public.children
  drop column criteria_sibling,
  drop column criteria_staff_child,
  drop column criteria_neighbourhood;
