-- T-328: core.inbox_messages(..., p_connection uuid default null): the Inbox list for ONE mailbox.
-- Personas (seed): admin-technical is admin_technical in PKG and has TWO Google mailboxes there (A and B); owner is owner in PKG and APK with one
-- mailbox in each; viewer is a viewer in PKG with one mailbox; finance-operator has no own_mail view; outsider has no membership.
-- Every denial has a positive control beside it. All data is synthetic and rolled back.
begin;
select plan(52);
\ir helpers/lane_rls.psql

update core.lanes set enabled = true where code = 'APK';
delete from comms.message_index where lane_id in ('PKG', 'APK');

insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values
  ('00000000-0000-4000-8000-000000034301', 'PKG', 'google', 'mbx-a@example.test', 'active', '{}', pg_temp.uid('admin-technical@example.test')),
  ('00000000-0000-4000-8000-000000034302', 'PKG', 'google', 'mbx-b@example.test', 'active', '{}', pg_temp.uid('admin-technical@example.test')),
  ('00000000-0000-4000-8000-000000034303', 'PKG', 'google', 'owner-box@example.test', 'active', '{}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000034304', 'APK', 'google', 'owner-apk@example.test', 'active', '{}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000034305', 'PKG', 'quickbooks', 'realm-t328', 'active', '{}', null),
  ('00000000-0000-4000-8000-000000034306', 'PKG', 'google', 'viewer-box@example.test', 'active', '{}', pg_temp.uid('viewer@example.test')),
  ('00000000-0000-4000-8000-000000034307', 'APK', 'google', 'admin-apk@example.test', 'active', '{}', pg_temp.uid('admin-technical@example.test'));

-- A: a1..a6 (a1 newest), B: b1..b4, interleaved by time; a3 and b2 have the same time as each other (paging splits equal times by message id).
insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, subject, received_at, is_read, is_important, folder, labels, deleted, source_updated_at) values
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a1', 'ta1', 'x@x.test', 'A one',   '2026-11-20 12:00Z', false, true,  'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034302', 'google', 'b1', 'tb1', 'x@x.test', 'B one',   '2026-11-20 11:00Z', false, false, 'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a2', 'ta2', 'x@x.test', 'A two',   '2026-11-20 10:00Z', true,  false, 'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a3', 'ta3', 'x@x.test', 'A three', '2026-11-20 09:00Z', false, false, 'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034302', 'google', 'b2', 'tb2', 'x@x.test', 'B two',   '2026-11-20 09:00Z', false, true,  'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a4', 'ta4', 'x@x.test', 'A four',  '2026-11-20 08:00Z', true,  true,  'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034302', 'google', 'b3', 'tb3', 'x@x.test', 'B three', '2026-11-20 07:00Z', true,  false, 'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a5', 'ta5', 'x@x.test', 'A five',  '2026-11-20 06:00Z', false, false, 'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034302', 'google', 'b4', 'tb4', 'x@x.test', 'B four',  '2026-11-20 05:00Z', false, false, 'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a6', 'ta6', 'x@x.test', 'A six',   '2026-11-20 04:00Z', false, true,  'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a-del', 'tad', 'x@x.test', 'A deleted', '2026-11-20 13:00Z', false, true, 'INBOX', '{}', true, now()),
  ('PKG', '00000000-0000-4000-8000-000000034301', 'google', 'a-sent', 'tas', 'x@x.test', 'A sent folder', '2026-11-20 13:00Z', false, true, 'SENT', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034303', 'google', 'o1', 'to1', 'x@x.test', 'Owner PKG one', '2026-11-20 12:30Z', false, true, 'INBOX', '{}', false, now()),
  ('PKG', '00000000-0000-4000-8000-000000034306', 'google', 'v1', 'tv1', 'x@x.test', 'Viewer one', '2026-11-20 12:40Z', false, true, 'INBOX', '{}', false, now()),
  ('APK', '00000000-0000-4000-8000-000000034304', 'google', 'oa1', 'toa1', 'x@x.test', 'Owner APK one', '2026-11-20 12:10Z', false, true, 'INBOX', '{}', false, now()),
  ('APK', '00000000-0000-4000-8000-000000034307', 'google', 'sa1', 'tsa1', 'x@x.test', 'Admin APK (not a member)', '2026-11-20 12:20Z', false, true, 'INBOX', '{}', false, now());

-- ---------------------------------------------------------------- the function list and grants
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'inbox_messages'), 1, 'exactly one core.inbox_messages exists (no overload)');
select is((select pg_get_function_identity_arguments(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'inbox_messages'),
          'p_lane text, p_filter text, p_before timestamp with time zone, p_before_id text, p_limit integer, p_connection uuid', 'the argument list: the old five, then p_connection');
select ok(has_function_privilege('authenticated', 'core.inbox_messages(text, text, timestamptz, text, integer, uuid)', 'execute')
          and not has_function_privilege('anon', 'core.inbox_messages(text, text, timestamptz, text, integer, uuid)', 'execute')
          and not has_function_privilege('service_role', 'core.inbox_messages(text, text, timestamptz, text, integer, uuid)', 'execute')
          and not has_function_privilege('public', 'core.inbox_messages(text, text, timestamptz, text, integer, uuid)', 'execute'), 'grants as before: authenticated only');
select ok((select not prosecdef and provolatile = 's' and proconfig = array['search_path=""'] and pg_get_userbyid(proowner) = 'postgres' from pg_proc where oid = 'core.inbox_messages(text, text, timestamptz, text, integer, uuid)'::regprocedure),
          'security invoker, stable, empty search_path, owner postgres, as before');

-- ---------------------------------------------------------------- admin-technical: two mailboxes in one company
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
-- the set the function returned before this change for this fixture (verified against the old function before the migration was applied)
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all')), array['a1', 'b1', 'a2', 'b2', 'a3', 'a4', 'b3', 'a5', 'b4', 'a6'], 'no p_connection: the same rows in the same order as before');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', null, null, 50, null)), array['a1', 'b1', 'a2', 'b2', 'a3', 'a4', 'b3', 'a5', 'b4', 'a6'], 'p_connection => null: the same');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'unread')), array['a1', 'b1', 'b2', 'a3', 'a5', 'b4', 'a6'], 'no p_connection, unread: as before');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'important', null, null, 3)), array['a1', 'b2', 'a4'], 'no p_connection, important, limit 3: as before');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', '2026-11-20 10:00Z', 'a2', 3)), array['b2', 'a3', 'a4'], 'no p_connection, paging: as before');
select is((select array_agg(message_id) from core.inbox_messages(p_lane => 'PKG', p_filter => 'all', p_limit => 3)), array['a1', 'b1', 'a2'], 'the three-argument call by name (loadInbox, assistant tool) still resolves');
select is((select array_agg(message_id) from core.inbox_messages(p_lane => 'PKG', p_filter => 'all', p_limit => 2, p_before => '2026-11-20 10:00Z', p_before_id => 'a2')), array['b2', 'a3'], 'the five-argument call by name still resolves');
select is((select array_agg(message_id) from core.inbox_messages(p_lane => 'PKG', p_filter => 'all', p_limit => 2, p_before => '2026-11-20 10:00Z', p_before_id => 'a2', p_connection => '00000000-0000-4000-8000-000000034302')), array['b2', 'b3'], 'the six-argument call by name resolves');

