-- Role grants from the IT panel (SPEC §4.9, §7.5; persona review #6).
--
-- grant_role(user, role, daycare) and revoke_role(user, role, daycare):
-- IT administrators only. Parents sign up themselves, so 'parent' isn't
-- granted or revoked here. Daycare roles (staff, daycare_admin) name a
-- daycare; funder and it_admin don't. Two IT administrators must remain
-- (§7.5: no single point of failure), and nobody removes their own IT
-- role. Every change is audited with IDs only.
--
-- role_grants_write (00003) still lets IT write the table directly; the
-- panel goes through these so the rules and the audit entry always apply.
-- Mirrors grantRole / revokeRole in src/domain/waitlist.ts.

create function app.check_grant_scope(p_role app.role, p_daycare uuid) returns void
language plpgsql stable set search_path = public, app as $$
begin
  if p_role = 'parent' then raise exception 'parents sign up themselves'; end if;
  if (p_role in ('staff', 'daycare_admin')) <> (p_daycare is not null) then
    raise exception 'daycare roles need a daycare; other roles take none';
  end if;
  if p_daycare is not null and not exists (select 1 from public.daycares where id = p_daycare) then
    raise exception 'unknown daycare';
  end if;
end $$;

revoke execute on function app.check_grant_scope(app.role, uuid) from public, anon, authenticated;

create function public.grant_role(p_user uuid, p_role app.role, p_daycare uuid default null)
returns void language plpgsql security definer set search_path = public, app as $$
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  perform app.check_grant_scope(p_role, p_daycare);
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'no such user'; end if;
  if exists (
    select 1 from public.role_grants
    where user_id = p_user and role = p_role and daycare_id is not distinct from p_daycare
  ) then
    raise exception 'already has that role';
  end if;
  insert into public.role_grants (user_id, role, daycare_id) values (p_user, p_role, p_daycare);
  perform app.audit('role.granted',
    format('User %s: %s%s', p_user, p_role, coalesce(' at daycare ' || p_daycare, '')));
end $$;

create function public.revoke_role(p_user uuid, p_role app.role, p_daycare uuid default null)
returns void language plpgsql security definer set search_path = public, app as $$
begin
  if not app.is_it_admin() then raise exception 'IT administrator role required'; end if;
  perform app.check_grant_scope(p_role, p_daycare);
  if p_role = 'it_admin' and p_user = app.uid() then
    raise exception 'you can’t remove your own IT administrator role';
  end if;
  if p_role = 'it_admin' and (select count(distinct user_id) from public.role_grants where role = 'it_admin') <= 2 then
    raise exception 'at least two IT administrators are required';
  end if;
  delete from public.role_grants
  where user_id = p_user and role = p_role and daycare_id is not distinct from p_daycare;
  if not found then raise exception 'no such role'; end if;
  perform app.audit('role.revoked',
    format('User %s: %s%s', p_user, p_role, coalesce(' at daycare ' || p_daycare, '')));
end $$;

revoke execute on function public.grant_role(uuid, app.role, uuid) from public, anon;
revoke execute on function public.revoke_role(uuid, app.role, uuid) from public, anon;
grant execute on function public.grant_role(uuid, app.role, uuid) to authenticated;
grant execute on function public.revoke_role(uuid, app.role, uuid) to authenticated;
