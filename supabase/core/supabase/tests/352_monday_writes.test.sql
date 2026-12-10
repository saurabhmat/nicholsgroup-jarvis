-- T-381 (docs/specs/tasks-monday.md 9.1, 9.2, 9.4, 9.5, 13.4): Monday writes through approvals, database part (migration 20261218100000_monday_writes.sql).
-- Covered: the six types, the policy class and the provider; "only this changed" for act.connection_ok, act.approve, act.claim_execution and act.insert_proposal (the source without the
-- T-381 blocks has the md5 of the previous definition); every gate of spec 9.5 refused when off at PROPOSE, at APPROVE and at CLAIM, each with a positive control and its own text (not_owner,
-- not_live, policy, drafts, not_connected, shape, board); a non-owner cannot propose or approve; AAL1 refused; CROSS-LANE (another lane's connection, a board of another lane, another lane's
-- settings never allow a board here); a hidden board; a board not configured (discovery off) and discovery on with a folder; the shape of every type (each missing key, extra key, bad id,
-- leading zero, long name, control character, 21 values, over 16 KB); one action per client request id; the content purged at every terminal state with the ids kept; the step-up window
-- (default, a lane value, both clamps; Teams and email unchanged); the 1-hour expiry; the waiting count without monday.*; the disconnect purge; grants against the Teams twins; the audit rows
-- hold ids, type, hash and codes and never content. Synthetic data only: the seeded lanes PKG and APK stand for two companies, ids like 9000000001, example.test addresses.
begin;
select plan(256);
\ir helpers/lane_rls.psql

create function pg_temp.claims_amr(p_email text, p_aal text, p_at bigint) returns text language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', (select id from auth.users where email = p_email), 'role', 'authenticated', 'aal', p_aal,
                      'amr', case when p_at is null then '[]'::json else json_build_array(json_build_object('method', 'totp', 'timestamp', p_at)) end)::text, true);
$$;
create function pg_temp.now_s(p_ago integer default 0) returns bigint language sql as $$ select (extract(epoch from now()) - p_ago)::bigint; $$;
-- one lane_config version with one top-level key merged (the config table is versioned)
create function pg_temp.cfg(p_lane text, p_key text, p_val jsonb) returns void language sql as $$
  insert into core.lane_config (lane_id, version, config)
  select lane_id, version + 1, jsonb_set(config, array[p_key], coalesce(config -> p_key, '{}'::jsonb) || p_val)
  from core.lane_config where lane_id = p_lane order by version desc limit 1;
$$;
-- the whole `monday` section of a lane replaced: boards, enabled, hidden, discovery, folder
create function pg_temp.mcfg(p_lane text, p_boards text[], p_enabled boolean default true, p_hidden text[] default '{}', p_discovery boolean default false, p_folder text default null) returns void language sql as $$
  insert into core.lane_config (lane_id, version, config)
  select lane_id, version + 1, jsonb_set(config, '{monday}', jsonb_build_object('enabled', p_enabled, 'discovery', p_discovery, 'hidden_board_ids', to_jsonb(p_hidden),
    'dashboards', jsonb_build_array(jsonb_build_object('id', 'main', 'name', 'Main', 'folder_id', p_folder,
      'sections', jsonb_build_array(jsonb_build_object('title', 'Active', 'companies', jsonb_build_array(jsonb_build_object('name', 'Alpha Co',
        'boards', (select coalesce(jsonb_agg(jsonb_build_object('id', b, 'name', 'Board ' || b)), '[]'::jsonb) from unnest(p_boards) b)))))))))
  from core.lane_config where lane_id = p_lane order by version desc limit 1;
$$;
create temp table ids (k text primary key, id uuid);
grant all on ids to public;
create function pg_temp.hash(p_n text) returns text language sql as $$ select encode(sha256(convert_to('hash-' || p_n, 'utf8')), 'hex'); $$;
create function pg_temp.rid(p_n integer) returns text language sql as $$ select '5e11d0c0-0000-4000-8000-' || lpad(p_n::text, 12, '0'); $$;
create function pg_temp.cnt() returns integer language sql as $$ select count(*)::integer from act.proposed_actions where action_type like 'monday.%'; $$;

-- Targets and payloads of the six types (CANARY texts: they must never survive a terminal state)
create function pg_temp.tgt(p_type text, p_n integer, p_board text default '9000000001') returns jsonb language sql as $$
  select case p_type
    when 'monday.item.create' then jsonb_build_object('board_id', p_board, 'group_id', 'topics', 'client_request_id', pg_temp.rid(p_n))
    when 'monday.subitem.create' then jsonb_build_object('board_id', p_board, 'parent_item_id', '9000000101', 'client_request_id', pg_temp.rid(p_n))
    else jsonb_build_object('board_id', p_board, 'item_id', '9000000101', 'client_request_id', pg_temp.rid(p_n))
  end;
$$;
create function pg_temp.pl(p_type text) returns jsonb language sql as $$
  select case p_type
    when 'monday.item.update' then jsonb_build_object('values', jsonb_build_object('text_1', 'CANARY new value'), 'name', 'CANARY new name',
                                                      'before', jsonb_build_object('text_1', 'CANARY old value', 'name', 'CANARY old name'))
    when 'monday.item.move' then jsonb_build_object('group_id', 'done', 'before_group_id', 'topics')
    when 'monday.item.archive' then jsonb_build_object('column_id', 'status', 'label_index', 5, 'before_label_index', 1)
    when 'monday.item.create' then jsonb_build_object('name', 'CANARY new item')
    when 'monday.subitem.create' then jsonb_build_object('name', 'CANARY new subitem')
    when 'monday.comment.create' then jsonb_build_object('text', 'CANARY comment', 'footer', 'CANARY footer')
  end;
$$;

create function pg_temp.void(p text) returns void language plpgsql as $$ begin end $$;
-- Runs as the service role (the app's path); stores the id under p_k; returns 'ok' or '<sqlstate> <message>'.
create function pg_temp.tp(p_k text, p_type text, p_target jsonb, p_payload jsonb, p_email text default 'owner@example.test', p_kind text default 'user',
                           p_conn text default '00000000-0000-4000-8000-000000038101', p_lane text default 'PKG', p_hash text default null) returns text language plpgsql as $$
declare v uuid;
begin
  set local role service_role;
  v := act.propose(p_lane, p_type, p_conn::uuid, p_target, p_payload, 1, coalesce(p_hash, pg_temp.hash(p_k)), null, '[]', p_kind, pg_temp.uid(p_email), false);
  reset role;
  insert into ids values (p_k, v) on conflict (k) do update set id = excluded.id;
  return 'ok';
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;
-- the common case: a valid action of the type with request number p_n
create function pg_temp.mk(p_k text, p_type text, p_n integer) returns text language sql as $$
  select pg_temp.tp(p_k, p_type, pg_temp.tgt(p_type, p_n), pg_temp.pl(p_type));
$$;
-- approve as a person (core.act_approve): p_age seconds since the last TOTP code (null: no code at all)
create function pg_temp.ta(p_k text, p_email text default 'owner@example.test', p_aal text default 'aal2', p_age integer default 0, p_hash text default null, p_lane text default 'PKG') returns text language plpgsql as $$
declare v_hash text := coalesce(p_hash, (select payload_sha256 from act.proposed_actions where id = (select id from ids where k = p_k)));
begin
  perform pg_temp.claims_amr(p_email, p_aal, case when p_age is null then null else pg_temp.now_s(p_age) end);
  set local role authenticated;
  perform core.act_approve(p_lane, (select id from ids where k = p_k), v_hash);
  reset role;
  return 'ok';
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;
create function pg_temp.tc(p_k text, p_lane text default 'PKG') returns text language plpgsql as $$
begin
  set local role service_role;
  perform core.act_claim_execution(p_lane, (select id from ids where k = p_k));
  reset role;
  return 'ok';
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;
create function pg_temp.st(p_k text) returns text language sql as $$ select status from act.proposed_actions where id = (select id from ids where k = p_k); $$;
-- ends an action that is executing as verified (the writer's end), as the service role
create function pg_temp.done(p_k text) returns void language plpgsql as $$
begin
  set local role service_role;
  perform core.act_claim_sent('PKG', (select id from ids where k = p_k), 'synthetic-9000000999');
  perform core.act_mark_verified('PKG', (select id from ids where k = p_k), 'synthetic-9000000999', 'accepted');
  reset role;
end $$;
-- withdraws whatever is still proposed in PKG (the pending cap is 20)
create function pg_temp.tidy() returns void language sql as $$
  update act.proposed_actions set status = 'rejected' where lane_id = 'PKG' and status = 'proposed';
$$;
-- one gate off or on (the world is restored by the call with p_on = true)
create function pg_temp.gate(p_gate text, p_on boolean) returns void language plpgsql as $$
begin
  case p_gate
    when 'not_live' then perform pg_temp.cfg('PKG', 'approvals', jsonb_build_object('approvals_live', p_on));
    when 'policy' then update core.lane_policies set write_actions_allowed = case when p_on then array['monday', 'email_send', 'email_draft', 'teams_send', 'qbo_disconnect'] else array['email_send'] end where lane_id = 'PKG';
    when 'drafts' then update core.lane_policies set store_outbound_drafts = p_on where lane_id = 'PKG';
    when 'enabled' then perform pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], p_on);
    when 'status' then update core.connections set status = case when p_on then 'active' else 'reconnect_required' end where id = '00000000-0000-4000-8000-000000038101';
    when 'board' then perform pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, case when p_on then '{}'::text[] else array['9000000001'] end);
  end case;
end $$;
create function pg_temp.cmp_grants(p_a regprocedure, p_b regprocedure) returns boolean language sql as $$
  select (select (a.prosecdef, a.provolatile, a.proconfig, has_function_privilege('anon', a.oid, 'execute'), has_function_privilege('authenticated', a.oid, 'execute'), has_function_privilege('service_role', a.oid, 'execute'))
            is not distinct from (b.prosecdef, b.provolatile, b.proconfig, has_function_privilege('anon', b.oid, 'execute'), has_function_privilege('authenticated', b.oid, 'execute'), has_function_privilege('service_role', b.oid, 'execute'))
          from pg_proc a, pg_proc b where a.oid = p_a and b.oid = p_b);
$$;

-- ---------------------------------------------------------------- setup: two companies, a Monday connection each
update core.lanes set enabled = true where code = 'APK';
update core.lane_policies set store_outbound_drafts = true, write_actions_allowed = array['monday', 'email_send', 'email_draft', 'teams_send', 'qbo_disconnect'] where lane_id in ('PKG', 'APK');
select pg_temp.cfg(l, 'approvals', '{"approvals_live": true}') from unnest(array['PKG', 'APK']) l;
select pg_temp.cfg('PKG', 'teams', '{"enabled": true, "features": ["chat_read", "chat_send", "channels_read", "channels_send"]}');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003']);
select pg_temp.mcfg('APK', array['9000000501']);
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values
  ('00000000-0000-4000-8000-000000038101', 'PKG', 'monday', 'monday-user-1@example.test', 'active', '{}', null),
  ('00000000-0000-4000-8000-000000038102', 'APK', 'monday', 'monday-user-2@example.test', 'active', '{}', null),
  ('00000000-0000-4000-8000-000000038103', 'PKG', 'google', 'g-owner@example.test', 'active', '{"gmail_compose": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000038104', 'PKG', 'microsoft_teams', 'teams-owner@example.test', 'active', '{"teams_chat_send": true, "teams_channels_send": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000038105', 'PKG', 'monday', 'monday-user-3@example.test', 'active', '{}', null),
  ('00000000-0000-4000-8000-000000038106', 'PKG', 'monday', 'monday-user-4@example.test', 'active', '{}', null);