select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')), array['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], 'own mailbox A: only A''s rows');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034302')), array['b1', 'b2', 'b3', 'b4'], 'own mailbox B: only B''s rows');
select is((select array_agg(message_id order by received_at desc, message_id desc) from (
             select * from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')
             union all select * from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034302')) u),
          (select array_agg(message_id) from core.inbox_messages('PKG', 'all')), 'A''s rows and B''s rows together are exactly the full list');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'unread', null, null, 50, '00000000-0000-4000-8000-000000034301')), array['a1', 'a3', 'a5', 'a6'], 'filter unread with A');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'unread', null, null, 50, '00000000-0000-4000-8000-000000034302')), array['b1', 'b2', 'b4'], 'filter unread with B');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'important', null, null, 50, '00000000-0000-4000-8000-000000034301')), array['a1', 'a4', 'a6'], 'filter important with A');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'important', null, null, 50, '00000000-0000-4000-8000-000000034302')), array['b2'], 'filter important with B');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301') where message_id in ('a-del', 'a-sent')), null, 'a deleted message and a message of another folder stay out, with a connection too');
-- paging inside one mailbox: pages of 2 over A: a1 a2 | a3 a4 | a5 a6 | none
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', null, null, 2, '00000000-0000-4000-8000-000000034301')), array['a1', 'a2'], 'A, page 1');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', '2026-11-20 10:00Z', 'a2', 2, '00000000-0000-4000-8000-000000034301')), array['a3', 'a4'], 'A, page 2 continues in A (b2 at the same time as a3 is not in it)');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', '2026-11-20 08:00Z', 'a4', 2, '00000000-0000-4000-8000-000000034301')), array['a5', 'a6'], 'A, page 3');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', '2026-11-20 04:00Z', 'a6', 2, '00000000-0000-4000-8000-000000034301')), 0, 'A, page 4: nothing left, no row twice, none lost');
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', '2026-11-20 09:00Z', 'b2', 2, '00000000-0000-4000-8000-000000034302')), array['b3', 'b4'], 'B, paging from a row with the same time as an A row');

