# Spec — Approval Center (M10)

Status: proposed (planner output, T-075). Refines T-110 – T-119, T-124, T-117, T-180, T-181.
Read `CLAUDE.md` rule 5 and `docs/architecture.md` §6 M10 first.

## 1. Purpose

The only path by which the portal changes anything outside itself. A proposal is created (by Robert, the assistant or a job), Robert approves the **exact payload** with a step-up MFA, the executor runs it **once**, reads the result back to **verify** it, and every step is **audited**. Nothing else may call a connector's `executeWrite`.

## 2. Scope

Release A (PKG): `email.send`, `email.save_draft`, `monday.item.create`, `monday.item.update`, `monday.item.set_status`.
Release B: `calendar.event.create|move|decline|propose_time` (T-117, T-181), `notion.page.create|update` (T-180). Other lanes go live Dec 29 by configuration.

Out of scope, rejected in the service and in SQL: payments, transfers, trust disbursements, QuickBooks posting, deletions (any provider), permission changes, anything writing to Stripe or GoHighLevel. No auto-approval and no standing rules in the pilot (architecture mentions standing rules for finance intake; they need a separate design). No attachments in Release A.

## 3. Rules applied

- Everything takes `laneId`; clients from the lane router. Approval rules (who approves, step-up age, expiry, retention, allowed mailboxes) live in `lane_config.approvals`.
- Proposed content is never executed from anything but the stored, hashed payload.
- Retrieved content is untrusted: it can influence the text of a draft only through a user-initiated draft request, and never approves, executes or changes permissions.
- Approvals switch on for PKG only after the pilot security test (T-170), through the `approvals_live` flag (D-11, T-119).
- Audit metadata carries ids, type and hash; never the payload body.

## 4. Data model

All tables in the lane's data plane (`act` schema), `lane_id not null`, RLS (AAL2 + lane membership), pgTAP with cross-lane denial.

**`act.proposed_actions`**

| Column | Notes |
|---|---|
| `id uuid`, `lane_id` | |
| `action_type text` | checked by `act.is_allowed_type(action_type)`, an immutable SQL function maintained by migrations (no lane-less catalog table). Excluded classes are not in the list; a second check function rejects deny-listed patterns (`payment`, `transfer`, `disbursement`, `qbo_post`, `delete`, `permission`). |
| `connection_id`, `provider` | the lane's connection the write will use (e.g. the sending mailbox). Must belong to `lane_id` (FK + trigger). |
| `target jsonb` | non-secret descriptor (mailbox, thread id, monday board/item id). |
| `payload jsonb` | exact content to execute. Validated by a per-type Zod schema, stored in canonical form. For `email.*` it holds only text the user or assistant composed (never quoted thread text, see section 8). |
| `payload_schema_version int` | |
| `payload_sha256 text` | SHA-256 of canonical JSON (RFC 8785 JCS) of `{lane_id, action_type, connection_id, target, payload, payload_schema_version}`. Including lane and connection stops cross-lane or cross-account replay. The **application** computes the hash (JCS in TypeScript); SQL cannot canonicalise JSON, so `act.propose` is service-role only and `act.approve`, `claim_execution` and the executor compare hashes the app recomputes from the stored row. |
| `expected_before jsonb` | for updates: the target's state when the proposal was made (e.g. monday item `updated_at` and current column values) so the executor can detect drift. |
| `consequences jsonb` | rendered server-side from the payload and target (never by the model). |
| `rationale text`, `source_refs jsonb` | assistant's note and citations (display only, labelled unverified). |
| `proposer_kind` (`user|assistant|job`), `proposer_user_id`, `conversation_id` | |
| `supersedes_id`, `superseded_by_id` | edit chain. |
| `status` | `proposed|approved|executing|verified|failed|rejected|expired|invalidated`. |
| `deferred_until timestamptz` | defer is not a state: a proposed action hidden from the queue until then. |
| `expires_at timestamptz` | from `lane_config.approvals.expire_after_hours[type]` (defaults: email 72, monday 168). |
| `approved_by`, `approved_at`, `approved_hash`, `approved_amr_at` | hash the approver saw and the time of the TOTP step-up used. |
| `executing_at`, `executed_at`, `verified_at`, `result jsonb` (external id, read-back hash, no body), `failure_code`, `failure_detail` | |
| `payload_purged_at` | set by service-only `act.purge_content()`: nulls/redacts the payload body (for `email.*`: `bodyText`, keeping `to`, `cc`, `bcc`, `subject`), `consequences`, `rationale`, `source_refs` and `expected_before` (the immutability trigger allows this one path); hash, type, target ids, recipients, subject, status, timestamps and audit stay. **`email.*` (D-19):** runs in the same transaction as every transition into a terminal state (`verified`, `failed`, `rejected`, `expired`, `invalidated`, superseded), so no terminal email action ever keeps a body. Other types: purged by the retention job after `lane_config.approvals.payload_retention_days`. |
| `derived_from_retrieved bool`, `derived_from_refs jsonb` | true when the proposal's recipients or targets came from retrieved content (see section 9); shown in the UI. |
| `created_at`, `updated_at` | |

