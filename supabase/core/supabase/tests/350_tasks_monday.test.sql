-- T-377 (docs/specs/tasks-monday.md 5.4 and 8): the three portal tables of the Tasks page, the four core.tasks_* functions, and core.lane_config_monday_guard.
-- Covered: RLS on and four policies each; no anon access; an owner reads and writes own-company rows; a member without the `projects` view reads nothing;
-- a viewer with the view reads but cannot write; CROSS-LANE denial (an owner of PKG can neither read nor write APK rows, nor call the functions for APK, and the
-- owner of APK sees none of PKG's); AAL1 refused; column checks; rank save validation; completing removes the rank and renumbers; the audit rows (ids and counts);
-- the lane_config guard (another company's board, another company's folder, a board twice, hidden is not owning, a company's own re-save, current settings only).
-- Synthetic ids only. Everything rolls back.
begin;
select plan(146);
\ir helpers/lane_rls.psql

update core.lanes set enabled = true where code = 'APK';
delete from core.memberships where lane_id = 'APK' and user_id = pg_temp.uid('owner@example.test');
-- viewer@: PKG viewer WITH the projects view; owner of APK (a person of one company that is a different company's owner).
update core.memberships set views = array['finance', 'projects'] where lane_id = 'PKG' and user_id = pg_temp.uid('viewer@example.test');
insert into core.memberships (lane_id, user_id, role, views) values ('APK', pg_temp.uid('viewer@example.test'), 'owner', '{}');

-- Runs one statement as authenticated (or anon) with the claims of a persona; returns 'ok' or the SQLSTATE.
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
-- A count as a persona (RLS applies).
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
-- A jsonb answer as a persona.
create function pg_temp.js(p_email text, p_aal text, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.claims(p_email, p_aal);
  set local role authenticated;
  execute p_sql into v;
  reset role;
  return v;
end;
$$;
-- Writes a lane_config version (as the migration role); returns 'ok' or the SQLSTATE and message start.
create function pg_temp.ver(p_lane text, p_config jsonb) returns text language plpgsql as $$
begin
  insert into core.lane_config (lane_id, version, config) values (p_lane, (select coalesce(max(version), 0) + 1 from core.lane_config where lane_id = p_lane), p_config);
  return 'ok';
exception when others then return sqlstate || ' ' || left(sqlerrm, 90);
end;
$$;
create function pg_temp.cfg(p_boards text[], p_folder text default null, p_hidden text[] default '{}') returns jsonb language sql as $$
  select jsonb_build_object('monday', jsonb_build_object('enabled', true, 'hidden_board_ids', to_jsonb(p_hidden), 'dashboards', jsonb_build_array(jsonb_build_object(
    'id', 'main', 'name', 'Main', 'folder_id', p_folder,
    'sections', jsonb_build_array(jsonb_build_object('title', 'Active', 'companies', jsonb_build_array(jsonb_build_object('name', 'Alpha Co',
      'boards', (select coalesce(jsonb_agg(jsonb_build_object('id', b, 'name', 'Board ' || b)), '[]'::jsonb) from unnest(p_boards) b)))))))));
$$;

-- ---------------------------------------------------------------- structure
select is((select count(*)::int from pg_class where oid in ('work.monday_project_ranks'::regclass, 'work.monday_task_priorities'::regclass, 'work.monday_completed_projects'::regclass) and relrowsecurity), 3, 'RLS is enabled on the three work tables');
select is((select count(*)::int from pg_policy where polrelid in ('work.monday_project_ranks'::regclass, 'work.monday_task_priorities'::regclass, 'work.monday_completed_projects'::regclass)), 12,
  'each work table has four policies (select, insert, update, delete)');
select is((select count(*)::int from pg_policy where polrelid in ('work.monday_project_ranks'::regclass, 'work.monday_task_priorities'::regclass, 'work.monday_completed_projects'::regclass)
  and polroles <> array[(select oid from pg_roles where rolname = 'authenticated')]::oid[]), 0, 'every policy is for authenticated only (none for anon or public)');
select is((select count(*)::int from information_schema.columns where table_schema = 'work' and table_name in ('monday_project_ranks', 'monday_task_priorities', 'monday_completed_projects') and column_name = 'lane_id'), 3, 'each work table has lane_id');
select is(has_table_privilege('anon', 'work.monday_project_ranks', 'select, insert, update, delete') or has_table_privilege('anon', 'work.monday_task_priorities', 'select, insert, update, delete')
  or has_table_privilege('anon', 'work.monday_completed_projects', 'select, insert, update, delete') or has_schema_privilege('anon', 'work', 'usage'), false, 'anon has no access to the work schema or its tables');
select is(has_function_privilege('anon', 'core.tasks_save_ranks(text, text, text[], text[])', 'execute') or has_function_privilege('anon', 'core.tasks_portal_state(text, text, text[], text[])', 'execute')
  or has_function_privilege('anon', 'core.tasks_set_task_priority(text, text, text, text)', 'execute') or has_function_privilege('anon', 'core.tasks_set_completed(text, text, text, boolean)', 'execute')
  or has_function_privilege('anon', 'core.tasks_check(text, boolean)', 'execute') or has_function_privilege('anon', 'core.tasks_ids_ok(text[], integer)', 'execute'), false, 'anon cannot execute any tasks function');
select is(to_regprocedure('core.tasks_audit(text, text, text, jsonb)') is null and not exists (select 1 from pg_proc where proname = 'tasks_audit'), true, 'core.tasks_audit does not exist (S-H1: no callable function writes audit rows on request)');
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p where p.pronamespace = 'core'::regnamespace and p.proname like 'tasks\_%' and has_function_privilege('authenticated', p.oid, 'execute')),
  array['tasks_check', 'tasks_ids_ok', 'tasks_portal_state', 'tasks_save_ranks', 'tasks_set_completed', 'tasks_set_task_priority'], 'authenticated may execute the four spec functions and the two id/check helpers only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'work'::regnamespace), 0, 'the work schema holds no function');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'core'::regnamespace and p.proname in ('tasks_ranks_audit', 'tasks_priorities_audit', 'tasks_completed_audit')
    and p.prosecdef and p.proconfig = array['search_path=""'] and p.prorettype = 'trigger'::regtype
    and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('service_role', p.oid, 'execute')), 3,
  'the three audit trigger functions are definer with an empty search_path and executable by no API role');
select is((select count(*)::int from pg_trigger t where t.tgrelid in ('work.monday_project_ranks'::regclass, 'work.monday_task_priorities'::regclass, 'work.monday_completed_projects'::regclass)
    and not t.tgisinternal and t.tgtype & 1 = 0 and t.tgtype & 2 = 0 and t.tgenabled = 'O' and (t.tgnewtable is not null or t.tgoldtable is not null)), 9, 'nine statement-level AFTER audit triggers with transition tables (insert, update, delete on each table)');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'core'::regnamespace and p.proname in ('tasks_portal_state', 'tasks_save_ranks', 'tasks_set_task_priority', 'tasks_set_completed')
  and not p.prosecdef and p.proconfig = array['search_path=""']), 4, 'the four functions are security invoker with an empty search_path');
