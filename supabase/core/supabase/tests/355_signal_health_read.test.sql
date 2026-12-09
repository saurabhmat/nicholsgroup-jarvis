-- T-395 (docs/specs/signal.md 12): core.signal_bridge_health_get, the previous bridge reading for the daily health job. service_role only; one company's row never reaches another company's call.
-- Companies AA and BB, made-up numbers. Every denial has a positive control.
begin;
select plan(13);
\ir helpers/lane_rls.psql

create function pg_temp.svc() returns text language sql as $$ select set_config('request.jwt.claims', '{"role":"service_role"}', true); $$;

insert into core.lanes (code, name, data_plane, enabled) values ('AA', 'Alpha Test', 'core', true), ('BB', 'Beta Test', 'core', true), ('CC', 'Gamma Off', 'core', false);
insert into core.lane_policies (lane_id) values ('AA'), ('BB'), ('CC');
insert into core.memberships (lane_id, user_id, role, views) values ('AA', pg_temp.uid('owner@example.test'), 'owner', '{}');

select ok(has_function_privilege('service_role', 'core.signal_bridge_health_get(text)', 'execute') and not has_function_privilege('authenticated', 'core.signal_bridge_health_get(text)', 'execute') and not has_function_privilege('anon', 'core.signal_bridge_health_get(text)', 'execute'), 'service_role only');
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] and p.provolatile = 's' from pg_proc p where p.oid = 'core.signal_bridge_health_get(text)'::regprocedure), 'security definer, empty search_path, stable');
select is((select string_agg(a, ',' order by a) from (select unnest(proargnames[array_length(proargtypes::oid[], 1) + 1:]) a from pg_proc where oid = 'core.signal_bridge_health_get(text)'::regprocedure) x), 'checked_at,dropped_total,last_error_code,program_released_on,queue_pending,reachable', 'only numbers, a date, a flag and a code come back');

select pg_temp.svc();
set local role service_role;
select is((select count(*)::int from core.signal_bridge_health_get('AA')), 0, 'no reading yet: no row');
select lives_ok($$select core.signal_bridge_health_put('AA', true, '1.2.3', date '2026-12-01', 4, 7, null)$$, 'AA records a reading');
select lives_ok($$select core.signal_bridge_health_put('BB', false, null, null, null, 99, 'unreachable')$$, 'BB records its own reading');
select is((select reachable::text || '/' || dropped_total::text || '/' || queue_pending::text || '/' || program_released_on::text || '/' || coalesce(last_error_code, 'none') from core.signal_bridge_health_get('AA')), 'true/7/4/2026-12-01/none', 'AA reads its own reading');
select is((select reachable::text || '/' || dropped_total::text || '/' || last_error_code from core.signal_bridge_health_get('BB')), 'false/99/unreachable', 'control: BB reads its own reading');
select is((select count(*)::int from core.signal_bridge_health_get('AA') where dropped_total = 99), 0, 'cross-company: a read for AA never returns BB''s numbers');
select lives_ok($$select core.signal_bridge_health_put('AA', true, '1.2.3', date '2026-12-01', 0, 9, null)$$, 'a newer reading replaces the row');
select is((select dropped_total from core.signal_bridge_health_get('AA')), 9, 'still one row, the newer numbers');
select throws_ok($$select * from core.signal_bridge_health_get('CC')$$, '42501', null, 'a disabled company: refused');
select throws_ok($$select * from core.signal_bridge_health_get(null)$$, '42501', null, 'no company: refused');
reset role;

select * from finish();
rollback;
