-- T-393 (docs/specs/signal.md 7, 8.2): Signal in the portal. Covered: the provider and policy fields, the owner-only rule and the number hint, the pending placeholder, the account limit (D0024) and
-- one Signal account in one company (D-23), core.signal_connection_ids, admins reading health columns only, comms.signal_ingest (not kept, wrong company, inactive connection, malformed batch, dedupe,
-- edit, delete for everyone, view-once, expiry timer, unlinked), RLS (owner only at AAL2: another member, an admin_technical, the company's owner and another company read nothing), mark read,
-- the record-sent stub, purge (timer, retention, policy off, disconnected), disconnect, the bridge health writer and the bridge secret store. Every denial has a positive control.
-- Companies AA and BB, example.test, made-up ids only. The "no UPDATE or DELETE without a top-level WHERE" rule (PostgREST safeupdate) is proven for every function of the new migration by 315.
begin;
select plan(184);
\ir helpers/lane_rls.psql

create function pg_temp.svc() returns text language sql as $$ select set_config('request.jwt.claims', '{"role":"service_role"}', true); $$;
-- event builders (Signal wire shapes, packages/signal-wire)
create function pg_temp.m(p_conn uuid, p_kind text, p_peer text, p_author text, p_ms bigint, p_text text, p_flags jsonb default '{"view_once":false,"sticker":false,"unsupported":false}', p_exp int default 0, p_att int default 0, p_name text default 'Friend Name')
returns jsonb language sql as $$
  select jsonb_build_object('kind', p_kind, 'event_id', p_conn::text || ':' || p_author || ':' || p_ms || ':' || p_kind, 'connection_id', p_conn,
    'conversation', jsonb_build_object('kind', 'direct', 'aci', p_peer), 'author_aci', p_author, 'author_name', p_name, 'sent_at', p_ms, 'text', p_text,
    'expires_in_s', p_exp, 'attachment_count', p_att, 'flags', p_flags);
$$;
create function pg_temp.g(p_conn uuid, p_group text, p_author text, p_ms bigint, p_text text) returns jsonb language sql as $$
  select pg_temp.m(p_conn, 'message', '22222222-2222-4222-8222-222222222299', p_author, p_ms, p_text)
         || jsonb_build_object('conversation', jsonb_build_object('kind', 'group', 'group_id', p_group, 'group_name', 'Team Chat'));
$$;
create function pg_temp.ed(p_conn uuid, p_peer text, p_author text, p_ms bigint, p_target bigint, p_text text) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'edit', 'event_id', p_conn::text || ':' || p_author || ':' || p_ms || ':edit', 'connection_id', p_conn,
    'conversation', jsonb_build_object('kind', 'direct', 'aci', p_peer), 'author_aci', p_author, 'sent_at', p_ms, 'target_sent_at', p_target, 'text', p_text);
$$;
create function pg_temp.rd(p_conn uuid, p_peer text, p_author text, p_ms bigint, p_target bigint) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'remote_delete', 'event_id', p_conn::text || ':' || p_author || ':' || p_ms || ':remote_delete', 'connection_id', p_conn,
    'conversation', jsonb_build_object('kind', 'direct', 'aci', p_peer), 'author_aci', p_author, 'sent_at', p_ms, 'target_sent_at', p_target);
$$;
create function pg_temp.ul(p_conn uuid, p_ms bigint) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'unlinked', 'event_id', p_conn::text || ':self:' || p_ms || ':unlinked', 'connection_id', p_conn);
$$;
-- the answer of a call as one string (sqlstate or the result), so a refusal and a success compare in one assertion
create function pg_temp.ingest(p_lane text, p_conn uuid, p_events jsonb) returns text language plpgsql as $$
begin
  return (select (comms.signal_ingest(p_lane, p_conn, p_events))::text);
exception when others then return 'E' || sqlstate;
end $$;

-- ---------------------------------------------------------------- setup: companies AA and BB
insert into core.lanes (code, name, data_plane, enabled) values ('AA', 'Alpha Test', 'core', true), ('BB', 'Beta Test', 'core', true);
insert into core.lane_policies (lane_id) values ('AA'), ('BB');
insert into core.lane_config (lane_id, version, config) values
  ('AA', 1, '{"signal":{"max_accounts_per_person":2,"bridge":{"id":"bridge-1","url":"https://bridge.example.test"}}}'),
  ('BB', 1, '{}');
insert into core.memberships (lane_id, user_id, role, views) values
  ('AA', pg_temp.uid('owner@example.test'), 'owner', '{}'), ('AA', pg_temp.uid('admin-technical@example.test'), 'admin_technical', '{}'), ('AA', pg_temp.uid('viewer@example.test'), 'viewer', '{}'),
  ('BB', pg_temp.uid('finance-operator@example.test'), 'owner', '{}');
