-- T-320 fix: core.combined_summary_save_own set expires_at from one clock_timestamp() call while prepared_at took its column default from another, a few
-- microseconds EARLIER or LATER. The CHECK expires_at <= prepared_at + 24 hours then failed at random (23514 on a good save, seen in about 1 run in 4 under load).
-- The save now reads the clock once and sets prepared_at and expires_at from it. Only the body changes; the grants, owner and comment stay (create or replace).
create or replace function core.combined_summary_save_own(p_lane text, p_combo uuid, p_lanes text[], p_sources uuid[], p_status text, p_content jsonb, p_model text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if v_uid is null or (select auth.jwt() ->> 'aal') is distinct from 'aal2' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_lane is null or p_combo is null or p_lanes is null or p_sources is null or p_status is null or p_content is null then
    raise exception 'invalid arguments' using errcode = '22023';
  end if;
  -- The caller is owner in the lane and holds own_mail there; the lane list is inside the caller's own own_mail lanes (never another person's).
  if not core.has_lane_role(v_uid, p_lane, array['owner']) or not core.may_brief(v_uid, p_lane)
     or not (p_lanes <@ core.allowed_lanes(v_uid, 'own_mail')) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not brief.combined_lanes_ok(p_lane, p_lanes) then
    raise exception 'the lane list is not valid' using errcode = '22023';
  end if;
  if not exists (select 1 from core.lane_policies p where p.lane_id = p_lane and p.cross_lane_summary_allowed = 'summary') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brief.combined_summaries:' || p_lane || ':' || v_uid::text, 0));
  -- A save is the end of a claimed run: it needs the caller's open combined claim (so writes are bounded by the 4 a day).
  if not exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = v_uid and r.kind = 'combined' and r.status = 'running') then
    raise exception 'no_open_claim' using errcode = 'P0001';
  end if;
  -- The guard trigger repeats every row check (sources, policy and role in every listed lane, content, expiry).
  insert into brief.combined_summaries (combo_id, lane_id, owner_user_id, lanes, source_briefing_ids, status, content, model, prepared_at, expires_at)
  values (p_combo, p_lane, v_uid, p_lanes, p_sources, p_status, p_content, p_model, v_now, v_now + interval '24 hours')
  returning brief.combined_summaries.id into v_id;
  perform brief.briefing_runs_close(p_lane, v_uid, array['combined'], p_status);
  return v_id;
end;
$$;
comment on function core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text) is
  'T-320: the signed-in owner (AAL2) saves their own copy of a combined paragraph in p_lane: owner role + own_mail in p_lane, p_lanes inside their own_mail lanes and valid (sorted, 2 to 8, contains p_lane), lane policy summary, an open combined claim; the guard trigger checks the sources and content; expires in 24 hours; closes the claim.';
revoke all on function core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text) from public, anon, service_role;
grant execute on function core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text) to authenticated;
