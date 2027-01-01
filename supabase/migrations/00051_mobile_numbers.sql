-- Mobile numbers, stored one way (W-2, the fresh walk of 2027-01-01).
--
-- Texts are the first channel for a spot offer (SPEC §4.2.3), and until now
-- nothing in the app let anyone give a mobile number. "Your details" does
-- now, writing profiles.mobile directly (00003 already grants the column to
-- its owner). People type numbers every way ("867-222-0001", "(867) 222
-- 0001", "1 867 …"), and the notify function hands the column to the SMS
-- provider as it is, so a trigger stores it as E.164 ("+18672220001") and
-- refuses what isn't a phone number, however the row is written.
--
--   app.normalize_mobile(text): '' or spaces → null; a leading + keeps the
--     country code (8–15 digits, no leading 0); otherwise 10 digits with an
--     area code starting 2–9 get +1, as do 11 digits starting 1. Anything
--     else: "mobile number not valid".
--   Before insert, and before an update that sets mobile. Rows stored
--     earlier are left as they are until their mobile is next written.
--
-- Mirrors normalizeMobile in src/domain/phone.ts (the same cases in both
-- tests).

create function app.normalize_mobile(p text) returns text
language plpgsql immutable set search_path = public, app as $$
declare
  v_raw text := btrim(coalesce(p, ''));
  v_digits text;
begin
  if v_raw = '' then return null; end if;
  if v_raw !~ '^[0-9+()[:space:].-]+$' then raise exception 'mobile number not valid'; end if;
  v_digits := regexp_replace(v_raw, '[^0-9]', '', 'g');
  if left(v_raw, 1) = '+' then
    if length(v_digits) between 8 and 15 and left(v_digits, 1) <> '0' then return '+' || v_digits; end if;
  elsif length(v_digits) = 10 and v_digits ~ '^[2-9]' then
    return '+1' || v_digits;
  elsif length(v_digits) = 11 and v_digits ~ '^1[2-9]' then
    return '+' || v_digits;
  end if;
  raise exception 'mobile number not valid';
end $$;

create function app.profiles_mobile() returns trigger
language plpgsql set search_path = public, app as $$
begin
  new.mobile := app.normalize_mobile(new.mobile);
  return new;
end $$;

create trigger profiles_mobile before insert or update of mobile on public.profiles
  for each row execute function app.profiles_mobile();
