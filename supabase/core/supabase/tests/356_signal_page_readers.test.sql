-- T-396 (docs/specs/signal.md 9.1, 9.2, 11): the three readers behind the Messages page: core.signal_conversation_list and core.signal_message_page (security invoker: row security decides) and core.signal_page_state
-- (definer: the policy flag for a company member, the bridge reading only for the owner of a Signal connection). Companies AA and BB, example.test, made-up ids and texts.
-- Every denial has a positive control. Cross-company: the owner of BB reads nothing of AA through any of the three. Another member of the same company and an admin_technical read nothing of the owner's.
begin;
select plan(45);
\ir helpers/lane_rls.psql

insert into core.lanes (code, name, data_plane, enabled) values ('AA', 'Alpha Test', 'core', true), ('BB', 'Beta Test', 'core', true);
insert into core.lane_policies (lane_id, store_messenger_text) values ('AA', true), ('BB', true);
insert into core.lane_config (lane_id, version, config) values
  ('AA', 1, '{"signal":{"max_accounts_per_person":2,"bridge":{"id":"bridge-1","url":"https://bridge.example.test"}}}'),
  ('BB', 1, '{}');
insert into core.memberships (lane_id, user_id, role, views) values
  ('AA', pg_temp.uid('owner@example.test'), 'owner', '{}'), ('AA', pg_temp.uid('admin-technical@example.test'), 'admin_technical', '{}'), ('AA', pg_temp.uid('viewer@example.test'), 'viewer', '{}'),
  ('BB', pg_temp.uid('finance-operator@example.test'), 'owner', '{}');
-- C1 owner / AA, C2 viewer / AA, C4 BB owner / BB (the admin_technical of AA has NO Signal connection)
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id, signal_number_hint) values
  ('00000000-0000-4000-8000-000000039601', 'AA', 'signal', '11111111-1111-4111-8111-111111111601', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('owner@example.test'), '01'),
  ('00000000-0000-4000-8000-000000039602', 'AA', 'signal', '11111111-1111-4111-8111-111111111602', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('viewer@example.test'), '02'),
  ('00000000-0000-4000-8000-000000039604', 'BB', 'signal', '11111111-1111-4111-8111-111111111604', 'active', '{"signal_read":true,"signal_send":false}', pg_temp.uid('finance-operator@example.test'), '04');
-- conversations: K1 (owner, direct, newest), K2 (owner, group), K3 (viewer), K4 (BB)
insert into comms.signal_conversations (id, lane_id, connection_id, kind, peer_ref, title, last_message_at, read_through) values
  ('00000000-0000-4000-8000-0000000396a1', 'AA', '00000000-0000-4000-8000-000000039601', 'direct', '22222222-2222-4222-8222-222222222601', 'Direct Friend', now() - interval '1 minute', now() - interval '1 hour'),
  ('00000000-0000-4000-8000-0000000396a2', 'AA', '00000000-0000-4000-8000-000000039601', 'group', 'Z3JvdXAtb25l', 'Team Chat', now() - interval '1 day', now()),
  ('00000000-0000-4000-8000-0000000396a3', 'AA', '00000000-0000-4000-8000-000000039602', 'direct', '22222222-2222-4222-8222-222222222603', 'Viewer Friend', now(), null),
  ('00000000-0000-4000-8000-0000000396a4', 'BB', '00000000-0000-4000-8000-000000039604', 'direct', '22222222-2222-4222-8222-222222222604', 'Beta Friend', now(), null);