select is(pg_temp.run('owner@example.test', 'aal2', 'select 1 from work.monday_project_ranks limit 1', 'anon'), '42501', 'anon cannot select a work table');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', '{}', '{}')$$, 'anon'), '42501', 'anon cannot call tasks_portal_state');

-- ---------------------------------------------------------------- an owner of PKG: functions, writes, reads
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['9000000001', '9000000002', '9000000003'], array['9000000002', '9000000001'])$$), 'ok', 'an owner saves a ranking');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', array['9000000001', '9000000002', '9000000003'], '{}')$$) -> 'ranks',
  '{"9000000001": 2, "9000000002": 1, "9000000003": null}'::jsonb, 'the state returns one entry per board: ranked or null');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'other', array['9000000001'], '{}')$$) -> 'ranks', 'null'::jsonb, 'ranks is null when nothing is saved for the dashboard');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['9000000001', '9000000002'], array['9000000001', '9000000003'])$$), '22023', 'a ranked board that is not a board of the dashboard is refused');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['9000000001', '9000000002'], array['9000000001', '9000000001'])$$), '22023', 'a duplicate in the order is refused');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['9000000001', '9000000001'], array['9000000001'])$$), '22023', 'a duplicate in the board list is refused');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', (select array_agg(g::text) from generate_series(1, 60) g), (select array_agg(g::text) from generate_series(1, 51) g))$$), '22023', 'more than 50 ranked boards are refused');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', (select array_agg(g::text) from generate_series(1, 60) g), (select array_agg(g::text) from generate_series(1, 50) g))$$), 'ok', 'exactly 50 ranked boards are accepted');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['abc'], '{}')$$), '22023', 'a board id that is not digits is refused');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'Main', array['1'], '{}')$$), '22023', 'a dashboard id that is not a slug is refused');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('pkg', 'main', array['1'], '{}')$$), '22023', 'a lane code in the wrong shape is refused');

