-- T-381 (docs/specs/tasks-monday.md 9.1, 9.2, 9.4, 9.5, 13.4): Monday writes through approvals, database part.
-- Six action types (monday.item.update, monday.item.move, monday.item.archive, monday.item.create, monday.subitem.create, monday.comment.create), provider `monday`, lane policy class `monday`
-- (already in the lane_policies vocabulary; this migration gives NO company the class and changes no setting, no policy and not approvals_live). Model: 20261202100000_approvals_teams.sql.
--
-- Newest definition each replaced function started from:
--   act.is_allowed_type, act.type_allowed, act.expiry_hours, act.connection_ok, act.proposed_actions_guard, act.approve, act.claim_execution, core.act_pending_count,
--   the provider check: 20261202100000_approvals_teams.sql;  act.insert_proposal: 20261213100000_forward_pending_check.sql.
--
-- What is proven unchanged (pgTAP 352 and part-55-T-381-check.sql): act.connection_ok, act.approve, act.claim_execution and act.insert_proposal carry ALL their additions between lines
-- `-- T-381 begin` and `-- T-381 end`; with those lines removed their source has exactly the md5 of the previous definition. The proof covers these four functions only.
-- act.proposed_actions_guard is restated whole and is NOT covered by that proof. Its change is one added block (the Monday purge at every terminal state, using act.monday_payload_kept) and
-- one changed condition (the payload purge-shape check accepts act.monday_payload_kept(old.payload) for monday.* and `old.payload - v_content_key` for everything else).
-- act.is_allowed_type, act.type_allowed, act.expiry_hours and core.act_pending_count are restated whole with one added condition each (the Monday types / monday.%).
--
-- Gate order (spec 9.5), the same at every entry point; the first that fails is the one raised:
--   propose: connection lookup (23503), not_owner, not_supported (superseding), shape, not_live, policy, drafts, not_connected, board
--   approve: aal2 / owner role / step-up (window approvals.monday_step_up_max_age_s, 300..43,200, default 300), lookup (not_found, also for a row of another proposer), status, expiry, hash_mismatch,
--            not_live, policy, drafts, not_connected, board
--   claim:   not_found, not_approved, hash_mismatch, expired, then for monday.*: not_found (approver is not the proposer), hash_mismatch (content purged), not_live, policy, drafts, not_connected, board
--            (the purged-content refusal sits right after the proposer rule, so after the hash check, before every gate)
-- Refusal texts (raised as `act: <text>`) and errcodes:
--   not_owner            42501  not the proposer's own `user` edit, or no owner role in the lane (propose; null proposer kind included)
--   not_supported        22023  a Monday action cannot be superseded (a new save is a new action)
--   shape                22023  target or payload not exactly the shape of its type (act.monday_shape_ok)
--   not_live             P0001  approvals_live is not the JSON boolean true
--   policy               P0001  the lane policy does not list the class monday
--   drafts               P0001  lane_policies.store_outbound_drafts is false
--   not_connected        P0001  the connection is not an active or degraded monday connection of the lane with monday.enabled true
--   board                P0001  the board is hidden, not configured (discovery off), or configured in another lane
--   not_found            P0002  approve or claim: no such action for the caller (another proposer's action looks the same as an unknown id; claim: approved_by is not the proposer)
--   hash_mismatch        P0001  the hash seen differs, or the content was purged
--   client_request_id_reused 23505  the same request id on the connection with other content, type or target, or sent by another person
--   the connection lookup of act.insert_proposal refuses a connection of another lane or a disconnected one with 23503, a connection of another provider with 23503.
-- Other approve and claim refusals (already_approved, not_pending, expired, not_approved, approver_revoked, step_up_required) are unchanged.
--
--   * Content: the new text of a cell, a name or a comment lives in the payload only while the action is open; every terminal state (verified, failed, rejected, expired, invalidated) keeps only ids and
--     the `before_*` ids (act.monday_payload_kept) in the same statement (rule 6).
--   * One action per (connection, client_request_id): the same id sent by the same person with the same hash, type and target returns the existing action; anything else is client_request_id_reused.
--   * Not counted in core.act_pending_count (approved at once, no waiting card). Expiry 1 hour unless the lane sets one.
--   * Disconnect: core.monday_actions_purge_connection, as core.teams_actions_purge_connection (security definer, execute for service_role only, lane-checked).
-- No new table. Tests: 352_monday_writes.test.sql; 334_security_approval_types and 338_security_approval_gate_matrix are updated on purpose; 348_forward_pending reads the md5 of the previous source of
-- act.insert_proposal and now ignores the T-381 blocks; 050 and 330 have one changed line each.

-- ---------------------------------------------------------------- provider
alter table act.proposed_actions drop constraint if exists proposed_actions_provider_check;
alter table act.proposed_actions add constraint proposed_actions_provider_check check (provider in ('google', 'microsoft', 'quickbooks', 'microsoft_teams', 'monday'));

-- ---------------------------------------------------------------- helpers
create function act.is_monday_type(p_type text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_type in ('monday.item.update', 'monday.item.move', 'monday.item.archive', 'monday.item.create', 'monday.subitem.create', 'monday.comment.create');
$$;
revoke all on function act.is_monday_type(text) from public, anon, authenticated;
-- No grant: unlike act.is_teams_type (used by the select policy of act.proposed_actions) nothing that runs as a caller needs this helper, and a callable function would enter the reviewed lists of 050 and 336.

create or replace function act.is_allowed_type(p_type text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_type in ('email.send', 'email.save_draft', 'qbo.disconnect', 'teams.chat.send', 'teams.channel.post', 'teams.channel.reply',
                    'monday.item.update', 'monday.item.move', 'monday.item.archive', 'monday.item.create', 'monday.subitem.create', 'monday.comment.create');
$$;

create or replace function act.type_allowed(p_lane text, p_type text) returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from core.lane_policies p
    where p.lane_id = p_lane
      and ((p_type = 'email.send' and 'email_send' = any (p.write_actions_allowed))
        or (p_type = 'email.save_draft' and 'email_draft' = any (p.write_actions_allowed))
        or (p_type = 'qbo.disconnect' and 'qbo_disconnect' = any (p.write_actions_allowed))
        or (p_type in ('teams.chat.send', 'teams.channel.post', 'teams.channel.reply') and 'teams_send' = any (p.write_actions_allowed))
        or (act.is_monday_type(p_type) and 'monday' = any (p.write_actions_allowed))) -- T-381
  );
$$;

create or replace function act.expiry_hours(p_lane text, p_type text) returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select case when c.config -> 'approvals' -> 'expire_after_hours' ->> p_type ~ '^[0-9]{1,3}$'
                 then (c.config -> 'approvals' -> 'expire_after_hours' ->> p_type)::integer end
     from core.lane_config_current c where c.lane_id = p_lane),
    case when p_type like 'teams.%' or act.is_monday_type(p_type) then 1 else 72 end); -- T-286, T-381: a Teams or Monday action is approved at once, so it expires after an hour unless the lane says otherwise
