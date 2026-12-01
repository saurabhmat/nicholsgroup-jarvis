# Part 44 (D-88, H-100): default profit and loss basis of lane PKG becomes cash

Four gitignored files in `supabase/core/bootstrap/manual-migrations/` (run by hand in the production SQL Editor; agents never run them there):
- `part-44-D-88-basis-cash-precheck.sql` (8 rows: 5 hard, 3 information: current value, cached P&L counts per basis, version)
- `part-44-D-88-basis-cash.sql` (one transaction, variables v_lane = PKG, v_target = cash)
- `part-44-D-88-basis-cash-check.sql` (7 rows: 5 hard, 2 information)
- `undo-part-44-D-88-basis-cash.sql`

When: only after the PR from `agent/T-333` is merged and deployed AND part 43 has run; best the morning after the first nightly run (both bases cached).

How the version is built: the current version with `finance.accounting_method` set (finance object created if absent), via `||`; asserted equal to the old config once that one key is removed from both (an empty `finance` object created only by the key counts as absent); inserted as version + 1 with `created_by` null (as part 42); re-read and compared. Already the target: writes nothing. Refuses: lane missing or disabled, no config, finance not an object, value not accrual/cash, part 43 functions missing.
Undo: writes a copy of the stored previous version, only when the current value is cash, the previous holds no cash and the two are equal apart from that key.

Proof (local database, one transaction rolled back, begin/commit stripped in the proof copy): key absent: precheck 5 of 5 hard rows true, part wrote v6, check 7 of 7 true, part again nothing, undo wrote v7 (key absent), undo again nothing; key accrual: part then undo gives accrual; finance with another key: that key kept; unrelated version on top: undo writes nothing; negatives (lane disabled, no config, finance not an object, invalid value): each raised, row count unchanged, undo wrote nothing. After the rollback: 10 lane_config rows, PKG at version 5, no test lane left.

Not verified: that Intuit honours the cash basis and that a bank balance in the Balance Sheet is the same in both bases (H-035, H-089); the code and spec state that it is.