-- ---------------------------------------------------------------- types, class, provider, roles, expiry, grants
select is((select bool_and(act.is_monday_type(t) and act.is_allowed_type(t) and not act.is_denied_type(t)) from unnest(array['monday.item.update', 'monday.item.move', 'monday.item.archive', 'monday.item.create', 'monday.subitem.create', 'monday.comment.create']) t), true, 'the six Monday types are Monday types, allowed, and not in a denied class');
select is((select bool_or(act.is_monday_type(t) or act.is_allowed_type(t)) from unnest(array['monday.item.delete', 'monday.item.set_status', 'monday.board.create', 'monday.item', 'monday.', 'monday.item.update ', 'MONDAY.item.update']) t), false, 'no other monday.* name is a type (no delete, no status type, no board create, no case or space variants)');
select is((select act.is_monday_type(null) is not true and not act.is_monday_type('email.send')), true, 'null and email.send are not Monday types');
select is((select act.write_roles('monday.item.update') = array['owner'] and act.write_roles('monday.comment.create') = array['owner'] and act.write_roles('teams.chat.send') = array['owner', 'admin_technical'] and act.write_roles('email.send') = array['owner', 'admin_technical']), true, 'the Monday roles are the owner only; Teams and email roles are unchanged');
select is((select act.type_allowed('PKG', t) from unnest(array['monday.item.update', 'monday.item.move', 'monday.item.archive', 'monday.item.create', 'monday.subitem.create', 'monday.comment.create']) t group by 1), true, 'the class monday allows every Monday type');
update core.lane_policies set write_actions_allowed = array['email_send', 'email_draft', 'teams_send', 'qbo_disconnect', 'calendar', 'notion'] where lane_id = 'PKG';
select is((select not bool_or(act.type_allowed('PKG', t)) from unnest(array['monday.item.update', 'monday.item.move', 'monday.item.archive', 'monday.item.create', 'monday.subitem.create', 'monday.comment.create']) t), true, 'without the class monday no Monday type is allowed (every other class together enables none)');
update core.lane_policies set write_actions_allowed = array['monday'] where lane_id = 'PKG';
select is((select act.type_allowed('PKG', 'monday.item.update') and not act.type_allowed('PKG', 'email.send') and not act.type_allowed('PKG', 'email.save_draft') and not act.type_allowed('PKG', 'qbo.disconnect') and not act.type_allowed('PKG', 'teams.chat.send') and not act.type_allowed('PKG', 'teams.channel.post')), true, 'the class monday enables only Monday types (REGRESSION: email, QuickBooks and Teams classes are separate)');
update core.lane_policies set write_actions_allowed = array['monday', 'email_send', 'email_draft', 'teams_send', 'qbo_disconnect'] where lane_id = 'PKG';
select is((select act.type_allowed('PKG', 'email.send') and act.type_allowed('PKG', 'email.save_draft') and act.type_allowed('PKG', 'qbo.disconnect') and act.type_allowed('PKG', 'teams.chat.send') and act.type_allowed('PKG', 'teams.channel.reply')), true, 'REGRESSION: every earlier class still maps to its own types');
select lives_ok($$insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values ('00000000-0000-4000-8000-000000038199', 'APK', 'monday', 'monday-user-9@example.test', 'disconnected', '{}', null)$$, 'the provider monday is a connection provider (sanity for the provider check below)');
select is((select pg_get_constraintdef(oid) like '%''monday''%' and pg_get_constraintdef(oid) like '%''microsoft_teams''%' and pg_get_constraintdef(oid) like '%''quickbooks''%' from pg_constraint where conname = 'proposed_actions_provider_check'), true, 'the provider check on act.proposed_actions lists monday beside the earlier providers');
alter table act.proposed_actions disable trigger proposed_actions_guard;
select throws_ok($$insert into act.proposed_actions (lane_id, action_type, connection_id, provider, target, payload, payload_schema_version, payload_sha256, proposer_kind, expires_at)
  values ('APK', 'monday.item.move', '00000000-0000-4000-8000-000000038199', 'notion', '{}', '{}', 1, repeat('a', 64), 'user', now() + interval '1 hour')$$, '23514', null, 'the provider check refuses a provider outside the list (notion), the state-machine trigger set aside for this one statement');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is((select act.expiry_hours('PKG', 'monday.item.update') = 1 and act.expiry_hours('PKG', 'monday.comment.create') = 1 and act.expiry_hours('PKG', 'email.send') = 72 and act.expiry_hours('PKG', 'teams.chat.send') = 1 and act.expiry_hours('PKG', 'qbo.disconnect') = 72), true, 'a Monday action expires after 1 hour by default; email and QuickBooks keep 72 and Teams 1 (unchanged)');
select pg_temp.cfg('PKG', 'approvals', '{"expire_after_hours": {"monday.item.move": 5}}');
select is((select act.expiry_hours('PKG', 'monday.item.move') = 5 and act.expiry_hours('PKG', 'monday.item.update') = 1), true, 'a lane can set the expiry of one Monday type; the others keep the hour');
select pg_temp.cfg('PKG', 'approvals', '{"expire_after_hours": {}}');
select is((select pg_temp.cmp_grants('act.monday_connection_ok(text, uuid)', 'act.teams_connection_ok(text, uuid, text)') and pg_temp.cmp_grants('act.monday_shape_ok(text, jsonb, jsonb)', 'act.teams_shape_ok(text, jsonb, jsonb)') and pg_temp.cmp_grants('core.monday_actions_purge_connection(text, uuid)', 'core.teams_actions_purge_connection(text, uuid)')), true, 'grants: act.monday_connection_ok, act.monday_shape_ok and core.monday_actions_purge_connection have the Teams twin''s security mode, search_path, volatility and execute grants');
select is((select not has_function_privilege('authenticated', 'act.is_monday_type(text)', 'execute') and not has_function_privilege('anon', 'act.is_monday_type(text)', 'execute') and not has_function_privilege('authenticated', 'act.monday_board_ok(text, text)', 'execute') and not has_function_privilege('anon', 'act.monday_board_ok(text, text)', 'execute') and not has_function_privilege('authenticated', 'act.monday_payload_kept(jsonb)', 'execute') and not has_function_privilege('authenticated', 'act.monday_shape_ok(text, jsonb, jsonb)', 'execute')), true, 'grants: no Monday gate or helper is executable by authenticated or anon (they are reached through the definer functions; is_monday_type is not granted, unlike its Teams twin, because no policy uses it)');
select is((select has_function_privilege('service_role', 'core.monday_actions_purge_connection(text, uuid)', 'execute') and not has_function_privilege('authenticated', 'core.monday_actions_purge_connection(text, uuid)', 'execute') and not has_function_privilege('anon', 'core.monday_actions_purge_connection(text, uuid)', 'execute') and (select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'core.monday_actions_purge_connection(text, uuid)'::regprocedure)), true, 'the disconnect purge is a definer function with an empty search_path, executable by service_role only');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname like 'monday\_%' and n.nspname in ('act', 'core') and p.proname not in ('monday_calls_add', 'monday_calls_today') and (p.proconfig is distinct from array['search_path=""'])), 0, 'every new Monday function has an empty search_path');

-- ---------------------------------------------------------------- "only this changed": the source without the T-381 blocks is the previous definition, byte for byte
-- T-397 (changed on purpose): migration 20261219140000_signal_writes.sql re-created these four functions again with its additions between `-- T-397 begin` and `-- T-397 end` lines; they are removed together with the T-381 blocks, so the md5 below still names the Teams-era definition.
create function pg_temp.old_md5(p_proc regprocedure) returns text language sql as $$
  select md5(regexp_replace(prosrc, E'\n[ ]*-- T-(381|397) begin\n((?!-- T-(381|397) end)[\\s\\S])*-- T-(381|397) end(?=\n)', '', 'g')) from pg_proc where oid = p_proc;
$$;
select is(pg_temp.old_md5('act.connection_ok(text, act.proposed_actions)'), '3eced3372d1e04eea270c487e384d719', 'act.connection_ok: without the Monday branch the source is the previous definition (20261202100000_approvals_teams.sql:158), byte for byte');
select is(pg_temp.old_md5('act.approve(text, uuid, text)'), '5432080435ec70e5fa17a2409dca21fd', 'act.approve: without the Monday blocks the source is the previous definition (20261202100000_approvals_teams.sql:472), byte for byte');
select is(pg_temp.old_md5('act.claim_execution(text, uuid)'), '8843f28591c3a255ad80cedacada13a7', 'act.claim_execution: without the Monday block the source is the previous definition (20261202100000_approvals_teams.sql:611), byte for byte');
select is(pg_temp.old_md5('act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid)'), 'cabf9f63e066c5b112d233b9d7d23b33', 'act.insert_proposal: without the Monday blocks the source is the previous definition (20261213100000_forward_pending_check.sql:5), byte for byte');
select is((select count(*)::int from pg_proc where oid in ('act.connection_ok(text, act.proposed_actions)'::regprocedure, 'act.approve(text, uuid, text)'::regprocedure, 'act.claim_execution(text, uuid)'::regprocedure,
   'act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid)'::regprocedure) and prosrc like '%-- T-381 begin%'
   and (length(prosrc) - length(replace(prosrc, '-- T-381 begin', ''))) / length('-- T-381 begin') = (length(prosrc) - length(replace(prosrc, '-- T-381 end', ''))) / length('-- T-381 end')), 4, 'every T-381 begin line has its end line in the four functions');

