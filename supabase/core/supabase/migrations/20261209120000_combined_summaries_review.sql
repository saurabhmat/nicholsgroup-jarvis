-- T-320 review fixes (security M1, M2, M3, L6). Follow-up to 20261209100000 and 20261209110000 (neither is edited).
--  M1: the read policy re-checks, for EVERY listed lane, that the reader is owner there and that the lane's policy is still 'summary'
--      (core.combined_lanes_readable). Without it a person demoted to viewer or admin_technical (both hold own_mail) in one listed lane, or a lane
--      whose policy was set back from 'summary', could still read the stored paragraph by a direct API call for up to 24 hours.
--  M2: the guard trigger verifies EVERY source id (position i is the owner's own non-failed briefing in lanes[i]), not only the row's own lane's.
--  M3: content is bounded item by item (brief.combined_content_ok): lines <= 4 strings of <= 400 characters, notes <= 8 codes matching ^[a-z_]{1,64}$.
--      The old content check is DROPPED and re-added under the same name with the stricter helper (no second constraint; existing rows are checked on add).
--  L6: the save needs an open combined claim that started within the last 10 minutes (the bound after which a claim is treated as lost).
-- Signatures of the four functions the app calls do not change.

-- ---------------------------------------------------------------- M1
-- SECURITY DEFINER because core.lane_policies is readable only to the lane_policies view (owner, admin_technical), not to every reader of the table, and
-- core.memberships only to its own rows and the memberships view; the answer is one boolean about the CALLER (auth.uid()), never about another person.
create function core.combined_lanes_readable(p_lanes text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_lanes is not null and pg_catalog.cardinality(p_lanes) > 0
     and (select auth.uid()) is not null
     and not exists (
       select 1 from pg_catalog.unnest(p_lanes) as u (c)
       where not core.has_lane_role((select auth.uid()), u.c, array['owner'])
          or not exists (select 1 from core.lane_policies p where p.lane_id = u.c and p.cross_lane_summary_allowed = 'summary'));
$$;
comment on function core.combined_lanes_readable(text[]) is
  'T-320 review M1: true when the caller (auth.uid()) is owner in EVERY lane of p_lanes and each of those lanes has the policy summary now. Used by the read policy of brief.combined_summaries. Definer: lane_policies is not readable to every role. About the caller only.';
revoke all on function core.combined_lanes_readable(text[]) from public, anon, service_role;
grant execute on function core.combined_lanes_readable(text[]) to authenticated;

alter policy combined_summaries_select on brief.combined_summaries
  using (
    (select auth.jwt() ->> 'aal') = 'aal2'
    and owner_user_id = (select auth.uid())
    and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'own_mail'))::text[])
    and lanes <@ ((select core.allowed_lanes((select auth.uid()), 'own_mail'))::text[])
    and core.combined_lanes_readable(lanes)
    and expires_at > pg_catalog.now()
  );

