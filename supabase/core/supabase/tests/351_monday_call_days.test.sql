-- T-378 (docs/specs/tasks-monday.md 7.5): work.monday_call_days and core.monday_calls_add / core.monday_calls_today.
-- Covered: RLS on, one select policy for authenticated only, lane_id; anon and authenticated cannot write or call the functions; service_role may call them and nothing else;
-- an owner and a viewer with the projects view read their own company's count; a member without the view reads nothing; CROSS-LANE denial (a member of PKG reads no APK row);
-- AAL1 reads nothing; adding is per company and per UTC day; bad lane and bad counts are refused; the table holds counts only. Synthetic data only. Everything rolls back.
begin;
select plan(28);
\ir helpers/lane_rls.psql

update core.lanes set enabled = true where code = 'APK';
delete from core.memberships where lane_id = 'APK' and user_id = pg_temp.uid('owner@example.test');
update core.memberships set views = array['finance', 'projects'] where lane_id = 'PKG' and user_id = pg_temp.uid('viewer@example.test');
insert into core.memberships (lane_id, user_id, role, views) values ('APK', pg_temp.uid('viewer@example.test'), 'owner', '{}');

create function pg_temp.run(p_email text, p_aal text, p_sql text, p_role text default 'authenticated') returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.claims(p_email, p_aal);
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
    v := 'ok';
  exception when others then v := sqlstate;
  end;
  reset role;
  return v;
end;
$$;
create function pg_temp.cnt(p_email text, p_aal text, p_sql text) returns integer language plpgsql as $$
declare v integer;
begin
  perform pg_temp.claims(p_email, p_aal);
  set local role authenticated;
  execute p_sql into v;
  reset role;
  return v;
end;
$$;
-- A value as service_role (the role of the app server's job client).
create function pg_temp.as_service(p_sql text) returns integer language plpgsql as $$
declare v integer;
begin
  set local role service_role;
  execute p_sql into v;
  reset role;
  return v;
end;
$$;

-- ---------------------------------------------------------------- structure
select is((select relrowsecurity from pg_class where oid = 'work.monday_call_days'::regclass), true, 'RLS is enabled on work.monday_call_days');
select is((select count(*)::int from pg_policy where polrelid = 'work.monday_call_days'::regclass), 1, 'one policy only (select): no write policy for anyone');
select is((select count(*)::int from pg_policy where polrelid = 'work.monday_call_days'::regclass and polcmd = 'r' and polroles = array[(select oid from pg_roles where rolname = 'authenticated')]::oid[]), 1, 'the policy is a select policy for authenticated only');
select is((select count(*)::int from information_schema.columns where table_schema = 'work' and table_name = 'monday_call_days' and column_name = 'lane_id' and is_nullable = 'NO'), 1, 'the table has a not null lane_id');
select is(has_table_privilege('anon', 'work.monday_call_days', 'select, insert, update, delete'), false, 'anon has no access to the table');
select is(has_table_privilege('authenticated', 'work.monday_call_days', 'insert, update, delete'), false, 'authenticated has no write privilege on the table');
select is(has_table_privilege('service_role', 'work.monday_call_days', 'select, insert, update, delete'), false, 'service_role reaches the table only through the two functions');
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p where p.pronamespace = 'core'::regnamespace and p.proname like 'monday\_calls\_%' and p.prosecdef and p.proconfig = array['search_path=""']
    and has_function_privilege('service_role', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')),
  array['monday_calls_add', 'monday_calls_today'], 'both functions are definer, with an empty search_path, executable by service_role only');

-- ---------------------------------------------------------------- the functions
select is(pg_temp.as_service($$select core.monday_calls_today('PKG')$$), 0, 'no call counted yet today');
select is(pg_temp.as_service($$select core.monday_calls_add('PKG', 4)$$), 4, 'adding 4 calls returns 4');
select is(pg_temp.as_service($$select core.monday_calls_add('PKG', 3)$$), 7, 'adding 3 more returns 7 (same company, same UTC day)');
select is(pg_temp.as_service($$select core.monday_calls_today('PKG')$$), 7, 'today reads 7');
select is(pg_temp.as_service($$select core.monday_calls_today('APK')$$), 0, 'another company has its own count (0)');
select is(pg_temp.as_service($$select core.monday_calls_add('APK', 5)$$), 5, 'adding for APK starts its own count');
select is((select calls from work.monday_call_days where lane_id = 'PKG' and day = (now() at time zone 'utc')::date), 7, 'the row of PKG for today holds 7');
select is((select count(*)::int from work.monday_call_days), 2, 'one row per company and day');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.monday_calls_add('PKG', 1)$$), '42501', 'a signed-in owner cannot call the add function');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.monday_calls_today('PKG')$$), '42501', 'a signed-in owner cannot call the today function');
select is(pg_temp.run('owner@example.test', 'aal2', $$update work.monday_call_days set calls = 0$$), '42501', 'a signed-in owner cannot change a count');
select is(pg_temp.run('x', 'aal2', $$select core.monday_calls_add('PKG', 1)$$, 'anon'), '42501', 'anon cannot call the add function');
select is(pg_temp.run('x', 'aal2', $$select core.monday_calls_add('pkg', 1)$$, 'service_role'), '22023', 'a lane that is not a company code is refused');
select is(pg_temp.run('x', 'aal2', $$select core.monday_calls_add('PKG', 1001)$$, 'service_role'), '22023', 'more than 1000 calls in one add is refused');
select is(pg_temp.run('x', 'aal2', $$select core.monday_calls_add('PKG', -1)$$, 'service_role'), '22023', 'a negative count is refused');

-- ---------------------------------------------------------------- reads: owner, viewer with the view, cross-lane denial, AAL1
select is(pg_temp.cnt('owner@example.test', 'aal2', $$select count(*) from work.monday_call_days where lane_id = 'PKG'$$), 1, 'an owner of PKG reads the PKG count row');
select is(pg_temp.cnt('owner@example.test', 'aal2', $$select count(*) from work.monday_call_days where lane_id = 'APK'$$), 0, 'CROSS-LANE: an owner of PKG reads no APK row');
select is(pg_temp.cnt('owner@example.test', 'aal1', $$select count(*) from work.monday_call_days$$), 0, 'a session at AAL1 reads nothing');
select is(pg_temp.cnt('viewer@example.test', 'aal2', $$select count(*) from work.monday_call_days$$), 2, 'a person with the view in PKG and APK reads both rows (own companies only)');

-- a non-owner member of PKG whose views do not include `projects` reads no PKG row (S-L5)
update core.memberships set views = array['finance'] where lane_id = 'PKG' and user_id = pg_temp.uid('viewer@example.test');
select is(pg_temp.cnt('viewer@example.test', 'aal2', $$select count(*) from work.monday_call_days where lane_id = 'PKG'$$), 0, 'a member of PKG without the projects view reads no PKG count row');

select * from finish();
rollback;