-- column checks, directly as the owner (RLS passes; the check refuses)
create function pg_temp.owner_id() returns text language sql as $$ select pg_temp.uid('owner@example.test')::text $$;
select is(pg_temp.run('owner@example.test', 'aal2', format($$insert into work.monday_project_ranks (lane_id, dashboard_id, board_id, rank, updated_by) values ('PKG', 'main', '8000000001', 51, %L)$$, pg_temp.owner_id())), '23514', 'a rank of 51 is refused');
select is(pg_temp.run('owner@example.test', 'aal2', format($$insert into work.monday_project_ranks (lane_id, dashboard_id, board_id, rank, updated_by) values ('PKG', 'main', '8000000001', 0, %L)$$, pg_temp.owner_id())), '23514', 'a rank of 0 is refused');
select is(pg_temp.run('owner@example.test', 'aal2', format($$insert into work.monday_project_ranks (lane_id, dashboard_id, board_id, rank, updated_by) values ('PKG', 'main', 'x1', 1, %L)$$, pg_temp.owner_id())), '23514', 'a board id that is not digits is refused by the table');
select is(pg_temp.run('owner@example.test', 'aal2', format($$insert into work.monday_task_priorities (lane_id, item_id, board_id, priority, updated_by) values ('PKG', '1', '2', 'Urgent', %L)$$, pg_temp.owner_id())), '23514', 'a priority word outside Critical, High, Medium, Low is refused');
select is(pg_temp.run('owner@example.test', 'aal2', format($$insert into work.monday_task_priorities (lane_id, item_id, board_id, priority, updated_by) values ('PKG', 'abc', '2', 'High', %L)$$, pg_temp.owner_id())), '23514', 'an item id that is not digits is refused');
select is(pg_temp.run('owner@example.test', 'aal2', format($$insert into work.monday_completed_projects (lane_id, board_id, dashboard_id, completed_by) values ('PKG', '2', 'Bad Id', %L)$$, pg_temp.owner_id())), '23514', 'a dashboard id that is not a slug is refused by the table');

-- task priorities
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_task_priority('PKG', '9000000001', '9100000001', 'High')$$), 'ok', 'an owner sets a task priority');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_task_priority('PKG', '9000000001', '9100000001', 'Critical')$$), 'ok', 'setting it again replaces it');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', '{}', array['9000000001'])$$) -> 'task_priorities', '{"9100000001": "Critical"}'::jsonb, 'the state returns the task priority of the board');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', '{}', array['9000000009'])$$) -> 'task_priorities', '{}'::jsonb, 'a board that is not asked for returns no task priority');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_task_priority('PKG', '9000000001', '9100000001', 'Urgent')$$), '22023', 'the function refuses an unknown priority word');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_task_priority('PKG', '9000000001', 'x', 'High')$$), '22023', 'the function refuses an item id that is not digits');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_task_priority('PKG', '9000000001', '9100000001', null)$$), 'ok', 'null clears the task priority (a delete with a where)');
select is((select count(*)::int from work.monday_task_priorities where lane_id = 'PKG'), 0, 'the cleared row is gone');

-- completing removes the board from the ranking and closes the gap
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['11', '12', '13', '14'], array['11', '12', '13', '14'])$$), 'ok', 'saving the ranking of boards 11 to 14 succeeds (setup for the completion cases)');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', true)$$), 'ok', 'an owner completes a project');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', array['11', '12', '13', '14'], '{}')$$) -> 'ranks',
  '{"11": 1, "12": null, "13": 2, "14": 3}'::jsonb, 'completing removed it from the ranking and renumbered the others');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', array['11', '12'], '{}')$$) -> 'completed' ? '12', true, 'the state lists the completed board');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', true)$$), 'ok', 'completing twice is harmless');
select is((select count(*)::int from work.monday_completed_projects where lane_id = 'PKG' and board_id = '12'), 1, 'one completed row');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', false)$$), 'ok', 'an owner reopens a project');
select is((select count(*)::int from work.monday_completed_projects where lane_id = 'PKG' and board_id = '12'), 0, 'reopening deleted the completed row');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', null)$$), '22023', 'a null completed flag is refused');

-- ---------------------------------------------------------------- audit rows come from table triggers (S-H1)
create function pg_temp.mark() returns bigint language sql as $$ select coalesce(max(id), 0) from audit.events $$;
create function pg_temp.n_since(p_mark bigint) returns integer language sql as $$ select count(*)::int from audit.events where id > p_mark $$;
create function pg_temp.row_since(p_mark bigint, p_n integer) returns jsonb language sql as $$
  select jsonb_build_object('a', action, 't', target, 'm', metadata, 'k', actor_kind) from audit.events where id > p_mark order by id offset p_n - 1 limit 1
