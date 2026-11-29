# Checkpoint for Nov 27, 2026

**Where things stand:**
- Checkout: `~/dev/pubk-projects/jarvis/pilot-build`, branch **`agent/checkpoint-2026-11-27`** (from `origin/main`).
- origin/main = `b9a12b6` (PR #77 merged: T-302). PR #76 (T-300, T-301) merged earlier the same day. Both pushed and merged by Saurabh.
- **One commit on this branch is not on `main`**: this file. Saurabh pushes (steps at the end), or it goes in with the next task's PR.
- Nothing is being built. No builder or reviewer is running.

## Built today: the finance controller's three reports (Phase B13)
Asked by Saurabh on Nov 27: "Cash report; Aged AR report; Invoices and received payments by week", computed directly from QuickBooks, about 4 weeks back, no sample layouts (so the layouts are ours). Spec: `docs/specs/finance.md` §15. Finance now has tabs: Overview · Cash · Receivables · Invoices & payments.

| Task | What | PR | Production SQL |
|---|---|---|---|
| T-300 | Tabs; Receivables: aged AR by customer, five buckets, open invoices per customer, a line comparing with QuickBooks' own AR aging total | #76 | part 38 |
| T-301 | Invoices & payments by business week (current week to date + 4 completed weeks), bar chart, detail of a chosen week | #76 | part 38 |
| T-302 | Cash: book balance per bank account today and at each week end, change, totals | #77 | part 39, then enable |

Each piece: build, security review and code review (no BLOCKER or HIGH in any), one fix list, security re-check (clean). Details and open LOWs: `docs/plan-review.md`, "T-300 and T-301: subagent reviews" and "T-302: subagent reviews".

## What Saurabh has NOT reported yet (start here next time)
The code is merged; the agent has seen no production result. Ask for these, in order:
1. **H-088, part 38:** was `part-38-T-300.sql` run in production and did `part-38-T-300-check.sql` return 17 rows, all true? Until it is run, the Receivables and Invoices & payments tabs say "unavailable".
2. **H-089, part 39:** was `part-39-T-302.sql` run and did `part-39-T-302-check.sql` return 21 rows, all true? Until then the Cash tab says "unavailable".
3. **Screens:** nobody has seen any of the three tabs in a browser. Desktop and iPhone screenshots, or what looks wrong (tab row, customer rows opening, chart and legend, week detail, cash table).
4. **Cash history is OFF by default.** To switch it on for PKG (H-089 steps 5 to 7): run `pkg-cash-accounts-list.sql` (he had it open in the editor at the end of the session), decide whether any listed account is used only for payroll or to pay one person (if yes: stop, its id goes on `finance.payroll.account_ids` first), then `enable-cash-history-T-302.sql` and `check-enable-cash-history-T-302.sql` (6 rows true). Undo: `undo-enable-cash-history-T-302.sql`.
5. **After the next 02:00 New York run:** do the week columns fill in, and does one account's balance for one past Friday match QuickBooks (yes or no, not the amount)?

## Known limits to tell him again if he asks
- **Nothing in T-302 was tried against Intuit.** The Balance Sheet request (`start_date = end_date = the Friday`) and the row shape come from our fakes. If the week columns stay "Not read yet" / "Not available": get the Vercel log lines `qbo.cash_history.not_stored` and `qbo.reports.done` (dates, counts, error kind; no figures) and fix the projection.
- A bank account with a zero balance on a date, one opened later, or a parent account with sub-accounts shows "not available" and that week has no total. No zero is invented. If the live check shows QuickBooks leaves zero-balance accounts out, store 0.00 for an asked account absent from a valid report (follow-up, not built).
- The Receivables comparison line says "withheld" until the next QuickBooks sync after part 38, and stays withheld if any invoice was dropped for a payroll, employee or excluded-person reason, or when the lane has several current QuickBooks connections.
- Not shown anywhere: invoice numbers (not stored); sales receipts, credit memos, refunds, transfers (not synced); money in and out. US dollars only.
- The row "the installed normalizer is exactly the repository version" of `check-part-22.sql` is false after part 38, by design.

## Decisions taken today (all in `docs/backlog.md` Phase B13 and `docs/plan-review.md`)
- Live figures from the synced QuickBooks data, not the controller's file (Saurabh agreed). Weeks: `lane_config.finance.reports.weeks`, 1 to 13, default 4.
- Aged AR by due date; 50 customers by total, 25 oldest invoices each; caps said on the page.
- Cash: balances only; weekly history off by default (`finance.reports.cash_history`), enabled per lane by a manual SQL pair after a person looks at the account list (security M-1: a payroll-only bank account shows the payroll run as its weekly change). D-27 unchanged: no Balance Sheet is cached.
- H-024 (live PKG QuickBooks file connected) is Saurabh's statement of Nov 27; its box was left as it is.
- Open LOW, not fixed (he was told; he has not asked for them): three rare payroll-related gaps in the Receivables comparison line (N-1 to N-3); a permanent cash-read failure is visible only in the logs.

## Earlier items still open (unchanged today)
- From Nov 25: the header check in production (T-299), the Supabase MFA hook, H-087 (Messages layout on a screen), H-083, H-085, details of the first live Teams send.
- H-074 (Robert's sign-in and ownership), D-61, D-58, D-60, H-064/H-065, D-27, H-006/H-007/H-009, D-8.
- The "changes to the Pub K interface" he mentioned on Nov 22 were recorded as Phase B10 on Nov 23; nothing new was asked today.
- Not built, waiting for a word: T-292 (posting in team channels), T-298, fixes for the LOW findings of the security suite.

## How this work was run (for the next session)
- One builder at a time (1 core, 3.9 GB); reviewers were given the diff and the spec, not conclusions; fixes went back to the same builder; the security reviewer re-checked. The two reviewers ran together: fine for them, but the stop check's full test run then times out or catches half-written files.
- **New today:** builders run tests package by package and missed the root script tests (`recharts` was not on `scripts/dependency-allowlist.test.mjs`; the stop check caught it). Briefs now name `node --test scripts/*.test.mjs supabase/core/seed/*.test.mjs`, and the lead runs those plus the whole `apps/web` suite (about 5 minutes alone) on the finished branch.
- Never: pushing, production, `pnpm test:db`, `supabase db reset`, Playwright or e2e runs, any `.env*` file. pgTAP only with `node scripts/test-db.mjs --no-reset`. The local database has parts 38 and 39 applied.
- The Bash guard refuses any command whose text contains the push command, even inside a file being written: write such files with the Write tool.
- Briefs: `.agent/tasks/T-300-brief.md`, `.agent/tasks/T-302-brief.md` (untracked, on disk).

## To get this checkpoint onto `main` (Saurabh)
1. `cd ~/dev/pubk-projects/jarvis/pilot-build`
2. `git push origin agent/checkpoint-2026-11-27`
3. `gh pr create --base main --head agent/checkpoint-2026-11-27 --title "Checkpoint Nov 27: finance reports built and merged" --body "Docs only: the checkpoint note. No code."`
4. Merge the PR on GitHub.

Or leave it: the next task branch starts from this checkout and carries it in its PR.