insert into comms.signal_messages (lane_id, connection_id, conversation_id, author, author_name, sent_at_ms, sent_at, body, kind, attachment_count, expires_at, purge_after, edited_at) values
  -- K1: oldest first in time, newest last
  ('AA', '00000000-0000-4000-8000-000000039601', '00000000-0000-4000-8000-0000000396a1', '22222222-2222-4222-8222-222222222601', 'Direct Friend', 1000, now() - interval '3 hours', 'CANARY-OLD hello there', 'text', 0, null, now() + interval '30 days', null),
  ('AA', '00000000-0000-4000-8000-000000039601', '00000000-0000-4000-8000-0000000396a1', 'self', null, 1001, now() - interval '2 hours', 'CANARY-SELF reply', 'text', 0, null, now() + interval '30 days', now() - interval '90 minutes'),
  ('AA', '00000000-0000-4000-8000-000000039601', '00000000-0000-4000-8000-0000000396a1', '22222222-2222-4222-8222-222222222601', 'Direct Friend', 1002, now() - interval '30 minutes', null, 'view_once', 0, null, now() + interval '30 days', null),
  ('AA', '00000000-0000-4000-8000-000000039601', '00000000-0000-4000-8000-0000000396a1', '22222222-2222-4222-8222-222222222601', 'Direct Friend', 1003, now() - interval '20 minutes', null, 'deleted', 0, null, now() + interval '30 days', null),
  ('AA', '00000000-0000-4000-8000-000000039601', '00000000-0000-4000-8000-0000000396a1', '22222222-2222-4222-8222-222222222601', 'Direct Friend', 1004, now() - interval '10 minutes', null, 'attachment_only', 2, now() + interval '1 hour', now() + interval '30 days', null),
  ('AA', '00000000-0000-4000-8000-000000039601', '00000000-0000-4000-8000-0000000396a1', '22222222-2222-4222-8222-222222222601', 'Direct Friend', 1005, now() - interval '5 minutes', 'CANARY-EXPIRED timer ended', 'text', 0, now() - interval '1 minute', now() + interval '30 days', null),
  -- K2: the owner has read it all
  ('AA', '00000000-0000-4000-8000-000000039601', '00000000-0000-4000-8000-0000000396a2', '22222222-2222-4222-8222-222222222699', 'Group Member', 2000, now() - interval '1 day', 'group text ' || repeat('x', 200), 'text', 0, null, now() + interval '30 days', null),
  -- K3: the viewer's
  ('AA', '00000000-0000-4000-8000-000000039602', '00000000-0000-4000-8000-0000000396a3', '22222222-2222-4222-8222-222222222603', 'Viewer Friend', 3000, now(), 'CANARY-VIEWER private', 'text', 0, null, now() + interval '30 days', null),
  -- K4: company BB
  ('BB', '00000000-0000-4000-8000-000000039604', '00000000-0000-4000-8000-0000000396a4', '22222222-2222-4222-8222-222222222604', 'Beta Friend', 4000, now(), 'CANARY-BB private', 'text', 0, null, now() + interval '30 days', null);
insert into comms.signal_bridge_health (lane_id, checked_at, reachable, program_version, program_released_on, queue_pending, dropped_total, last_error_code) values
  ('AA', now(), true, '1.2.3', date '2026-12-01', 0, 3, null), ('BB', now(), false, '1.2.3', date '2026-10-01', 0, 9, 'unreachable');

-- ---------------------------------------------------------------- grants and definitions
select ok(has_function_privilege('authenticated', 'core.signal_conversation_list(text, integer)', 'execute') and has_function_privilege('authenticated', 'core.signal_message_page(text, uuid, integer)', 'execute') and has_function_privilege('authenticated', 'core.signal_page_state(text)', 'execute'), 'authenticated may call the three readers');
select ok(not has_function_privilege('anon', 'core.signal_conversation_list(text, integer)', 'execute') and not has_function_privilege('anon', 'core.signal_message_page(text, uuid, integer)', 'execute') and not has_function_privilege('anon', 'core.signal_page_state(text)', 'execute')
      and not has_function_privilege('service_role', 'core.signal_conversation_list(text, integer)', 'execute') and not has_function_privilege('service_role', 'core.signal_message_page(text, uuid, integer)', 'execute') and not has_function_privilege('service_role', 'core.signal_page_state(text)', 'execute'), 'neither anon nor service_role');
select ok((select bool_and(not p.prosecdef and p.proconfig = array['search_path=""'] and p.provolatile = 's') from pg_proc p where p.oid in ('core.signal_conversation_list(text, integer)'::regprocedure, 'core.signal_message_page(text, uuid, integer)'::regprocedure)), 'the two list readers are security INVOKER (row security decides), stable, empty search_path');
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] and p.provolatile = 's' from pg_proc p where p.oid = 'core.signal_page_state(text)'::regprocedure), 'the state reader is security definer, stable, empty search_path');
select is((select string_agg(a, ',' order by a) from (select unnest(proargnames[array_length(proargtypes::oid[], 1) + 1:]) a from pg_proc where oid = 'core.signal_message_page(text, uuid, integer)'::regprocedure) x),
  'attachment_count,author_name,body,edited_at,expires_at,from_self,id,kind,sent_at,via', 'the message reader''s columns: no account id, no connection, no raw author');
select is((select string_agg(a, ',' order by a) from (select unnest(proargnames[array_length(proargtypes::oid[], 1) + 1:]) a from pg_proc where oid = 'core.signal_page_state(text)'::regprocedure) x),
  'checked_at,dropped_total,keeps_text,last_error_code,program_released_on,reachable', 'the state reader: a flag, numbers, a date and a code only');