-- ---------------------------------------------------------------- M3
create function brief.combined_content_ok(p_content jsonb)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when pg_catalog.jsonb_typeof(p_content) is distinct from 'object' then false
    when pg_catalog.octet_length(p_content::text) > 16384 then false
    when (p_content - 'lines' - 'notes') <> '{}'::jsonb then false
    when coalesce(pg_catalog.jsonb_typeof(p_content -> 'lines'), 'array') <> 'array' or coalesce(pg_catalog.jsonb_typeof(p_content -> 'notes'), 'array') <> 'array' then false
    when coalesce(pg_catalog.jsonb_array_length(p_content -> 'lines'), 0) > 4 or coalesce(pg_catalog.jsonb_array_length(p_content -> 'notes'), 0) > 8 then false
    else not exists (select 1 from pg_catalog.jsonb_array_elements(coalesce(p_content -> 'lines', '[]'::jsonb)) as e (v)
                     where pg_catalog.jsonb_typeof(e.v) <> 'string' or pg_catalog.char_length(e.v #>> '{}') > 400)
       and not exists (select 1 from pg_catalog.jsonb_array_elements(coalesce(p_content -> 'notes', '[]'::jsonb)) as e (v)
                     where pg_catalog.jsonb_typeof(e.v) <> 'string' or (e.v #>> '{}') !~ '^[a-z_]{1,64}$')
  end;
$$;
comment on function brief.combined_content_ok(jsonb) is
  'T-320 review M3: a combined-summary content is valid: an object with only lines (at most 4 strings of at most 400 characters) and notes (at most 8 codes matching ^[a-z_]{1,64}$), at most 16384 bytes. Used by a CHECK constraint.';
revoke all on function brief.combined_content_ok(jsonb) from public, anon, authenticated;
grant execute on function brief.combined_content_ok(jsonb) to service_role;
alter table brief.combined_summaries drop constraint combined_summaries_content_check;
alter table brief.combined_summaries add constraint combined_summaries_content_check check (brief.combined_content_ok(content));

-- ---------------------------------------------------------------- M2 (the guard) and L6 (the save)
create or replace function brief.combined_summaries_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
begin
  if not exists (select 1 from core.lanes l where l.code = new.lane_id and l.enabled) then
    raise exception 'brief.combined_summaries: lane is not enabled' using errcode = '22023';
  end if;
  if not brief.combined_lanes_ok(new.lane_id, new.lanes) then
    raise exception 'brief.combined_summaries: the lane list is not valid' using errcode = '23514';
  end if;
  -- The owner holds own_mail in EVERY listed lane (core.allowed_lanes is empty, never null, when the caller may not resolve the user).
  if not (new.lanes <@ core.allowed_lanes(new.owner_user_id, 'own_mail')) then
    raise exception 'brief.combined_summaries: the owner does not hold own_mail in every listed lane' using errcode = '23514';
  end if;
  -- ... and is owner there, and every listed lane allows its summary to be combined.
  if exists (select 1 from pg_catalog.unnest(new.lanes) as u (c) where not core.has_lane_role(new.owner_user_id, u.c, array['owner'])) then
    raise exception 'brief.combined_summaries: the owner is not owner in every listed lane' using errcode = '23514';
  end if;
  if exists (select 1 from pg_catalog.unnest(new.lanes) as u (c)
             where not exists (select 1 from core.lane_policies p where p.lane_id = u.c and p.cross_lane_summary_allowed = 'summary')) then
    raise exception 'brief.combined_summaries: every listed lane needs the lane policy summary' using errcode = '23514';
  end if;
  -- EVERY source id is the owner's own, non-failed briefing in the lane at the same position of `lanes` (T-320 review M2). The owner holds
  -- own_mail in every listed lane (checked above), so this reveals nothing they cannot read.
  if pg_catalog.cardinality(new.source_briefing_ids) <> pg_catalog.cardinality(new.lanes)
     or exists (select 1 from pg_catalog.generate_subscripts(new.lanes, 1) as g (i)
                where not exists (select 1 from brief.briefings b
                                  where b.id = new.source_briefing_ids[g.i] and b.lane_id = new.lanes[g.i]
                                    and b.owner_user_id = new.owner_user_id and b.status <> 'failed')) then
    raise exception 'brief.combined_summaries: the source must be the owner''s own non-failed briefing in this lane' using errcode = '23514';
  end if;
  if new.content ? 'replies' then
    raise exception 'brief.combined_summaries: reply drafts are never stored here' using errcode = '23514';
  end if;
  if new.expires_at > pg_catalog.clock_timestamp() + interval '24 hours' then
    raise exception 'brief.combined_summaries: a paragraph lives at most 24 hours' using errcode = '23514';
  end if;
  return new;
end;
$$;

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
  -- A save is the end of a claimed run: it needs the caller's open combined claim, started within 10 minutes (older ones are treated as lost, as in
  -- brief.briefing_claim), so writes are bounded by the 4 a day.
  if not exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = v_uid and r.kind = 'combined' and r.status = 'running'
                 and r.started_at > pg_catalog.clock_timestamp() - interval '10 minutes') then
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
