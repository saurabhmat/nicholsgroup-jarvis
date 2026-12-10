-- RLS catalog test (T-013). Fails when any object in an app schema breaks the lane conventions. App schemas are every
-- schema except Supabase/Postgres platform ones, so a new schema is checked automatically. Exceptions are explicit,
-- reviewed lists with a reason per entry; a stale entry (object no longer exists) also fails.
-- Policies are compared as whole expressions against the canonical text, never by fragment (T-013 review H1, M1).
begin;
select plan(20);
\ir helpers/lane_rls.psql

create temp table platform_schemas (name text primary key) on commit drop;
insert into platform_schemas values
  ('_realtime'), ('auth'), ('extensions'), ('graphql'), ('graphql_public'), ('information_schema'), ('pg_catalog'),
  ('pg_toast'), ('pgbouncer'), ('realtime'), ('storage'), ('supabase_functions'), ('supabase_migrations'), ('vault'),
  ('net'), ('cron'), ('pgsodium'), ('pgsodium_masks');

-- Control-plane tables that are not lane-scoped by design (T-012 review L4).
create temp table no_lane_id_ok (name text primary key, why text not null) on commit drop;
insert into no_lane_id_ok values
  ('core.lanes', 'the lane registry itself; keyed by code'),
  ('core.users', 'one profile per person across lanes; visibility via memberships'),
  ('core.mfa_verification_attempts', 'per-user security counter written by the auth hook; no API access'),
  ('core.mfa_enrolment_state', 'per-user MFA enrolment guard (T-020); no API access');

-- Private tables: RLS on with NO policy (deny all) and no grants to API roles; reached only by definer code.
create temp table private_table_ok (name text primary key, why text not null) on commit drop;
insert into private_table_ok values
  ('core.mfa_verification_attempts', 'MFA attempt guard (T-019), written by core.mfa_verification_attempt()'),
  ('core.mfa_enrolment_state', 'MFA enrolment guard (T-020); reset allowances are granted by an admin in SQL (runbook)'),
  ('core.connection_secrets', 'connection -> Vault secret id (T-032); only the core.connection_token_* functions'),
  ('core.oauth_states', 'OAuth connect state + PKCE verifier (T-035); only core.oauth_state_create / _consume'),
  ('raw.source_records', 'raw provider payloads (T-039); only core.source_records_upsert'),
  ('core.ai_tool_rate', 'assistant tool-call rate counter (T-101); only core.ai_tool_gate'),
  ('core.ai_chat_rate', 'assistant chat-turn rate counter (T-105); only core.ai_chat_turn'),
  ('core.signal_bridge_secrets', 'company -> Vault secret ids of the Signal bridge secrets (T-393); only core.signal_bridge_secret_store; never returns a secret'),
  ('core.microsoft_app_secrets', 'company -> Vault secret id of the client secret of the company''s own Microsoft app (T-403); only core.microsoft_app_secret_*; never holds or returns a value');

-- Tables whose SELECT policy is not the exact standard expression (reviewed by hand; each still requires aal2).
create temp table custom_policy_ok (name text primary key, why text not null) on commit drop;
insert into custom_policy_ok values
  ('brief.briefings', 'standard expression (briefing view) AND owner_user_id = auth.uid(): a prepared briefing is its owner''s alone (T-231c)'),
  ('brief.briefing_runs', 'standard expression (briefing view) AND owner_user_id = auth.uid(): a run claim is its owner''s alone; written only by definer functions (T-235)'),
  ('brief.combined_summaries', 'AAL2 + own row + own_mail in the row''s lane AND in EVERY listed lane (lanes <@ the caller''s own_mail lanes) + unexpired: a combined paragraph is its author''s alone; written only by core.combined_summary_save_own and service_role through the guard trigger (T-320)'),
  ('core.memberships', 'own rows, plus lanes with the memberships view'),
  ('core.users', 'own row, plus members of lanes with the memberships view'),
  ('core.lanes', 'standard expression on code (the lane id) instead of lane_id'),
  ('brain.documents', 'standard expression AND (kind not about_me/preferences OR owner_user_id = auth.uid()): a user''s About-Me and Preferences are theirs alone (T-210)'),
  ('brain.document_versions', 'same as brain.documents: kind and owner_user_id are copied onto each version by a trigger (T-210)'),
  ('brain.imports', 'standard expression AND user_id = auth.uid(): an import is its user''s alone (T-210)'),
  ('brain.import_candidates', 'standard expression AND user_id = auth.uid() AND created_at within 24 h: candidates are their user''s alone and expire (T-210)'),
  ('brain.section_completions', 'standard expression AND user_id = auth.uid(): completion is its user''s alone (T-227)'),
  ('work.monday_project_ranks', 'AAL2 + the projects view of the row''s lane to read; insert, update and delete also need the owner role of that lane: four policies, one per command (T-377)'),
  ('work.monday_task_priorities', 'same as work.monday_project_ranks (T-377)'),
  ('work.monday_completed_projects', 'same as work.monday_project_ranks (T-377)'),
  ('core.connections', 'standard expression for the connections view (health of the lane) OR (owner_user_id = auth.uid() AND own_mail view): a member''s own mailbox rows (T-247)'),
  ('comms.message_index', 'AAL2 + own_mail view + connection_id in the caller''s own mailboxes (core.mailbox_ids): mail is readable only through mailbox ownership (T-247)'),
  ('cal.event_index', 'AAL2 + own_mail view + connection_id in the caller''s own mailboxes (core.mailbox_ids): events are readable only through mailbox ownership (T-247)'),
  ('comms.teams_chat_reads', 'AAL2 + connection_id in the caller''s own Teams connections (core.teams_connection_ids): a read marker is its connection owner''s alone; no admin, no other member (T-282)'),
  ('comms.teams_activity', 'AAL2 + connection_id in the caller''s own Teams connections (core.teams_connection_ids): the new-notice times of a connection are its owner''s alone; no admin, no other member (T-289)'),
  ('comms.signal_conversations', 'AAL2 + connection_id in the caller''s own Signal connections (core.signal_connection_ids): a conversation is its connection owner''s alone; no admin, no owner of the company, no other member; no write grant (T-393)'),
  ('comms.signal_messages', 'same as comms.signal_conversations: kept Signal text is its connection owner''s alone (T-393)'),
  ('act.status_history', 'AAL2 + act.action_rows_visible: an email action''s history only to its mailbox owner, other actions through the approvals view (T-247)'),
  ('act.execution_claims', 'AAL2 + act.action_rows_visible: an email action''s claim only to its mailbox owner, other actions through the approvals view (T-247)'),
  ('act.proposed_actions', 'standard expression for the approvals view (owner) OR (proposer_user_id = auth.uid() AND lane member): a proposer sees their own proposals (T-232, approvals spec §4)');

