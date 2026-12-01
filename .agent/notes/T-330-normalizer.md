# T-330 item 1 / T-336 (a): the QuickBooks processing function (`core.fin_qbo_normalize`)

Branch `agent/T-330-normalizer`. This file is written in stages; the first stage (below) is the measurement of the OLD function, committed before any change.

## 1. The dataset (synthetic, production scale)
`scripts/normalizer-bench/load.sql` builds lane `BNCH` with one QuickBooks connection (mapping mode `file`, class tracking on) and raw records of the production counts
(Account 335 (54 removed), Bill 229 (9), BillPayment 198, Class 13, CompanyInfo 1, Customer 1,798, Deposit 1,971 (15), Invoice 3,112 (1), JournalEntry 679 (78), Payment 3,122,
Preferences 1, Purchase 6,564 (571), Vendor 376) plus a few extra records for the removal paths (payroll accounts by subtype, by name, by sub-account and by configured id; an excluded customer
and vendor; an employee entity; invalid dates and currencies; marked tombstones `{Id, Excluded}`). Live under `scripts/` and not under `supabase/core/supabase/tests/` because the pgTAP runner executes every `.sql` under `tests/`.
It takes about 35 seconds to load. `scripts/normalizer-bench/cleanup.sql` removes it completely (lane, connection, config, runs, raw and fin rows) and prints the counts. It is never loaded by a migration, a seed or a test.
The old body used for every comparison is the one of commit `66b96f5` (`20261207100000_fin_normalize_sensitive_invoices.sql`), read from git.

## 2. Old function, per step (this machine: one slow core)
`scripts/normalizer-bench/time.sh <function or migration file>`: an instrumented COPY in `pg_temp` (the real function is not touched) records `clock_timestamp()` at each `v_step` change; run 1 on empty `fin.*`, then ANALYZE of the `fin.*` tables (what autovacuum does between two four-hourly runs), then run 2 with nothing to change.
Seconds spent IN the named step (a step that appears twice, such as `payments`, is two stretches):

| step | old run 1 | old run 2 |
|---|---|---|
| effective (working tables, reasons) | 3.41 | 4.52 |
| accounts | 0.02 | 0.01 |
| invoices | 0.84 | 0.97 |
| bills | 0.04 | 0.04 |
| payments (alloc, rows, upsert) | 6.34 | 3.60 |
| payment_keys | 0.00 | 0.00 |
| payments (stale, realloc) | 1.17 | 1.11 |
| transactions (q_txn build) | 1.61 | 1.41 |
| transaction_keys | 0.01 | 0.01 |
| transactions (upsert, stale lines, tombstones) | 1.85 | **38.54** |
| summary | 0.01 | 0.01 |
| total | 15.31 | about 51 |

(Earlier runs of the same measurement: run 2 total 54.56 s, with 39.9 s in the last transactions stretch.)

## 3. What was slow, and the evidence
EXPLAIN (ANALYZE, BUFFERS) of the statements after a run 2 (`.agent/local/explain.sh`, a throw-away script):
- `update fin.transactions ... where exists (q_eff ...) and not exists (select 1 from q_txn ...)` (lines a live document no longer has): 46.6 s. Plan: Nested Loop Anti Join with a Seq Scan on `q_txn` as the inner side, `loops=24555`, `Rows Removed by Join Filter: 301,461,735`. The working tables have no statistics; the planner estimated 1 row for the outer side (`q_eff` estimated at 91 rows, really 15,160) and so chose a nested loop that visits every working row once per ledger row.
- `update pg_temp.q_pay set ent = coalesce((select ... from q_alloc a where a.pay_id = p.id ...))`: 2.3 s, a Seq Scan of `q_alloc` per payment (`loops=3108`). The same per-payment scan builds `q_prow`: 1.3 s.
- The three reference functions walk every payload three times (about 1.3 s each for 15,880 records), 3.8 of the 3.4 to 4.5 s of the `effective` step.

Why the time jumped in production without a code change: the plan of the "lines no longer there" statement depends on the statistics of `fin.transactions`. Measured here: run 2 right after an ANALYZE of an EMPTY `fin.transactions` took 14.5 s in total (not slow); run 2 after the statistics of the populated table (what autovacuum produces once the table has grown past its threshold) took 51 to 55 s. The plan flips when the statistics of the real table change; nothing in the code changed. Production's steady 105 s is this statement.
