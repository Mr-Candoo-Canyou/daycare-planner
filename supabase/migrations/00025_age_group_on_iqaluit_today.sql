-- app.age_group(dob) without a date used current_date: the date in the
-- server's (or session's) time zone, not Iqaluit's. It is the "age group
-- now" on the daycare waitlist (daycare_waitlist), the funder's waitlist by
-- age group (funder_overview) and enrolled children per group (00006). For
-- the evening hours when UTC is already tomorrow, a child turning 18 or 36
-- months could show in the next group early, and disagree with the demo
-- engine. The default is now app.today() (America/Iqaluit), as availability
-- already uses. Engine twin: ageGroupFor() in src/domain/waitlist.ts, which
-- now reads a moment as its Iqaluit date.

create or replace function app.age_group(p_dob date, p_at date default app.today())
returns app.age_group language sql immutable as $$
  select case
    when (extract(year from age(p_at, p_dob)) * 12
        + extract(month from age(p_at, p_dob))) < 18 then 'infant'::app.age_group
    when (extract(year from age(p_at, p_dob)) * 12
        + extract(month from age(p_at, p_dob))) < 36 then 'toddler'::app.age_group
    else 'preschool'::app.age_group
  end
$$;
