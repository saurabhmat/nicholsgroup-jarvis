-- T-334 (spec docs/specs/finance.md 16.3): "has this report been cached already?" for the nightly reports job (ReportCacheStore.has).
-- After the first days of a month the job fetches "last month" only for a basis that is not cached yet. `fin` is not exposed over the API, so the job (service_role
-- through PostgREST) needs a function. Mirrors core.fin_report_cache_put (20261106090000): SECURITY INVOKER (service_role's own rights on fin.report_cache are what
-- the writer already uses, so the function adds no privilege), search_path '', service_role only. The key is the writer's: (lane, connection, report, params_hash)
-- with params_hash = sha256 of the jsonb text of params, computed here exactly as the table's trigger computes it, so "has" and "put" cannot disagree. Any as_of counts.
-- It returns one boolean and nothing else (no payload, no dates). What is in the table: only reports the connector accepted (it refuses to store a report whose
-- header basis differs from the request) and that passed the value guard; so every stored row counts as "has". A connection that is not a QuickBooks connection of
-- the lane gives false, never an error that tells the cases apart. Null arguments are an error (22004), as in the writer.

create function core.fin_report_cache_has(p_lane text, p_connection_id uuid, p_report text, p_params jsonb)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_lane is null or p_connection_id is null or p_report is null or p_params is null then
    raise exception 'fin.report_cache_has: every argument is required' using errcode = '22004';
  end if;
  if not exists (select 1 from core.connections c where c.id = p_connection_id and c.lane_id = p_lane and c.provider = 'quickbooks') then
    return false;
  end if;
  return exists (
    select 1 from fin.report_cache r
    where r.lane_id = p_lane and r.connection_id = p_connection_id and r.report = p_report
      and r.params_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_params::text, 'UTF8')), 'hex'));
end;
$$;
comment on function core.fin_report_cache_has(text, uuid, text, jsonb) is
  'Is a QuickBooks report with exactly these params (the writer''s cache key) cached for this connection of the lane? One boolean; false for a connection that is not the lane''s. Service_role only (T-334).';
revoke all on function core.fin_report_cache_has(text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function core.fin_report_cache_has(text, uuid, text, jsonb) to service_role;
