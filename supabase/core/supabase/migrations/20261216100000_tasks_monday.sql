-- T-377 (docs/specs/tasks-monday.md 5.4 and 8): the three portal tables of the Tasks page (ranking of projects, priority of a task on a board without
-- a Priority column, completed projects), the four core.tasks_* functions that are the only way the app reaches them, and the cross-company guard on
-- core.lane_config for the new `monday` settings section. No text of Monday is stored: ids, a fixed priority word, ranks, portal user ids and times.
--
-- 1. Schema `work` (not exposed to the API: supabase/config.toml api.schemas does not list it). Each table has lane_id, RLS and no anon access.
--    RLS select: AAL2 and the `projects` view of that company. insert/update/delete: also an owner of that company.
-- 2. core.tasks_portal_state / tasks_save_ranks / tasks_set_task_priority / tasks_set_completed: SECURITY INVOKER (RLS decides), search_path empty.
--    They also check the lane, AAL2 and role up front so a refusal is an error (42501) and never a silent zero rows.
--    DEPARTURE FROM THE SPEC TEXT: audit.log is callable only by service_role and definer functions, so an invoker function cannot call it. The three writers
--    call core.tasks_audit (definer), which re-checks AAL2 and the owner role of the lane, accepts only five fixed action names, and writes ids and counts.
--    tasks_portal_state (a read made on every snapshot) writes no audit row.
-- 3. core.lane_config_monday_guard (definer, before insert on core.lane_config): refuses a new settings version whose Monday board id is configured in
--    another company's CURRENT settings, whose dashboard folder_id is the folder_id of another company's dashboard, or that repeats a board id.
-- Tests: 350_tasks_monday.test.sql.

create schema if not exists work;
revoke all on schema work from public, anon;
grant usage on schema work to authenticated;

create table work.monday_project_ranks (
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  dashboard_id text not null check (dashboard_id ~ '^[a-z0-9-]{1,40}$'),
  board_id text not null check (board_id ~ '^[0-9]{1,20}$'),
  rank integer check (rank between 1 and 50),
  updated_by uuid not null references core.users (id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (lane_id, board_id)
);
comment on table work.monday_project_ranks is 'T-377: rank of a Monday board (project) in a dashboard of a company; null = not ranked. Ids only, no Monday text.';

create table work.monday_task_priorities (
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  item_id text not null check (item_id ~ '^[0-9]{1,20}$'),
  board_id text not null check (board_id ~ '^[0-9]{1,20}$'),
  priority text not null check (priority in ('Critical', 'High', 'Medium', 'Low')),
  updated_by uuid not null references core.users (id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (lane_id, item_id)
);
create index monday_task_priorities_board_idx on work.monday_task_priorities (lane_id, board_id);
comment on table work.monday_task_priorities is 'T-377: portal-side priority of a task on a board that has no Priority column. Ids and a fixed word only.';

create table work.monday_completed_projects (
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  board_id text not null check (board_id ~ '^[0-9]{1,20}$'),
  dashboard_id text not null check (dashboard_id ~ '^[a-z0-9-]{1,40}$'),
  completed_by uuid not null references core.users (id) on delete restrict,
  completed_at timestamptz not null default now(),
  primary key (lane_id, board_id)
);
comment on table work.monday_completed_projects is 'T-377: boards (projects) marked completed in the portal. Ids only.';

alter table work.monday_project_ranks enable row level security;
alter table work.monday_task_priorities enable row level security;
alter table work.monday_completed_projects enable row level security;

revoke all on work.monday_project_ranks, work.monday_task_priorities, work.monday_completed_projects from public, anon, authenticated, service_role;
grant select, insert, update, delete on work.monday_project_ranks, work.monday_task_priorities, work.monday_completed_projects to authenticated;

do $policies$
declare
  t text;
begin
  foreach t in array array['monday_project_ranks', 'monday_task_priorities', 'monday_completed_projects'] loop
    execute format($f$create policy %1$I_select on work.%1$I for select to authenticated
      using ((select auth.jwt() ->> 'aal') = 'aal2' and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'projects'))::text[]))$f$, t);
    execute format($f$create policy %1$I_insert on work.%1$I for insert to authenticated
      with check ((select auth.jwt() ->> 'aal') = 'aal2' and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'projects'))::text[])
        and core.has_lane_role((select auth.uid()), lane_id, array['owner']))$f$, t);
    execute format($f$create policy %1$I_update on work.%1$I for update to authenticated
      using ((select auth.jwt() ->> 'aal') = 'aal2' and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'projects'))::text[])
        and core.has_lane_role((select auth.uid()), lane_id, array['owner']))
      with check ((select auth.jwt() ->> 'aal') = 'aal2' and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'projects'))::text[])
        and core.has_lane_role((select auth.uid()), lane_id, array['owner']))$f$, t);
    execute format($f$create policy %1$I_delete on work.%1$I for delete to authenticated
      using ((select auth.jwt() ->> 'aal') = 'aal2' and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'projects'))::text[])
        and core.has_lane_role((select auth.uid()), lane_id, array['owner']))$f$, t);
  end loop;
