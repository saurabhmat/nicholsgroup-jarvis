-- T-398 (docs/specs/signal.md 10.1): core.signal_conversation_ensure, the finder-or-creator of the caller's own DIRECT conversation for "New message" (migration 20261219150000). Companies AA and BB,
-- example.test addresses, made-up ids. Every denial has a positive control. Covered: grants and definition; the owner finds, creates and finds again (one row, same id, title kept); the new row is dated now;
-- the title is cleaned and cut; bad contact (not a UUID, upper case, the connection's own account); another member of the same company, an admin_technical, a viewer, AAL1, anon, another company's owner and
-- an unknown connection are all P0002 and create nothing; a connection of another company named with this company's code; a connection that is not active; text not kept; the 1,000 limit.
begin;
select plan(34);
\ir helpers/lane_rls.psql

insert into core.lanes (code, name, data_plane, enabled) values ('AA', 'Alpha Test', 'core', true), ('BB', 'Beta Test', 'core', true);
insert into core.lane_policies (lane_id, store_messenger_text) values ('AA', true), ('BB', true);
insert into core.lane_config (lane_id, version, config) values ('AA', 1, '{}'), ('BB', 1, '{}');
insert into core.memberships (lane_id, user_id, role, views) values
  ('AA', pg_temp.uid('owner@example.test'), 'owner', '{}'), ('AA', pg_temp.uid('admin-technical@example.test'), 'admin_technical', '{}'), ('AA', pg_temp.uid('viewer@example.test'), 'viewer', '{}'),
  ('BB', pg_temp.uid('finance-operator@example.test'), 'owner', '{}');
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id, signal_number_hint) values
  ('00000000-0000-4000-8000-000000039801', 'AA', 'signal', '11111111-1111-4111-8111-111111111801', 'active', '{"signal_read":true,"signal_send":true}', pg_temp.uid('owner@example.test'), '01'),
  ('00000000-0000-4000-8000-000000039802', 'AA', 'signal', '11111111-1111-4111-8111-111111111802', 'active', '{"signal_read":true,"signal_send":true}', pg_temp.uid('viewer@example.test'), '02'),
  ('00000000-0000-4000-8000-000000039804', 'BB', 'signal', '11111111-1111-4111-8111-111111111804', 'active', '{"signal_read":true,"signal_send":true}', pg_temp.uid('finance-operator@example.test'), '04');

select ok(has_function_privilege('authenticated', 'core.signal_conversation_ensure(text, uuid, text, text, text)', 'execute')
      and not has_function_privilege('anon', 'core.signal_conversation_ensure(text, uuid, text, text, text)', 'execute')
      and not has_function_privilege('service_role', 'core.signal_conversation_ensure(text, uuid, text, text, text)', 'execute'), 'only authenticated may execute it');
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p where p.oid = 'core.signal_conversation_ensure(text, uuid, text, text, text)'::regprocedure), 'security definer with an empty search path');

