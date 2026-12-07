-- T-377 (docs/specs/tasks-monday.md 5.4 and 8): the three portal tables of the Tasks page, the four core.tasks_* functions, and core.lane_config_monday_guard.
-- Covered: RLS on and four policies each; no anon access; an owner reads and writes own-company rows; a member without the `projects` view reads nothing;
-- a viewer with the view reads but cannot write; CROSS-LANE denial (an owner of PKG can neither read nor write APK rows, nor call the functions for APK, and the
-- owner of APK sees none of PKG's); AAL1 refused; column checks; rank save validation; completing removes the rank and renumbers; the audit rows (ids and counts);
-- the lane_config guard (another company's board, another company's folder, a board twice, hidden is not owning, a company's own re-save, current settings only).
-- Synthetic ids only. Everything rolls back.
begin;
select plan(92);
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
select is((select count(*)::int from information_schema.columns where table_schema = 'work' and column_name = 'lane_id'), 3, 'each work table has lane_id');
select is(has_table_privilege('anon', 'work.monday_project_ranks', 'select, insert, update, delete') or has_table_privilege('anon', 'work.monday_task_priorities', 'select, insert, update, delete')
  or has_table_privilege('anon', 'work.monday_completed_projects', 'select, insert, update, delete') or has_schema_privilege('anon', 'work', 'usage'), false, 'anon has no access to the work schema or its tables');
select is(has_function_privilege('anon', 'core.tasks_save_ranks(text, text, text[], text[])', 'execute') or has_function_privilege('anon', 'core.tasks_portal_state(text, text, text[], text[])', 'execute')
  or has_function_privilege('anon', 'core.tasks_set_task_priority(text, text, text, text)', 'execute') or has_function_privilege('anon', 'core.tasks_set_completed(text, text, text, boolean)', 'execute')
  or has_function_privilege('anon', 'core.tasks_audit(text, text, text, jsonb)', 'execute'), false, 'anon cannot execute any tasks function');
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
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['11', '12', '13', '14'], array['11', '12', '13', '14'])$$), 'ok', 'setup or no-op statement 1 ran without error');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', true)$$), 'ok', 'an owner completes a project');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', array['11', '12', '13', '14'], '{}')$$) -> 'ranks',
  '{"11": 1, "12": null, "13": 2, "14": 3}'::jsonb, 'completing removed it from the ranking and renumbered the others');
select is(pg_temp.js('owner@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', array['11', '12'], '{}')$$) -> 'completed' ? '12', true, 'the state lists the completed board');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', true)$$), 'ok', 'completing twice is harmless');
select is((select count(*)::int from work.monday_completed_projects where lane_id = 'PKG' and board_id = '12'), 1, 'one completed row');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', false)$$), 'ok', 'an owner reopens a project');
select is((select count(*)::int from work.monday_completed_projects where lane_id = 'PKG' and board_id = '12'), 0, 'reopening deleted the completed row');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '12', null)$$), '22023', 'a null completed flag is refused');

-- audit rows: ids and counts only
select is((select count(*)::int from audit.events where lane_id = 'PKG' and action = 'tasks.ranks_saved'), 3, 'each ranking save wrote one audit row (three succeeded)');
select is((select count(*)::int from audit.events where lane_id = 'PKG' and action in ('tasks.priority_set', 'tasks.priority_cleared', 'tasks.project_completed', 'tasks.project_reopened')), 6,
  'each priority set or clear, completion and reopening wrote one audit row');
select is((select metadata from audit.events where action = 'tasks.priority_set' order by id limit 1), '{"board_id": "9000000001", "priority": "High"}'::jsonb, 'an audit row holds ids and the fixed word only');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_audit('PKG', 'tasks.ranks_saved', 'dashboard:main', '{}')$$), '42501', 'a non-owner cannot write an audit row through the helper');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_audit('PKG', 'tasks.something_else', 'dashboard:main', '{}')$$), '22023', 'the helper refuses an action name outside its five');
select is(pg_temp.run('owner@example.test', 'aal2', $$select core.tasks_audit('APK', 'tasks.ranks_saved', 'dashboard:main', '{}')$$), '42501', 'an owner of PKG cannot write an audit row for APK');