$$;
create function pg_temp.sv(p_sql text) returns text language sql as $$ select pg_temp.run('owner@example.test', 'aal2', p_sql) $$;

create temp table m1 on commit drop as select pg_temp.mark() as m;
select is(pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['2001', '2002', '2003'], array['2002', '2001'])$$), 'ok', 'first ranking save of a dashboard');
select is((select pg_temp.n_since(m) from m1), 1, 'it wrote exactly one audit row');
select is((select pg_temp.row_since(m, 1) from m1), '{"a": "tasks.ranks_saved", "t": "dashboard:aud", "m": {"op": "insert", "rows": 3, "dashboards": 1}, "k": "user"}'::jsonb, 'with the fixed action, the dashboard as target, the operation and counts');
create temp table m2 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['2001', '2002', '2003'], array['2002', '2001'])$$) as _ \gset
select is((select pg_temp.n_since(m) from m2), 1, 'saving the same boards again (all rows updated) wrote one audit row');
select is((select pg_temp.row_since(m, 1) -> 'm' from m2), '{"op": "update", "rows": 3, "dashboards": 1}'::jsonb, 'with the operation update and three rows');
create temp table m3 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['2001', '2002', '2003', '2004'], array['2004', '2002'])$$) as _ \gset
select is((select pg_temp.n_since(m) from m3), 2, 'a save that both inserts a new board and updates old ones fires both triggers: two rows (insert 1, update 3)');
select is((select array_agg(pg_temp.row_since(m, g) -> 'm' order by pg_temp.row_since(m, g) -> 'm' ->> 'op') from m3, generate_series(1, 2) g), array['{"op": "insert", "rows": 1, "dashboards": 1}'::jsonb, '{"op": "update", "rows": 3, "dashboards": 1}'::jsonb], 'the two rows say which');
-- a shorter save leaves no duplicate ranks (S-M2): the boards that are not in the new list get a null rank
create temp table m4 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['2002'], array['2002'])$$) as _ \gset
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'aud', array['2001', '2002', '2003', '2004'], '{}')$$) -> 'ranks', '{"2001": null, "2002": 1, "2003": null, "2004": null}'::jsonb,
  'a shorter save nulls every other row of the dashboard: no duplicate rank');
select is((select pg_temp.n_since(m) from m4), 1, 'and still one audit row (one statement)');
create temp table m5 on commit drop as select pg_temp.mark() as m;
select is(pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', '{}', '{}')$$), 'ok', 'saving an empty ranking is accepted');
select is((select pg_temp.n_since(m) from m5), 0, 'and changes nothing, so it writes no audit row');
-- a completed board never gets a rank, the others are numbered 1.. (S-M2)
select pg_temp.sv($$select core.tasks_set_completed('PKG', 'aud', '2003', true)$$) as _ \gset
select pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['2001', '2002', '2003'], array['2003', '2001', '2002'])$$) as _ \gset
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'aud', array['2001', '2002', '2003'], '{}')$$) -> 'ranks', '{"2001": 1, "2002": 2, "2003": null}'::jsonb,
  'a completed board in the order gets no rank and the others are numbered without a gap');
