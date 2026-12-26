-- Defence in depth. 00003 granted every function then in schema app to the
-- client roles, and functions created later are executable by PUBLIC by
-- default. PostgREST exposes only the public schema, so clients can't call
-- app.* directly today, but these security-definer helpers write data or
-- read past RLS, so nobody but their owner (and the definer functions that
-- call them) should be able to run them:
--   audit          writes an audit entry under the caller's name
--   notify         sends a notification to any user
--   release_entry  takes any child off any waitlist
--   ordered_entries, tier_index, tier_label
--                  a daycare's waitlist order and the tier of any child
-- The RLS predicates (uid, has_grant, works_at, is_parent_of, is_it_admin,
-- is_funder, daycare_knows_child, entry_daycare) stay granted: policies run
-- them as the caller. Pure helpers (age_group, today, suppress_small, …)
-- stay too. A DB test now fails if a new definer helper is left open.

revoke execute on function app.audit(text, text) from public, anon, authenticated;
revoke execute on function app.notify(uuid, text, text) from public, anon, authenticated;
revoke execute on function app.release_entry(uuid) from public, anon, authenticated;
revoke execute on function app.ordered_entries(uuid) from public, anon, authenticated;
revoke execute on function app.tier_index(uuid, uuid) from public, anon, authenticated;
revoke execute on function app.tier_label(uuid, uuid) from public, anon, authenticated;