-- C1 owner / AA, C2 viewer / AA, C3 admin_technical / AA, C4 BB owner / BB
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id, signal_number_hint) values
  ('00000000-0000-4000-8000-000000039301', 'AA', 'signal', '11111111-1111-4111-8111-111111111101', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('owner@example.test'), '01'),
  ('00000000-0000-4000-8000-000000039302', 'AA', 'signal', '11111111-1111-4111-8111-111111111102', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'), '02'),
  ('00000000-0000-4000-8000-000000039303', 'AA', 'signal', '11111111-1111-4111-8111-111111111103', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('admin-technical@example.test'), '03'),
  ('00000000-0000-4000-8000-000000039304', 'BB', 'signal', '11111111-1111-4111-8111-111111111104', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('finance-operator@example.test'), '04');
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values
  ('00000000-0000-4000-8000-000000039307', 'AA', 'google', 'owner@g.example.test', 'active', '{}', pg_temp.uid('owner@example.test'));

-- ---------------------------------------------------------------- schema, grants, policy fields
select ok((select bool_and(relrowsecurity) from pg_class where oid in ('comms.signal_conversations'::regclass, 'comms.signal_messages'::regclass, 'comms.signal_bridge_health'::regclass, 'core.signal_bridge_secrets'::regclass)), 'RLS is on for the three Signal tables and the private secret map');
select ok(not has_table_privilege('authenticated', 'comms.signal_messages', 'insert, update, delete, truncate') and not has_table_privilege('authenticated', 'comms.signal_conversations', 'insert, update, delete, truncate')
          and not has_table_privilege('authenticated', 'comms.signal_bridge_health', 'insert, update, delete, truncate') and not has_table_privilege('service_role', 'comms.signal_messages', 'select, insert, update, delete')
          and not has_any_column_privilege('authenticated', 'core.signal_bridge_secrets', 'select, insert, update') and not has_any_column_privilege('anon', 'comms.signal_messages', 'select'), 'no write grant to authenticated, no table grant to service_role or anon, the secret map is private');
select ok(has_function_privilege('service_role', 'comms.signal_ingest(text, uuid, jsonb)', 'execute') and not has_function_privilege('authenticated', 'comms.signal_ingest(text, uuid, jsonb)', 'execute') and not has_function_privilege('anon', 'comms.signal_ingest(text, uuid, jsonb)', 'execute')
          and has_function_privilege('service_role', 'core.signal_purge(text)', 'execute') and not has_function_privilege('authenticated', 'core.signal_purge(text)', 'execute')
          and has_function_privilege('authenticated', 'core.signal_mark_read(text, uuid, timestamptz)', 'execute') and not has_function_privilege('anon', 'core.signal_mark_read(text, uuid, timestamptz)', 'execute') and not has_function_privilege('service_role', 'core.signal_mark_read(text, uuid, timestamptz)', 'execute')
          and has_function_privilege('authenticated', 'core.signal_bridge_secret_store(text, text, text, text)', 'execute') and not has_function_privilege('service_role', 'core.signal_bridge_secret_store(text, text, text, text)', 'execute') and not has_function_privilege('anon', 'core.signal_bridge_secret_store(text, text, text, text)', 'execute'),
          'execute grants: ingest and purge service only, mark read and secret store authenticated only, nothing for anon');
select ok((select bool_and(prosecdef and proconfig = array['search_path=""']) from pg_proc where oid in ('comms.signal_ingest(text, uuid, jsonb)'::regprocedure, 'comms.signal_record_sent(text, uuid)'::regprocedure, 'comms.signal_mark_read(text, uuid, timestamptz)'::regprocedure,
          'comms.signal_purge(text)'::regprocedure, 'comms.signal_disconnect(text, uuid)'::regprocedure, 'core.signal_bridge_secret_store(text, text, text, text)'::regprocedure, 'core.signal_connection_ids(uuid, text)'::regprocedure)), 'the writers are security definer with an empty search_path');
select is((select store_messenger_text::text || '/' || messenger_text_retention_days from core.lane_policies where lane_id = 'AA'), 'false/90', 'policy defaults: text not kept, 90 days');
select throws_ok($$update core.lane_policies set messenger_text_retention_days = 0 where lane_id = 'BB'$$, '23514', null, 'retention 0 is refused');
select throws_ok($$update core.lane_policies set messenger_text_retention_days = 366 where lane_id = 'BB'$$, '23514', null, 'retention 366 is refused');
select lives_ok($$update core.lane_policies set messenger_text_retention_days = 1 where lane_id = 'BB'$$, 'retention 1 is accepted');
select lives_ok($$update core.lane_policies set messenger_text_retention_days = 365 where lane_id = 'BB'$$, 'retention 365 is accepted');
update core.lane_policies set messenger_text_retention_days = 90 where lane_id = 'BB';
select lives_ok($$update core.lane_policies set write_actions_allowed = array['signal_send', 'teams_send'] where lane_id = 'BB'$$, 'signal_send is accepted in write_actions_allowed');
select throws_ok($$update core.lane_policies set write_actions_allowed = array['signal_post'] where lane_id = 'BB'$$, '23514', null, 'another class is still refused');
update core.lane_policies set write_actions_allowed = '{}' where lane_id = 'BB';

-- ---------------------------------------------------------------- provider, owner, account, hint, features
select ok((select pg_get_constraintdef(oid) like '%signal%' from pg_constraint where conrelid = 'core.connections'::regclass and conname = 'connections_provider_check'), 'core.connections accepts signal');
select ok((select pg_get_constraintdef(oid) like '%signal%' from pg_constraint where conrelid = 'core.webhook_events'::regclass and conname = 'webhook_events_provider_check'), 'core.webhook_events accepts signal');
select ok((select pg_get_constraintdef(oid) not like '%signal%' from pg_constraint where conrelid = 'core.oauth_states'::regclass and conname = 'oauth_states_provider_check'), 'core.oauth_states does not (a link is a QR code, never an OAuth connect)');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features) values ('AA', 'signal', '11111111-1111-4111-8111-111111111150', 'active', '{"signal_read":true,"signal_send":false}')$$, '23514', null, 'a Signal row without an owner is refused');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('AA', 'signal', '+15555550100', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'))$$, '23514', null, 'a phone number is not an account id');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('AA', 'signal', '11111111-1111-4111-8111-11111111115A', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'))$$, '23514', null, 'an upper-case account id is refused (lower-case UUID only)');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('AA', 'signal', 'pending:00000000-0000-4000-8000-000000039399', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'))$$, '23514', null, 'the pending placeholder is refused on a row that is not pending');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('AA', 'signal', '11111111-1111-4111-8111-111111111151', 'pending', '{"signal_read":true}', pg_temp.uid('viewer@example.test'))$$, '23514', null, 'both features keys are always written');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id, signal_number_hint) values ('AA', 'signal', '11111111-1111-4111-8111-111111111152', 'pending', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'), '123')$$, '23514', null, 'the hint is two digits');
select throws_ok($$update core.connections set signal_number_hint = '12' where id = '00000000-0000-4000-8000-000000039307'$$, '23514', null, 'a hint on a non-Signal row is refused');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, owner_user_id) values ('AA', 'quickbooks', 'realm-t393', 'active', pg_temp.uid('viewer@example.test'))$$, '23514', null, 'a QuickBooks row still cannot carry an owner');
-- the pending row (the QR code is shown before the account is known) and the one allowed replacement of its placeholder
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values
  ('00000000-0000-4000-8000-000000039306', 'AA', 'signal', 'pending:00000000-0000-4000-8000-000000039306', 'pending', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'));
select lives_ok($$update core.connections set external_account_id = '11111111-1111-4111-8111-111111111106', signal_number_hint = '06' where id = '00000000-0000-4000-8000-000000039306'$$, 'a pending Signal row gets its account id and hint once');
select throws_ok($$update core.connections set external_account_id = '11111111-1111-4111-8111-111111111116' where id = '00000000-0000-4000-8000-000000039306'$$, '42501', null, 'the account id cannot change again');
select throws_ok($$update core.connections set signal_number_hint = '16' where id = '00000000-0000-4000-8000-000000039306'$$, '42501', null, 'the number hint cannot change');
select throws_ok($$update core.connections set external_account_id = '11111111-1111-4111-8111-111111111117' where id = '00000000-0000-4000-8000-000000039301'$$, '42501', null, 'the account id of an active row cannot change');
select throws_ok($$update core.connections set owner_user_id = pg_temp.uid('owner@example.test') where id = '00000000-0000-4000-8000-000000039302'$$, '42501', null, 'the owner cannot change');
select throws_ok($$update core.connections set provider = 'google' where id = '00000000-0000-4000-8000-000000039302'$$, '42501', null, 'the provider cannot change');
select lives_ok($$insert into core.webhook_events (lane_id, connection_id, provider, event_id, event_type, payload_hash) values ('AA', '00000000-0000-4000-8000-000000039301', 'signal', 'evt-signal-1', 'message', repeat('a', 64))$$, 'a webhook receipt of provider signal is accepted');

-- ---------------------------------------------------------------- the account limit and one account in one company
select is((select core.signal_account_limit('AA')), 2, 'AA allows 2 Signal accounts per person (its settings)');
select is((select core.signal_account_limit('BB')), 1, 'BB has no setting: 1');
select is((select core.signal_account_limit('ZZ')), 1, 'an unknown company: 1 (fail closed)');
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values
  ('00000000-0000-4000-8000-000000039305', 'AA', 'signal', '11111111-1111-4111-8111-111111111105', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('admin-technical@example.test'));
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('AA', 'signal', '11111111-1111-4111-8111-111111111108', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('admin-technical@example.test'))$$, 'D0024', null, 'limit 2: a third usable Signal connection of one person is refused');
select lives_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('AA', 'signal', '11111111-1111-4111-8111-111111111109', 'pending', '{"signal_read":true,"signal_send":false}', pg_temp.uid('admin-technical@example.test'))$$, 'a pending row does not count');
select throws_ok($$update core.connections set status = 'active' where external_account_id = '11111111-1111-4111-8111-111111111109'$$, 'D0024', null, 'but it cannot become usable beyond the limit');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('BB', 'signal', '11111111-1111-4111-8111-111111111110', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('finance-operator@example.test'))$$, 'D0024', null, 'limit 1 in BB: a second usable connection is refused');
select lives_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('BB', 'signal', '11111111-1111-4111-8111-111111111111', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'))$$, 'control: another person can connect in BB (the limit is per person)');
select throws_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('BB', 'signal', '11111111-1111-4111-8111-111111111101', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('owner@example.test'))$$, '23505', null, 'D-23: the account of C1 (usable in AA) cannot be usable in BB');
delete from core.connections where lane_id = 'BB' and external_account_id = '11111111-1111-4111-8111-111111111111';