end
$policies$;

-- ---------------------------------------------------------------- audit helper (definer)
create function core.tasks_audit(p_lane text, p_action text, p_target text, p_metadata jsonb) returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' or not core.has_lane_role(v_uid, p_lane, array['owner']) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_action is null or not (p_action = any (array['tasks.ranks_saved', 'tasks.priority_set', 'tasks.priority_cleared', 'tasks.project_completed', 'tasks.project_reopened']::text[])) then
    raise exception 'invalid audit action' using errcode = '22023';
  end if;
  perform audit.log(p_lane, 'user', v_uid, p_action, p_target, coalesce(p_metadata, '{}'::jsonb));
end;
$$;
revoke all on function core.tasks_audit(text, text, text, jsonb) from public, anon, service_role;
grant execute on function core.tasks_audit(text, text, text, jsonb) to authenticated;
comment on function core.tasks_audit(text, text, text, jsonb) is 'T-377: audit row of a Tasks portal write (ids and counts only); owner of the lane at AAL2, five fixed action names.';

-- ---------------------------------------------------------------- shared checks (invoker)
create function core.tasks_check(p_lane text, p_needs_owner boolean) returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if p_lane is null or p_lane !~ '^[A-Z]{1,8}$' then
    raise exception 'invalid lane' using errcode = '22023';
  end if;
  if v_uid is null or coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not (p_lane = any (core.allowed_lanes(v_uid, 'projects'))) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_needs_owner and not core.has_lane_role(v_uid, p_lane, array['owner']) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end;
$$;
revoke all on function core.tasks_check(text, boolean) from public, anon, service_role;
grant execute on function core.tasks_check(text, boolean) to authenticated;

create function core.tasks_ids_ok(p_ids text[], p_max integer) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_ids is not null
    and pg_catalog.cardinality(p_ids) <= p_max
    and not exists (select 1 from pg_catalog.unnest(p_ids) i where i is null or i !~ '^[0-9]{1,20}$');
$$;
revoke all on function core.tasks_ids_ok(text[], integer) from public, anon, service_role;
grant execute on function core.tasks_ids_ok(text[], integer) to authenticated;

-- ---------------------------------------------------------------- the four functions
create function core.tasks_portal_state(p_lane text, p_dashboard text, p_board_ids text[], p_item_board_ids text[])
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_ranks jsonb;
  v_prios jsonb;
  v_done jsonb;
begin
  perform core.tasks_check(p_lane, false);
  if p_dashboard is null or p_dashboard !~ '^[a-z0-9-]{1,40}$' then
    raise exception 'invalid dashboard' using errcode = '22023';
  end if;
  if not core.tasks_ids_ok(p_board_ids, 500) or not core.tasks_ids_ok(p_item_board_ids, 500) then
    raise exception 'invalid board ids' using errcode = '22023';
  end if;

  select pg_catalog.jsonb_object_agg(r.board_id, r.rank) into v_ranks
  from work.monday_project_ranks r
  where r.lane_id = p_lane and r.dashboard_id = p_dashboard and r.board_id = any (p_board_ids);

  select coalesce(pg_catalog.jsonb_object_agg(t.item_id, t.priority), '{}'::jsonb) into v_prios
  from work.monday_task_priorities t
  where t.lane_id = p_lane and t.board_id = any (p_item_board_ids);

  select coalesce(pg_catalog.jsonb_object_agg(c.board_id, c.completed_at), '{}'::jsonb) into v_done
  from work.monday_completed_projects c
  where c.lane_id = p_lane and c.board_id = any (p_board_ids);

  -- ranks is null when nothing was saved for the dashboard: the app then uses default_ranks.
  return pg_catalog.jsonb_build_object('ranks', v_ranks, 'task_priorities', v_prios, 'completed', v_done);