-- a board is in one dashboard: saving it under another moves it
select pg_temp.sv($$select core.tasks_save_ranks('PKG', 'ren', array['3001', '3002', '3003'], array['3001', '3002', '3003'])$$) as _ \gset
select pg_temp.sv($$select core.tasks_save_ranks('PKG', 'ren2', array['3002'], array['3002'])$$) as _ \gset
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'ren', array['3001', '3002', '3003'], '{}')$$) -> 'ranks', '{"3001": 1, "3003": 3}'::jsonb, 'a board saved under a second dashboard left the first one');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'ren2', array['3001', '3002', '3003'], '{}')$$) -> 'ranks', '{"3002": 1}'::jsonb, 'the state of a dashboard returns only that dashboard''s ranks');
-- completing the rank-1 board renumbers the rest
select pg_temp.sv($$select core.tasks_set_completed('PKG', 'ren', '3001', true)$$) as _ \gset
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'ren', array['3001', '3003'], '{}')$$) -> 'ranks', '{"3001": null, "3003": 2}'::jsonb, 'completing the rank-1 board nulls it and closes the gap');
-- completing a board with no rank row, or a null rank: no ranks change, one audit row for the completion
create temp table m6 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_set_completed('PKG', 'ren', '3999', true)$$) as _ \gset
select is((select pg_temp.n_since(m) from m6), 1, 'completing a board with no rank row writes one audit row (the completion only)');
select is((select pg_temp.row_since(m, 1) from m6), '{"a": "tasks.project_completed", "t": "board:3999", "m": {"op": "insert", "rows": 1, "boards": 1}, "k": "user"}'::jsonb, 'project_completed with the board as target');
create temp table m7 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_set_completed('PKG', 'ren', '3001', true)$$) as _ \gset
select is((select pg_temp.n_since(m) from m7), 0, 'completing a board that is already completed (null rank) changes nothing and writes nothing');
create temp table m8 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_set_completed('PKG', 'ren', '3003', true)$$) as _ \gset
select is((select pg_temp.n_since(m) from m8), 2, 'completing a ranked board writes the completion row and a ranks_saved row for the changed rank');
select is((select array_agg(pg_temp.row_since(m, g) ->> 'a' order by g) from m8, generate_series(1, 2) g), array['tasks.project_completed', 'tasks.ranks_saved'], 'in that order');
-- reopen
create temp table m9 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_set_completed('PKG', 'ren', '3999', false)$$) as _ \gset
select is((select pg_temp.row_since(m, 1) from m9), '{"a": "tasks.project_reopened", "t": "board:3999", "m": {"op": "delete", "rows": 1, "boards": 1}, "k": "user"}'::jsonb, 'reopening a completed board writes project_reopened');
create temp table m10 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_set_completed('PKG', 'ren', '3999', false)$$) as _ \gset
select is((select pg_temp.n_since(m) from m10), 0, 'reopening a board that is not completed writes nothing');
-- task priorities
create temp table m11 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_set_task_priority('PKG', '4001', '4101', 'High')$$) as _ \gset
select is((select pg_temp.row_since(m, 1) from m11), '{"a": "tasks.priority_set", "t": "board:4001", "m": {"op": "insert", "rows": 1, "boards": 1, "priority": "High"}, "k": "user"}'::jsonb, 'setting a task priority writes priority_set with the board, the word and counts');
select pg_temp.sv($$select core.tasks_set_task_priority('PKG', '4001', '4101', 'Low')$$) as _ \gset
select is((select pg_temp.row_since(m, 2) -> 'm' from m11), '{"op": "update", "rows": 1, "boards": 1, "priority": "Low"}'::jsonb, 'changing it writes one more row (update)');
select pg_temp.sv($$select core.tasks_set_task_priority('PKG', '4001', '4101', null)$$) as _ \gset
select is((select pg_temp.row_since(m, 3) from m11), '{"a": "tasks.priority_cleared", "t": "board:4001", "m": {"op": "delete", "rows": 1, "boards": 1}, "k": "user"}'::jsonb, 'clearing it writes priority_cleared');
select is((select pg_temp.n_since(m) from m11), 3, 'three writes, three audit rows');
create temp table m12 on commit drop as select pg_temp.mark() as m;
select pg_temp.sv($$select core.tasks_set_task_priority('PKG', '4001', '4101', null)$$) as _ \gset
select is((select pg_temp.n_since(m) from m12), 0, 'clearing a priority that is not set writes nothing');
-- what the audit rows may hold
select is((select count(*)::int from audit.events where action like 'tasks.%' and (select bool_or(k not in ('op', 'rows', 'dashboards', 'boards', 'priority')) from jsonb_object_keys(metadata) k)), 0, 'no audit row of the Tasks tables carries a key outside op, rows, dashboards, boards, priority');
select is((select count(*)::int from audit.events where action like 'tasks.%' and target !~ '^(dashboard|board):[a-z0-9-]+$'), 0, 'every target is a dashboard or board id reference');
-- a statement as the migration role (no user) is a system actor; a statement with rows of two lanes is refused
select set_config('request.jwt.claims', '', true);
create temp table m13 on commit drop as select pg_temp.mark() as m;
insert into work.monday_completed_projects (lane_id, board_id, dashboard_id, completed_by) values ('PKG', '5001', 'aud', pg_temp.uid('owner@example.test'));
select is((select pg_temp.row_since(m, 1) ->> 'k' from m13), 'system', 'a statement with no signed-in user is audited as a system actor');
select throws_ok($$insert into work.monday_completed_projects (lane_id, board_id, dashboard_id, completed_by) values ('PKG', '5002', 'aud', pg_temp.uid('owner@example.test')), ('APK', '5002', 'aud', pg_temp.uid('owner@example.test'))$$, '42501', null, 'one statement with rows of two companies is refused by the audit trigger');
select throws_ok($$select core.tasks_ranks_audit()$$, '0A000', null, 'a trigger function cannot be called directly (even by its owner)');

