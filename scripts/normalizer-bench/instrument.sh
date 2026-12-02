#!/bin/sh
# Prints SQL that creates, in pg_temp of the session that runs it, an INSTRUMENTED COPY of a normalizer function: the same body, with a
# row (step, clock_timestamp()) written to pg_temp.bench_steps at every step change. The real function is never touched.
# Usage: instrument.sh <schema.function_name | path to a migration file holding the function> <new_name_in_pg_temp>   (local database only)
# With a file: the text from "create or replace function core.fin_qbo_normalize" to the first line "$$;" is used (the OLD body, from git).
# Needs PGPASSWORD / the same psql settings as the caller: set PSQL to the psql command line.
set -eu
SRC="$1"; NEW="$2"
PSQL="${PSQL:-psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres}"
echo "create temp table if not exists bench_steps (step text, at timestamptz, seq bigserial);"
if [ -f "$SRC" ]; then
  def() { sed -n '/^create or replace function core.fin_qbo_normalize/,/^\$\$;/p' "$SRC" | sed -e 's/^create or replace function core.fin_qbo_normalize(/CREATE OR REPLACE FUNCTION core.fin_qbo_normalize(/'; }
else
  def() { PGPASSWORD="${PGPASSWORD:-postgres}" $PSQL -At -c "select pg_get_functiondef('${SRC}(text, uuid)'::regprocedure)"; }
fi
def | sed -e "s/^CREATE OR REPLACE FUNCTION [a-z_.]*(/CREATE OR REPLACE FUNCTION pg_temp.${NEW}(/" \
       -e "s/^\(  *v_step := '[a-z_]*';\)/\1 insert into pg_temp.bench_steps (step, at) values (v_step, clock_timestamp());/" \
       -e "s/^\(  *perform pg_advisory_xact_lock.*\)$/\1 insert into pg_temp.bench_steps (step, at) values ('start', clock_timestamp());/" \
       -e "s/^\(  *insert into fin.normalize_runs.*\)$/  insert into pg_temp.bench_steps (step, at) values ('end', clock_timestamp()); \1/"
echo ";"
