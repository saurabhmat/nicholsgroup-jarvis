# T-330 item 1 and T-336 (a), database part: the QuickBooks processing function is fast; dropped invoices are counted; the A/R gate compares the value

Branch `agent/T-330-normalizer`. SQL, pgTAP, generated types, scripts. No app code. Notes with all measurements: `.agent/notes/T-330-normalizer.md`.

## Why
Every processing run in production has stopped at the 60-second limit since Nov 27, so the Finance figures stopped following QuickBooks. By hand the function took 107 and 105 seconds (H-097). On a synthetic dataset of the same size the cause was reproduced: one statement scanned a 24,000-row working table once per ledger row, because the working tables had no statistics and the plan depended on the size of `fin.transactions`.

## Changes
- Migration `20261211100000_fin_normalize_fast.sql`:
  - `core.fin_qbo_normalize`: its working tables are analyzed and indexed (the statement that took 38 of 50 seconds chose a plan that scanned a 24,000-row table once per ledger row because the planner guessed one row); the reference rules are walked once per payload (`fin.qbo_scan`, new; `fin.qbo_account_refs`, `fin.qbo_entity_refs`, `fin.qbo_is_employee` are now thin wrappers over it); a tombstone marked `Excluded` by the connector is counted under its reason (`dead_payroll`, `dead_entity`, new `dead_employee`, `dead_invoices_sensitive`); ledger rows are unchanged.
  - `core.finance_exclusion_marks_ready` compares the value (`= true`); `core.finance_overview` reads a null answer as not ready.
- Migration `20261211110000_fin_normalize_fast_followup.sql` (review fixes): `fin.qbo_scan` is granted to `service_role` (the three wrappers call it and are not definer); `ANALYZE` reads only the key columns of each working table, so no name, payload or amount sample lands in the shared statistics catalog; one WHY comment per index; the comment on `fin.qbo_scan` says "equivalent to" the old predicates.
- `exclusion_marks` is NOT written (decision D-100, below): the receivables comparison line keeps saying "not available yet".
- One count is new, no stored figure changes: a live record that names an employee was dropped by the old function without being counted under any key; it is now counted under `dead_employee`.
- Generated types (`fin.qbo_scan`). Scripts `scripts/normalizer-bench/` (dataset, timing, equivalence; each refuses to run unless the database holds only the synthetic seed users), helper `supabase/core/supabase/tests/helpers/normalizer_equivalence.psql`, pgTAP `346_fin_normalize_fast.test.sql`.

## Speed (local, synthetic dataset of production's size, one core)
- Old function: 50 to 55 seconds. New function, second run: 5.2 to 5.7 seconds (about 10 times faster). The follow-up migration did not make it slower (before 5.68 and 5.62 s, after 5.55 and 5.21 s).
- Production took about twice the local time for the old function, so the estimate there is 8 to 14 seconds against the 60-second limit. Not verified until the first nightly run after part 45.

## Tests
- pgTAP 346: 79 tests. Sections 1a and 1b are a ONE-TIME proof that old and new give the same stored rows and counts (8 states of a shape-complete fixture, including non-dollar and badly written currencies; the old body is pinned to commit 66b96f5): the next intended change to the function removes or re-bases them, and the header says so. Permanent: 1c, a mutation test (a copy of the new function with one expression changed must be reported as different, in exactly the tables it touches); 2, the marked-tombstone counts, each with a control; 3, the gate for true, false, null, "true", array, number, object, a second connection, AAL1, no finance view, another lane, anon; 4, grants and a run as `service_role`.
- The identity of the counts, asserted for every compared state: new `dead_deleted + dead_payroll + dead_entity + dead_employee` = old `dead_deleted + dead_payroll + dead_entity` + the live employee records the old function did not count.
- Equivalence at full scale (`scripts/normalizer-bench/equivalence.sh`): 11 of 11 states identical, on the final body. Every existing fixture (`fixtures-equivalence.sh`): 0 differences. No existing test was edited.
- Lead, on the final commit, each run alone: `pnpm test` 18 of 18 packages and 221 root script tests; `pnpm lint` 18 of 18; `pnpm typecheck` 18 of 18; `pnpm test:db` on a clean reset: 85 files, 5,178 tests, PASS; `gen-db-types --check` ok.