-- ids without a leading zero, 21 digits, and the 500 bound (S-M1, C-M1)
select is(pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['012'], '{}')$$), '22023', 'save_ranks refuses a board id with a leading zero');
select is(pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['0'], '{}')$$), '22023', 'save_ranks refuses the id 0');
select is(pg_temp.sv($$select core.tasks_save_ranks('PKG', 'aud', array['123456789012345678901'], '{}')$$), '22023', 'save_ranks refuses a 21-digit id');
select is(pg_temp.sv($$select core.tasks_portal_state('PKG', 'aud', array['012'], '{}')$$), '22023', 'the state refuses a board id with a leading zero');
select is(pg_temp.sv($$select core.tasks_portal_state('PKG', 'aud', '{}', array['0'])$$), '22023', 'the state refuses the id 0 in the item boards');
select is(pg_temp.sv($$select core.tasks_set_task_priority('PKG', '012', '4101', 'High')$$), '22023', 'set_task_priority refuses a board id with a leading zero');
select is(pg_temp.sv($$select core.tasks_set_task_priority('PKG', '4001', '0', 'High')$$), '22023', 'set_task_priority refuses the item id 0');
select is(pg_temp.sv($$select core.tasks_set_completed('PKG', 'aud', '012', true)$$), '22023', 'set_completed refuses a board id with a leading zero');
select is(pg_temp.sv($$select core.tasks_set_completed('PKG', 'aud', '123456789012345678901', true)$$), '22023', 'set_completed refuses a 21-digit id');
select is(pg_temp.sv(format($$insert into work.monday_project_ranks (lane_id, dashboard_id, board_id, rank, updated_by) values ('PKG', 'main', '012', 1, %L)$$, pg_temp.owner_id())), '23514', 'the table refuses a board id with a leading zero');
select is(pg_temp.sv(format($$insert into work.monday_task_priorities (lane_id, item_id, board_id, priority, updated_by) values ('PKG', '012', '2', 'High', %L)$$, pg_temp.owner_id())), '23514', 'the priorities table refuses an item id with a leading zero');
select is(pg_temp.sv(format($$insert into work.monday_completed_projects (lane_id, board_id, dashboard_id, completed_by) values ('PKG', '0', 'aud', %L)$$, pg_temp.owner_id())), '23514', 'the completed table refuses the board id 0');
select is(pg_temp.sv($$select core.tasks_portal_state('PKG', 'aud', (select array_agg(g::text) from generate_series(1, 501) g), '{}')$$), '22023', 'the state refuses 501 board ids');
select is(pg_temp.sv($$select core.tasks_portal_state('PKG', 'aud', (select array_agg(g::text) from generate_series(1, 500) g), '{}')$$), 'ok', 'and accepts 500');
select is(pg_temp.sv($$select core.tasks_portal_state('PKG', 'aud', '{}', (select array_agg(g::text) from generate_series(1, 501) g))$$), '22023', 'the state refuses 501 item board ids');
select is(pg_temp.sv($$select core.tasks_save_ranks('PKG', 'big', (select array_agg(g::text) from generate_series(6000, 6500) g), '{}')$$), '22023', 'save_ranks refuses 501 board ids');
select is(pg_temp.sv($$select core.tasks_save_ranks('PKG', 'big', (select array_agg(g::text) from generate_series(6001, 6500) g), '{}')$$), 'ok', 'and accepts 500');

-- ---------------------------------------------------------------- the viewer with the projects view: reads, cannot write
select is(pg_temp.cnt('viewer@example.test', 'aal2', $$select count(*) from work.monday_project_ranks$$) > 0, true, 'a viewer with the projects view reads the ranks of PKG');
select is(pg_temp.js('viewer@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', array['11', '13'], '{}')$$) -> 'ranks', '{"11": 1, "13": 2}'::jsonb, 'and reads the state through the function');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['11'], array['11'])$$), '42501', 'but cannot save ranks');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_set_task_priority('PKG', '1', '2', 'Low')$$), '42501', 'cannot set a task priority');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '11', true)$$), '42501', 'cannot complete a project');
select is(pg_temp.run('viewer@example.test', 'aal2', format($$insert into work.monday_task_priorities (lane_id, item_id, board_id, priority, updated_by) values ('PKG', '5', '6', 'Low', %L)$$, pg_temp.uid('viewer@example.test'))), '42501', 'a direct insert is refused by RLS');
select is(pg_temp.run('viewer@example.test', 'aal2', $$delete from work.monday_project_ranks where lane_id = 'PKG'$$), 'ok', 'a viewer''s delete of ranks is accepted by the database and removes nothing (RLS filters the rows)');
select is(pg_temp.run('viewer@example.test', 'aal2', $$update work.monday_project_ranks set rank = 50 where lane_id = 'PKG'$$), 'ok', 'a viewer''s update of ranks is accepted by the database and changes nothing (RLS filters the rows)');
select is((select count(*)::int from work.monday_project_ranks where lane_id = 'PKG' and board_id = '11' and rank = 1), 1, 'a viewer delete or update changed nothing');