$$;

-- The Monday connection of an action is usable: provider monday, active or degraded, and the lane's CURRENT settings have monday.enabled true.
create function act.monday_connection_ok(p_lane text, p_connection uuid) returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from core.connections c
    join core.lane_config_current lc on lc.lane_id = c.lane_id
    where c.id = p_connection and c.lane_id = p_lane
      and c.provider = 'monday' and c.status in ('active', 'degraded')
      and lc.config -> 'monday' -> 'enabled' = 'true'::jsonb); -- the JSON boolean true only (a string "true" is not enabled)
$$;
comment on function act.monday_connection_ok(text, uuid) is 'T-381: the Monday connection is usable: provider monday, active or degraded, and the lane''s current settings have monday.enabled true.';
revoke all on function act.monday_connection_ok(text, uuid) from public, anon, authenticated;

-- May this lane write to this board? The board is not hidden in the lane's settings, it is configured in THIS lane's dashboards or the lane has discovery on with a dashboard folder_id (the writer makes the
-- exact folder check, spec 9.5), and no other lane configures it (a board another lane only hides does not count: hiding is not owning).
create function act.monday_board_ok(p_lane text, p_board text) returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(p_lane is not null and p_board ~ '^[1-9][0-9]{0,19}$' and exists (
    select 1 from core.lane_config_current lc
    where lc.lane_id = p_lane
      and pg_catalog.jsonb_typeof(lc.config -> 'monday') = 'object'
      and not (case when pg_catalog.jsonb_typeof(lc.config -> 'monday' -> 'hidden_board_ids') = 'array'
                     then exists (select 1 from pg_catalog.jsonb_array_elements(lc.config -> 'monday' -> 'hidden_board_ids') h where h #>> '{}' = p_board) else false end)
      and (
        exists (select 1 from pg_catalog.jsonb_path_query(lc.config, '$.monday.dashboards[*].sections[*].companies[*].boards[*].id') x where x #>> '{}' = p_board)
        or (lc.config -> 'monday' -> 'discovery' = 'true'::jsonb
            and pg_catalog.jsonb_path_exists(lc.config, '$.monday.dashboards[*].folder_id ? (@.type() == "string")'))
      )
  ) and not exists (
    select 1 from core.lane_config_current o
    where o.lane_id <> p_lane
      and exists (select 1 from pg_catalog.jsonb_path_query(o.config, '$.monday.dashboards[*].sections[*].companies[*].boards[*].id') x where x #>> '{}' = p_board)
  ), false);
$$;
comment on function act.monday_board_ok(text, text) is 'T-381: this company may write to this board: not hidden in its settings, configured in its dashboards (or discovery on with a dashboard folder), and configured in no other company.';
revoke all on function act.monday_board_ok(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- shape
create function act.monday_keys(p jsonb) returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(k order by k collate "C"), '{}'::text[])
  from pg_catalog.jsonb_object_keys(case when pg_catalog.jsonb_typeof(p) = 'object' then p else '{}'::jsonb end) k;
$$;
revoke all on function act.monday_keys(jsonb) from public, anon, authenticated;

create function act.monday_id_ok(p jsonb) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_typeof(p) = 'string' and (p #>> '{}') ~ '^[1-9][0-9]{0,19}$', false);
$$;
revoke all on function act.monday_id_ok(jsonb) from public, anon, authenticated;

create function act.monday_group_ok(p jsonb) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_typeof(p) = 'string' and (p #>> '{}') ~ '^[A-Za-z0-9_-]{1,100}$', false);
$$;
revoke all on function act.monday_group_ok(jsonb) from public, anon, authenticated;

-- A name (item, subitem, new name; footer): 1..p_max characters, NFC, trimmed, no control character.
create function act.monday_name_ok(p jsonb, p_max integer) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_typeof(p) = 'string' and (
    select pg_catalog.char_length(s.t) between 1 and p_max and s.t is nfc normalized and s.t !~ '[\u0001-\u001f\u007f-\u009f]' and s.t = pg_catalog.btrim(s.t)
    from (select p #>> '{}' as t) s), false);
$$;
revoke all on function act.monday_name_ok(jsonb, integer) from public, anon, authenticated;

-- The text of a comment: 1..10,000 characters, NFC, not blank, no control character except newline and tab.
create function act.monday_text_ok(p jsonb) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_typeof(p) = 'string' and (
    select pg_catalog.char_length(s.t) between 1 and 10000 and s.t is nfc normalized and s.t !~ '[\u0001-\u0008\u000b-\u001f\u007f-\u009f]' and pg_catalog.btrim(s.t, E' \t\n') <> ''
    from (select p #>> '{}' as t) s), false);
$$;
revoke all on function act.monday_text_ok(jsonb) from public, anon, authenticated;

-- The payload of monday.item.update: { values: {<column id>: <value>} (0..20 keys, 16 KB), name?: text, before: { the same keys, and name when name is there } }, at least one change.
create function act.monday_update_ok(p jsonb) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    pg_catalog.jsonb_typeof(p -> 'values') = 'object' and pg_catalog.jsonb_typeof(p -> 'before') = 'object'
    and act.monday_keys(p) = (case when p ? 'name' then array['before', 'name', 'values'] else array['before', 'values'] end)::text[]
    and pg_catalog.cardinality(act.monday_keys(p -> 'values')) <= 20
    and pg_catalog.cardinality(act.monday_keys(p -> 'values')) + (case when p ? 'name' then 1 else 0 end) >= 1
    and pg_catalog.octet_length((p -> 'values')::text) <= 16384
    and pg_catalog.octet_length((p -> 'before')::text) <= 16384
    and not exists (select 1 from pg_catalog.unnest(act.monday_keys(p -> 'values')) k where k !~ '^[a-z0-9_]{1,100}$' or k = 'name')
    and act.monday_keys(p -> 'before') = (select coalesce(pg_catalog.array_agg(k order by k collate "C"), '{}'::text[])
                                          from (select pg_catalog.unnest(act.monday_keys(p -> 'values')) as k union all select 'name' where p ? 'name') s)
    and (not (p ? 'name') or (act.monday_name_ok(p -> 'name', 255)
                              and pg_catalog.jsonb_typeof(p -> 'before' -> 'name') = 'string' and pg_catalog.char_length(p -> 'before' ->> 'name') <= 255)),
    false);
$$;
revoke all on function act.monday_update_ok(jsonb) from public, anon, authenticated;

-- The exact target and payload of a monday.* action (spec 9.1). Anything else is false.
create function act.monday_shape_ok(p_type text, p_target jsonb, p_payload jsonb) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    pg_catalog.jsonb_typeof(p_target) = 'object' and pg_catalog.jsonb_typeof(p_payload) = 'object'
    and act.monday_id_ok(p_target -> 'board_id')
    and pg_catalog.jsonb_typeof(p_target -> 'client_request_id') = 'string'
    and p_target ->> 'client_request_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and case p_type
          when 'monday.item.update' then
            act.monday_keys(p_target) = array['board_id', 'client_request_id', 'item_id']::text[] and act.monday_id_ok(p_target -> 'item_id')
            and act.monday_update_ok(p_payload)
          when 'monday.item.move' then
            act.monday_keys(p_target) = array['board_id', 'client_request_id', 'item_id']::text[] and act.monday_id_ok(p_target -> 'item_id')
            and act.monday_keys(p_payload) = array['before_group_id', 'group_id']::text[]
            and act.monday_group_ok(p_payload -> 'group_id') and act.monday_group_ok(p_payload -> 'before_group_id')
          when 'monday.item.archive' then
            act.monday_keys(p_target) = array['board_id', 'client_request_id', 'item_id']::text[] and act.monday_id_ok(p_target -> 'item_id')
            and act.monday_keys(p_payload) = array['before_label_index', 'column_id', 'label_index']::text[]
            and pg_catalog.jsonb_typeof(p_payload -> 'column_id') = 'string' and p_payload ->> 'column_id' ~ '^[a-z0-9_]{1,100}$'
            and pg_catalog.jsonb_typeof(p_payload -> 'label_index') = 'number' and (p_payload ->> 'label_index') ~ '^[0-9]{1,9}$'
            and (pg_catalog.jsonb_typeof(p_payload -> 'before_label_index') = 'null' -- an item whose Status is empty: the key is required, its value is a label index or JSON null
                 or (pg_catalog.jsonb_typeof(p_payload -> 'before_label_index') = 'number' and (p_payload ->> 'before_label_index') ~ '^[0-9]{1,9}$'))
          when 'monday.item.create' then
            act.monday_keys(p_target) = array['board_id', 'client_request_id', 'group_id']::text[] and act.monday_group_ok(p_target -> 'group_id')
            and act.monday_keys(p_payload) = array['name']::text[] and act.monday_name_ok(p_payload -> 'name', 255)
          when 'monday.subitem.create' then
            act.monday_keys(p_target) = array['board_id', 'client_request_id', 'parent_item_id']::text[] and act.monday_id_ok(p_target -> 'parent_item_id')
            and act.monday_keys(p_payload) = array['name']::text[] and act.monday_name_ok(p_payload -> 'name', 255)
          when 'monday.comment.create' then
            act.monday_keys(p_target) = array['board_id', 'client_request_id', 'item_id']::text[] and act.monday_id_ok(p_target -> 'item_id')
            and act.monday_keys(p_payload) = array['footer', 'text']::text[]
            and act.monday_text_ok(p_payload -> 'text') and act.monday_name_ok(p_payload -> 'footer', 300)
          else false
        end,
    false);
$$;
comment on function act.monday_shape_ok(text, jsonb, jsonb) is 'T-381: the exact target and payload of a monday.* action (keys, id formats, text rules, spec 9.1). The app''s Zod schemas say the same.';
revoke all on function act.monday_shape_ok(text, jsonb, jsonb) from public, anon, authenticated;

-- What a monday.* payload keeps at every terminal state: ids and the before_* ids (and the archive label's index and column id), never a value, a name, a text or a footer.
create function act.monday_payload_kept(p jsonb) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce((select pg_catalog.jsonb_object_agg(e.key, e.value)
                   from pg_catalog.jsonb_each(case when pg_catalog.jsonb_typeof(p) = 'object' then p else '{}'::jsonb end) e
                   where e.key in ('group_id', 'before_group_id', 'column_id', 'label_index', 'before_label_index')), '{}'::jsonb);
$$;
revoke all on function act.monday_payload_kept(jsonb) from public, anon, authenticated;

-- One action per composed edit: the same client request id on the same connection is the same action.
create unique index proposed_actions_monday_request_uidx on act.proposed_actions (connection_id, (target ->> 'client_request_id'))
  where action_type like 'monday.%';

-- ---------------------------------------------------------------- the connection and the gates
create or replace function act.connection_ok(p_lane text, p_row act.proposed_actions) returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from core.connections c
    where c.id = p_row.connection_id and c.lane_id = p_lane
      and case
            when p_row.action_type = 'qbo.disconnect' then
              c.provider = 'quickbooks' and c.status in ('active', 'degraded', 'reconnect_required')
              and p_row.target = pg_catalog.jsonb_build_object('realm_id', c.external_account_id)
            when act.is_teams_type(p_row.action_type) then
              c.provider = 'microsoft_teams' and p_row.provider = 'microsoft_teams'
              and act.teams_connection_ok(p_lane, c.id, p_row.action_type)
            -- T-381 begin
            when act.is_monday_type(p_row.action_type) then
              c.provider = 'monday' and p_row.provider = 'monday'
              and act.monday_connection_ok(p_lane, c.id)
            -- T-381 end
            else
              c.status in ('active', 'degraded')
              and c.provider = p_row.provider
              and case c.provider
                    when 'google' then c.features ->> 'gmail_compose' = 'true'
                    when 'microsoft' then c.features ->> 'graph_mail_write' = 'true'
                    else false
                  end
          end);
$$;
revoke all on function act.connection_ok(text, act.proposed_actions) from public, anon, authenticated;

-- ---------------------------------------------------------------- state machine: the content of a Monday edit is removed with every terminal state
create or replace function act.proposed_actions_guard() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_terminal constant text[] := array['verified', 'failed', 'rejected', 'expired', 'invalidated'];
  v_ok boolean;
  -- D-19 / T-286: the composed content of the action: an email's bodyText, a Teams message's text.
  v_content_key text := case when new.action_type like 'teams.%' then 'text' else 'bodyText' end;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'proposed' or new.approved_by is not null or new.approved_at is not null or new.approved_hash is not null
       or new.executing_at is not null or new.executed_at is not null or new.verified_at is not null or new.payload_purged_at is not null then
      raise exception 'act: a new action must be proposed' using errcode = '23514';
    end if;
    if not exists (select 1 from core.connections c where c.id = new.connection_id and c.lane_id = new.lane_id and c.provider = new.provider) then
      raise exception 'act: the connection does not belong to this lane and provider' using errcode = '23503';
    end if;
    return new;
  end if;

  -- Identity and content never change. The one exception is the D-19 purge shape: the content key removed, nothing else.
  if new.id <> old.id or new.lane_id <> old.lane_id or new.action_type <> old.action_type or new.connection_id <> old.connection_id
     or new.provider <> old.provider or new.target <> old.target or new.payload_schema_version <> old.payload_schema_version
     or new.payload_sha256 <> old.payload_sha256 or new.proposer_kind <> old.proposer_kind
     or new.proposer_user_id is distinct from old.proposer_user_id or new.supersedes_id is distinct from old.supersedes_id
     or new.derived_from_retrieved <> old.derived_from_retrieved or new.expires_at <> old.expires_at or new.created_at <> old.created_at then
    raise exception 'act: the action''s identity and hash are immutable' using errcode = '42501';
  end if;

  -- A frozen (terminal) row may only be purged (and linked to the action that superseded it).
  if old.status = any (v_terminal) then
    if new.status <> old.status
       or (pg_catalog.to_jsonb(new) - array['payload', 'rationale', 'source_refs', 'payload_purged_at', 'superseded_by_id', 'updated_at'])
          is distinct from (pg_catalog.to_jsonb(old) - array['payload', 'rationale', 'source_refs', 'payload_purged_at', 'superseded_by_id', 'updated_at']) then
      raise exception 'act: % is a terminal state', old.status using errcode = '42501';
    end if;
  end if;

  if new.status <> old.status then
    v_ok := (old.status, new.status) in (
      ('proposed', 'approved'), ('proposed', 'rejected'), ('proposed', 'invalidated'), ('proposed', 'expired'),
      ('approved', 'executing'), ('approved', 'expired'), ('approved', 'invalidated'),
      ('executing', 'verified'), ('executing', 'failed'));
    if not v_ok then
      raise exception 'act: illegal transition % -> %', old.status, new.status using errcode = '42501';
    end if;
    if new.status = 'approved' and (new.approved_by is null or new.approved_at is null or new.approved_hash is distinct from new.payload_sha256) then
      raise exception 'act: approval must record the approver and the exact hash' using errcode = '42501';
    end if;
    if new.status = 'executing' and (old.approved_hash is distinct from old.payload_sha256) then
      raise exception 'act: the approved hash does not match the stored payload' using errcode = '42501';
    end if;
    -- D-19: any terminal state removes the composed content in the same statement.
    if new.status = any (v_terminal) and (new.action_type like 'email.%' or new.action_type like 'teams.%') and new.payload_purged_at is null then
      new.payload := new.payload - v_content_key;
      new.rationale := null;
      new.source_refs := '[]'::jsonb;
      new.payload_purged_at := pg_catalog.now();
    end if;
    -- T-381: a monday.* action keeps only ids and the before_* ids at every terminal state (rule 6).
    if new.status = any (v_terminal) and new.action_type like 'monday.%' and new.payload_purged_at is null then
      new.payload := act.monday_payload_kept(new.payload);
      new.rationale := null;
      new.source_refs := '[]'::jsonb;
      new.payload_purged_at := pg_catalog.now();
    end if;
  elsif old.status <> 'proposed' and (new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at
        or new.approved_hash is distinct from old.approved_hash) then
    raise exception 'act: the approval record is immutable' using errcode = '42501';
  end if;

  -- Payload: unchanged, or exactly the purge shape.
  if new.payload is distinct from old.payload then
    if not (new.payload_purged_at is not null and old.payload_purged_at is null
          and new.payload = (case when new.action_type like 'monday.%' then act.monday_payload_kept(old.payload) else old.payload - v_content_key end)) then
      raise exception 'act: the payload is immutable' using errcode = '42501';
    end if;
  end if;
  if old.payload_purged_at is not null and new.payload_purged_at is distinct from old.payload_purged_at then
    raise exception 'act: the purge time is immutable' using errcode = '42501';
  end if;
  if new.superseded_by_id is distinct from old.superseded_by_id and old.superseded_by_id is not null then
    raise exception 'act: superseded_by_id is set once' using errcode = '42501';
  end if;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;
revoke all on function act.proposed_actions_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------- propose
create or replace function act.insert_proposal(
  p_lane text, p_type text, p_connection uuid, p_target jsonb, p_payload jsonb, p_version integer, p_hash text,
  p_rationale text, p_source_refs jsonb, p_proposer_kind text, p_proposer_user uuid, p_derived boolean, p_supersedes uuid
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_provider text;
  v_account text;
  v_owner uuid;
  v_status text;
  v_id uuid;
  v_dup uuid;
  v_dup_hash text;
begin
  if p_lane is null or p_type is null or p_connection is null or p_target is null or p_payload is null or p_hash is null then
    raise exception 'act: lane, type, connection, target, payload and hash are required' using errcode = '22004';
  end if;
  if not act.is_allowed_type(p_type) or act.is_denied_type(p_type) then
    raise exception 'act: this action type is not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'act: the lane is not enabled' using errcode = '42501';
  end if;
  -- D-19: an email proposal stores the composed body, and a Teams proposal the composed text, which the lane must have allowed.
  if (p_type like 'email.%' or act.is_teams_type(p_type)) and not exists (select 1 from core.lane_policies lp where lp.lane_id = p_lane and lp.store_outbound_drafts) then
    raise exception 'act: this lane does not allow storing outbound drafts' using errcode = '42501';
  end if;
  select c.provider, c.external_account_id, c.owner_user_id, c.status into v_provider, v_account, v_owner, v_status from core.connections c
  where c.id = p_connection and c.lane_id = p_lane and c.status <> 'disconnected';
  if v_provider is null then
    raise exception 'act: the connection does not belong to this lane or is disconnected' using errcode = '23503';
  end if;
  if p_type = 'qbo.disconnect' then
    -- A person's proposal only, for a QuickBooks connection, with exactly the realm as target and nothing in the payload.
    if p_proposer_kind <> 'user' or p_proposer_user is null or not core.has_lane_role(p_proposer_user, p_lane, act.write_roles(p_type)) then
      raise exception 'act: the owner or admin_technical role is required to propose this' using errcode = '42501';
    end if;
    if v_provider <> 'quickbooks' or p_target is distinct from pg_catalog.jsonb_build_object('realm_id', v_account) or p_payload <> '{}'::jsonb then
      raise exception 'act: the target or payload is not valid for this action' using errcode = '22023';
    end if;
  elsif act.is_teams_type(p_type) then
    -- T-286: a person's own message from their own Teams connection (never a job, never an edit of an earlier action): the composer's Send is the only way in.
    if v_provider <> 'microsoft_teams' then
      raise exception 'act: the connection does not belong to this lane and provider' using errcode = '23503';
    end if;
    if p_proposer_kind <> 'user' or p_proposer_user is null or p_supersedes is not null
       or v_owner is null or p_proposer_user is distinct from v_owner
       or not exists (select 1 from core.memberships m join core.lanes l on l.code = m.lane_id
                      where m.user_id = v_owner and m.lane_id = p_lane and l.enabled and 'own_mail' = any (core.role_views(m.role) || m.views)
                        and m.role = any (act.write_roles(p_type))) then
      raise exception 'act: a Teams message must be proposed by the owner of the Teams connection' using errcode = '42501';
    end if;
    if not act.teams_shape_ok(p_type, p_target, p_payload) then
      raise exception 'act: the target or payload is not valid for this action' using errcode = '22023';
    end if;
    -- The same gates as approve and claim, so no text is stored for a send that could never be approved.
    if coalesce(act.lane_setting(p_lane, 'approvals_live'), 'false') <> 'true' then
      raise exception 'act: not_live' using errcode = 'P0001';
    end if;
    if not act.type_allowed(p_lane, p_type) then
      raise exception 'act: type_not_allowed' using errcode = 'P0001';
    end if;
    if v_status not in ('active', 'degraded') or not act.teams_connection_ok(p_lane, p_connection, p_type) then
      raise exception 'act: connection_not_enabled' using errcode = 'P0001';
    end if;
  -- T-381 begin
  elsif act.is_monday_type(p_type) then
    -- T-381: a person's own edit of a Monday board (never a job, never an edit of an earlier action): the portal's save is the only way in. Each refusal has its own text (spec 9.5).
    if v_provider <> 'monday' then
      raise exception 'act: the connection does not belong to this lane and provider' using errcode = '23503';
    end if;
    if p_proposer_kind is distinct from 'user' or p_proposer_user is null
       or not exists (select 1 from core.memberships m join core.lanes l on l.code = m.lane_id
                      where m.user_id = p_proposer_user and m.lane_id = p_lane and l.enabled and m.role = any (act.write_roles(p_type))) then
      raise exception 'act: not_owner' using errcode = '42501';
    end if;
    if p_supersedes is not null then
      raise exception 'act: not_supported' using errcode = '22023';
    end if;
    if not act.monday_shape_ok(p_type, p_target, p_payload) then
      raise exception 'act: shape' using errcode = '22023';
    end if;
    -- The same gates as approve and claim, so nothing is stored for a change that could never be approved.
    if coalesce(act.lane_setting(p_lane, 'approvals_live'), 'false') <> 'true' then
      raise exception 'act: not_live' using errcode = 'P0001';
    end if;
    if not act.type_allowed(p_lane, p_type) then
      raise exception 'act: policy' using errcode = 'P0001';
    end if;
    if not exists (select 1 from core.lane_policies lp where lp.lane_id = p_lane and lp.store_outbound_drafts) then
      raise exception 'act: drafts' using errcode = 'P0001';
    end if;
    if v_status not in ('active', 'degraded') or not act.monday_connection_ok(p_lane, p_connection) then
      raise exception 'act: not_connected' using errcode = 'P0001';
    end if;
    if not act.monday_board_ok(p_lane, p_target ->> 'board_id') then
      raise exception 'act: board' using errcode = 'P0001';
    end if;
  -- T-381 end
  elsif v_provider not in ('google', 'microsoft') then
    raise exception 'act: the connection does not belong to this lane and provider' using errcode = '23503';
  end if;
  -- T-247: an email proposal is made for the mailbox owner (a job names them as proposer_user_id): nobody else's mailbox, and the owner must still hold own_mail here.
  -- (membership read directly, not through core.allowed_lanes: this function is security invoker and reached only by service_role code (through act.propose / supersede), and the check
  -- must not depend on the caller's role setting)
  if p_type like 'email.%' and (v_owner is null or p_proposer_user is distinct from v_owner
       or not exists (select 1 from core.memberships m join core.lanes l on l.code = m.lane_id
                      where m.user_id = v_owner and m.lane_id = p_lane and l.enabled and 'own_mail' = any (core.role_views(m.role) || m.views)
                        -- ... and holds the role that may approve this type (no undecidable draft is stored, e.g. none for a viewer)
                        and m.role = any (act.write_roles(p_type)))) then
    raise exception 'act: an email proposal must be made for the mailbox owner' using errcode = '42501';
  end if;
  -- One proposal writer per lane at a time: the cap and the duplicate check below cannot race (T-232 review M2, T-231d).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('act.insert_proposal:' || p_lane));
  -- T-286: one send per composed message. The same client request id on this connection is the same action: a double click or a network retry gets the existing action back
  -- (its status says what happened); the same id with different content is refused.
  if act.is_teams_type(p_type) then
    select a.id, a.payload_sha256 into v_dup, v_dup_hash from act.proposed_actions a
    where a.connection_id = p_connection and a.action_type like 'teams.%' and a.target ->> 'client_request_id' = p_target ->> 'client_request_id';
    if v_dup is not null then
      if v_dup_hash = p_hash then
        return v_dup;
      end if;
      raise exception 'act: client_request_id_reused' using errcode = '23505';
    end if;
  end if;
  -- T-381 begin
  -- T-381: one action per (connection, client request id): the same id with the same content is the same action, with other content it is refused.
  if act.is_monday_type(p_type) then
    select a.id, a.payload_sha256 into v_dup, v_dup_hash from act.proposed_actions a
    where a.connection_id = p_connection and a.action_type like 'monday.%' and a.target ->> 'client_request_id' = p_target ->> 'client_request_id'
      and a.proposer_user_id = p_proposer_user;
    if v_dup is not null then
      if v_dup_hash = p_hash and exists (select 1 from act.proposed_actions a where a.id = v_dup and a.action_type = p_type and a.target = p_target) then
        return v_dup;
      end if;
      raise exception 'act: client_request_id_reused' using errcode = '23505';
    end if;
    -- another person's action holds this request id on the connection: never its id, never a raw unique violation
    if exists (select 1 from act.proposed_actions a
               where a.connection_id = p_connection and a.action_type like 'monday.%' and a.target ->> 'client_request_id' = p_target ->> 'client_request_id') then
      raise exception 'act: client_request_id_reused' using errcode = '23505';
    end if;
  end if;
  -- T-381 end
  -- The cap counts only unexpired proposals (expiry is lazy: an expired row still says 'proposed' until act.expire_stale).
  -- T-247 review: per mailbox owner for email (one user cannot fill the other's slots); other types stay lane-wide among themselves.
  -- T-286: Teams actions are counted per person among themselves, and no longer fill the slots of the other non-email types.
  if (select count(*) from act.proposed_actions a where a.lane_id = p_lane and a.status = 'proposed' and a.expires_at > pg_catalog.now()
        and (a.action_type like 'email.%') = (p_type like 'email.%') and (p_type not like 'email.%' or a.proposer_user_id = p_proposer_user)
        and (a.action_type like 'teams.%') = (p_type like 'teams.%') and (p_type not like 'teams.%' or a.proposer_user_id = p_proposer_user)
        -- T-381 begin
        and (a.action_type like 'monday.%') = (p_type like 'monday.%') and (p_type not like 'monday.%' or a.proposer_user_id = p_proposer_user)
        -- T-381 end
        and a.id is distinct from p_supersedes) >= 20 then
    raise exception 'act: too many pending proposals in this lane' using errcode = '54000';
  end if;
  if p_type = 'qbo.disconnect' and exists (
       select 1 from act.proposed_actions a
       where a.lane_id = p_lane and a.connection_id = p_connection and a.action_type = 'qbo.disconnect'
         and ((a.status = 'proposed' and a.expires_at > pg_catalog.now()) or a.status in ('approved', 'executing'))) then
    raise exception 'act: disconnect_already_pending' using errcode = '23505';
  end if;
  -- T-231d: jobs (the daily briefing) have their own, smaller cap, so mail that lands in "attention" can never fill the
  -- lane's slots and lock the owner's own proposals out (T-231d security review M4).
  if p_proposer_kind = 'job' and p_supersedes is null
     and (select count(*) from act.proposed_actions a where a.lane_id = p_lane and a.status = 'proposed' and a.proposer_kind = 'job'
            and (a.action_type like 'email.%') = (p_type like 'email.%') and (p_type not like 'email.%' or a.proposer_user_id = p_proposer_user)
            and a.expires_at > pg_catalog.now()) >= 6 then
    raise exception 'act: too many pending proposals in this lane (prepared replies)' using errcode = '54000';
  end if;
  -- T-231d: a job proposes at most one reply per message replied to: never while one is pending, approved, being sent
  -- or sent, and not again for 7 days after the owner rejected one (T-231d security review L1). A user's own proposals
  -- and edits (supersede) are not limited by this.
  if p_proposer_kind = 'job' and p_supersedes is null and p_payload -> 'inReplyTo' ->> 'messageId' is not null
     and exists (select 1 from act.proposed_actions a
                 where a.lane_id = p_lane and a.connection_id = p_connection
                   and a.payload -> 'inReplyTo' ->> 'messageId' = p_payload -> 'inReplyTo' ->> 'messageId'
                   and ((a.status = 'proposed' and a.expires_at > pg_catalog.now())
                        or a.status in ('approved', 'executing', 'verified')
                        or (a.status = 'failed' and act.is_unknown_failure(a.failure_code) and a.updated_at > pg_catalog.now() - interval '24 hours')
                        or (a.status = 'rejected' and a.updated_at > pg_catalog.now() - interval '7 days'))) then
    raise exception 'act: a reply to this message is already waiting for approval' using errcode = '23505';
  end if;
  -- T-234 part 3: the owner has one pending reply per message. A second proposal (two tabs, a double click) is refused; the app
  -- loads and edits the pending one. An edit (supersede) passes p_supersedes and is not affected.
  if p_proposer_kind = 'user' and p_supersedes is null and p_payload -> 'inReplyTo' ->> 'messageId' is not null
     and exists (select 1 from act.proposed_actions a
                 where a.lane_id = p_lane and a.connection_id = p_connection and a.status = 'proposed' and a.expires_at > pg_catalog.now()
                   and a.payload -> 'inReplyTo' ->> 'messageId' = p_payload -> 'inReplyTo' ->> 'messageId') then
    raise exception 'act: reply_already_pending' using errcode = '23505';
  end if;
  -- T-351: the owner has one pending forward per message (the reply's mechanism: a check under the per-lane lock above, not an index,
  -- because an edit (supersede) inserts the new version while the old one is still pending). An edit passes p_supersedes and is not
  -- affected; an expired row (still 'proposed' until the sweep) does not hold the slot. The app maps this to forward_already_pending.
  if p_proposer_kind = 'user' and p_supersedes is null and p_payload -> 'forwardOf' ->> 'messageId' is not null
     and exists (select 1 from act.proposed_actions a
                 where a.lane_id = p_lane and a.connection_id = p_connection and a.status = 'proposed' and a.expires_at > pg_catalog.now()
                   and a.payload -> 'forwardOf' ->> 'messageId' = p_payload -> 'forwardOf' ->> 'messageId') then
    raise exception 'act: forward_already_pending' using errcode = '23505';
  end if;
  insert into act.proposed_actions (lane_id, action_type, connection_id, provider, target, payload, payload_schema_version, payload_sha256,
                                    rationale, source_refs, proposer_kind, proposer_user_id, derived_from_retrieved, supersedes_id, expires_at)
  values (p_lane, p_type, p_connection, v_provider, p_target, p_payload, p_version, p_hash,
          p_rationale, coalesce(p_source_refs, '[]'::jsonb), p_proposer_kind, p_proposer_user, coalesce(p_derived, false), p_supersedes,
          pg_catalog.now() + pg_catalog.make_interval(hours => act.expiry_hours(p_lane, p_type)))
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- approve
create or replace function act.approve(p_lane text, p_id uuid, p_hash_seen text) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row act.proposed_actions%rowtype;
  v_type text;
  v_max integer;
  v_raw text;
begin
  if v_uid is null or coalesce((select auth.jwt() ->> 'aal'), '') <> 'aal2' then
    raise exception 'act: a signed-in session at aal2 is required' using errcode = '42501';
  end if;
  -- Any role that may approve something here; the role for this action's own type is checked once the row is loaded.
  if p_lane is null or p_id is null or p_hash_seen is null or not core.has_lane_role(v_uid, p_lane, array['owner', 'admin_technical']) then
    raise exception 'act: the owner role in this lane is required' using errcode = '42501';
  end if;
  -- T-286: the step-up window depends on the action's type, so the type is read first (no row is revealed: an unknown id gets the standard window and then not_found as before).
  -- L1 (T-286 review): the read carries the same visibility rule as the lookup below, so a Teams action the caller does not own behaves exactly like an unknown id (no existence oracle through the window).
  select a.action_type into v_type from act.proposed_actions a
  where a.id = p_id and a.lane_id = p_lane
    and (not act.is_teams_type(a.action_type) or a.connection_id = any (core.teams_connection_ids(v_uid, p_lane)));
  if act.is_teams_type(v_type) then
    -- D-67 (open): approvals.teams_step_up_max_age_s, 300 to 43,200 seconds, default 300 (the same as email) until the owner decides.
    v_raw := act.lane_setting(p_lane, 'teams_step_up_max_age_s');
    v_max := case when v_raw ~ '^[0-9]{1,5}$' then least(greatest(v_raw::integer, 300), 43200) else 300 end;
  -- T-381 begin
  elsif act.is_monday_type(v_type) then
    -- T-381: approvals.monday_step_up_max_age_s, 300 to 43,200 seconds, default 300.
    v_raw := act.lane_setting(p_lane, 'monday_step_up_max_age_s');
    v_max := case when v_raw ~ '^[0-9]{1,5}$' then least(greatest(v_raw::integer, 300), 43200) else 300 end;
  -- T-381 end
  else
    -- Bounded here too (security review L1): a bad or huge lane setting never widens the TOTP window; 30..900 s, default 300.
    v_raw := act.lane_setting(p_lane, 'step_up_max_age_s');
    v_max := case when v_raw ~ '^[0-9]{1,4}$' then least(greatest(v_raw::integer, 30), 900) else 300 end;
  end if;
  if not act.step_up_ok(v_max) then
    raise exception 'act: step_up_required' using errcode = '42501';
  end if;
  -- T-195 review I1: the role for the action's own type is part of the lookup, so a member whose role does not cover this type
  -- (admin_technical and an email id) gets the same not_found as for an id that does not exist and cannot probe ids.
  -- T-286: a Teams action is found only by the owner of its connection (another person, an admin included, gets the same not_found).
  select a.* into v_row from act.proposed_actions a
  where a.id = p_id and a.lane_id = p_lane and core.has_lane_role(v_uid, p_lane, act.write_roles(a.action_type))
    and (not act.is_email_type(a.action_type) or a.connection_id = any (core.mailbox_ids(v_uid, p_lane)))
    and (not act.is_teams_type(a.action_type) or a.connection_id = any (core.teams_connection_ids(v_uid, p_lane))) for update;
  if not found then
    raise exception 'act: not_found' using errcode = 'P0002';
  end if;
  -- T-381 begin
  if act.is_monday_type(v_row.action_type) and v_row.proposer_user_id is distinct from v_uid then
    -- a Monday edit is approved only by the person who made it: anyone else gets the answer of an unknown id
    raise exception 'act: not_found' using errcode = 'P0002';
  end if;
  -- T-381 end
  if v_row.status = 'approved' then
    raise exception 'act: already_approved' using errcode = 'P0001';
  end if;
  if v_row.status <> 'proposed' then
    raise exception 'act: not_pending' using errcode = 'P0001';
  end if;
  if v_row.expires_at <= pg_catalog.now() then
    raise exception 'act: expired' using errcode = 'P0001';
  end if;
  if v_row.payload_purged_at is not null or p_hash_seen <> v_row.payload_sha256 then
    raise exception 'act: hash_mismatch' using errcode = 'P0001';
  end if;
  -- T-381 begin
  if act.is_monday_type(v_row.action_type) then
    -- The gates of spec 9.5 again, each with its own text (the content check is the hash_mismatch above).
    if coalesce(act.lane_setting(p_lane, 'approvals_live'), 'false') <> 'true' then
      raise exception 'act: not_live' using errcode = 'P0001';
    end if;
    if not act.type_allowed(p_lane, v_row.action_type) then
      raise exception 'act: policy' using errcode = 'P0001';
    end if;
    if not exists (select 1 from core.lane_policies lp where lp.lane_id = p_lane and lp.store_outbound_drafts) then
      raise exception 'act: drafts' using errcode = 'P0001';
    end if;
    if not act.connection_ok(p_lane, v_row) then
      raise exception 'act: not_connected' using errcode = 'P0001';
    end if;
    if not act.monday_board_ok(p_lane, v_row.target ->> 'board_id') then
      raise exception 'act: board' using errcode = 'P0001';
    end if;
  end if;
  -- T-381 end
  if coalesce(act.lane_setting(p_lane, 'approvals_live'), 'false') <> 'true' then
    raise exception 'act: not_live' using errcode = 'P0001';
  end if;
  if not act.type_allowed(p_lane, v_row.action_type) then
    raise exception 'act: type_not_allowed' using errcode = 'P0001';
  end if;
  if not act.connection_ok(p_lane, v_row) then
    raise exception 'act: connection_not_enabled' using errcode = 'P0001';
  end if;
  -- T-234 part 3: never approve a second email into a conversation while an earlier one is approved, being sent, or ended in a
  -- state where it may have gone out (unknown outcome, 24 h). The check and the status change run under one lock per thread.
  if v_row.payload -> 'inReplyTo' ->> 'threadId' is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('act.approve:' || p_lane || ':' || v_row.connection_id::text || ':' || (v_row.payload -> 'inReplyTo' ->> 'threadId')));
    if exists (select 1 from act.proposed_actions a
               where a.lane_id = p_lane and a.connection_id = v_row.connection_id and a.id <> v_row.id
                 and a.payload -> 'inReplyTo' ->> 'threadId' = v_row.payload -> 'inReplyTo' ->> 'threadId'
                 and (a.status in ('approved', 'executing')
                      or (a.status = 'failed' and act.is_unknown_failure(a.failure_code) and a.updated_at > pg_catalog.now() - interval '24 hours'))) then
      raise exception 'act: check_sent_first' using errcode = 'P0001';
    end if;
    -- T-234 part 3 re-check M1: a draft made BEFORE the latest reply in this conversation went out is stale.
    if exists (select 1 from act.proposed_actions a
               where a.lane_id = p_lane and a.connection_id = v_row.connection_id and a.id <> v_row.id
                 and a.action_type = 'email.send' and a.status = 'verified' and a.verified_at > v_row.created_at
                 and a.payload -> 'inReplyTo' ->> 'threadId' = v_row.payload -> 'inReplyTo' ->> 'threadId') then
      raise exception 'act: already_replied' using errcode = 'P0001';
    end if;
  end if;
  perform set_config('act.reason', 'approved', true);
  update act.proposed_actions
  set status = 'approved', approved_by = v_uid, approved_at = pg_catalog.now(), approved_hash = v_row.payload_sha256
  where id = v_row.id;
  return v_row.payload_sha256;
end;
$$;
comment on function act.approve(text, uuid, text) is
  'Approves the exact payload: aal2, TOTP step-up within step_up_max_age_s (teams_step_up_max_age_s for teams.*, monday_step_up_max_age_s for monday.*; amr), a role that may approve this type (act.write_roles: owner; owner or admin_technical for qbo.disconnect, email.* and teams.*), hash seen = stored hash, not expired, approvals_live, type allowed by lane policy, connection usable for the type (act.connection_ok), for monday.* also store_outbound_drafts and the board (act.monday_board_ok), each refusal with its own text, and for email no other approved/executing/failed-unknown action in the same thread and not made before the latest verified reply. An email is found only by its mailbox''s owner and a Teams action only by its connection''s owner.';
revoke all on function act.approve(text, uuid, text) from public, anon, authenticated, service_role;
grant execute on function act.approve(text, uuid, text) to authenticated;

-- ---------------------------------------------------------------- claim
create or replace function act.claim_execution(p_lane text, p_id uuid) returns act.proposed_actions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row act.proposed_actions%rowtype;
begin
  select a.* into v_row from act.proposed_actions a where a.id = p_id and a.lane_id = p_lane for update;
  if not found then
    raise exception 'act: not_found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'approved' then
    raise exception 'act: not_approved' using errcode = 'P0001';
  end if;
  if v_row.approved_hash is distinct from v_row.payload_sha256 then
    raise exception 'act: hash_mismatch' using errcode = 'P0001';
  end if;
  if v_row.expires_at <= pg_catalog.now() then
    raise exception 'act: expired' using errcode = 'P0001';
  end if;
  -- T-381 begin
  if act.is_monday_type(v_row.action_type) then
    -- The gates of spec 9.5 again, each with its own text; a monday.* action whose content was purged is never executed.
    if v_row.approved_by is distinct from v_row.proposer_user_id then
      raise exception 'act: not_found' using errcode = 'P0002';
    end if;
    if v_row.payload_purged_at is not null then
      raise exception 'act: hash_mismatch' using errcode = 'P0001';
    end if;
    if coalesce(act.lane_setting(p_lane, 'approvals_live'), 'false') <> 'true' then
      raise exception 'act: not_live' using errcode = 'P0001';
    end if;
    if not act.type_allowed(p_lane, v_row.action_type) then
      raise exception 'act: policy' using errcode = 'P0001';
    end if;
    if not exists (select 1 from core.lane_policies lp where lp.lane_id = p_lane and lp.store_outbound_drafts) then
      raise exception 'act: drafts' using errcode = 'P0001';
    end if;
    if not act.connection_ok(p_lane, v_row) then
      raise exception 'act: not_connected' using errcode = 'P0001';
    end if;
    if not act.monday_board_ok(p_lane, v_row.target ->> 'board_id') then
      raise exception 'act: board' using errcode = 'P0001';
    end if;
  end if;
  -- T-381 end
  if coalesce(act.lane_setting(p_lane, 'approvals_live'), 'false') <> 'true' then
    raise exception 'act: not_live' using errcode = 'P0001';
  end if;
  if not act.type_allowed(p_lane, v_row.action_type) then
    raise exception 'act: type_not_allowed' using errcode = 'P0001';
  end if;
  if not core.has_lane_role(v_row.approved_by, p_lane, act.write_roles(v_row.action_type)) then
    raise exception 'act: approver_revoked' using errcode = 'P0001';
  end if;
  if (act.is_email_type(v_row.action_type) or act.is_teams_type(v_row.action_type))
     and not exists (select 1 from core.connections c where c.id = v_row.connection_id and c.lane_id = p_lane and c.owner_user_id = v_row.approved_by) then
    raise exception 'act: approver_revoked' using errcode = 'P0001';
  end if;
  -- T-286: a Teams message is sent only while its text is still held (a purged action is never executed).
  if act.is_teams_type(v_row.action_type) and v_row.payload_purged_at is not null then
    raise exception 'act: hash_mismatch' using errcode = 'P0001';
  end if;
  if not act.connection_ok(p_lane, v_row) then
    raise exception 'act: connection_not_enabled' using errcode = 'P0001';
  end if;
  begin
    insert into act.execution_claims (action_id, lane_id, idempotency_key) values (v_row.id, p_lane, v_row.id);
  exception when unique_violation then
    raise exception 'act: already_claimed' using errcode = 'P0001';
  end;
  perform set_config('act.reason', 'execution claimed', true);
  update act.proposed_actions set status = 'executing', executing_at = pg_catalog.now() where id = v_row.id returning * into v_row;
  return v_row;
end;
$$;
comment on function act.claim_execution(text, uuid) is
  'approved -> executing with the single execution claim (service_role only). Re-checks hash, expiry, approvals_live, lane policy, approver role for the type, that an email or Teams action''s approver still owns the connection, and the connection; for monday.* also drafts, the board and that the content was not purged, each with its own text.';
revoke all on function act.claim_execution(text, uuid) from public, anon, authenticated, service_role;
grant execute on function act.claim_execution(text, uuid) to service_role;

-- ---------------------------------------------------------------- disconnect: the open Monday actions of a removed connection
-- As core.teams_actions_purge_connection: open actions (proposed, approved) were never claimed, so nothing was written: they become invalidated with their content purged (the guard). An action that is EXECUTING
-- may already have reached Monday, so it ends failed with `reconcile_connection_disconnected` (an UNKNOWN-outcome code; the person is told to check the board before doing it again). Lane-checked.
create or replace function core.monday_actions_purge_connection(p_lane text, p_connection uuid) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open integer;
  v_exec integer;
begin
  if p_lane is null or p_connection is null then
    raise exception 'monday actions purge: lane and connection are required' using errcode = '22004';
  end if;
  if not exists (select 1 from core.connections c where c.id = p_connection and c.lane_id = p_lane and c.provider = 'monday') then
    raise exception 'monday actions purge: no such Monday connection in this lane' using errcode = 'P0002';
  end if;
  perform set_config('act.reason', 'the Monday connection was disconnected', true);
  update act.proposed_actions set status = 'invalidated'
  where lane_id = p_lane and connection_id = p_connection and action_type like 'monday.%' and status in ('proposed', 'approved');
  get diagnostics v_open = row_count;
  with ended as (
    update act.proposed_actions set status = 'failed', failure_code = 'reconcile_connection_disconnected'
    where lane_id = p_lane and connection_id = p_connection and action_type like 'monday.%' and status = 'executing'
    returning id
  )
  update act.execution_claims c set outcome = case when c.outcome = 'sent' then 'sent' else 'outcome_unknown' end, finished_at = pg_catalog.now()
  from ended where c.action_id = ended.id and c.lane_id = p_lane;
  get diagnostics v_exec = row_count;
  return v_open + v_exec;
end;
$$;
comment on function core.monday_actions_purge_connection(text, uuid) is 'T-381: closes the open monday.* actions of a disconnected Monday connection of the lane (content purged); an executing one ends failed / reconcile_connection_disconnected (unknown outcome). service_role only, lane-checked.';
revoke all on function core.monday_actions_purge_connection(text, uuid) from public, anon, authenticated;
grant execute on function core.monday_actions_purge_connection(text, uuid) to service_role;

-- ---------------------------------------------------------------- the waiting count excludes Monday edits
-- A Monday edit is proposed and approved in one step and has no waiting card (as a Teams send). Invoker: RLS still decides what the caller sees.
create or replace function core.act_pending_count(p_lane text) returns integer
language sql stable security invoker set search_path = '' as $$
  select count(*)::integer from act.proposed_actions a where a.lane_id = p_lane and a.status = 'proposed' and a.expires_at > pg_catalog.now() and a.action_type not like 'teams.%' and a.action_type not like 'monday.%';
$$;