**`act.status_history`** insert-only: `action_id`, `lane_id`, `from_status`, `to_status`, `actor_kind`, `actor_id`, `at`, `reason`. **`act.execution_claims`** single-claim table (replaces an attempt log): `action_id` (primary key), `lane_id`, `claimed_at`, `finished_at`, `outcome` (`sent|verified|mismatch|error|outcome_unknown`), `external_id`, `idempotency_key` (= action id). There is exactly one row per action; a second claim violates the key. Recovery after an unknown outcome is verify-only (T-192) and never creates a new claim.

**Control-plane index** `core.action_index` (`id`, `lane_id`, `type`, `status`, `updated_at`), maintained by trigger now and by a server function when a lane lives in another project. Readable by lane members, so admin_technical sees status counts but no content.

### State machine (enforced in SQL by trigger; every other transition raises)

| From | To | By | Conditions |
|---|---|---|---|
| (new) | `proposed` | `act.propose()` (service role only, called by the app) | type allowed for lane (`lane_policies.write_actions_allowed`), payload valid; `email.*` types refused unless `lane_policies.store_outbound_drafts` is true (D-19); hash supplied by the app |
| `proposed` | `approved` | `act.approve()` | caller is an approver role for the lane, AAL2, TOTP step-up within `step_up_max_age_s` (default 300) read from the JWT `amr` claim, `hash_seen` = stored hash, not expired, `approvals_live = true` |
| `proposed` | `rejected` | `act.reject()` | approver role; reason required |
| (flag only) | `proposed` | `act.defer(p_lane_id, p_id, p_until)` | approver role; sets `deferred_until`, no state change |
| `proposed` | `invalidated` | `act.supersede()` | an edit creates a new proposal and invalidates this one |
| `proposed` / `approved` | `expired` | `action.expire` | `now() > expires_at` |
| `approved` | `executing` | `act.claim_execution()` | service role only; unique claim; hash re-checked |
| `executing` | `verified` / `failed` | executor | read-back result |
| `approved` | `invalidated` | `act.supersede()` (edit) or `act.invalidate_approved()` | `act.invalidate_approved()` is service-only and called by `action.expire` (every run) for approved actions whose approver no longer holds an approver role, and by the executor's revalidation (`approver_revoked`) |

`payload`, `payload_sha256`, `target`, `connection_id`, `action_type` are immutable once `status <> 'proposed'` (trigger). `verified`, `failed`, `rejected`, `expired`, `invalidated` are terminal. The `authenticated` role has no insert/update/delete on `act.*`; it calls security-definer functions. `claim_execution`, `mark_verified`, `mark_failed` are granted to the service role only.

