#!/bin/bash
# Creates a scratch database with every migration (or those up to one, to
# compare before and after a fix) and the race fixtures. Needs a PostgreSQL
# server you can create databases on as a superuser, reached through the
# usual PGHOST / PGPORT / PGUSER variables. Not for staging or production.
#   supabase/tests/lock-races/setup.sh idn_races          # every migration
#   supabase/tests/lock-races/setup.sh idn_before 00041   # up to 00041
set -e
DB=$1; LAST=${2:-99999}
[ -n "$DB" ] || { echo "usage: setup.sh <database> [last migration, e.g. 00041]"; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
P="psql -X -q -v ON_ERROR_STOP=1"
$P -d postgres -c "drop database if exists $DB" -c "create database $DB" 2>&1 | grep -v NOTICE || true
# The same Supabase stand-ins as run-pg-tests.mjs.
$P -d $DB >/dev/null 2>&1 <<'SQL'
do $$ begin create role anon nologin; create role authenticated nologin; create role service_role nologin;
exception when duplicate_object then null; end $$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
create publication supabase_realtime;
SQL
for f in "$ROOT"/supabase/migrations/*.sql; do
  n=$(basename "$f" | cut -c1-5); [ "$n" \> "$LAST" ] && break
  $P -d $DB -f "$f" >/dev/null 2>&1 || { echo "FAILED $f"; $P -d $DB -f "$f" 2>&1 | grep ERROR | head -3; exit 1; }
  applied=$(basename "$f")
done
$P -d $DB -f "$HERE/fixtures.sql" >/dev/null
echo "$DB ready (migrations through $applied)"
