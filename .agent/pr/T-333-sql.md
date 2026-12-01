# T-331 (item 2), T-333, T-334, T-336 (b): the database part

Branch `agent/T-333`. Approved by Saurabh, Dec 1, 2026 ("revuiew attached and go with your recommendations"). This note covers the SQL, the pgTAP, the generated types and the production part only; the app, the connector and the config schema are other changes of the same PR. Spec: `docs/specs/finance.md` section 16. Notes: `.agent/notes/T-333-sql.md`.

## BEFORE merging: run the database part in production (H-102)
In the gitignored `supabase/core/bootstrap/manual-migrations/`, in the Supabase SQL Editor of the PRODUCTION project, after part 41 and its check:
1. `part-43-T-333-precheck.sql`: 13 rows, every `ok` true. If one is false, stop and send the rows.
2. `part-43-T-333.sql`: one transaction; it refuses a second run and a failed condition; it changes no row except seven added rows in `supabase_migrations.schema_migrations`. Nothing to fill in.
3. `part-43-T-333-check.sql`: 23 rows, every `ok` true (if only md5 rows fail, the SQL Editor changed whitespace: say so).
Then merge. The config parts (H-099 left-out accounts) run only AFTER the deploy; H-100 (default basis) any time.

## What changes
- **Migration A** `20261210100000_finance_left_out_bank_accounts.sql`: `core.home_finance_context` gains `bank_accounts_left_out`; `core.home_finance` gains `cash_left_out`, `cash_left_out_names`, `cash_unmapped_names`; `cash_unmapped` stops counting left-out accounts (T-331).
- **Migration B** `20261210110000_finance_basis_periods_parent.sql`: new `core.finance_default_basis`; `core.finance_pnl_window` takes a basis (7th argument), returns the header's basis, the five group sums and applies the parent-account rule; `core.finance_pnl(p_lane, p_period, p_basis default null)` replaces the 2-argument function and knows `last_month`; `core.home_finance` reads the default basis (T-333, T-334).
- **Migration C** `20261210120000_finance_ar_account_line.sql`: `core.finance_overview` gains `ar_account_balance`, `ar_account_difference`, `ar_account_as_of`, `ar_account_reason` (T-336 b).
- **Migration D** `20261210130000_finance_pnl_last_month_end.sql`: `last_month` asks for the report that ends on the month's last day (a fault found by my own test after B was applied locally; an applied migration is not edited).
- **Migration E** `20261210140000_finance_parent_header_on_data_row.sql`: ruling of Dec 1, 2026 (lead): a section header whose account id is also on a Data row is ignored (the Data row counts once; the report is not refused); no id or an unconfirmable figure stays refused.
- **Migration F** `20261210150000_fin_report_cache_has.sql`: `core.fin_report_cache_has(p_lane, p_connection_id, p_report, p_params) returns boolean` for the reports job (`ReportCacheStore.has`); service_role only; called by a job, so the part must be in production before the merge. Test `345_fin_report_cache_has.test.sql` (21 tests). On an RPC error the job should treat the report as not cached and fetch it.
- **Migration G** `20261210160000_finance_review_fixes.sql` (review fixes): the A/R account line is shown only when every current connection's latest run has `exclusion_marks`, else the new reason `not_verified_yet` (new definer `core.finance_exclusion_marks_ready`); the parent rule checks the section Summary also when it ignores a repeated header; `core.fin_report_cache_has` takes `p_as_of_after`.
- Generated types: `packages/core/src/db/types.ts`.
- Signatures, returned keys and reasons are in the notes file. Every function keeps `search_path = ''`, owner, grants (authenticated and service_role execute; anon and public none) and a comment.

## Tests
- New `344_finance_matching_quickbooks.test.sql`: 178 tests. Cross-lane denial tests: `A, cross-lane` (home_finance and the context for another lane: no_access, no name, not the other lane's left-out list), `A, cross-lane (reverse)`, `B, cross-lane` (default basis, finance_pnl, last_month, window in both bases, home_finance), `B, cross-lane (reverse)`, `C, cross-lane` and `C, cross-lane (reverse)` (A/R account balance of the other company). Each denial has a positive control; AAL1, no finance view (admin_technical) and anon for every function.
- Edited existing tests: 300 (header basis in the fixture; the "newest wins whatever the basis" case now asserts the new rule; plan 73), 317 and 318 (signatures), 050 (the new definer on the two reviewed lists), 336 (106 and 86 counts). Reasons in the notes.
- `node scripts/test-db.mjs --no-reset` three times: 83 files, 5,057 tests each; the only failures are the known leftovers of the earlier Playwright run: `060_audit` test 30 and `070_mfa_guard` tests 5, 16, 17, 18 (not changed by this work).
- Old against new on the same rows (rolled back): identical but for the new columns; with a header that states no basis only `pnl_method` differs.
- Production part proved on the local database in a rolled-back transaction: undo, precheck 13 of 13, part, check 23 of 23, all six functions identical to the migrated database, a second run refused, a changed previous body refused.

## Deploy order (answered with evidence)
- (a) The live app against the new functions: it calls `core.home_finance(p_lane)`, `core.finance_pnl(p_lane, p_period)`, `core.finance_overview(p_lane)` (and others not changed), reading columns by name with tolerant parsers; the two-argument `finance_pnl` call resolves to the new function (tested). New columns are ignored; the new reasons (`basis_mismatch`, `parent_figure_unverified`) would read as "Not available yet". The one visible difference: `pnl_method` is the header's basis; production's November report states it (H-096 query 4), so no change there. The assistant's tools (`packages/ai/src/tools/catalog.ts`) have no finance tool.
- (b) Without a person on a page: none of the six is called by a job, Inngest function, view or policy. The context function is called by other SQL functions only, with `select * into`.
- (c) So the part may run BEFORE the merge and must (the merged job fetches the second basis that night; the merged page sends `p_basis`). It is safe with the live app.

## Not verified
- Production itself; Intuit's behaviour (H-035: the basis parameter, the header, how a parent account's own postings appear). The parent rule is tested on synthetic shapes only.
- Residual risk: per-basis `pnl_partial` tells a reader THAT payroll was accrued but not paid in a window, never an amount.

## Needs a human
1. H-102 before the merge (above).

## Residual risks (added)
- `parent_figure_unverified` appears exactly when a removed payroll row sits under a figure-carrying header, so comparing windows or bases can tell a reader THAT payroll is booked inside that parent's section: no amount, no name.