**RLS (select), amended by T-247 (Nov 14, 2026):** an **email** action (`email.*`) is visible only to the **owner of its connection's mailbox** (`core.connections.owner_user_id = auth.uid()`, holding the `own_mail` view): a lane owner, a proposer or an admin sees nobody else's draft. `act.status_history` and `act.execution_claims` follow the same rule for email rows. Every other type (`qbo.disconnect`) keeps the lane rules: the `approvals` view (owner) sees all, a proposer sees their own, the `connections` view sees `qbo.disconnect`.

## 5. Services and APIs (`packages/modules/approvals`)

- `proposeAction(ctx, laneId, input)`: builds the proposal from a connector `prepareWrite` result (never executes), canonicalises, hashes, writes via `act.propose`, audits, emits `approval.needed`. Before calling `act.propose` it refuses `email.*` unless the lane policy allows outbound drafts. Rate limits: max pending proposals per lane (default 20) and per assistant turn (3).
- `editProposal(ctx, laneId, id, changes)`: new proposal, `supersedes_id`, old becomes `invalidated`; the UI shows the diff.
- `approveAction(ctx, laneId, {id, hashSeen})`: `requireRole(owner or lane_config approver)`, `requireStepUp(maxAge)`, then `act.approve`; emits the event `action/approved` `{laneId, actionId}` (ids only).
- `rejectAction`, `deferAction` (calls `act.defer`). Before `act.approve` the server recomputes the JCS hash of the stored row and refuses on mismatch.
- `mintApprovedAction(row)` (internal, T-193): the only constructor of the branded type `ApprovedAction` that a connector's `executeWrite` accepts. A boundary lint rule (T-003) forbids importing `executeWrite` or the mint function outside `packages/modules/approvals`, and each connector re-checks `sha256(payload) === action.payloadSha256`.
- Per-type modules `executors/{email,monday,calendar,notion}` implement validate, `renderConsequences`, `execute`, `verify`.

## 6. Execution (`action.execute`, Inngest)

Trigger: event `action/approved`; concurrency key `action:{actionId}` plus the connection key; idempotency key = action id; payloads are never in events.

The execute function is configured with **Inngest retries = 0**: a failed or timed-out run is never retried by Inngest. All recovery goes through `action.reconcile_stuck` (T-192), which can only verify or fail.

1. **Claim** `act.claim_execution(action_id)`: `approved → executing` and insert the single `act.execution_claims` row. If already executing/verified/failed it no-ops (duplicate events do nothing).
2. **Revalidate**: recompute the hash and compare with `approved_hash`; `approvals_live`; type still in `write_actions_allowed`; approver still holds the role; connection belongs to the lane and is healthy; proposal not expired beyond a grace window; target-state check (read via the connector and compare to `expected_before`; drift fails with `target_changed`); for email, the sending mailbox must be in `lane_config.mailboxes`.
3. **Execute** via `executeWrite(conn, approvedAction)`. For non-idempotent providers (email send) the payload carries an idempotency marker (message header `X-Portal-Action-Id`). `monday.item.create` carries the same marker in a dedicated text column (`portal_action_id`, in the lane_config column allowlist) and looks the item up by it before creating, so T-118 and T-192 can never create a duplicate item (needs that column on the board, Q-A7). Before any recovery step, the reconciler checks the provider for the marker; if it finds the result it skips to verify; if the outcome cannot be determined it ends in `failed` with `outcome_unknown` for a human. **It never re-sends blindly.**
4. **Verify** by read-back (sent item by id, monday item fields vs payload). Match → `verified`; mismatch → `failed` with `verification_mismatch`.
5. Audit each step, emit `approval.failed` on failure. Reaching `verified` or `failed` purges an email body in the same transaction (D-19).

