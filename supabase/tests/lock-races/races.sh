#!/bin/bash
# Lock-order races, with two real connections (PGlite has one). Each
# scenario has a "gate" (a superuser transaction) hold one lock for 1.5 s
# so two calls reach the interleaving that used to deadlock, then let go.
# Expect "=> no deadlock" everywhere since 00046; on a database set up to
# 00041, D1-D8 and R6-R8 deadlock; up to 00042, R6-R8; up to 00043, R7 and
# R8; up to 00045, R8 (R9, the rules race, needs 00053; R10, the form race, 00054; R11, a daycare's profile, 00055). Set deadlock_timeout low (e.g. 200ms) on the server
# so a deadlock shows before the gate lets go. Usage, after setup.sh:
#   supabase/tests/lock-races/races.sh idn_races
DB=$1
[ -n "$DB" ] || { echo "usage: races.sh <database>"; exit 2; }
P="psql -d $DB -X -A -t -q"
OUT=$(mktemp -d)
PAR=00000000-0000-4000-8000-0000000000c1; ADM=00000000-0000-4000-8000-0000000000c2; ADM2=00000000-0000-4000-8000-0000000000c3
D1=20000000-0000-4000-8000-000000000001; D2=20000000-0000-4000-8000-000000000002; D3=20000000-0000-4000-8000-000000000003
as() { printf "set role authenticated; select set_config('test.uid', '%s', false) \\\\g /dev/null\n%s\n" "$1" "$2"; }
run() { # name uid sql   (background)
  if [ "$2" = super ]; then printf '%s\n' "$3" | $P > $OUT/$1 2>&1 & else as "$2" "$3" | $P > $OUT/$1 2>&1 & fi
}
gate() { run gate super "begin; $1; select pg_sleep(1.5); commit;"; sleep 0.4; }
show() { # name label
  local r; r=$(grep -E 'ERROR' $OUT/$1 | head -1 | sed 's/^psql:[^E]*//'); [ -z "$r" ] && r="ok"
  echo "   $2: $r"
}
verdict() { if grep -q 'deadlock detected' $OUT/t1 $OUT/t2 2>/dev/null; then echo "   => DEADLOCK"; else echo "   => no deadlock"; fi; }
fam() { $P -c "select app||' '||coalesce(e1::text,'-')||' '||coalesce(e2::text,'-')||' '||coalesce(e3::text,'-') from t.family(array[$1]::uuid[])"; }

echo "D1. accepting two offers for one child at once (two tabs)"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O1=$($P -c "select t.offer('$E1')"); O2=$($P -c "select t.offer('$E2')")
gate "select 1 from applications where id = '$A' for update"
run t1 $PAR "select public.accept_offer('$O1', '{}')"; sleep 0.2
run t2 $PAR "select public.accept_offer('$O2', '{}')"; wait
show t1 "accept 1st choice"; show t2 "accept 2nd choice"; verdict

echo "D2. accepting an offer while leaving every list (two tabs)"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O2=$($P -c "select t.offer('$E2')")
gate "select 1 from applications where id = '$A' for update"
run t1 $PAR "select public.accept_offer('$O2', '{}')"; sleep 0.2
run t2 $PAR "select public.withdraw_application('$A', null)"; wait
show t1 "accept"; show t2 "withdraw"; verdict

echo "D3. leaving every list while re-ranking (two tabs)"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O2=$($P -c "select t.offer('$E2')")
gate "select 1 from offers where id = '$O2' for update"
run t1 $PAR "select public.withdraw_application('$A', null)"; sleep 0.2
run t2 $PAR "select public.rerank_application('$A', array['$D2','$D1']::uuid[])"; wait
show t1 "withdraw"; show t2 "re-rank"; verdict

echo "D4. stopping the holding fee while accepting an offer at a kept place (two tabs)"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O2=$($P -c "select t.offer('$E2')")
as $PAR "select public.accept_offer('$O2', array['$E1']::uuid[])" | $P >/dev/null
F=$($P -c "select id from holding_fees where child_id = (select child_id from applications where id = '$A')")
O1=$($P -c "select t.offer('$E1')")
gate "select 1 from applications where id = '$A' for update"
run t1 $PAR "select public.accept_offer('$O1', '{}')"; sleep 0.2
run t2 $PAR "select public.lapse_holding_fee('$F')"; wait
show t1 "accept at kept place"; show t2 "stop the fee"; verdict