-- ---------------------------------------------------------------- who sees which connection
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.signal_connection_ids(pg_temp.uid('owner@example.test'), 'AA')), array['00000000-0000-4000-8000-000000039301']::uuid[], 'signal_connection_ids: the owner''s own connection');
select is((select core.signal_connection_ids(pg_temp.uid('viewer@example.test'), 'AA')), '{}'::uuid[], 'asking for another person returns nothing');
select is((select array_agg(id order by id) from core.connections where provider = 'signal'), array['00000000-0000-4000-8000-000000039301']::uuid[], 'the company owner reads only their OWN Signal row through core.connections (not the viewer''s, not the admin''s, nothing of BB)');
select is((select signal_number_hint from core.connections where id = '00000000-0000-4000-8000-000000039301'), '01', '...with its number hint');
select ok((select count(*) from core.connections where provider = 'google') = 1, 'control: the lane-wide branch still shows the owner''s non-Signal rows');
select is((select count(*)::int from core.signal_connections_health('AA')), 6, 'signal_connections_health: the owner of the company reads the health of all six Signal rows of AA');
select is((select count(*)::int from core.signal_connections_health('BB')), 0, 'cross-company: nothing of BB');
select ok(not exists (select 1 from pg_proc p, unnest(p.proargnames) n where p.oid = 'core.signal_connections_health(text)'::regprocedure and n in ('external_account_id', 'signal_number_hint')), 'the health function has no account id and no hint column');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select array_agg(external_account_id order by external_account_id) from core.connections where provider = 'signal'), array['11111111-1111-4111-8111-111111111103', '11111111-1111-4111-8111-111111111105', '11111111-1111-4111-8111-111111111109'], 'admin_technical reads only their own Signal rows through the table (three: two usable, one pending)');
select is((select count(*)::int from core.signal_connections_health('AA')), 6, 'but the health function shows every Signal row of the company');
select is((select count(*)::int from core.connections where provider = 'google'), 1, 'control: admin_technical still reads the health of a non-Signal row of another person');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.signal_connections_health('AA')), 0, 'a viewer has no connections view: no health row');
select is((select count(*)::int from core.connections where provider = 'signal'), 2, 'a viewer reads their own two Signal rows (one pending-turned-active placeholder row and C2)');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.signal_connections_health('AA')), 0, 'cross-company: the BB owner reads no health row of AA');
select is((select count(*)::int from core.signal_connections_health('BB')), 1, 'control: they read their own company''s');
select is((select count(*)::int from core.connections where provider = 'signal' and lane_id = 'AA'), 0, 'cross-company: no Signal row of AA through the table');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal1');
set local role authenticated;
select is((select count(*)::int from core.signal_connections_health('AA')) + (select count(*)::int from core.connections), 0, 'AAL1: nothing');
select is((select core.signal_connection_ids(pg_temp.uid('admin-technical@example.test'), 'AA')), '{}'::uuid[], 'AAL1: no connection ids');
reset role;
set local role anon;
select throws_ok($$select id from core.connections$$, '42501', null, 'anon cannot read core.connections');
select throws_ok($$select * from core.signal_connections_health('AA')$$, '42501', null, 'anon cannot call the health function');
reset role;

