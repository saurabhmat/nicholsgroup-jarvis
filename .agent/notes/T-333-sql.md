# T-331 (item 2), T-333, T-334, T-336 (b): database part. Decisions and signatures as built (Dec 1, 2026)

Branch `agent/T-333`. SQL, pgTAP, generated types and the gitignored production files only. Spec: `docs/specs/finance.md` section 16.

## Migrations (in `supabase/core/supabase/migrations/`)
| File | Holds |
|---|---|
| `20261210100000_finance_left_out_bank_accounts.sql` (A, T-331) | `core.home_finance_context`, `core.home_finance` |
| `20261210110000_finance_basis_periods_parent.sql` (B, T-333, T-334) | `core.finance_default_basis` (new), `core.finance_pnl_window` (7 args), `core.finance_pnl` (3 args), `core.home_finance` again |
| `20261210120000_finance_ar_account_line.sql` (C, T-336 b) | `core.finance_overview` |
| `20261210130000_finance_pnl_last_month_end.sql` (D) | follow-up to B, see "Difference 1" |
| `20261210140000_finance_parent_header_on_data_row.sql` (E) | follow-up to B, see "Difference 2" |
| `20261210150000_fin_report_cache_has.sql` (F) | `core.fin_report_cache_has(p_lane text, p_connection_id uuid, p_report text, p_params jsonb) returns boolean`: INVOKER (mirrors `fin_report_cache_put`; adds no privilege), stable, `search_path = ''`, service_role only. Same key as the writer (params_hash = sha256 of the jsonb text). False for a connection that is not the lane's QuickBooks connection; null arguments 22004. Every stored row counts (the connector never stores a mismatching report). Test file 345 (21 tests). If the RPC errors, the job should treat it as "not cached" and fetch (one request; skipping could leave last month empty). |

## Signatures as built (output columns in order; every column of the old shape keeps its place, new ones are LAST)
- `core.home_finance_context(p_lane text)`, DEFINER: old 9 columns + `bank_accounts_left_out jsonb`.
- `core.home_finance(p_lane text)`, INVOKER: old 23 columns + `cash_left_out integer, cash_left_out_names jsonb, cash_unmapped_names jsonb`.
- `core.finance_default_basis(p_lane text) returns text`, DEFINER: `accrual`, `cash`, or null (no finance view at AAL2 for that lane). Grants: authenticated, service_role (the pattern of `finance_report_weeks`).
- `core.finance_pnl_window(p_lane text, p_start date, p_end_from date, p_end_to date, p_mapping_mode text, p_connections uuid[], p_method text)`, INVOKER: old 9 columns + `pnl_basis_requested text, pnl_income_only, pnl_other_income, pnl_cogs, pnl_expenses_only, pnl_other_expenses` (numeric(18,2)).
- `core.finance_pnl(p_lane text, p_period text, p_basis text default null)`, INVOKER: old 16 columns + `basis, default_basis, pnl_basis_requested` (text) + the five split sums. Periods: `week`, `mtd`, `last_month`, `ytd`.
- `core.finance_overview(p_lane text)`, INVOKER: old 9 columns + `ar_account_balance numeric(18,2), ar_account_difference numeric(18,2), ar_account_as_of timestamptz, ar_account_reason text`.
All six: `search_path = ''`, owner postgres, stable, `revoke ... from public, anon`, `grant execute ... to authenticated, service_role` (what the five old ones had), comments kept or extended. Drop and create where the return type or argument list changed; no overload remains.