-- Tables where authenticated may write directly (grants or write policies). Almost empty: writes go through service code or reviewed security-definer
-- functions. The three `work` tables (T-377) are the reviewed exception: an owner writes them through the invoker core.tasks_* functions (or directly), and
-- they are protected by RLS (AAL2, the projects view and the owner role) and by the schema `work` not being exposed through the API (supabase/config.toml).
create temp table user_dml_ok (name text primary key, why text not null) on commit drop;
insert into user_dml_ok values
  ('work.monday_project_ranks', 'the Tasks page tables (T-377): an owner of the lane writes through core.tasks_* (invoker functions); RLS needs AAL2, the projects view and the owner role'),
  ('work.monday_task_priorities', 'same as work.monday_project_ranks (T-377)'),
  ('work.monday_completed_projects', 'same as work.monday_project_ranks (T-377)');

-- Materialized views or foreign tables authenticated may read (they bypass RLS). Empty.
create temp table unprotected_read_ok (name text primary key, why text not null) on commit drop;

-- Security-definer functions (they bypass RLS and run as their owner). Each one is reviewed.
create temp table security_definer_ok (name text primary key, why text not null) on commit drop;
insert into security_definer_ok values
  ('core.mailbox_ids', 'the connection ids a user owns (core.may_resolve: the caller at aal2, or service_role for jobs); reads core.connections without the connections view; ids only (T-247)'),
  ('core.may_brief', 'p_uid holds own_mail in p_lane (allowed_lanes rules); a boolean (T-247)'),
  ('core.teams_connection_ids', 'the Teams connection ids a user owns (core.may_resolve: the caller at aal2, or service_role for jobs); ids only; Teams rows are never in core.mailbox_ids (T-278)'),
  ('comms.teams_chat_read_mark', 'the one writer of the portal''s Teams read markers: the caller must own the Teams connection (core.teams_connection_ids, AAL2), forward only, at most 1000 rows per connection; an id and a time (T-282)'),
  ('comms.teams_chat_reads_provider_guard', 'trigger: a marker belongs to a microsoft_teams connection of its own lane; reads core.connections, writes nothing (T-282)'),
  ('core.monday_actions_purge_connection', 'closes one disconnected Monday connection''s open edit actions (content purged; an executing one ends failed / reconcile_connection_disconnected); service_role only, lane-checked (T-381)'),
  ('core.teams_actions_purge_connection', 'closes one disconnected Teams connection''s open send actions (text purged; an executing one ends failed / reconcile_connection_disconnected); service_role only, lane-checked (T-286)'),
  ('core.act_claimed_external_ids', 'which message ids another action of the connection recorded on its claim (ids only); service_role only, lane-scoped (T-286 review)'),
  ('core.act_claim_outcome', 'the outcome recorded on one action''s execution claim; service_role only, lane-scoped (T-286 review)'),
  ('core.teams_chat_reads_purge_connection', 'deletes one Teams connection''s read markers on disconnect; service_role only, enabled lanes only (T-282)'),
  ('core.teams_chat_reads_purge', 'retention: markers untouched for a fixed 90 days and those of disconnected connections; service_role only, enabled lanes only (T-282)'),
  ('comms.teams_activity_notice', 'the one service-only writer of a Teams connection''s notice time: records that a valid notification arrived for a usable Teams connection of an enabled lane; no chat, message or sender (T-289)'),
  ('comms.teams_activity_seen', 'the owner-only writer of the time the chat list was last opened: the caller must own the usable Teams connection (core.teams_connection_ids, AAL2) (T-289)'),
  ('comms.teams_activity_provider_guard', 'trigger: an activity row belongs to a microsoft_teams connection of its own lane; reads core.connections, writes nothing (T-289)'),
  ('core.teams_activity_get', 'the owner of a usable Teams connection reads whether a live notice subscription exists and the two activity times; no row for anyone else (T-289)'),
  ('core.teams_activity_purge_connection', 'deletes one Teams connection''s activity row on disconnect; service_role only, enabled lanes only (T-289)'),
  ('core.teams_activity_purge', 'retention: activity rows of disconnected Teams connections; service_role only, enabled lanes only (T-289)'),
  ('core.teams_assert_one_per_owner', 'raises D0024 when making a Teams connection usable would give its owner more counted Teams connections than the lane allows (name historical); service_role only, lane-checked, changes nothing (T-278, T-294)'),
  ('core.teams_account_limit', 'the lane''s Teams accounts per person (lane_config teams.max_accounts_per_person, 1 - 5, else 1); an integer only; service_role only (T-294)'),
  ('core.connections_teams_account_limit', 'trigger: a Teams connection becoming usable is refused (D0024) when its owner would exceed the lane limit; advisory lock per lane and owner; reads core.connections, writes nothing (T-294)'),
  ('core.connection_set_teams_identity', 'sets a Teams connection''s Entra tenant id, cloud and object id once; service_role only, lane-checked, refuses non-Teams rows, a second set and a second usable Teams connection of the owner (T-278)'),
  ('core.signal_connection_ids', 'the Signal connection ids a user owns (core.may_resolve: the caller at aal2, or service_role); reads core.connections; ids only (T-393)'),
  ('core.signal_connections_health', 'the health columns (no account id, no number hint) of a company''s Signal connections for the connections view at aal2; no row for anyone else (T-393)'),
  ('core.signal_page_state', 'the policy flag and, for the owner of a Signal connection, the company''s last bridge reading (definer): aal2 and own_mail checked inside; no row otherwise (T-396)'),
  ('core.signal_conversation_ensure', 'finds or creates the direct or group conversation of the caller''s own Signal connection (definer): the owner of the connection at aal2 only; kind direct, text must be kept; sends nothing (T-398)'),
  ('core.signal_account_limit', 'the company''s Signal accounts per person (lane_config signal.max_accounts_per_person, 1 - 2, else 1); an integer only; service_role only (T-393)'),
  ('core.connections_signal_account_limit', 'trigger: a Signal connection becoming usable is refused (D0024) when its owner would exceed the company limit; advisory lock; no API execute (T-393)'),
  ('comms.signal_conversation_provider_guard', 'trigger: a Signal conversation belongs to a signal connection of its own lane; reads core.connections, writes nothing (T-393)'),
  ('comms.signal_ingest', 'the one service-only writer of Signal conversations and messages: active signal connection of an enabled lane, only when the policy keeps text, whole batch checked first; audit with counts only (T-393)'),
  ('comms.signal_record_sent', 'T-397 (changed on purpose: it was a stub before): writes the verified outgoing message of an executing signal.message.send (via portal) with the bridge''s timestamp from the claim; idempotent per action; another company''s action refused; keeps nothing when the policy does not keep text; audit with ids and codes only; service_role only'),
  ('core.signal_action_recipient', 'T-397: the kind, peer reference and title of the conversation an approved or executing signal.message.send goes to, for the writer; ids only, no number; empty for anything else; service_role only'),
  ('comms.signal_mark_read', 'the owner-only forward-only read mark of a Signal conversation: the caller must own the connection (core.signal_connection_ids, AAL2) (T-393)'),
  ('comms.signal_purge', 'retention: deletes Signal messages past their timer or retention, of disconnected connections and of a company that does not keep text; service_role only, enabled lanes only; counts only (T-393)'),
  ('comms.signal_disconnect', 'deletes everything kept for one Signal connection and marks it disconnected; the connection owner at AAL2 or service_role; counts only (T-393)'),
  ('core.signal_actions_purge_connection', 'closes the open signal.* actions of a disconnected Signal connection (an executing one ends failed / reconcile_connection_disconnected); service_role only, lane-checked (T-393, T-397)'),
  ('core.signal_bridge_health_put', 'the one service-only writer of the company''s Signal bridge health row: numbers, a version and an error code; enabled lanes only (T-393)'),
  ('core.signal_bridge_health_get', 'the company''s last Signal bridge health reading (numbers, a date, a fixed error code) for the daily job''s dropped_total comparison; service_role only, enabled lanes only (T-395)'),
  ('core.signal_bridge_secret_store', 'owner or admin_technical of the company at AAL2 stores the bridge secret pair in the Vault; never returns a secret; the bridge id must be the company''s setting (T-393)'),
  ('core.signal_bridge_secrets_read', 'the ONLY function that returns a bridge secret: the current pair and, for 30 minutes after a replace, the previous pair; service_role only (the lane job client), like core.connection_token_read (T-394)'),
  ('core.signal_bridge_secrets_forget_previous', 'forgets the previous bridge secret pair once its 30 minutes are over (rows and Vault secrets); service_role only (T-394)'),
  ('core.signal_bridge_secrets_remove', 'owner or admin_technical of the company at AAL2 deletes both bridge secret pairs; audit names the bridge id only (T-394)'),
  ('core.signal_bridge_secrets_status', 'owner or admin_technical of the company at AAL2 reads whether secrets exist and when they were created; never a value (T-394)'),
  ('core.microsoft_app_secret_store', 'owner or admin_technical of the company at AAL2 stores or replaces the client secret of the company''s own Microsoft app in the Vault; never returns the value (T-403)'),
  ('core.microsoft_app_secrets_status', 'owner or admin_technical of the company at AAL2 reads whether each own-app secret is stored and since when; never a value (T-403)'),
  ('core.microsoft_app_secret_read', 'the ONLY function that returns an own-app client secret; service_role only (the lane job client), like core.connection_token_read (T-403)'),
  ('act.action_rows_visible', 'policy helper: may the caller read an action''s history/claim rows (email: connection owner with own_mail; others: approvals view); a boolean (T-247)'),
  ('brief.briefings_guard', 'insert trigger: reply drafts only with store_outbound_drafts; lane enabled; owner holds the owner role and the briefing view (T-231c)'),
  ('core.briefing_coverage', 'Home coverage strip: answers only the caller''s comms/calendar views at aal2; connection facts, no tokens (T-231a)'),
  ('core.briefing_save_own', 'Owner briefing writer: aal2 + owner role + briefing view, owner = auth.uid(), 2-minute cooldown under an advisory lock (T-231c)'),
  ('core.home_finance_context', 'Home finance: QuickBooks connection facts and mapping for a caller with the finance view at aal2 only (T-233)'),
  ('core.fin_cash_history_enabled', 'the Cash tab history switch (lane_config finance.reports.cash_history, default off); one boolean; definer, checks the finance view at aal2 itself (T-302)'),
  ('core.finance_report_weeks', 'the Finance weekly report weeks (lane_config finance.reports.weeks, 1 - 13, default 4); one integer; null unless the caller holds the finance view at aal2 (T-301)'),
  ('core.finance_default_basis', 'the default profit and loss basis (lane_config finance.accounting_method: accrual or cash); one word; null unless the caller holds the finance view at aal2 (T-333)'),
  ('core.finance_exclusion_marks_ready', 'one boolean: has the normalizer counted dropped invoices (counts.exclusion_marks) in the latest run of every current connection; false unless the caller holds the finance view at aal2 (T-336)'),
  ('core.finance_ar_total_readable', 'one boolean: may QuickBooks'' AR total be shown (latest normalize run of every current connection counted no payroll/employee/entity invoice); false unless the caller holds the finance view at aal2 (T-300)'),
  ('core.tasks_ranks_audit', 'trigger function of work.monday_project_ranks: one audit row per statement that changed rows (fixed action names, operation, counts, dashboard id); refuses rows of two companies; no API execute (T-377)'),
  ('core.tasks_priorities_audit', 'trigger function of work.monday_task_priorities: same shape; board id and the fixed priority word; no API execute (T-377)'),
  ('core.tasks_completed_audit', 'trigger function of work.monday_completed_projects: same shape; board id; no API execute (T-377)'),
  ('core.monday_calls_add', 'adds Monday API calls to the company''s count of today (UTC) in work.monday_call_days; service_role only (the app server''s job client after the route''s guards), lane code and 0..1000 checked; counts only (T-378)'),
  ('core.monday_calls_today', 'reads the company''s Monday call count of today (UTC); service_role only; one integer (T-378)'),
  ('core.lane_config_monday_guard', 'trigger on core.lane_config: refuses a settings version whose Monday board or folder belongs to another company, or repeats a board; reads other companies'' current settings, writes nothing; no API execute (T-377)'),
  ('core.allowed_lanes', 'reads memberships for RLS; own uid at aal2 only (T-012)'),
  ('core.has_lane_role', 'role check for actions; own uid at aal2 only (T-012)'),
  ('core.lane_config_public', 'non-sensitive config subset for lane members (T-011)'),
  ('audit.log', 'the only audit write path; service_role only (T-014)'),
  ('core.mfa_verification_attempt', 'Supabase Auth MFA hook; supabase_auth_admin only (T-019)'),
  ('core.connection_token_store', 'writes the Vault; service_role only, lane-checked (T-032)'),
  ('core.connection_token_read', 'reads the Vault; service_role only, lane-checked (T-032)'),
  ('core.connection_token_rotate', 'updates the Vault; service_role only, lane-checked (T-032)'),
  ('core.connection_token_revoke', 'deletes from the Vault and disconnects; service_role only, lane-checked (T-032)'),
  ('core.connection_activate_composio', 'activates a composio connection without a token row; service_role only, lane-checked, identity validated, audited (T-219)'),
  ('core.connection_set_microsoft_identity', 'sets a Microsoft connection''s Entra tenant id and cloud once; service_role only, lane-checked, refuses non-Microsoft rows and a second set (T-254)'),
  ('core.oauth_state_bind', 'service_role only: binds a Composio toolkit + account id to the user''s own pending connect state, once (T-219)'),
  ('core.connections_no_orphan_secret', 'trigger only: reads the private Vault mapping on status changes (T-032)'),
  ('core.oauth_state_create', 'starts a connect; owner/admin_technical of the lane at aal2 only (T-035)'),
  ('core.oauth_state_consume', 'finishes a connect; own unexpired state, same lane, role re-checked (T-035)'),
  ('core.source_records_upsert', 'writes the private raw.source_records; service_role only, lane-checked against the connection (T-039)'),
  ('core.webhook_resolve_connection', 'webhook receiver: the usable connection of a lane for a provider account; service_role only (T-036)'),
  ('core.webhook_event_claim', 'webhook receiver: records an event once per (lane, provider, event id); service_role only, lane-checked (T-036)'),
  ('core.webhook_event_mark', 'webhook receiver: received -> enqueued | failed, lane-bound; service_role only (T-036)'),
  ('core.webhook_events_purge', 'webhook receipt retention, per lane, minimum 7 days; service_role only (T-036)'),
  ('core.connector_api_errors_purge', 'retention: deletes a lane''s connector API errors older than a fixed 90 days; service_role only, enabled lanes only (T-196)'),
  ('core.push_subscription_list', 'change notifications: the live subscriptions of one (lane, connection); service_role only (T-068)'),
  ('core.push_subscription_record', 'change notifications: records a created subscription for a usable connection of the lane and keeps its clientState in the Vault; service_role only, lane-checked (T-068)'),
  ('core.push_subscription_lookup', 'change notifications: the live subscriptions of a lane for up to 200 provider ids with their clientState, for usable connections; service_role only (T-068)'),
  ('core.push_subscription_renewed', 'change notifications: moves a live subscription''s expiry (8 days at most); lane- and connection-bound; service_role only (T-264)'),
  ('core.push_subscription_mark', 'change notifications: reauthorization_required or removed (deletes the Vault secret); lane- and connection-bound; service_role only (T-264)'),
  ('core.push_subscriptions_remove_connection', 'change notifications: removes every live subscription of one (lane, connection) and deletes the Vault secrets; service_role only (T-264)'),
  ('core.push_subscriptions_purge', 'retention: removes live rows (and Vault secrets) of disconnected connections, deletes removed rows older than a fixed 30 days; service_role only, enabled lanes only (T-068)'),
  ('core.source_records_purge_bodies', 'retention: deletes a lane''s stored raw bodies when store_content_bodies is off; service_role only, lane-checked (T-042)'),
  ('core.sync_cursor_get', 'reads the private sync cursor table; service_role only, lane-checked (T-063)'),
  ('core.sync_cursor_reset', 'deletes a sync cursor; service_role only, lane-checked (T-063)'),
  ('core.sync_cursor_put', 'compare-and-swap write of a sync cursor; service_role only, lane-checked, usable connections only (T-038)'),
  ('core.comms_mail_apply_page', 'applies one Google or Microsoft mail metadata page and its cursor atomically; service_role only, lane-checked against a usable Google or Microsoft connection, cursor prefix checked (T-063, T-252)'),
  ('core.cal_events_apply_page', 'applies one Google or Microsoft calendar metadata page and its cursor atomically; service_role only, lane-checked against a usable Google or Microsoft connection, cursor prefix checked (T-064, T-253)'),
  ('comms.message_summary_guard', 'trigger only: reads lane policy and memberships to validate a summary and its approver (T-061)'),
  ('fin.report_cache_guard', 'trigger only: calls the private raw.payload_scan on a report payload; reads and writes nothing (T-055)'),
  ('core.fin_cash_book_balances_put', 'T-302: writes the book balances of bank accounts of one date from the nightly reports job; service_role only, lane-checked against a usable QuickBooks connection, refuses any account that is not a bank account of that connection'),
  ('core.fin_cash_accounts', 'T-302: the cash accounts of a usable QuickBooks connection as Cash by account lists them; service_role only, lane-checked'),
  ('core.fin_cash_book_balances_purge', 'T-302: retention, rows of disconnected connections and the history switch off; service_role only, lane and connection checked'),
  ('core.fin_cash_account_ids', 'T-302: QuickBooks ids of the connection''s bank accounts the reports job may read from the Balance Sheet; service_role only, lane-checked'),
  ('core.fin_qbo_normalize', 'QuickBooks normalizer: reads the private raw.source_records of one connection and writes fin.*; service_role only, lane-checked against a usable QuickBooks connection (T-056)'),
  ('core.home_calendar_status', 'Home: returns only no_access | not_connected | connected; reads core.connections for callers with the calendar view at aal2 (T-200)'),
  ('core.ai_chat_turn', 'chat route gate: memberships, lane_policies, lane_config and the private turn counter for auth.uid() at aal2; returns allowed/reason/categories (T-105)'),
  ('core.ai_tool_categories', 'assistant tool categories for auth.uid() at aal2 with the assistant view; categories only (T-105)'),
  ('core.ai_tool_gate', 'assistant policy gate: reads memberships, lane_policies and the private rate table for auth.uid() at aal2 only; returns a reason code, no data (T-101)'),
  ('brain.document_save', 'brain page writer: aal2 + owner role + own pages only (addressed by auth.uid()), optimistic version, secret scan, keeps 20 versions (T-210)'),
  ('brain.employee_save', 'employee profile writer: aal2 + owner role + own profiles only, optimistic version, secret scan (T-210)'),
  ('brain.skill_save', 'skill writer: aal2 + owner role + own skills only, optimistic version, secret scan (T-210)'),
  ('brain.import_decide', 'import review: aal2 + owner role + own open import only; finish deletes the candidates (T-210)'),
  ('brain.section_complete', 'setup-interview completion writer: aal2 + owner role + own rows only (auth.uid()), known section ids, idempotent (T-227)'),
  ('brain.import_create', 'import writer: aal2 + owner role + own rows only (auth.uid()), extraction sources, 1-100 candidates, 20 imports/hour, four interview pages, lanes the caller may open, NL candidates keep no quote (T-220)'),
  ('core.brain_import_purge', 'retention: deletes a lane''s import candidates older than 23 h and closes stale imports; service_role only, lane-checked (T-210)'),
  ('act.propose', 'creates an email proposal; service_role only; refuses unless store_outbound_drafts, deny-listed types, other lanes'' connections, more than 20 pending (T-232)'),
  ('core.act_claim_open', 'the Gmail writer''s pre-send check: executing action, open claim, approved hash and approver; service_role only (T-232 review H1)'),
  ('act.supersede', 'edit = new proposal, old one invalidated and purged; service_role only, lane-checked (T-232)'),
  ('act.approve', 'approves the exact hash: aal2, TOTP step-up (amr), owner of the lane, approvals_live, lane policy type, compose grant; authenticated (T-232)'),
  ('act.reject', 'rejects a pending proposal; aal2 + owner of the lane, reason required (T-232)'),
  ('act.claim_execution', 'approved -> executing with the single claim; service_role only, re-checks every gate (T-232)'),
  ('act.claim_sent', 'records the provider id after the external write; service_role only, open claim required (T-232)'),
  ('act.mark_verified', 'executing -> verified; service_role only (T-232)'),
  ('act.mark_failed', 'executing -> failed; service_role only (T-232)'),
  ('act.expire_stale', 'expires proposed/approved actions past expires_at; service_role only, lane-scoped (T-232)'),
  ('act.stuck_actions', 'lists executing actions older than the lane threshold with their claim state; service_role only, lane-scoped (T-192)'),
  ('act.reconcile_verified', 'reconciler: executing -> verified; service_role only, conditional on executing + due + claim, never creates a claim (T-192)'),
  ('act.action_state', 'status and failure code of one action, lane-scoped; service_role only; lets a late execute see it was finished by the reconciler (T-192)'),
  ('act.reconcile_failed', 'reconciler: executing -> failed (mismatch / outcome_unknown); service_role only, conditional on executing + due + claim (T-192)'),
  ('act.withdraw_proposed', 'withdraws a still-pending job proposal (proposed -> invalidated); service_role only (T-234)'),
  ('brief.news_digests_guard', 'insert/update trigger: lane enabled, a refresh needs an owner with the briefing view, pending -> final only, identity fixed, item shape and https links (T-234 part 4)'),
  ('brief.news_reserve', 'news gates before any model call: web category, news.enabled, once-a-day schedule, 1-per-hour refresh, monthly cap from lane_config; service_role and the definer wrappers only (T-234 part 4)'),
  ('core.news_begin_refresh', 'owner Refresh: aal2 + lane owner + briefing view, then brief.news_reserve (rate limit and cap in SQL) (T-234 part 4)'),
  ('core.news_finish_own', 'owner Refresh result: aal2 + lane owner + briefing view, own pending refresh row only (T-234 part 4)'),
  ('core.news_spend', 'news spend and last status (no items): aal2, lane owner or admin_technical (T-234 part 4)'),
  ('brief.news_cap', 'the lane''s monthly news cap read from lane_config; no API role may execute it (T-234 part 4)'),
  ('core.news_enabled', 'is news configured for the lane (boolean only): aal2 + briefing view, else false (T-234 part 4)'),
  ('brief.briefing_claim', 'briefing run gates: stale (3 h), one running per lane, 6 per lane and New York day, Regenerate once per 30 min, 10 min pause; no API role may execute it (T-235)'),
  ('brief.briefing_sources_newer', 'true when the user''s newest summary was prepared before a live own connection first synced; internal helper of the claim and core.briefing_sources_newer; no API role may execute it (T-270)'),
  ('core.briefing_sources_newer', 'Home: the caller''s newest summary predates their connection''s first sync; aal2 + own_mail, else false (T-270)'),
  ('core.combined_lanes_readable', 'read-policy helper of brief.combined_summaries: true when the CALLER is owner in every listed lane and each lane''s policy is summary now; definer because lane_policies is not readable to every role; about the caller only (T-320 review M1)'),
  ('brief.combined_summaries_guard', 'insert trigger: lane enabled, valid lane list, own_mail + owner role + policy summary in every listed lane, the source is the owner''s own non-failed briefing in the row''s lane, no replies, at most 24 hours; for every writer (T-320)'),
  ('brief.briefing_claim_combined', 'combined-summary claim gates: one running, 4 per New York day, 10-minute pause, Regenerate once per 30 min; no API role may execute it (T-320)'),
  ('core.briefing_claim_combined', 'owner claim of a combined-summary run in one lane: aal2 + owner role + own_mail + lane policy summary, then the gates (T-320)'),
  ('core.briefing_claim_combined_release', 'the claiming owner releases their own open combined claim (closed as lost); aal2 + own_mail, own row only (T-320)'),
  ('core.combined_summary_save_own', 'the owner saves their own copy of a combined paragraph: aal2, owner role and own_mail in the lane, lane list inside their own_mail lanes, policy summary, an open claim; the guard trigger checks the rest (T-320)'),
  ('brief.briefing_runs_close', 'marks the owner''s open run claims finished; called by the briefing saves; service_role only (T-235)'),
  ('core.briefing_claim_auto', 'Home auto-summary claim: aal2 + lane owner + briefing view, then brief.briefing_claim (T-235)'),
  ('core.briefing_claim_regenerate', 'owner Regenerate claim: aal2 + lane owner + briefing view, then brief.briefing_claim (30-min limit, daily cap) (T-235)'),
  ('core.briefing_claim_schedule', 'the 06:30 job records its run; service_role only, owner role and view re-checked; never gated (T-235)'),
  ('core.briefing_run_state', 'Home: a run is open, last Regenerate, runs today, newest briefing times; aal2 + lane owner + briefing view, else no row (T-235)'),
  ('core.briefing_claim_release', 'the claiming owner releases their own open run claim (closed as lost); aal2 + lane owner + briefing view, own row only (T-235)'),
  ('brief.briefing_runs_purge', 'retention of run claims older than N New York days (floor 1); service_role only (T-235)'),
  ('core.briefing_claim_refresh', 'the briefing.refresh job claims a run after new mail through the same gates as Home auto; service_role only, owner role and view re-checked (T-238)'),
  ('core.briefing_claim_refresh_close', 'the briefing.refresh job finishes the owner''s open auto claim; service_role only (T-238)'),
  ('core.job_failure_record', 'a scheduled function failed: increments its streak, alerts once at 3; service_role only (T-238)'),
  ('core.job_failure_clear', 'a scheduled function succeeded: resets its streak; service_role only (T-238)'),
  ('core.sync_now_claim', 'Sync now rate limit (one per lane per 2 minutes): aal2 + owner or admin_technical + connections view (T-238)'),
  ('core.connections_clear_job_failures', 'trigger: a connection leaving active/degraded drops its own job_failures rows (same lane and id only); no API execute (T-238 review M1)');