-- ---------------------------------------------------------------- ingest: refusals first (the policy does not keep text yet)
select pg_temp.svc();
set local role service_role;
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'hello one'))),
  '{"status": "not_kept", "accepted": []}', 'text is not kept: not_kept');
reset role;
select is((select count(*)::int from comms.signal_messages) + (select count(*)::int from comms.signal_conversations), 0, '...and nothing was written');
update core.lane_policies set store_messenger_text = true where lane_id in ('AA', 'BB');
select pg_temp.svc();
set local role service_role;
select is(pg_temp.ingest('BB', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'x'))), 'EP0002', 'cross-company: AA''s connection named with company BB is refused');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039304', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039304', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'x'))), 'EP0002', 'cross-company: BB''s connection named with company AA is refused');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039399', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039399', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'x'))), 'EP0002', 'an unknown connection is refused (the same answer)');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039306', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039306', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'x'))), 'EP0002', 'a connection that is not active (the viewer''s second row is pending) is refused');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039307', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039307', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'x'))), 'EP0002', 'a connection of another provider is refused');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', '[]'::jsonb), 'E22023', 'an empty batch is refused');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', (select jsonb_agg(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000000 + g, 't')) from generate_series(1, 51) g)), 'E22023', 'a batch of 51 is refused');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'good'), pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000002, 'bad') || '{"extra":1}')), 'E22023', 'one malformed event (an extra key) refuses the whole batch');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039302', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'x'))), 'E22023', 'an event naming another connection is malformed');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', 'not-a-uuid', '22222222-2222-4222-8222-222222222201', 1000000000001, 'x'))), 'E22023', 'a bad account id is malformed');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, repeat('x', 10019)))), 'E22023', 'a text over the cut length is malformed');
reset role;
select is((select count(*)::int from comms.signal_messages), 0, 'no refusal wrote a row');