-- ---------------------------------------------------------------- members without the view, and AAL1
select is(pg_temp.cnt('finance-operator@example.test', 'aal2', $$select count(*) from work.monday_project_ranks$$), 0, 'a member of PKG without the projects view reads nothing');
select is(pg_temp.run('finance-operator@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', '{}', '{}')$$), '42501', 'and the state function refuses them');
select is(pg_temp.cnt('admin-technical@example.test', 'aal2', $$select count(*) from work.monday_completed_projects$$), 0, 'admin_technical reads nothing');
select is(pg_temp.cnt('outsider@example.test', 'aal2', $$select count(*) from work.monday_project_ranks$$), 0, 'a person who is a member of no company reads nothing');
select is(pg_temp.cnt('owner@example.test', 'aal1', $$select count(*) from work.monday_project_ranks$$), 0, 'an owner at AAL1 reads nothing');
select is(pg_temp.run('owner@example.test', 'aal1', $$select core.tasks_save_ranks('PKG', 'main', array['11'], array['11'])$$), '42501', 'an owner at AAL1 cannot call a writer');
select is(pg_temp.run('owner@example.test', 'aal1', $$select core.tasks_portal_state('PKG', 'main', '{}', '{}')$$), '42501', 'nor the state');

-- ---------------------------------------------------------------- cross-lane denial: an owner of PKG and APK rows (and the reverse)
insert into work.monday_project_ranks (lane_id, dashboard_id, board_id, rank, updated_by) values ('APK', 'main', '7000000001', 1, pg_temp.uid('viewer@example.test'));
insert into work.monday_task_priorities (lane_id, item_id, board_id, priority, updated_by) values ('APK', '7100000001', '7000000001', 'Low', pg_temp.uid('viewer@example.test'));
insert into work.monday_completed_projects (lane_id, board_id, dashboard_id, completed_by) values ('APK', '7000000002', 'main', pg_temp.uid('viewer@example.test'));
select is(pg_temp.cnt('owner@example.test', 'aal2', $$select (select count(*) from work.monday_project_ranks where lane_id = 'APK') + (select count(*) from work.monday_task_priorities where lane_id = 'APK') + (select count(*) from work.monday_completed_projects where lane_id = 'APK')$$), 0,
  'an owner of PKG reads no APK row in any of the three tables');
select is(pg_temp.run('owner@example.test', 'aal2', format($$insert into work.monday_project_ranks (lane_id, dashboard_id, board_id, rank, updated_by) values ('APK', 'main', '7000000009', 2, %L)$$, pg_temp.owner_id())), '42501', 'an owner of PKG cannot insert an APK row');
select is(pg_temp.run('owner@example.test', 'aal2', $$update work.monday_project_ranks set rank = 9 where lane_id = 'APK'$$), 'ok', 'an owner of PKG updating APK ranks is accepted and changes nothing (RLS filters the rows)');
select is(pg_temp.run('owner@example.test', 'aal2', $$delete from work.monday_task_priorities where lane_id = 'APK'$$), 'ok', 'an owner of PKG deleting APK task priorities is accepted and removes nothing');
select is(pg_temp.run('owner@example.test', 'aal2', $$delete from work.monday_completed_projects where lane_id = 'APK'$$), 'ok', 'an owner of PKG deleting APK completed marks is accepted and removes nothing');
select is((select count(*)::int from work.monday_project_ranks where lane_id = 'APK' and rank = 1) + (select count(*)::int from work.monday_task_priorities where lane_id = 'APK') + (select count(*)::int from work.monday_completed_projects where lane_id = 'APK'), 3,
  'an owner of PKG cannot update or delete APK rows (all three still there)');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_portal_state('APK', 'main', '{}', '{}')$$), '42501', 'the state function refuses a lane the caller is not a member of');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('APK', 'main', array['7000000001'], array['7000000001'])$$), '42501', 'tasks_save_ranks refuses another lane');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_task_priority('APK', '7000000001', '7100000001', 'High')$$), '42501', 'tasks_set_task_priority refuses another lane');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('APK', 'main', '7000000002', false)$$), '42501', 'tasks_set_completed refuses another lane');