-- ---------------------------------------------------------------- the owner (AA)
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.signal_conversation_list('AA')), 2, 'the owner lists exactly their own two conversations');
select is((select array_agg(title order by last_message_at desc) from core.signal_conversation_list('AA')), array['Direct Friend', 'Team Chat'], 'newest first');
select is((select unread from core.signal_conversation_list('AA') where title = 'Direct Friend'), true, 'unread: messages of the other person after the read marker');
select is((select unread from core.signal_conversation_list('AA') where title = 'Team Chat'), false, 'read: nothing after the marker');
select is((select preview_kind || '/' || preview_from_self::text || '/' || preview_timed::text from core.signal_conversation_list('AA') where title = 'Direct Friend'), 'attachment_only/false/true', 'the preview is the newest message that has not expired (the timer-ended text is skipped); a timed message is marked');
select is((select preview_text from core.signal_conversation_list('AA') where title = 'Direct Friend'), null, 'an attachment-only preview carries no text');
select is((select length(preview_text) from core.signal_conversation_list('AA') where title = 'Team Chat'), 120, 'the preview text is cut at 120 characters');
select is((select count(*)::int from core.signal_conversation_list('AA', 1)), 1, 'the limit applies');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1')), 5, 'five messages of the direct conversation (the one past its timer is not returned)');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1') where body like 'CANARY-EXPIRED%'), 0, 'a message past its timer is not returned');
select is((select array_agg(kind order by sent_at desc) from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1')), array['attachment_only', 'deleted', 'view_once', 'text', 'text'], 'newest first');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1') where kind in ('view_once', 'deleted', 'attachment_only') and body is not null), 0, 'a view-once, deleted or attachment-only message never has a body');
select is((select body from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1') where from_self), 'CANARY-SELF reply', 'positive control: the text of a text message comes back, and from_self marks the caller''s own');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1') where edited_at is not null), 1, 'the edited time comes back');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1', 2)), 2, 'the limit applies to messages too');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a3')), 0, 'the viewer''s conversation: nothing for the owner of the company');
select is((select count(*)::int from core.signal_message_page('BB', '00000000-0000-4000-8000-0000000396a4')), 0, 'company BB''s conversation: nothing');
select is((select count(*)::int from core.signal_message_page('BB', '00000000-0000-4000-8000-0000000396a1')), 0, 'the right conversation with the wrong company code: nothing');
select is((select count(*)::int from core.signal_conversation_list('BB')), 0, 'the owner of AA lists nothing in BB');
reset role;

-- ---------------------------------------------------------------- other members of the same company
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select array_agg(title) from core.signal_conversation_list('AA')), array['Viewer Friend'], 'another member lists only their own conversation');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1')), 0, 'another member of the company cannot read the owner''s conversation');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a3')), 1, 'positive control: they read their own');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.signal_conversation_list('AA')), 0, 'an admin_technical lists nothing (no connection of their own)');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1')), 0, 'an admin_technical cannot read the owner''s conversation');
reset role;

-- ---------------------------------------------------------------- another company
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select is((select array_agg(title) from core.signal_conversation_list('BB')), array['Beta Friend'], 'positive control: the owner of BB lists their own');
select is((select count(*)::int from core.signal_conversation_list('AA')), 0, 'cross-company: the owner of BB lists nothing of AA');
select is((select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1')), 0, 'cross-company: the owner of BB cannot read an AA conversation');
reset role;

-- ---------------------------------------------------------------- no second factor, anonymous
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select count(*)::int from core.signal_conversation_list('AA')) + (select count(*)::int from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1')), 0, 'missing MFA (AAL1): nothing');
reset role;
set local role anon;
select throws_ok($$select * from core.signal_conversation_list('AA')$$, '42501', null, 'anon cannot call the list');
select throws_ok($$select * from core.signal_message_page('AA', '00000000-0000-4000-8000-0000000396a1')$$, '42501', null, 'anon cannot call the messages');
select throws_ok($$select * from core.signal_page_state('AA')$$, '42501', null, 'anon cannot call the state');
reset role;

-- ---------------------------------------------------------------- the state reader
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select keeps_text::text || '/' || reachable::text || '/' || dropped_total::text || '/' || program_released_on::text from core.signal_page_state('AA')), 'true/true/3/2026-12-01', 'the owner of a connection gets the policy flag and AA''s own bridge reading');
select is((select count(*)::int from core.signal_page_state('BB')), 0, 'cross-company: the owner of AA gets no row for BB');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select keeps_text::text || '/' || coalesce(reachable::text, 'none') || '/' || coalesce(dropped_total::text, 'none') from core.signal_page_state('AA')), 'true/none/none', 'a member without a connection gets the policy flag and no bridge reading');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from core.signal_page_state('AA')), 0, 'cross-company: the owner of BB gets no row for AA');
select is((select reachable::text || '/' || dropped_total::text from core.signal_page_state('BB')), 'false/9', 'positive control: BB''s own reading');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select count(*)::int from core.signal_page_state('AA')), 0, 'missing MFA (AAL1): no row');
reset role;
update core.lane_policies set store_messenger_text = false where lane_id = 'AA';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select keeps_text from core.signal_page_state('AA')), false, 'the policy flag follows the company''s policy');
select is((select count(*)::int from core.signal_page_state(null)), 0, 'no company: no row');
reset role;

select * from finish();
rollback;