-- App functions authenticated may execute (callable through the API). Each one is reviewed.
create temp table authenticated_exec_ok (name text primary key, why text not null) on commit drop;
insert into authenticated_exec_ok values
  ('core.tasks_check', 'invoker: lane format, aal2, the projects view (and the owner role) of the lane for auth.uid() (T-377)'),
  ('core.tasks_ids_ok', 'pure: a list of digit ids within a size limit (T-377)'),
  ('core.tasks_portal_state', 'invoker: ranks, task priorities and completed marks of one lane for a member with the projects view; RLS applies (T-377)'),
  ('core.tasks_save_ranks', 'invoker: saves a dashboard ranking; owner of the lane at aal2; writes one audit row (T-377)'),
  ('core.tasks_set_task_priority', 'invoker: sets or clears a task priority; owner of the lane at aal2; writes one audit row (T-377)'),
  ('core.tasks_set_completed', 'invoker: marks a project completed or reopens it; owner of the lane at aal2; writes one audit row (T-377)'),
  ('core.combined_lanes_readable', 'RLS helper of brief.combined_summaries (definer): answers only about the caller (auth.uid()) (T-320 review M1)'),
  ('core.briefing_claim_combined', 'owner combined-summary claim (definer): aal2, owner role, own_mail and policy summary checked inside (T-320)'),
  ('core.briefing_claim_combined_release', 'owner releases their own combined claim (definer): aal2 and own_mail checked inside, own row only (T-320)'),
  ('core.combined_summary_save_own', 'owner saves their own combined-summary copy (definer): aal2, owner role, own_mail, lane list and policy checked inside; guard trigger on the row (T-320)'),
  ('core.combined_summary_latest', 'the caller''s newest unexpired combined-summary copy of one lane; invoker, RLS applies (T-320)'),
  ('core.mailbox_ids', 'RLS and reader helper; answers only for the caller''s own uid at aal2 (T-247)'),
  ('core.may_brief', 'gate helper; same resolution rules as allowed_lanes (T-247)'),
  ('core.teams_connection_ids', 'RLS and reader helper; answers only for the caller''s own uid at aal2 (T-278)'),
  ('comms.teams_chat_read_mark', 'the Teams read-marker writer (definer): the caller must own the Teams connection at aal2 (T-282)'),
  ('core.teams_chat_read_mark', 'invoker wrapper of comms.teams_chat_read_mark (comms is not exposed to the API) (T-282)'),
  ('core.teams_chat_reads_list', 'the caller''s own Teams read markers of one connection; invoker, RLS on comms.teams_chat_reads applies (T-282)'),
  ('core.teams_chat_reads_list_many', 'the caller''s own Teams read markers of up to five connections in one query; invoker, RLS on comms.teams_chat_reads applies (T-295)'),
  ('comms.teams_activity_seen', 'the Teams activity "seen" writer (definer): the caller must own the Teams connection at aal2 (T-289)'),
  ('core.teams_activity_seen', 'invoker wrapper of comms.teams_activity_seen (comms is not exposed to the API) (T-289)'),
  ('core.teams_activity_get', 'the owner''s read of a Teams connection''s notice state (definer): owner of a usable connection at aal2 only (T-289)'),
  ('core.signal_connection_ids', 'RLS and reader helper; answers only for the caller''s own uid at aal2 (T-393)'),
  ('core.signal_connections_health', 'health columns of the company''s Signal connections for the connections view (definer); no account id (T-393)'),
  ('core.signal_conversation_list', 'the caller''s own Signal conversations of a company with a preview (security invoker: row security of the Signal tables decides); no body for anything but a text message (T-396)'),
  ('core.signal_message_page', 'the newest messages of one of the caller''s own Signal conversations (security invoker: row security decides); body only for kind text, no account id (T-396)'),
  ('core.signal_page_state', 'the policy flag and the bridge reading for the owner of a Signal connection (definer): aal2 and own_mail checked inside (T-396)'),
  ('core.signal_conversation_ensure', 'finds or creates the caller''s own direct or group Signal conversation (definer): owner of the connection at aal2 only (T-398)'),
  ('comms.signal_mark_read', 'the Signal read-mark writer (definer): the caller must own the connection at aal2 (T-393)'),
  ('core.signal_mark_read', 'invoker wrapper of comms.signal_mark_read (comms is not exposed to the API) (T-393)'),
  ('comms.signal_disconnect', 'the Signal disconnect (definer): the connection owner at aal2 checked inside (T-393)'),
  ('core.signal_disconnect', 'invoker wrapper of comms.signal_disconnect (T-393)'),
  ('core.signal_bridge_secret_store', 'stores the Signal bridge secrets in the Vault (definer): owner or admin_technical at aal2 checked inside; returns nothing (T-393)'),
  ('core.signal_bridge_secrets_remove', 'deletes the Signal bridge secrets of the company (definer): owner or admin_technical at aal2 checked inside; returns a count (T-394)'),
  ('core.signal_bridge_secrets_status', 'whether the company has Signal bridge secrets and since when (definer): owner or admin_technical at aal2 checked inside; no value (T-394)'),
  ('core.microsoft_app_secret_store', 'stores the client secret of the company''s own Microsoft app in the Vault (definer): owner or admin_technical at aal2 checked inside; returns nothing (T-403)'),
  ('core.microsoft_app_secrets_status', 'whether each own-app secret of the company is stored and since when (definer): owner or admin_technical at aal2 checked inside; no value (T-403)'),
  ('core.mail_reader', 'whose mailboxes a read covers: auth.uid(), or the named owner for service_role only (T-247)'),
  ('act.action_rows_visible', 'RLS helper of act.status_history / act.execution_claims (T-247)'),
  ('act.is_email_type', 'pure: p_type is an email.* action type (T-247)'),
  ('act.is_teams_type', 'pure: p_type is one of the three teams.* action types; used by the select policy (T-286)'),
  ('core.sync_now_claim', 'Sync now rate limit; definer, checks aal2, the role and the connections view itself (T-238)'),
  ('core.briefing_coverage', 'Home briefing coverage; definer, checks the caller''s views itself (T-231a)'),
  ('core.briefing_events', 'Home calendar; invoker, RLS on cal.event_index applies (T-231a)'),
  ('core.calendar_events', 'Calendar page; invoker, own calendars only, RLS on cal.event_index applies (T-274)'),
  ('core.briefing_threads', 'Home attention and money threads; invoker, RLS on comms.message_index applies (T-231b)'),
  ('core.briefing_latest', 'Home AI briefing: the caller''s own latest; invoker, RLS on brief.briefings applies (T-231c)'),
  ('core.briefing_last_failure', 'Home briefing failure reason: the caller''s newest failed attempt; invoker, RLS on brief.briefings applies (T-234)'),
  ('core.briefing_save_own', 'Saves the caller''s own briefing; checks aal2, owner role and the briefing view itself (T-231c)'),
  ('core.home_finance', 'Home finance figures; invoker over fin tables (T-233)'),
  ('core.home_finance_detail', 'Home finance detail (bills due, AR aging, oldest invoices); invoker over fin tables (T-237)'),
  ('core.finance_pnl', 'Finance page net income for week, month or year to date; invoker over fin.report_cache (T-244)'),
  ('core.finance_pnl_window', 'P&L extraction shared by home_finance and finance_pnl; invoker over fin.report_cache (T-244)'),
  ('core.finance_overview', 'Finance page open AR total and cached report metadata; invoker over fin tables (T-244)'),
  ('core.finance_receivables', 'Finance Receivables tab: aged AR by customer; invoker over fin tables (T-300)'),
  ('core.finance_weekly', 'Finance weekly tab: invoices and payments per business week; invoker over fin tables (T-301)'),
  ('core.finance_week_detail', 'Finance weekly tab: the invoices and payments of one week; invoker over fin tables (T-301)'),
  ('core.business_week_start', 'pure calendar helper: the Saturday that starts the business week of a date (T-302)'),
  ('core.finance_cash', 'Finance Cash tab: book balance per bank account today and at the end of each completed business week; invoker over fin tables (T-302)'),
  ('core.fin_cash_history_enabled', 'the Cash tab history switch; definer, checks the finance view at aal2 itself (T-302)'),
  ('core.finance_report_weeks', 'the weeks of the weekly report; definer, checks the finance view at aal2 itself (T-301)'),
  ('core.finance_default_basis', 'the default basis of the profit and loss; definer, checks the finance view at aal2 itself (T-333)'),
  ('core.finance_exclusion_marks_ready', 'A/R account line gate; definer, checks the finance view at aal2 itself (T-336)'),
  ('core.finance_ar_total_readable', 'AR check line gate; definer, checks the finance view at aal2 itself (T-300)'),
  ('core.home_finance_context', 'Home finance context; definer, checks the finance view at aal2 itself (T-233)'),
  ('core.allowed_lanes', 'used by every RLS policy'),
  ('core.has_lane_role', 'role checks (requireRole)'),
  ('core.lane_config_public', 'public config subset'),
  ('core.view_names', 'pure list'),
  ('core.viewer_view_names', 'pure list'),
  ('core.role_views', 'pure mapping'),
  ('core.oauth_state_create', 'connect start; checks role and aal2 itself (T-035)'),
  ('core.oauth_state_consume', 'connect callback; own state only (T-035)'),
  ('fin.et_date', 'pure calendar function (T-080)'),
  ('fin.month_start', 'pure calendar function (T-080)'),
  ('fin.next_month_start', 'pure calendar function (T-080)'),
  ('fin.ytd_start', 'pure calendar function (T-080)'),
  ('fin.business_week', 'pure calendar function (T-080)'),
  ('fin.month_range', 'pure calendar function (T-080)'),
  ('fin.ytd_range', 'pure calendar function (T-080)'),
  ('fin.mtd_range', 'pure calendar function (T-080)'),
  ('core.home_calendar_status', 'Home calendar state; definer, aal2 + calendar view checked inside (T-200)'),
  ('core.ai_chat_turn', 'chat route gate; aal2, role, assistant view, categories and turn limit checked inside (T-105)'),
  ('core.ai_tool_categories', 'caller''s assistant tool categories; aal2 + assistant view checked inside (T-105)'),
  ('core.ai_tool_gate', 'assistant policy gate; checks aal2, membership, role, lane, category, views and rate for auth.uid() itself (T-101)'),
  ('core.home_meetings', 'Home meetings; invoker, RLS on cal applies, window capped (T-200)'),
  ('core.home_mail_attention', 'Home mail counts; invoker, RLS on comms applies (T-200)'),
  ('core.inbox_messages', 'Inbox list metadata; invoker, RLS on comms applies (T-202)'),
  ('core.inbox_message_ref', 'one visible message before the live body read; invoker, RLS on comms applies (T-202)'),
  ('brain.document_save', 'brain page writer; checks aal2, owner role and ownership itself (T-210)'),
  ('brain.employee_save', 'employee profile writer; checks aal2, owner role and ownership itself (T-210)'),
  ('brain.skill_save', 'skill writer; checks aal2, owner role and ownership itself (T-210)'),
  ('brain.import_decide', 'import review; checks aal2, owner role and ownership itself (T-210)'),
  ('core.brain_home_lane', 'brain: the lane holding the caller''s About-Me; invoker, RLS applies (T-210)'),
  ('core.brain_documents_list', 'brain: page metadata; invoker, RLS applies (T-210)'),
  ('core.brain_document_get', 'brain: one page; invoker, RLS applies (T-210)'),
  ('core.brain_document_versions', 'brain: own saved versions; invoker, RLS applies (T-210)'),
  ('core.brain_document_save', 'brain: wrapper over brain.document_save; invoker (T-210)'),
  ('core.brain_employees_list', 'brain: employee profiles; invoker, RLS applies (T-210)'),
  ('core.brain_employee_save', 'brain: wrapper over brain.employee_save; invoker (T-210)'),
  ('core.brain_skills_list', 'brain: skills; invoker, RLS applies (T-210)'),
  ('core.brain_skill_save', 'brain: wrapper over brain.skill_save; invoker (T-210)'),
  ('core.brain_import_decide', 'brain: wrapper over brain.import_decide; invoker (T-210)'),
  ('brain.section_complete', 'setup-interview completion writer; checks aal2, owner role and ownership itself (T-227)'),
  ('brain.import_create', 'import writer; checks aal2, owner role and ownership itself (T-220)'),
  ('core.brain_import_create', 'brain: wrapper over brain.import_create; invoker (T-220)'),
  ('core.brain_import_candidates', 'brain: the caller''s candidates of one open import; invoker, RLS applies (T-220)'),
  ('core.brain_section_completions', 'brain: the caller''s completed setup sections; invoker, RLS applies (T-227)'),
  ('core.brain_section_complete', 'brain: wrapper over brain.section_complete; invoker (T-227)'),
  ('act.approve', 'approval writer; checks aal2, step-up, owner role, hash and gates itself (T-232)'),
  ('act.reject', 'rejection writer; checks aal2 and owner role itself (T-232)'),
  ('core.act_approve', 'approvals: wrapper over act.approve; invoker (T-232)'),
  ('core.act_reject', 'approvals: wrapper over act.reject; invoker (T-232)'),
  ('core.act_list', 'approvals: the lane''s actions; invoker, RLS applies (T-232)'),
  ('core.act_pending_qbo_disconnects', 'Settings: ids of pending qbo.disconnect proposals; invoker, RLS applies, read-only (T-197)'),
  ('core.act_get', 'approvals: one action; invoker, RLS applies (T-232)'),
  ('core.act_pending_count', 'approvals: pending count for Home; invoker, RLS applies (T-232)'),
  ('core.act_reply_state', 'reply drawer: pending proposal, in-doubt block and last verified reply for one thread; invoker, RLS applies (T-234)'),
  ('act.is_unknown_failure', 'pure helper: is a failure code one after which the email may exist (T-234)'),
  ('core.news_latest', 'Home GovCon news: the newest digest; invoker, RLS on brief.news_digests applies (T-234 part 4)'),
  ('core.news_begin_refresh', 'owner Refresh: checks aal2, owner role and the briefing view itself; rate limit and cap in SQL (T-234 part 4)'),
  ('core.news_finish_own', 'owner Refresh result; checks aal2, owner role, view and own pending row itself (T-234 part 4)'),
  ('core.news_spend', 'news spend and last status; checks aal2 and owner/admin_technical itself (T-234 part 4)'),
  ('core.news_enabled', 'is news configured for the lane; boolean only, checks aal2 and the briefing view itself (T-234 part 4)'),
  ('core.briefing_claim_auto', 'Home auto-summary claim; checks aal2, owner role and the briefing view itself; gates in SQL (T-235)'),
  ('core.briefing_claim_regenerate', 'owner Regenerate claim; checks aal2, owner role and the briefing view itself; 30-min limit and daily cap in SQL (T-235)'),
  ('core.briefing_run_state', 'Home run state for the owner; checks aal2, owner role and the briefing view itself, else no row (T-235)'),
  ('core.briefing_sources_newer', 'Home: the caller''s newest summary predates their connection''s first sync; checks aal2 and own_mail itself, else false; boolean only (T-270)'),
  ('core.briefing_claim_release', 'the claiming owner releases their own open claim; checks aal2, owner role, the briefing view and the claim owner itself (T-235)');