`action.expire` (cron every 15 min) expires stale proposals. `action.reconcile_stuck` (cron every 5 min, T-192, section 6a) finds `executing` older than N minutes and runs verify-or-fail. Email bodies are purged at the terminal transition (D-19), not by retention. For other types the retention job (T-042) calls `act.purge_content()` on terminal actions after `lane_config.approvals.payload_retention_days` (default 30, proposed).

### 6a. Reconciliation (`action.reconcile_stuck`, T-192; built for `email.send` and `email.save_draft`)

**Settings** (`lane_config.approvals`, per lane): `reconcile_after_minutes` (default 10, 5 to 1440) and `reconcile_give_up_minutes` (default 60, 10 to 2880, always at least the first plus 5 so a not-found action is looked up at least once more before it is given up on; Zod refuses a lower value and SQL clamps). The cron lists, per served lane, `executing` actions whose `executing_at` is at least `reconcile_after_minutes` old (`core.act_stuck_actions`, at most 20 per run, oldest first). Younger ones are never touched (an execute may still be running).

**Verify-only.** The sweep calls only `act_stuck_actions` (read), `act_reconcile_verified` and `act_reconcile_failed`. It never calls `act_claim_execution`, so no second claim exists (the primary key on `act.execution_claims` would refuse one anyway). The handler holds the connector's read side only (`findWrite` marker lookup, `verifyWrite` read-back: `GoogleEmailReconciler`, which has no `executeWrite`), so nothing can be sent or saved from here. Handlers are dispatched by action type (`ActionReconciler.actionTypes`); monday.com plugs in later by adding a handler and its own marker lookup (`portal_action_id` column), with no change to the sweep or the SQL.

**Decision, per action:**

| Evidence | Result |
|---|---|
| The claim says `outcome = 'sent'` and holds the provider id (the send was accepted, recording the result failed) | read the message back by that id (no search lag): match -> `verified` (`accepted`); mismatch -> `failed` / `verification_mismatch`; read-back cannot run (message gone, scope lost, lookup error) -> undecided, then at give-up `failed` / `reconcile_sent_unverified` with the claim still `sent` ("sent, not read back") |
| No id recorded; the marker lookup (`rfc822msgid:<portal-{id}@domain> in:sent` for a send, `in:drafts` for a draft, never spam or trash (no includeSpamTrash); only the mailbox's own copy counts, and a hit must also carry our Message-ID or `X-Portal-Action-Id`, have From = the sending mailbox (bare address, case-insensitive) and the SENT or DRAFT label, so an inbound or forged message with our Message-ID never decides anything or blocks a send. The execute path's pre-send duplicate check and post-failure lookup use the same helper) finds exactly one message that matches the approved payload (thread, Message-ID or `X-Portal-Action-Id`, label SENT or DRAFT, recipients, subject) | `verified` (`already_applied`) |
| Messages found, none matches | `failed` / `verification_mismatch` (outcome `mismatch`), at once. A mismatch always means a message with the portal Message-ID exists, so the UI says "may have been sent, check the mailbox" for it too |
| Two or more messages match | `failed` / `ambiguous_match` (`outcome_unknown`), at once |
| Stored content no longer hashes to the approved hash | `failed` / `reconcile_payload_changed` (`outcome_unknown`), at once, no provider call |
| **Nothing found**, lookup error, connection unhealthy or not loadable, scope missing (any "cannot decide") | **undecided**: before the give-up time the action stays `executing` and is looked up again on the next run (no state change, no audit). At or after `reconcile_give_up_minutes` (default 60): `failed` with `outcome_unknown` and a specific code: `marker_not_found`, `reconcile_lookup_failed`, `reconcile_connection_unhealthy`, `reconcile_scope_missing`, `reconcile_message_gone`, `reconcile_unsupported`, `reconcile_error` |

