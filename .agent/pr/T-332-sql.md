# T-332 (database part): one true as-of time per figure

Branch `agent/T-332` (stacked on `agent/T-330-normalizer`). SQL, pgTAP, generated types, bench scripts. No app code (the app builder follows). Spec: `docs/specs/finance.md` section 18. Notes with every measurement and result: `.agent/notes/T-332.md`.

## Why
A figure's "As of" was a processing time, not a QuickBooks time, so AR could show a new time over old figures (a daily processing run stamps a new time even when no sync succeeded for days), and every time was later than the data. Now the processing run stores when the data it processed was read, and Cash, AR, bills, receivables and the weekly views return that time. P&L keeps the report's own time.

## Changes (migration `20261212100000_fin_data_read_at.sql`, one file)
- New column `fin.normalize_runs.data_read_at timestamptz` (nullable, check: never after the run's start, comment). Old rows hold null; no backfill.
- `core.fin_qbo_normalize(text, uuid)`: two changes only. Before the working tables are built it looks up the START of the newest succeeded whole-connection sync of the connection (job sync, kind full or incremental, trigger not webhook), never earlier than the previous run's value, capped at the run's own start with a `case` (never `least()`, which would turn "no time" into an invented time); the final insert stores it. Same signature, return value, security mode, grant (service_role only).
- `core.home_finance_context`, `home_finance`, `home_finance_detail`, `finance_overview`, `finance_receivables`, `finance_weekly`, `finance_cash`: two new LAST columns `data_read_at` (the oldest, over the current QuickBooks connections, of each latest run's read time; null when any is unknown) and `last_read_at` (start of the newest qualifying sync). Each dropped and created again with comment, revoke and grant: no overload, no lost grant. Arguments, security mode, `stable`, empty search_path, gate (finance view at AAL2) unchanged.
- Two values change on purpose, both falling back to today's rule while the read time is null: `finance_overview.ar_account_as_of` (now the read time) and the day the receivables check line compares the report date with (the New York day of the read, not of the processing).
- Regenerated `packages/core/src/db/types.ts`. `scripts/normalizer-bench/load.sql` has a failed, a webhook, a reports and a normalize sync row for the lookup to skip.

## Tests
- New `347_fin_data_read_at.test.sql`, 94 tests (D-1 to D-24 of 18.11): the column; every case of 18.3 (a running, failed, cancelled, webhook, reports and normalize row with a later start, a manual and a connect run, no succeeded sync, a previous value that is newer after the sync row is trimmed, a sync start after the run's own start, another connection's and another lane's later rows); the readers on a null-time lane, AR with old figures and a new sync, two current connections and a disconnected one with newer rows; the receivables check day including a read at 03:30Z (the previous New York day); the weekly snapshot and the P&L times unchanged; for the context and each of the six readers an own-lane case, a cross-lane denial (also through the new keys), a no-finance-view case, AAL1 and anon, each with a positive control; the normalizer's lane and connection refusals; `fin.normalize_runs` RLS (health only); the returned keys equal the old body's; no UPDATE or DELETE added. Mutation-checked (12 mutations of the function bodies; one survives and is equivalent through a table constraint).
- `346`: 79 tests became 74. 1a removed; 1b re-based on the body of `20261211110000` with the `dead_*` special handling removed and the read time asserted per state against values written in the test; 1c kept; 2 to 4 unchanged; header rewritten. `tests/helpers/normalizer_equivalence.psql` now holds the `20261211110000` body as reference.
- One more existing test edited: `344` test 147 (it asserted `ar_account_as_of = last_normalized_at`; now `= data_read_at`, the spec's change).
- Speed (synthetic production-size dataset, alternating old and new, four pairs): second run old median 4.62 s, new 4.65 s (+0.6 percent; limit +10 percent). Equivalence with the re-based reference: full scale 11 of 11 states identical; every pgTAP fixture 0 differences (69 compared calls).
- Runs on the final commit, one after the other: `node scripts/test-db.mjs --no-reset` twice, both PASS (86 files, 5,267 tests each); `gen-db-types --check` ok; `pnpm typecheck` exit 0; `node --test scripts/*.test.mjs supabase/core/seed/*.test.mjs` 221 of 221.

## Production steps (gitignored files in `supabase/core/bootstrap/manual-migrations/`; the human step is H-106)
1. Part 45 and its check must already have run (part 46 refuses without it).
2. SQL Editor: `part-46-T-332-precheck.sql`: 17 rows, every ok true. Send the rows if any is false.
3. SQL Editor: `part-46-T-332.sql` (one transaction; the migration word for word; refuses a second run, refuses without part 45, refuses if any of the eight functions is not exactly the repository version; changes no row; nothing to fill in).
4. SQL Editor: `part-46-T-332-check.sql`: 18 check rows, every ok true, plus one information row per current QuickBooks connection (production: 19 rows in all; the information row says the read time is "not recorded" until the first processing run: that is expected).
5. The morning after (or after a manual sync from Settings): `finance-read-time-after-part-46.sql` (read-only, times only): one row per connection, `ok` true and note "as expected".
6. Then merge the app part (the order: part 46 BEFORE the merge).
Proven locally in one rolled-back transaction: the migration undone; precheck 17 of 17 true; four refusals (without part 45, a changed function, an overload, the column already there); the part; check 18 of 18 true; definitions, grants and comments identical to the migrated local database; a second run refused; the after-query returns "as expected" on a fixture run.

## Deploy order (checked against the code)
(a) The app as it is on this branch is correct against the new SQL: every call passes only `p_lane` (and the normalizer `p_lane, p_connection_id`), every result is read by column name from the first row with no strict schema. (b) The only changed function called with no person on a page is `core.fin_qbo_normalize` (the processing job, service_role); its new body needs the new column, which part 46 adds in the same transaction. (c) Part 46 before the merge is safe, and the other order is also safe (the new app maps missing columns to null and falls back to today's rule).

## Risks and what is not verified
- Production-only facts: that production's `core.sync_runs` carry the job, trigger and kind values the code writes, whether webhook runs happen there, the clock difference between the job server and the database (the cap makes it harmless; the after-query shows whether it was used), the first run after the part. Every comparison with QuickBooks is Saurabh's and the controller's (spec 18.12).
- The previous-body md5 values in the precheck and the guard are the repository's; production matches only if parts 43 and 45 were run as written (the part refuses otherwise, nothing changes).
- `exclusion_marks` is still not written (D-100); the A/R account line stays withheld.
- Full security and code review of this SQL: the lead's (spec 18.10 step 8).

## Needs a human
H-106: the production steps above (Saurabh).