echo "D5. a daycare marking the only list ineligible while the family re-ranks"
read A E1 _ _ <<< "$(fam "'$D1'")"
gate "select 1 from daycares where id = '$D2' for update"
run t1 $PAR "select public.rerank_application('$A', array['$D2','$D1']::uuid[])"; sleep 0.2
run t2 $ADM "select public.mark_ineligible('$E1', 'Outside our area')"; wait
show t1 "re-rank adding D2"; show t2 "mark ineligible"; verdict

echo "D6. declining the only list's offer while re-ranking (two tabs)"
read A E1 _ _ <<< "$(fam "'$D1'")"; O1=$($P -c "select t.offer('$E1')")
gate "select 1 from daycares where id = '$D2' for update"
run t1 $PAR "select public.rerank_application('$A', array['$D2','$D1']::uuid[])"; sleep 0.2
run t2 $PAR "select public.decline_offer('$O1')"; wait
show t1 "re-rank adding D2"; show t2 "decline"; verdict

echo "D7. the hourly expiry (second miss, only list) while the family re-ranks"
read A E1 _ _ <<< "$(fam "'$D1'")"
O1=$($P -c "select t.offer('$E1')"); $P -c "update offers set expires_at = now() - interval '1 minute' where id = '$O1'; set role service_role; select public.expire_offers();" >/dev/null
O1=$($P -c "select t.offer('$E1')"); $P -c "update offers set expires_at = now() - interval '1 minute' where id = '$O1'" >/dev/null
gate "select 1 from daycares where id = '$D2' for update"
run t1 $PAR "select public.rerank_application('$A', array['$D2','$D1']::uuid[])"; sleep 0.2
run t2 super "set role service_role; select public.expire_offers();"; wait
show t1 "re-rank adding D2"; show t2 "expire_offers"; verdict
echo "   offer afterwards: $($P -c "select status from offers where id = '$O1'")"
$P -c "set role service_role; select public.expire_offers();" >/dev/null
echo "   after the next run: offer $($P -c "select status from offers where id = '$O1'"), place $($P -c "select status from waitlist_entries where id = '$E1'"), application $($P -c "select status from applications where id = '$A'")"

echo "D8. two admins reordering the same tier at once"
read _ EA _ _ <<< "$(fam "'$D3'")"; read _ EB _ _ <<< "$(fam "'$D3'")"; read _ EC _ _ <<< "$(fam "'$D3'")"
gate "select 1 from waitlist_entries where id in ('$EA', '$EB') for update"
run t1 $ADM "select public.move_entry('$EA', 1)"
run t2 $ADM2 "select public.move_entry('$EB', 1)"; wait
show t1 "move A down"; show t2 "move B down"; verdict

echo "R1 (00039). a daycare marks a place ineligible while the family answers its offer"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O1=$($P -c "select t.offer('$E1')")
gate "select 1 from applications where id = '$A' for update"
run t1 $PAR "select public.accept_offer('$O1', '{}')"; sleep 0.2
run t2 $ADM "select public.mark_ineligible('$E1', 'x')"; wait
show t1 "accept"; show t2 "mark ineligible"; verdict

echo "R2 (00040). the family accepts one offer while another daycare marks the child ineligible"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O1=$($P -c "select t.offer('$E1')"); O2=$($P -c "select t.offer('$E2')")
gate "select 1 from offers where id = '$O2' for update"
run t1 $PAR "select public.accept_offer('$O1', '{}')"; sleep 0.2
run t2 $ADM "select public.mark_ineligible('$E2', 'x')"; wait
show t1 "accept D1 (releases D2)"; show t2 "D2 marks ineligible"; verdict