## Reviews
- Security review: nothing above LOW. Fixed: the missing grant on `fin.qbo_scan`; statistics gathered on content columns; the morning-after query printed whole role settings (now only the two time limits); the bench scripts could run against a database that is not the local one.
- Code review: no BLOCKER, no HIGH; the equivalence holds by reading. Five MEDIUM, all in tests and notes, all fixed: the fixture had no non-dollar record; the mutation check was a one-off; the one-time nature of the equivalence proof was not stated; the count identity was not asserted; the note had the time direction of option (a) for `exclusion_marks` the wrong way round.
- Logged, not fixed: the SQL comment inside the first migration file still says "word for word" (the file is applied; the function's comment is corrected by the follow-up); the scripts' local-only guard was never run against a database that is not local.

## Production steps (gitignored files in `supabase/core/bootstrap/manual-migrations/`; backlog H-105)
1. Part 43 and its check must already have run (the part refuses without it).
2. SQL Editor: `part-45-T-330-precheck.sql`: 11 rows, every ok true. Send them if any is false.
3. SQL Editor: `part-45-T-330.sql` (one transaction; both migrations in order; refuses a second run, refuses without part 43, refuses if a function differs from the repository version; changes no row of data, records two versions in `supabase_migrations.schema_migrations`).
4. SQL Editor: `part-45-T-330-check.sql`: 17 rows, every ok true.
5. The morning after: `pkg-finance-repair-2-after-part-45.sql` (read-only): the last 10 processing runs with their durations. Send all rows.
Proven locally in a rolled-back transaction: precheck 11 of 11 true; refused without part 43; refused with a changed function; the part; check 17 of 17 true; second run refused.

## Deploy order
The part replaces a function the live app calls from a job (`rpc("fin_qbo_normalize")`). Correct with the app live today: same name, arguments, security and grants; the app's reader keeps the counts it knows and drops unknown keys (`dead_employee`). Correct with the app after the two Finance PRs: they add the `Excluded` marker to newly dropped records, which the new function counts under its reason; the older function filed them as deleted, and the new function is also right with unmarked tombstones. The part is independent of the PRs and can run at any time after part 43; running it first is better (the portal's own runs have timed out since Nov 27). This PR can be merged before or after its part: the repository's migrations are never run against production.

## Verification (no amounts)
| What | Verified locally with synthetic data | Only Saurabh can confirm in production |
|---|---|---|
| The function gives the same stored rows and counts as before | Yes: 8 fixture states, 11 full-scale states, every existing fixture | Not checkable there; the page should show the same figures as after the manual run of H-097, plus whatever QuickBooks changed since |
| The function finishes inside 60 seconds | 5 to 6 seconds on a dataset of the same size | The morning-after query: status "succeeded", seconds well under 60 |
| The Finance page follows QuickBooks again | The staleness notice disappears when processing is newer than the sync (tests of the first Finance PR) | The "Not updated since" notice is gone the morning after; cash, receivables and payables against the QuickBooks balance sheet of that day |
| Records left out for a privacy reason are counted | Marked tombstones counted by reason, each with a control | The counts in the morning-after query are numbers of records, not money; no check against QuickBooks is possible |

## Risks and what needs a human
- D-100 (open): when the receivables comparison line may show its figures. The function cannot tell an old left-out record from a real deletion, so `exclusion_marks` is not written and the line stays "not available yet". Recommended: an owner-set time in `lane_config` after the full QuickBooks reload (H-101).
- Speed in production is not verified (one-core local machine; the real payloads and their skew were never seen). The plan no longer depends on the statistics of `fin.*`, which is the cause found.
- The precheck compares the production function with the repository version by md5. Dec 1, 2026: Saurabh's precheck in production shows this row true (production holds exactly that version); the only false rows were the three that say part 43 has not been run yet.
- T-332 (one true as-of time per figure) is not in this PR.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
