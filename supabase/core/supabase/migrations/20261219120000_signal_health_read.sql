-- T-395 (docs/specs/signal.md 7.3, 12): the daily Signal health job needs the company's PREVIOUS bridge reading to tell that `dropped_total` grew. core.signal_bridge_health_put overwrites the one row, and
-- schema comms is not exposed to the API, so this reads it. SERVICE ROLE ONLY (the lane's job client). Numbers, a date and a fixed error code only: no content, no name, no number of a person.
create function core.signal_bridge_health_get(p_lane text)
returns table (checked_at timestamptz, reachable boolean, dropped_total integer, queue_pending integer, program_released_on date, last_error_code text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_lane is null or not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'signal bridge health: lane is not available' using errcode = '42501';
  end if;
  return query
    select h.checked_at, h.reachable, h.dropped_total, h.queue_pending, h.program_released_on, h.last_error_code
    from comms.signal_bridge_health h
    where h.lane_id = p_lane;
end;
$$;
comment on function core.signal_bridge_health_get(text) is
  'T-395 (signal 12): the company''s last bridge health reading (numbers, a date, a fixed error code), for the daily job''s "dropped_total grew". service_role only; enabled lanes only; at most one row.';
revoke all on function core.signal_bridge_health_get(text) from public, anon, authenticated;
grant execute on function core.signal_bridge_health_get(text) to service_role;