echo "R3 (00040). the family leaves a list while that daycare marks the child ineligible"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O2=$($P -c "select t.offer('$E2')")
gate "select 1 from offers where id = '$O2' for update"
run t1 $PAR "select public.withdraw_application('$A', null)"; sleep 0.2
run t2 $ADM "select public.mark_ineligible('$E1', 'x')"; wait
show t1 "withdraw"; show t2 "mark ineligible"; verdict

echo "R4 (00035/00037). the fee sweep lapses a fee while the family accepts an offer at a kept place"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O2=$($P -c "select t.offer('$E2')")
as $PAR "select public.accept_offer('$O2', array['$E1']::uuid[])" | $P >/dev/null
F=$($P -c "select id from holding_fees where child_id = (select child_id from applications where id = '$A')")
O1=$($P -c "select t.offer('$E1')")
$P -c "update holding_fees set term_end = now() - interval '30 days' where id = '$F'" >/dev/null
gate "select 1 from applications where id = '$A' for update"
run t1 $PAR "select public.accept_offer('$O1', '{}')"; sleep 0.2
run t2 super "set role service_role; select public.sweep_holding_fees();"; wait
show t1 "accept at kept place"; show t2 "fee sweep"; verdict

echo "R5. the hourly expiry while the family accepts another offer for the same child"
read A E1 E2 _ <<< "$(fam "'$D1','$D2'")"; O1=$($P -c "select t.offer('$E1')"); O2=$($P -c "select t.offer('$E2')")
$P -c "update offers set expires_at = now() - interval '1 minute' where id = '$O1'" >/dev/null
gate "select 1 from applications where id = '$A' for update"
run t1 $PAR "select public.accept_offer('$O2', '{}')"; sleep 0.2
run t2 super "set role service_role; select public.expire_offers();"; wait
show t1 "accept D2"; show t2 "expire_offers"; verdict
echo "   D1 offer afterwards: $($P -c "select status from offers where id = '$O1'")"

echo "R6 (00043). the hourly expiry while an admin reorders the same daycare (deadlock_timeout 1 s, the default)"
# Four children on D3 with overdue offers; two families are busy on their
# applications, so the sweep spends about 1 s skipping them while holding
# the first child's place; the reorder starts 0.25 s after the sweep.
read AZ EZ _ _ <<< "$(fam "'$D3'")"; read AV1 EV1 _ _ <<< "$(fam "'$D3'")"; read AV2 EV2 _ _ <<< "$(fam "'$D3'")"; read AW EW _ _ <<< "$(fam "'$D3'")"
i=4; for E in $EZ $EV1 $EV2 $EW; do
  O=$($P -c "select t.offer('$E')"); $P -c "update offers set expires_at = now() - interval '$i minutes' where id = '$O'" >/dev/null; i=$((i-1))
done
run gate super "begin; select 1 from applications where id in ('$AV1','$AV2') for update; select pg_sleep(3); commit;"; sleep 0.3
run t1 super "set deadlock_timeout = '1s'; set role service_role; select public.expire_offers();"; sleep 0.25
run t2 super "set deadlock_timeout = '1s'; set role authenticated; select set_config('test.uid', '$ADM', false); select public.move_entry('$EW', -1);"; wait
show t1 "expire_offers"; show t2 "admin reorders"; verdict

echo "R7 (00044). the fee sweep lapsing kept places at a daycare while an admin reorders there (deadlock_timeout 1 s)"
# Four families kept a place (rank 1) when they accepted a spot at D1: two
# at D3, two at D2; every fee is past its grace period. The D2 families are
# busy on those places, so the sweep spends about 1 s on them while holding
# the first D3 place it released; the admin reorders W, whose kept place
# the sweep is about to release (so afterwards: "entry not active").
keeper() {
  read A K E2 _ <<< "$(fam "'$1','$D1'")"
  O=$($P -c "select t.offer('$E2')")
  as $PAR "select public.accept_offer('$O', array['$K']::uuid[])" | $P >/dev/null
  F=$($P -c "select id from holding_fees where child_id = (select child_id from applications where id = '$A')")
  echo "$K $F"
}
read KZ FZ <<< "$(keeper $D3)"; read KB1 FB1 <<< "$(keeper $D2)"; read KB2 FB2 <<< "$(keeper $D2)"; read KW FW <<< "$(keeper $D3)"
i=0; for F in $FZ $FB1 $FB2 $FW; do
  $P -c "update holding_fees set term_end = now() - interval '30 days' - interval '$((10 - i)) minutes' where id = '$F'" >/dev/null; i=$((i+1))
