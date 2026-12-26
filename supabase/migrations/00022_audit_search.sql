-- Audit log search, paging and export for the IT panel (SPEC §4.9, §7.8;
-- persona review #14).
--
-- audit_search(filter, offset, limit): one page of the log, newest first,
-- with the total that match, actor names, and every action in the log
-- (for the filter menu). audit_export(filter): every matching entry, for a
-- CSV download; the export itself is audited. IT administrators only (the
-- same audience as audit_select_it in 00003).
--
-- The filter is {actor, action, from, to}: actor is a user id or 'system'
-- (no actor: jobs such as offer expiry); from and to are days on Iqaluit's
-- calendar, both included. Mirrors searchAudit() / exportAudit() in
-- src/domain/waitlist.ts.

create function app.audit_filtered(p_filter jsonb)
returns setof public.audit_log language plpgsql stable security definer set search_path = public, app as $$
declare
  v_actor text := nullif(p_filter->>'actor', '');
  v_action text := nullif(p_filter->>'action', '');
  v_from text := nullif(p_filter->>'from', '');
  v_to text := nullif(p_filter->>'to', '');
  v_from_day date;
  v_to_day date;
begin
  if (v_from is not null and v_from !~ '^\d{4}-\d{2}-\d{2}$') or (v_to is not null and v_to !~ '^\d{4}-\d{2}-\d{2}$') then
    raise exception 'dates must be YYYY-MM-DD';
  end if;
  begin
    v_from_day := v_from::date;
    v_to_day := v_to::date;
  exception when others then
    raise exception 'dates must be YYYY-MM-DD';
  end;
  return query
    select a.* from public.audit_log a
    where (v_actor is null or (v_actor = 'system' and a.actor is null) or a.actor::text = v_actor)
      and (v_action is null or a.action = v_action)
      -- Midnight in Iqaluit, as instants, so the created_at index applies.
      and (v_from_day is null or a.created_at >= (v_from_day::timestamp at time zone 'America/Iqaluit'))
      and (v_to_day is null or a.created_at < ((v_to_day + 1)::timestamp at time zone 'America/Iqaluit'))
    order by a.created_at desc, a.id desc;
end $$;

revoke execute on function app.audit_filtered(jsonb) from public, anon, authenticated;

create function app.audit_rows(p_rows public.audit_log[])
returns jsonb language sql stable security definer set search_path = public, app as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id::text,
           'actor', coalesce(r.actor::text, 'system'),
           'actorName', coalesce(p.name, r.actor::text, 'system'),
           'action', r.action,
           'detail', r.detail,
           'at', r.created_at) order by r.ord), '[]'::jsonb)
  from unnest(p_rows) with ordinality as r(id, actor, action, detail, created_at, ord)
  left join public.profiles p on p.id = r.actor
$$;

revoke execute on function app.audit_rows(public.audit_log[]) from public, anon, authenticated;

create function public.audit_search(p_filter jsonb, p_offset int default 0, p_limit int default 50)
returns jsonb language plpgsql stable security definer set search_path = public, app as $$
declare
  v_total bigint;
  v_page public.audit_log[];
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  if p_offset is null or p_limit is null or p_offset < 0 or p_limit < 1 or p_limit > 200 then
    raise exception 'page out of range';
  end if;
  select count(*) into v_total from app.audit_filtered(p_filter);
  select coalesce(array_agg(f order by f.created_at desc, f.id desc), '{}') into v_page
    from (select * from app.audit_filtered(p_filter) offset p_offset limit p_limit) f;
  return jsonb_build_object(
    'total', v_total,
    'rows', app.audit_rows(v_page),
    'actions', coalesce((select jsonb_agg(distinct action order by action) from public.audit_log), '[]'::jsonb));
end $$;

create function public.audit_export(p_filter jsonb)
returns jsonb language plpgsql security definer set search_path = public, app as $$
declare
  v_rows public.audit_log[];
  v_filters text;
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  select coalesce(array_agg(f order by f.created_at desc, f.id desc), '{}') into v_rows
    from app.audit_filtered(p_filter) f;
  v_filters := concat_ws(', ',
    'actor=' || nullif(p_filter->>'actor', ''),
    'action=' || nullif(p_filter->>'action', ''),
    'from=' || nullif(p_filter->>'from', ''),
    'to=' || nullif(p_filter->>'to', ''));
  perform app.audit('audit.exported', format('Audit log exported: %s entries%s',
    coalesce(array_length(v_rows, 1), 0),
    case when v_filters = '' then '' else '; filters: ' || v_filters end));
  return app.audit_rows(v_rows);
end $$;

revoke execute on function public.audit_search(jsonb, int, int) from public, anon;
revoke execute on function public.audit_export(jsonb) from public, anon;
grant execute on function public.audit_search(jsonb, int, int) to authenticated;
grant execute on function public.audit_export(jsonb) to authenticated;