-- ---------------------------------------------------------------- ingest: messages, dedupe, edit, delete, view-once, timer
select pg_temp.svc();
set local role service_role;
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(
    pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'CANARY-SIGNAL-TEXT one'),
    pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000002, 'second', p_exp => 3600),
    pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000003, 'SECRET VIEW ONCE', '{"view_once":true,"sticker":false,"unsupported":false}'),
    pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000004, null, p_att => 2),
    pg_temp.m('00000000-0000-4000-8000-000000039301', 'sent_elsewhere', '22222222-2222-4222-8222-222222222201', 'self', 1000000000005, 'written on the phone'),
    pg_temp.g('00000000-0000-4000-8000-000000039301', 'R3JvdXBJZEJhc2U2NA==', '22222222-2222-4222-8222-222222222202', 1000000000006, 'group hello'))) :: jsonb ->> 'status', 'ok', 'a batch of six events is accepted');
select is((comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000001, 'CANARY-SIGNAL-TEXT one'))))::text,
  '{"status": "ok", "accepted": ["00000000-0000-4000-8000-000000039301:22222222-2222-4222-8222-222222222201:1000000000001:message"]}', 'dedupe: the same event again is accepted and writes nothing');
reset role;
select is((select count(*)::int from comms.signal_messages where connection_id = '00000000-0000-4000-8000-000000039301'), 6, 'six messages, not seven');
select is((select count(*)::int from comms.signal_conversations where connection_id = '00000000-0000-4000-8000-000000039301'), 2, 'two conversations (a person and a group)');
select is((select title from comms.signal_conversations where kind = 'group' and connection_id = '00000000-0000-4000-8000-000000039301'), 'Team Chat', 'the group''s name is its title');
select is((select body from comms.signal_messages where sent_at_ms = 1000000000001), 'CANARY-SIGNAL-TEXT one', 'the text is kept when the policy says so');
select ok((select purge_after between now() + interval '89 days' and now() + interval '91 days' from comms.signal_messages where sent_at_ms = 1000000000001), 'purge_after is received_at plus the retention days');
select ok((select expires_at between now() + interval '59 minutes' and now() + interval '61 minutes' from comms.signal_messages where sent_at_ms = 1000000000002), 'a disappearing message gets expires_at from its timer');
select is((select kind || '/' || coalesce(body, 'NULL') from comms.signal_messages where sent_at_ms = 1000000000003), 'view_once/NULL', 'view-once is never kept (no text)');
select is((select kind || '/' || attachment_count from comms.signal_messages where sent_at_ms = 1000000000004), 'attachment_only/2', 'an attachment-only message has no text');
select is((select via || '/' || author from comms.signal_messages where sent_at_ms = 1000000000005), 'phone/self', 'a message written on the phone is marked phone, author self');
-- edit and delete for everyone
select pg_temp.svc();
set local role service_role;
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.ed('00000000-0000-4000-8000-000000039301', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000010, 1000000000001, 'edited text')))$$, 'an edit is accepted');
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.ed('00000000-0000-4000-8000-000000039301', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000011, 1000000000777, 'edit of an unknown message')))$$, 'an edit of a message that was never kept is accepted and ignored');
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.rd('00000000-0000-4000-8000-000000039301', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222202', 1000000000012, 1000000000002)))$$, 'a delete sent by someone else is accepted');
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.rd('00000000-0000-4000-8000-000000039301', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000013, 1000000000002)))$$, 'a delete by the author is accepted');
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.ed('00000000-0000-4000-8000-000000039301', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000014, 1000000000002, 'edit after delete')))$$, 'an edit after a delete is accepted and ignored');
reset role;
select is((select body from comms.signal_messages where sent_at_ms = 1000000000001), 'edited text', 'edit: the text is replaced');
select ok((select edited_at is not null from comms.signal_messages where sent_at_ms = 1000000000001), '...and marked edited');
select is((select count(*)::int from comms.signal_messages where body like 'edit of an unknown%' or body like 'edit after delete%'), 0, 'an edit of an unknown or deleted message adds nothing');
select is((select kind || '/' || coalesce(body, 'NULL') from comms.signal_messages where sent_at_ms = 1000000000002), 'deleted/NULL', 'delete for everyone: the row stays, the text is gone');
select is((select count(*)::int from comms.signal_messages), 6, 'edits and deletes add no rows');

-- ---------------------------------------------------------------- the audit rows hold ids and counts only
select ok((select count(*) from audit.events where action = 'signal.ingested') >= 1, 'ingest is audited');
select is((select count(*)::int from audit.events where action like 'signal.%' and (metadata::text ilike '%CANARY%' or coalesce(target, '') ilike '%CANARY%' or metadata::text like '%edited text%' or metadata::text like '%11111111-1111%' or metadata::text like '%22222222-2222%')), 0, 'no audit row holds text, a name or an account id');
select is((select array_agg(k order by k) from (select distinct jsonb_object_keys(metadata) k from audit.events where action = 'signal.ingested') x), array['deletes', 'duplicates', 'edits', 'events', 'new', 'unlinked'], 'the ingest audit keys are counts only');

