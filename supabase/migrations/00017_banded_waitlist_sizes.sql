-- Public waitlist sizes as bands (persona review #9).
--
-- directory_waitlist_sizes() gave anyone, signed in or not, the exact number
-- of children waiting at each daycare. The funder dashboard suppresses any
-- count under 5, so the least trusted audience got the most precise figure.
-- It's replaced by directory_waitlist_bands(): 'none', 'under5', 'from5to9',
-- 'from10to19' or 'from20'. Zero stays exact: there's nobody to identify.
-- Parents still see their own child's position on the lists they're on, and
-- daycares their own list; neither comes from here.
--
-- Mirrors waitlistBand() in src/domain/waitlist.ts.

drop function public.directory_waitlist_sizes();

create function public.directory_waitlist_bands()
returns table (daycare_id uuid, band text)
language sql stable security definer set search_path = public, app as $$
  select d.id,
    case
      when n = 0 then 'none'
      when n < 5 then 'under5'
      when n < 10 then 'from5to9'
      when n < 20 then 'from10to19'
      else 'from20'
    end
  from public.daycares d
  cross join lateral (
    select count(*) as n from public.waitlist_entries e
    where e.daycare_id = d.id and e.status = 'active'
  ) c
$$;

grant execute on function public.directory_waitlist_bands() to anon, authenticated;
