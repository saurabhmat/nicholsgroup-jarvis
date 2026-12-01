#!/bin/sh
# Per-step timing of a normalizer function on the benchmark dataset (lane BNCH): two runs in one session, each committed:
# run 1 on empty fin.* for the lane, run 2 on nothing to change. Each row shows the time spent IN the named step (a step named twice, such as
# payments, is two stretches). Usage: time.sh <schema.function | migration file with the old body> [label]   (local database only)
# Clears fin.* of the lane first (as cleanup.sql does) so run 1 is a first run; raw records stay.
set -eu
cd "$(dirname "$0")/../.."
SRC="${1:-core.fin_qbo_normalize}"; LABEL="${2:-run}"
export PGPASSWORD=postgres
PSQL="psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres"
{
  cat <<'SQL'
\set ON_ERROR_STOP on
begin;
set local session_replication_role = replica;
delete from fin.payments where lane_id = 'BNCH'; delete from fin.transactions where lane_id = 'BNCH'; delete from fin.invoices where lane_id = 'BNCH';
delete from fin.bills where lane_id = 'BNCH'; delete from fin.accounts where lane_id = 'BNCH'; delete from fin.normalize_runs where lane_id = 'BNCH';
commit;
analyze fin.invoices; analyze fin.transactions; analyze fin.payments; analyze fin.accounts; analyze fin.bills;
SQL
  ./scripts/normalizer-bench/instrument.sh "$SRC" bench_fn
  cat <<'SQL'
select set_config('bench.t', clock_timestamp()::text, false);
\timing on
begin; select pg_temp.bench_fn('BNCH', '00000000-0000-4000-8000-0000000b0001') as run1 \gset
commit;
\timing off
create temp table bench_run1 as select * from bench_steps; truncate bench_steps;
-- What autovacuum does between two four-hourly production runs: statistics for the populated tables. (Without it, the old function's run 2
-- is NOT slow here: its bad plan needs the statistics of a populated fin.transactions, which is the production state.)
analyze fin.invoices; analyze fin.transactions; analyze fin.payments; analyze fin.accounts; analyze fin.bills;
\timing on
begin; select pg_temp.bench_fn('BNCH', '00000000-0000-4000-8000-0000000b0001') as run2 \gset
commit;
\timing off
select run, step, seconds from (
  select 1 as o, 'run1' as run, seq, lag(step) over (order by seq) as step, round(extract(epoch from (at - lag(at) over (order by seq)))::numeric, 2) as seconds from bench_run1
  union all
  select 2, 'run2', seq, lag(step) over (order by seq), round(extract(epoch from (at - lag(at) over (order by seq)))::numeric, 2) from bench_steps) x
where step is not null order by o, seq;
select 'run1 total' as what, round(extract(epoch from (max(at) - min(at)))::numeric, 2) as seconds from bench_run1
union all select 'run2 total', round(extract(epoch from (max(at) - min(at)))::numeric, 2) from bench_steps;
select :'run1'::jsonb as run1_counts;
select :'run2'::jsonb as run2_counts;
SQL
} | $PSQL -v ON_ERROR_STOP=1 2>&1
