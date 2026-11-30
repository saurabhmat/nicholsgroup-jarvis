# T-328 (database part): the Inbox list can be asked for one mailbox
## Changes
- `supabase/core/supabase/migrations/20261209130000_inbox_messages_connection.sql`: drops `core.inbox_messages(text, text, timestamptz, text, integer)` and creates `core.inbox_messages(p_lane text, p_filter text, p_before timestamptz default null, p_before_id text default null, p_limit integer default 50, p_connection uuid default null)`. One added condition; attributes, search_path, owner, grants and comment unchanged. No table, column or other function changed.
- `packages/core/src/db/types.ts` regenerated (`p_connection?: string`).
- `supabase/core/supabase/tests/343_inbox_connection.test.sql` (52 tests). Edited `240_inbox_reads.test.sql` (3 lines: the signature in the privilege and attribute checks gets `, uuid`).
## Tests
Full suite on the local stack, three runs: see the agent report. 343 includes: no parameter = old rows and order, own mailbox A / B / union = full list, filters, paging inside one mailbox, other person (denial plus control), cross-lane (denial plus control), random uuid, QuickBooks id, AAL1, anon, no mail view, outsider, disabled company, one function with the new argument list and old grants.
## Production steps (gitignored files in `supabase/core/bootstrap/manual-migrations/`)
1. Run `part-41-T-328-precheck.sql` (9 rows, every ok true) in the production SQL Editor after part 40 and its check.
2. Run `part-41-T-328.sql` (one transaction; refuses a second run; changes no row; nothing to fill in).
3. Run `part-41-T-328-check.sql` (10 rows, every ok true).
Proven locally in a rolled-back transaction: old function restored, precheck 9/9, part, check 10/10, function identical (md5 of its definition) to the migrated database, second run refused.
## Deploy order
Run the part BEFORE the app that sends `p_connection`. The live app and the assistant tool send 3 or 5 named arguments: correct against the new function (defaults). Callers with no person: none found in SQL (no function, view, policy or dependency) or in the repository (only `apps/web/lib/inbox.ts` and `packages/ai/src/tools/catalog.ts`); the function reads `auth.uid()` and service_role has no execute right.
## Not verified
HTTP calls through PostgREST (the HTTP client is blocked for agents); proved by psql as `authenticated` with named arguments.