end;
$$;
revoke all on function core.tasks_portal_state(text, text, text[], text[]) from public, anon, service_role;
grant execute on function core.tasks_portal_state(text, text, text[], text[]) to authenticated;

create function core.tasks_save_ranks(p_lane text, p_dashboard text, p_board_ids text[], p_order text[])
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  perform core.tasks_check(p_lane, true);
  if p_dashboard is null or p_dashboard !~ '^[a-z0-9-]{1,40}$' then
    raise exception 'invalid dashboard' using errcode = '22023';
  end if;
  if not core.tasks_ids_ok(p_board_ids, 500) or not core.tasks_ids_ok(p_order, 50) then
    raise exception 'invalid board ids' using errcode = '22023';
  end if;
  if (select count(distinct b) from pg_catalog.unnest(p_board_ids) b) <> pg_catalog.cardinality(p_board_ids)
     or (select count(distinct o) from pg_catalog.unnest(p_order) o) <> pg_catalog.cardinality(p_order) then
    raise exception 'duplicate board ids' using errcode = '22023';
  end if;
  if exists (select 1 from pg_catalog.unnest(p_order) o where not (o = any (p_board_ids))) then
    raise exception 'a ranked board is not a board of the dashboard' using errcode = '22023';
  end if;
  if pg_catalog.cardinality(p_board_ids) = 0 then
    return 0;
  end if;

  insert into work.monday_project_ranks as r (lane_id, dashboard_id, board_id, rank, updated_by, updated_at)
  select p_lane, p_dashboard, b, pg_catalog.array_position(p_order, b), v_uid, now()
  from pg_catalog.unnest(p_board_ids) b
  on conflict (lane_id, board_id) do update
    set dashboard_id = excluded.dashboard_id, rank = excluded.rank, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  get diagnostics v_n = row_count;

  perform core.tasks_audit(p_lane, 'tasks.ranks_saved', 'dashboard:' || p_dashboard,
    pg_catalog.jsonb_build_object('boards', pg_catalog.cardinality(p_board_ids), 'ranked', pg_catalog.cardinality(p_order)));
  return v_n;
end;
$$;
revoke all on function core.tasks_save_ranks(text, text, text[], text[]) from public, anon, service_role;
grant execute on function core.tasks_save_ranks(text, text, text[], text[]) to authenticated;

create function core.tasks_set_task_priority(p_lane text, p_board_id text, p_item_id text, p_priority text)
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  perform core.tasks_check(p_lane, true);
  if p_board_id is null or p_board_id !~ '^[0-9]{1,20}$' or p_item_id is null or p_item_id !~ '^[0-9]{1,20}$' then
    raise exception 'invalid id' using errcode = '22023';
  end if;
  if p_priority is not null and not (p_priority = any (array['Critical', 'High', 'Medium', 'Low']::text[])) then
    raise exception 'invalid priority' using errcode = '22023';
  end if;

  if p_priority is null then
    delete from work.monday_task_priorities t where t.lane_id = p_lane and t.item_id = p_item_id;
    perform core.tasks_audit(p_lane, 'tasks.priority_cleared', 'item:' || p_item_id, pg_catalog.jsonb_build_object('board_id', p_board_id));
  else
    insert into work.monday_task_priorities as t (lane_id, item_id, board_id, priority, updated_by, updated_at)
    values (p_lane, p_item_id, p_board_id, p_priority, v_uid, now())
    on conflict (lane_id, item_id) do update
      set board_id = excluded.board_id, priority = excluded.priority, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    perform core.tasks_audit(p_lane, 'tasks.priority_set', 'item:' || p_item_id, pg_catalog.jsonb_build_object('board_id', p_board_id, 'priority', p_priority));
  end if;
end;
$$;
revoke all on function core.tasks_set_task_priority(text, text, text, text) from public, anon, service_role;
grant execute on function core.tasks_set_task_priority(text, text, text, text) to authenticated;

create function core.tasks_set_completed(p_lane text, p_dashboard text, p_board_id text, p_completed boolean)
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rank integer;
  v_rank_dashboard text;
