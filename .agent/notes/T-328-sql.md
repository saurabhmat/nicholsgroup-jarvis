# T-328 SQL notes
- One added condition `and (p_connection is null or m.connection_id = p_connection)` next to the existing `connection_id = any (v_ids)`; the own-mailbox set (core.mailbox_ids for auth.uid() and p_lane) and RLS are unchanged, so an id outside the caller's own mailboxes in p_lane matches nothing: same empty set, same code path, no error.
- Old signature dropped, new created in one migration (create or replace cannot add a parameter). Nothing in the database depends on the function (checked pg_proc bodies, views, policies, pg_depend).
- API proof by HTTP not done: the command-line HTTP client is blocked by guard-bash for agents; proved by psql as role authenticated (named arguments: 3, 5, 4 plus connection, 6). PostgREST resolves by argument names; one function exists.
- Disabled company: the call shows nothing, with and without p_connection (pinned in 343).
- Open: none.