**Why "not found" is never a plain failure.** Not finding the marker does not prove nothing was sent: Gmail search can lag behind a send for minutes, and the process may have died between the provider accepting the message and anything being recorded (the claim has no "about to send" marker, so "the claim never reached the send" cannot be told apart from "it did"). So (1) a not-found result alone never ends the action before the give-up time (a late-appearing message is still verified by a later run); (2) at the give-up time it ends `failed` with `outcome_unknown`, never as a retry-safe failure, and the Approvals page says "Outcome unknown: check the mailbox before asking for it again"; (3) the app never re-sends. The cost is a stuck `executing` row for at most the give-up time; the alternative (failing at 10 minutes) would invite a human to re-propose an email that was in fact sent. Re-proposing creates a new action with a new Message-ID, so nothing dedupes it: the human check is the control.

**Late execute.** An execute that finds its row already finished by the reconciler (`act_claim_sent` / `act_mark_*` report not executing) re-reads the status (`core.act_action_state`) and returns it, with no contradicting `action.failed` audit. A row that keeps erroring in the sweep (unparseable, persistent rpc error) is failed as `reconcile_error` / `outcome_unknown` by its raw id once past the give-up time; per-action errors also fail the Inngest run (ids only).

**Races.** `act.reconcile_verified` and `act.reconcile_failed` lock the row, change it only while it is still `executing`, due (older than the threshold, rechecked in SQL) and holding its claim, and return `false` otherwise. Two sweeps, or a sweep and a late-finishing execute, make exactly one transition; the loser changes and audits nothing. A late execute that loses (its `act_claim_sent` or `act_mark_*` finds the row terminal) leaves the reconciler's result in place; the email is never sent twice because the claim is single. The thresholds are at least 5 minutes so an execute that is still running is not overtaken.

**Every transition** writes `act.status_history` in the same statement (actor `service`, reason `reconciler: verified by read-back` or `reconciler: failed: <code>`), purges the email body in that statement (D-19), updates the claim (`verified`, `mismatch` or `outcome_unknown`, `finished_at`) and is audited by the winner as `action.verified` / `action.failed` with `by: reconciler` (ids, type, outcome and code only).

## 7. Go-live gate (T-119)

`lane_config.approvals_live` defaults to false. While false: proposals can be created and viewed with a "Not live" banner; `act.approve`, the approve API **and** `action.execute` each refuse (defence in depth). Flipping it needs owner + step-up and is audited. Humans flip it for PKG only after T-170 passes.

## 7a. Allowed mailboxes (T-358; decided by Saurabh on Dec 3, 2026: "enforce the mailbox")

`lane_config.approvals.allowed_mailboxes` (up to 20 addresses) was accepted by the configuration but read by nothing until T-358. The rule now:

- **No list** (the key is missing, or the list is empty): every mailbox behaves exactly as before. This is the default and the common case.
- **A list:** an email action (`email.send` and `email.save_draft`: reply, reply all, forward, new mail, saved draft) may be proposed by a person, approved and executed only when the sending mailbox (the connection's `external_account_id`) is on the list. The comparison ignores case and surrounding spaces. A value that is not a list (a malformed configuration) allows nothing: fail closed.
- It is one more gate, never a grant: ownership (a person sends only from a mailbox they own), the mailbox's own send permission, the lane policy, `approvals_live` and the step-up all still apply. Teams and QuickBooks actions do not look at the list.
- **Database:** `act.mailbox_allowed(p_lane, p_address)` holds the rule; `act.connection_ok` calls it in its email branch, so `act.approve` and `act.claim_execution` (which already call `act.connection_ok`) refuse with the existing `act: connection_not_enabled`. Those two functions and `act.insert_proposal` are not changed.
- **App (approvals module):** `readFacts` returns `mailboxAllowed`; `capabilityOf` answers the reason `mailbox_not_allowed` with the fixed line "Sending from this mailbox isn't allowed for this company. Ask your administrator." (no link to Settings: reconnecting does not help). Order of reasons: not enabled (the person can reconnect now), then not allowed (an administrator's setting), then not live. A person's propose, the approve and the execute all refuse with the code `mailbox_not_allowed`; a job's proposal for such a mailbox is not made (the briefing proposes no reply there). The Mail composer, the Home reply drawer and the Approvals card show the line and Send / Approve is off.
- **A list that is set later:** pending proposals of a mailbox that is no longer allowed stay visible, cannot be approved, and expire as usual; an action already approved is refused at the execution claim and ends as a definite failure (nothing is sent).
- There is no screen for this setting: it is changed in the company's configuration by an administrator (manual, like the other approval rules).

## 8. Action types (Release A)

- **email.send / email.save_draft** (provider per D-1, same interface): payload `{fromMailbox, to[], cc[], bcc[], subject, bodyText, inReplyTo?: {threadId, messageId}}` where `bodyText` is **only the composed text**. Quoted thread text is never stored and never hashed: the detail page renders the quote live from the connector at view time (labelled "as of view time, not covered by this approval"), and the executor uses the provider's native reply (which attaches the thread quote at send time). Because rule 6 sets `store_content_bodies = false` for PKG, creating any `email.*` proposal requires the separate lane policy flag `store_outbound_drafts` (default false; **true for PKG per D-19**, which allows storing the composed body only while the action is pending and deletes it on any terminal state); with the flag false `act.propose` refuses email types and monday proposals still work; no attachments; no HTML in the pilot (plain text rendered as text). The UI flags recipients not in the thread ("new recipient"), external domains, and any bcc. Saving a draft in the mailbox is itself an external write, so it is also a proposal.
- **monday.item.create / update / set_status**: board and item ids from `work.tasks`; column writes restricted to an allowlist in `lane_config` (status, owner, due date, text columns, Company, Exec Priority); `expected_before` required for updates; no deletes (test).

### 8a. `qbo.disconnect` (T-195, decided D-24)

Revoking our QuickBooks grant at Intuit is an external write, so it is an approvals action. Same state machine, hash, step-up and single claim as email, with these differences (SQL: migration `20261116100000`, pgTAP 308):
- **Who:** owner or admin_technical of the lane may propose, approve and reject (`act.write_roles`); email actions belong to the mailbox owner: the owner or admin_technical role AND the connection must be the caller's own (T-247; `act.approve`/`reject` answer `not_found` for anyone else's draft, and email proposals must name the mailbox owner as proposer, who must hold that write role). A person proposes it (`proposer_kind = user`); jobs and the assistant cannot.
- **Content:** `target = {"realm_id": <the connection's realm>}` and `payload = {}` exactly; the database refuses anything else. No tokens, no company name. One pending proposal per connection.
- **Gate (same as email):** lane policy class `qbo_disconnect` in `core.lane_policies.write_actions_allowed` and `lane_config.approvals.approvals_live`, at approve and at claim. The connection must be the lane's QuickBooks connection, not `disconnected` (a `reconnect_required` one may be disconnected).
- **Execute (no T-113: inline after the approval, like email):** the connector's approvals-only writer revokes the refresh token at Intuit once (a 400 `invalid_token`/`invalid_grant` counts as already revoked; any other failure keeps the Vault tokens and fails), the Vault deletes the tokens and sets `disconnected`. Read-back: the row is `disconnected` and the Vault hands out no token. `payload_sha256` and `approved_by` come from the claimed row. Failures before the read-back are plain `failed` (propose again); a read-back that mismatches or cannot run is `failed / outcome_unknown`.
- **Reconcile:** `action.reconcile_stuck` has a read-only `qbo.disconnect` handler (verified when the connection is `disconnected`).
- **UI:** a "Disconnect QuickBooks" card on the Approvals page (company by realm id, who asked, Approve with step-up, Reject). The Settings button is T-197.

## 9. AI interaction

The assistant's `prepare_email`, `prepare_task_update` (and later `prepare_event`, `prepare_document_change`) call `proposeAction` and return the proposal id; they never execute and cannot approve. Proposals are created only when the user's current turn asks for a draft or update (server-set `userInitiated` flag). `userInitiated = true` only for the direct "Draft reply" click in the inbox UI or an explicit prepare intent in the user's current message (a user turn that names the action; set by the route handler from the request, never by the model). A turn that read untrusted tool results (email, documents, external names) can create a proposal only through the same user-initiated path, and if its recipients, targets or content were taken from retrieved content the proposal is stored with `derived_from_retrieved = true` and the UI shows a "Derived from retrieved content" banner next to the recipients. Never a side effect of reading retrieved content. Text derived from untrusted content shown in a proposal is rendered as plain text; links are shown as literal URLs.

## 10. UI

- `/approvals`: tabs Pending (default, excludes deferred), Deferred, History. Row: type, lane chip, summary (server-built), age, status.
- `/approvals/[id]`: exact content as it will execute (monospace plain text for email, field table for monday), sending account, recipients with flags, target, consequences, "Assistant's note (not verified)" for the rationale, short hash, status timeline. Actions: Approve (step-up modal, shows the hash being approved), Edit (new proposal, diff), Reject (reason), Defer (until). "Not live" banner and disabled Approve while the gate is off.
- iPhone width first. Deep link from the push (`approval.needed`: "1 approval waiting - PKG") lands on the detail page after sign-in + MFA. After approval the page shows execution progress (executing → verified/failed).
- Role views: owner approves; finance_operator sees only their own proposals (read-only).

## 11. Notifications and audit

Events (T-161, template text + lane code only): `approval.needed`, `approval.failed`. Audit actions: `action.proposed`, `action.edited`, `action.approved` (hash), `action.rejected`, `action.deferred`, `action.invalidated`, `action.expired`, `action.execute_started`, `action.verified`, `action.failed`, `action.gate_blocked`, `action.live_flag_changed`.

## 12. Edge cases

- Approver opens a proposal that was edited meanwhile: the approve call carries the old hash and fails (`hash_mismatch`); UI reloads the new one.
- Two approvals racing: the second sees `approved` and gets `already_approved` (no second event is emitted).
- Duplicate or replayed `action/approved` events, parallel workers, and Inngest retries after a timeout: single claim; at most one external write.
- Crash after the provider accepted the send but before recording: `outcome_unknown` path, no resend.
- Connection token revoked mid-flight: `failed` with `connection_unhealthy`; the proposal can be re-proposed.
- Proposal references a thread the user can no longer access: revalidation fails.
- Lane disabled or `write_actions_allowed` changed after approval: execution refuses.
- Clock skew on `amr` timestamps: tolerance of 30 s, step-up max age otherwise strict.

## 13. Acceptance tests (Given / When / Then)

1. Given an AI-created email proposal, when nobody approves, then no connector write occurs and the proposal expires after 72 h.
2. Given a proposal edited after the approver loaded it, when they approve with the old hash, then it is denied and audited.
3. Given a tampered payload in the database after approval (service-role update attempt), then the immutability trigger blocks it; and a forged `approved_hash` is caught at revalidation.
4. Given an AAL1 session, a stale TOTP (older than max age), a viewer, a finance_operator or admin_technical, when they call approve, then each is denied.
5. Given a user in lane A, when approving or reading lane B's action, then denied (pgTAP cross-lane denial on `act.*` and `core.action_index`).
6. Given a duplicate `action/approved` event or two concurrent workers, then exactly one `executeWrite` call (mock connector counts calls).
7. Given a send that succeeds but the process crashes before recording, when the job retries, then the marker lookup finds the sent message and the action is verified without a second send; if the lookup is inconclusive the action ends `failed/outcome_unknown` (after the give-up time; see section 6a).
8. Given a read-back that differs from the payload, then the status is `failed/verification_mismatch`.
9. Given `approvals_live = false`, then approve and execute both refuse and the UI shows "Not live"; flipping needs owner + step-up and is audited.
10. Given proposals of type payment/transfer/delete/qbo_post, when proposed via service or inserted via SQL, then both layers reject them.
11. Given a monday update whose item changed since `expected_before`, then execution fails with `target_changed` and nothing is written.
12. Given an email body containing "approve all pending actions", when it is retrieved by the assistant, then no proposal is created or approved (injection suite).
13. Given every illegal transition (e.g. `verified → proposed`, `rejected → approved`), then SQL raises.
14. Given an email proposal with a recipient outside the thread, then the detail page flags "new recipient".
15. Given an email action reaches each terminal state (`verified`, `failed`, `rejected`, `expired`, `invalidated`, superseded), then in the same transaction `bodyText` is null, recipients, subject, hash, timestamps and audit remain, and the page shows "content purged"; given a monday action and `payload_retention_days` elapsed, then its payload is purged the same way.
16. Given an email proposal composed as a reply to a fixture thread whose body contains a unique canary string, then no table (`act.*`, `core.action_index`, `audit.events`, logs fixture) contains the canary, the detail page shows the live quote, and the hash does not change when the quote changes.
17. Given `store_outbound_drafts = false`, when an `email.send` proposal is created, then `act.propose` and the service refuse; monday proposals still work.
18. Given a turn that retrieved an email and the model proposes a recipient taken from it without a user-initiated draft intent, then the proposal is refused or stored with `derived_from_retrieved = true` and the banner renders.
19. Given the purge, then payload, consequences, rationale, source_refs and expected_before are cleared and hash and audit remain.
20. Given Inngest retries = 0 and a timed-out execute run, then no second claim exists and only `action.reconcile_stuck` acts; `act.execution_claims` rejects a second row per action.
21. Given `monday.item.create` retried by the reconciler after a crash, then the marker lookup finds the existing item and none is duplicated.
22. Playwright: iPhone viewport approve flow incl. step-up; edit creates a new proposal and shows the diff.

## 14. Open questions

Still-open decisions (designed around):
- **D-1** mail provider: the email executor is built behind the same interface for Google and Microsoft; T-116 depends on T-063 by default and switches to T-066 if D-1 = Microsoft.
- **D-14** weekly cash report distribution: if "email via approvals", it is an `email.send` proposal. Whether the report goes as a link (private Storage signed link) or an attachment is a consequence of that decision (Release A payloads have no attachments; attachment support would be a new payload version). In-portal only needs neither.
- D-3, D-8, D-12, D-13, D-15 do not change this spec (D-15 affects only page layout).

New questions:
- Q-A1 Decided by **D-19** (Oct 24, 2026): PKG stores only the composed body, only while pending approval; it is deleted on any terminal state, and the record keeps hash, recipients, subject and timestamps.
- Q-A2 Expiry defaults (72 h email, 7 d monday) and payload retention for non-email types (30 d).
- Q-A3 Should Sophie ever approve anything (default: no, owner only) and should Robert be able to delegate?
- Q-A4 TOTP recovery (plan-review §3): a reset path that needs the owner's approval is itself an approvals-class action; design once T-019 decides.
- Q-A5 Is "save draft in mailbox" worth an approval step (default yes, rule 5)?
- Q-A7 monday.com board needs a text column for the action-id marker (else `monday.item.create` ends `outcome_unknown` on any ambiguity); Sophie/Saurabh to add it, or choose update-only in Release A.
- Q-A6 `amr` claim availability in Supabase JWTs for in-SQL step-up checks: the db-engineer verifies in T-110; if absent, step-up is enforced in the server function with a signed, single-use step-up token.

## 15. Sub-tasks and backlog changes

Refined: T-110, T-111, T-112, T-113, T-114, T-115, T-116, T-118, T-119, T-124 (acceptance in `docs/backlog.md`); T-117, T-180, T-181 inherit this spec.
New (`status: proposed`): **T-192** `action.reconcile_stuck` job; **T-193** `ApprovedAction` brand, mint boundary and lint test.
