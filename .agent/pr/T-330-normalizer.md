# T-330 item 1 and T-336 (a), database part: the QuickBooks processing function is fast; dropped invoices are counted; the A/R gate compares the value

Branch `agent/T-330-normalizer`. SQL, pgTAP, generated types, scripts. No app code. Notes with all measurements: `.agent/notes/T-330-normalizer.md`.

## Changes
- Migration `20261211100000_fin_normalize_fast.sql`:
  - `core.fin_qbo_normalize`: its working tables are analyzed and indexed (the statement that took 38 of 50 seconds chose a plan that scanned a 24,000-row table once per ledger row because the planner guessed one row); the reference rules are walked once per payload (`fin.qbo_scan`, new; `fin.qbo_account_refs`, `fin.qbo_entity_refs`, `fin.qbo_is_employee` are now thin wrappers over it); a tombstone marked `Excluded` by the connector is counted under its reason (`dead_payroll`, `dead_entity`, new `dead_employee`, `dead_invoices_sensitive`); ledger rows are unchanged.
  - `core.finance_exclusion_marks_ready` compares the value (`= true`); `core.finance_overview` reads a null answer as not ready.
- `exclusion_marks` is NOT written (needs a decision: notes section 8, below).
- Generated types (`fin.qbo_scan`). Scripts `scripts/normalizer-bench/` (dataset, timing, equivalence), helper `supabase/core/supabase/tests/helpers/normalizer_equivalence.psql`, pgTAP `346_fin_normalize_fast.test.sql`.

## Tests
- pgTAP 346: 73 tests (equivalence on a shape-complete fixture over 8 states, the helpers against their old bodies, the marked-tombstone counts each with a control, the gate for true/false/null/"true"/array/number/object, a second connection, AAL1, no finance view, other lane, anon, a null-answering gate, refusals, lane isolation, the run as `service_role`).
- `node scripts/test-db.mjs --no-reset` three times: 85 files, 5,169 tests each; the same three files fail each time (040: 2 tests and 3 missing; 060: 1; 070: 4) on local residue that predates this task (PKG `lane_config` versions 2-5 and nine audit events, created 11:57-12:02 Dec 1); they need the next `db reset`. Every other file passes UNEDITED (no existing test was edited).
- Equivalence at full scale (`scripts/normalizer-bench/equivalence.sh`, 11 states) and on every existing fixture (`fixtures-equivalence.sh`, 0 differences). `pnpm typecheck` 18 of 18; root node tests 221 of 221; `gen-db-types --check` after regenerating.

## Production steps (gitignored files in `supabase/core/bootstrap/manual-migrations/`)
1. Part 43 and its check must already have run (the part refuses without it).
2. SQL Editor: `part-45-T-330-precheck.sql`: 11 rows, every ok true. Send them if any is false.
3. SQL Editor: `part-45-T-330.sql` (one transaction; refuses a second run, refuses without part 43, refuses if a function differs from the repository version; changes no row, adds one row to `supabase_migrations.schema_migrations`).
4. SQL Editor: `part-45-T-330-check.sql`: 15 rows, every ok true.
5. The morning after: `pkg-finance-repair-2-after-part-45.sql` (read-only): the last 10 processing runs with their durations. Send all rows.
Proven locally in a rolled-back transaction: precheck 11 of 11 true; refusals without part 43 and with a changed function; the part; check 15 of 15 true; second run refused; precheck after the part shows the part applied.

## Deploy order
The part replaces a function the live app calls from a job (`rpc("fin_qbo_normalize")`). Correct with the app live today: same name, arguments, security and grants; the app's reader keeps the counts it knows and drops unknown keys (`dead_employee`). Correct with the app after the two Finance PRs: they add the `Excluded` marker to newly dropped records, which the new function counts under its reason; the older function filed them as deleted, and the new function is also right with unmarked tombstones. The part is independent of the PRs and can run at any time after part 43; running it first is better (the portal's own runs have timed out since Nov 27).

## Risks and what needs a human
- Needs a decision (planner, security): the condition under which the normalizer may write `exclusion_marks: true` cannot be decided from the data it sees (an old exclusion tombstone is `{Id}`, like a real deletion). Options A/B/C in the notes. Until then the Overview's A/R account line stays "not available yet" (as today).
- Speed in production is not verified (one-core local machine): about 9x to 11x faster here; the old function took 50-55 s on the same data where production took 105 s.
- The real production payloads and skew were never seen; the plan no longer depends on `fin.*` statistics (working tables are analyzed inside the run), which is the cause found.