-- ---------------------------------------------------------------- the shape table (act.monday_shape_ok, called directly)
create temp table cases (n serial primary key, label text, typ text, tgt jsonb, pl jsonb, want boolean);
grant all on cases to public;
-- valid bases: a case below changes one thing
insert into cases (label, typ, tgt, pl, want)
select 'valid ' || t, t, pg_temp.tgt(t, 1), pg_temp.pl(t), true from unnest(array['monday.item.update', 'monday.item.move', 'monday.item.archive', 'monday.item.create', 'monday.subitem.create', 'monday.comment.create']) t;
insert into cases (label, typ, tgt, pl, want) values
  ('update with values only', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"text_1": "x"}, "before": {"text_1": "y"}}', true),
  ('update with a rename only', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {}, "name": "New", "before": {"name": "Old"}}', true),
  ('update with nothing to change', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {}, "before": {}}', false),
  ('update where before lacks a column', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"text_1": "x", "text_2": "z"}, "before": {"text_1": "y"}}', false),
  ('update where before has an extra column', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"text_1": "x"}, "before": {"text_1": "y", "text_9": "z"}}', false),
  ('update where before holds a name that is not renamed', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"text_1": "x"}, "before": {"text_1": "y", "name": "Old"}}', false),
  ('update where values holds the column id name', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"name": "x"}, "before": {"name": "y"}}', false),
  ('update with a column id in capitals', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"Text_1": "x"}, "before": {"Text_1": "y"}}', false),
  ('update with a column id of 101 characters', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object(repeat('a', 101), 'x'), 'before', jsonb_build_object(repeat('a', 101), 'y')), false),
  ('update with a column id of 100 characters', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object(repeat('a', 100), 'x'), 'before', jsonb_build_object(repeat('a', 100), 'y')), true),
  ('update with a column id with a dash', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"text-1": "x"}, "before": {"text-1": "y"}}', false),
  ('update with values that is an array', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": [], "before": {}, "name": "N"}', false),
  ('update with a blank rename', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {}, "name": " ", "before": {"name": "Old"}}', false),
  ('update with a status object value', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), '{"values": {"status": {"index": 2}}, "before": {"status": {"index": 1}}}', true),
  ('update with 20 values', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), (select jsonb_build_object('values', jsonb_object_agg('c' || i, 'x'), 'before', jsonb_object_agg('c' || i, 'y')) from generate_series(1, 20) i), true),
  ('update with 21 values', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), (select jsonb_build_object('values', jsonb_object_agg('c' || i, 'x'), 'before', jsonb_object_agg('c' || i, 'y')) from generate_series(1, 21) i), false),
  ('update with values over 16 KB', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object('text_1', repeat('x', 17000)), 'before', jsonb_build_object('text_1', 'y')), false),
  ('update with values just under 16 KB', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object('text_1', repeat('x', 16000)), 'before', jsonb_build_object('text_1', 'y')), true),
  ('update with before over 16 KB', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object('text_1', 'x'), 'before', jsonb_build_object('text_1', repeat('y', 17000))), false),
  ('update with a name of 255 characters', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', repeat('n', 255), 'before', jsonb_build_object('name', 'Old')), true),
  ('update with a name of 256 characters', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', repeat('n', 256), 'before', jsonb_build_object('name', 'Old')), false),
  ('update with a name with a control character', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', 'a' || chr(7) || 'b', 'before', jsonb_build_object('name', 'Old')), false),
  ('update with a name with a newline', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', 'a' || E'\n' || 'b', 'before', jsonb_build_object('name', 'Old')), false),
  ('update with a name not trimmed (leading)', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', ' a', 'before', jsonb_build_object('name', 'Old')), false),
  ('update with a name not trimmed (trailing)', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', 'a ', 'before', jsonb_build_object('name', 'Old')), false),
  ('update with a name that is not NFC', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', 'e' || chr(769), 'before', jsonb_build_object('name', 'Old')), false),
  ('update with an NFC name with an emoji', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', 'Caf' || chr(233) || ' ' || chr(128512), 'before', jsonb_build_object('name', 'Old')), true),
  ('update with an empty name', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', '', 'before', jsonb_build_object('name', 'Old')), false),
  ('update with a name that is a number', 'monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', '{}'::jsonb, 'name', 5, 'before', jsonb_build_object('name', 'Old')), false),
  ('move to a group id with a dash and underscore', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), '{"group_id": "new_group-1", "before_group_id": "topics"}', true),
  ('move to a group id with a space', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), '{"group_id": "new group", "before_group_id": "topics"}', false),
  ('move to an empty group id', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), '{"group_id": "", "before_group_id": "topics"}', false),
  ('move to a group id of 101 characters', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), jsonb_build_object('group_id', repeat('g', 101), 'before_group_id', 'topics'), false),
  ('move to a group id of 100 characters', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), jsonb_build_object('group_id', repeat('g', 100), 'before_group_id', 'topics'), true),
  ('move from a group id with a dot', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), '{"group_id": "done", "before_group_id": "to.pics"}', false),
  ('move with a numeric group id', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), '{"group_id": 5, "before_group_id": "topics"}', false),
  ('archive with label 0', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": 0, "before_label_index": 0}', true),
  ('archive with a negative label', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": -1, "before_label_index": 1}', false),
  ('archive with a fractional label', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": 1.5, "before_label_index": 1}', false),
  ('archive with a label as text', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": "5", "before_label_index": 1}', false),
  ('archive with a null before label (an item whose Status is empty)', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": 5, "before_label_index": null}', true),
  ('archive with a string before label', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": 5, "before_label_index": "1"}', false),
  ('archive with a boolean before label', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": 5, "before_label_index": false}', false),
  ('archive with an object before label', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": 5, "before_label_index": {}}', false),
  ('archive with a null label_index (still a number only)', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": null, "before_label_index": 1}', false),
  ('archive without the before label key', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "status", "label_index": 5}', false),
  ('archive with a column id in capitals', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1), '{"column_id": "Status", "label_index": 5, "before_label_index": 1}', false),
  ('create with a name of 255 characters', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), jsonb_build_object('name', repeat('n', 255)), true),
  ('create with a name of 256 characters', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), jsonb_build_object('name', repeat('n', 256)), false),
  ('create with a control character', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), jsonb_build_object('name', 'a' || chr(0 + 27) || 'b'), false),
  ('create with a tab', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), jsonb_build_object('name', 'a' || E'\t' || 'b'), false),
  ('create with a DEL character', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), jsonb_build_object('name', 'a' || chr(127) || 'b'), false),
  ('create with a C1 control character', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), jsonb_build_object('name', 'a' || chr(133) || 'b'), false),
  ('create with a blank name', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), '{"name": "   "}', false),
  ('create with a non-NFC name', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), jsonb_build_object('name', 'a' || chr(769)), false),
  ('create with a group id that is bad', 'monday.item.create', jsonb_build_object('board_id', '9000000001', 'group_id', 'to pics', 'client_request_id', pg_temp.rid(1)), '{"name": "x"}', false),
  ('create with a null name', 'monday.item.create', pg_temp.tgt('monday.item.create', 1), '{"name": null}', false),
  ('subitem with a parent id with a leading zero', 'monday.subitem.create', jsonb_build_object('board_id', '9000000001', 'parent_item_id', '0123', 'client_request_id', pg_temp.rid(1)), '{"name": "x"}', false),
  ('subitem with a long name', 'monday.subitem.create', pg_temp.tgt('monday.subitem.create', 1), jsonb_build_object('name', repeat('n', 256)), false),
  ('comment of 10,000 characters', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', repeat('c', 10000), 'footer', 'f'), true),
  ('comment of 10,001 characters', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', repeat('c', 10001), 'footer', 'f'), false),
  ('comment with a newline and a tab', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'a' || E'\n' || 'b' || E'\t' || 'c', 'footer', 'f'), true),
  ('comment with a carriage return', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'a' || E'\r' || 'b', 'footer', 'f'), false),
  ('comment with a bell', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'a' || chr(7), 'footer', 'f'), false),
  ('comment that is blank', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', E' \n\t', 'footer', 'f'), false),
  ('comment that is not NFC', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'e' || chr(769), 'footer', 'f'), false),
  ('comment with an empty footer', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'c', 'footer', ''), false),
  ('comment with a footer of 300 characters', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'c', 'footer', repeat('f', 300)), true),
  ('comment with a footer of 301 characters', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'c', 'footer', repeat('f', 301)), false),
  ('comment with a footer with a newline', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', 'c', 'footer', 'a' || E'\n' || 'b'), false),
  ('comment with an HTML-looking text (plain text is kept as text)', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), jsonb_build_object('text', '<b>bold</b> & more', 'footer', 'f'), true),
  ('an unknown type', 'monday.item.delete', pg_temp.tgt('monday.item.move', 1), '{"group_id": "a", "before_group_id": "b"}', false),
  ('a null type', null, pg_temp.tgt('monday.item.move', 1), '{"group_id": "a", "before_group_id": "b"}', false),
  ('a Teams type', 'teams.chat.send', pg_temp.tgt('monday.item.move', 1), '{"group_id": "a", "before_group_id": "b"}', false),
  ('a target that is an array', 'monday.item.move', '[]', '{"group_id": "a", "before_group_id": "b"}', false),
  ('a payload that is an array', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), '[]', false),
  ('a null payload', 'monday.item.move', pg_temp.tgt('monday.item.move', 1), null, false),
  ('a null target', 'monday.item.move', null, '{"group_id": "a", "before_group_id": "b"}', false);
-- ids: board and item, each way to be wrong
insert into cases (label, typ, tgt, pl, want)
select 'board_id ' || label, 'monday.item.move', jsonb_build_object('board_id', v, 'item_id', '9000000101', 'client_request_id', pg_temp.rid(1)), pg_temp.pl('monday.item.move'), want
from (values ('with a leading zero', to_jsonb('0123'::text), false), ('empty', to_jsonb(''::text), false), ('of 21 digits', to_jsonb('123456789012345678901'::text), false), ('of 20 digits', to_jsonb('12345678901234567890'::text), true),
             ('of one digit', to_jsonb('1'::text), true), ('that is a JSON number', to_jsonb(9000000001), false), ('with a letter', to_jsonb('90000x0001'::text), false), ('with a space', to_jsonb(' 9000000001'::text), false),
             ('with a sign', to_jsonb('-9000000001'::text), false), ('that is null', 'null'::jsonb, false), ('with a trailing newline', to_jsonb('9000000001' || E'\n'), false), ('with an Arabic-Indic digit', to_jsonb('90000' || chr(1634) || '0001'), false)) as v(label, v, want);
insert into cases (label, typ, tgt, pl, want)
select 'item_id ' || label, 'monday.item.update', jsonb_build_object('board_id', '9000000001', 'item_id', v, 'client_request_id', pg_temp.rid(1)), pg_temp.pl('monday.item.update'), want
from (values ('with a leading zero', to_jsonb('00000000000000000001'::text), false), ('of 21 digits', to_jsonb('123456789012345678901'::text), false), ('that is an object', '{}'::jsonb, false), ('that is a number', to_jsonb(5), false)) as v(label, v, want);
-- the client request id: a lower-case UUID only
insert into cases (label, typ, tgt, pl, want)
select 'client_request_id ' || label, 'monday.item.move', jsonb_build_object('board_id', '9000000001', 'item_id', '9000000101', 'client_request_id', v), pg_temp.pl('monday.item.move'), want
from (values ('in capitals', to_jsonb(upper(pg_temp.rid(1))), false), ('not a UUID', to_jsonb('not-a-uuid'::text), false), ('empty', to_jsonb(''::text), false), ('a number', to_jsonb(1), false), ('a valid lower-case UUID', to_jsonb(pg_temp.rid(7)), true),
             ('with braces', to_jsonb('{' || pg_temp.rid(1) || '}'), false)) as v(label, v, want);
-- each key of each valid base removed (false), and one extra key (false)
insert into cases (label, typ, tgt, pl, want)
select 'target of ' || b.typ || ' without ' || k, b.typ, b.tgt - k, b.pl, false from cases b, jsonb_object_keys(b.tgt) k where b.label like 'valid %';
insert into cases (label, typ, tgt, pl, want)
select 'payload of ' || b.typ || ' without ' || k, b.typ, b.tgt, b.pl - k, false from cases b, jsonb_object_keys(b.pl) k where b.label like 'valid %';
insert into cases (label, typ, tgt, pl, want)
select 'target of ' || b.typ || ' with an extra key', b.typ, b.tgt || '{"extra": "x"}', b.pl, false from cases b where b.label like 'valid %';
insert into cases (label, typ, tgt, pl, want)
select 'payload of ' || b.typ || ' with an extra key', b.typ, b.tgt, b.pl || '{"extra": "x"}', false from cases b where b.label like 'valid %';
-- the type does not match the target of another type
insert into cases (label, typ, tgt, pl, want) values
  ('item.move with the target of item.create', 'monday.item.move', pg_temp.tgt('monday.item.create', 1), pg_temp.pl('monday.item.move'), false),
  ('item.create with the target of item.move', 'monday.item.create', pg_temp.tgt('monday.item.move', 1), pg_temp.pl('monday.item.create'), false),
  ('subitem.create with the target of item.update', 'monday.subitem.create', pg_temp.tgt('monday.item.update', 1), pg_temp.pl('monday.subitem.create'), false),
  ('comment.create with the payload of item.create', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 1), pg_temp.pl('monday.item.create'), false);
