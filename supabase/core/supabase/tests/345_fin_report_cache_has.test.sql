-- T-334: core.fin_report_cache_has(lane, connection, report, params): the job's "is it cached already?" (ReportCacheStore.has). Service_role only; one boolean.
-- Covered: grants and attributes, one function of the name, true for a key written by core.fin_report_cache_put (writer and reader agree on the key, whatever the
-- key order of params), false for another basis, period, report, connection, another lane's connection (cross-lane, both directions), a missing connection,
-- the cached row of the other lane never answers, null arguments are refused, authenticated at AAL2 and anon cannot execute it. Synthetic rows, rolled back.
begin;
select plan(27);
\ir helpers/lane_rls.psql

update core.lanes set enabled = true where code = 'APK';
delete from fin.report_cache where lane_id in ('PKG', 'APK');
insert into core.connections (id, lane_id, provider, external_account_id, status) values
  ('00000000-0000-4000-8000-000000034501', 'PKG', 'quickbooks', 'realm-t345-a', 'active'),
  ('00000000-0000-4000-8000-000000034502', 'PKG', 'quickbooks', 'realm-t345-b', 'active'),
  ('00000000-0000-4000-8000-000000034503', 'APK', 'quickbooks', 'realm-t345-c', 'active');

select ok(has_function_privilege('service_role', 'core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz)', 'execute')
          and not has_function_privilege('authenticated', 'core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz)', 'execute')
          and not has_function_privilege('anon', 'core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz)', 'execute')
          and not has_function_privilege('public', 'core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz)', 'execute'), 'grants: service_role only');
select ok((select not prosecdef and proconfig = array['search_path=""'] and pg_get_userbyid(proowner) = 'postgres' and provolatile = 's' and prorettype = 'boolean'::regtype
           from pg_proc where oid = 'core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz)'::regprocedure), 'invoker, empty search_path, owner postgres, stable, returns boolean');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'fin_report_cache_has'), 1, 'exactly one function of that name');

-- Written by the writer (as the job does).
set local role service_role;
select core.fin_report_cache_put('PKG', '00000000-0000-4000-8000-000000034501', 'pnl',
  '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}', '{"Header": {}, "Rows": {"Row": []}}', now() - interval '1 hour', now() - interval '1 hour');
select core.fin_report_cache_put('APK', '00000000-0000-4000-8000-000000034503', 'pnl',
  '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "accrual"}', '{"Header": {}, "Rows": {"Row": []}}', now() - interval '1 hour', now() - interval '1 hour');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}'), true, 'true for the key the writer stored');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"method": "cash", "end_date": "2026-11-30", "start_date": "2026-11-01"}'), true, 'true whatever the key order of params (jsonb text is canonical)');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "accrual"}'), false, 'false for the other basis');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-10-01", "end_date": "2026-10-31", "method": "cash"}'), false, 'false for another period');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'balance_sheet', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}'), false, 'false for another report');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034502', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}'), false, 'false for another connection of the lane');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034503', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "accrual"}'), false, 'cross-lane: another lane''s connection asked as this lane is false, although that row exists');
select is(core.fin_report_cache_has('APK', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}'), false, 'cross-lane (reverse): PKG''s connection asked as APK is false, although that row exists');
select is(core.fin_report_cache_has('APK', '00000000-0000-4000-8000-000000034503', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "accrual"}'), true, 'positive control: APK''s own key is true for APK');
select is(core.fin_report_cache_has('APK', '00000000-0000-4000-8000-000000034503', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}'), false, 'APK has not cached the cash basis');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000099999', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}'), false, 'an unknown connection is false, not an error');
select throws_ok($$select core.fin_report_cache_has(null, '00000000-0000-4000-8000-000000034501', 'pnl', '{}')$$, '22004', null, 'a null lane is refused');
select throws_ok($$select core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', null)$$, '22004', null, 'null params are refused');
-- a second copy of the key at another as_of still counts, a disconnected connection keeps answering for its own rows
select core.fin_report_cache_put('PKG', '00000000-0000-4000-8000-000000034501', 'pnl',
  '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}', '{"Header": {}, "Rows": {"Row": []}}', now() - interval '2 hours', now() - interval '2 hours');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}', now() - interval '30 minutes'), false, 'as_of_after: both copies were read before the instant: false');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}', now() - interval '90 minutes'), true, 'as_of_after: one copy (1 hour old) is after the instant: true');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}', null), true, 'as_of_after null: as before');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034503', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "accrual"}', now() - interval '3 hours'), false, 'as_of_after, cross-lane: still false for another lane''s connection');
select is(core.fin_report_cache_has('APK', '00000000-0000-4000-8000-000000034503', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "accrual"}', now() - interval '3 hours'), true, 'as_of_after, positive control: APK''s own row is after the instant');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'fin_report_cache_has' and p.pronargs = 5), 1, 'the only overload has 5 arguments');
select is((select count(*)::int from fin.report_cache where lane_id = 'PKG'), 2, 'fixture: two stored copies (two as_of) of the key');
select is(core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{"start_date": "2026-11-01", "end_date": "2026-11-30", "method": "cash"}'), true, 'still true with two copies');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{}')$$, '42501', null, 'authenticated at AAL2 (a finance owner) cannot execute it');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{}')$$, '42501', null, 'authenticated without the finance view cannot execute it');
reset role;
set local role anon;
select throws_ok($$select core.fin_report_cache_has('PKG', '00000000-0000-4000-8000-000000034501', 'pnl', '{}')$$, '42501', null, 'anon cannot execute it');
reset role;
select * from finish();
rollback;
