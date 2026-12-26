-- Fixes from a second independent review (2026-12-26) of 00035. Both were
-- reproduced on PostgreSQL 16 before fixing; see NIGHTLY.md.
--
-- 1. A spurious renewal reminder. 00035 moved the sweep's row lock from its
--    driving query to a per-fee select that re-checked only the status. A
--    fee renewed (or paid again at an acceptance) while the run was busy
--    elsewhere then looked like a paid fee never reminded: the family got
--    "due for renewal" for a year that had just started, and next year's
--    reminder was lost. The per-fee select now repeats the whole window.
-- 2. A remaining deadlock with accept_offer and decline_offer, through the
--    offer row: lapsing a fee releases its places, which supersedes their
--    open offers, while accepting or declining locks the offer first.
--    Lapsing now takes those offers with NOWAIT first; if a family is
--    answering one, that fee waits for the next run.
--
-- sweep_holding_fees is otherwise unchanged from 00035.

create or replace function public.sweep_holding_fees()
returns int language plpgsql security definer set search_path = public, app as $$
declare
  v_id uuid;
  v_fee record;
  v_grace interval;
  v_kept int;
  v_parent uuid;
  v_entry record;
  v_count int := 0;
begin
  -- A family acting on its fee or places right now goes first (00035):
  -- this waits at most half a second for any lock, then leaves that fee to
  -- the next run. Each fee is its own step, so one can't undo the others.
  perform set_config('lock_timeout', '500ms', true);
  select make_interval(hours => 24 * grace_days) into v_grace from public.settings;
  for v_id in
    select h.id from public.holding_fees h
    where h.status in ('paid', 'due') and h.term_end - interval '720 hours' <= now()
    order by h.term_end
  loop
   begin
    select h.id, h.child_id, h.status, h.term_end, h.reminded_at into v_fee
    from public.holding_fees h
    -- The whole condition again, on the row as it is now (00037): a fee
    -- renewed or paid again since the list was made is out of the window.
    where h.id = v_id and h.status in ('paid', 'due') and h.term_end - interval '720 hours' <= now()
    for update skip locked;
    continue when not found;
    v_kept := app.fee_kept_count(v_fee.id);
    select parent_user_id into v_parent from public.children where id = v_fee.child_id;
    if now() >= v_fee.term_end + v_grace then
      -- A family answering an offer at a place this fee keeps goes first
      -- (00037): take those offers now or not at all. Releasing a place
      -- supersedes its open offer, and accept_offer and decline_offer lock
      -- the offer before anything else, so waiting here could deadlock.
      perform 1 from public.offers o
      join public.holding_fee_entries fe on fe.entry_id = o.waitlist_entry_id
      where fe.holding_fee_id = v_fee.id and o.status = 'open'
      for update of o nowait;
      update public.holding_fees set status = 'lapsed' where id = v_fee.id;
      for v_entry in
        select fe.entry_id from public.holding_fee_entries fe
        join public.waitlist_entries e on e.id = fe.entry_id
        where fe.holding_fee_id = v_fee.id and e.status = 'active'
      loop
        perform app.release_entry(v_entry.entry_id);
      end loop;
      perform app.audit('holdingFee.lapsed',
        format('Holding fee %s lapsed after its grace period; retained entries released', v_fee.id));
      if v_kept > 0 then
        perform app.notify(v_parent, 'fee_lapsed',
          'Your holding fee was not renewed, so your child is off the waitlists it kept. Their daycare spot stays as it is.');
      end if;
    elsif v_fee.status = 'paid' and now() >= v_fee.term_end then
      update public.holding_fees set status = 'due' where id = v_fee.id;
      if v_kept > 0 then
        perform app.notify(v_parent, 'fee_due', format(
          'Your holding fee year has ended. Renew it by %s or your child comes off the waitlists you chose to keep. Their daycare spot stays as it is.',
          app.offer_deadline_text(v_fee.term_end + v_grace)));
      end if;
    elsif v_fee.status = 'paid' and v_fee.reminded_at is null and v_kept > 0 then
      update public.holding_fees set reminded_at = now() where id = v_fee.id;
      perform app.notify(v_parent, 'fee_renewal', format(
        'Your holding fee is due for renewal. Renew it by %s to keep your child on the waitlists you chose to keep. Sign in to renew.',
        app.offer_deadline_text(v_fee.term_end)));
    else
      continue;
    end if;
    v_count := v_count + 1;
   exception when lock_not_available or deadlock_detected then
    null; -- this fee waits for the next run
   end;
  end loop;
  return v_count;
end $$;