done
run gate super "begin; select 1 from waitlist_entries where id in ('$KB1','$KB2') for update; select pg_sleep(3); commit;"; sleep 0.3
run t1 super "set deadlock_timeout = '1s'; set role service_role; select public.sweep_holding_fees();"; sleep 0.25
run t2 super "set deadlock_timeout = '1s'; set role authenticated; select set_config('test.uid', '$ADM', false); select public.move_entry('$KW', -1);"; wait
show t1 "fee sweep"; show t2 "admin reorders"; verdict
echo "   fees afterwards: D3 ones $($P -c "select string_agg(status::text, ',') from holding_fees where id in ('$FZ','$FW')"), busy D2 ones $($P -c "select string_agg(status::text, ',') from holding_fees where id in ('$FB1','$FB2')") (next run)"

echo "R8 (00046). the age-out sweep marking places at a daycare while an admin reorders there (deadlock_timeout 1 s)"
# D4 and D5 take no preschoolers. Four children joined two years ago as
# toddlers and are preschoolers now, so the sweep marks all four places;
# two families hold the D5 places briefly (0.4 s, 0.8 s), so the sweep holds
# a D4 place while it waits, and the admin reorders the other D4 place.
D4=20000000-0000-4000-8000-0000000000a4; D5=20000000-0000-4000-8000-0000000000a5
$P -c "insert into daycares (id, name, capacity_infant, capacity_toddler, capacity_preschool) values ('$D4','D4',10,10,0),('$D5','D5',10,10,0) on conflict do nothing" >/dev/null
$P -c "insert into daycare_tiers (daycare_id, kind, label, sort_order) select id, 'general', 'General', 0 from daycares d where id in ('$D4','$D5') and not exists (select 1 from daycare_tiers t where t.daycare_id = d.id)" >/dev/null
$P -c "insert into role_grants (user_id, role, daycare_id) select '$ADM', 'daycare_admin', '$D4' where not exists (select 1 from role_grants where user_id = '$ADM' and daycare_id = '$D4')" >/dev/null
aged() {
  read A E _ _ <<< "$(fam "'$1'")"
  $P -c "update children set dob = (now() - interval '4 years')::date, desired_start_date = (now() - interval '2 years')::date where id = (select child_id from applications where id = '$A'); update waitlist_entries set date_added = now() - interval '2 years' where id = '$E'" >/dev/null
  echo $E
}
EA=$(aged $D4); EC1=$(aged $D5); EC2=$(aged $D5); EB=$(aged $D4)
run g1 super "begin; select 1 from waitlist_entries where id = '$EC1' for update; select pg_sleep(0.4); commit;"
run g2 super "begin; select 1 from waitlist_entries where id = '$EC2' for update; select pg_sleep(0.8); commit;"; sleep 0.05
run t1 super "set deadlock_timeout = '1s'; set role service_role; select public.notify_age_outs();"; sleep 0.1
run t2 super "set deadlock_timeout = '1s'; set role authenticated; select set_config('test.uid', '$ADM', false); select public.move_entry('$EB', -1);"; wait
show t1 "age-out sweep"; show t2 "admin reorders"; verdict
echo "   places marked: $($P -c "select count(*) from waitlist_entries where id in ('$EA','$EC1','$EC2','$EB') and age_out_notice_at is not null") of 4"