-- ---------------------------------------------------------------- a second person's rows, another company's rows, then who can read what
select pg_temp.svc();
set local role service_role;
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039302', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039302', 'message', '22222222-2222-4222-8222-222222222203', '22222222-2222-4222-8222-222222222203', 1000000000021, 'viewer private text')))$$, 'the viewer''s connection gets a message');
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039303', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039303', 'message', '22222222-2222-4222-8222-222222222204', '22222222-2222-4222-8222-222222222204', 1000000000022, 'admin private text')))$$, 'the admin''s connection gets a message');
select lives_ok($$select comms.signal_ingest('BB', '00000000-0000-4000-8000-000000039304', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039304', 'message', '22222222-2222-4222-8222-222222222205', '22222222-2222-4222-8222-222222222205', 1000000000023, 'company BB text')))$$, 'company BB''s connection gets a message');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from comms.signal_messages), 6, 'the owner reads exactly their own six messages');
select is((select count(*)::int from comms.signal_messages where body like 'viewer%' or body like 'admin%' or body like 'company BB%'), 0, 'not the viewer''s, not the admin''s, not company BB''s (even as owner of the company)');
select is((select count(*)::int from comms.signal_conversations), 2, 'the owner reads their own two conversations');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select array_agg(body) from comms.signal_messages), array['viewer private text'], 'another member of the same company reads only their own message');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select array_agg(body) from comms.signal_messages), array['admin private text'], 'an admin_technical reads only their own, not the owner''s six');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select is((select array_agg(body) from comms.signal_messages), array['company BB text'], 'cross-company: a member of BB reads BB''s own and nothing of AA');
select is((select count(*)::int from comms.signal_conversations where lane_id = 'AA'), 0, '...no AA conversation');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select count(*)::int from comms.signal_messages) + (select count(*)::int from comms.signal_conversations), 0, 'missing MFA (AAL1): nothing');
reset role;
set local role anon;
select throws_ok($$select id from comms.signal_messages$$, '42501', null, 'anon cannot read the messages');
select throws_ok($$select id from comms.signal_conversations$$, '42501', null, 'anon cannot read the conversations');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$insert into comms.signal_messages (lane_id, connection_id, conversation_id, author, sent_at_ms, sent_at, kind, purge_after) select lane_id, connection_id, id, 'self', 5, now(), 'text', now() from comms.signal_conversations limit 1$$, '42501', null, 'the owner cannot insert a message');
select throws_ok($$update comms.signal_messages set body = 'x' where true$$, '42501', null, 'the owner cannot update a message');
select throws_ok($$delete from comms.signal_conversations where true$$, '42501', null, 'the owner cannot delete a conversation');
select throws_ok($$select * from core.signal_bridge_secrets$$, '42501', null, 'the secret map is not readable');
select throws_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', '[]')$$, '42501', null, 'an authenticated user cannot call ingest (even the owner of the connection)');
reset role;

-- ---------------------------------------------------------------- mark read
create temp table convs on commit drop as select id, kind from comms.signal_conversations where connection_id = '00000000-0000-4000-8000-000000039301';
grant all on convs to public;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now() - interval '1 hour')) is not null, true, 'the owner marks a conversation read');
select ok((select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now() - interval '2 hours')) > now() - interval '90 minutes', 'never backwards: an older time returns the current mark');
select throws_ok($$select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now() + interval '6 minutes')$$, '22023', null, 'not more than 5 minutes ahead');
select lives_ok($$select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now() + interval '4 minutes')$$, 'control: 4 minutes ahead is accepted');
select throws_ok($$select core.signal_mark_read('BB', (select id from convs where kind = 'direct'), now())$$, 'P0002', null, 'the wrong company for the conversation: not found');
reset role;
select ok((select read_through > now() + interval '3 minutes' from comms.signal_conversations where id = (select id from convs where kind = 'direct')), 'the stored mark moved forward');
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now())$$, 'P0002', null, 'another member of the company cannot mark the owner''s conversation');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now())$$, 'P0002', null, 'an admin_technical cannot either');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now())$$, 'P0002', null, 'cross-company: nor a member of BB');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select throws_ok($$select core.signal_mark_read('AA', (select id from convs where kind = 'direct'), now())$$, 'P0002', null, 'AAL1: not found');
reset role;
set local role anon;
select throws_ok($$select core.signal_mark_read('AA', '00000000-0000-4000-8000-000000000001', now())$$, '42501', null, 'anon cannot call mark read');
reset role;

-- ---------------------------------------------------------------- the record-sent stub, the health writer
select pg_temp.svc();
set local role service_role;
-- T-397 (changed on purpose): comms.signal_record_sent has its body now (357 tests it); the stub's 0A000 refusal is gone, an unknown action is the one answer P0002
select throws_ok($$select core.signal_record_sent('AA', '00000000-0000-4000-8000-000000000001')$$, 'P0002', null, 'comms.signal_record_sent refuses an unknown action (it was a stub that refused everything before T-397)');
select lives_ok($$select core.signal_bridge_health_put('AA', true, '0.13.9', '2026-12-01', 3, 0, null)$$, 'the service writes the company''s bridge health');
select throws_ok($$select core.signal_bridge_health_put('AA', true, '0.13.9', '2026-12-01', -1, 0, null)$$, '23514', null, 'a negative queue is refused');
select throws_ok($$select core.signal_bridge_health_put('ZZ', true, null, null, null, null, null)$$, '42501', null, 'an unknown company is refused');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_record_sent('AA', '00000000-0000-4000-8000-000000000001')$$, '42501', null, 'authenticated cannot call record sent');
select throws_ok($$select core.signal_bridge_health_put('AA', true, null, null, null, null, null)$$, '42501', null, 'authenticated cannot write the health');
select is((select count(*)::int from comms.signal_bridge_health), 1, 'the owner of the company reads its bridge health');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from comms.signal_bridge_health), 1, 'so does admin_technical (the connections view)');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from comms.signal_bridge_health), 0, 'a viewer does not');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from comms.signal_bridge_health), 0, 'cross-company: the BB owner reads nothing of AA''s health');
reset role;

