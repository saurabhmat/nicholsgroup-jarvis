# T-330 item 1 / T-336 (a): the QuickBooks processing function (`core.fin_qbo_normalize`)

Branch `agent/T-330-normalizer`. Sections 1 to 3 (dataset, the old function's measurements, what was slow) were committed before any change to the function (commit `6d8e170`).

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

## 4. What changed (migration `20261211100000_fin_normalize_fast.sql`), and why
1. **Statistics and indexes on the working tables** (`pg_temp.q_*`). `ANALYZE` after `q_eff` is built and again after its "linked" update (columns object_type, external_id, why only), after `q_cust`, `q_vend`, `q_pay`, `q_alloc`, `q_prow`, `q_txn`, `q_bpent`; a plain (non-unique, so no new error path) index on each join key: `q_cust(id)`, `q_vend(id)`, `q_pay(id)`, `q_alloc(pay_id)`, `q_prow(pay_id, alloc_no)`, `q_txn(txn_type, source_id, line_no)`, `q_bpent(id)`. Removes the 300-million-row nested loop (38.5 s of 50 s) and the per-payment scans of `q_alloc` (about 3 s). No index on a real table was needed.
2. **One walk of a payload instead of three** (`fin.qbo_scan`, new, immutable, empty search_path, no API grant). `fin.qbo_account_refs`, `fin.qbo_entity_refs` and `fin.qbo_is_employee` each walked the whole payload; they are now thin wrappers over `fin.qbo_scan`, so the three rules have ONE definition and cannot drift. The scan is also only asked for records that can still reach those rules (live, seen, not Account/Customer/Vendor). `effective` step 3.4-4.5 s -> 1.8-2.6 s.
3. **T-336 (a) counting.** `q_eff.why` for a deleted record: `payload ->> 'Excluded'` when it is exactly `payroll`, `employee` or `entity`, else `deleted`. Every later step tests only `why is not null`: no ledger row changes (proved below). `dead_deleted` loses them, `dead_payroll` / `dead_entity` gain them, new key `dead_employee`, and `dead_invoices_sensitive` counts a marked Invoice tombstone. A word that is none of the three stays plain `deleted`; a LIVE record carrying an `Excluded` key is not dropped.
4. **Gate** (same migration, one change each): `core.finance_exclusion_marks_ready` compares the VALUE (`counts -> 'exclusion_marks' = 'true'::jsonb`, so false, null, a string, a number, an array and an object are not ready); `core.finance_overview` reads a null answer as not ready (`when v_marks is not true`).
Not changed: signature, grants, security mode, search_path, advisory lock, the single transaction, error handling (constant messages, step named), every returned count key (plus `dead_employee`), every UPDATE/DELETE keeps its top-level WHERE (the real safeupdate was exercised, see 7).

## 5. New timings (same dataset, same instrumented method)
Run 1 on empty `fin.*`, run 2 after ANALYZE of `fin.*` (nothing to change). Seconds IN each step (new / old run 2): effective 2.3-2.7 / 4.5; invoices 0.3 / 1.0; payments 0.6 / 4.7; q_txn build 1.4-1.7 / 1.4; last transactions stretch 0.4 / 38.5. Totals: new run 1 11.5-14.0 s (old 15.3), new run 2 5.5-6.9 s (old 50.2 and 54.6). Four back-to-back, not instrumented, committed runs of the new function: 4.95, 4.29, 4.63, 4.33 s. A last pair of measurements after reloading the dataset (the `fin.*` tables still carried the statistics of the earlier population, as in production): OLD 67.4 s (run 1) and 65.7 s (run 2), NEW 12.2 s and 6.2 s: run 2 is 10.6 times faster (earlier pairs: 50.2 / 5.5 = 9.1 times, 54.6 / 5.5 = 9.9 times). The old function's time varies from 14 s to 67 s on identical data depending only on the planner's statistics of `fin.*`, which is the instability in production; the new one stays between 4.3 and 6.9 s. The first run costs about 6 s more than the second: the work of writing 3,100 invoices, 4,600 payment rows, 24,600 ledger lines through their triggers.

## 6. Equivalence (the acceptance test)
Method (repeatable, `scripts/normalizer-bench/`): `supabase/core/supabase/tests/helpers/normalizer_equivalence.psql` holds the OLD function as git text of `66b96f5` (with copies of the three OLD helper bodies, so the old run shares no code with the new) and `nz_compare(lane, connection)`: from one committed starting state it runs the OLD function inside a sub-transaction, takes an ordered digest of every table the function writes (`fin.accounts`, `invoices`, `bills`, `payments`, `transactions`, `normalize_runs`: row count and md5 over the rows in key order, `id`, `created_at`, `updated_at` left out, foreign keys replaced by the source ids they point to, run clock columns left out), rolls back, does the same with the NEW function, and compares digests and the returned counts key by key (the five keys T-336 moves on purpose are compared against the marked tombstones counted straight from the raw table). The state then advances by running the new function for real.
- Full scale (`equivalence.sh`, about 11 minutes): production-sized dataset, 11 states: first run on empty fin; second run; records edited and added (invoice amounts, customer rename, a payment link moved (reallocation), a payment line dropped (stale allocation), purchase lines dropped (stale lines), a bad date, account renamed and balance changed, new invoice, payment, bill, purchase, deposit, account); records removed, marked `payroll`/`employee`/`entity`, an unknown word, a record revived; a payroll account reclassified through config (two new ids); a full-reload cutoff making most records unseen, then some read again; mapping mode `file_class` with class tracking on, off (class fallback), back to `file`; once more with nothing to change. **Result: all 11 identical (tables and counts).**
- Every existing pgTAP fixture (`fixtures-equivalence.sh`): the real function is replaced by a wrapper that, on every call, runs the old and the new function from the same state and raises on any difference, then runs the new one. The whole suite then ran (85 files, 5,169 tests): **0 EQUIV DIFF** (every other failure is the wrapper's own side effect on catalog and source-text tests, or the three local-state files below). The function is restored afterwards.
- pgTAP 346 (seconds, in the suite): the same method on a shape-complete fixture over 8 states plus the helpers compared with their old bodies on all fixture payloads and 30 adversarial ones. Mutation check: changing one timezone name inside the new function makes tests 9-17 fail (the comparison has teeth).
- The one place where results are NOT equal on purpose: the five dead_* keys for marked tombstones (T-336 a).

## 7. Real safeupdate and the API role
Connected as `authenticator` (the PostgREST login, preloads safeupdate: an unfiltered UPDATE fails with 21000 here), `set local role service_role`, the new function ran on the full dataset twice (6.7 s first run rolled back, 6.8 s and 5.2 s after) with no 21000. pgTAP 315 (static scan of every function) passes with the new body.

## 8. T-336 (a): what is NOT done, and why (needs a decision)
The spec says the run's counts gain `exclusion_marks: true`. The key is NOT written. A record dropped by the connector BEFORE it learned to mark carries payload `{Id}`, exactly like a real QuickBooks deletion; nothing in the raw table, `core.sync_runs` (no connector version) or the lane config tells the normalizer which unmarked tombstones were exclusions. The spec makes the key true after the human reload (H-101), which the function cannot see; writing `true` unconditionally would reopen the leak the review closed (the A/R line would show the balance of dropped invoices). Until then the gate stays closed exactly as today (the line says "not available yet").
Options for the planner (none built): (A) a rule the function can check from data: `true` only when the connection holds at least one marked tombstone (of any type; only the new connector writes marks, so it was deployed by then) whose `synced_at` is earlier than the start of the latest succeeded `full` sync run (that run read every Invoice with the new connector: an excluded one was re-marked, so every unmarked deleted Invoice left is a real QuickBooks deletion). Assumptions: the connector is never rolled back; a full run really re-projects every excluded record. Weakness: a company with no excluded record of any type never gets `true`. (B) an owner-set fact in `lane_config` (for example the time the H-101 reload finished): `true` when a succeeded full run started after it; makes the human step explicit and auditable, costs a config key and a step. (C) leave the line withheld until the planner decides. The gate (value compare) and the counts are ready for either.

## 9. Incremental design (not built)
A full pass that takes 5 s is enough for a four-hourly job at this size (21,700 ledger lines); an incremental design (only records changed since the last run) would cut the cost further but needs a change cursor per record (raw `synced_at` is rewritten on every sync read, so it does not mean "changed"; `payload_hash` plus the stored hash in `fin.*` could), and every cross-record rule (payment links, payroll accounts reclassified by config, the full-reload cutoff) would need its own invalidation. Worth a task only when the file is 10 times larger or when runs approach the 60 s limit again.

## 10. Not verified
Production speed (this machine has one core and 3 GB; the function's plan no longer depends on table statistics, but production's real payloads, data skew and server load were never seen); the first production run after part 45 (the stored counts gain `dead_employee`); the owner's morning-after query shows the numbers (`pkg-finance-repair-2-after-part-45.sql`). The three pgTAP files that fail on this local database (040, 060, 070) fail on leftovers of earlier local work (PKG lane_config versions 2-5 and nine audit events, all created 11:57-12:02 today, before this task started): they are unrelated and need the next `db reset`.
