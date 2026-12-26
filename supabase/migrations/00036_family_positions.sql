-- My family's positions in one call (performance, 2026-12-26). The page
-- used to wait for the family's applications and then ask for each child's
-- positions in turn (application_positions, one round trip per child,
-- about 2 s each on a slow connection). family_positions() returns every
-- active place of the caller's children, so the page asks for it alongside
-- its other reads. It only gathers application_positions() rows: the
-- parent check, the positions and the open-spot counts are unchanged.

create function public.family_positions()
returns table (
  application_id uuid, daycare_id uuid, rank int, entry_id uuid,
  list_position bigint, total_active bigint, open_spots bigint
)
language sql stable security definer set search_path = public, app as $$
  select a.id, p.daycare_id, p.rank, p.entry_id, p.list_position, p.total_active, p.open_spots
  from public.applications a
  join public.children c on c.id = a.child_id
  cross join lateral public.application_positions(a.id) p
  where c.parent_user_id = app.uid()
    and exists (select 1 from public.waitlist_entries e where e.application_id = a.id and e.status = 'active')
  order by a.id, p.rank
$$;

revoke execute on function public.family_positions() from public, anon;
grant execute on function public.family_positions() to authenticated;