-- ---------------------------------------------------------------- the viewer with the projects view: reads, cannot write
select is(pg_temp.cnt('viewer@example.test', 'aal2', $$select count(*) from work.monday_project_ranks$$) > 0, true, 'a viewer with the projects view reads the ranks of PKG');
select is(pg_temp.js('viewer@example.test', 'aal2', $$select core.tasks_portal_state('PKG', 'main', array['11', '13'], '{}')$$) -> 'ranks', '{"11": 1, "13": 2}'::jsonb, 'and reads the state through the function');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_save_ranks('PKG', 'main', array['11'], array['11'])$$), '42501', 'but cannot save ranks');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_set_task_priority('PKG', '1', '2', 'Low')$$), '42501', 'cannot set a task priority');
select is(pg_temp.run('viewer@example.test', 'aal2', $$select core.tasks_set_completed('PKG', 'main', '11', true)$$), '42501', 'cannot complete a project');
select is(pg_temp.run('viewer@example.test', 'aal2', format($$insert into work.monday_task_priorities (lane_id, item_id, board_id, priority, updated_by) values ('PKG', '5', '6', 'Low', %L)$$, pg_temp.uid('viewer@example.test'))), '42501', 'a direct insert is refused by RLS');
select is(pg_temp.run('viewer@example.test', 'aal2', $$delete from work.monday_project_ranks where lane_id = 'PKG'$$), 'ok', 'setup or no-op statement 2 ran without error');
select is(pg_temp.run('viewer@example.test', 'aal2', $$update work.monday_project_ranks set rank = 50 where lane_id = 'PKG'$$), 'ok', 'setup or no-op statement 3 ran without error');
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
select is(pg_temp.run('owner@example.test', 'aal2', $$update work.monday_project_ranks set rank = 9 where lane_id = 'APK'$$), 'ok', 'setup or no-op statement 4 ran without error');
select is(pg_temp.run('owner@example.test', 'aal2', $$delete from work.monday_task_priorities where lane_id = 'APK'$$), 'ok', 'setup or no-op statement 5 ran without error');
select is(pg_temp.run('owner@example.test', 'aal2', $$delete from work.monday_completed_projects where lane_id = 'APK'$$), 'ok', 'setup or no-op statement 6 ran without error');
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
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000001'])) like '23514 %is configured in another company', 'a board configured in another company is refused');
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000007'], '9100000001')) like '23514 %belongs to a dashboard of another company', 'a folder of another company is refused');
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000007', '9000000007'])) like '23514 %appears twice%', 'the same board twice in its own dashboards is refused');
select is(pg_temp.ver('APK', pg_temp.cfg(array['9000000007'], '9100000002', array['9000000001'])), 'ok', 'hiding another company''s board is not owning it: passes');
select is(pg_temp.ver('APK', '{}'::jsonb), 'ok', 'settings without a monday section pass');
select is(pg_temp.ver('PKG', pg_temp.cfg(array['9000000002'], null)), 'ok', 'a company can drop a board and a folder');
select is(pg_temp.ver('PKI', pg_temp.cfg(array['9000000001'], '9100000001')), 'ok', 'only CURRENT settings count: the dropped board and folder are free for another company');
select ok(pg_temp.ver('APK', pg_temp.cfg(array['9000000001'])) like '23514 %is configured in another company', 'and now refused for APK because PKI holds it');
select is((select tgtype & 2 = 2 and tgenabled = 'O' from pg_trigger where tgrelid = 'core.lane_config'::regclass and tgname = 'lane_config_monday_guard'), true, 'the guard is a before-row trigger on core.lane_config');
select is((select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'core.lane_config_monday_guard()'::regprocedure), true, 'the guard is a definer function with an empty search_path');
select is(has_function_privilege('authenticated', 'core.lane_config_monday_guard()', 'execute') or has_function_privilege('anon', 'core.lane_config_monday_guard()', 'execute'), false, 'nobody can call the guard directly');

select * from finish();
rollback;