-- ---------------------------------------------------------------- the owner
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
create temp table made (n int, id uuid);
grant all on made to authenticated;
insert into made select 1, core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222801', E'Friend‮ One');
select ok((select id from made where n = 1) is not null, 'the owner creates the direct conversation and gets its id');
select is((select count(*)::int from core.signal_conversation_list('AA')), 1, 'the owner sees it in their list');
select is((select title from core.signal_conversation_list('AA')), 'Friend One', 'the title keeps its words; the control characters are gone');
insert into made select 2, core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222801', 'Other Name');
select is((select id from made where n = 2), (select id from made where n = 1), 'asking again finds the same conversation');
select is((select count(*)::int from core.signal_conversation_list('AA')), 1, 'still one row');
select is((select title from core.signal_conversation_list('AA')), 'Friend One', 'an existing title is kept');
select ok((select last_message_at > now() - interval '1 minute' from core.signal_conversation_list('AA')), 'the new row is dated now: it is at the top of the list');
insert into made select 3, core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222802', repeat('x', 200));
select is((select length(title) from core.signal_conversation_list('AA') where id = (select id from made where n = 3)), 80, 'a long title is cut at 80');
insert into made select 4, core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222803', E'\u0007\u0001  ');
select is((select title from core.signal_conversation_list('AA') where id = (select id from made where n = 4)), null, 'a title of nothing but control characters and spaces is null');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', 'not-a-uuid', 'x')$$, '22023', null, 'a contact that is not an account id is refused');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-22222222280A', 'x')$$, '22023', null, 'an upper-case account id is refused');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '11111111-1111-4111-8111-111111111801', 'x')$$, '22023', null, 'the connection''s own account is refused');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039802', 'direct', '22222222-2222-4222-8222-222222222810', 'x')$$, 'P0002', null, 'another member''s connection of the same company: not found');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039804', 'direct', '22222222-2222-4222-8222-222222222811', 'x')$$, 'P0002', null, 'another company''s connection: not found');
select throws_ok($$select core.signal_conversation_ensure('BB', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222812', 'x')$$, 'P0002', null, 'my connection with the other company''s code: not found');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-0000000398ff', 'direct', '22222222-2222-4222-8222-222222222813', 'x')$$, 'P0002', null, 'an unknown connection: not found');
insert into made select 5, core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'group', 'Z3JvdXAtb25l', 'Team Chat');
select is((select group_id_kind from (select (kind = 'group') as group_id_kind from core.signal_conversation_list('AA') where id = (select id from made where n = 5)) x), true, 'the owner creates a group conversation');
select is(core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'group', 'Z3JvdXAtb25l', 'x'), (select id from made where n = 5), 'asking for the group again finds it');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'channel', 'Z3JvdXAtb25l', 'x')$$, '22023', null, 'another kind is refused');
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'group', 'not a group id', 'x')$$, '22023', null, 'a group id with spaces is refused');
reset role;
select is((select count(*)::int from comms.signal_conversations where lane_id in ('AA', 'BB')), 4, 'only the owner''s three direct conversations and one group exist (the refusals created nothing)');

-- ---------------------------------------------------------------- other people
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222820', 'x')$$, 'P0002', null, 'an admin_technical cannot create in the owner''s connection');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222821', 'x')$$, 'P0002', null, 'a viewer cannot create in the owner''s connection');
select ok(core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039802', 'direct', '22222222-2222-4222-8222-222222222822', 'Viewer Friend') is not null, 'positive control: the viewer creates in their own connection');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222823', 'x')$$, 'P0002', null, 'AAL1: not found');
reset role;
set local role anon;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222824', 'x')$$, '42501', null, 'anon cannot execute it');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222825', 'x')$$, 'P0002', null, 'the owner of company BB cannot create in company AA');
reset role;
select is((select count(*)::int from comms.signal_conversations where lane_id = 'AA'), 5, 'the refusals created nothing: the owner''s four and the viewer''s one');

-- ---------------------------------------------------------------- states
update core.connections set status = 'reconnect_required' where id = '00000000-0000-4000-8000-000000039801';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222830', 'x')$$, '23503', null, 'a connection unlinked from the phone: not connected');
reset role;
update core.connections set status = 'active' where id = '00000000-0000-4000-8000-000000039801';
update core.lane_policies set store_messenger_text = false where lane_id = 'AA';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222831', 'x')$$, '55000', null, 'text not kept: refused');
reset role;
update core.lane_policies set store_messenger_text = true where lane_id = 'AA';
insert into comms.signal_conversations (lane_id, connection_id, kind, peer_ref, title)
  select 'AA', '00000000-0000-4000-8000-000000039801', 'direct', ('33333333-3333-4333-8333-' || lpad(g::text, 12, '0')), null from generate_series(1, 996) g;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222832', 'x')$$, '54000', null, 'at 1,000 conversations a new one is refused');
select ok(core.signal_conversation_ensure('AA', '00000000-0000-4000-8000-000000039801', 'direct', '22222222-2222-4222-8222-222222222801', null) is not null, 'positive control: an existing one is still found at the limit');
reset role;

select * from finish();
rollback;