create temp view app_objects as
  select c.oid, format('%s.%s', n.nspname, c.relname) as name, c.relkind
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    and n.nspname not in (select name from platform_schemas)
    and n.nspname !~ '^pg_(temp|toast_temp)_';
create temp view app_tables as select * from app_objects where relkind in ('r', 'p');
create temp view app_functions as
  select p.oid, format('%s.%s', n.nspname, p.proname) as name, p.prosecdef, p.proconfig
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in (select name from platform_schemas) and n.nspname !~ '^pg_(temp|toast_temp)_';

-- ---------------------------------------------------------------- tables
select is(
  array(select t.name from app_tables t
        where not exists (select 1 from pg_attribute a where a.attrelid = t.oid and a.attname = 'lane_id' and not a.attisdropped)
          and t.name not in (select name from no_lane_id_ok)
        order by 1),
  '{}'::text[],
  'every app table has lane_id (or is on the reviewed control-plane list)'
);
select is(
  array(select t.name from app_tables t join pg_class c on c.oid = t.oid where not c.relrowsecurity order by 1),
  '{}'::text[],
  'every app table has RLS enabled'
);
select is(
  array(select t.name from app_tables t
        where not exists (select 1 from pg_policy p where p.polrelid = t.oid)
          and not (t.name in (select name from private_table_ok)
                   and not has_table_privilege('authenticated', t.oid, 'select, insert, update, delete')
                   and not has_table_privilege('service_role', t.oid, 'select, insert, update, delete'))
        order by 1),
  '{}'::text[],
  'every app table has at least one policy (or is a reviewed private table without API grants)'
);
select is(
  array(select t.name from app_tables t
        where t.name not in (select name from custom_policy_ok)
          and t.name not in (select name from private_table_ok)
          and not (
            (select count(*) from pg_policy p where p.polrelid = t.oid and p.polpermissive) = 1
            and exists (
              select 1 from pg_policy p
              where p.polrelid = t.oid and p.polpermissive and p.polcmd = 'r'
                and p.polroles = array[(select oid from pg_roles where rolname = 'authenticated')]::oid[]
                and pg_get_expr(p.polqual, p.polrelid) in (select pg_temp.standard_lane_qual(v) from unnest(core.view_names()) v)))
        order by 1),
  '{}'::text[],
  'lane tables have exactly one permissive policy: SELECT for authenticated with the exact standard expression'
);
select is(
  array(select distinct t.name from app_tables t join pg_policy p on p.polrelid = t.oid
        where p.polcmd in ('r', '*') and pg_get_expr(p.polqual, p.polrelid) !~ '^\(\(\( SELECT \(auth\.jwt\(\) ->> ''aal''::text\)\) = ''aal2''::text\) AND '
        order by 1),
  '{}'::text[],
  'every SELECT policy (custom ones too) starts with the aal2 requirement as a conjunct'
);
select is(
  array(select distinct t.name from app_tables t join pg_policy p on p.polrelid = t.oid
        where p.polcmd in ('a', 'w', 'd', '*') and t.name not in (select name from user_dml_ok) order by 1),
  '{}'::text[],
  'no write (or ALL) policy outside the reviewed list'
);
select is(
  array(select distinct t.name from app_tables t join pg_policy p on p.polrelid = t.oid
        where 0 = any (p.polroles) or (select oid from pg_roles where rolname = 'anon') = any (p.polroles)
        order by 1),
  '{}'::text[],
  'no policy applies to public or anon'
);
select is(
  array(select t.name from app_tables t
        where (has_table_privilege('authenticated', t.oid, 'insert, update, delete, truncate')
               or has_any_column_privilege('authenticated', t.oid, 'insert, update'))
          and t.name not in (select name from user_dml_ok)
        order by 1),
  '{}'::text[],
  'authenticated has no table- or column-level DML on app tables (or is on the reviewed list)'
);

