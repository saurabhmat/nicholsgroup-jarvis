#!/bin/sh
# Loads the dataset, runs the equivalence series, removes the dataset. Local database only. Log: .agent/local/equivalence.log
set -eu
cd "$(dirname "$0")/../.."
export PGPASSWORD=postgres
PSQL="psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1"
mkdir -p .agent/local
if [ "${1:-}" != "--keep" ]; then $PSQL -q -f scripts/normalizer-bench/load.sql > /dev/null; fi
$PSQL -f scripts/normalizer-bench/equivalence.sql 2>&1 | grep -v NOTICE
