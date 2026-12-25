-- The applicant view for daycares (SPEC §4.3, UX-8): "Admins view each
-- applicant's profile with only information relevant to their centre";
-- staff "can view and manage only children who have applied to their own
-- centre" (§3).
--
-- daycare_applicant(entry) returns, for one child on the caller's waitlist:
-- name, date of birth, desired start date, age group now and on the start
-- date, the self-declared priority criteria (they decide the tier), the
-- answers to the IT-managed form's own questions, and the date added.
-- Never the parent's ranking, other daycares, the parent's identity, or the
-- daycare's own reason for anything.
--
-- Only while the place is active: once a family leaves the list (or the
-- child is marked ineligible), this view refuses. "Not on your list" is the
-- one error for every refusal, so it tells nobody whether a place exists.
--
-- The broader direct read of public.children that children_select still
-- gives staff (any child ever on their list) is left as it is for now: how
-- long a daycare keeps a family's record after they leave is an open
-- question for Will (NIGHTLY.md). Once answered, that policy can narrow,
-- and this function is all the page needs.
--
-- Mirrors getApplicant in src/backend/local.ts.

create function public.daycare_applicant(p_entry uuid)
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
    c.criteria_sibling, c.criteria_indigenous, c.criteria_staff_child, c.criteria_neighbourhood,
    c.form_data, v_entry.date_added
  from public.children c where c.id = v_entry.child_id;
end $$;

-- Signed-in users only; the function checks the daycare itself.
revoke execute on function public.daycare_applicant(uuid) from public, anon;
grant execute on function public.daycare_applicant(uuid) to authenticated;
