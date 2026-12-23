-- Daycare waitlist rows carry the index of the child's priority tier, so the
-- page can tell where one tier ends and the next begins (UX-1, UX-8).
-- Manual reordering only works inside a tier (§4.3): move_entry() quietly
-- does nothing at a boundary, and the page now disables those arrows and
-- says why instead. Labels can't be used for this: an admin may give two
-- tiers the same label.
--
-- tier_index: 0 for the first tier in the daycare's rules; the number of
-- tiers for a child who matches none (they sort last). Mirrors
-- tierIndexFor() in src/domain/waitlist.ts. Daycares already see each
-- child's tier label and their own rules, so this reveals nothing new (§5).
--
-- The open offer's expiry isn't added here: daycare staff already read
-- their own offers under offers_select_daycare (00003).

drop function public.daycare_waitlist(uuid);

create function public.daycare_waitlist(p_daycare uuid)
returns table (
  entry_id uuid, child_id uuid, child_name text,
  age_group app.age_group, tier_label text,
  date_added timestamptz, flagged boolean, has_open_offer boolean,
  list_position bigint, passed_over boolean, next_eligible boolean,
  tier_index int
)
language plpgsql stable security definer set search_path = public, app as $$
declare v_next uuid;
begin
  if not app.works_at(p_daycare) then raise exception 'not your daycare'; end if;
  v_next := app.next_eligible_entry(p_daycare);
  return query
  select o.entry_id, o.child_id, c.name,
    app.age_group(c.dob), app.tier_label(p_daycare, o.child_id),
    e.date_added, e.flagged,
    exists (select 1 from public.offers ofr
            where ofr.waitlist_entry_id = o.entry_id and ofr.status = 'open'),
    o.list_position,
    e.skip_next_offer,
    o.entry_id is not distinct from v_next,
    app.tier_index(p_daycare, o.child_id)
  from app.ordered_entries(p_daycare) o
  join public.waitlist_entries e on e.id = o.entry_id
  join public.children c on c.id = o.child_id
  order by o.list_position;
end $$;
