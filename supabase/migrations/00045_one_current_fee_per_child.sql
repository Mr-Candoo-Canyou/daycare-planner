-- One current holding-fee record per child, enforced (NIGHTLY.md *Later*,
-- 2026-12-26). Since 00033 a child has one fee record at a time: accepting
-- reuses or renews it in place and is the only code that adds one, and
-- since 00042 two acceptances for one child take turns on the application,
-- so two can't be added at once. Code before 00033 could leave an old
-- record still "paid" past its year next to a newer one; the fee sweep
-- would then lapse the old one and release places the newer one keeps.
-- Nothing is live yet, so no such data exists; this makes the check before
-- launch automatic and keeps it true afterwards. Like 00031's
-- applications_one_open_per_child, it's a backstop: a second current
-- record is refused with an error instead of quietly coexisting.
--
-- If this migration stops with the message below, a database that ran the
-- old code has children with two current records. Which year each family
-- keeps, and what happens to the places the other one keeps, is a decision
-- about real families: make it, mark the other records lapsed, then run
-- this again.

do $$
declare v_n int;
begin
  select count(*) into v_n from (
    select child_id from public.holding_fees
    where status in ('paid', 'due')
    group by child_id having count(*) > 1
  ) x;
  if v_n > 0 then
    raise exception '% child(ren) have more than one current (paid or due) holding fee record, left by code before 00033. Decide which record each family keeps, mark the others lapsed, and run this migration again (see its header).', v_n;
  end if;
end $$;

create unique index holding_fees_one_current_per_child on public.holding_fees (child_id)
  where status in ('paid', 'due');
