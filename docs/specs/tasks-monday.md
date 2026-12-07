# Spec — Tasks from Monday.com boards (D-120)

Status: **approved to build** on Saurabh's words of Dec 7, 2026 (§2.1: "you can build that exact same functionality"; "Nichols Group will have all the boards, so let's build that functionality"); written by the planner the same day. The open questions of §17 are built with their defaults until he answers. Tasks T-377 – T-383, Phase B20 of `docs/backlog.md`.
Source of the request: `docs/backlog.md` D-120 (Saurabh's words, the lead's review, his answers) and the handoff of the dashboard he built in another application on this machine (`subscription-management-dashboard`, `docs/NICHOLS_GROUP_DASHBOARD_HANDOFF.md`, read-only). The other application keeps running and is left alone.

**No real ids in this repository.** The handoff and its code hold real Monday workspace ids, board ids and board names. None of them appear in this spec, the backlog, code, tests or fixtures (rule 10). They go only into the production settings, through gitignored operator SQL (§14). Examples here use synthetic ids (`9000000001`, folder `9100000001`, workspace `9200000001`) and names ("Alpha Co", "Website Refresh").

## 1. Purpose

Robert wants to see which projects are running and where each one stands. Saurabh built that view over Monday.com boards in another application; this work brings the same view, with the same functionality (editing included), into the portal, behind the portal's sign-in, company isolation and approvals.

## 2. Scope and out of scope

### 2.1 Saurabh's words

- Dec 7, 2026 (D-120, verbatim): "See, we are going to just put the tasks under Pub K Group, Nichols Law, and then the Nichols Group, which will include both the tasks from both the companies. We don't need the tasks under Nichols Capital for now, and we just copy everything, whatever is there for the boards. I can put the Monday API key, or whatever you need. You can tell me, and then you can build that exact same functionality. Robert is the one who is going to probably look at those tasks so that he can see which projects are running, what the status is, and so on. That's why we need the same view that we have currently in the other applications. Let me know if you need anything more from the other application. Both the pages will keep on running. We don't have to worry about the other application, but we need to integrate first here."
- Dec 7, 2026, later (scope change, verbatim): "I'll say for now: just put all the boards. Let's first integrate everything under Nichols Group. Once we are happy there, then we can move whatever board needs to show up at one place or another. Nichols Group will have all the boards, so let's build that functionality."

### 2.2 First delivery (what is built now)

- **The group Tasks page is the first page delivered** (`/group/projects`, menu label "Tasks") and the page every acceptance test is written against.
- The group is a view over companies, never a company (rule 1). So **all boards and the one Monday connection sit in the settings of ONE holder company**, chosen by the operator SQL, never by code. The lead proposes Pub K Group (PKG) as the holder because sending is on there (D-71). The holder's own Tasks page does not show the boards (`monday.show_on_company_page: false`, §5); it shows one line pointing to the group page.
- The company Tasks page (`/<CODE>/projects`) is built from the same components in the same tasks, so that moving boards later needs no build. It is not the target of the first hand-over.
- Everything of the source: dashboards switcher, overview of all tasks with filters and stat cards, projects table with expandable task lists, ranking, completed projects, board view with groups and subitems, the task drawer with every field and the comment thread, inline editing, new tasks and subitems, archive, comments.
- Every write to Monday goes through `packages/modules/approvals` (§9). The person's own click is the approval of exactly that change, as with Send in Teams (spec `messages.md` §10.3).
- Three portal tables for ranking, task priority and completed projects (§8).

### 2.3 How boards move later (no rebuild)

A board is moved to another company by moving its entry from the holder's `monday` settings to that company's `monday` settings (a new settings version for each, operator SQL), and by connecting Monday in that company (its own token, §6.4). A company whose `show_on_company_page` is true then shows its boards on its own Tasks page; the group page shows them under that company. Rankings, task priorities and completed marks of a moved board stay with the old company (they are keyed by company); the operator SQL that moves a board may copy its rows (a later, separate step). Before a board moves to Nichols Law, Nichols Law's sending switch and Monday policy decide whether its boards are editable there (§9.5).

### 2.4 Out of scope

- Nothing is stored about tasks: no index, no sync, no search, no AI. The assistant (Claire) and the daily briefing get no task tool and no task text. The index (T-069) and the `get_tasks` tool (T-150) stay for later.
- Nichols Capital gets no boards (his words). Its Tasks page stays as it is.
- No deletes in Monday (rule 13). Archive is a status label, as in the source.
- No change to a board's structure: no new columns, groups, labels or boards (§9.6 for the Archive label).
- No copy of rankings or completed marks from the other application (both keep running; each keeps its own).
- No webhooks from Monday (polling, §7), no notifications, no phone redesign (§11.6 says what the phone gets).
- The public access and the `admin_session` cookie of the source are dropped.

## 3. Rules applied

- **Rule 1.** Every route, read, cache entry, table row and action carries `laneId`. The group page asks each member company through that company's own route (§12).
- **Rule 2.** Workspaces, dashboards, boards, hidden boards, default ranking, the flags and the owners-only switches are company settings (`lane_config.monday`, §5). No company code, board id or board name in code. Dashboard icons are a setting too (the source maps them by dashboard id in code).
- **Rule 3.** Three tables, each with `lane_id`, RLS and pgTAP with a cross-lane denial test, in the same change (§8, T-377).
- **Rule 4.** Monday is called only from `packages/connectors/src/monday`. The token is read only from the Vault, never logged, never in a prompt, never sent to the browser.
- **Rule 5.** Every Monday write is an approvals action (§9). The three portal tables are the portal's own data, not external writes.
- **Rule 6.** Task names, column values and comments are read live and never written to the database, logs, Next's data cache or browser storage. A short server-side memory cache per company is allowed (§7.2). Typed content of an action is held only while the action is open (§9.3).
- **Rule 9.** Monday text is untrusted: shown as text, never as HTML, never deciding access or starting an action (§13.3).
- **Rule 10.** Synthetic data and a fake Monday GraphQL server only (§15).
- **Rule 13.** No deletes.

## 4. Decisions

### 4.1 Given by the lead (not reopened)

| # | Decision |
|---|---|
| L-1 | Live, nothing stored (rule 6, the raw guard: `monday` is a content provider). A memory cache per company (§7.2). No assistant or briefing access. |
| L-2 | Per company: each company has its own Monday connection (token in the Vault) and its own list of dashboards and boards in `lane_config.monday`. A board belongs to exactly one company. A new board in a known folder joins that folder's dashboard; a new top-level folder is not shown until it is in the settings. |
| L-3 | Group page: Tasks is a group menu entry; it asks each member company the person can open for its snapshot and shows them together; an edit goes to the board's own company. The group never widens access. |
| L-4 | Access: sign-in, AAL2, membership, the `projects` view, the module gate. "Mark completed / Reopen": owner of the company. |
| L-5 | Three portal tables with `lane_id`, RLS, pgTAP (§8). |
| L-6 | Every Monday write through approvals; action types, gates and no deletes as in §9. Where a company has sending off, its boards are view-only and the page says so in one line. Agents never change the switch. |
| L-7 | Same view, ported components inside the portal shell; the dark sidebar becomes the inner column of the Tasks page without its brand tile; portal fonts. |
| L-8 | Monday text is shown as text only. |
| L-9 | Polling and caching that keep the feel without the source's rate risk (§7). |
| L-10 | Tests with a fake Monday server and synthetic boards only. |
| L-11 | (Scope change, Dec 7) all boards in one holder company first; the group page first; a per-company switch for the company's own page (§2.2, §5). |

### 4.2 Taken by the planner