begin
  perform core.tasks_check(p_lane, true);
  if p_dashboard is null or p_dashboard !~ '^[a-z0-9-]{1,40}$' or p_board_id is null or p_board_id !~ '^[0-9]{1,20}$' or p_completed is null then
    raise exception 'invalid argument' using errcode = '22023';
  end if;

  if p_completed then
    insert into work.monday_completed_projects as c (lane_id, board_id, dashboard_id, completed_by, completed_at)
    values (p_lane, p_board_id, p_dashboard, v_uid, now())
    on conflict (lane_id, board_id) do nothing;

    -- Completing removes the board from the ranking and closes the gap in the same transaction.
    select r.rank, r.dashboard_id into v_rank, v_rank_dashboard
    from work.monday_project_ranks r where r.lane_id = p_lane and r.board_id = p_board_id for update;
    if found then
      update work.monday_project_ranks r set rank = null, updated_by = v_uid, updated_at = now()
      where r.lane_id = p_lane and r.board_id = p_board_id;
      if v_rank is not null then
        update work.monday_project_ranks r set rank = r.rank - 1, updated_by = v_uid, updated_at = now()
        where r.lane_id = p_lane and r.dashboard_id = v_rank_dashboard and r.rank > v_rank;
      end if;
    end if;
    perform core.tasks_audit(p_lane, 'tasks.project_completed', 'board:' || p_board_id, pg_catalog.jsonb_build_object('dashboard_id', p_dashboard));
  else
    delete from work.monday_completed_projects c where c.lane_id = p_lane and c.board_id = p_board_id;
    perform core.tasks_audit(p_lane, 'tasks.project_reopened', 'board:' || p_board_id, pg_catalog.jsonb_build_object('dashboard_id', p_dashboard));
  end if;
end;
$$;
revoke all on function core.tasks_set_completed(text, text, text, boolean) from public, anon, service_role;
grant execute on function core.tasks_set_completed(text, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------- the cross-company guard on lane_config (spec 5.4)
create function core.lane_config_monday_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_boards text[];
  v_folders text[];
  v_hit text;
begin
  if pg_catalog.jsonb_typeof(new.config -> 'monday') is distinct from 'object' then
    return new;
  end if;
  -- One lock for all companies: two companies must not each claim the same board in parallel.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('core.lane_config_monday'));

  select coalesce(pg_catalog.array_agg(x #>> '{}'), '{}'::text[]) into v_boards
  from pg_catalog.jsonb_path_query(new.config, '$.monday.dashboards[*].sections[*].companies[*].boards[*].id') x;
  select coalesce(pg_catalog.array_agg(x #>> '{}'), '{}'::text[]) into v_folders
  from pg_catalog.jsonb_path_query(new.config, '$.monday.dashboards[*].folder_id ? (@.type() == "string")') x;

  select b into v_hit from pg_catalog.unnest(v_boards) b group by b having count(*) > 1 limit 1;
  if v_hit is not null then
    raise exception 'core.lane_config: Monday board % appears twice in the dashboards', v_hit using errcode = '23514';
  end if;

  select b into v_hit
  from (select distinct on (c.lane_id) c.lane_id, c.config from core.lane_config c where c.lane_id <> new.lane_id order by c.lane_id, c.version desc) o
  cross join lateral pg_catalog.jsonb_path_query(o.config, '$.monday.dashboards[*].sections[*].companies[*].boards[*].id') x
  cross join lateral (select x #>> '{}' as b) q
  where b = any (v_boards)
  limit 1;
  if v_hit is not null then
    raise exception 'core.lane_config: Monday board % is configured in another company', v_hit using errcode = '23514';
  end if;

  select f into v_hit
  from (select distinct on (c.lane_id) c.lane_id, c.config from core.lane_config c where c.lane_id <> new.lane_id order by c.lane_id, c.version desc) o
  cross join lateral pg_catalog.jsonb_path_query(o.config, '$.monday.dashboards[*].folder_id ? (@.type() == "string")') x
  cross join lateral (select x #>> '{}' as f) q
  where f = any (v_folders)
  limit 1;
  if v_hit is not null then
    raise exception 'core.lane_config: Monday folder % belongs to a dashboard of another company', v_hit using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function core.lane_config_monday_guard() from public, anon, authenticated;

-- Fires after core.lane_config_guard (alphabetical order: ..._guard before ..._monday_guard).
create trigger lane_config_monday_guard before insert on core.lane_config
  for each row execute function core.lane_config_monday_guard();
