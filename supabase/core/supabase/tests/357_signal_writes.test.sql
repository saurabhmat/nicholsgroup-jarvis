-- T-397 (docs/specs/signal.md 10.1, 10.2, 10.4, 10.6): Signal sending through approvals, database part (migration 20261219140000_signal_writes.sql).
-- Covered: the type, the policy class, the provider and the roles; "only this changed" for act.connection_ok, act.insert_proposal, act.approve, act.reject and act.claim_execution (the source without the
-- T-397 blocks has the md5 of the previous definition); every gate refused when off at PROPOSE, at APPROVE and at CLAIM, each with a positive control and its own text (not_owner, shape, conversation,
-- not_live, policy, drafts, messenger_text, not_connected) and the gate order; a member who is not the connection's owner (another member, a viewer, the company's owner, an admin_technical) cannot
-- propose, approve, reject or claim, and cannot SEE the action, its history or its claim; AAL1 and anon; CROSS-COMPANY (another company's connection, conversation and action); the shape table; one action per
-- client request id; the text purged at every terminal state and on supersede with the ids kept; the Signal step-up window (default, a company value, both clamps; one unchanged case each for email, Teams and
-- Monday); the 1-hour expiry; the waiting count; comms.signal_record_sent for each result row of spec 10.4, twice, and refused for another company; core.signal_action_recipient; the disconnect purge; grants
-- against their twins; the audit rows hold ids, type, hash and codes, never text. Synthetic data only: companies AA and BB, example.test addresses, made-up ids.
begin;
select plan(1);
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
-- one lane_config version with a top-level key REPLACED
create function pg_temp.cfg_set(p_lane text, p_key text, p_val jsonb) returns void language sql as $$
  insert into core.lane_config (lane_id, version, config)
  select lane_id, version + 1, jsonb_set(config, array[p_key], p_val)
  from core.lane_config where lane_id = p_lane order by version desc limit 1;
$$;
create temp table ids (k text primary key, id uuid);
grant all on ids to public;
create function pg_temp.hash(p_n text) returns text language sql as $$ select encode(sha256(convert_to('hash-' || p_n, 'utf8')), 'hex'); $$;
create function pg_temp.rid(p_n integer) returns text language sql as $$ select '5e11d0c0-0000-4000-8000-' || lpad(p_n::text, 12, '0'); $$;
create function pg_temp.void(p text) returns void language plpgsql as $$ begin end $$;
create function pg_temp.cnt() returns integer language sql as $$ select count(*)::integer from act.proposed_actions where action_type like 'signal.%'; $$;

-- ---------------------------------------------------------------- setup: companies AA and BB
insert into core.lanes (code, name, data_plane, enabled) values ('AA', 'Alpha Test', 'core', true), ('BB', 'Beta Test', 'core', true);
insert into core.lane_policies (lane_id, store_outbound_drafts, store_messenger_text, write_actions_allowed) values
  ('AA', true, true, array['signal_send', 'email_send', 'email_draft', 'teams_send', 'monday', 'qbo_disconnect']),
  ('BB', true, true, array['signal_send']);
insert into core.lane_config (lane_id, version, config) values
  ('AA', 1, '{"approvals": {"approvals_live": true}, "signal": {"enabled": true, "features": ["read", "send"], "max_accounts_per_person": 2, "bridge": {"id": "bridge-1", "url": "https://bridge.example.test"}},
              "teams": {"enabled": true, "features": ["chat_read", "chat_send", "channels_read", "channels_send"]},
              "monday": {"enabled": true, "dashboards": [{"id": "main", "name": "Main", "sections": [{"title": "Active", "companies": [{"name": "Alpha Co", "boards": [{"id": "9000000001", "name": "Board 1"}]}]}]}]}}'),
  ('BB', 1, '{"approvals": {"approvals_live": true}, "signal": {"enabled": true, "features": ["read", "send"], "bridge": {"id": "bridge-2", "url": "https://bridge2.example.test"}}}');
insert into core.memberships (lane_id, user_id, role, views) values
  ('AA', pg_temp.uid('owner@example.test'), 'owner', '{}'), ('AA', pg_temp.uid('admin-technical@example.test'), 'admin_technical', '{}'), ('AA', pg_temp.uid('viewer@example.test'), 'viewer', '{}'),
  ('BB', pg_temp.uid('finance-operator@example.test'), 'owner', '{}');
-- S1 owner / AA, S2 viewer / AA, S3 admin_technical / AA, S4 BB owner / BB, S5 a second AA connection of the owner (the company allows 2 per person)
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values
  ('00000000-0000-4000-8000-000000039701', 'AA', 'signal', '77777777-7777-4777-8777-777777777701', 'active', '{"signal_read": true, "signal_send": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000039702', 'AA', 'signal', '77777777-7777-4777-8777-777777777702', 'active', '{"signal_read": true, "signal_send": true}', pg_temp.uid('viewer@example.test')),
  ('00000000-0000-4000-8000-000000039703', 'AA', 'signal', '77777777-7777-4777-8777-777777777703', 'active', '{"signal_read": true, "signal_send": true}', pg_temp.uid('admin-technical@example.test')),
  ('00000000-0000-4000-8000-000000039704', 'BB', 'signal', '77777777-7777-4777-8777-777777777704', 'active', '{"signal_read": true, "signal_send": true}', pg_temp.uid('finance-operator@example.test')),
  ('00000000-0000-4000-8000-000000039705', 'AA', 'signal', '77777777-7777-4777-8777-777777777705', 'active', '{"signal_read": true, "signal_send": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000039706', 'AA', 'google', 'sg-owner@g.example.test', 'active', '{"gmail_compose": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000039707', 'AA', 'microsoft_teams', 'sg-owner@teams.example.test', 'active', '{"teams_chat_send": true, "teams_channels_send": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000039708', 'AA', 'monday', 'sg-monday-user@example.test', 'active', '{}', null);
insert into comms.signal_conversations (id, lane_id, connection_id, kind, peer_ref, title) values
  ('00000000-0000-4000-8000-000000039751', 'AA', '00000000-0000-4000-8000-000000039701', 'direct', '88888888-8888-4888-8888-888888888801', 'Synthetic Friend'),
  ('00000000-0000-4000-8000-000000039752', 'AA', '00000000-0000-4000-8000-000000039702', 'direct', '88888888-8888-4888-8888-888888888802', 'Viewer Friend'),
  ('00000000-0000-4000-8000-000000039753', 'AA', '00000000-0000-4000-8000-000000039703', 'direct', '88888888-8888-4888-8888-888888888803', 'Admin Friend'),
  ('00000000-0000-4000-8000-000000039754', 'BB', '00000000-0000-4000-8000-000000039704', 'direct', '88888888-8888-4888-8888-888888888804', 'Beta Friend'),
  ('00000000-0000-4000-8000-000000039755', 'AA', '00000000-0000-4000-8000-000000039705', 'direct', '88888888-8888-4888-8888-888888888805', 'Second Account Friend'),
  ('00000000-0000-4000-8000-000000039756', 'AA', '00000000-0000-4000-8000-000000039701', 'group', 'c3ludGhldGljLWdyb3VwLWlkLTAwMDE=', 'Synthetic Group');
-- the conversation of each connection by number
create function pg_temp.conv(p_conn text) returns text language sql as $$
  select case p_conn
    when '00000000-0000-4000-8000-000000039701' then '00000000-0000-4000-8000-000000039751'
    when '00000000-0000-4000-8000-000000039702' then '00000000-0000-4000-8000-000000039752'
    when '00000000-0000-4000-8000-000000039703' then '00000000-0000-4000-8000-000000039753'
    when '00000000-0000-4000-8000-000000039704' then '00000000-0000-4000-8000-000000039754'
    when '00000000-0000-4000-8000-000000039705' then '00000000-0000-4000-8000-000000039755' end;
$$;
create function pg_temp.tgt(p_n integer, p_conn text default '00000000-0000-4000-8000-000000039701') returns jsonb language sql as $$
  select jsonb_build_object('conversation_id', pg_temp.conv(p_conn), 'client_request_id', pg_temp.rid(p_n));
$$;
create function pg_temp.pl(p_text text default 'CANARY hello from the portal') returns jsonb language sql as $$ select jsonb_build_object('text', p_text); $$;

-- Runs as the service role (the app's path); stores the id under p_k; returns 'ok' or '<sqlstate> <message>'.
create function pg_temp.tp(p_k text, p_target jsonb, p_payload jsonb, p_email text default 'owner@example.test', p_kind text default 'user',
                           p_conn text default '00000000-0000-4000-8000-000000039701', p_lane text default 'AA', p_hash text default null) returns text language plpgsql as $$
declare v uuid;
begin
  set local role service_role;
  v := act.propose(p_lane, 'signal.message.send', p_conn::uuid, p_target, p_payload, 1, coalesce(p_hash, pg_temp.hash(p_k)), null, '[]', p_kind, pg_temp.uid(p_email), false);
  reset role;
  insert into ids values (p_k, v) on conflict (k) do update set id = excluded.id;
  return 'ok';
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;
-- the common case: a valid send on S1 with request number p_n
create function pg_temp.mk(p_k text, p_n integer) returns text language sql as $$ select pg_temp.tp(p_k, pg_temp.tgt(p_n), pg_temp.pl()); $$;
-- approve as a person (core.act_approve): p_age seconds since the last TOTP code (null: no code at all)
create function pg_temp.ta(p_k text, p_email text default 'owner@example.test', p_aal text default 'aal2', p_age integer default 0, p_hash text default null, p_lane text default 'AA') returns text language plpgsql as $$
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
create function pg_temp.trj(p_k text, p_email text default 'owner@example.test', p_aal text default 'aal2', p_lane text default 'AA') returns text language plpgsql as $$
begin
  perform pg_temp.claims_amr(p_email, p_aal, pg_temp.now_s());
  set local role authenticated;
  perform core.act_reject(p_lane, (select id from ids where k = p_k), 'changed my mind');
  reset role;
  return 'ok';
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;
create function pg_temp.tc(p_k text, p_lane text default 'AA') returns text language plpgsql as $$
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
-- the writer's calls as the service role: the answer of a statement as 'ok' or '<sqlstate> <message>'
create function pg_temp.svc(p_sql text) returns text language plpgsql as $$
begin
  set local role service_role;
  execute p_sql;
  reset role;
  return 'ok';
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;
create function pg_temp.sent(p_k text, p_ts text) returns text language sql as $$
  select pg_temp.svc(format($q$select core.act_claim_sent('AA', %L, %L)$q$, (select id from ids where k = p_k), p_ts));
$$;
create function pg_temp.rec(p_k text, p_lane text default 'AA') returns text language sql as $$
  select pg_temp.svc(format($q$select core.signal_record_sent(%L, %L)$q$, p_lane, (select id from ids where k = p_k)));
$$;
create function pg_temp.verify(p_k text, p_ts text) returns text language sql as $$
  select pg_temp.svc(format($q$select core.act_mark_verified('AA', %L, %L, 'accepted')$q$, (select id from ids where k = p_k), p_ts));
$$;
create function pg_temp.fail(p_k text, p_code text) returns text language sql as $$
  select pg_temp.svc(format($q$select core.act_mark_failed('AA', %L, %L, 'error')$q$, (select id from ids where k = p_k), p_code));
$$;
-- ends every open Signal action of AA and BB as rejected (the pending cap is 20 per person)
create function pg_temp.tidy() returns void language sql as $$
  update act.proposed_actions set status = 'rejected' where lane_id in ('AA', 'BB') and status = 'proposed';
$$;
-- one gate off or on (the world is restored by the call with p_on = true)
create function pg_temp.gate(p_gate text, p_on boolean) returns void language plpgsql as $$
begin
  case p_gate
    when 'not_live' then perform pg_temp.cfg('AA', 'approvals', jsonb_build_object('approvals_live', p_on));
    when 'policy' then update core.lane_policies set write_actions_allowed = case when p_on then array['signal_send', 'email_send', 'email_draft', 'teams_send', 'monday', 'qbo_disconnect'] else array['email_send', 'monday', 'teams_send'] end where lane_id = 'AA';
    when 'drafts' then update core.lane_policies set store_outbound_drafts = p_on where lane_id = 'AA';
    when 'messenger_text' then update core.lane_policies set store_messenger_text = p_on where lane_id = 'AA';
    when 'enabled' then perform pg_temp.cfg('AA', 'signal', jsonb_build_object('enabled', p_on));
    when 'enabled_string' then perform pg_temp.cfg('AA', 'signal', jsonb_build_object('enabled', case when p_on then 'true'::jsonb else '"true"'::jsonb end));
    when 'send_feature' then perform pg_temp.cfg('AA', 'signal', jsonb_build_object('features', case when p_on then '["read", "send"]'::jsonb else '["read"]'::jsonb end));
    when 'conn_feature' then update core.connections set features = jsonb_build_object('signal_read', true, 'signal_send', p_on) where id = '00000000-0000-4000-8000-000000039701';
    when 'status' then update core.connections set status = case when p_on then 'active' else 'reconnect_required' end where id = '00000000-0000-4000-8000-000000039701';
  end case;
end $$;
create function pg_temp.cmp_grants(p_a regprocedure, p_b regprocedure) returns boolean language sql as $$
  select (select (a.prosecdef, a.provolatile, a.proconfig, has_function_privilege('anon', a.oid, 'execute'), has_function_privilege('authenticated', a.oid, 'execute'), has_function_privilege('service_role', a.oid, 'execute'))
            is not distinct from (b.prosecdef, b.provolatile, b.proconfig, has_function_privilege('anon', b.oid, 'execute'), has_function_privilege('authenticated', b.oid, 'execute'), has_function_privilege('service_role', b.oid, 'execute'))
          from pg_proc a, pg_proc b where a.oid = p_a and b.oid = p_b);
$$;
-- results of read statements as a person, as one string
create function pg_temp.as_reader(p_email text, p_aal text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.claims_amr(p_email, p_aal, pg_temp.now_s());
  set local role authenticated;
  execute p_sql into v;
  reset role;
  return v;
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;

-- ---------------------------------------------------------------- types, class, provider, roles, expiry, grants
select is((select act.is_signal_type('signal.message.send') and act.is_allowed_type('signal.message.send') and not act.is_denied_type('signal.message.send')), true, 'signal.message.send is a Signal type, allowed, and not in a denied class');
select is((select bool_or(act.is_signal_type(t) or act.is_allowed_type(t)) from unnest(array['signal.message.edit', 'signal.message.delete', 'signal.attachment.send', 'signal.group.create', 'signal.message', 'signal.', 'signal.message.send ', 'SIGNAL.message.send', 'signal.message.reply']) t), false, 'no other signal.* name is a type (no edit, delete, attachment, group, reply; no case or space variants)');
select is((select act.is_signal_type(null) is not true and not act.is_signal_type('email.send') and not act.is_signal_type('teams.chat.send') and not act.is_signal_type('monday.item.move')), true, 'null and the other families are not Signal types');
select is((select act.write_roles('signal.message.send') = array['owner', 'admin_technical'] and act.write_roles('teams.chat.send') = array['owner', 'admin_technical'] and act.write_roles('email.send') = array['owner', 'admin_technical'] and act.write_roles('monday.item.update') = array['owner'] and act.write_roles('qbo.disconnect') = array['owner', 'admin_technical']), true, 'the Signal roles are owner and admin_technical (as Teams); the roles of every other type are unchanged');
select is((select act.type_allowed('AA', 'signal.message.send')), true, 'the class signal_send allows the Signal send');
update core.lane_policies set write_actions_allowed = array['email_send', 'email_draft', 'teams_send', 'qbo_disconnect', 'calendar', 'notion', 'monday'] where lane_id = 'AA';
select is((select act.type_allowed('AA', 'signal.message.send')), false, 'without the class signal_send the type is not allowed (every other class together enables it not)');
update core.lane_policies set write_actions_allowed = array['signal_send'] where lane_id = 'AA';
select is((select act.type_allowed('AA', 'signal.message.send') and not act.type_allowed('AA', 'email.send') and not act.type_allowed('AA', 'email.save_draft') and not act.type_allowed('AA', 'qbo.disconnect') and not act.type_allowed('AA', 'teams.chat.send') and not act.type_allowed('AA', 'monday.item.update')), true, 'the class signal_send enables only the Signal send (REGRESSION: the other classes are separate)');
update core.lane_policies set write_actions_allowed = array['signal_send', 'email_send', 'email_draft', 'teams_send', 'monday', 'qbo_disconnect'] where lane_id = 'AA';
select is((select act.type_allowed('AA', 'email.send') and act.type_allowed('AA', 'email.save_draft') and act.type_allowed('AA', 'qbo.disconnect') and act.type_allowed('AA', 'teams.chat.send') and act.type_allowed('AA', 'monday.item.move')), true, 'REGRESSION: every earlier class still maps to its own types');
select is((select pg_get_constraintdef(oid) like '%''signal''%' and pg_get_constraintdef(oid) like '%''monday''%' and pg_get_constraintdef(oid) like '%''microsoft_teams''%' and pg_get_constraintdef(oid) like '%''quickbooks''%' from pg_constraint where conname = 'proposed_actions_provider_check'), true, 'the provider check on act.proposed_actions lists signal beside the earlier providers');
alter table act.proposed_actions disable trigger proposed_actions_guard;
select throws_ok($$insert into act.proposed_actions (lane_id, action_type, connection_id, provider, target, payload, payload_schema_version, payload_sha256, proposer_kind, expires_at)
  values ('AA', 'signal.message.send', '00000000-0000-4000-8000-000000039701', 'notion', '{}', '{}', 1, repeat('a', 64), 'user', now() + interval '1 hour')$$, '23514', null, 'the provider check refuses a provider outside the list (notion), the state-machine trigger set aside for this one statement');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is((select act.expiry_hours('AA', 'signal.message.send') = 1 and act.expiry_hours('AA', 'email.send') = 72 and act.expiry_hours('AA', 'teams.chat.send') = 1 and act.expiry_hours('AA', 'monday.item.update') = 1 and act.expiry_hours('AA', 'qbo.disconnect') = 72), true, 'a Signal action expires after 1 hour by default; email and QuickBooks keep 72, Teams and Monday 1 (unchanged)');
select pg_temp.cfg('AA', 'approvals', '{"expire_after_hours": {"signal.message.send": 5}}');
select is((select act.expiry_hours('AA', 'signal.message.send') = 5 and act.expiry_hours('AA', 'teams.chat.send') = 1), true, 'a company can set the expiry of the Signal send; the others keep theirs');
select pg_temp.cfg('AA', 'approvals', '{"expire_after_hours": {}}');
select is((select pg_temp.cmp_grants('act.signal_connection_ok(text, uuid)', 'act.monday_connection_ok(text, uuid)') and pg_temp.cmp_grants('act.signal_shape_ok(jsonb, jsonb)', 'act.teams_shape_ok(text, jsonb, jsonb)')
              and pg_temp.cmp_grants('core.signal_actions_purge_connection(text, uuid)', 'core.teams_actions_purge_connection(text, uuid)') and pg_temp.cmp_grants('comms.signal_record_sent(text, uuid)', 'comms.signal_ingest(text, uuid, jsonb)')
              and pg_temp.cmp_grants('core.signal_action_recipient(text, uuid)', 'core.act_claim_outcome(text, uuid)') and pg_temp.cmp_grants('core.signal_record_sent(text, uuid)', 'core.signal_purge(text)')),
          true, 'grants: every new function has the security mode, search_path, volatility and execute grants of its twin (connection_ok: Monday; shape: Teams; purge: Teams; record sent: ingest; recipient: act_claim_outcome; core wrapper: signal_purge)');
select is((select not has_function_privilege('authenticated', 'act.is_signal_type(text)', 'execute') and not has_function_privilege('anon', 'act.is_signal_type(text)', 'execute') and not has_function_privilege('authenticated', 'act.signal_connection_ok(text, uuid)', 'execute')
              and not has_function_privilege('anon', 'act.signal_shape_ok(jsonb, jsonb)', 'execute') and not has_function_privilege('authenticated', 'act.signal_shape_ok(jsonb, jsonb)', 'execute')), true, 'grants: no Signal gate or helper is executable by authenticated or anon');
select is((select has_function_privilege('service_role', 'core.signal_actions_purge_connection(text, uuid)', 'execute') and not has_function_privilege('authenticated', 'core.signal_actions_purge_connection(text, uuid)', 'execute') and not has_function_privilege('anon', 'core.signal_actions_purge_connection(text, uuid)', 'execute')
              and has_function_privilege('service_role', 'core.signal_action_recipient(text, uuid)', 'execute') and not has_function_privilege('authenticated', 'core.signal_action_recipient(text, uuid)', 'execute') and not has_function_privilege('anon', 'core.signal_action_recipient(text, uuid)', 'execute')
              and has_function_privilege('service_role', 'comms.signal_record_sent(text, uuid)', 'execute') and not has_function_privilege('authenticated', 'comms.signal_record_sent(text, uuid)', 'execute') and not has_function_privilege('anon', 'comms.signal_record_sent(text, uuid)', 'execute')), true,
          'the purge, the recipient reader and record sent are executable by service_role only');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname in ('is_signal_type', 'signal_connection_ok', 'signal_shape_ok', 'signal_actions_purge_connection', 'signal_action_recipient', 'signal_record_sent') and n.nspname in ('act', 'core', 'comms') and (p.proconfig is distinct from array['search_path=""'])), 0, 'every new or replaced Signal function has an empty search_path');

-- ---------------------------------------------------------------- "only this changed": the source without the T-397 blocks is the previous definition, byte for byte
create function pg_temp.old_md5(p_proc regprocedure) returns text language sql as $$
  select md5(regexp_replace(prosrc, E'\n[ ]*-- T-397 begin\n((?!-- T-397 end)[\\s\\S])*-- T-397 end(?=\n)', '', 'g')) from pg_proc where oid = p_proc;
$$;
select is(pg_temp.old_md5('act.connection_ok(text, act.proposed_actions)'), '89ed952b4fe4573b50d2f17bc4a94977', 'act.connection_ok: without the Signal branch the source is the previous definition (20261218100000_monday_writes.sql:275), byte for byte');
select is(pg_temp.old_md5('act.approve(text, uuid, text)'), '927ab5a044fc3ab26a91a9edcd93846f', 'act.approve: without the Signal blocks the source is the previous definition (20261218100000_monday_writes.sql:615), byte for byte');
select is(pg_temp.old_md5('act.reject(text, uuid, text)'), '5471df762d6cadffd34c7d215ae441d7', 'act.reject: without the Signal block the source is the previous definition (20261202100000_approvals_teams.sql:571), byte for byte');
select is(pg_temp.old_md5('act.claim_execution(text, uuid)'), '9cdd4e215b7d9bcb403bd18cc3e0ef44', 'act.claim_execution: without the Signal block the source is the previous definition (20261218100000_monday_writes.sql:746), byte for byte');
select is(pg_temp.old_md5('act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid)'), '080ab07063eddf027fd1056cbb3fa54e', 'act.insert_proposal: without the Signal blocks the source is the previous definition (20261218100000_monday_writes.sql:400), byte for byte');
select is((select count(*)::int from pg_proc where oid in ('act.connection_ok(text, act.proposed_actions)'::regprocedure, 'act.approve(text, uuid, text)'::regprocedure, 'act.reject(text, uuid, text)'::regprocedure, 'act.claim_execution(text, uuid)'::regprocedure,
   'act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid)'::regprocedure) and prosrc like '%-- T-397 begin%'
   and (length(prosrc) - length(replace(prosrc, '-- T-397 begin', ''))) / length('-- T-397 begin') = (length(prosrc) - length(replace(prosrc, '-- T-397 end', ''))) / length('-- T-397 end')), 5, 'every T-397 begin line has its end line in the five functions');

-- ---------------------------------------------------------------- the shape table (act.signal_shape_ok, called directly)
create temp table cases (n serial primary key, label text, tgt jsonb, pl jsonb, want boolean);
grant all on cases to public;
insert into cases (label, tgt, pl, want) values
  ('valid', pg_temp.tgt(1), pg_temp.pl(), true),
  ('valid with a newline and a tab', pg_temp.tgt(1), pg_temp.pl('line one' || E'\n' || 'line' || E'\t' || 'two'), true),
  ('valid single character', pg_temp.tgt(1), pg_temp.pl('x'), true),
  ('valid 2000 characters', pg_temp.tgt(1), pg_temp.pl(repeat('a', 2000)), true),
  ('valid 2000 two-byte characters', pg_temp.tgt(1), pg_temp.pl(repeat(chr(233), 2000)), true),
  ('valid NFC text with an emoji', pg_temp.tgt(1), pg_temp.pl('Caf' || chr(233) || ' ' || chr(128512)), true),
  ('missing client_request_id', jsonb_build_object('conversation_id', pg_temp.conv('00000000-0000-4000-8000-000000039701')), pg_temp.pl(), false),
  ('missing conversation_id', jsonb_build_object('client_request_id', pg_temp.rid(1)), pg_temp.pl(), false),
  ('missing text', pg_temp.tgt(1), '{}', false),
  ('empty target', '{}', pg_temp.pl(), false),
  ('target is an array', '[]', pg_temp.pl(), false),
  ('payload is an array', pg_temp.tgt(1), '["x"]', false),
  ('target null', 'null', pg_temp.pl(), false),
  ('payload null', pg_temp.tgt(1), 'null', false),
  ('an account id as a recipient key in the target', pg_temp.tgt(1) || '{"account_id": "88888888-8888-4888-8888-888888888801"}', pg_temp.pl(), false),
  ('a group id as a recipient key in the target', pg_temp.tgt(1) || '{"group_id": "c3ludGhldGlj"}', pg_temp.pl(), false),
  ('BOTH recipients in the target', pg_temp.tgt(1) || '{"account_id": "88888888-8888-4888-8888-888888888801", "group_id": "c3ludGhldGlj"}', pg_temp.pl(), false),
  ('a number as the recipient in the target', pg_temp.tgt(1) || '{"recipient": "+15555550100"}', pg_temp.pl(), false),
  ('a number as the recipient in the payload', pg_temp.tgt(1), pg_temp.pl() || '{"recipient": "+15555550100"}', false),
  ('TWO recipients in the payload', pg_temp.tgt(1), pg_temp.pl() || '{"recipients": ["88888888-8888-4888-8888-888888888801", "88888888-8888-4888-8888-888888888802"]}', false),
  ('an account id in the payload', pg_temp.tgt(1), pg_temp.pl() || '{"account_id": "88888888-8888-4888-8888-888888888801"}', false),
  ('an attachment key', pg_temp.tgt(1), pg_temp.pl() || '{"attachments": [{"id": "a"}]}', false),
  ('a mention key', pg_temp.tgt(1), pg_temp.pl() || '{"mentions": [{"start": 0, "length": 1}]}', false),
  ('a quote key', pg_temp.tgt(1), pg_temp.pl() || '{"quote": {"id": 1}}', false),
  ('an edit key', pg_temp.tgt(1), pg_temp.pl() || '{"edit_timestamp": 1700000000000}', false),
  ('a content_type key (Teams'' payload shape)', pg_temp.tgt(1), pg_temp.pl() || '{"content_type": "text"}', false),
  ('text is a number', pg_temp.tgt(1), '{"text": 5}', false),
  ('text is null', pg_temp.tgt(1), '{"text": null}', false),
  ('text is an object', pg_temp.tgt(1), '{"text": {"a": "b"}}', false),
  ('empty text', pg_temp.tgt(1), pg_temp.pl(''), false),
  ('blank text', pg_temp.tgt(1), pg_temp.pl('   '), false),
  ('newline-only text', pg_temp.tgt(1), pg_temp.pl(E'\n\n'), false),
  ('2001 characters', pg_temp.tgt(1), pg_temp.pl(repeat('a', 2001)), false),
  ('text with a leading space', pg_temp.tgt(1), pg_temp.pl(' a'), false),
  ('text with a trailing newline', pg_temp.tgt(1), pg_temp.pl('a' || E'\n'), false),
  ('text with a carriage return', pg_temp.tgt(1), pg_temp.pl('a' || E'\r' || 'b'), false),
  ('text with a control character (bell)', pg_temp.tgt(1), pg_temp.pl('a' || chr(7) || 'b'), false),
  ('text with a control character (escape)', pg_temp.tgt(1), pg_temp.pl('a' || chr(27) || 'b'), false),
  ('text with DEL', pg_temp.tgt(1), pg_temp.pl('a' || chr(127) || 'b'), false),
  ('text with a C1 control (next line)', pg_temp.tgt(1), pg_temp.pl('a' || chr(133) || 'b'), false),
  ('text that is not NFC (e and a combining accent)', pg_temp.tgt(1), pg_temp.pl('e' || chr(769)), false),
  ('client_request_id in capitals', jsonb_build_object('conversation_id', pg_temp.conv('00000000-0000-4000-8000-000000039701'), 'client_request_id', upper(pg_temp.rid(1))), pg_temp.pl(), false),
  ('client_request_id that is not a UUID', jsonb_build_object('conversation_id', pg_temp.conv('00000000-0000-4000-8000-000000039701'), 'client_request_id', 'abc'), pg_temp.pl(), false),
  ('client_request_id that is a number', jsonb_build_object('conversation_id', pg_temp.conv('00000000-0000-4000-8000-000000039701'), 'client_request_id', 5), pg_temp.pl(), false),
  ('conversation_id in capitals', jsonb_build_object('conversation_id', upper(pg_temp.conv('00000000-0000-4000-8000-000000039701')), 'client_request_id', pg_temp.rid(1)), pg_temp.pl(), false),
  ('conversation_id that is a number', jsonb_build_object('conversation_id', 5, 'client_request_id', pg_temp.rid(1)), pg_temp.pl(), false),
  ('conversation_id that is a phone number', jsonb_build_object('conversation_id', '+15555550100', 'client_request_id', pg_temp.rid(1)), pg_temp.pl(), false),
  ('conversation_id that is a list of two', jsonb_build_object('conversation_id', jsonb_build_array(pg_temp.conv('00000000-0000-4000-8000-000000039701'), pg_temp.conv('00000000-0000-4000-8000-000000039705')), 'client_request_id', pg_temp.rid(1)), pg_temp.pl(), false);
select is((select coalesce(array_agg(label order by n), '{}') from cases where act.signal_shape_ok(tgt, pl) is distinct from want), '{}'::text[], 'the shape table: every valid case passes and every other case (missing and extra keys, both recipients, a number, two recipients, attachment, mention, quote, edit, text rules) is refused');
select is((select count(*)::int from cases), 50, 'the shape table has its 50 cases');

-- ---------------------------------------------------------------- propose: each refusal has its own text; nothing is stored on a refusal
select is(pg_temp.mk('p1', 1), 'ok', 'POSITIVE CONTROL: the owner of S1 proposes a send in a conversation of S1');
select is((select count(*)::int from act.proposed_actions where id = (select id from ids where k = 'p1') and provider = 'signal' and lane_id = 'AA' and connection_id = '00000000-0000-4000-8000-000000039701' and proposer_user_id = pg_temp.uid('owner@example.test') and status = 'proposed' and proposer_kind = 'user' and derived_from_retrieved = false), 1, 'the stored action is a signal action of AA, S1, proposed by the owner as a user');
select is((select (expires_at - created_at) = interval '1 hour' from act.proposed_actions where id = (select id from ids where k = 'p1')), true, 'its expiry is one hour after it was made');
create temp table before_cnt as select pg_temp.cnt() as n;
grant all on before_cnt to public;
select is(pg_temp.tp('r1', pg_temp.tgt(2, '00000000-0000-4000-8000-000000039701'), pg_temp.pl(), 'admin-technical@example.test'), '42501 act: not_owner', 'a member who is admin_technical but not the connection''s owner cannot propose on S1: not_owner');
select is(pg_temp.tp('r2', pg_temp.tgt(3), pg_temp.pl(), 'viewer@example.test'), '42501 act: not_owner', 'a viewer cannot propose on S1: not_owner');
select is(pg_temp.tp('r3', pg_temp.tgt(4, '00000000-0000-4000-8000-000000039703'), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039703'), '42501 act: not_owner', 'the company''s owner cannot propose on the admin_technical''s connection S3: not_owner (the owner role is not ownership of the connection)');
select is(pg_temp.tp('r4', pg_temp.tgt(5, '00000000-0000-4000-8000-000000039702'), pg_temp.pl(), 'viewer@example.test', 'user', '00000000-0000-4000-8000-000000039702'), '42501 act: not_owner', 'the viewer who owns S2 cannot propose either (the role must be owner or admin_technical)');
select is(pg_temp.tp('r5', pg_temp.tgt(6), pg_temp.pl(), 'owner@example.test', 'job'), '42501 act: not_owner', 'a job cannot propose a Signal send: not_owner');
select is(pg_temp.tp('r6', pg_temp.tgt(7), pg_temp.pl(), 'owner@example.test', null), '42501 act: not_owner', 'a null proposer kind is the fixed refusal: not_owner');
select is(pg_temp.tp('r7', pg_temp.tgt(8), pg_temp.pl(), 'outsider@example.test'), '42501 act: not_owner', 'a person with no membership cannot propose: not_owner');
select is((select pg_temp.tp('r8', pg_temp.tgt(9), pg_temp.pl('x'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039706')), '23503 act: the connection does not belong to this lane and provider', 'a connection of another provider (Google) is refused with the connection text');
select is((select pg_temp.tp('r9', pg_temp.tgt(10), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039701', 'BB')), '23503 act: the connection does not belong to this lane or is disconnected', 'CROSS-COMPANY: AA''s connection named with company BB is refused (23503)');
select is((select pg_temp.tp('r10', pg_temp.tgt(11, '00000000-0000-4000-8000-000000039704'), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039704', 'AA')), '23503 act: the connection does not belong to this lane or is disconnected', 'CROSS-COMPANY: BB''s connection named with company AA is refused (23503)');
select is((select pg_temp.tp('r11', pg_temp.tgt(12, '00000000-0000-4000-8000-000000039704'), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039704', 'BB')), '42501 act: not_owner', 'CROSS-COMPANY: a person of AA who is no member of BB cannot propose with BB''s connection: not_owner');
select is((select pg_temp.tp('r12', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-000000039754', 'client_request_id', pg_temp.rid(13)), pg_temp.pl())), 'P0002 act: conversation', 'CROSS-COMPANY: a conversation of BB with AA''s connection is refused: conversation');
select is((select pg_temp.tp('r13', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-000000039753', 'client_request_id', pg_temp.rid(14)), pg_temp.pl())), 'P0002 act: conversation', 'a conversation of another connection of the same company (the admin''s) is refused: conversation');
select is((select pg_temp.tp('r14', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-000000039755', 'client_request_id', pg_temp.rid(15)), pg_temp.pl())), 'P0002 act: conversation', 'a conversation of the owner''s OTHER connection (S5) with S1 is refused: conversation');
select is((select pg_temp.tp('r15', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-0000000397ff', 'client_request_id', pg_temp.rid(16)), pg_temp.pl())), 'P0002 act: conversation', 'a conversation id that does not exist is refused: conversation');
select is(pg_temp.tp('r16', pg_temp.tgt(17) || '{"account_id": "88888888-8888-4888-8888-888888888801", "group_id": "c3ludGhldGlj"}', pg_temp.pl()), '22023 act: shape', 'BOTH recipients (an account id and a group id) are refused by the shape');
select is(pg_temp.tp('r17', pg_temp.tgt(18), pg_temp.pl() || '{"recipients": ["88888888-8888-4888-8888-888888888801", "88888888-8888-4888-8888-888888888802"]}'), '22023 act: shape', 'TWO recipients are refused by the shape');
select is(pg_temp.tp('r18', pg_temp.tgt(19), pg_temp.pl() || '{"attachments": [{"id": "a"}]}'), '22023 act: shape', 'an attachment is refused by the shape');
select is(pg_temp.tp('r19', pg_temp.tgt(20), pg_temp.pl() || '{"mentions": [{"start": 0}], "quote": {"id": 1}, "edit_timestamp": 1}'), '22023 act: shape', 'a mention, a quote and an edit are refused by the shape');
select is(pg_temp.tp('r20', pg_temp.tgt(21), pg_temp.pl(repeat('a', 2001))), '22023 act: shape', 'text over 2,000 characters is refused by the shape');
select is(pg_temp.tp('r21', pg_temp.tgt(22), pg_temp.pl('a' || chr(7))), '22023 act: shape', 'text with a control character is refused by the shape');
select is(pg_temp.tp('r22', pg_temp.tgt(23), '{"text": "+15555550100", "number": "+15555550100"}'), '22023 act: shape', 'a number as a recipient is refused by the shape');
select is((select pg_temp.cnt() - n from before_cnt), 0, 'NOTHING is stored on any of those refusals (the count of Signal actions is unchanged)');
select is(pg_temp.tp('p2', pg_temp.tgt(30, '00000000-0000-4000-8000-000000039704'), pg_temp.pl(), 'finance-operator@example.test', 'user', '00000000-0000-4000-8000-000000039704', 'BB'), 'ok', 'POSITIVE CONTROL: BB''s owner proposes on BB''s own connection and conversation');
select is(pg_temp.tp('p3', pg_temp.tgt(31, '00000000-0000-4000-8000-000000039703'), pg_temp.pl(), 'admin-technical@example.test', 'user', '00000000-0000-4000-8000-000000039703'), 'ok', 'POSITIVE CONTROL: the admin_technical proposes on the connection they own (S3)');
select is(pg_temp.tp('p4', pg_temp.tgt(32, '00000000-0000-4000-8000-000000039705'), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039705'), 'ok', 'POSITIVE CONTROL: the owner proposes on their second connection (S5)');
select is((select pg_temp.tp('p5', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-000000039756', 'client_request_id', pg_temp.rid(33)), pg_temp.pl('a group message'))), 'ok', 'POSITIVE CONTROL: a group conversation of S1 is a valid target as well');

-- ---------------------------------------------------------------- duplicate client request id
select is(pg_temp.tp('d1', pg_temp.tgt(40), pg_temp.pl('first')), 'ok', 'a send with request id 40');
select is(pg_temp.tp('d2', pg_temp.tgt(40), pg_temp.pl('first'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039701', 'AA', pg_temp.hash('d1')), 'ok', 'the same request id with the same hash, type and target is accepted ...');
select is((select id from ids where k = 'd2'), (select id from ids where k = 'd1'), '... and returns the existing action');
select is(pg_temp.tp('d3', pg_temp.tgt(40), pg_temp.pl('second')), '23505 act: client_request_id_reused', 'the same request id with another hash is client_request_id_reused');
select is(pg_temp.tp('d4', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-000000039756', 'client_request_id', pg_temp.rid(40)), pg_temp.pl('first'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039701', 'AA', pg_temp.hash('d1')), '23505 act: client_request_id_reused', 'the same hash and request id with another conversation (target) is client_request_id_reused');
select is((select count(*)::int from act.proposed_actions where target ->> 'client_request_id' = pg_temp.rid(40)), 1, 'one action only holds that request id');
select is(pg_temp.tp('d5', pg_temp.tgt(40, '00000000-0000-4000-8000-000000039705'), pg_temp.pl('first'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039705'), 'ok', 'the same request id on ANOTHER connection is its own action (the key is per connection)');
select is(pg_temp.tp('d6', pg_temp.tgt(40, '00000000-0000-4000-8000-000000039704'), pg_temp.pl('first'), 'finance-operator@example.test', 'user', '00000000-0000-4000-8000-000000039704', 'BB'), 'ok', '... and so is the same id in another company');
select throws_ok($$insert into act.proposed_actions (lane_id, action_type, connection_id, provider, target, payload, payload_schema_version, payload_sha256, proposer_kind, expires_at)
  select 'AA', 'signal.message.send', connection_id, 'signal', target, payload, 1, repeat('b', 64), 'user', now() + interval '1 hour' from act.proposed_actions where id = (select id from ids where k = 'd1')$$, '23505', null, 'the unique index refuses a second row with the same connection and request id even when the function is bypassed');
select pg_temp.tidy();

-- ---------------------------------------------------------------- the gates at propose, approve and claim, each with a positive control
-- two(g1, g2, n): an action proposed (a) and one approved (b) while everything is on; then the gates are turned off; a proposal (c), the approval of (a) and the claim of (b) give their answers; the world is restored.
create function pg_temp.two(p_g1 text, p_g2 text, p_n integer) returns text language plpgsql as $$
declare r1 text; r2 text; r3 text; k text := 'two_' || p_g1 || '_' || coalesce(p_g2, 'x') || p_n::text;
begin
  perform pg_temp.mk(k || 'a', p_n);
  perform pg_temp.mk(k || 'b', p_n + 1);
  perform pg_temp.ta(k || 'b');
  perform pg_temp.gate(p_g1, false);
  if p_g2 is not null then perform pg_temp.gate(p_g2, false); end if;
  r1 := pg_temp.mk(k || 'c', p_n + 2);
  r2 := pg_temp.ta(k || 'a');
  r3 := pg_temp.tc(k || 'b');
  perform pg_temp.gate(p_g1, true);
  if p_g2 is not null then perform pg_temp.gate(p_g2, true); end if;
  perform pg_temp.tidy();
  return r1 || '|' || r2 || '|' || r3;
end $$;
select is(pg_temp.two('not_live', null, 100), 'P0001 act: not_live|P0001 act: not_live|P0001 act: not_live', 'GATE approvals_live off: not_live at propose, approve and claim');
select is(pg_temp.two('policy', null, 110), 'P0001 act: policy|P0001 act: policy|P0001 act: policy', 'GATE the class signal_send removed from the policy: policy at propose, approve and claim');
select is(pg_temp.two('drafts', null, 120), 'P0001 act: drafts|P0001 act: drafts|P0001 act: drafts', 'GATE store_outbound_drafts off: drafts at propose, approve and claim');
select is(pg_temp.two('messenger_text', null, 130), 'P0001 act: messenger_text|P0001 act: messenger_text|P0001 act: messenger_text', 'GATE store_messenger_text off: messenger_text at propose, approve and claim');
select is(pg_temp.two('enabled', null, 140), 'P0001 act: not_connected|P0001 act: not_connected|P0001 act: not_connected', 'GATE signal.enabled false in the company''s settings: not_connected at propose, approve and claim');
select is(pg_temp.two('enabled_string', null, 150), 'P0001 act: not_connected|P0001 act: not_connected|P0001 act: not_connected', 'GATE signal.enabled as the string "true" is not enabled: not_connected at all three');
select is(pg_temp.two('send_feature', null, 160), 'P0001 act: not_connected|P0001 act: not_connected|P0001 act: not_connected', 'GATE the send feature missing from signal.features: not_connected at all three');
select is(pg_temp.two('conn_feature', null, 170), 'P0001 act: not_connected|P0001 act: not_connected|P0001 act: not_connected', 'GATE the connection''s signal_send feature false: not_connected at all three');
select is(pg_temp.two('status', null, 180), 'P0001 act: not_connected|P0001 act: not_connected|P0001 act: not_connected', 'GATE the connection in reconnect_required: not_connected at all three');
select is(pg_temp.two('not_live', 'policy', 190), 'P0001 act: not_live|P0001 act: not_live|P0001 act: not_live', 'gate order: not_live is raised before policy, at propose, approve and claim');
select is(pg_temp.two('policy', 'drafts', 200), 'P0001 act: policy|P0001 act: policy|P0001 act: policy', 'gate order: policy is raised before drafts');
select is(pg_temp.two('drafts', 'messenger_text', 210), 'P0001 act: drafts|P0001 act: drafts|P0001 act: drafts', 'gate order: drafts is raised before messenger_text');
select is(pg_temp.two('messenger_text', 'status', 220), 'P0001 act: messenger_text|P0001 act: messenger_text|P0001 act: messenger_text', 'gate order: messenger_text is raised before not_connected');
select is((select pg_temp.mk('lastok', 240)), 'ok', 'POSITIVE CONTROL: with every gate restored a proposal is accepted again');
select is(pg_temp.ta('lastok') || '|' || pg_temp.tc('lastok'), 'ok|ok', 'POSITIVE CONTROL: ... approved and claimed');
select is(pg_temp.st('lastok'), 'executing', '... and executing');
select pg_temp.void(pg_temp.fail('lastok', 'cleanup'));
-- the shape comes before the gates, the owner before the shape
select pg_temp.gate('not_live', false);
select is(pg_temp.tp('o1', pg_temp.tgt(250), pg_temp.pl(), 'admin-technical@example.test'), '42501 act: not_owner', 'gate order: not_owner is raised before not_live');
select is(pg_temp.tp('o2', pg_temp.tgt(251), pg_temp.pl() || '{"quote": 1}'), '22023 act: shape', 'gate order: shape is raised before not_live');
select pg_temp.gate('not_live', true);
-- another company's gates do not matter and are not touched: BB is unaffected by AA's gates being off
select pg_temp.gate('messenger_text', false);
select is(pg_temp.tp('bb1', pg_temp.tgt(252, '00000000-0000-4000-8000-000000039704'), pg_temp.pl(), 'finance-operator@example.test', 'user', '00000000-0000-4000-8000-000000039704', 'BB'), 'ok', 'CROSS-COMPANY: AA''s store_messenger_text being off does not stop BB''s own send');
select pg_temp.gate('messenger_text', true);
select pg_temp.tidy();

-- ---------------------------------------------------------------- approve, reject and claim: only the owner of the connection
select pg_temp.void(pg_temp.mk('w1', 300));
select pg_temp.void(pg_temp.tp('w2', pg_temp.tgt(301, '00000000-0000-4000-8000-000000039703'), pg_temp.pl(), 'admin-technical@example.test', 'user', '00000000-0000-4000-8000-000000039703'));
select is(pg_temp.ta('w1', 'admin-technical@example.test'), 'P0002 act: not_found', 'an admin_technical of the company cannot approve the owner''s send (the answer of an unknown id)');
select is(pg_temp.ta('w1', 'viewer@example.test'), '42501 act: the owner role in this lane is required', 'a viewer cannot approve at all (no approving role)');
select is(pg_temp.ta('w2', 'owner@example.test'), 'P0002 act: not_found', 'the company''s OWNER cannot approve the admin_technical''s send: not_found (the owner role is not ownership of the connection)');
select is(pg_temp.ta('w2', 'owner@example.test', 'aal2', 0, repeat('1', 64)), 'P0002 act: not_found', '... even with a wrong hash it answers not_found (no row detail)');
select is(pg_temp.ta('w1', 'admin-technical@example.test', 'aal2', 0, repeat('1', 64)), 'P0002 act: not_found', 'a non-owner with a wrong hash gets not_found too');
select is(pg_temp.st('w1') || '|' || pg_temp.st('w2'), 'proposed|proposed', 'both actions are still proposed');
select is(pg_temp.ta('w1', 'owner@example.test', 'aal1'), '42501 act: a signed-in session at aal2 is required', 'AAL1 cannot approve');
select is(pg_temp.ta('w1', 'owner@example.test', 'aal2', null), '42501 act: step_up_required', 'no authenticator code at all: step_up_required');
select is(pg_temp.ta('w1', 'owner@example.test', 'aal2', 100000), '42501 act: step_up_required', 'an old authenticator code: step_up_required');
select is(pg_temp.ta('w1', 'owner@example.test', 'aal2', 0, null, 'BB'), '42501 act: the owner role in this lane is required', 'CROSS-COMPANY: the owner of AA approving through company BB is refused (no role there)');
select is(pg_temp.ta('w1', 'finance-operator@example.test', 'aal2', 0, null, 'AA'), '42501 act: the owner role in this lane is required', 'CROSS-COMPANY: BB''s owner approving AA''s send through AA is refused (no role there)');
select is(pg_temp.ta('w1', 'finance-operator@example.test', 'aal2', 0, null, 'BB'), 'P0002 act: not_found', 'CROSS-COMPANY: BB''s owner naming AA''s action id inside BB finds nothing');
select is(pg_temp.trj('w1', 'admin-technical@example.test'), 'P0002 act: not_found', 'an admin_technical cannot reject the owner''s send: not_found');
select is(pg_temp.trj('w2', 'owner@example.test'), 'P0002 act: not_found', 'the company''s owner cannot reject the admin_technical''s send: not_found');
select is(pg_temp.trj('w1', 'finance-operator@example.test', 'aal2', 'BB'), 'P0002 act: not_found', 'CROSS-COMPANY: BB''s owner cannot reject AA''s send through BB');
select is(pg_temp.trj('w1', 'owner@example.test', 'aal1'), '42501 act: a signed-in session at aal2 is required', 'AAL1 cannot reject');
select is(pg_temp.st('w1') || '|' || pg_temp.st('w2'), 'proposed|proposed', 'still proposed after every refusal');
-- the step-up window of another person's action gives no existence oracle (the same answer as an unknown id)
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "28800"}');
create function pg_temp.unknown_id(p_email text, p_age integer) returns text language plpgsql as $$
begin
  perform pg_temp.claims_amr(p_email, 'aal2', pg_temp.now_s(p_age));
  set local role authenticated;
  perform core.act_approve('AA', '00000000-0000-4000-8000-0000000000ee', repeat('a', 64));
  reset role;
  return 'ok';
exception when others then
  reset role;
  return sqlstate || ' ' || sqlerrm;
end $$;
select is(pg_temp.ta('w1', 'admin-technical@example.test', 'aal2', 1000), pg_temp.unknown_id('admin-technical@example.test', 1000), 'no oracle: with the Signal window at 8 hours, a non-owner approving the owner''s send at 1,000 s gets the same answer as for an unknown id');
select is(pg_temp.ta('w1', 'admin-technical@example.test', 'aal2', 1000), '42501 act: step_up_required', '... which is the standard 300 s window (the Signal window is not used for an action the person does not own)');
select is(pg_temp.ta('w1', 'owner@example.test', 'aal2', 1000), 'ok', 'the owner of the connection, at 1,000 s, is inside the Signal window of 8 hours and approves (positive control)');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "300"}');
-- claim: approver is the proposer, the approver still owns the connection, the text is still held
select is(pg_temp.tc('w1'), 'ok', 'the claim of the owner''s approved send works (positive control)');
select pg_temp.void(pg_temp.fail('w1', 'cleanup'));
select pg_temp.void(pg_temp.mk('c1', 310));
select pg_temp.void(pg_temp.ta('c1'));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set approved_by = pg_temp.uid('admin-technical@example.test') where id = (select id from ids where k = 'c1');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is(pg_temp.tc('c1'), 'P0002 act: not_found', 'the claim refuses an action approved by someone other than its proposer (not_found)');
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set proposer_user_id = pg_temp.uid('admin-technical@example.test') where id = (select id from ids where k = 'c1');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is(pg_temp.tc('c1'), 'P0001 act: approver_revoked', 'the claim refuses when proposer and approver are the same person but no longer own the connection (approver_revoked)');
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set approved_by = pg_temp.uid('owner@example.test'), proposer_user_id = pg_temp.uid('owner@example.test') where id = (select id from ids where k = 'c1');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is(pg_temp.tc('c1'), 'ok', 'the claim works again once the owner is both (positive control)');
select pg_temp.void(pg_temp.fail('c1', 'cleanup'));
-- a purged text is never claimed
select pg_temp.void(pg_temp.mk('c2', 311));
select pg_temp.void(pg_temp.ta('c2'));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set payload = '{}', payload_purged_at = now() where id = (select id from ids where k = 'c2');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is(pg_temp.tc('c2'), 'P0001 act: hash_mismatch', 'a send whose text was purged is never claimed (hash_mismatch)');
select pg_temp.void(pg_temp.mk('c3', 312));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set payload = '{}', payload_purged_at = now() where id = (select id from ids where k = 'c3');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is(pg_temp.ta('c3'), 'P0001 act: hash_mismatch', 'a proposed send whose text was purged is never approved (hash_mismatch)');
select is(pg_temp.tc('w2', 'BB'), 'P0002 act: not_found', 'CROSS-COMPANY: a claim through company BB for AA''s action finds nothing');
select pg_temp.tidy();

-- ---------------------------------------------------------------- who can SEE a Signal action (policy, history, claims, lists)
select pg_temp.void(pg_temp.mk('v1', 400));
select pg_temp.void(pg_temp.tp('v2', pg_temp.tgt(401, '00000000-0000-4000-8000-000000039703'), pg_temp.pl(), 'admin-technical@example.test', 'user', '00000000-0000-4000-8000-000000039703'));
select pg_temp.void(pg_temp.tp('v3', pg_temp.tgt(402, '00000000-0000-4000-8000-000000039704'), pg_temp.pl(), 'finance-operator@example.test', 'user', '00000000-0000-4000-8000-000000039704', 'BB'));
select pg_temp.void(pg_temp.ta('v1'));
select pg_temp.void(pg_temp.tc('v1'));
create function pg_temp.seen(p_email text, p_aal text, p_k text) returns text language sql as $$
  select pg_temp.as_reader(p_email, p_aal, format($q$select (select count(*) from act.proposed_actions where id = %L)::text || '/' || (select count(*) from act.status_history where action_id = %L)::text || '/' || (select count(*) from act.execution_claims where action_id = %L)::text$q$,
    (select id from ids where k = p_k), (select id from ids where k = p_k), (select id from ids where k = p_k)));
$$;
select is(pg_temp.seen('owner@example.test', 'aal2', 'v1'), '1/3/1', 'the connection''s owner sees the action, its three history rows and its claim');
select is(pg_temp.seen('admin-technical@example.test', 'aal2', 'v1'), '0/0/0', 'an admin_technical of the same company sees none of the owner''s action, history or claim (blind)');
select is(pg_temp.seen('viewer@example.test', 'aal2', 'v1'), '0/0/0', 'a viewer sees none of it');
select is(pg_temp.seen('finance-operator@example.test', 'aal2', 'v1'), '0/0/0', 'CROSS-COMPANY: another company''s owner sees none of it');
select is(pg_temp.seen('owner@example.test', 'aal1', 'v1'), '0/0/0', 'AAL1 sees nothing, not even the owner');
select is(pg_temp.seen('owner@example.test', 'aal2', 'v2'), '0/0/0', 'the COMPANY''S OWNER sees nothing of the admin_technical''s action (the owner role is not ownership of the connection)');
select is(pg_temp.seen('admin-technical@example.test', 'aal2', 'v2'), '1/1/0', 'the admin_technical sees their own action and its history (positive control)');
select is(pg_temp.seen('owner@example.test', 'aal2', 'v3'), '0/0/0', 'CROSS-COMPANY: the owner of AA sees nothing of BB''s action');
select is(pg_temp.seen('finance-operator@example.test', 'aal2', 'v3'), '1/1/0', 'BB''s owner sees their own (positive control)');
select is(pg_temp.as_reader('owner@example.test', 'aal2', 'select count(*)::text from act.proposed_actions where id in (select id from ids where k in (''v1'', ''v2'', ''v3''))'), '1', 'of the three actions v1 (owner''s), v2 (admin_technical''s) and v3 (BB''s) the owner reads one: their own');
select is(pg_temp.as_reader('owner@example.test', 'aal2', 'select count(*)::text from core.act_list(''AA'', 100) where id in (select id from ids where k in (''v1'', ''v2'', ''v3''))'), '1', 'core.act_list shows the owner only their own Signal action');
select is(pg_temp.as_reader('admin-technical@example.test', 'aal2', 'select count(*)::text from core.act_list(''AA'', 100) where id in (select id from ids where k in (''v1'', ''v2'', ''v3''))'), '1', 'core.act_list shows the admin_technical only theirs (not the owner''s)');
select is(pg_temp.as_reader('viewer@example.test', 'aal2', 'select count(*)::text from act.proposed_actions where id in (select id from ids where k in (''v1'', ''v2'', ''v3''))'), '0', 'a viewer lists none of them');
select is(pg_temp.as_reader('owner@example.test', 'aal2', format('select count(*)::text from core.act_get(''AA'', %L)', (select id from ids where k = 'v2'))), '0', 'core.act_get returns nothing of the admin_technical''s action to the company''s owner');
select is(pg_temp.as_reader('owner@example.test', 'aal2', 'select core.act_pending_count(''AA'')::text'), '0', 'the waiting count does not count a Signal send (approved at once, no waiting card)');
do $$ begin
  set local role service_role;
  perform act.propose('AA', 'email.send', '00000000-0000-4000-8000-000000039706', jsonb_build_object('mailbox', 'sg-owner@g.example.test'), jsonb_build_object('fromMailbox', 'sg-owner@g.example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb, 'subject', 'S', 'bodyText', 'b'), 1, repeat('c', 64), null, '[]', 'user', pg_temp.uid('owner@example.test'), false);
  reset role;
end $$;
select is(pg_temp.as_reader('owner@example.test', 'aal2', 'select core.act_pending_count(''AA'')::text'), '1', 'REGRESSION: an email draft still counts (positive control)');
set local role anon;
select throws_ok($$select count(*) from act.proposed_actions$$, '42501', null, 'anon cannot read act.proposed_actions');
select throws_ok($$select core.act_approve('AA', '00000000-0000-4000-8000-0000000000ee', repeat('a', 64))$$, '42501', null, 'anon cannot approve');
select throws_ok($$select core.act_claim_execution('AA', '00000000-0000-4000-8000-0000000000ee')$$, '42501', null, 'anon cannot claim');
select throws_ok($$select core.signal_record_sent('AA', '00000000-0000-4000-8000-0000000000ee')$$, '42501', null, 'anon cannot record a sent message');
select throws_ok($$select * from core.signal_action_recipient('AA', '00000000-0000-4000-8000-0000000000ee')$$, '42501', null, 'anon cannot read a recipient');
reset role;
select pg_temp.claims_amr('owner@example.test', 'aal2', pg_temp.now_s());
set local role authenticated;
select throws_ok($$select core.signal_record_sent('AA', '00000000-0000-4000-8000-0000000000ee')$$, '42501', null, 'authenticated cannot record a sent message');
select throws_ok($$select * from core.signal_action_recipient('AA', '00000000-0000-4000-8000-0000000000ee')$$, '42501', null, 'authenticated cannot read a recipient');
select throws_ok($$select core.signal_actions_purge_connection('AA', '00000000-0000-4000-8000-000000039701')$$, '42501', null, 'authenticated cannot call the purge');
select throws_ok($$select core.act_claim_execution('AA', '00000000-0000-4000-8000-0000000000ee')$$, '42501', null, 'authenticated cannot claim');
reset role;
select pg_temp.void(pg_temp.fail('v1', 'cleanup'));
select pg_temp.tidy();

-- ---------------------------------------------------------------- the text is purged at every terminal state; ids are kept
create function pg_temp.kept(p_k text) returns text language sql as $$
  select status || ':' || (payload_purged_at is not null)::text || ':' || (payload::text not like '%CANARY%')::text || ':' || (rationale is null)::text || ':' || (source_refs = '[]'::jsonb)::text || ':' || payload::text || ':' || (target ->> 'conversation_id' is not null)::text || ':' || (payload_sha256 ~ '^[0-9a-f]{64}$')::text
  from act.proposed_actions where id = (select id from ids where k = p_k);
$$;
-- rejected
select pg_temp.void(pg_temp.mk('t1', 500));
select is(pg_temp.trj('t1'), 'ok', 'the owner rejects an open send');
select is(pg_temp.kept('t1'), 'rejected:true:true:true:true:{}:true:true', 'rejected: the text is gone, the target (conversation, request id) and the hash stay');
-- verified (through the writer's path)
select pg_temp.void(pg_temp.mk('t2', 501));
select is(pg_temp.ta('t2') || '|' || pg_temp.tc('t2'), 'ok|ok', 'a send is approved and claimed');
select is(pg_temp.kept('t2'), 'executing:false:false:true:true:' || (select payload::text from act.proposed_actions where id = (select id from ids where k = 't2')) || ':true:true', 'while executing the writer still has the exact text');
select is(pg_temp.sent('t2', '1767000000001') || '|' || pg_temp.verify('t2', '1767000000001'), 'ok|ok', 'the writer records the bridge''s timestamp and verifies');
select is(pg_temp.kept('t2'), 'verified:true:true:true:true:{}:true:true', 'verified: the text is gone, the ids stay');
-- failed
select pg_temp.void(pg_temp.mk('t3', 502));
select is(pg_temp.ta('t3') || '|' || pg_temp.tc('t3') || '|' || pg_temp.fail('t3', 'recipient_failed'), 'ok|ok|ok', 'a send fails with a code');
select is(pg_temp.kept('t3'), 'failed:true:true:true:true:{}:true:true', 'failed: the text is gone');
-- expired (proposed and approved)
select pg_temp.void(pg_temp.mk('t4', 503));
select pg_temp.void(pg_temp.mk('t5', 504));
select pg_temp.void(pg_temp.ta('t5'));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set expires_at = now() - interval '1 minute' where id in (select id from ids where k in ('t4', 't5'));
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is((select core.act_expire_stale('AA')) >= 2, true, 'the sweep expires a proposed and an approved send');
select is(pg_temp.kept('t4'), 'expired:true:true:true:true:{}:true:true', 'expired (was proposed): the text is gone');
select is(pg_temp.kept('t5'), 'expired:true:true:true:true:{}:true:true', 'expired (was approved): the text is gone');
-- invalidated: directly, by supersede (an edit), and by withdraw is not possible for a person's send
select pg_temp.void(pg_temp.mk('t6', 505));
update act.proposed_actions set status = 'invalidated' where id = (select id from ids where k = 't6');
select is(pg_temp.kept('t6'), 'invalidated:true:true:true:true:{}:true:true', 'invalidated: the text is gone');
select pg_temp.void(pg_temp.mk('t7', 506));
set local role service_role;
select lives_ok(format($$select act.supersede('AA', %L, %L, %L, 1, %L, null, '[]', %L, false)$$, (select id from ids where k = 't7'), pg_temp.tgt(507)::text, pg_temp.pl('CANARY edited text')::text, pg_temp.hash('t8'), pg_temp.uid('owner@example.test')), 'a send can be superseded by an edit of the same connection');
reset role;
select is(pg_temp.kept('t7'), 'invalidated:true:true:true:true:{}:true:true', 'SUPERSEDE: the superseded send is invalidated with its text gone, its ids kept');
select is((select count(*)::int from act.proposed_actions n join act.proposed_actions o on o.superseded_by_id = n.id where o.id = (select id from ids where k = 't7') and n.status = 'proposed' and n.payload ->> 'text' = 'CANARY edited text'), 1, '... and the new send holds the new text while open');
select is((select pg_temp.svc(format($q$select act.supersede('AA', %L, %L, %L, 1, %L, null, '[]', %L, false)$q$, (select id from act.proposed_actions where superseded_by_id is null and id in (select superseded_by_id from act.proposed_actions where id = (select id from ids where k = 't7'))), pg_temp.tgt(508, '00000000-0000-4000-8000-000000039701')::text, pg_temp.pl('another edit')::text, pg_temp.hash('t9'), pg_temp.uid('admin-technical@example.test')))), '42501 act: not_owner', 'a supersede by a person who does not own the connection is refused: not_owner');
select is((select count(*)::int from act.proposed_actions where action_type like 'signal.%' and status in ('verified', 'failed', 'rejected', 'expired', 'invalidated') and (payload_purged_at is null or payload::text like '%CANARY%' or payload <> '{}'::jsonb)), 0, 'no terminal Signal action keeps text or lacks its purge time (every terminal state seen)');
select throws_ok($$update act.proposed_actions set payload = '{"text": "back again"}' where id = (select id from ids where k = 't1')$$, '42501', null, 'a terminal action''s payload cannot be written back with text');
select pg_temp.void(pg_temp.mk('t10', 509));
select throws_ok($$update act.proposed_actions set payload = '{"text": "tampered"}' where id = (select id from ids where k = 't10')$$, '42501', 'act: the payload is immutable', 'an open action''s text cannot be changed');
select throws_ok($$update act.proposed_actions set payload = '{"text": "x", "extra": 1}', payload_purged_at = now() where id = (select id from ids where k = 't10')$$, '42501', 'act: the payload is immutable', 'a forged purge that keeps content is refused');
select lives_ok($$update act.proposed_actions set payload = payload - 'text', payload_purged_at = now() where id = (select id from ids where k = 't10')$$, '... while the exact purge shape (the text key removed) is the one the guard accepts');
select pg_temp.tidy();

-- ---------------------------------------------------------------- the step-up window (signal.* only)
create function pg_temp.attempt(p_kind text, p_age integer) returns text language plpgsql as $$
declare v_k text := 'att' || (select count(*) from ids)::text; v_r text;
begin
  case p_kind
    when 'signal' then perform pg_temp.mk(v_k, 600 + (select count(*)::int from ids));
    when 'email' then
      set local role service_role;
      insert into ids values (v_k, act.propose('AA', 'email.send', '00000000-0000-4000-8000-000000039706', jsonb_build_object('mailbox', 'sg-owner@g.example.test'), jsonb_build_object('fromMailbox', 'sg-owner@g.example.test'), 1, pg_temp.hash(v_k), null, '[]', 'user', pg_temp.uid('owner@example.test'), false));
      reset role;
    when 'teams' then
      set local role service_role;
      insert into ids values (v_k, act.propose('AA', 'teams.chat.send', '00000000-0000-4000-8000-000000039707', jsonb_build_object('chat_id', '19:window@thread.v2', 'client_request_id', pg_temp.rid(700 + (select count(*)::int from ids))), jsonb_build_object('content_type', 'text', 'text', 'x'), 1, pg_temp.hash(v_k), null, '[]', 'user', pg_temp.uid('owner@example.test'), false));
      reset role;
    when 'monday' then
      set local role service_role;
      insert into ids values (v_k, act.propose('AA', 'monday.item.move', '00000000-0000-4000-8000-000000039708', jsonb_build_object('board_id', '9000000001', 'item_id', '9000000101', 'client_request_id', pg_temp.rid(800 + (select count(*)::int from ids))), jsonb_build_object('group_id', 'done', 'before_group_id', 'topics'), 1, pg_temp.hash(v_k), null, '[]', 'user', pg_temp.uid('owner@example.test'), false));
      reset role;
  end case;
  v_r := pg_temp.ta(v_k, 'owner@example.test', 'aal2', p_age);
  perform pg_temp.tidy();
  return case when v_r = 'ok' then 'ok' else 'refused' end;
end $$;
select is(pg_temp.attempt('signal', 200) || ',' || pg_temp.attempt('signal', 400), 'ok,refused', 'Signal window: the default is 300 s (200 s passes, 400 s does not)');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "3600"}');
select is(pg_temp.attempt('signal', 3000) || ',' || pg_temp.attempt('signal', 3700), 'ok,refused', 'Signal window: a company value of 3,600 s is used (3,000 s passes, 3,700 s does not)');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": 28800}');
select is(pg_temp.attempt('signal', 28000) || ',' || pg_temp.attempt('signal', 29000), 'ok,refused', 'Signal window: the value as a JSON number (28,800 s, the D-125 default) works');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "99999"}');
select is(pg_temp.attempt('signal', 43000) || ',' || pg_temp.attempt('signal', 44000), 'ok,refused', 'Signal window: a value above the cap is capped at 43,200 s');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "10"}');
select is(pg_temp.attempt('signal', 200) || ',' || pg_temp.attempt('signal', 400), 'ok,refused', 'Signal window: a value below the floor is raised to 300 s');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "abc"}');
select is(pg_temp.attempt('signal', 200) || ',' || pg_temp.attempt('signal', 400), 'ok,refused', 'Signal window: nonsense falls back to 300 s');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "43200"}');
select is(pg_temp.attempt('email', 400) || ',' || pg_temp.attempt('teams', 400) || ',' || pg_temp.attempt('monday', 400), 'refused,refused,refused', 'UNCHANGED: the Signal window of 43,200 s does not widen the email, Teams or Monday windows (400 s is refused for each)');
select pg_temp.cfg('AA', 'approvals', '{"signal_step_up_max_age_s": "300"}');
select is(pg_temp.attempt('email', 200) || ',' || pg_temp.attempt('teams', 200) || ',' || pg_temp.attempt('monday', 200), 'ok,ok,ok', 'UNCHANGED (positive control): email, Teams and Monday still approve with a recent code (200 s)');
select pg_temp.cfg('AA', 'approvals', '{"teams_step_up_max_age_s": "43200", "monday_step_up_max_age_s": "43200"}');
select is(pg_temp.attempt('signal', 400), 'refused', 'the Teams and Monday windows do not widen the Signal window');
select pg_temp.cfg('AA', 'approvals', '{"teams_step_up_max_age_s": "300", "monday_step_up_max_age_s": "300"}');

-- ---------------------------------------------------------------- comms.signal_record_sent and core.signal_action_recipient (spec 10.4)
create function pg_temp.msgs(p_conn text default '00000000-0000-4000-8000-000000039701') returns integer language sql as $$ select count(*)::integer from comms.signal_messages where connection_id = p_conn::uuid; $$;
-- the recipient reader
select pg_temp.void(pg_temp.mk('rc1', 900));
set local role service_role;
select is((select kind || '/' || peer_ref || '/' || title from core.signal_action_recipient('AA', (select id from ids where k = 'rc1'))), null, 'the recipient is not readable while the send is only proposed');
reset role;
select is(pg_temp.ta('rc1'), 'ok', 'rc1 approved');
set local role service_role;
select is((select kind || '/' || peer_ref || '/' || title from core.signal_action_recipient('AA', (select id from ids where k = 'rc1'))), 'direct/88888888-8888-4888-8888-888888888801/Synthetic Friend', 'the writer reads the recipient of an approved send: kind, account id and title (never a number)');
select is((select count(*)::int from core.signal_action_recipient('BB', (select id from ids where k = 'rc1'))), 0, 'CROSS-COMPANY: the same action named with company BB gives nothing');
select is((select count(*)::int from core.signal_action_recipient('AA', '00000000-0000-4000-8000-0000000000ee')), 0, 'an unknown action gives nothing');
reset role;
select is(pg_temp.tc('rc1'), 'ok', 'rc1 claimed');
set local role service_role;
select is((select count(*)::int from core.signal_action_recipient('AA', (select id from ids where k = 'rc1'))), 1, 'the recipient is readable while the send is executing');
reset role;
-- before the timestamp is recorded, nothing can be recorded
select is(pg_temp.rec('rc1'), 'P0001 signal record sent: no timestamp recorded', 'record sent refuses an action whose bridge timestamp was not recorded yet (a failed send has none)');
select is(pg_temp.msgs(), 0, 'nothing was recorded');
select is(pg_temp.sent('rc1', 'not-a-number') || '|' || pg_temp.rec('rc1'), 'ok|P0001 signal record sent: no timestamp recorded', 'a claim whose external id is not a millisecond timestamp records nothing');
-- success row: sent / every result SUCCESS -> verified
select pg_temp.void(pg_temp.mk('rs1', 901));
select pg_temp.void(pg_temp.ta('rs1'));
select pg_temp.void(pg_temp.tc('rs1'));
select is(pg_temp.sent('rs1', '1767000100001') || '|' || pg_temp.rec('rs1') || '|' || pg_temp.verify('rs1', '1767000100001'), 'ok|ok|ok', 'ROW sent / SUCCESS: the timestamp is recorded, the message is recorded, the action is verified');
select is((select author || '/' || via || '/' || kind || '/' || body || '/' || sent_at_ms::text || '/' || (sent_at = to_timestamp(1767000100.001))::text || '/' || attachment_count::text || '/' || (purge_after > now() + interval '89 days')::text || '/' || coalesce(author_name, '-')
           from comms.signal_messages where connection_id = '00000000-0000-4000-8000-000000039701' and sent_at_ms = 1767000100001), 'self/portal/text/CANARY hello from the portal/1767000100001/true/0/true/-', 'the message is the outgoing text, via portal, author self, with the bridge''s time, kept 90 days');
select is((select (last_message_at = to_timestamp(1767000100.001))::text from comms.signal_conversations where id = '00000000-0000-4000-8000-000000039751'), 'true', 'the conversation''s last message time moved to the sent message');
select is(pg_temp.kept('rs1'), 'verified:true:true:true:true:{}:true:true', 'the action holds no text after verification, the message does (kept by the company''s policy)');
select is(pg_temp.rec('rs1'), 'ok', 'record sent is idempotent: a second call after the action ended and its text was purged returns without error');
select is(pg_temp.msgs(), 1, '... and writes nothing again');
-- partial row: group with some SUCCESS and some failures -> failed / partial, recorded as sent
select pg_temp.void(pg_temp.tp('rs2', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-000000039756', 'client_request_id', pg_temp.rid(902)), pg_temp.pl('CANARY group text')));
select pg_temp.void(pg_temp.ta('rs2'));
select pg_temp.void(pg_temp.tc('rs2'));
select is(pg_temp.sent('rs2', '1767000200002') || '|' || pg_temp.rec('rs2') || '|' || pg_temp.fail('rs2', 'partial'), 'ok|ok|ok', 'ROW partial: the group message is recorded as sent, then the action ends failed / partial');
select is((select body || '/' || via from comms.signal_messages where conversation_id = '00000000-0000-4000-8000-000000039756' and sent_at_ms = 1767000200002), 'CANARY group text/portal', 'the group message is in the group conversation');
select is(pg_temp.kept('rs2'), 'failed:true:true:true:true:{}:true:true', 'the failed / partial action holds no text');
select is((select failure_code from act.proposed_actions where id = (select id from ids where k = 'rs2')), 'partial', '... its code is partial');
-- already_sent row: the first answer again: recorded once
select pg_temp.void(pg_temp.mk('rs3', 903));
select pg_temp.void(pg_temp.ta('rs3'));
select pg_temp.void(pg_temp.tc('rs3'));
select is(pg_temp.sent('rs3', '1767000300003') || '|' || pg_temp.rec('rs3') || '|' || pg_temp.rec('rs3') || '|' || pg_temp.verify('rs3', '1767000300003'), 'ok|ok|ok|ok', 'ROW already_sent: the first answer is recorded once even when record sent is called twice');
select is((select count(*)::int from comms.signal_messages where sent_at_ms = 1767000300003), 1, 'one message row for that timestamp');
-- failure rows: nothing reached the conversation, nothing is recorded
select pg_temp.void(pg_temp.mk('rs4', 904));
select pg_temp.void(pg_temp.ta('rs4'));
select pg_temp.void(pg_temp.tc('rs4'));
select is(pg_temp.rec('rs4') || '|' || pg_temp.fail('rs4', 'recipient_failed'), 'P0001 signal record sent: no timestamp recorded|ok', 'ROWS recipient_failed, not_delivered, rate_limited, refused, not_sent: no timestamp, record sent refuses, the action ends failed with its code');
select is(pg_temp.rec('rs4'), 'P0001 signal record sent: no timestamp recorded', '... and also after the failure nothing can be recorded');
select is((select count(*)::int from comms.signal_messages where conversation_id = '00000000-0000-4000-8000-000000039751'), 2, 'only the two sent messages of S1''s direct conversation exist (rs1 and rs3); none for the failures');
-- the reconciler path: unknown outcome, the lookup says sent
select pg_temp.void(pg_temp.mk('rs5', 905));
select pg_temp.void(pg_temp.ta('rs5'));
select pg_temp.void(pg_temp.tc('rs5'));
alter table act.proposed_actions disable trigger proposed_actions_guard;
update act.proposed_actions set executing_at = now() - interval '2 hours' where id = (select id from ids where k = 'rs5');
alter table act.proposed_actions enable trigger proposed_actions_guard;
select is(pg_temp.sent('rs5', '1767000500005') || '|' || pg_temp.rec('rs5') || '|' || pg_temp.svc(format($q$select core.act_reconcile_verified('AA', %L, '1767000500005', 'accepted')$q$, (select id from ids where k = 'rs5'))), 'ok|ok|ok', 'RECONCILER: sent by lookup: the timestamp, the message and the verification');
select is(pg_temp.st('rs5') || '/' || (select count(*)::int from comms.signal_messages where sent_at_ms = 1767000500005)::text, 'verified/1', '... verified, one message');
-- the reconciler's other rows
select pg_temp.void(pg_temp.mk('rs6', 906));
select pg_temp.void(pg_temp.ta('rs6'));
select pg_temp.void(pg_temp.tc('rs6'));
select is(pg_temp.fail('rs6', 'outcome_unknown'), 'ok', 'RECONCILER: not_sent / outcome_unknown end the action failed; nothing recorded');
select is(pg_temp.msgs(), 4, 'S1 holds exactly the four sent messages (rs1, rs2, rs3, rs5)');
-- refusals
select is(pg_temp.rec('rs1', 'BB'), 'P0002 signal record sent: not found', 'CROSS-COMPANY: record sent for AA''s action through company BB is refused');
select is(pg_temp.svc(format($q$select core.signal_record_sent('AA', %L)$q$, (select id from ids where k = 'v3'))), 'P0002 signal record sent: not found', 'CROSS-COMPANY: record sent in AA for BB''s action is refused');
select is(pg_temp.svc($q$select core.signal_record_sent('AA', '00000000-0000-4000-8000-0000000000ee')$q$), 'P0002 signal record sent: not found', 'an unknown action is refused');
select is(pg_temp.svc($q$select core.signal_record_sent('AA', null)$q$), 'P0002 signal record sent: not found', 'a null action is refused');
select is(pg_temp.svc(format($q$select core.signal_record_sent('AA', %L)$q$, (select id from act.proposed_actions where action_type = 'email.send' limit 1))), 'P0002 signal record sent: not found', 'an action of another type is refused');
-- not kept / conversation gone / text no longer held
select pg_temp.void(pg_temp.mk('rs7', 907));
select pg_temp.void(pg_temp.ta('rs7'));
select pg_temp.void(pg_temp.tc('rs7'));
select pg_temp.gate('messenger_text', false);
select is(pg_temp.sent('rs7', '1767000700007') || '|' || pg_temp.rec('rs7'), 'ok|ok', 'the company stopped keeping text between approval and the send: record sent returns');
select pg_temp.gate('messenger_text', true);
select is((select count(*)::int from comms.signal_messages where sent_at_ms = 1767000700007), 0, '... and keeps nothing (rule 6)');
select is((select metadata ->> 'code' from audit.events where action = 'signal.sent_not_kept' and target = 'action:' || (select id from ids where k = 'rs7')::text), 'not_kept', '... the audit row says only the code');
select pg_temp.void(pg_temp.verify('rs7', '1767000700007'));
select is(pg_temp.rec('rs7'), 'P0001 signal record sent: the text is no longer held', 'after the end, with the message missing, the text can no longer be read: refused');
insert into comms.signal_conversations (id, lane_id, connection_id, kind, peer_ref, title) values
  ('00000000-0000-4000-8000-000000039757', 'AA', '00000000-0000-4000-8000-000000039701', 'direct', '88888888-8888-4888-8888-888888888806', 'Gone Friend');
select pg_temp.void(pg_temp.tp('rs8', jsonb_build_object('conversation_id', '00000000-0000-4000-8000-000000039757', 'client_request_id', pg_temp.rid(908)), pg_temp.pl('CANARY lost conversation')));
select pg_temp.void(pg_temp.ta('rs8'));
select pg_temp.void(pg_temp.svc(format($q$select core.act_claim_execution('AA', %L)$q$, (select id from ids where k = 'rs8'))));
delete from comms.signal_conversations where id = '00000000-0000-4000-8000-000000039757';
select is(pg_temp.sent('rs8', '1767000800008') || '|' || pg_temp.rec('rs8'), 'ok|ok', 'the conversation was purged meanwhile: record sent returns');
select is((select metadata ->> 'code' from audit.events where action = 'signal.sent_not_kept' and target = 'action:' || (select id from ids where k = 'rs8')::text), 'conversation_gone', '... and the audit row says conversation_gone');
select pg_temp.void(pg_temp.verify('rs8', '1767000800008'));
-- the audit rows hold ids, type, hash and codes, never text
select is((select (select array_agg(k order by k) from jsonb_object_keys(metadata) k)::text from audit.events where action = 'signal.sent_recorded' and target = 'action:' || (select id from ids where k = 'rs1')::text), '{connection_id,conversation_id,payload_sha256,sent_at_ms,type}', 'the "sent recorded" audit row holds exactly connection, conversation, hash, time and type');
select is((select count(*)::int from audit.events where (action like 'signal.%' or target like 'action:%') and (metadata::text like '%CANARY%' or target like '%CANARY%')), 0, 'no audit row holds text');
select is((select count(*)::int from act.status_history h where h.action_id in (select id from act.proposed_actions where action_type like 'signal.%') and h::text like '%CANARY%'), 0, 'no status history row of a Signal action holds text');
select is((select count(*)::int from act.execution_claims c where c.action_id in (select id from act.proposed_actions where action_type like 'signal.%') and c::text like '%CANARY%'), 0, 'no execution claim of a Signal action holds text');
select is((select count(*)::int from act.proposed_actions a where action_type like 'signal.%' and status in ('verified', 'failed', 'rejected', 'expired', 'invalidated') and (a.result::text like '%CANARY%' or a.target::text like '%CANARY%' or a.failure_code like '%CANARY%')), 0, 'no result, target or failure code of a finished Signal action holds text');
select is((select count(*)::int from act.status_history h where h.action_id = (select id from ids where k = 'rs2') and h.to_status in ('proposed', 'approved', 'executing', 'failed')), 4, 'the history of one action shows each step (proposed, approved, executing, failed)');

-- ---------------------------------------------------------------- the disconnect purge
select pg_temp.void(pg_temp.tp('pc1', pg_temp.tgt(1000, '00000000-0000-4000-8000-000000039705'), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039705'));
select pg_temp.void(pg_temp.tp('pc2', pg_temp.tgt(1001, '00000000-0000-4000-8000-000000039705'), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039705'));
select pg_temp.void(pg_temp.tp('pc3', pg_temp.tgt(1002, '00000000-0000-4000-8000-000000039705'), pg_temp.pl(), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039705'));
select pg_temp.void(pg_temp.ta('pc2'));
select pg_temp.void(pg_temp.ta('pc3'));
select pg_temp.void(pg_temp.tc('pc3'));
select pg_temp.void(pg_temp.mk('pc4', 1003)); -- another connection of the same company (S1)
select pg_temp.void(pg_temp.tp('pc5', pg_temp.tgt(1004, '00000000-0000-4000-8000-000000039704'), pg_temp.pl(), 'finance-operator@example.test', 'user', '00000000-0000-4000-8000-000000039704', 'BB'));
select is((select pg_temp.svc($q$select core.signal_actions_purge_connection('AA', '00000000-0000-4000-8000-000000039705')$q$)), 'ok', 'the purge runs for S5 (service role)');
select is((select status || ':' || coalesce(failure_code, '-') from act.proposed_actions where id = (select id from ids where k = 'pc1')), 'invalidated:-', 'a proposed send of a disconnected connection is invalidated (nothing was sent, no failure code)');
select is((select status || ':' || coalesce(failure_code, '-') from act.proposed_actions where id = (select id from ids where k = 'pc2')), 'invalidated:-', 'an approved one that was never claimed is invalidated');
select is((select status || ':' || coalesce(failure_code, '-') from act.proposed_actions where id = (select id from ids where k = 'pc3')), 'failed:reconcile_connection_disconnected', 'an executing one ends failed / reconcile_connection_disconnected');
select is((select act.is_unknown_failure(failure_code) from act.proposed_actions where id = (select id from ids where k = 'pc3')), true, '... an UNKNOWN-outcome code (the person is told to check Signal before sending again)');
select is((select outcome from act.execution_claims where action_id = (select id from ids where k = 'pc3')), 'outcome_unknown', '... and its claim says the outcome is unknown');
select is((select count(*)::int from act.proposed_actions where id in (select id from ids where k in ('pc1', 'pc2', 'pc3')) and (payload::text like '%CANARY%' or payload_purged_at is null)), 0, 'the text of all three is purged');
select is((select status from act.proposed_actions where id = (select id from ids where k = 'pc4')), 'proposed', 'another Signal connection of the same company is left alone');
select is((select status from act.proposed_actions where id = (select id from ids where k = 'pc5')), 'proposed', 'CROSS-COMPANY: a connection of another company is left alone');
set local role service_role;
select is((select core.signal_actions_purge_connection('AA', '00000000-0000-4000-8000-000000039705')), 0, 'a second purge closes nothing');
select throws_ok($$select core.signal_actions_purge_connection('BB', '00000000-0000-4000-8000-000000039705')$$, 'P0002', null, 'the purge is lane-checked: another company''s name for the connection is refused');
select throws_ok($$select core.signal_actions_purge_connection('AA', '00000000-0000-4000-8000-000000039706')$$, 'P0002', null, '... and a connection that is not a Signal connection is refused');
select throws_ok($$select core.signal_actions_purge_connection('AA', null)$$, '22004', null, 'the purge needs a company and a connection');
reset role;
-- the whole Disconnect through comms.signal_disconnect (as the owner)
select pg_temp.void(pg_temp.tp('pc6', pg_temp.tgt(1005, '00000000-0000-4000-8000-000000039701'), pg_temp.pl('CANARY disconnect'), 'owner@example.test', 'user', '00000000-0000-4000-8000-000000039701'));
set local role service_role;
select is((select (core.signal_disconnect('AA', '00000000-0000-4000-8000-000000039701') ->> 'actions')::int >= 1), true, 'Disconnect (as the service) closes the open sends of S1 and counts them');
reset role;
select is((select count(*)::int from act.proposed_actions where connection_id = '00000000-0000-4000-8000-000000039701' and status in ('proposed', 'approved', 'executing')), 0, 'no open send of the disconnected connection is left');
select is((select count(*)::int from act.proposed_actions where connection_id = '00000000-0000-4000-8000-000000039701' and payload::text like '%CANARY%'), 0, 'no text of the disconnected connection''s sends is left');
select is(pg_temp.tp('after', pg_temp.tgt(1100), pg_temp.pl()), '23503 act: the connection does not belong to this lane or is disconnected', 'a disconnected connection takes no new proposal');

select * from finish();
rollback;