-- ---------------------------------------------------------------- other relations
select is(
  array(select o.name from app_objects o
        where o.relkind <> 'S'
          and (has_table_privilege('anon', o.oid, 'select, insert, update, delete, truncate, references, trigger')
               or has_any_column_privilege('anon', o.oid, 'select, insert, update, references'))
        order by 1),
  '{}'::text[],
  'anon has no privilege on any app table, view or other relation'
);
select is(
  array(select o.name from app_objects o
        where o.relkind in ('m', 'f')
          and (has_table_privilege('authenticated', o.oid, 'select') or has_any_column_privilege('authenticated', o.oid, 'select'))
          and o.name not in (select name from unprotected_read_ok)
        order by 1),
  '{}'::text[],
  'no materialized view or foreign table is readable by authenticated (they bypass RLS)'
);
select is(
  array(select o.name from app_objects o join pg_class c on c.oid = o.oid
        where o.relkind = 'v'
          and not exists (select 1 from unnest(coalesce(c.reloptions, '{}')) r
                          where lower(r) in ('security_invoker=true', 'security_invoker=on', 'security_invoker=1', 'security_invoker=yes'))
        order by 1),
  '{}'::text[],
  'every app view is security_invoker'
);
select is(
  array(select o.name from app_objects o
        where o.relkind = 'S' and (has_sequence_privilege('anon', o.oid, 'usage, select, update')
                                   or has_sequence_privilege('authenticated', o.oid, 'usage, select, update'))
        order by 1),
  '{}'::text[],
  'anon and authenticated have no privilege on app sequences'
);
select is(
  array(select format('%s.%s', n.nspname, c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'extensions' and c.relkind in ('r', 'p', 'v', 'm', 'f') and pg_get_userbyid(c.relowner) <> 'supabase_admin'
        order by 1),
  '{}'::text[],
  'no app relations hide in the extensions schema'
);

-- ---------------------------------------------------------------- functions
select is(
  array(select f.name from app_functions f
        where not exists (select 1 from unnest(coalesce(f.proconfig, '{}')) c where c = 'search_path=""')
        order by 1),
  '{}'::text[],
  'every app function pins an empty search_path'
);
select is(
  array(select f.name from app_functions f where has_function_privilege('anon', f.oid, 'execute') order by 1),
  '{}'::text[],
  'anon cannot execute any app function'
);
select is(
  array(select distinct f.name from app_functions f where f.prosecdef and f.name not in (select name from security_definer_ok) order by 1),
  '{}'::text[],
  'every security-definer function is on the reviewed list'
);
select is(
  array(select distinct f.name from app_functions f
        where has_function_privilege('authenticated', f.oid, 'execute') and f.name not in (select name from authenticated_exec_ok)
        order by 1),
  '{}'::text[],
  'authenticated can execute only reviewed app functions'
);

-- ---------------------------------------------------------------- exception lists stay current
select is(
  array(select e.name from (select name from no_lane_id_ok union select name from custom_policy_ok
                            union select name from user_dml_ok union select name from unprotected_read_ok
                            union select name from private_table_ok) e
        where to_regclass(e.name) is null order by 1),
  '{}'::text[],
  'no stale relation entries in the exception lists'
);
select is(
  array(select e.name from (select name from security_definer_ok union select name from authenticated_exec_ok) e
        where not exists (select 1 from app_functions f where f.name = e.name) order by 1),
  '{}'::text[],
  'no stale function entries in the exception lists'
);

-- The helper agrees on a known lane table.
select pg_temp.has_standard_lane_policy('core.lane_policies', 'lane_policies');

select * from finish();
rollback;