## Callers and the old shape (deploy-order evidence)
- `home_finance_context`: called by the SQL functions `home_finance`, `finance_pnl`, `finance_overview`, `home_finance_detail`, `finance_receivables`, `finance_weekly`, `finance_week_detail`, `finance_cash` and the cash job's helpers, all with `select * into c`; one column at the end changes none. No app call.
- `home_finance`: `apps/web/lib/home-finance.ts` only (`rpc("home_finance", { p_lane })`), reads columns by name.
- `finance_pnl`: `apps/web/lib/finance-page.ts` (`rpc("finance_pnl", { p_lane, p_period })`). A call with two named arguments resolves to the 3-argument function (tested with named arguments, as PostgREST sends them). The 2-argument function is gone, so no ambiguity.
- `finance_pnl_window`: only `home_finance` and `finance_pnl`.
- `finance_overview`: `apps/web/lib/finance-page.ts` (`rpc("finance_overview", { p_lane })`).
- Assistant tools (`packages/ai/src/tools/catalog.ts`): mail and calendar only; no finance tool. No Inngest function, job, view, policy or other SQL function calls any of the six besides the ones above (grepped `apps`, `packages`, `scripts`, `supabase`; the pgTAP catalog tests also pass).

## Differences from the spec, and what it left open
1. **A fourth migration (D).** My test found that `core.finance_pnl` called the window with `p_end_from = p_start` for `last_month`, so a part-month report that ends earlier in that month would have matched. The spec says `p_end_from = p_end_to` = the last day. Migration B was already applied to the local database, and an applied migration is never edited, so D replaces `finance_pnl` (same signature). The production part holds all four in order.
2. **RULING (lead, Dec 1, 2026): a section header whose account id is also on a Data row is ignored (not added, report not refused; migration E); no id or an unconfirmable figure stays refused. Test F5 pins it, F11 adds a nested case.** Original text of the contradiction in spec 16.3 (the one point I could not resolve from the text).** The rule says: a header figure is added only when "(a) its account id is on no Data row" and "when (a) or (b) fails the reader returns `parent_figure_unverified`". The test list of the same section says: "the header's id also on a Data row (not added; the Data row counts)". These give different results (refusal versus a figure that ignores the header). I built the RULE (fail closed): the report is refused. Test F5 pins it. The other reading is a two-line change (ignore, do not refuse, a header whose id is on a Data row). Needs the planner's answer; the built behaviour is the safer one.
3. **A parent header with no account id** (`ColData[0].id` absent) cannot satisfy (a); it is refused (F9). The spec does not say.
4. **Group of a header.** "The group of the nearest preceding row at level 0 that has one" is read as including the header itself (a level-0 section header carries its group). Rows with a level that is not a whole number make a report with a figure-carrying header refuse.
5. **Reasons and their order in the window:** `report_not_cached`, `basis_mismatch`, `report_not_split_by_class`, `report_has_columns`, then `report_empty`, `figure_unreadable`, `parent_figure_unverified`. The spec gave no order between `basis_mismatch` and the older reasons. `pnl_basis_requested` and the split sums are null on a reason row; on the ok row the five sums are `0.00` when a group has no row.
6. **`pnl_method` changes meaning** (spec): it is now the basis the report HEADER states, null when the header states none. With a header that states the basis (production's November report did, H-096 query 4) nothing changes. With none, the live card's basis word and the group sum's condition 5 read null ("accounting method unknown"). I compared old and new on the same synthetic rows both ways: with a stated basis 13 of 13 result rows are identical apart from the new columns; with no stated basis only `pnl_method` of the four P&L rows differs.
7. **Column order of `finance_pnl`** and the window: the spec lists the new columns but not their order; mine is above. The app reads by name.
8. **`ar_account_as_of`** is the lane's last normalizer run (`finished_at`), as the spec says; it is null with a reason.
9. **`cash_left_out*` and `cash_unmapped_names` in a state of `bank_mapping_missing`** are 0 and `[]` (today `cash_unmapped` is already 0 there).

## The payroll argument (D-25, spec 16.2) and what I tested
The reader returns only: sums of Data rows (plus an verified parent header figure), the basis word, the flag `pnl_partial`, dates and reasons. It never returns a report total (rule 7), and `fin.report_cache` is not exposed. So a payroll amount can only reach a reader through a Data row that was not removed, which the connector prevents, or through a total, which the reader never returns. The new parent rule READS a closing Summary but returns only whether it ties (never its value); a Summary above a removed row is withheld by the connector, so that case is refused, not leaked. Tests (file 344, "payroll:"): two bases cached with payroll rows removed; both say "totals withheld"; figures are the non-payroll rows only; a Summary that includes payroll (7777.77 / 6666.66 added) changes nothing; accrual minus cash expenses is the difference of the non-payroll rows; no returned field of either basis contains any payroll or payroll-including number; a tombstoned payroll bank account is in neither name list; F6 (withheld Summary) is refused.
**One residual the spec's argument does not name:** `pnl_partial` is per basis. If payroll had activity in the accrual report of a window but none in the cash report (accrued, not yet paid), the two flags differ, so a reader learns "payroll was accrued but not paid in this window", not an amount. It is the same kind of fact the single flag already gives. Not changed (outside the spec); for the reviewer to accept or ask to OR the flags.
The second fact to keep: the argument holds only while `balance_sheet` and `cash_flow` stay out of `fin.report_cache` (D-27) and payroll-liability accounts are tombstoned.

## Tests
- New: `supabase/core/supabase/tests/344_finance_matching_quickbooks.test.sql`, 164 tests (A: left out, unmapped, caps, ignored ids, non-array config, non-ok states; B: default basis, window per basis in either fetch order, header cases, split sums, parent fixtures F1 to F10, payroll, `finance_pnl` and `home_finance` with last month and the default; C: balance, difference, as-of, each reason and their order; denial for every function).
- Existing files edited (only where a signature or a pinned count had to move, or where the old behaviour was replaced on purpose):
  - `300_home_finance.test.sql`: the P&L fixture builder gets a header basis (default `Accrual`, `Cash` for the cash row), because `pnl_method` now comes from the header; the test "the newest month report wins" asserted that a newer CASH report replaces the accrual one, which the spec replaces by "each basis only when asked": it now asserts the accrual row is read by default, then sets `finance.accounting_method = cash` in a new config version and asserts the cash row, then restores the config; the unreadable-figure fixture is an accrual row. Plan 72 to 73.
  - `317_finance_page.test.sql`: the three signature strings; every `finance_pnl_window(` call gets the 7th argument `'accrual'`; the fixture header states `Accrual`.
  - `318_finance_current_connections.test.sql`: the signature string `finance_pnl(text, text, text)`.
  - `050_catalog.test.sql`: `core.finance_default_basis` on the two reviewed lists (definer functions; callable by authenticated).
  - `336_security_function_isolation.test.sql`: 105 to 106 callable functions, 85 to 86 lane functions (the new function is probed cross-lane, AAL1 and cross-user automatically).
- Known failures not mine: `060_audit` test 30; `070_mfa_guard` tests 5, 16, 17, 18 (leftover rows of the earlier Playwright run).
- Differential run (rolled back, not a repository file): the old definitions (saved before migration A) against the new ones on the same synthetic rows, as the owner of a lane and as an outsider, for home, week, mtd, ytd, overview and context, in two lanes (13 rows each): identical but for the new columns.

## Production part 43 (gitignored, `supabase/core/bootstrap/manual-migrations/`)
`part-43-T-333-precheck.sql` (13 rows), `part-43-T-333.sql` (one transaction: guard, the six migrations word for word, six rows in `schema_migrations`), `part-43-T-333-check.sql` (19 rows). Proven on the local database in a rolled-back transaction: undo (versions deleted, six functions back to the previous repository definitions with the previous grants), precheck 13 of 13 true, the part, check 21 of 21 true, every one of the six functions identical to the migrated database (definition, body md5, comment, grants, security, volatility, config, owner: 6 of 6), six versions recorded, a second run refused ("already applied"), and a changed previous body refused by both the precheck row and the guard.

## Residual risks
- Per-basis `pnl_partial`: if payroll had activity in a window's accrual report but none in its cash report, the two flags differ, so a reader learns THAT payroll was accrued but not paid in that window, never an amount.
- The payroll argument holds only while `balance_sheet` and `cash_flow` stay out of the cache (D-27) and payroll-liability accounts are tombstoned.
