-- T-378 (docs/specs/tasks-monday.md 7.5): the daily Monday call counter. Monday limits calls per account and day (reset at midnight UTC); the portal keeps its own
-- budget per company (`lane_config.monday.daily_call_budget`). This table only counts: lane, UTC day, number of calls. No Monday text, no person, no id of a board.
--
-- 1. work.monday_call_days (lane_id, day, calls): RLS on, no anon. Select: AAL2 and the `projects` view of that company (the numbers are shown on the Tasks page
--    anyway). No insert, update or delete policy for any signed-in person: a member cannot change the count by a direct call.
-- 2. core.monday_calls_add(p_lane, p_calls) -> the new total of today (UTC) and core.monday_calls_today(p_lane) -> today's total: SECURITY DEFINER with an empty
--    search_path, EXECUTE for service_role only (the app server calls them with the lane's job client AFTER the person passed the route's guards; the connector
--    store is the only caller). They refuse a lane that is not a company code, a count outside 0..1000 per call, and add nothing for an unknown lane (foreign key).
-- Tests: 351_monday_call_days.test.sql.

create table work.monday_call_days (
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  day date not null,
  calls integer not null check (calls >= 0),
  primary key (lane_id, day)
);
comment on table work.monday_call_days is 'T-378: Monday API calls the portal made for a company on a UTC day. Counts only.';

alter table work.monday_call_days enable row level security;
revoke all on work.monday_call_days from public, anon, authenticated, service_role;
grant select on work.monday_call_days to authenticated;

create policy monday_call_days_select on work.monday_call_days for select to authenticated
  using ((select auth.jwt() ->> 'aal') = 'aal2' and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'projects'))::text[]));

create function core.monday_calls_add(p_lane text, p_calls integer) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
begin
  if p_lane is null or p_lane !~ '^[A-Z]{1,8}$' then
    raise exception 'invalid lane' using errcode = '22023';
  end if;
  if p_calls is null or p_calls < 0 or p_calls > 1000 then
    raise exception 'invalid count' using errcode = '22023';
  end if;
  insert into work.monday_call_days as d (lane_id, day, calls)
  values (p_lane, (pg_catalog.now() at time zone 'utc')::date, p_calls)
  on conflict (lane_id, day) do update set calls = least(d.calls + excluded.calls, 2000000000)
  returning d.calls into v_total;
  return v_total;
end;
$$;
revoke all on function core.monday_calls_add(text, integer) from public, anon, authenticated;
grant execute on function core.monday_calls_add(text, integer) to service_role;

create function core.monday_calls_today(p_lane text) returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_lane is null or p_lane !~ '^[A-Z]{1,8}$' then
    raise exception 'invalid lane' using errcode = '22023';
  end if;
  return coalesce((select d.calls from work.monday_call_days d where d.lane_id = p_lane and d.day = (pg_catalog.now() at time zone 'utc')::date), 0);
end;
$$;
revoke all on function core.monday_calls_today(text) from public, anon, authenticated;
grant execute on function core.monday_calls_today(text) to service_role;