echo "R9 (00053). two admins of one daycare save its priority rules at the same moment, each built on the list both loaded"
# Each save names the list it was built on; the daycare row is taken first,
# so the second waits, sees the first's tiers and is refused. The gate holds
# the tier rows, so the first save waits after its check, where a second
# save without the daycare lock would pass the same check (and fail at
# commit on the tiers' unique sort order). Expect one ok and one "priority
# rules changed", and the rules one of the two lists.
BASE=$($P -c "select coalesce(array_agg(id order by sort_order), '{}') from daycare_tiers where daycare_id = '$D3'")
gate "select 1 from daycare_tiers where daycare_id = '$D3' for update"
run t1 $ADM "select public.set_daycare_tiers('$D3', '[{\"kind\":\"sibling\",\"label\":\"Siblings\"},{\"kind\":\"general\",\"label\":\"General\"}]'::jsonb, '$BASE')"; sleep 0.2
run t2 $ADM2 "select public.set_daycare_tiers('$D3', '[{\"kind\":\"staff_child\",\"label\":\"Staff children\"},{\"kind\":\"general\",\"label\":\"General\"}]'::jsonb, '$BASE')"; wait
show t1 "first admin saves"; show t2 "second admin saves"; verdict
echo "   rules afterwards: $($P -c "select string_agg(label, ' > ' order by sort_order) from daycare_tiers where daycare_id = '$D3'")"

echo "R10 (00054). two IT administrators save the application form at the same moment, each built on the version both loaded"
# The first save is held open for 1.5 s. The second, built on the same
# version, waits on the trigger's lock, then sees the first's version and
# is refused. Without that lock it would pass the check and fail on the
# version's key. Expect one ok and one "application form changed".
IT1=00000000-0000-4000-8000-0000000000c4
$P -c "insert into profiles (id, name, email) values ('$IT1', 'IT', 'it@example.com') on conflict do nothing" >/dev/null
$P -c "insert into role_grants (user_id, role) select '$IT1', 'it_admin' where not exists (select 1 from role_grants where user_id = '$IT1' and role = 'it_admin')" >/dev/null
V=$($P -c "select max(version) + 1 from form_schemas")
run t1 $IT1 "begin; insert into form_schemas (version, fields) select $V, fields from form_schemas order by version desc limit 1; select pg_sleep(1.5); commit;"; sleep 0.4
run t2 $IT1 "insert into form_schemas (version, fields) select $V, fields from form_schemas order by version desc limit 1"; wait
show t1 "first save"; show t2 "second save, same version"; verdict
echo "   newest version afterwards: $($P -c "select max(version) from form_schemas") (was $((V - 1)))"

echo "R11 (00055). two IT administrators save the same daycare at the same moment, each built on the profile both opened"
# The gate holds the daycare row; both saves wait for it. The first then
# saves; the second, taking the row after it, compares with the first's
# result and is refused. Without that lock both would pass the check and the
# second would quietly put the toddler spaces back. Expect one ok and one
# "daycare changed", and the raise kept.
IT1=00000000-0000-4000-8000-0000000000c4
$P -c "insert into profiles (id, name, email) values ('$IT1', 'IT', 'it@example.com') on conflict do nothing" >/dev/null
$P -c "insert into role_grants (user_id, role) select '$IT1', 'it_admin' where not exists (select 1 from role_grants where user_id = '$IT1' and role = 'it_admin')" >/dev/null
BASED=$($P -c "select jsonb_build_object('name', name, 'description', description, 'address', address, 'phone', phone, 'email', email, 'hours', hours, 'fees', fees, 'languages', to_jsonb(languages), 'photoEmoji', photo_emoji, 'capacity', jsonb_build_object('infant', capacity_infant, 'toddler', capacity_toddler, 'preschool', capacity_preschool)) from daycares where id = '$D3'")
gate "select 1 from daycares where id = '$D3' for no key update"
run t1 $IT1 "select public.save_daycare('$D3', jsonb_set('$BASED'::jsonb, '{capacity,toddler}', '12'), '$BASED'::jsonb)"; sleep 0.2
run t2 $IT1 "select public.save_daycare('$D3', '$BASED'::jsonb || '{\"phone\":\"867-222-0002\"}', '$BASED'::jsonb)"; wait
show t1 "first administrator raises toddler spaces"; show t2 "second fixes the phone"; verdict
echo "   afterwards: toddler spaces $($P -c "select capacity_toddler from daycares where id = '$D3'"), phone '$($P -c "select phone from daycares where id = '$D3'")'"
rm -rf $OUT
