# T-331 (config part): production part 42, only the two real bank accounts mapped as cash accounts

Four gitignored files in `supabase/core/bootstrap/manual-migrations/` (nothing of them is committed; checked with `git check-ignore`). The QuickBooks ids are in those files only ("the two ids Saurabh named" to keep, "the two long-dead ones" to remove).

- `part-42-T-331-precheck.sql`: read-only, one select, 12 rows (item, ok, detail).
- `part-42-T-331.sql`: one transaction; variables at the top (lane, keep ids, and the two ids that leave, used only to recognise the list as it was on Dec 1).
- `part-42-T-331-check.sql`: read-only, one select, 8 rows (6 must be true, 2 information rows).
- `undo-part-42-T-331.sql`: writes a further version with the mapping of the version before the part.

## How the new version is built
The part copies the CURRENT config (`core.lane_config_current`), replaces only `entities.bank_accounts` with the existing entries whose id is a keep id (entries copied whole, ordered by id) using `jsonb_set`, and asserts that the two configs are equal once that key is removed. Insert as version + 1, `created_by` null, like the T-302 enable file. It writes nothing when the mapping already holds exactly the keep ids.

## Guards of the part (each raises and changes nothing)
Lane enabled and core-plane; config exists; `entities` an object, `bank_accounts` an array, `own_entity` text; every entry an object with text id and owner; exactly one QuickBooks connection not disconnected; each keep id in the mapping once, owned by the own entity, and an active, not deleted, bank-type account of that connection; mapping exactly the four known ids (a fifth id or a missing one raises). Re-run after success: notice, no write.

## Undo
Writes only when BOTH hold: the current mapping is exactly the keep ids, and the version immediately before the current one has a larger mapping that contains every current entry and is otherwise identical; then it copies that version's mapping. Otherwise it writes nothing and says why. (Review fix: the first draft searched any earlier version, so a second undo could have restored accounts removed on purpose in an older version.)

## Review fixes (second round)
- Part and precheck: new guard/row that every removed account's stored balance is zero or none (yes/no only, no amount); the part raises and writes nothing otherwise. Precheck now has 12 rows.
- Undo as above.
- The processing repair file's header text only (timeout note, waiting note); no SQL changed.

## Local proof (synthetic, one transaction, rolled back; the part's begin/commit lines were removed in the copies used, the only difference)
Synthetic connection, five bank accounts, a version shaped like production (mode file, own entity, four-entry mapping). Precheck all true; part wrote one version; check all true (2 listed accounts, the unmapped information row 3 locally); part again wrote nothing; undo restored four; undo again wrote nothing; part and undo again; seven negative cases (a keep id missing, a fifth id, two connections, a keep account inactive, owned by another entity, not bank-type, deleted) each raised with the version unchanged; the precheck turned false on the fifth id. After the rollback: 0 connections, 0 accounts, PKG at version 1, 6 config rows, no row with the proof ids.

Second-round proof (same method, rolled back; base state 0 connections, 0 accounts, PKG at version 1, 6 config rows, restored afterwards): precheck 12 rows true; part, check 8 rows, part again (nothing); undo right after the part wrote; undo again nothing; undo with the part never applied nothing; undo after an unrelated version on top nothing (says so); a six-entry history trimmed to four, part, undo wrote four, second undo nothing; the seven earlier negatives and two new ones (non-zero and negative balance of a removed account) raised with nothing changed; the precheck row turned false on a non-zero balance; null balances allowed.

## What else reads the mapping
- Cash by account, the Cash report tab and the weekly cash job (`core.fin_cash_accounts`): the two removed accounts leave the lists; total unchanged (they hold zero). Stored weekly balances of the removed accounts stay in `fin.cash_book_balances` but every reader goes through the mapped accounts, so they are not shown.
- Unmapped count: 5 becomes 7 (a text note and the Controls row, already red) until a later task gives deliberate exclusions their own list.
- The normalizer (`fin_qbo_normalize`) reads it to set `fin.accounts.owner_entity_code`; in mode "file" the entity code stays the own entity, so after the next processing run the two removed accounts have no owner code. No reader other than the normalizer uses that column; no figure changes.