select is((select coalesce(array_agg(n || ': ' || label order by n), '{}') from cases where act.monday_shape_ok(typ, tgt, pl) is distinct from want), '{}'::text[], 'shape: every case of the table gets its expected answer (' || (select count(*) from cases)::text || ' cases: valid bases, each missing and extra key, ids, group and column ids, names, texts, footers, values, limits)');
select cmp_ok((select count(*)::int from cases), '>=', 140, 'the shape table is large (every key of every type removed, every id rule)');
select is((select count(*)::int from cases where want and label like 'valid %'), 6, 'one valid base per type');
select is((select bool_and(pg_catalog.pg_get_functiondef(p.oid) like '%immutable%' or pg_get_functiondef(p.oid) like '%IMMUTABLE%') from pg_proc p where p.oid in ('act.monday_shape_ok(text, jsonb, jsonb)'::regprocedure, 'act.is_monday_type(text)'::regprocedure, 'act.monday_payload_kept(jsonb)'::regprocedure)), true, 'the shape and kept-payload functions are immutable');

-- ---------------------------------------------------------------- the board check (act.monday_board_ok)
select is(act.monday_board_ok('PKG', '9000000001'), true, 'a board configured in this lane is allowed');
select is(act.monday_board_ok('PKG', '9000000999'), false, 'a board that is not configured is refused (discovery off)');
select is(act.monday_board_ok('PKG', '9000000501'), false, 'CROSS-LANE: a board configured in APK is refused in PKG');
select is(act.monday_board_ok('APK', '9000000501'), true, '...and is allowed in APK (positive control)');
select is(act.monday_board_ok('APK', '9000000001'), false, 'CROSS-LANE: a board configured in PKG is refused in APK');
select is((select act.monday_board_ok('PKG', b) from unnest(array['0123', '', 'x', '9000000001 ', '123456789012345678901']) b group by 1), false, 'a board id that is not digits without a leading zero (or has 21) is refused');
select is(act.monday_board_ok('PKG', null) is not true and act.monday_board_ok(null, '9000000001') is not true, true, 'null lane or board is refused');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, array['9000000001']);
select is(act.monday_board_ok('PKG', '9000000001'), false, 'a hidden board is refused even though it is configured');
select is(act.monday_board_ok('PKG', '9000000002'), true, '...another board of the lane still passes (positive control)');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003']);
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, '{}', true, null);
select is(act.monday_board_ok('PKG', '9000000999'), false, 'discovery on WITHOUT a dashboard folder_id does not allow an unknown board');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, '{}', true, '7000000001');
select is(act.monday_board_ok('PKG', '9000000999'), true, 'discovery on with a dashboard folder_id allows a board not yet configured (the writer makes the exact folder check)');
select is(act.monday_board_ok('PKG', '9000000501'), false, 'CROSS-LANE: discovery never allows a board that APK configures');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, array['9000000999'], true, '7000000001');
select is(act.monday_board_ok('PKG', '9000000999'), false, 'a hidden board is refused with discovery on');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, '{}', false, '7000000001');
select is(act.monday_board_ok('PKG', '9000000999'), false, 'a folder id with discovery OFF allows nothing');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003']);
select is(act.monday_board_ok('PKG', '9000000001'), true, 'the settings are restored (positive control)');
-- another company only hiding a board does not own it (the guard of T-377: hiding is not owning)
select pg_temp.mcfg('APK', array['9000000501'], true, array['9000000001']);
select is(act.monday_board_ok('PKG', '9000000001'), true, 'a board that APK only HIDES stays allowed in PKG (hiding is not owning)');
select is(act.monday_board_ok('APK', '9000000001'), false, '...and is not allowed in APK (hidden there, configured in PKG)');
select pg_temp.mcfg('APK', array['9000000501']);

-- ---------------------------------------------------------------- the connection (act.monday_connection_ok)
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038101'), true, 'an active Monday connection of a lane with monday.enabled is usable');
update core.connections set status = 'degraded' where id = '00000000-0000-4000-8000-000000038101';
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038101'), true, 'a degraded one is usable');
update core.connections set status = 'reconnect_required' where id = '00000000-0000-4000-8000-000000038101';
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038101'), false, 'a connection that needs a reconnect is not');
update core.connections set status = 'disconnected' where id = '00000000-0000-4000-8000-000000038101';
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038101'), false, 'a disconnected one is not');
update core.connections set status = 'active' where id = '00000000-0000-4000-8000-000000038101';
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], false);
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038101'), false, 'monday.enabled false in the lane''s CURRENT settings makes it unusable');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003']);
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038101'), true, '...and true again afterwards (the current version counts)');
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038103') or act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038104'), false, 'a Google or a Teams connection is not a Monday connection');
select is(act.monday_connection_ok('APK', '00000000-0000-4000-8000-000000038101'), false, 'CROSS-LANE: PKG''s connection named under APK is not usable');
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038102'), false, 'CROSS-LANE: APK''s connection named under PKG is not usable');
select is(act.monday_connection_ok('APK', '00000000-0000-4000-8000-000000038102'), true, '...and in its own lane it is (positive control)');
select pg_temp.cfg('PKG', 'monday', '{"enabled": "true"}');
select is(act.monday_connection_ok('PKG', '00000000-0000-4000-8000-000000038101'), false, 'monday.enabled as the string "true" is not the JSON boolean true: not usable (unlike approvals_live, F-10, only the boolean counts)');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003']);