select is(pg_temp.cnt('viewer@example.test', 'aal2', $$select count(*) from work.monday_project_ranks where lane_id = 'APK'$$), 1, 'the owner of APK reads the APK rows');
select is(pg_temp.cnt('viewer@example.test', 'aal2', $$select count(*) from work.monday_project_ranks where lane_id = 'PKG' and board_id = '1' || '1'$$), 1, 'and the PKG rows as a PKG viewer with the view (their own membership)');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_save_ranks('APK', 'main', array['7000000001'], array['7000000001'])$$), 'ok', 'the owner of APK writes APK rows');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['7000000001'], array['7000000001'])$$), '42501', 'but not PKG rows (a viewer there)');

-- ---------------------------------------------------------------- the lane_config guard (spec 5.4)
select is(pg_temp.ver('PKG', pg_temp.cfg(array['9000000001', '9000000002'], '9100000001')), 'ok', 'a company saves settings with boards and a folder');
select is(pg_temp.ver('PKG', pg_temp.cfg(array['9000000001', '9000000002'], '9100000001')), 'ok', 'a company re-saving its own boards and folder passes');
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000001'])) like '23514 %a Monday board is configured in another company', 'a board configured in another company is refused');
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000007'], '9100000001')) like '23514 %a Monday folder belongs to a dashboard of another company', 'a folder of another company is refused');
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000007', '9000000007'])) like '23514 %a Monday board appears twice%', 'the same board twice in its own dashboards is refused');
select is(pg_temp.ver('APK', pg_temp.cfg(array['9000000007'], '9100000002', array['9000000001'])), 'ok', 'hiding another company''s board is not owning it: passes');
select is(pg_temp.ver('APK', '{}'::jsonb), 'ok', 'settings without a monday section pass');
select is(pg_temp.ver('PKG', pg_temp.cfg(array['9000000002'], null)), 'ok', 'a company can drop a board and a folder');
select is(pg_temp.ver('PKI', pg_temp.cfg(array['9000000001'], '9100000001')), 'ok', 'only CURRENT settings count: the dropped board and folder are free for another company');
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000001'])) like '23514 %a Monday board is configured in another company', 'and now refused for APK because PKI holds it');
select is((select tgtype & 2 = 2 and tgenabled = 'O' from pg_trigger where tgrelid = 'core.lane_config'::regclass and tgname = 'lane_config_monday_guard'), true, 'the guard is a before-row trigger on core.lane_config');
select is((select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'core.lane_config_monday_guard()'::regprocedure), true, 'the guard is a definer function with an empty search_path');
select is(has_function_privilege('authenticated', 'core.lane_config_monday_guard()', 'execute') or has_function_privilege('anon', 'core.lane_config_monday_guard()', 'execute'), false, 'nobody can call the guard directly');

create function pg_temp.cfg2(p_folder_a text, p_folder_b text) returns jsonb language sql as $$
  select jsonb_build_object('monday', jsonb_build_object('enabled', true, 'dashboards', jsonb_build_array(
    jsonb_build_object('id', 'one', 'name', 'One', 'folder_id', p_folder_a, 'sections', jsonb_build_array(jsonb_build_object('title', 'A', 'companies', jsonb_build_array(jsonb_build_object('name', 'x', 'boards', jsonb_build_array(jsonb_build_object('id', '9000000071', 'name', 'b1')))))) ),
    jsonb_build_object('id', 'two', 'name', 'Two', 'folder_id', p_folder_b, 'sections', jsonb_build_array(jsonb_build_object('title', 'A', 'companies', jsonb_build_array(jsonb_build_object('name', 'x', 'boards', jsonb_build_array(jsonb_build_object('id', '9000000072', 'name', 'b2')))))) ))));
$$;
select ok(pg_temp.ver('P', pg_temp.cfg2('9100000071', '9100000071')) like '23514 %two dashboards name the same Monday folder', 'two dashboards of one company naming the same folder are refused');
select is(pg_temp.ver('P', pg_temp.cfg2(null, null)), 'ok', 'a folder_id of JSON null on two dashboards passes');
select is(pg_temp.ver('P', pg_temp.cfg2('9100000071', '9100000072')), 'ok', 'two different folders pass');
select ok(pg_temp.ver('NC', pg_temp.cfg(array['9000000071'])) !~ '9000000071', 'the guard error names no board id');
select ok(pg_temp.ver('NC', pg_temp.cfg(array['9000000072'], '9100000071')) !~ '91000000|9000000072', 'and no folder id');

select is((select count(*)::int from information_schema.tables t where t.table_schema = 'work' and t.table_type = 'BASE TABLE' and not exists (select 1 from information_schema.columns c where c.table_schema = 'work' and c.table_name = t.table_name and c.column_name = 'lane_id')), 0, 'every table in schema work has a lane_id column');

select * from finish();
rollback;