| # | Decision | Reason |
|---|---|---|
| P-1 | Who edits: **owner of the board's company** for Monday writes and for the three portal tables. Other members with the `projects` view see the page read-only. | Approvals' approver role is owner (`approvals.approver_roles`, `act.write_roles` default). The source let anyone edit because it had no sign-in. |
| P-2 | **One action per change.** A cell edit, a rename, a move, a new task, a new subitem, a comment: one action each. Archiving N tasks: N actions from one click (at most 50). | The approvals state machine knows `verified` and `failed` only; a partial batch has no honest state. |
| P-3 | **Pressing the control is the approval** (propose, approve with the hash just computed, claim, execute, verify, in one request), as Teams Send. The authenticator step-up has its own window for Monday (`approvals.monday_step_up_max_age_s`, §5.3); editing is unlocked once per window ("Unlock editing"). | Asking for a code on every cell edit would make the view unusable; asking never would let a stolen AAL2 session edit boards. |
| P-4 | **Drift check on updates.** The browser sends what it showed for each touched column; the writer re-reads the item and refuses with `target_changed` when Monday holds something else, writing nothing. | The source overwrote blindly. Approvals spec §6 asks for `expected_before`. Behaviour change listed in §17 (Q-3). |
| P-5 | **No Archive label is created.** A board whose status column lacks an "Archive" (or "Archived") label cannot archive from the portal; the control says why. | Creating a label changes the board itself, which is outside "change a task". |
| P-6 | **No marker column on his boards.** A create after an unknown outcome is found by a read (§9.4), never retried blindly. | The marker column (approvals spec Q-A7) would change every board. |
| P-7 | **All typed content of a Monday action (cell values, names, comment text) needs `store_outbound_drafts`** and is purged at every terminal state, as Teams text. | Task names and values are content of a content provider (rule 6); one rule for all Monday payloads is simpler to test than a per-field rule. |
| P-8 | **Avatars: initials only**, no Monday photo URLs. **No user emails** in the snapshot. | No outside image loads from the page; less personal data in the browser. The source falls back to initials already. |
| P-9 | Discovery matches folders by **folder id**, not by name. | The source matches by name: renaming a folder in Monday would split a dashboard. |
| P-10 | The group page fetches each company's snapshot **from the browser through the company's own route**. | The group page then reaches no connector at all; the group structure test stays as it is (no named exception). |
| P-11 | New packages: `lucide-react`, `@radix-ui/react-popover`, `@radix-ui/react-dialog`, each pinned exactly in `apps/web` with an allow-list line. `tw-animate-css` is not added (the drawer slides with the portal's own transition classes). | The portal has none of them (`packages/ui` has `clsx` and `tailwind-merge` only). Same icons and same popover and sheet behaviour as the source. |

## 5. Settings: `lane_config.monday` (T-377)

A new optional strict section of `laneConfigSchema` (`packages/core/src/lane-config/index.ts`). Absent = the company has no Monday boards. Every object is `z.strictObject`; ids are digit strings; every string is scanned by the existing secret check.

### 5.1 Fields

| Field | Type, bounds | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | `false` | Nothing is read from Monday for this company while false. |
| `show_on_company_page` | boolean | `true` | Whether the company's own Tasks page shows its boards. False: the page shows one line, "The Monday boards of <company> are shown on the <group name> page", with a link to `/group/projects` when the person has the group; the snapshot route still answers (the group page uses it). The first delivery sets it false for the holder. |
| `workspaces` | array of `{ id: digits(1..20), discover: boolean }`, max 10 | `[]` | Monday workspaces this company's boards live in. Discovery (5.2) scans only those with `discover: true`. |
| `discovery` | boolean | `false` | Master switch for discovery (5.2). |
| `dashboards` | array, 1..30 when `enabled` | `[]` | See 5.1.1. Order = the switcher's order. |
| `default_dashboard` | dashboard id | absent = the first dashboard (the reader picks it; nothing is stored) | Must name a dashboard of the list (refine). |
| `hidden_board_ids` | array of digits, max 200 | `[]` | Boards never shown, never written, even when discovered. |
| `skipped_group_titles` | array of text 1..100, max 20 | `["Project Summary"]` | Monday groups left out with their items (case-insensitive exact title, as the source). |
| `done_labels` | array of text 1..50, max 10 | `["Done", "Complete", "Completed"]` | Status labels that count as done (case-insensitive). |
| `archive_labels` | array of text 1..50, max 5 | `["Archive", "Archived"]` | Status labels that mean archived (the source treats both). The first is the one written when archiving. |
| `task_priorities` | fixed | — | Not a setting: Critical, High, Medium, Low (the table check, §8). |

#### 5.1.1 A dashboard

| Field | Type, bounds | Default | Meaning |
|---|---|---|---|
| `id` | `^[a-z0-9-]{1,40}$`, unique in the company | — | Also the `?dashboard=` value and the key of the ranking rows. |
| `name` | text 1..80 | — | Shown in the switcher and the title ("<name> Dashboard" unless it ends in "Dashboard", as the source). |
| `icon` | enum `monitor, calendar, landmark, wallet, megaphone, users, briefcase, book, archive, compass, dashboard` | `dashboard` | The switcher icon (the source maps icons from dashboard ids in code). |
| `folder_id` | digits or `null` | `null` | The Monday top-level folder whose new boards join this dashboard (5.2). |
| `new_boards_section` | text 1..80 | `"New Boards"` | Section title for discovered boards on a dashboard with more than one section. |
| `no_due_dates` | boolean | `false` | No due column, filter, sort or due cards (source `noDueDates`). |
| `all_columns` | boolean | `false` | An opened project shows every Monday column (source `allColumns`). |
| `owners_only` | boolean | `false` | Only owners of the company see this dashboard (§13.1). |
| `default_ranks` | array of board ids, max 50 | `[]` | The ranking used until one is saved for this dashboard (top first). |
| `sections` | array 1..10 of `{ title: text 1..80, companies: array 1..30 of { name: text 1..80, boards: array 1..50 of { id: digits, name: text 1..120 } } }` | — | Sidebar sections; "companies" here are the source's labels inside a dashboard (for example "Alpha Co"), not portal companies. `name` of a board is only a fallback: the live Monday name replaces it. |

### 5.2 Discovery (when `discovery` is true)

- Scans folders and active boards of each workspace with `discover: true`, paged (the source does not page: folders limit 100, boards limit 500).
- A board not configured, not hidden, whose top-level folder id equals a dashboard's `folder_id` joins that dashboard: on a one-section dashboard into its only list; on a dashboard with more sections into `new_boards_section`, grouped by the board's own (innermost) folder name, as the source.
- A board in any other folder (or at the workspace root) is not shown. A new top-level folder is not shown until a dashboard names its id (L-2).
- A configured board that Monday no longer returns (deleted, archived, no longer shared with the token's user) is dropped without an error, as the source; its section or company is dropped when empty.
- Board names follow Monday (the live name replaces the setting's fallback).
- Result cached 5 minutes per company (§7.2); "Refresh" re-scans.

### 5.3 Other settings touched

- `approvals.monday_step_up_max_age_s`: integer 300..43,200, default 300. The authenticator window for `monday.*` actions (P-3). `act.approve` clamps it the same way (§9.2).
- `approvals.expire_after_hours`: accepts the new `monday.*` keys; `ACTION_TYPES` gains them. Default expiry of `monday.*` in SQL: 1 hour (approved at once, as Teams).
- `approvals.monday_column_allowlist` (exists, unused today): when not empty it narrows editable columns to these column ids; empty = no extra narrowing (it never widens the type list of §9.1).
- AI employees (brain module): the six `monday.*` action types can never be given to an AI employee (an explicit exclusion list with a test; §2.4). The older single key `monday.item` is left as it was in T-377 (stored employee settings may hold it; nothing executes it); T-381 decides what becomes of it.
- Refines added after the reviews: two dashboards of one company may not share a `folder_id`; `default_ranks` are unique and name boards of their own dashboard; `hidden_board_ids` are unique and a configured board may not also be hidden.
- `enabled_modules`: a company limited to its listed modules must list `projects` for its Tasks page and its group membership of Tasks (`moduleVisible`).

### 5.4 Checks across companies (database, T-377)

A trigger on `core.lane_config` (`core.lane_config_monday_guard`, definer) refuses a new settings version when:
- a board id it configures (in any dashboard) is configured in the current settings of another company (a board that another company only lists in `hidden_board_ids` does not count: hiding is not owning);
- a dashboard `folder_id` it names is the `folder_id` of a dashboard of another company (a folder's new boards can join only one company);
- the same board id appears twice in its own dashboards.
pgTAP covers each refusal and that a company's own re-save passes. The Zod schema repeats the within-company checks.

## 6. Connector `packages/connectors/src/monday` (T-378 reads, T-381 writes)

### 6.1 Layout (copy the shape of `src/teams`)

`constants.ts` (endpoint `https://api.monday.com/v2`, one pinned `API-Version`: `2026-10`, the Current version on Dec 7, 2026; the source's `2025-04` is past maintenance; the builder confirms on the day of the build), `http.ts` (POST GraphQL through the shared connector HTTP client, `retry: false` for writes, timeouts), `errors.ts` (§6.5), `guard.ts` (lane-bound connection, provider `monday`, status, `lane_config.monday.enabled`), `token.ts` (Vault read through `vault/`), `reader.ts` (§6.2), `discovery.ts`, `shapes.ts` (strict Zod shapes of each answer, projected to an allowlist), `pure.ts` (client-safe: types, `toMondayValue`, `optimisticCell`, role detection, done and archive tests; no network), `writer.ts` and `reconciler.ts` (T-381, reached only from the approvals module through `@nichols/connectors/write`), `connect.ts` (§6.4), `health.ts`, `disconnect.ts`, `index.ts`. MSW handlers in `src/testing/msw/monday/` (§15.1).

### 6.2 Reads

| Op | GraphQL (fields only; the builder confirms exact syntax against Monday's docs) | Used by |
|---|---|---|
| `monday.me` | `me { id name } account { id slug }` | connect, health, the "Open in Monday" host |
| `monday.users` | `users(limit, page, …) { id name }`, paged with an explicit `limit`; active users only, chosen with the query's own arguments (lead, Dec 7: in API version `2026-10` the `User` fields `enabled`, `is_guest` and every photo field no longer exist; §7.5); **no email, no photo** (P-8) | people editor, owner names |
| `monday.discover` | `folders(workspace_ids, limit, page) { id name parent { id } }` and `boards(workspace_ids, state: active, limit, page) { id name type board_folder_id }`, paged | §5.2 |
| `monday.board_names` | `boards(ids) { id name state }` for configured boards outside the scanned workspaces | names, dropped boards |
| `monday.boards` | `boards(ids: up to 5) { id name columns { id title type settings } groups { id title color } items_page(limit: 100) { cursor items { id name updated_at group { id } column_values { id text value } subitems { id name group { id } column_values { id text value } } } } }` plus `complexity { before after reset_in_x_seconds }` | the snapshot |
| `monday.next_items` | `next_items_page(cursor, limit: 100)` (same item fields) | boards over one page |
| `monday.subitem_columns` | columns of the linked subitems board | subitem tables |
| `monday.item_place` | `items(ids) { id board { id } group { id } parent_item { id board { id } } }` | the write guard (§9.5), the updates route |
| `monday.updates` | `items(ids) { updates(limit: 30) { id text_body created_at creator { id name } } }` | the comment thread (plain text only; `body` HTML is never requested) |

Every answer is parsed with a strict shape and projected to the fields above; anything else is dropped. Status column settings yield the labels (index, label, colour) and deactivated labels are dropped, as the source. A colour that is not `#rrggbb` becomes `#c4c4c4`.

Roles of columns (status, priority, owner, due) are detected by type and title exactly as the source (`detectRoles`, handoff §5 "Column roles"), in `pure.ts`.

### 6.3 Snapshot (built in the app from the reads, §7)

Per company and dashboard: `{ laneId, dashboards (that the person may see), boards [{ id, name, company (the source label), project, url, nameTitle, columns, groups, items, archivedItems, subitemColumns, roles }], users [{ id, name }], ranks, taskPriorities, completed, ranksSavable, taskPrioritiesSavable, completedSavable, editing: { allowed: boolean, reason: one of "not_owner" | "not_live" | "policy" | "drafts" | "not_connected" | null, unlocked: boolean, unlockedUntil }, canComplete: boolean, errors: [fixed texts], fetchedAt, stale: { since, retryAt } | null }`. `isAdmin` of the source is replaced by `canComplete` (owner).

### 6.4 Connect, health, disconnect (token in the Vault)

There is no API-key connection in Settings today: Stripe and GoHighLevel are not built (H-006, H-007 open); every built connector uses OAuth. The contract already has the kind for it (`ConnectInput` `vault_secret`, `packages/connectors/src/contract/schemas.ts`). This spec defines the pattern:

- **Where:** Settings → Connections of the company, row "Monday.com", shown when `lane_config.monday` exists and the company shows `projects`. Roles that may connect: owner and admin_technical (as QuickBooks). AAL2, and a fresh authenticator step-up (within `approvals.step_up_max_age_s`) before the form accepts a value.
- **Form:** one password-type field ("Monday API token"), `autocomplete="off"`, a Connect button. A server action, same-origin checked. The value: 20 to 4,096 printable ASCII characters without spaces; otherwise refused before any call.
- **Check, then store:** the server calls `monday.me` with the value (never logged, the HTTP client's redaction covers the `Authorization` header). Success: a `core.connections` row (provider `monday`, `external_account_id` = `<account id>:<user id>`, no owner user, features `{}`, `token_expires_at` null) and `core.connection_token_store` puts the value in the Vault. Failure: nothing stored, one fixed line ("Monday refused this token" / "Monday did not answer, try again").
- **Never shown again:** the row shows "Connected as <Monday user name> · account <slug>", last check, Check now, Replace token, Disconnect. The value is never sent to the browser, put in a prompt, an error, an audit row (the audit holds `connection.token_stored` and ids only) or a log.
- **Health:** `monday.me` on Check now and on each snapshot error of kind `reconnect_required`. 401/403 → status `reconnect_required`, the Tasks page says "Monday needs a new token: an owner replaces it in Settings".
- **Disconnect:** local (Vault secret deleted, status `disconnected`); owner or admin_technical, AAL2. Monday personal tokens cannot be revoked by API: the row says "To end the token itself, regenerate it in Monday (Developers → My access tokens)". Open `monday.*` actions of that connection become `invalidated`; an executing one ends `failed` / `reconcile_connection_disconnected` (as Teams).
- **One account, one company (D-23):** the index `connections_one_lane_per_account` is keyed on provider and account id. For the first delivery only the holder connects, so it does not bite. When boards later move to a second company with the same token, that index refuses the second connect; Q-1 (§17) asks Saurabh to choose before that happens.

### 6.5 Errors

| Monday answer | Kind | What the person sees |
|---|---|---|
| HTTP 401, 403, or a GraphQL error saying the token is invalid or not authorised | `reconnect_required` | "Monday needs a new token" (owner: link to Settings) |
| HTTP 429, or a GraphQL error whose code names a rate, complexity budget, concurrency or daily limit | `rate_limited`, `retry_after_seconds` from `Retry-After` or `reset_in_x_seconds` / `retry_in_seconds`, at least 60 | stale banner (§7.4) |
| HTTP 5xx, network error, timeout | `transient` | stale banner, or "Monday did not answer" |
| A board missing from the answer, or "not found" | `not_found` per board | the board is dropped (as the source) |
| A board the token's user cannot read | `forbidden` per board | amber line "<board name from settings>: the Monday user of this connection cannot see this board" |
| Anything else | `provider_error` | amber line, fixed text |

Error texts shown or stored are fixed strings plus ids; Monday's own message text is never shown, stored or logged (it can quote content). `core.connector_api_errors` rows hold kind, status, code and endpoint template only.

## 7. Polling, cache and Monday's limits

### 7.1 What the source does

One discovery scan per 5 minutes per server instance, then on every poll one query for users and account plus at least one query per board (more for subitem columns and boards over 200 items), all boards in parallel, every 30 seconds per open tab, with no handling of rate, complexity, concurrency or daily limits. Monday documents a per-minute complexity budget, a concurrency limit and a daily call limit that depends on the account's plan; ten open tabs on a nine-board dashboard make several hundred calls a minute.

### 7.2 Server memory cache (per company)

Module-level maps in `apps/web/lib/tasks-snapshot.ts`, keys always starting with `laneId` and the connection id, and including the settings version:

| Entry | Holds | Lifetime |
|---|---|---|
| `users:<lane>:<conn>` | Monday user ids and names, account slug | 10 minutes |
| `discovery:<lane>:<conn>:<version>` | folder ids, names, parents; board ids, names, folder ids | 5 minutes; Refresh bypasses (at most once a minute per company) |
| `subcols:<lane>:<conn>:<board>` | column ids, titles, types, labels of a subitems board | 10 minutes |
| `snapshot:<lane>:<conn>:<version>:<dashboard>` | the normalised boards of one dashboard (§6.3 without the portal tables, which are read fresh) | 30 seconds fresh; kept up to 15 minutes only to serve as "stale" while Monday refuses (§7.4) |

Never: the Next data cache (`fetch` is `no-store`; no `use cache`, no `unstable_cache`), the database, files, logs, browser storage. Each serverless instance keeps its own copy (as the source). Entries are dropped when: the company's settings version changes (new key), the connection is disconnected or its token replaced, and, for the dashboard of a board, after any Monday write of that company (so the reload after a save is fresh). An LRU bound of 50 snapshot entries per instance.

### 7.3 Request shaping

- **Single flight:** concurrent requests for the same key share one fetch.
- **Batched boards:** up to 5 boards per `monday.boards` query; on a complexity refusal for a batch, that batch is retried once as single-board queries. Pages of 100 items, followed one after another per board.
- **Concurrency:** at most 3 Monday requests in flight per company per instance (a small queue).
- **Budget awareness:** every read asks for `complexity`; when the remaining budget is under 20% the fresh time of snapshot entries doubles until the reset.
- **Client polling:** as the source, every 30 seconds while the tab is visible and on window focus (at most once per 30 seconds). Most polls are answered from the 30-second cache, so Monday is asked at most about twice a minute per company and dashboard, however many tabs are open.
- **Refresh button:** re-reads now (bypasses the fresh cache and the discovery cache), at most once per 30 seconds per company and dashboard; a quicker press gets the cached answer and the label "Just refreshed".

### 7.4 When Monday refuses

- With an earlier snapshot (up to 15 minutes old): it is shown, with an amber line "Monday is limiting requests: showing the boards as of <time>. Next try in <n> s." (or "Monday did not answer" for `transient`), and the next poll waits until `retryAt`. Editing stays possible (writes have their own error handling) unless the refusal is `reconnect_required`.
- Without one: the main area shows a card "Monday did not answer. Try again in a minute." with Try again; the inner column shows the dashboards from the settings.
- Per-board refusals inside a working answer: the amber partial-load banner of the source, fixed texts.

### 7.5 Monday's daily call limit (lead, Dec 7, 2026, after reading Monday's documentation; built in T-378)

Monday counts calls per account per day, reset at midnight UTC, by plan: 200 (free), 1,000 (Standard, Basic), 10,000 (Pro), 25,000 (Enterprise). The other application uses the same account, so the same allowance. With §7.3 alone one open dashboard of seven boards makes about four calls a minute, which uses a 1,000-call day in about four hours. Saurabh has not yet said which plan the account has (Q-7). So:

- **Settings added to `lane_config.monday`** (T-378 adds them to the schema with tests): `refresh_seconds` (integer 30..900, default 60): the fresh time of a snapshot entry and the page's poll interval (replaces the fixed 30 seconds of §7.2 and §7.3); `idle_pause_minutes` (integer 5..120, default 10): the page stops polling when the person has not moved the pointer, typed or touched it for that long, shows "Paused. Click anywhere to refresh.", and reads again at the first touch; `daily_call_budget` (integer 100..25,000, default 500): the most Monday calls the portal makes for this company in one UTC day.
- **Counter:** one small table `work.monday_call_days (lane_id, day, calls)` with RLS and pgTAP in the T-378 change (rule 3): counts only, no content. The reader adds the number of Monday requests of each fetch through one function; a refused request counts too. Read with the snapshot.
- **At 80% of the budget:** `refresh_seconds` is treated as 300 for the rest of the day and the page says "Refreshing less often today (Monday's daily allowance)".
- **At 100%:** no automatic reads; the last snapshot is shown with its time and the line "Today's Monday allowance for the portal is used. It resets at midnight UTC."; the Refresh button still works, at most once every 5 minutes, up to 110% of the budget; writes are never blocked by the budget (each is one or two calls) but are counted.
- **`DAILY_LIMIT_EXCEEDED` from Monday itself** (the account's real limit, perhaps used up by the other application): kind `rate_limited` with `retryAt` = the next midnight UTC; fixed line "Monday's daily limit for this account is reached. It resets at midnight UTC."; no retries before then except the Refresh button (once every 15 minutes).
- The operator settings (T-383) set `daily_call_budget` from the plan: half of the plan's allowance at most. Saurabh showed the plan on Dec 7, 2026 (Q-7): Pro, so 10,000 calls a day for the account and `daily_call_budget: 5000` in the holder company's settings.
- Error facts for the classifier (codes inside an HTTP 200 body, the three places a wait time can be, two spellings of the concurrency error): `.agent/notes/T-378-vendor-facts.md` (untracked; the builder confirms each against the live documentation).

## 8. Tables (T-377)

New schema `work` (not exposed to the API; reached through `core.tasks_*` functions, as `act.*` is through `core.*`). Each table: `lane_id text not null references core.lanes(code)`, RLS on, no grants to `anon`, pgTAP.

| Table | Columns | Key |
|---|---|---|
| `work.monday_project_ranks` | `lane_id`, `dashboard_id text` (`^[a-z0-9-]{1,40}$`), `board_id text` (`^[0-9]{1,20}$`), `rank integer null check (rank between 1 and 50)`, `updated_by uuid not null`, `updated_at timestamptz not null default now()` | `(lane_id, board_id)` |
| `work.monday_task_priorities` | `lane_id`, `item_id text` (digits), `board_id text` (digits), `priority text not null check (priority in ('Critical','High','Medium','Low'))`, `updated_by uuid not null`, `updated_at timestamptz not null default now()` | `(lane_id, item_id)`; index `(lane_id, board_id)` |
| `work.monday_completed_projects` | `lane_id`, `board_id text` (digits), `dashboard_id text`, `completed_by uuid not null`, `completed_at timestamptz not null default now()` | `(lane_id, board_id)` |

No text of Monday in them: ids, a fixed priority word, ranks, people (portal user ids, not emails, unlike the source) and times.

**RLS.** Select: `(select auth.jwt() ->> 'aal') = 'aal2' and lane_id = any (core.allowed_lanes((select auth.uid()), 'projects'))`. Insert, update, delete: the same and `core.has_lane_role((select auth.uid()), lane_id, array['owner'])`. No policy for `anon`.

**Functions** (security invoker, so RLS decides; `set search_path = ''`). **Audit (changed after the reviews of T-377, Dec 7):** `audit.log` cannot be called by an invoker function, and no function that a signed-in person can call may write audit rows on request. So the audit rows are written by AFTER triggers on the three tables (definer trigger functions with no EXECUTE grant): one row per statement that really changed rows, with fixed action names, ids and counts only. `tasks_portal_state` is a read on every poll and writes none. **Ids:** a board, item, folder or workspace id is `^[1-9][0-9]{0,19}$` in the settings schema, the table checks and the functions (no leading zero: Monday reads `012` and `12` as one id). **Bounds:** a dashboard holds at most 500 boards in the settings (the functions refuse more than 500 ids). A ranking save sets the rank of every other row of that dashboard to null and gives a completed board no rank; it takes a transaction lock per company and dashboard. The seed's synthetic ids are shorter than real ones (the seed guard forbids long digit runs).
- `core.tasks_portal_state(p_lane, p_dashboard, p_board_ids text[], p_item_board_ids text[])` → ranks of the dashboard (or `null` when none saved, then the app uses `default_ranks`), task priorities of the boards without a Priority column, completed marks of the boards.
- `core.tasks_save_ranks(p_lane, p_dashboard, p_board_ids text[], p_order text[])` → one row per board of the dashboard (ranked or `null`), as the source; refuses an id in `p_order` not in `p_board_ids`, more than 50, duplicates.
- `core.tasks_set_task_priority(p_lane, p_board_id, p_item_id, p_priority)` (`null` clears: delete with a `where`, safeupdate-proof).
- `core.tasks_set_completed(p_lane, p_dashboard, p_board_id, p_completed boolean)`: completing removes the board from the ranking and closes the gap in the same transaction; reopening deletes the row.

The app checks, before calling, that every board id belongs to that dashboard in the live list (§10.3); the database checks formats, role, lane and counts.

**pgTAP** (`3xx_tasks_monday.test.sql`): RLS on and policies present; an owner of PKG reads and writes PKG rows; a member of PKG without the `projects` view reads nothing; a viewer with the view reads but cannot write; **an owner of PKG cannot read or write NL rows (cross-lane denial)**; AAL1 refused; checks (rank range, priority words, id formats); completing removes the rank and renumbers; the `lane_config` guard of §5.4; the functions refuse a lane the caller is not a member of; `anon` has no access.

## 9. Writes through approvals (T-381 database and writer, T-382 route and editors)

### 9.1 Action types

Provider `monday`; lane policy class `monday` (already in the `write_actions_allowed` vocabulary); `act.write_roles` = owner (the existing default branch). Every target carries `client_request_id` (a lower-case UUID made by the browser per edit).

| Type | Target | Payload | Source action |
|---|---|---|---|
| `monday.item.update` | `{ board_id, item_id, client_request_id }` | `{ values: { <column id>: <Monday value> } (0..20), name?: text, before: { <column id>: <value shown>, name?: text } }`, at least one change | `set_values` (cell edit, rename) |
| `monday.item.move` | `{ board_id, item_id, client_request_id }` | `{ group_id, before_group_id }` | `move_group` |
| `monday.item.archive` | `{ board_id, item_id, client_request_id }` | `{ column_id, label_index, before_label_index }` (`before_label_index` is `null` when the Status was empty) | `archive_items` (one action per task, P-2) |
| `monday.item.create` | `{ board_id, group_id, client_request_id }` | `{ name }` | `create_item` |
| `monday.subitem.create` | `{ board_id, parent_item_id, client_request_id }` | `{ name }` | `create_subitem` |
| `monday.comment.create` | `{ board_id, item_id, client_request_id }` | `{ text, footer }` | `create_update` |

Editable column types: `text, long_text, status, people, date, timeline, link, numbers, checkbox, email, phone` (the source's list); anything else is refused by the route and the writer. Values are built by `toMondayValue` (ported). A value is cleared with the source's forms: `""` for `text` and `numbers`, `{}` for every other editable type (an unchecked checkbox is `{}`; a timeline with one end or a link without a url is a clear); these come from the source application and are confirmed on a real board at the hand check (H-124). People ids are at most 15 digits. The Archive label is never in the status picker (as the source).

The names in the approvals spec §8 (`monday.item.set_status`) are replaced: a status change is a `monday.item.update`. T-118's marker column is not used (P-6).

### 9.2 SQL (T-381)

Following migration `20261202100000_approvals_teams.sql`:
- `act.is_monday_type`; `act.is_allowed_type` adds the six types; `act.type_allowed` maps them to class `monday`; `proposed_actions_provider_check` adds `monday`.
- `act.monday_connection_ok(lane, connection)`: provider `monday`, status `active` or `degraded`, the lane's `monday.enabled` true. Used by `act.connection_ok`.
- `act.monday_shape_ok(type, target, payload)`: exact key sets per type; ids digits 1..20; group ids `^[A-Za-z0-9_-]{1,100}$`; column ids `^[a-z0-9_]{1,100}$`; names 1..255 characters, NFC, no control characters, trimmed; comment text 1..10,000 characters, NFC, no control characters except newline and tab; footer 1..300 characters; values object of at most 20 keys and 16 KB; a comment text of blanks only is refused.
- `act.monday_board_ok(lane, board_id)`: not in the lane's `hidden_board_ids`; configured in this lane, or this lane has `discovery` on with a dashboard `folder_id` (the writer makes the exact folder check, §9.5); not configured in another lane.
- `act.insert_proposal`: a `monday.*` proposal is a person's own (`proposer_kind = 'user'`, owner role), needs `store_outbound_drafts` (P-7), the shape, the board check, `approvals_live`, the type allowed and the connection, at propose time (so nothing is stored for a change that could not be approved). One action per `(connection_id, client_request_id)` (unique index for `monday.*`); the same id with the same hash, type and target sent by the same person returns the existing action; another hash, type or target, or another person, is refused (`client_request_id_reused`). The refusals come in one order at propose, approve and claim: `not_owner`, (`not_supported` for a supersede, `shape`: propose only), `not_live`, `policy`, `drafts`, `not_connected`, `board`; the table of texts and errcodes is in the header of the migration.
- `act.proposed_actions_guard`: at every terminal state a `monday.*` payload keeps only ids and `before_*` ids; `values`, `name`, `before` texts, `text`, `footer` are removed in the same statement.
- `act.approve`: for `monday.*` the step-up window is `approvals.monday_step_up_max_age_s`, clamped 300..43,200, default 300. A Monday edit is the proposer's own action: only the proposer can approve it (anyone else gets `not_found`), and the claim refuses an action whose approver is not its proposer. Any owner may still reject (close) an open one.
- `act.claim_execution`: re-checks as for other types; additionally the content must not be purged.
- `act.expiry_hours`: 1 hour for `monday.*` unless the lane sets one.
- `core.act_pending_count` leaves `monday.*` out (approved at once, no waiting card).
- `core.monday_actions_purge_connection(lane, connection)`: on disconnect, as `core.teams_actions_purge_connection`.
- pgTAP: every gate refused when off at propose, approve and claim; a non-owner cannot propose or approve; cross-lane connection and board refused; hidden board refused; duplicate `client_request_id`; content purged at each terminal state; step-up window per type; the security suites `334_security_approval_types` and `338_security_approval_gate_matrix` updated on purpose (they assert today that no `monday.*` type exists: the change and its reason are written in the test).

### 9.3 One user step (`packages/modules/approvals/src/server/monday.ts`)

`runMondayEdit(deps, { laneId, userId, email, rpc, intent })` (`rpc` is the signed-in person's own client and `email` their sign-in address, both from the route's `requireLane` session, never from the body: propose, approve and reject run as that person, and the comment footer carries the address) (the only entry; the route in §10.2 is the one file outside the package that names it, lint-restricted as `sendTeamsMessage`):
1. The live write guard (§9.5) through the connector's read side, and the column type check against the board's live columns.
2. Build the exact target and payload from the intent (the browser never sends a Monday value directly; it sends the editor's output and the server converts it). For a comment the browser also sends `textSha256` of the text it showed; the server's normalised text must hash the same (as Teams).
3. `propose` → `approve` with the hash just computed → `claim` → writer `execute` → `verify` → `verified` or `failed`. The audit holds ids, type, hash and codes, never content.
4. Returns `{ status: "saved" | "not_saved" | "changed_in_monday" | "unknown", actionId, reason }` per action.
5. When anything fails after a successful propose and before the claim (the approve is refused: step-up needed, a gate; or an error), the proposal is closed in the same call as the same person, so failed attempts never count toward the person's 20 open Monday proposals. An action whose claim is refused after the approve cannot be closed (only a `proposed` row can be rejected) and is left to expire within the hour.
6. Before propose and again in the writer at execute, for every type: the item (or the parent) is on `target.board_id` (Monday's comment, move and subitem calls take only the item id), read with the item-place query of §6.2; refused with nothing sent otherwise.
7. A repeat of a request id whose edit is already saved returns that action's result (a column already holding the intended value is not drift).
8. The reasons and one fixed sentence for each live in the plain module `packages/modules/approvals/src/monday-intent.ts` (no server imports), with the intent schema and the result type; the page shows only those sentences. Names, comment text and every string value refuse direction-control and separator characters (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069, U+2028, U+2029, U+FEFF, U+200B).
9. A `monday.*` action never appears in the approvals list and cannot be approved or executed from the approvals page.

The comment footer: "Posted by <the person's portal sign-in address> via Nichols Executive Portal" (product name in one constant, the name the app registrations use; Q-5). The writer turns the approved plain text into Monday's update body deterministically (escape `& < > "`, newline to `<br>`, footer as its own paragraph), so the approved bytes are the posted bytes.

### 9.4 Execute, verify, unknown outcome (writer and reconciler)

| Type | Execute (once, `retry: false`) | Verify (read back) | After a timeout, network error, 5xx, or a 2xx answer whose body cannot be read |
|---|---|---|---|
| update | re-read the item; any touched column or the name differs from `before` → `failed` / `target_changed`, nothing written; else `change_multiple_column_values` (name included) | each written column's value and the name equal the payload | read back: equal → `verified` (`already_applied`); still equal to `before` → stays `executing` for the sweep; anything else → `failed` / `verification_mismatch` |
| move | re-read; group ≠ `before_group_id` and ≠ target → `target_changed`; `move_item_to_group` | group equals | read back as for update |
| archive | re-read; already archived → `verified` (`already_applied`); label index differs from `before_label_index` → `target_changed`; `change_simple_column_value` with `create_labels_if_missing: false` | label is the archive label | read back |
| item create | `create_item` | read the new id: board, group, name | look up items of the target group created since the claim time minus 2 minutes (newest first, at most 100), creator = the connection's Monday user, name equal: exactly one → `verified` (`already_applied`, the id recorded); two or more → `failed` / `ambiguous_match` (outcome unknown); none → stays `executing` |
| subitem create | `create_subitem` | parent, name | the parent's subitems, same rule |
| comment | `create_update` | the update by id: creator, item, plain text equals the approved text and footer | the item's last 30 updates, same rule |

The reconcile sweep (`action.reconcile_stuck`) gets a `MondayReconciler` (find and verify only, no execute) with the same lookups; at `reconcile_give_up_minutes` it ends `failed` / `outcome_unknown`. The page says "Not sure it reached Monday: check the board before doing it again". Never a blind retry. Accepted risk (as Teams): a task with the same name made by the same Monday user in Monday itself within the window would be matched.

Monday errors of a write: 401/403 → `failed`, connection to `reconnect_required`; 429 or a limit → `failed` / `throttled`, nothing written, not retried (the person may try again, a new action); 4xx → `failed` with a fixed reason; the board or item gone → `failed` / `target_gone`.

### 9.5 Gates (each refusal names which gate, as the Teams composer does)

In order, at the route and again in SQL and in the writer:
1. Session at AAL2, same origin; member of the company with the `projects` view; module `projects` visible.
2. Role owner in the board's company (`not_owner`).
3. The company's `approvals.approvals_live` (`not_live`). Today: on for PKG (D-71), off for NL. Agents never change it.
4. The company's policy `write_actions_allowed` contains `monday` (`policy`). Saurabh switches it (H-122).
5. The company's policy `store_outbound_drafts` (`drafts`).
6. A usable Monday connection with `monday.enabled` (`not_connected`).
7. Step-up within `monday_step_up_max_age_s` ("Unlock editing").
8. **Write guard** (the source's `assertItemAllowed` / `assertBoardAllowed`, per company): the item (or its parent, for a subitem) or the board is on a dashboard of THIS company's settings or joined one by discovery (§5.2), not hidden, and on a dashboard the person may see (`owners_only`). The token can see more boards than the settings list; nothing else may be written.
9. The column exists on the board and its type is editable (and in `monday_column_allowlist` when that list is set).

Where any of 2 – 6 is off, the company's boards are **view-only**: every editor renders read-only, archive and add rows are hidden, and one line under the header says why: "View only: changes to Monday are switched off for <company>." (3, 4, 5, 6) or "View only: only an owner can change Monday boards." (2). The three portal tables follow gate 2 only (they are portal data).

### 9.6 What the source did that is not kept

- Creating the "Archive" label on a board that lacks it (P-5): refused instead; the Archive control on such a board is disabled with the title "This board's Status has no Archive label. Add it in Monday to archive here."
- Writing values for any column id without a type check (the source's route accepts any `values` record; only its client limits types): the server checks.
- Moving to a group without checking that it is a group of that board: checked.
- Archiving up to 200 at once: at most 50 per click.

## 10. API routes (T-378 reads, T-379 portal tables, T-382 writes)

All under `/api/lanes/<CODE>/tasks/`, through `lib/guards` (`requireLane`: session at AAL2, membership, company enabled and served), `no-store`, JSON, the Teams routes' rate limits per person, fixed error texts.

| Route | Method | Extra guards | Answer |
|---|---|---|---|
| `snapshot?dashboard=<id>[&refresh=1]` | GET | `projects` view; module visible; `monday.enabled`; a dashboard the person may see (else 404); 20 a minute per person | §6.3. Not connected: `{ state: "not_connected" }` (200), which the group page skips silently. |
| `updates?item=<id>` | GET | as snapshot; the write guard's read check (the item is on this company's visible boards) | `{ updates: [{ id, text, createdAt, creator }] }`, last 30, plain text |
| `portal` | POST | same origin; owner; zod union `set_ranks` / `set_task_priority` / `set_project_completed`; board ids checked against the live dashboard list; the task-priority board must have no Priority column | `{ ok }` or a fixed error |
| `edit` | POST | same origin; §9.5; zod union of the six intents with `client_request_id`; archive at most 50 ids | per action `{ status, actionId, reason }` |

The page and group page call nothing else. The connect form is a Settings server action (§6.4), not a route.

## 11. UI

### 11.1 Where

- Group: `/group/projects` (nav key `projects` joins `GROUP_PAGES`; label "Tasks"; shown in the group menu when at least one member company shows `projects` and has `monday.enabled`). Phone: under More, as the company page.
- Company: `/<CODE>/projects` (exists, module `projects`, label "Tasks"). With `monday` absent: the existing placeholder. With `show_on_company_page: false`: the one line of §5.1.

### 11.2 Ported components (`apps/web/components/tasks/`)

| Source | Portal file | What changes |
|---|---|---|
| `app/admin/NicholsGroup/page.tsx` | `app/group/projects/page.tsx`, `app/[laneId]/projects/page.tsx` | Server pages: `loadGroup()` (group) or the lane guards (company); they pass the member companies (code, name, `monday` dashboards list from settings, may edit) to the client; no Monday call on the server page. |
| `ITDashboardApp.tsx` | `tasks-app.tsx` | Address kept with `history.replaceState` on `/group/projects` or `/<CODE>/projects`; group selection is `?dashboard=<id>&board=<CODE>.<boardId>` (a code not in the member list is ignored). |
| `ITSidebar.tsx` | `tasks-sidebar.tsx` | The inner column of the page (288px, `slate-950`), **no brand tile**; icons from the setting; in the group, a company chip on projects only when boards of two or more companies are shown. Footer "Live from Monday.com" / "Connecting to Monday.com…" / "Showing boards as of <time>". |
| `ITDashboard.tsx` | `tasks-main.tsx` | Loads each company's snapshot route (one per member in the group), merges (§12), polls (§7.3), optimistic saves through `edit` and `portal`, banners; the view-only line; "Unlock editing". Breadcrumb: group or company name › dashboard › label. |
| `TasksView.tsx` | `tasks-view.tsx` | "Mark completed" for owners of the board's company (`canComplete`). |
| `BoardView.tsx` | `board-view.tsx` | "Open in Monday" from the snapshot `url` (host `<slug>.monday.com`, slug `^[a-z0-9-]{1,63}$`, else no link). |
| `ItemDrawer.tsx` | `item-drawer.tsx` | Comments through `updates` and `edit`; the composer line "Posts this exact text to Monday as <Monday user> with your name (logged)."; Ctrl/Cmd+Enter posts on a desktop, the button only on a phone. |
| `CellEditor.tsx` | `cell-editor.tsx` | Avatars: initials (P-8). Links: `http:`, `https:`, `mailto:` only, `rel="noopener noreferrer"`, `target="_blank"`. |
| `PriorityEditor.tsx` | `priority-editor.tsx` | In the group, the editor ranks one company's projects at a time (a company toggle when more than one company has boards on the dashboard). |
| `FilterSelect.tsx` | `filter-select.tsx` | none |
| `lib/monday-shared.ts` | `@nichols/connectors` monday `pure.ts` (types, `toMondayValue`, roles, labels) and `apps/web/lib/tasks-view-model.ts` (merging, filters) | Configured dashboards, hidden boards and default ranks move to settings. |
| `components/ui/popover.tsx`, `sheet.tsx` (shadcn) | `components/tasks/ui/popover.tsx`, `sheet.tsx` | Stock shadcn over Radix (P-11); theme tokens mapped to the portal's (`--popover`, `--border`, radius). |

Layout, behaviour and look are the source's (handoff §9 and §10): slate and blue classes as written, the filter bar, the three stat cards, the projects table, the board view, the drawer, the floating archive bar, the confirmation dialogs. The portal fonts replace Geist (no font import). Inside the portal shell the Tasks page fills the content area's height; the inner column and the main area scroll separately.

### 11.3 Saving states

As the source: optimistic change, "Saving to Monday…" while any save runs, poll results ignored while a save is in flight, reload when the last one ends. Failure kinds: `changed_in_monday` → red banner "Changed in Monday since the page loaded. The latest value is shown." (and reload); `unknown` → "Not sure it reached Monday: check the board before doing it again."; others → "Couldn't save to Monday: <fixed reason>".

### 11.4 Unlock editing

When editing is allowed but the step-up is older than the Monday window, editors show read-only and the header shows "Unlock editing"; it runs the existing authenticator step-up and returns to the same address. After it, `unlockedUntil` is shown as "Editing unlocked until <time> ET".

### 11.5 Owners-only dashboards

Not listed, not loadable, not writable for a person who is not an owner of that company (route 404, write guard). Ranks, priorities and completed rows of their boards are ids only.

### 11.6 Phone

Below 1024px the inner column becomes a "Dashboards" disclosure above the main area; tables scroll sideways; the drawer fills the screen. No other redesign in this work.

## 12. Group page

- Members: `loadGroup()` members whose module gate shows `projects` and whose settings have `monday.enabled`. Read from the members' settings only (no Monday call on the server page). A member without a `monday` section, not enabled, or answering `not_connected`, is skipped silently (no banner). With no member left: "No Monday boards are connected in <group name>."
- Reads: the browser calls `/api/lanes/<CODE>/tasks/snapshot` for each member (that company's own guards, cache and rate limits). Writes: the board's company's `edit` and `portal` routes. The group page reaches no connector and no approvals code (P-10); `tests/group-structure.test.ts` keeps passing without a new named exception, and a new test asserts that `app/group/projects` imports nothing from `@nichols/connectors` or `@nichols/approvals`.
- Merging (pure, `tasks-view-model.ts`, tested): dashboards with the same `id` in two companies are one entry (sections merged by title, then the companies' order); dashboards only one company has keep its order; every board keeps its `laneId`. Ranks are per company; the projects table orders by rank then company order; a rank badge carries the company code when two companies have ranked boards on that dashboard. Filters and stat cards span all shown boards. With one holder company (the first delivery) the group page looks exactly like the source.
- Errors per company: one amber line naming the company; the other companies still show.
- The group never widens access: a board shows only if that company's route returned it to this person.

## 13. Security

### 13.1 Company isolation

Every read and write names the company; the route checks membership and the `projects` view; the cache keys start with the company; the write guard uses only that company's settings; the tables have RLS with a cross-lane denial test; the group page has no access of its own. Owners-only dashboards are enforced on the server.

### 13.2 Token

Pasted once in Settings by an owner or admin_technical after a fresh step-up, checked, stored in the Vault by `core.connection_token_store`, read only inside `packages/connectors/src/monday`. Never in the browser, a log, an error, an audit row, a prompt, a URL or a test fixture (tests use the canary pattern of `vault/canary.test.ts`).

### 13.3 Untrusted text

Task names, column texts, group names, labels, comments and user names are rendered as React text. No `dangerouslySetInnerHTML`; comment bodies are read as `text_body` only. Colours from Monday are accepted only as `#rrggbb`; group colours through the source's name map. Link cells: `http`, `https`, `mailto` only. Nothing from Monday decides access, a route, a gate or an action. No Monday text reaches a model.

### 13.4 Write guard and audit

§9.5. Every action is audited by the approvals module (ids, type, hash, codes). The portal-table functions audit ids and counts. Logs: ids, counts, kinds, durations; never names, values, comments or the token.

### 13.5 Review depth

T-377, T-378, T-381, T-382 touch RLS, tokens, a connector and approvals: full security review and code review, every BLOCKER and HIGH fixed (`CLAUDE.md`). T-379 and T-380: full review (they reach the routes and render untrusted text).

## 14. Production (only Saurabh; Needs human H-119 – H-124)

1. **State query (read-only, H-119).** The lead prepares a gitignored file. It must return, per company (PKG, NC, NL): enabled and data plane; current settings version; whether a `monday` section exists and its `enabled`; `limit_to_enabled_modules` and whether `projects` is listed; `approvals.approvals_live`; whether `write_actions_allowed` contains `monday`; `store_outbound_drafts`; Monday connections by status (counts); members by role and how many hold the `projects` view; for one address Saurabh types into the file (Robert's sign-in address): a yes/no per company for "is a member" and "has the projects view" and the role, no address in the output; whether the migrations of T-377 and T-381 are recorded. Check rows last.
2. **Database parts before the merge (H-121 step 1).** The T-377 migration (and later T-381's) run in the production SQL Editor before its PR is merged, because the routes call the new functions.
3. **Holder settings (H-121 step 2).** One new settings version for the holder: the `monday` section with every dashboard and board of the handoff (the lead copies the real ids from the handoff into the gitignored file; nothing committed), `enabled: true`, `show_on_company_page: false`, `discovery` and `workspaces` as the source (the main workspace with discovery on, the second without), the four hidden boards, the default ranking, `approvals.monday_step_up_max_age_s` (proposed: the same as the Teams window of that company). The file refuses: a company other than the one named, an existing `monday` section, a board id configured in another company.
4. **Connect (H-120).** Monday token pasted in the holder's Settings.
5. **Writes on (H-122).** `monday` added to the holder's `write_actions_allowed` (and `approvals_live`, `store_outbound_drafts` checked true). Until then the boards are view-only and say so.
6. **Robert's access (H-123).** He needs a portal sign-in, membership of the holder with the `projects` view, and at least two group companies to see the group page.
7. **Hand check (H-124).**

## 15. Test plan

### 15.1 Fake Monday server

MSW handlers for `https://api.monday.com/v2` in `packages/connectors/src/testing/msw/monday/`: a synthetic account (slug `example-co`), users "Test User One", "Test User Two", one workspace `9200000001` with top-level folders `9100000001` "Alpha Co Projects" and `9100000002` "Beta Folder", boards `9000000001` "Website Refresh", `9000000002` "Hiring Plan", `9000000003` (hidden), `9000000004` (new board in a known folder), `9000000005` (new top-level folder), a board with 230 items (paging), a board without a Priority column, one with no Archive label, subitems on a linked board, a "Project Summary" group, updates with HTML in `body` and plain `text_body`. It asserts the `Authorization` and `API-Version` headers, records every request (to count calls) and has switches: 429 with `Retry-After`, a complexity error with `reset_in_x_seconds`, a daily-limit error, 401, 500, a timeout, a board missing, a board forbidden, a write accepted and the answer lost.

### 15.2 By layer

- **Schema (T-377):** Zod for every field, bound and refine of §5; pgTAP of §8 and §5.4.
- **Connector (T-378):** each read and its strict projection (no email, no photo, no `body`); paging; roles detection (ported tests); each error row of §6.5; the token canary (never in logs, errors, requests other than the header); connect check then store, failure stores nothing; health; disconnect.
- **Cache (T-378):** single flight (ten parallel requests, one fetch); 30-second freshness; the stale path and `retryAt`; key isolation by company (company B never receives company A's entry); invalidation on settings version, disconnect, after a write; no `fetch` without `no-store`.
- **Routes (T-378, T-379, T-382):** each guard refused (no session, AAL1, other company, no view, module hidden, owners-only dashboard, not owner for writes, each gate of §9.5 with its reason); a board of the token's account not in the settings is refused for read and write; cross-company: a PKG member cannot read NL's snapshot or write its boards.
- **Approvals (T-381):** each row of §9.4 with the fake server; double click (one action, one Monday call); `target_changed`; no label creation; purge at terminal states; the sweep's give-up; pgTAP of §9.2.
- **UI (T-379, T-380, T-382):** component tests of the ported views with a fixture snapshot (filters, stat cards, expand, board view, drawer, view-only line, unlock, optimistic save and rollback, archive bar limit 50, no `innerHTML`, links filtered, colours filtered); the merge of two companies; the group page skips a company without Monday; the structure test of §12.
- **End to end (T-382, Playwright with the fake server):** the group Tasks page loads, an edit is saved and verified, a view-only company shows the line.

### 15.3 Root scripts that must pass

`pnpm test` (which runs `turbo run test` and `node --test scripts/next-task.test.mjs scripts/tsconfig-strict.test.mjs scripts/eslint-enforcement.test.mjs scripts/dependency-allowlist.test.mjs scripts/no-lint-bypass.test.mjs scripts/supabase-config.test.mjs scripts/e2e-env-guard.test.mjs scripts/security-suite.test.mjs supabase/core/seed/*.test.mjs`), `pnpm typecheck`, `pnpm lint`, and `pnpm test:db` when SQL changed (note: it resets the local database).

### 15.4 Only Saurabh can verify (production)

The real token connects; the real boards load with the real names; the counts match the other application on the same minute; an edit, a new task, an archive and a comment appear in Monday under the token's user with the footer; a refused write shows its reason; the page stays fast with Robert and him both looking; the account's daily call use after a working day (Monday's admin usage page).

## 16. Edge cases

| Case | Behaviour |
|---|---|
| A board moved in Monday to another folder | Configured boards stay where the settings put them; a discovered board follows its folder on the next scan. |
| A board renamed in Monday | The new name shows within 5 minutes or on Refresh. |
| A column deleted while an edit is open | The writer refuses (`target_gone`); the reload removes the column. |
| Two people edit the same cell | The second gets `changed_in_monday` (P-4). |
| An item moved to an unconfigured board | It disappears from the view; writes to it are refused by the guard. |
| A subitem whose parent is on a configured board | Readable and writable (as the source). |
| Archive on a board without an Archive label | Disabled with its reason (P-5). |
| Over 50 tasks selected for archive | The bar says "Archive up to 50 at a time". |
| Token's Monday user loses access to a board | That board's amber line (§6.5); others load. |
| Token revoked in Monday | `reconnect_required`; owners see "Replace token" in Settings. |
| The holder company disabled or the person removed | The route refuses; the group page skips it. |
| Settings changed while the page is open | The next poll gets the new version's dashboards; a vanished dashboard falls back to `default_dashboard`. |
| A dashboard id in the address that the person may not see | The page ignores it and shows the default dashboard; the snapshot route itself answers 404 for such an id (§10), never another dashboard (ruled by the lead after the code review of T-378). |
| Comment with only spaces, or over 10,000 characters | Refused in the browser and on the server. |
| Monday answers with HTML in a text field | Shown as text. |
| Group with one company that has boards | Looks exactly like the source; no company chips. |

## 17. Open questions (each with a default; the default is built unless answered)

- **Q-1 (Saurabh, before boards move to a second company):** the same Monday token in two companies is refused by D-23 (one provider account, one company). (a) default: a company's boards may be moved only to a company connected with a different Monday user (no rule changes); (b) D-23 does not apply to Monday, and the board rule of §5.4 replaces it (a migration and his yes); (c) keep all boards in one company and only change who sees them (owners-only switches). Not needed for the first delivery.
- **Q-2 (Saurabh):** who may edit: default owner of the company (P-1). Alternative: also admin_technical, or any member with the `projects` view (then `act.write_roles` and the table policies change).
- **Q-3 (Saurabh):** the drift check (P-4): default on. Alternative: last write wins, as the source.
- **Q-4 (Saurabh):** the authenticator window for Monday edits: default in the settings SQL = the holder's Teams window (PKG: 8 hours by D-67); the schema default stays 300 seconds.
- **Q-5 (Saurabh):** the comment footer: default "Posted by <sign-in address> via Nichols Executive Portal". Alternative: the person's name instead of the address.
- **Q-6 (Saurabh):** discovered boards in folders no dashboard names: default not shown and not mentioned. Alternative: a line for owners "N Monday boards are in folders the settings do not name".
- **Q-7 (Saurabh):** the Monday account's plan (for the daily call limit). Changed by the lead on Dec 7 after reading Monday's limits: a daily budget per company is built from the start (§7.5), default 500 calls a day until he names the plan. ANSWERED (Saurabh, Dec 7, 2026, a screenshot of Monday → Administration → Billing → Overview): the product is "monday dev", plan Pro. Read as (the lead's reading): the Pro allowance of 10,000 calls a day, shared with the other application; the holder company's settings get `daily_call_budget: 5000`; the default in code stays 500. Not verified: that Monday counts a "monday dev" Pro account as Pro for this limit (its limits page names plans, not products); if the allowance is lower, Monday answers `DAILY_LIMIT_EXCEEDED` and the page says so (§7.5).
- **Q-8 (Robert, through Saurabh):** owners-only dashboards: default none set in the first settings (every dashboard visible to everyone with Tasks in the holder; today only owners are members). The handoff's human resources dashboards and the command center are the candidates.
- **Q-9 (Saurabh):** the old application's rankings and completed marks: default not copied (both applications keep their own).

## 18. What needs a human

H-119 (state query), H-120 (Monday token), H-121 (database parts and holder settings), H-122 (Monday writes on in the holder's policy), H-123 (Robert's access), H-124 (hand check), in `docs/backlog.md` → Needs human. Nichols Law's sending switch is not needed for the first delivery; it comes back only if boards move to Nichols Law.

## 19. Older tasks

| Task | What happens |
|---|---|
| T-069 Work tasks index | Stays for later (an index for the assistant is not part of this work). |
| T-070 monday.com connector (read + prepareWrite into `work.tasks`) | Replaced for live reads and writes by T-378 and T-381. The sync into an index stays for later with T-069. |
| T-118 Executor: monday.com | Replaced by T-381 (other action types, no marker column, §9). |
| T-150 Projects rollup | The view is replaced by T-379; its `get_tasks` assistant tool stays for later with T-069. |
| H-009 monday.com token (IT workspace) | The Monday part is replaced by H-120 (token pasted in Settings, never in `.env`); the Notion part stays. |

## 20. Sub-tasks

T-377 settings and tables · T-378 connector reads, token connect, snapshot and updates routes · T-379 the view on the group page (and the company page), read-only · T-380 ranking, task priority, completed (portal tables) · T-381 Monday writes: SQL, writer, reconciler, approvals module · T-382 editors and the `edit` route, end-to-end · T-383 hand-over: runbook and the gitignored operator files (state query, database parts, holder settings, writes switch). Production: H-119 – H-124.