-- denial: another person's mailbox in the same company (owner's PKG mailbox, viewer's mailbox), with controls
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034303')), 0, 'OTHER PERSON: another person''s mailbox in the same company (owner) returns zero rows');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034306')), 0, 'OTHER PERSON: the viewer''s mailbox returns zero rows');
select is((select count(*)::int from core.inbox_messages('PKG', 'all') where connection_id in ('00000000-0000-4000-8000-000000034303', '00000000-0000-4000-8000-000000034306')), 0, 'control: the full call without the parameter does not show those mailboxes either');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')), 6, 'control: his own mailbox A returns its 6 rows');
-- denial: cross-lane
select is((select count(*)::int from core.inbox_messages('APK', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')), 0, 'CROSS-LANE: his own PKG mailbox A asked for under company APK (he is no APK member) returns zero rows');
select is((select count(*)::int from core.inbox_messages('APK', 'all', null, null, 50, '00000000-0000-4000-8000-000000034307')), 0, 'CROSS-LANE: his APK mailbox under APK, where he is no member, returns zero rows');
select is((select count(*)::int from core.inbox_messages('APK', 'all')), 0, 'control: the call without the parameter shows him nothing in APK');
-- denial: unknown id, another kind
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, 'ffffffff-ffff-4fff-8fff-ffffffffffff')), 0, 'a random uuid returns zero rows');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034305')), 0, 'a QuickBooks connection id returns zero rows');
select is((select count(*)::int from core.inbox_messages('PKG', 'all')), 10, 'control: the full list still has its 10 rows');
select throws_ok($$select * from core.inbox_messages('PKG', 'spam', null, null, 50, '00000000-0000-4000-8000-000000034301')$$, '22023', null, 'an unknown filter is still refused with a connection');
select throws_ok($$select * from core.inbox_messages('PKG', 'all', null, null, 101, '00000000-0000-4000-8000-000000034301')$$, '22023', null, 'more than 100 rows is still refused with a connection');
select throws_ok($$select * from core.inbox_messages('PKG', 'all', '2026-11-20 10:00Z', null, 50, '00000000-0000-4000-8000-000000034301')$$, '22023', null, 'paging needs both cursor parts with a connection');
reset role;

-- ---------------------------------------------------------------- owner: one mailbox in each of two companies
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select array_agg(message_id) from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034303')), array['o1'], 'owner: own PKG mailbox under PKG returns its row');
select is((select array_agg(message_id) from core.inbox_messages('APK', 'all', null, null, 50, '00000000-0000-4000-8000-000000034304')), array['oa1'], 'control: owner''s own APK mailbox under APK returns its row');
select is((select count(*)::int from core.inbox_messages('APK', 'all', null, null, 50, '00000000-0000-4000-8000-000000034303')), 0, 'CROSS-LANE: owner''s own PKG mailbox with p_lane = APK returns zero rows (he is a member of both)');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034304')), 0, 'CROSS-LANE: owner''s own APK mailbox with p_lane = PKG returns zero rows');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')), 0, 'OTHER PERSON: owner asking for the admin''s mailbox A returns zero rows (the control above shows the admin gets 6)');
reset role;

-- ---------------------------------------------------------------- AAL1, anon, roles without the mail view, outsider, a disabled company: as today
select pg_temp.claims('admin-technical@example.test', 'aal1');
set local role authenticated;
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')), 0, 'AAL1: his own mailbox returns zero rows (as the call without it)');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')), 6, 'control: the same call at AAL2 returns 6');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')), 0, 'a role without the mail view: zero rows with a connection (as without)');
reset role;
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')) + (select count(*)::int from core.inbox_messages('PKG', 'all')), 0, 'a person who is not a member at all: zero rows with a connection and without');
reset role;
-- anon: no execute right (as before)
set local role anon;
select throws_ok($$select * from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')$$, '42501', null, 'anon cannot call it (permission denied), as before');
reset role;
-- a disabled company: PKG disabled, then the admin gets what the call without the parameter gives
update core.lanes set enabled = false where code = 'PKG';
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.inbox_messages('PKG', 'all')), 0, 'a disabled company: the call without the parameter shows nothing (pinned: today''s behaviour)');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034301')) + (select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034302')), 0, 'a disabled company: his own mailboxes with a connection show nothing either');
select is((select count(*)::int from core.inbox_messages('PKG', 'all', null, null, 50, '00000000-0000-4000-8000-000000034303')), 0, 'a disabled company: another person''s mailbox still returns zero rows');
reset role;
update core.lanes set enabled = true where code = 'PKG';
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.inbox_messages('PKG', 'all')), 10, 'control: with the company enabled again the list has its 10 rows');
reset role;

select * from finish();
rollback;
