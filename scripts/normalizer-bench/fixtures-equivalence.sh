#!/bin/sh
# T-330, re-based by T-332: runs EVERY existing pgTAP file with core.fin_qbo_normalize replaced by a checking wrapper: each call runs the REFERENCE function (the body of
# migration 20261211110000, held by helpers/normalizer_equivalence.psql) and the real one from the same state, compares every table they write and the returned counts, and raises "EQUIV DIFF" when they differ; then it
# runs the new function for real. So every normalizer call of every existing fixture is an old-versus-new comparison.
# Local database only. Never resets it (--no-reset). It RESTORES the real function at the end (also on failure). Expected failures that are NOT
# differences: pgTAP 050 (a catalog test that pins the list of core functions sees core.fin_qbo_normalize_new while installed).
set -u
cd "$(dirname "$0")/../.."
export PGPASSWORD=postgres
# node and the supabase CLI: use the ones on PATH; else the nvm directory named by NODE_BIN (default: the v24 one the other scripts use)
if ! command -v node >/dev/null 2>&1 || ! command -v supabase >/dev/null 2>&1; then
  export PATH="$PATH:${NODE_BIN:-$HOME/.nvm/versions/node/v24.19.0/bin}"
fi
PSQL="psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1"
H=supabase/core/supabase/tests/helpers/normalizer_equivalence.psql
RENAMED=0
SCHEMA=0
# Restores the real function ONLY if the rename succeeded (a failed harness load must never drop the real function), on exit, interrupt or termination.
restore() {
  trap - EXIT INT TERM
  if [ "$RENAMED" = 1 ]; then
    $PSQL -q -c "drop function if exists core.fin_qbo_normalize(text, uuid)" -c "alter function core.fin_qbo_normalize_new(text, uuid) rename to fin_qbo_normalize" || echo "RESTORE FAILED: rename core.fin_qbo_normalize_new back by hand" >&2
  fi
  if [ "$SCHEMA" = 1 ]; then $PSQL -q -c "drop schema if exists zz_equiv cascade" 2>/dev/null; fi
}
trap restore EXIT INT TERM
$PSQL -q -c "create schema zz_equiv" || exit 1
SCHEMA=1
# the harness with its functions moved from pg_temp to zz_equiv (the temp TABLES of the function bodies keep pg_temp), calling the renamed new function
sed -e 's/pg_temp\.old_qbo_normalize/zz_equiv.old_qbo_normalize/g' -e 's/pg_temp\.nz_/zz_equiv.nz_/g' "$H" | $PSQL -q || exit 1
$PSQL -q -c "alter function core.fin_qbo_normalize(text, uuid) rename to fin_qbo_normalize_new" || exit 1
RENAMED=1
$PSQL -q <<'SQL' || exit 1
create function core.fin_qbo_normalize(p_lane text, p_connection_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if p_lane is not null and p_connection_id is not null and exists (select 1 from core.connections c where c.id = p_connection_id and c.lane_id = p_lane) then
    v := zz_equiv.nz_compare(p_lane, p_connection_id, 'core.fin_qbo_normalize_new');
    if not (v ->> 'same')::boolean then raise exception 'EQUIV DIFF %', v -> 'differences'; end if;
    raise warning 'EQUIV compared';
  end if;
  return core.fin_qbo_normalize_new(p_lane, p_connection_id);
end $$;
revoke all on function core.fin_qbo_normalize(text, uuid) from public, anon, authenticated;
grant execute on function core.fin_qbo_normalize(text, uuid) to service_role;
SQL
node scripts/test-db.mjs --no-reset
exit $?
