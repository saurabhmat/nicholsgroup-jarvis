#!/bin/sh
# T-330: runs EVERY existing pgTAP file with core.fin_qbo_normalize replaced by a checking wrapper: each call runs the OLD function (commit 66b96f5)
# and the NEW one from the same state, compares every table they write and the returned counts, and raises "EQUIV DIFF" when they differ; then it
# runs the new function for real. So every normalizer call of every existing fixture is an old-versus-new comparison.
# Local database only. Never resets it (--no-reset). It RESTORES the real function at the end (also on failure). Expected failures that are NOT
# differences: pgTAP 050 (a catalog test that pins the list of core functions sees core.fin_qbo_normalize_new while installed).
set -u
cd "$(dirname "$0")/../.."
export PGPASSWORD=postgres
export PATH="$PATH:$HOME/.nvm/versions/node/v24.19.0/bin"
PSQL="psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1"
H=supabase/core/supabase/tests/helpers/normalizer_equivalence.psql
restore() {
  $PSQL -q <<'SQL'
drop function if exists core.fin_qbo_normalize(text, uuid);
alter function core.fin_qbo_normalize_new(text, uuid) rename to fin_qbo_normalize;
drop schema if exists zz_equiv cascade;
SQL
}
$PSQL -q -c "create schema zz_equiv" || exit 1
# the harness with its functions moved from pg_temp to zz_equiv (the temp TABLES of the function bodies keep pg_temp), calling the renamed new function
sed -e 's/pg_temp\.o_/zz_equiv.o_/g' -e 's/pg_temp\.old_qbo_normalize/zz_equiv.old_qbo_normalize/g' -e 's/pg_temp\.nz_/zz_equiv.nz_/g' \
    -e 's/core\.fin_qbo_normalize(p_lane, p_conn)/core.fin_qbo_normalize_new(p_lane, p_conn)/' "$H" | $PSQL -q || { restore; exit 1; }
$PSQL -q <<'SQL' || { restore; exit 1; }
alter function core.fin_qbo_normalize(text, uuid) rename to fin_qbo_normalize_new;
create function core.fin_qbo_normalize(p_lane text, p_connection_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if p_lane is not null and p_connection_id is not null and exists (select 1 from core.connections c where c.id = p_connection_id and c.lane_id = p_lane) then
    v := zz_equiv.nz_compare(p_lane, p_connection_id);
    if not (v ->> 'same')::boolean then raise exception 'EQUIV DIFF %', v -> 'differences'; end if;
    raise warning 'EQUIV compared';
  end if;
  return core.fin_qbo_normalize_new(p_lane, p_connection_id);
end $$;
revoke all on function core.fin_qbo_normalize(text, uuid) from public, anon, authenticated;
grant execute on function core.fin_qbo_normalize(text, uuid) to service_role;
SQL
node scripts/test-db.mjs --no-reset
status=$?
restore
exit $status