-- ---------------------------------------------------------------- purge: timer, retention, policy off, disconnected; other company untouched
update comms.signal_messages set purge_after = now() - interval '1 day' where sent_at_ms = 1000000000004;
update comms.signal_messages set expires_at = now() - interval '1 minute' where sent_at_ms = 1000000000005;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_purge('AA')$$, '42501', null, 'authenticated cannot purge');
reset role;
select pg_temp.svc();
set local role service_role;
select is((select core.signal_purge('BB')), '{"messages": 0, "conversations": 0}'::jsonb, 'purging BB touches nothing of AA (and nothing in BB is due)');
select throws_ok($$select core.signal_purge('ZZ')$$, '42501', null, 'an unknown company is refused');
select is((select core.signal_purge('AA')), '{"messages": 2, "conversations": 0}'::jsonb, 'purge by retention (purge_after) and by timer (expires_at): two messages, no conversation emptied');
reset role;
select is((select count(*)::int from comms.signal_messages where connection_id = '00000000-0000-4000-8000-000000039301'), 4, 'four messages remain of the owner''s');
-- the group's only message ages out: the empty conversation goes too
update comms.signal_messages set purge_after = now() - interval '1 second' where sent_at_ms = 1000000000006;
select pg_temp.svc();
set local role service_role;
select is((select core.signal_purge('AA')), '{"messages": 1, "conversations": 1}'::jsonb, 'an emptied conversation is deleted with its last message');
reset role;
-- the policy turns false: every message of the company goes, BB''s stays
update core.lane_policies set store_messenger_text = false where lane_id = 'AA';
select pg_temp.svc();
set local role service_role;
select is((select core.signal_purge('AA')), '{"messages": 5, "conversations": 3}'::jsonb, 'policy off: every kept message and conversation of the company is deleted');
reset role;
select is((select count(*)::int from comms.signal_messages), 1, 'company BB''s message is untouched (cross-company)');
select is((select count(*)::int from audit.events where action = 'signal.purged' and metadata::text like '%CANARY%'), 0, 'purge audit rows carry counts only');
-- a disconnected connection's rows are purged even while the policy keeps text
update core.lane_policies set store_messenger_text = true where lane_id in ('AA', 'BB');
select pg_temp.svc();
set local role service_role;
select lives_ok($$select comms.signal_ingest('BB', '00000000-0000-4000-8000-000000039304', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039304', 'message', '22222222-2222-4222-8222-222222222205', '22222222-2222-4222-8222-222222222205', 1000000000024, 'second BB text')))$$, 'BB gets another message');
reset role;
update core.connections set status = 'disconnected' where id = '00000000-0000-4000-8000-000000039304';
select pg_temp.svc();
set local role service_role;
select is((select core.signal_purge('BB')), '{"messages": 2, "conversations": 1}'::jsonb, 'a disconnected connection''s rows are purged');
reset role;
update core.connections set status = 'active' where id = '00000000-0000-4000-8000-000000039304';

-- ---------------------------------------------------------------- disconnect
select pg_temp.svc();
set local role service_role;
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039301', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039301', 'message', '22222222-2222-4222-8222-222222222201', '22222222-2222-4222-8222-222222222201', 1000000000031, 'after the purge')))$$, 'the owner''s connection gets a message again');
select lives_ok($$select comms.signal_ingest('AA', '00000000-0000-4000-8000-000000039302', jsonb_build_array(pg_temp.m('00000000-0000-4000-8000-000000039302', 'message', '22222222-2222-4222-8222-222222222203', '22222222-2222-4222-8222-222222222203', 1000000000032, 'viewer again')))$$, 'and the viewer''s');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_disconnect('AA', '00000000-0000-4000-8000-000000039302')$$, 'P0002', null, 'another member of the company cannot disconnect the viewer''s connection');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_disconnect('AA', '00000000-0000-4000-8000-000000039301')$$, 'P0002', null, 'an admin_technical cannot disconnect the owner''s connection');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_disconnect('AA', '00000000-0000-4000-8000-000000039301')$$, 'P0002', null, 'cross-company: nor a member of BB (company AA)');
select throws_ok($$select core.signal_disconnect('BB', '00000000-0000-4000-8000-000000039301')$$, 'P0002', null, '...nor with their own company named');
reset role;
select is((select count(*)::int from comms.signal_messages where connection_id in ('00000000-0000-4000-8000-000000039301', '00000000-0000-4000-8000-000000039302')) || '/' || (select string_agg(status, ',' order by id) from core.connections where id in ('00000000-0000-4000-8000-000000039301', '00000000-0000-4000-8000-000000039302')), '2/active,active', 'none of the refused calls changed anything');
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select core.signal_disconnect('AA', '00000000-0000-4000-8000-000000039302')), '{"actions": 0, "messages": 1, "conversations": 1}'::jsonb, 'the owner of a connection disconnects it: counts returned');
reset role;
select is((select count(*)::int from comms.signal_messages where connection_id = '00000000-0000-4000-8000-000000039302') + (select count(*)::int from comms.signal_conversations where connection_id = '00000000-0000-4000-8000-000000039302'), 0, 'disconnect deletes everything of the connection');
select is((select status from core.connections where id = '00000000-0000-4000-8000-000000039302'), 'disconnected', '...and marks it disconnected');
select is((select count(*)::int from comms.signal_messages where connection_id = '00000000-0000-4000-8000-000000039301'), 1, 'control: the other connection''s message is still there');
select is((select metadata from audit.events where action = 'signal.disconnected' order by id desc limit 1), '{"actions": 0, "messages": 1, "conversations": 1}'::jsonb, 'the disconnect audit row holds counts only');
select pg_temp.svc();
set local role service_role;
select is((select core.signal_disconnect('AA', '00000000-0000-4000-8000-000000039301')), '{"actions": 0, "messages": 1, "conversations": 1}'::jsonb, 'service_role can disconnect any connection of the company');
select throws_ok($$select core.signal_disconnect('BB', '00000000-0000-4000-8000-000000039301')$$, 'P0002', null, 'but not through another company''s name');
select is((select core.signal_actions_purge_connection('AA', '00000000-0000-4000-8000-000000039303')), 0, 'no signal.* action exists before T-397');
reset role;
select lives_ok($$insert into core.connections (lane_id, provider, external_account_id, status, features, owner_user_id) values ('BB', 'signal', '11111111-1111-4111-8111-111111111101', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'))$$, 'after a disconnect the account is free: it can be linked in another company');

-- ---------------------------------------------------------------- unlinked
select pg_temp.svc();
set local role service_role;
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039303', jsonb_build_array(pg_temp.ul('00000000-0000-4000-8000-000000039303', 1000000000041))) :: jsonb ->> 'status', 'ok', 'an unlinked event is accepted');
select is(pg_temp.ingest('AA', '00000000-0000-4000-8000-000000039303', jsonb_build_array(pg_temp.ul('00000000-0000-4000-8000-000000039303', 1000000000042))), 'EP0002', 'afterwards the connection is no longer active: refused');
reset role;
select is((select status from core.connections where id = '00000000-0000-4000-8000-000000039303'), 'reconnect_required', 'unlinked sets reconnect_required');

-- ---------------------------------------------------------------- the bridge secrets
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('a', 43), repeat('b', 43))$$, 'admin_technical stores the pair');
reset role;
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'AA' and generation = 'current'), 2, 'two current secrets (to, from)');
select is((select count(*)::int from vault.secrets where name like 'signal_bridge:AA:%'), 2, '...in the Vault');
select ok((select bool_and(d.decrypted_secret in (repeat('a', 43), repeat('b', 43))) from core.signal_bridge_secrets s join vault.decrypted_secrets d on d.id = s.vault_secret_id where s.lane_id = 'AA'), 'the Vault holds the values given');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('c', 43), repeat('d', 43))$$, 'the owner replaces the pair');
reset role;
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'AA' and generation = 'previous' and valid_until between now() + interval '29 minutes' and now() + interval '31 minutes'), 2, 'the old pair is kept for 30 minutes');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('e', 43), repeat('f', 43))$$, 'a third pair');
reset role;
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'AA') || '/' || (select count(*)::int from vault.secrets where name like 'signal_bridge:AA:%'), '4/4', 'the oldest pair is forgotten: two current, two previous, four Vault secrets');
select is((select count(*)::int from vault.decrypted_secrets where name like 'signal_bridge:AA:%' and decrypted_secret in (repeat('a', 43), repeat('b', 43))), 0, '...the first pair is gone from the Vault');
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('g', 43), repeat('h', 43))$$, '42501', null, 'a viewer cannot store secrets');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('g', 43), repeat('h', 43))$$, '42501', null, 'cross-company: the owner of BB cannot store AA''s secrets');
select throws_ok($$select core.signal_bridge_secret_store('BB', 'bridge-1', repeat('g', 43), repeat('h', 43))$$, '22023', null, 'control: for their own company the call gets past the role check and stops at the settings (no bridge id in BB''s settings)');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal1');
set local role authenticated;
select throws_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('g', 43), repeat('h', 43))$$, '42501', null, 'AAL1: refused');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_bridge_secret_store('AA', 'bridge-2', repeat('g', 43), repeat('h', 43))$$, '22023', null, 'a bridge id that is not the company''s setting is refused');
select throws_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', 'short', repeat('h', 43))$$, '22023', null, 'a short secret is refused');
select throws_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('g', 43), repeat('g', 43))$$, '22023', null, 'the two directions must differ');
reset role;
set local role anon;
select throws_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('g', 43), repeat('h', 43))$$, '42501', null, 'anon cannot call it');
reset role;
select is((select count(*)::int from audit.events where action like 'signal.bridge%' and (metadata::text ~ '[a-f]{20}' or target ~ '[a-f]{20}')), 0, 'no audit row holds a secret');
select is((select count(*)::int from audit.events where action = 'signal.bridge_secrets_stored' and target = 'bridge:bridge-1'), 3, 'three audit rows name the bridge id only');

select * from finish();
rollback;