-- ---------------------------------------------------------------- propose: the happy path, every refusal with its own text
select is((select pg_temp.mk('u1', 'monday.item.update', 1)), 'ok', 'the owner proposes an item update');
select is((select pg_temp.mk('m1', 'monday.item.move', 2)), 'ok', '...a move');
select is((select pg_temp.mk('a1', 'monday.item.archive', 3)), 'ok', '...an archive');
select is((select pg_temp.mk('c1', 'monday.item.create', 4)), 'ok', '...an item create');
select is((select pg_temp.mk('s1', 'monday.subitem.create', 5)), 'ok', '...a subitem create');
select is((select pg_temp.mk('k1', 'monday.comment.create', 6)), 'ok', '...a comment');
select is((select count(*)::int from act.proposed_actions where action_type like 'monday.%' and provider = 'monday' and status = 'proposed' and expires_at - created_at = interval '1 hour'), 6, 'six proposals stored, provider monday, each expiring after one hour');
select is((select payload -> 'values' ->> 'text_1' from act.proposed_actions where id = (select id from ids where k = 'u1')), 'CANARY new value', 'while the action is open the payload holds the exact content');
select pg_temp.tidy();
select is((select pg_temp.tp('n1', 'monday.item.update', pg_temp.tgt('monday.item.update', 10), pg_temp.pl('monday.item.update'), 'admin-technical@example.test')), '42501 act: not_owner', 'not_owner: an admin_technical cannot propose');
select is((select pg_temp.tp('n2', 'monday.item.update', pg_temp.tgt('monday.item.update', 11), pg_temp.pl('monday.item.update'), 'viewer@example.test')), '42501 act: not_owner', 'not_owner: a viewer cannot propose');
select is((select pg_temp.tp('n3', 'monday.item.update', pg_temp.tgt('monday.item.update', 12), pg_temp.pl('monday.item.update'), 'finance-operator@example.test')), '42501 act: not_owner', 'not_owner: a finance operator cannot propose');
select is((select pg_temp.tp('n4', 'monday.item.update', pg_temp.tgt('monday.item.update', 13), pg_temp.pl('monday.item.update'), 'owner@example.test', 'job')), '42501 act: not_owner', 'not_owner: a job cannot propose (only a person''s own edit)');
select is((select pg_temp.tp('n5', 'monday.item.update', pg_temp.tgt('monday.item.update', 14), pg_temp.pl('monday.item.update'), 'owner@example.test', 'assistant')), '42501 act: not_owner', 'not_owner: an assistant cannot propose');
select is((select pg_temp.tp('n6', 'monday.item.update', pg_temp.tgt('monday.item.update', 15), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038105')), 'ok', 'the owner proposes on a second Monday connection of the company (a Monday connection has no owner person, unlike mail and Teams: the company''s owner role is the gate)');
select is((select pg_temp.tp('n7', 'monday.item.update', pg_temp.tgt('monday.item.update', 16), pg_temp.pl('monday.item.update'), 'admin-technical@example.test', 'user', '00000000-0000-4000-8000-000000038105')), '42501 act: not_owner', 'not_owner: an admin_technical cannot propose on a second Monday connection either');
select is((select pg_temp.tp('n8', 'monday.item.update', pg_temp.tgt('monday.item.update', 17), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038101', 'APK')), '23503 act: the connection does not belong to this lane or is disconnected', 'CROSS-LANE: proposing under APK with PKG''s connection is refused');
select is((select pg_temp.tp('n9', 'monday.item.update', pg_temp.tgt('monday.item.update', 18), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038102', 'PKG')), '23503 act: the connection does not belong to this lane or is disconnected', 'CROSS-LANE: proposing under PKG with APK''s connection is refused');
select is((select pg_temp.tp('n10', 'monday.item.update', pg_temp.tgt('monday.item.update', 19, '9000000501'), pg_temp.pl('monday.item.update'))), 'P0001 act: board', 'CROSS-LANE: a board configured in APK is refused for PKG');
select is((select pg_temp.tp('n11', 'monday.item.update', pg_temp.tgt('monday.item.update', 20, '9000000501'), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038102', 'APK')), 'ok', '...and the same edit is accepted in APK with APK''s connection (positive control)');
select is((select pg_temp.tp('n12', 'monday.item.update', pg_temp.tgt('monday.item.update', 21, '9000000001'), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038102', 'APK')), 'P0001 act: board', 'CROSS-LANE: a board configured in PKG is refused for APK');
select is((select pg_temp.tp('n13', 'monday.item.update', pg_temp.tgt('monday.item.update', 22, '9000000999'), pg_temp.pl('monday.item.update'))), 'P0001 act: board', 'a board that is not configured is refused (discovery off)');
select is((select pg_temp.tp('n14', 'monday.item.update', pg_temp.tgt('monday.item.update', 23), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038103')), '23503 act: the connection does not belong to this lane and provider', 'a Google connection cannot carry a monday.* action');
select is((select pg_temp.tp('n15', 'monday.item.update', pg_temp.tgt('monday.item.update', 24), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038104')), '23503 act: the connection does not belong to this lane and provider', 'a Teams connection cannot carry a monday.* action');
select is((select pg_temp.tp('n16', 'email.send', jsonb_build_object('mailbox', 'g-owner@example.test'), jsonb_build_object('fromMailbox', 'g-owner@example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb, 'subject', 'S', 'bodyText', 'b'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038101')), '23503 act: the connection does not belong to this lane and provider', 'REGRESSION: an email action on a Monday connection is still refused');
select is((select pg_temp.tp('n17', 'monday.item.update', pg_temp.tgt('monday.item.update', 25), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-0000000fffff')), '23503 act: the connection does not belong to this lane or is disconnected', 'an unknown connection is refused');
select is((select pg_temp.tp('n18', 'monday.item.update', pg_temp.tgt('monday.item.update', 26), '{"values": {"text_1": "x"}}')), '22023 act: shape', 'shape: a payload without before is refused with the shape text');
select is((select pg_temp.tp('n19', 'monday.item.update', pg_temp.tgt('monday.item.update', 27) || '{"x": 1}', pg_temp.pl('monday.item.update'))), '22023 act: shape', 'shape: an extra target key is refused');
select is((select pg_temp.tp('n20', 'monday.item.update', pg_temp.tgt('monday.item.update', 28) || jsonb_build_object('board_id', '0123'), pg_temp.pl('monday.item.update'))), '22023 act: shape', 'shape: a board id with a leading zero is refused');
select is((select pg_temp.tp('n21', 'monday.item.update', pg_temp.tgt('monday.item.update', 29), jsonb_build_object('values', '{}'::jsonb, 'name', repeat('n', 256), 'before', '{"name": "Old"}'::jsonb))), '22023 act: shape', 'shape: a name of 256 characters is refused');
select is((select pg_temp.tp('n22', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 30), jsonb_build_object('text', 'a' || E'\r', 'footer', 'f'))), '22023 act: shape', 'shape: a carriage return in a comment is refused');
select is((select count(*)::int from act.proposed_actions where lane_id = 'PKG' and action_type like 'monday.%'), 7, 'nothing was stored for any refusal above (six proposals and n6 only)');
select is((select pg_temp.tp('sup', 'monday.item.update', pg_temp.tgt('monday.item.update', 32), pg_temp.pl('monday.item.update'))), 'ok', 'a proposal to edit...');
select throws_ok(format($$select act.supersede('PKG', %L, %L, %L, 1, %L, null, '[]', %L, false)$$, (select id from ids where k = 'sup'), pg_temp.tgt('monday.item.update', 33), pg_temp.pl('monday.item.update'), pg_temp.hash('sup2'), pg_temp.uid('owner@example.test')), '22023', 'act: not_supported', '...cannot be superseded: a Monday edit is never edited, a new save is a new action (its own text, not not_owner)');
select pg_temp.tidy();

-- the gates, at propose: each off in turn refused with its own text, then on again (positive control)
select pg_temp.gate('not_live', false);
select is((select pg_temp.mk('g1', 'monday.item.move', 40)), 'P0001 act: not_live', 'not_live: approvals_live false refuses at propose');
select pg_temp.gate('not_live', true);
select is((select pg_temp.mk('g1', 'monday.item.move', 40)), 'ok', '...and with it on the same action is accepted');
select pg_temp.gate('policy', false);
select is((select pg_temp.mk('g2', 'monday.item.move', 41)), 'P0001 act: policy', 'policy: the lane policy without the class monday refuses at propose');
select pg_temp.gate('policy', true);
select is((select pg_temp.mk('g2', 'monday.item.move', 41)), 'ok', '...with the class the same action is accepted');
select pg_temp.gate('drafts', false);
select is((select pg_temp.mk('g3', 'monday.item.move', 42)), 'P0001 act: drafts', 'drafts: store_outbound_drafts false refuses at propose (no content is stored)');
select pg_temp.gate('drafts', true);
select is((select pg_temp.mk('g3', 'monday.item.move', 42)), 'ok', '...with it on the same action is accepted');
select pg_temp.gate('enabled', false);
select is((select pg_temp.mk('g4', 'monday.item.move', 43)), 'P0001 act: not_connected', 'not_connected: monday.enabled false refuses at propose');
select pg_temp.gate('enabled', true);
select is((select pg_temp.mk('g4', 'monday.item.move', 43)), 'ok', '...with it on the same action is accepted');
select pg_temp.gate('status', false);
select is((select pg_temp.mk('g5', 'monday.item.move', 44)), 'P0001 act: not_connected', 'not_connected: a connection that needs a reconnect refuses at propose');
select pg_temp.gate('status', true);
select is((select pg_temp.mk('g5', 'monday.item.move', 44)), 'ok', '...with it active the same action is accepted');
select pg_temp.gate('board', false);
select is((select pg_temp.mk('g6', 'monday.item.move', 45)), 'P0001 act: board', 'board: a board hidden in the settings refuses at propose');
select pg_temp.gate('board', true);
select is((select pg_temp.mk('g6', 'monday.item.move', 45)), 'ok', '...with the board shown the same action is accepted');
select is((select count(*)::int from act.proposed_actions where lane_id = 'PKG' and action_type like 'monday.%' and status = 'proposed'), 6, 'six positive controls stored, nothing for the six refusals');
select pg_temp.tidy();

-- one action per client request id
select is((select pg_temp.mk('d1', 'monday.item.move', 50)), 'ok', 'duplicate: the first save');
select is((select pg_temp.mk('d1', 'monday.item.move', 50)), 'ok', 'duplicate: the same request id with the same content is accepted...');
select is((select count(*)::int from act.proposed_actions where target ->> 'client_request_id' = pg_temp.rid(50)), 1, '...and is still one action');
create function pg_temp.same_id() returns boolean language plpgsql as $$
declare v1 uuid; v2 uuid;
begin
  set local role service_role;
  v1 := act.propose('PKG', 'monday.item.move', '00000000-0000-4000-8000-000000038101', pg_temp.tgt('monday.item.move', 50), pg_temp.pl('monday.item.move'), 1, pg_temp.hash('d1'), null, '[]', 'user', pg_temp.uid('owner@example.test'), false);
  reset role;
  v2 := (select id from ids where k = 'd1');
  return v1 = v2;
end $$;
select is(pg_temp.same_id(), true, 'duplicate: the same id and the same hash returns the EXISTING action id');
select is((select pg_temp.tp('d2', 'monday.item.move', pg_temp.tgt('monday.item.move', 50), pg_temp.pl('monday.item.move'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038101', 'PKG', pg_temp.hash('other'))), '23505 act: client_request_id_reused', 'duplicate: the same id with another hash raises client_request_id_reused');
select is((select pg_temp.tp('d3', 'monday.item.update', pg_temp.tgt('monday.item.update', 50), pg_temp.pl('monday.item.update'))), '23505 act: client_request_id_reused', 'duplicate: the same id used for another type is refused too');
select is((select pg_temp.tp('d4', 'monday.item.move', pg_temp.tgt('monday.item.move', 50), pg_temp.pl('monday.item.move'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038105', 'PKG', pg_temp.hash('other'))), 'ok', 'the same id on ANOTHER connection is another action (positive control: the rule is per connection)');
select throws_ok($$insert into act.proposed_actions (lane_id, action_type, connection_id, provider, target, payload, payload_schema_version, payload_sha256, proposer_kind, proposer_user_id, expires_at)
  select 'PKG', 'monday.item.move', '00000000-0000-4000-8000-000000038101', 'monday', target, payload, 1, repeat('a', 64), 'user', proposer_user_id, now() + interval '1 hour' from act.proposed_actions where id = (select id from ids where k = 'd1')$$, '23505', null, 'the unique index itself refuses a second row with the same connection and request id');
select is((select count(*)::int from pg_indexes where indexname = 'proposed_actions_monday_request_uidx' and indexdef like '%monday.%'), 1, 'the unique index exists and is limited to monday.* rows');
select pg_temp.tidy();
-- once the first save is rejected, the same id still answers the same action (it is never a second write)
select is((select pg_temp.mk('d1', 'monday.item.move', 50)), 'ok', 'duplicate: the same save after the action ended still returns the same (ended) action');
select is((select count(*)::int from act.proposed_actions where target ->> 'client_request_id' = pg_temp.rid(50) and connection_id = '00000000-0000-4000-8000-000000038101'), 1, '...there is still exactly one');

-- the cap: 20 pending proposals per person; Monday has its own slots (does not fill the others, and the others do not fill Monday)
select pg_temp.tidy();
select is((select count(*)::int from generate_series(1, 20) i where pg_temp.mk('cap' || i, 'monday.item.move', 100 + i) = 'ok'), 20, 'twenty pending Monday proposals are accepted');
select is((select pg_temp.mk('cap21', 'monday.item.move', 121)), '54000 act: too many pending proposals in this lane', 'the twenty-first is refused');
select is((select pg_temp.tp('capq', 'email.send', jsonb_build_object('mailbox', 'g-owner@example.test'), jsonb_build_object('fromMailbox', 'g-owner@example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb, 'subject', 'S', 'bodyText', 'b'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038103')), 'ok', 'REGRESSION: email proposals are not blocked by a full set of Monday proposals');
select is((select pg_temp.tp('capt', 'teams.chat.send', jsonb_build_object('chat_id', '19:cap@thread.v2', 'client_request_id', pg_temp.rid(900)), jsonb_build_object('content_type', 'text', 'text', 'x'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038104')), 'ok', 'REGRESSION: Teams proposals are not blocked by a full set of Monday proposals');
select pg_temp.tidy();

-- ---------------------------------------------------------------- approve: owner only, AAL2, the step-up window, every gate again
select pg_temp.void(pg_temp.mk('p1', 'monday.item.update', 200));
select is(pg_temp.ta('p1', 'owner@example.test', 'aal1'), '42501 act: a signed-in session at aal2 is required', 'AAL1 cannot approve');
select is(pg_temp.ta('p1', 'viewer@example.test'), '42501 act: the owner role in this lane is required', 'not_owner: a viewer cannot approve');
select is(pg_temp.ta('p1', 'finance-operator@example.test'), '42501 act: the owner role in this lane is required', 'not_owner: a finance operator cannot approve');
select is(pg_temp.ta('p1', 'admin-technical@example.test'), 'P0002 act: not_found', 'not_owner: an admin_technical cannot approve a Monday action (the same not_found as an unknown id)');
select is(pg_temp.ta('p1', 'owner@example.test', 'aal2', 0, repeat('1', 64)), 'P0001 act: hash_mismatch', 'a hash the person did not see is refused');
select is(pg_temp.ta('p1', 'owner@example.test', 'aal2', 0, null, 'APK'), 'P0002 act: not_found', 'CROSS-LANE: approving a PKG action through lane APK finds nothing');
select is(pg_temp.ta('p1', 'owner@example.test', 'aal2', null), '42501 act: step_up_required', 'no TOTP code at all: step_up_required');
select is(pg_temp.ta('p1', 'owner@example.test', 'aal2', 1000), '42501 act: step_up_required', 'a code 1000 seconds old is refused by default (300 s)');
select is(pg_temp.ta('p1', 'owner@example.test', 'aal2', 250), 'ok', 'a code 250 seconds old is accepted by default (positive control)');
select is(pg_temp.st('p1'), 'approved', '...and the action is approved');
select is(pg_temp.ta('p1'), 'P0001 act: already_approved', 'a second approve is refused');
-- step-up windows: default, a lane value, both clamps; the others unchanged
create temp table seqn (n integer not null);
insert into seqn values (300);
grant all on seqn to public;
create function pg_temp.win(p_setting text, p_age integer) returns text language plpgsql as $$
declare r text;
begin
  if p_setting is null then perform pg_temp.cfg('PKG', 'approvals', '{"monday_step_up_max_age_s": null}'); else perform pg_temp.cfg('PKG', 'approvals', jsonb_build_object('monday_step_up_max_age_s', p_setting)); end if;
  update seqn set n = n + 1;
  perform pg_temp.mk('w', 'monday.item.move', (select n from seqn));
  r := pg_temp.ta('w', 'owner@example.test', 'aal2', p_age);
  perform pg_temp.tidy();
  return case when r = 'ok' then 'ok' else 'refused' end;
end $$;
select is(pg_temp.win(null, 299) || pg_temp.win(null, 301), 'okrefused', 'window: no setting is 300 seconds (299 passes, 301 does not)');
select is(pg_temp.win('3600', 3500) || pg_temp.win('3600', 3700), 'okrefused', 'window: a lane value of 3,600 is used (3,500 passes, 3,700 does not)');
select is(pg_temp.win('100', 299) || pg_temp.win('100', 301), 'okrefused', 'window: a lane value below 300 is raised to 300 (never below the default)');
select is(pg_temp.win('99999', 43100) || pg_temp.win('99999', 43300), 'okrefused', 'window: a lane value above 43,200 is capped at 43,200');
select is(pg_temp.win('43200', 43100) || pg_temp.win('43200', 43300), 'okrefused', 'window: exactly 43,200 is the cap (43,100 passes, 43,300 does not)');
select is(pg_temp.win('abc', 299) || pg_temp.win('abc', 301), 'okrefused', 'window: a setting that is not a number falls back to 300');
select is(pg_temp.win('3.5', 299) || pg_temp.win('3.5', 301), 'okrefused', 'window: a setting with a fraction falls back to 300');
select pg_temp.cfg('PKG', 'approvals', '{"monday_step_up_max_age_s": "3600"}');
-- email and Teams are unchanged by the Monday window
select pg_temp.void(pg_temp.tp('e1', 'email.send', jsonb_build_object('mailbox', 'g-owner@example.test'), jsonb_build_object('fromMailbox', 'g-owner@example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb, 'subject', 'S', 'bodyText', 'EMAIL CANARY'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038103'));
select is(pg_temp.ta('e1', 'owner@example.test', 'aal2', 1000), '42501 act: step_up_required', 'REGRESSION: with a Monday window of 3,600 an email action still needs a code within 300 seconds');
select pg_temp.void(pg_temp.tp('t1', 'teams.chat.send', jsonb_build_object('chat_id', '19:win@thread.v2', 'client_request_id', pg_temp.rid(901)), jsonb_build_object('content_type', 'text', 'text', 'x'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038104'));
select is(pg_temp.ta('t1', 'owner@example.test', 'aal2', 1000), '42501 act: step_up_required', 'REGRESSION: with a Monday window of 3,600 a Teams action still needs a code within 300 seconds');
select pg_temp.cfg('PKG', 'approvals', '{"monday_step_up_max_age_s": "300", "teams_step_up_max_age_s": "3600", "step_up_max_age_s": "900"}');
select pg_temp.void(pg_temp.mk('w2', 'monday.item.move', 400));
select is(pg_temp.ta('w2', 'owner@example.test', 'aal2', 400), '42501 act: step_up_required', 'with Teams and email windows widened a Monday action still follows its own setting (300)');
select is(pg_temp.ta('e1', 'owner@example.test', 'aal2', 800), 'ok', 'REGRESSION: an email action follows step_up_max_age_s (800 seconds is inside 900)');
select is(pg_temp.ta('t1', 'owner@example.test', 'aal2', 3000), 'ok', 'REGRESSION: a Teams action follows teams_step_up_max_age_s (3,000 seconds is inside 3,600)');
select pg_temp.cfg('PKG', 'approvals', '{"monday_step_up_max_age_s": "300", "teams_step_up_max_age_s": "300", "step_up_max_age_s": "300"}');
select pg_temp.tidy();

-- every gate again at approve and then at claim: one action goes through its life per gate
create function pg_temp.life(p_gate text, p_want text, p_n integer) returns text language plpgsql as $$
declare r1 text; r2 text; r3 text; r4 text; r5 text; k text := 'life_' || p_gate;
begin
  perform pg_temp.mk(k, 'monday.item.update', p_n);
  perform pg_temp.gate(p_gate, false);
  r1 := pg_temp.ta(k);
  perform pg_temp.gate(p_gate, true);
  r2 := pg_temp.ta(k);                       -- positive control: with the gate on again the approve passes
  perform pg_temp.gate(p_gate, false);
  r3 := pg_temp.tc(k);
  perform pg_temp.gate(p_gate, true);
  r4 := pg_temp.tc(k);                       -- positive control: the claim passes
  r5 := pg_temp.st(k);
  perform pg_temp.done(k);
  return r1 || '|' || r2 || '|' || r3 || '|' || r4 || '|' || r5;
end $$;
select is(pg_temp.life('not_live', 'x', 500), 'P0001 act: not_live|ok|P0001 act: not_live|ok|executing', 'not_live: refused at approve and at claim, each with its positive control');
select is(pg_temp.life('policy', 'x', 501), 'P0001 act: policy|ok|P0001 act: policy|ok|executing', 'policy: refused at approve and at claim, each with its positive control');
select is(pg_temp.life('drafts', 'x', 502), 'P0001 act: drafts|ok|P0001 act: drafts|ok|executing', 'drafts: refused at approve and at claim, each with its positive control');
select is(pg_temp.life('enabled', 'x', 503), 'P0001 act: not_connected|ok|P0001 act: not_connected|ok|executing', 'not_connected (monday.enabled): refused at approve and at claim, each with its positive control');
select is(pg_temp.life('status', 'x', 504), 'P0001 act: not_connected|ok|P0001 act: not_connected|ok|executing', 'not_connected (connection status): refused at approve and at claim, each with its positive control');
select is(pg_temp.life('board', 'x', 505), 'P0001 act: board|ok|P0001 act: board|ok|executing', 'board (hidden after the proposal): refused at approve and at claim, each with its positive control');
select pg_temp.void(pg_temp.mk('r1', 'monday.item.update', 510));
select pg_temp.void(pg_temp.ta('r1'));
select is((select pg_temp.tc('r1', 'APK')), 'P0002 act: not_found', 'CROSS-LANE: a claim through lane APK finds nothing');
update core.memberships set role = 'admin_technical' where lane_id = 'PKG' and user_id = pg_temp.uid('owner@example.test');
select is((select pg_temp.tc('r1')), 'P0001 act: approver_revoked', 'the approver who lost the owner role is refused at the claim');
update core.memberships set role = 'owner' where lane_id = 'PKG' and user_id = pg_temp.uid('owner@example.test');
select is((select pg_temp.tc('r1')), 'ok', '...and with the role back the claim passes (positive control)');
select is((select pg_temp.tc('r1')), 'P0001 act: not_approved', 'a second claim is refused (one execution)');
select pg_temp.done('r1');
-- a claim is refused when the content was purged (the guard allows a purge of an approved row; this is the defence in depth)
select pg_temp.void(pg_temp.mk('r2', 'monday.item.update', 511));
select pg_temp.void(pg_temp.ta('r2'));
update act.proposed_actions set payload = act.monday_payload_kept(payload), payload_purged_at = now() where id = (select id from ids where k = 'r2');
select is((select pg_temp.tc('r2')), 'P0001 act: hash_mismatch', 'a claim of an action whose content was purged is refused');
select is((select payload from act.proposed_actions where id = (select id from ids where k = 'r2')), '{}'::jsonb, '...and the purge left nothing of an update payload');
select pg_temp.void(pg_temp.mk('r3', 'monday.item.update', 512));
select is((select pg_temp.ta('r3', 'owner@example.test', 'aal2', 0, repeat('0', 64))), 'P0001 act: hash_mismatch', 'a purged or other-hash proposal is refused at approve (hash_mismatch)');
update act.proposed_actions set payload = act.monday_payload_kept(payload), payload_purged_at = now() where id = (select id from ids where k = 'r3');
select is((select pg_temp.ta('r3')), 'P0001 act: hash_mismatch', 'an action whose content was purged cannot be approved');
select pg_temp.tidy();
-- expiry
select pg_temp.void(pg_temp.mk('x1', 'monday.item.update', 520));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set expires_at = now() - interval '1 minute' where id = (select id from ids where k = 'x1');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is(pg_temp.ta('x1'), 'P0001 act: expired', 'an expired proposal cannot be approved');
select pg_temp.void(pg_temp.mk('x2', 'monday.item.update', 521));
select pg_temp.void(pg_temp.ta('x2'));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set expires_at = now() - interval '1 minute' where id = (select id from ids where k = 'x2');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is((select pg_temp.tc('x2')), 'P0001 act: expired', 'an action that expired after approval cannot be claimed');
select is((select core.act_expire_stale('PKG')) >= 2, true, 'act.expire_stale expires both');

-- ---------------------------------------------------------------- the content is purged at EVERY terminal state, the ids stay
create function pg_temp.kept(p_k text) returns text language sql as $$
  select status || ':' || (payload_purged_at is not null)::text || ':' || (payload::text not like '%CANARY%')::text || ':' || (rationale is null)::text || ':' || (source_refs = '[]'::jsonb)::text || ':' || payload::text
  from act.proposed_actions where id = (select id from ids where k = p_k);
$$;
-- rejected, for each type
select pg_temp.void(pg_temp.mk(t.k, t.ty, 600 + t.n)) from (values ('rj1', 'monday.item.update', 1), ('rj2', 'monday.item.move', 2), ('rj3', 'monday.item.archive', 3), ('rj4', 'monday.item.create', 4), ('rj5', 'monday.subitem.create', 5), ('rj6', 'monday.comment.create', 6)) t(k, ty, n);
select pg_temp.claims_amr('owner@example.test', 'aal2', pg_temp.now_s());
set local role authenticated;
select lives_ok(format($$select core.act_reject('PKG', %L, 'changed my mind')$$, (select id from ids where k = 'rj' || i)), 'the owner rejects ' || i::text) from generate_series(1, 6) i;
reset role;
select is(pg_temp.kept('rj1'), 'rejected:true:true:true:true:{}', 'rejected update: the values, the name and the before texts are gone, nothing is kept (it holds no ids)');
select is(pg_temp.kept('rj2'), 'rejected:true:true:true:true:{"group_id": "done", "before_group_id": "topics"}', 'rejected move: both group ids are kept');
select is(pg_temp.kept('rj3'), 'rejected:true:true:true:true:{"column_id": "status", "label_index": 5, "before_label_index": 1}', 'rejected archive: the column id and the label indexes are kept');
select is(pg_temp.kept('rj4'), 'rejected:true:true:true:true:{}', 'rejected item create: the name is gone');
select is(pg_temp.kept('rj5'), 'rejected:true:true:true:true:{}', 'rejected subitem create: the name is gone');
select is(pg_temp.kept('rj6'), 'rejected:true:true:true:true:{}', 'rejected comment: the text and the footer are gone');
select is((select count(*)::int from act.proposed_actions a where id in (select id from ids where k like 'rj%') and a.target ->> 'board_id' = '9000000001' and a.target ->> 'client_request_id' is not null and a.payload_sha256 ~ '^[0-9a-f]{64}$'), 6, 'the targets (board, item, request id) and the hashes of the rejected actions are intact');
-- verified, failed
select pg_temp.void(pg_temp.mk('vf1', 'monday.item.update', 610));
select pg_temp.void(pg_temp.mk('vf2', 'monday.item.move', 611));
select pg_temp.void(pg_temp.mk('vf3', 'monday.comment.create', 612));
select pg_temp.void(pg_temp.mk('vf4', 'monday.item.archive', 613));
select is(pg_temp.ta('vf1') || pg_temp.ta('vf2') || pg_temp.ta('vf3') || pg_temp.ta('vf4'), 'okokokok', 'four actions are approved');
select is(pg_temp.tc('vf1') || pg_temp.tc('vf2') || pg_temp.tc('vf3') || pg_temp.tc('vf4'), 'okokokok', '...and claimed');
select is(pg_temp.kept('vf1'), 'executing:false:false:true:true:' || (select payload::text from act.proposed_actions where id = (select id from ids where k = 'vf1')), 'while executing the writer still has the exact content (not purged yet)');
select pg_temp.done('vf1');
set local role service_role;
select lives_ok(format($$select core.act_mark_failed('PKG', %L, 'throttled', 'error')$$, (select id from ids where k = 'vf2')), 'a move fails with a code');
select lives_ok(format($$select core.act_mark_failed('PKG', %L, 'target_changed', 'error')$$, (select id from ids where k = 'vf3')), 'a comment fails with a code');
select lives_ok(format($$select core.act_mark_failed('PKG', %L, 'reconcile_outcome_unknown', 'outcome_unknown')$$, (select id from ids where k = 'vf4')), 'an archive ends with an unknown outcome');
reset role;
select is(pg_temp.kept('vf1'), 'verified:true:true:true:true:{}', 'verified update: nothing of the content is kept');
select is(pg_temp.kept('vf2'), 'failed:true:true:true:true:{"group_id": "done", "before_group_id": "topics"}', 'failed move: the group ids are kept');
select is(pg_temp.kept('vf3'), 'failed:true:true:true:true:{}', 'failed comment: the text and the footer are gone');
select is(pg_temp.kept('vf4'), 'failed:true:true:true:true:{"column_id": "status", "label_index": 5, "before_label_index": 1}', 'failed archive: the column id and the label indexes are kept');
-- expired (approved and never claimed; and proposed)
select pg_temp.void(pg_temp.mk('ex1', 'monday.item.update', 620));
select pg_temp.void(pg_temp.mk('ex2', 'monday.item.move', 621));
select pg_temp.void(pg_temp.ta('ex2'));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set expires_at = now() - interval '1 minute' where id in (select id from ids where k in ('ex1', 'ex2'));
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is((select core.act_expire_stale('PKG')) >= 2, true, 'the sweep expires a proposed and an approved action');
select is(pg_temp.kept('ex1'), 'expired:true:true:true:true:{}', 'expired (was proposed): the content is gone');
select is(pg_temp.kept('ex2'), 'expired:true:true:true:true:{"group_id": "done", "before_group_id": "topics"}', 'expired (was approved): the content is gone, the group ids are kept');
-- invalidated: by the disconnect purge (tested below); the guard itself is tried here too
select pg_temp.void(pg_temp.mk('iv1', 'monday.item.update', 630));
update act.proposed_actions set status = 'invalidated' where id = (select id from ids where k = 'iv1');
select is(pg_temp.kept('iv1'), 'invalidated:true:true:true:true:{}', 'invalidated: the content is gone');
select is((select count(*)::int from act.proposed_actions where action_type like 'monday.%' and status in ('verified', 'failed', 'rejected', 'expired', 'invalidated') and (payload_purged_at is null or payload::text like '%CANARY%')), 0, 'no terminal Monday action keeps content or lacks its purge time (every terminal state, every type seen)');
select throws_ok($$update act.proposed_actions set payload = '{"group_id": "x"}' where id = (select id from ids where k = 'rj2')$$, '42501', null, 'a terminal action''s payload cannot be written back with content');
select throws_ok($$update act.proposed_actions set payload = payload || '{"name": "x"}' where id = (select id from ids where k = 'ex2')$$, '42501', null, '...nor extended');
select pg_temp.void(pg_temp.mk('op1', 'monday.item.update', 640));
select pg_temp.void(pg_temp.mk('op2', 'monday.item.move', 641));
select throws_ok($$update act.proposed_actions set payload = payload || '{"values": {"text_1": "tampered"}}' where id = (select id from ids where k = 'op1')$$, '42501', 'act: the payload is immutable', 'an open action''s payload cannot be changed');
select throws_ok($$update act.proposed_actions set payload = '{}', payload_purged_at = now() where id = (select id from ids where k = 'op2')$$, '42501', 'act: the payload is immutable', 'a purge that removes more than the Monday kept-shape allows is refused (a forged "purge" cannot empty the kept ids of a move)');
select lives_ok($$update act.proposed_actions set payload = act.monday_payload_kept(payload), payload_purged_at = now() where id = (select id from ids where k = 'op2')$$, '...while the exact kept shape is the one purge the guard accepts');
select pg_temp.tidy();

-- ---------------------------------------------------------------- the disconnect purge
select pg_temp.void(pg_temp.tp('pc1', 'monday.item.move', pg_temp.tgt('monday.item.move', 700), pg_temp.pl('monday.item.move'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038106'));
select pg_temp.void(pg_temp.tp('pc2', 'monday.item.update', pg_temp.tgt('monday.item.update', 701), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038106'));
select pg_temp.void(pg_temp.tp('pc3', 'monday.comment.create', pg_temp.tgt('monday.comment.create', 702), pg_temp.pl('monday.comment.create'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038106'));
select pg_temp.void(pg_temp.tp('pc4', 'monday.item.move', pg_temp.tgt('monday.item.move', 703), pg_temp.pl('monday.item.move'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038106'));
select pg_temp.void(pg_temp.ta('pc2'));
select pg_temp.void(pg_temp.ta('pc3'));
select pg_temp.void(pg_temp.tc('pc3'));
select pg_temp.void(pg_temp.tp('pc5', 'monday.item.update', pg_temp.tgt('monday.item.update', 704), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038105'));
select pg_temp.void(pg_temp.tp('pc6', 'monday.item.update', pg_temp.tgt('monday.item.update', 705, '9000000501'), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038102', 'APK'));
set local role service_role;
select is((select core.monday_actions_purge_connection('PKG', '00000000-0000-4000-8000-000000038106')), 4, 'the disconnect purge closes the four open actions of the connection (two proposed, one approved, one executing)');
reset role;
select is((select status || ':' || coalesce(failure_code, '-') from act.proposed_actions where id = (select id from ids where k = 'pc1')), 'invalidated:-', 'a proposed action of a disconnected connection is invalidated (nothing was written, no failure code)');
select is((select status || ':' || coalesce(failure_code, '-') from act.proposed_actions where id = (select id from ids where k = 'pc2')), 'invalidated:-', 'an approved one that was never claimed is invalidated');
select is((select status || ':' || coalesce(failure_code, '-') from act.proposed_actions where id = (select id from ids where k = 'pc3')), 'failed:reconcile_connection_disconnected', 'an executing one ends failed / reconcile_connection_disconnected');
select is((select act.is_unknown_failure(failure_code) from act.proposed_actions where id = (select id from ids where k = 'pc3')), true, '...an UNKNOWN-outcome code (the person is told to check the board before doing it again)');
select is((select outcome from act.execution_claims where action_id = (select id from ids where k = 'pc3')), 'outcome_unknown', '...and its claim says the outcome is unknown');
select is((select count(*)::int from act.proposed_actions where id in (select id from ids where k in ('pc1', 'pc2', 'pc3', 'pc4')) and payload::text like '%CANARY%'), 0, 'the content of all four is purged');
select is((select status from act.proposed_actions where id = (select id from ids where k = 'pc5')), 'proposed', 'another Monday connection of the same lane is left alone');
select is((select status from act.proposed_actions where id = (select id from ids where k = 'pc6')), 'proposed', 'CROSS-LANE: a connection of another lane is left alone');
select throws_ok($$select core.monday_actions_purge_connection('APK', '00000000-0000-4000-8000-000000038106')$$, 'P0002', null, 'the purge is lane-checked: another lane''s name for the connection is refused');
select throws_ok($$select core.monday_actions_purge_connection('PKG', '00000000-0000-4000-8000-000000038103')$$, 'P0002', null, '...and a connection that is not a Monday connection is refused');
select throws_ok($$select core.monday_actions_purge_connection('PKG', null)$$, '22004', null, 'the purge needs a lane and a connection');
select is((select core.monday_actions_purge_connection('PKG', '00000000-0000-4000-8000-000000038106')), 0, 'a second purge closes nothing');
select pg_temp.tidy();
update act.proposed_actions set status = 'rejected' where lane_id = 'APK' and status = 'proposed';

-- ---------------------------------------------------------------- the waiting count
select pg_temp.void(pg_temp.mk('pn1', 'monday.item.move', 800));
create function pg_temp.pending_as_owner() returns integer language plpgsql as $$
declare v integer;
begin
  perform pg_temp.claims_amr('owner@example.test', 'aal2', pg_temp.now_s());
  set local role authenticated;
  v := core.act_pending_count('PKG');
  reset role;
  return v;
end $$;
select is(pg_temp.pending_as_owner(), 0, 'the waiting count (Home, the Approvals page) does not count a Monday action: it is approved at once and has no waiting card');
select pg_temp.void(pg_temp.tp('pn2', 'email.send', jsonb_build_object('mailbox', 'g-owner@example.test'), jsonb_build_object('fromMailbox', 'g-owner@example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb, 'subject', 'S', 'bodyText', 'b'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038103'));
select is(pg_temp.pending_as_owner(), 1, 'REGRESSION: an email draft still counts (positive control)');
select pg_temp.void(pg_temp.tp('pn3', 'teams.chat.send', jsonb_build_object('chat_id', '19:pn@thread.v2', 'client_request_id', pg_temp.rid(902)), jsonb_build_object('content_type', 'text', 'text', 'x'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038104'));
select is(pg_temp.pending_as_owner(), 1, 'REGRESSION: a Teams send is still not counted');
select pg_temp.tidy();

-- ---------------------------------------------------------------- who can read a Monday action (the existing policy: the approvals view, or the proposer with the lanes view)
select pg_temp.void(pg_temp.mk('rd1', 'monday.item.move', 810));
select pg_temp.mcfg('APK', array['9000000501']);
select pg_temp.claims_amr('owner@example.test', 'aal2', pg_temp.now_s());
set local role authenticated;
select is((select count(*)::int from act.proposed_actions where id = (select id from ids where k = 'rd1')), 1, 'the owner reads the Monday action (policy of the approvals view, unchanged)');
select is((select count(*)::int from act.proposed_actions where lane_id = 'APK' and action_type like 'monday.%' and status = 'proposed'), 0, 'APK holds no open Monday action here');
reset role;
select pg_temp.claims_amr('owner@example.test', 'aal1', pg_temp.now_s());
set local role authenticated;
select is((select count(*)::int from act.proposed_actions), 0, 'AAL1: nothing is readable');
reset role;
select pg_temp.claims_amr('viewer@example.test', 'aal2', pg_temp.now_s());
set local role authenticated;
select is((select count(*)::int from act.proposed_actions where action_type like 'monday.%'), 0, 'a viewer reads no Monday action');
reset role;
set local role anon;
select throws_ok($$select count(*) from act.proposed_actions$$, '42501', null, 'anon cannot read act.proposed_actions');
reset role;
select pg_temp.tidy();
-- anon and the signed-in role have no way in to the writers
set local role anon;
select throws_ok($$select core.act_approve('PKG', '00000000-0000-4000-8000-0000000000ee', repeat('a', 64))$$, '42501', null, 'anon cannot approve');
select throws_ok($$select core.act_claim_execution('PKG', '00000000-0000-4000-8000-0000000000ee')$$, '42501', null, 'anon cannot claim');
reset role;
select is((select not has_function_privilege('authenticated', 'act.propose(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean)', 'execute') and not has_function_privilege('authenticated', 'act.claim_execution(text, uuid)', 'execute') and not has_function_privilege('authenticated', 'act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid)', 'execute') and has_function_privilege('service_role', 'act.claim_execution(text, uuid)', 'execute') and has_function_privilege('authenticated', 'act.approve(text, uuid, text)', 'execute')), true, 'grants of the replaced functions are as before: only the person approves, only the service proposes and claims');

-- ---------------------------------------------------------------- security review fixes: a Monday edit is the proposer's own at every step
update core.memberships set role = 'owner', views = '{}' where lane_id = 'PKG' and user_id = pg_temp.uid('viewer@example.test'); -- a second owner of the same lane (restored below)
select pg_temp.void(pg_temp.mk('pr1', 'monday.item.move', 1000));
select is(pg_temp.ta('pr1', 'viewer@example.test'), 'P0002 act: not_found', 'M1: a second owner of the lane cannot approve another owner''s Monday edit (the refusal of an unknown id, nothing revealed)');
select is(pg_temp.st('pr1'), 'proposed', 'M1: ...and the action stays proposed');
select is(pg_temp.ta('pr1', 'viewer@example.test', 'aal2', 0, repeat('1', 64)), 'P0002 act: not_found', 'M1: ...even with a wrong hash it answers not_found (no row detail)');
select is(pg_temp.ta('pr1'), 'ok', 'M1: the proposer approves the same row (positive control)');
-- the claim: approve makes the state unreachable through the functions, so the row is put into it by the superuser (guard set aside for one statement)
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set approved_by = pg_temp.uid('viewer@example.test') where id = (select id from ids where k = 'pr1');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is((select pg_temp.tc('pr1')), 'P0002 act: not_found', 'M1: the claim refuses an action approved by someone other than its proposer (not_found)');
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set approved_by = proposer_user_id where id = (select id from ids where k = 'pr1');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is((select pg_temp.tc('pr1')), 'ok', 'M1: ...and claims once approver and proposer are the same person (positive control)');
select pg_temp.done('pr1');
-- reject is not changed: another owner may close an open Monday edit (it only purges it)
select pg_temp.void(pg_temp.mk('pr2', 'monday.item.move', 1001));
select pg_temp.claims_amr('viewer@example.test', 'aal2', pg_temp.now_s());
set local role authenticated;
select lives_ok(format($$select core.act_reject('PKG', %L, 'stuck edit')$$, (select id from ids where k = 'pr2')), 'reject is unchanged: another owner can close a stuck Monday edit');
reset role;
select is(pg_temp.st('pr2'), 'rejected', '...and it is rejected with its content purged');
-- the request id belongs to its proposer
select pg_temp.void(pg_temp.mk('rq1', 'monday.item.move', 1002));
select is((select pg_temp.tp('rq2', 'monday.item.move', pg_temp.tgt('monday.item.move', 1002), pg_temp.pl('monday.item.move'), 'viewer@example.test', 'user', '00000000-0000-4000-8000-000000038101', 'PKG', pg_temp.hash('rq1'))), '23505 act: client_request_id_reused', 'LOW3: another owner sending the same request id with the same hash gets client_request_id_reused (not the first action, not a raw unique violation)');
select is((select count(*)::int from act.proposed_actions where target ->> 'client_request_id' = pg_temp.rid(1002) and connection_id = '00000000-0000-4000-8000-000000038101'), 1, 'LOW3: ...and no second row exists');
select is((select pg_temp.tp('rq3', 'monday.item.move', pg_temp.tgt('monday.item.move', 1002), pg_temp.pl('monday.item.move'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038101', 'PKG', pg_temp.hash('rq1'))), 'ok', 'LOW3: the proposer repeating it is accepted...');
select is((select id from ids where k = 'rq3'), (select id from ids where k = 'rq1'), '...and gets the same action id');
update core.memberships set role = 'viewer', views = '{finance}' where lane_id = 'PKG' and user_id = pg_temp.uid('viewer@example.test');
select pg_temp.tidy();
-- hidden_board_ids: a number hides the board too
select pg_temp.cfg('PKG', 'monday', '{"hidden_board_ids": [9000000001]}');
select is(act.monday_board_ok('PKG', '9000000001'), false, 'LOW1: a NUMBER in hidden_board_ids hides the board');
select pg_temp.cfg('PKG', 'monday', '{"hidden_board_ids": ["9000000001"]}');
select is(act.monday_board_ok('PKG', '9000000001'), false, 'LOW1: a string in hidden_board_ids hides the board');
select is(act.monday_board_ok('PKG', '9000000002'), true, 'LOW1: ...another board stays allowed (positive control)');
-- discovery only as the JSON boolean true
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, '{}', false, '7000000001');
select pg_temp.cfg('PKG', 'monday', '{"discovery": "true"}');
select is(act.monday_board_ok('PKG', '9000000999'), false, 'LOW2: discovery as the string "true" with a folder does not accept an unconfigured board');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003'], true, '{}', true, '7000000001');
select is(act.monday_board_ok('PKG', '9000000999'), true, 'LOW2: the JSON boolean true does (positive control)');
select pg_temp.mcfg('PKG', array['9000000001', '9000000002', '9000000003']);

-- ---------------------------------------------------------------- code review fixes
-- one gate order (not_owner, shape, not_live, policy, drafts, not_connected, board): with two gates off the EARLIER one is raised, at propose, approve and claim
create function pg_temp.two(p_g1 text, p_g2 text, p_n integer) returns text language plpgsql as $$
declare r1 text; r2 text; r3 text; k text := 'two_' || p_g1 || '_' || p_g2;
begin
  perform pg_temp.mk(k || 'a', 'monday.item.update', p_n);       -- proposed while everything is on
  perform pg_temp.mk(k || 'b', 'monday.item.update', p_n + 1);
  perform pg_temp.ta(k || 'b');                                    -- approved while everything is on
  perform pg_temp.gate(p_g1, false);
  perform pg_temp.gate(p_g2, false);
  r1 := pg_temp.mk(k || 'c', 'monday.item.update', p_n + 2);
  r2 := pg_temp.ta(k || 'a');
  r3 := pg_temp.tc(k || 'b');
  perform pg_temp.gate(p_g1, true);
  perform pg_temp.gate(p_g2, true);
  perform pg_temp.tidy();
  return r1 || '|' || r2 || '|' || r3;
end $$;
select is(pg_temp.two('board', 'not_live', 1100), 'P0001 act: not_live|P0001 act: not_live|P0001 act: not_live', 'gate order: a hidden board together with approvals_live off raises not_live at propose, approve and claim');
select is(pg_temp.two('board', 'status', 1110), 'P0001 act: not_connected|P0001 act: not_connected|P0001 act: not_connected', 'gate order: a hidden board together with a connection in reconnect_required raises not_connected at propose, approve and claim');
select is(pg_temp.two('board', 'policy', 1120), 'P0001 act: policy|P0001 act: policy|P0001 act: policy', 'gate order: a hidden board together with the class monday removed raises policy at all three');
select is(pg_temp.two('drafts', 'status', 1130), 'P0001 act: drafts|P0001 act: drafts|P0001 act: drafts', 'gate order: drafts off together with a connection in reconnect_required raises drafts at all three');
select is((select pg_temp.mk('lastok', 'monday.item.update', 1140)), 'ok', 'gate order: with every gate restored a proposal is accepted again (positive control)');
-- a null proposer kind is the fixed refusal, not a raw not-null violation
select is((select pg_temp.tp('nk', 'monday.item.move', pg_temp.tgt('monday.item.move', 1150), pg_temp.pl('monday.item.move'), 'owner@example.test', null)), '42501 act: not_owner', 'a null proposer kind gets act: not_owner (not a raw 23502)');
-- the same request id answers the same action only for the same hash, type AND target
select pg_temp.void(pg_temp.mk('ty1', 'monday.item.move', 1160));
select is((select pg_temp.tp('ty2', 'monday.item.update', pg_temp.tgt('monday.item.update', 1160), pg_temp.pl('monday.item.update'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038101', 'PKG', pg_temp.hash('ty1'))), '23505 act: client_request_id_reused', 'request id: the same hash value with another type is client_request_id_reused');
select is((select pg_temp.tp('ty3', 'monday.item.move', pg_temp.tgt('monday.item.move', 1160, '9000000002'), pg_temp.pl('monday.item.move'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038101', 'PKG', pg_temp.hash('ty1'))), '23505 act: client_request_id_reused', 'request id: the same hash value with another target (board) is client_request_id_reused');
select is((select pg_temp.tp('ty4', 'monday.item.move', pg_temp.tgt('monday.item.move', 1160), pg_temp.pl('monday.item.move'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000038101', 'PKG', pg_temp.hash('ty1'))), 'ok', 'request id: the same hash, type and target returns the existing action (positive control)');
-- the 16 KB limit counts bytes: 8,000 two-byte characters pass, 9,000 do not
select is(act.monday_shape_ok('monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object('text_1', repeat(chr(233), 9000)), 'before', jsonb_build_object('text_1', 'y'))), false, 'values of 9,000 two-byte characters (about 18 KB, fewer than 16,384 characters) are refused');
select is(act.monday_shape_ok('monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object('text_1', repeat(chr(233), 8000)), 'before', jsonb_build_object('text_1', 'y'))), true, '...and 8,000 two-byte characters (about 16 KB) pass (positive control)');
select is(act.monday_shape_ok('monday.item.update', pg_temp.tgt('monday.item.update', 1), jsonb_build_object('values', jsonb_build_object('text_1', 'x'), 'before', jsonb_build_object('text_1', repeat(chr(233), 9000)))), false, 'before of 9,000 two-byte characters is refused too');
-- the step-up window setting as a JSON NUMBER (the form production settings use)
select pg_temp.cfg('PKG', 'approvals', '{"monday_step_up_max_age_s": 3600}');
select pg_temp.void(pg_temp.mk('jn1', 'monday.item.move', 1170));
select pg_temp.void(pg_temp.mk('jn2', 'monday.item.move', 1171));
select is(pg_temp.ta('jn1', 'owner@example.test', 'aal2', 3500), 'ok', 'window as a JSON number 3600: a code 3,500 seconds old passes');
select is(pg_temp.ta('jn2', 'owner@example.test', 'aal2', 3700), '42501 act: step_up_required', '...3,700 seconds old does not');
select pg_temp.cfg('PKG', 'approvals', '{"monday_step_up_max_age_s": 100000}');
select pg_temp.void(pg_temp.mk('jn3', 'monday.item.move', 1172));
select is(pg_temp.ta('jn3', 'owner@example.test', 'aal2', 43300), '42501 act: step_up_required', 'window as a JSON number above the cap is capped at 43,200');
select pg_temp.cfg('PKG', 'approvals', '{"monday_step_up_max_age_s": 300}');
select pg_temp.tidy();

-- an item whose Status is empty: before_label_index JSON null, through the real functions, and kept as null at a terminal state
select is((select pg_temp.tp('nl1', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1200), '{"column_id": "status", "label_index": 5, "before_label_index": null}')), 'ok', 'archive: before_label_index JSON null is accepted by propose');
select is((select pg_temp.tp('nl2', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1201), '{"column_id": "status", "label_index": 5, "before_label_index": "1"}')), '22023 act: shape', 'archive: a string before_label_index is refused with shape');
select is((select pg_temp.tp('nl3', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1202), '{"column_id": "status", "label_index": 5, "before_label_index": true}')), '22023 act: shape', 'archive: a boolean is refused with shape');
select is((select pg_temp.tp('nl4', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1203), '{"column_id": "status", "label_index": 5, "before_label_index": {"a": 1}}')), '22023 act: shape', 'archive: an object is refused with shape');
select is((select pg_temp.tp('nl5', 'monday.item.archive', pg_temp.tgt('monday.item.archive', 1204), '{"column_id": "status", "label_index": 5}')), '22023 act: shape', 'archive: a missing before_label_index key is refused with shape');
select is(pg_temp.ta('nl1') || '|' || pg_temp.tc('nl1'), 'ok|ok', 'archive with a null before label can be approved and claimed');
select pg_temp.done('nl1');
select is(pg_temp.kept('nl1'), 'verified:true:true:true:true:{"column_id": "status", "label_index": 5, "before_label_index": null}', 'after the terminal state the kept payload still holds before_label_index null');
select pg_temp.tidy();

-- ---------------------------------------------------------------- the audit rows hold ids, type, hash and codes, never content
select is((select count(*)::int from act.status_history h where h.action_id in (select id from act.proposed_actions where action_type like 'monday.%') and h::text like '%CANARY%'), 0, 'no status history row of a Monday action holds content');
select is((select count(*)::int from act.execution_claims c where c.action_id in (select id from act.proposed_actions where action_type like 'monday.%') and c::text like '%CANARY%'), 0, 'no execution claim of a Monday action holds content');
select is((select count(*)::int from act.proposed_actions a where action_type like 'monday.%' and (a.result::text like '%CANARY%' or a.target::text like '%CANARY%' or a.failure_code like '%CANARY%')), 0, 'no result, target or failure code of a Monday action holds content');
select is((select count(*)::int from act.status_history h where h.action_id = (select id from ids where k = 'vf2') and h.to_status in ('proposed', 'approved', 'executing', 'failed')), 4, 'the history of one action shows each step (proposed, approved, executing, failed)');
select is((select failure_code from act.proposed_actions where id = (select id from ids where k = 'vf2')), 'throttled', 'the failure is a code, not text');

select * from finish();
rollback;
