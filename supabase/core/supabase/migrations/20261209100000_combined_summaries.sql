-- T-320 (combined summary, Part B, docs/specs/group-summary.md section 6): storage, claims, RLS.
--
-- brief.combined_summaries holds ONE model-written paragraph across the companies (lanes) a person OWNS, as ONE COPY PER COMPANY: each row has its own
-- lane_id (rule 3), all copies of one paragraph share combo_id, and every copy lists the whole set in `lanes`. The text was written from each company's
-- own saved summary under that company's own lane policy (cross_lane_summary_allowed = 'summary'). A copy is readable only by its owner, only while the
-- owner holds own_mail in EVERY listed lane and in the row's lane, only at AAL2, and only until expires_at (24 hours after it was written).
-- Because the table holds text derived from more than one company, the rules are enforced in four places that do not depend on each other:
--   * the CHECK constraints (shape of `lanes`, sources, content keys and size, the 24-hour bound) hold for every writer and cannot be skipped;
--   * the guard trigger (before insert) re-checks ownership, the policy and the source briefing for EVERY writer, service_role included;
--   * RLS (select only; no insert, update or delete policy for authenticated);
--   * the owner's save function core.combined_summary_save_own (definer) repeats the person-level checks and needs an open claim.
-- Differences from the spec text, all stricter (see .agent/notes/T-320.md): the trigger and the save function require the owner role, the own_mail view and
-- the policy `summary` for EVERY lane in `lanes` (the spec names the row's lane for the role and policy); `content` may hold only `lines` and `notes`;
-- the save needs the caller's open `combined` claim in p_lane; a release function for combined claims exists (the spec says claims are released).
--
-- Claims: brief.briefing_runs.kind gains 'combined'. The gates of spec 6.6 live in brief.briefing_claim_combined (one running per owner and lane for
-- 2 minutes, 4 per owner and lane per New York day counting lost ones, a 10-minute pause after any combined attempt, a Regenerate once per 30 minutes
-- after any combined attempt). brief.briefing_claim delegates the kind 'combined' to it. Combined claims are not counted by, and do not block, any other
-- kind: the 6-per-day cap and the one-running gate of the summary claims, and core.briefing_run_state, now ignore them. Everything else in
-- brief.briefing_claim and core.briefing_run_state is copied unchanged from 20261126100000 / 20261124150000.
-- Tests: 342_combined_summaries.test.sql (plus 306, 319, 324 unchanged, and the catalog tests 050, 335, 336, 337 extended).

-- ---------------------------------------------------------------- the claim kind
alter table brief.briefing_runs drop constraint if exists briefing_runs_kind_check;
alter table brief.briefing_runs add constraint briefing_runs_kind_check check (kind in ('auto', 'regenerate', 'schedule', 'manual', 'combined'));

-- ---------------------------------------------------------------- the table
-- The shape of a lane list: 2 to 8 distinct codes, each ^[A-Z]{1,8}$, sorted in byte order, containing the row's lane. In a CHECK (through this
-- immutable helper) rather than only in the trigger, so that no writer and no trigger setting can skip it, and the caller's order is never trusted.
create function brief.combined_lanes_ok(p_lane text, p_lanes text[])
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select p_lane is not null and p_lanes is not null
     and pg_catalog.array_ndims(p_lanes) = 1
     and pg_catalog.cardinality(p_lanes) between 2 and 8
     and p_lane = any (p_lanes)
     and not exists (select 1 from pg_catalog.unnest(p_lanes) as u (c) where u.c is null or u.c !~ '^[A-Z]{1,8}$')
     and p_lanes = (select pg_catalog.array_agg(u.c order by u.c collate "C") from pg_catalog.unnest(p_lanes) as u (c))
     and (select pg_catalog.count(distinct u.c) from pg_catalog.unnest(p_lanes) as u (c)) = pg_catalog.cardinality(p_lanes);
$$;
comment on function brief.combined_lanes_ok(text, text[]) is
  'T-320: a combined-summary lane list is valid: 2 to 8 distinct codes matching ^[A-Z]{1,8}$, sorted in byte order, containing p_lane. Used by a CHECK constraint.';
revoke all on function brief.combined_lanes_ok(text, text[]) from public, anon, authenticated;
grant execute on function brief.combined_lanes_ok(text, text[]) to service_role;

create table brief.combined_summaries (
  id uuid primary key default gen_random_uuid(),
  combo_id uuid not null,
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  owner_user_id uuid not null references core.users (id) on update restrict on delete cascade,
  lanes text[] not null,
  source_briefing_ids uuid[] not null,
  status text not null check (status in ('ready', 'failed')),
  -- {lines[], notes[]}: the paragraph's sentences and codes only; no mail or calendar text, no replies (rule 6).
  content jsonb not null default '{}',
  model text check (pg_catalog.length(model) between 1 and 128),
  prepared_at timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at timestamptz not null,
  created_at timestamptz not null default pg_catalog.now(),
  constraint combined_summaries_combo_lane_key unique (combo_id, lane_id),
  constraint combined_summaries_lanes_check check (brief.combined_lanes_ok(lane_id, lanes)),
  constraint combined_summaries_sources_check check (
    pg_catalog.array_ndims(source_briefing_ids) = 1
    and pg_catalog.cardinality(source_briefing_ids) = pg_catalog.cardinality(lanes)
    and pg_catalog.array_position(source_briefing_ids, null) is null
  ),
  constraint combined_summaries_content_check check (
    case when pg_catalog.jsonb_typeof(content) = 'object' then
      pg_catalog.octet_length(content::text) <= 16384
      and (content - 'lines' - 'notes') = '{}'::jsonb
      and coalesce(pg_catalog.jsonb_typeof(content -> 'lines'), 'array') = 'array'
      and coalesce(pg_catalog.jsonb_typeof(content -> 'notes'), 'array') = 'array'
    else false end
  ),
  -- Never longer than 24 hours, whoever writes (the shortest lane retention is 1 day).
  constraint combined_summaries_expiry_check check (expires_at > prepared_at and expires_at <= prepared_at + interval '24 hours')
);
comment on table brief.combined_summaries is
  'T-320: one copy per company of a model-written paragraph across the companies its owner owns (spec group-summary 6.4). lane_id per copy; combo_id shared; lanes = the whole set. Owner-only, AAL2, own_mail in every listed lane, 24 hours. Written only by core.combined_summary_save_own (and service_role through the guard trigger); append-only.';
comment on column brief.combined_summaries.content is '{lines[], notes[]} only (checked); at most 16384 bytes; never mail or calendar text.';
create index combined_summaries_lane_owner_idx on brief.combined_summaries (lane_id, owner_user_id, prepared_at desc);
create index combined_summaries_owner_idx on brief.combined_summaries (owner_user_id);
create index combined_summaries_expires_idx on brief.combined_summaries (lane_id, expires_at);

-- Checks every writer meets, service_role included (the save function runs the same trigger).
create function brief.combined_summaries_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_idx integer;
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
  -- The source for THIS copy's lane is the owner's own, non-failed briefing in that lane.
  v_idx := pg_catalog.array_position(new.lanes, new.lane_id);
  if v_idx is null or not exists (select 1 from brief.briefings b
                                  where b.id = new.source_briefing_ids[v_idx] and b.lane_id = new.lane_id
                                    and b.owner_user_id = new.owner_user_id and b.status <> 'failed') then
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
comment on function brief.combined_summaries_guard() is
  'T-320: before insert, for every writer: lane enabled, lane list valid, own_mail + owner role + policy summary in EVERY listed lane, the source is the owner''s own non-failed briefing in the row''s lane, no replies, at most 24 hours.';
revoke all on function brief.combined_summaries_guard() from public, anon, authenticated;
create trigger combined_summaries_guard before insert on brief.combined_summaries
  for each row execute function brief.combined_summaries_guard();

alter table brief.combined_summaries enable row level security;
create policy combined_summaries_select on brief.combined_summaries
  for select to authenticated
  using (
    (select auth.jwt() ->> 'aal') = 'aal2'
    and owner_user_id = (select auth.uid())
    and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'own_mail'))::text[])
    and lanes <@ ((select core.allowed_lanes((select auth.uid()), 'own_mail'))::text[])
    and expires_at > pg_catalog.now()
  );
-- No insert, update or delete policy for authenticated. Append-only: service_role may insert (through the guard) and delete (retention) but never update.
revoke all on brief.combined_summaries from public, anon, authenticated, service_role;
grant select on brief.combined_summaries to authenticated;
grant select, insert, delete on brief.combined_summaries to service_role;

-- ---------------------------------------------------------------- claims
-- The gates of spec 6.6 for kind 'combined', per owner and lane. Every refusal RETURNS {id: null, gate}; the lost-claim closing in
-- brief.briefing_claim (before it delegates here) is therefore committed.
create function brief.briefing_claim_combined(p_lane text, p_uid uuid, p_regenerate boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (pg_catalog.clock_timestamp() at time zone 'America/New_York')::date;
  v_id uuid;
begin
  if p_lane is null or p_lane !~ '^[A-Z]{1,8}$' or p_uid is null or p_regenerate is null then
    raise exception 'invalid arguments' using errcode = '22023';
  end if;
  if not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'lane is not enabled' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brief.briefing_runs:' || p_lane, 0));
  update brief.briefing_runs r set status = 'lost', finished_at = pg_catalog.clock_timestamp()
   where r.lane_id = p_lane and r.status = 'running' and r.kind = 'combined' and r.started_at < pg_catalog.clock_timestamp() - interval '10 minutes';
  if exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind = 'combined' and r.status = 'running'
             and r.started_at > pg_catalog.clock_timestamp() - interval '2 minutes') then
    return pg_catalog.jsonb_build_object('id', null, 'gate', 'running');
  end if;
  -- Every combined claim of the New York day counts, lost ones too (a released run may already have paid for a model call).
  if (select pg_catalog.count(*) from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind = 'combined' and r.day = v_today) >= 4 then
    return pg_catalog.jsonb_build_object('id', null, 'gate', 'cap_reached');
  end if;
  if p_regenerate and exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind = 'combined'
                              and r.started_at > pg_catalog.clock_timestamp() - interval '30 minutes') then
    return pg_catalog.jsonb_build_object('id', null, 'gate', 'rate_limited');
  end if;
  if exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind = 'combined'
             and r.started_at > pg_catalog.clock_timestamp() - interval '10 minutes') then
    return pg_catalog.jsonb_build_object('id', null, 'gate', 'cooldown');
  end if;
  insert into brief.briefing_runs (lane_id, owner_user_id, kind) values (p_lane, p_uid, 'combined') returning id into v_id;
  return pg_catalog.jsonb_build_object('id', v_id, 'gate', null);
end;
$$;
comment on function brief.briefing_claim_combined(text, uuid, boolean) is
  'T-320: the gates of a combined-summary claim per owner and lane: one running (2 min), 4 per New York day (every claim counts, lost ones too), 10-minute pause after any combined attempt, a Regenerate once per 30 minutes after any combined attempt. Returns {id, gate}. Called by brief.briefing_claim and the owner wrapper only.';
revoke all on function brief.briefing_claim_combined(text, uuid, boolean) from public, anon, authenticated, service_role;

-- brief.briefing_claim: body copied from 20261126100000 with three edits, each marked "T-320": the kind 'combined' is accepted and delegated; the
-- one-running gate and the daily cap of the other kinds ignore combined claims.
create or replace function brief.briefing_claim(p_lane text, p_uid uuid, p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (pg_catalog.clock_timestamp() at time zone 'America/New_York')::date;
  v_id uuid;
begin
  if p_lane is null or p_lane !~ '^[A-Z]{1,8}$' or p_uid is null or p_kind not in ('auto', 'regenerate', 'schedule', 'manual', 'combined') then
    raise exception 'invalid arguments' using errcode = '22023';
  end if;
  if not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'lane is not enabled' using errcode = '22023';
  end if;
  -- T-320: a combined claim has its own gates.
  if p_kind = 'combined' then
    return brief.briefing_claim_combined(p_lane, p_uid, false);
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brief.briefing_runs:' || p_lane, 0));
  -- A claim open for more than 10 minutes was lost (crash, timeout): close it as lost (still counted toward the cap). Committed
  -- step: every refusal below returns normally instead of raising.
  update brief.briefing_runs r set status = 'lost', finished_at = pg_catalog.clock_timestamp()
   where r.lane_id = p_lane and r.status = 'running' and r.started_at < pg_catalog.clock_timestamp() - interval '10 minutes';
  if p_kind = 'schedule' then
    -- Per lane + owner + New York day (T-235 part 1 re-check M1): an Inngest retry reuses a claim that is still RUNNING; a
    -- day that already has a finished ('done') schedule run answers gate 'done' (the job skips); after a failed or lost run a
    -- retry inserts a NEW claim, so every model attempt counts toward the cap.
    select r.id into v_id from brief.briefing_runs r
     where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind = 'schedule' and r.day = v_today and r.status = 'running'
     order by r.started_at limit 1;
    if v_id is not null then
      return pg_catalog.jsonb_build_object('id', v_id, 'gate', null);
    end if;
    select r.id into v_id from brief.briefing_runs r
     where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind = 'schedule' and r.day = v_today and r.status = 'done'
     order by r.started_at limit 1;
    if v_id is not null then
      return pg_catalog.jsonb_build_object('id', v_id, 'gate', 'done');
    end if;
  else
    if p_kind = 'auto' and exists (select 1 from brief.briefings b where b.lane_id = p_lane and b.owner_user_id = p_uid and b.status <> 'failed'
                                   and b.prepared_at > pg_catalog.clock_timestamp() - interval '3 hours')
                                   -- T-270: a summary made before the user's newest connection first synced is stale, whatever its age.
                                   and not brief.briefing_sources_newer(p_lane, p_uid) then
      return pg_catalog.jsonb_build_object('id', null, 'gate', 'not_stale');
    end if;
    -- T-320: "and r.kind <> 'combined'"
    if exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.status = 'running' and r.kind <> 'combined' and r.started_at > pg_catalog.clock_timestamp() - interval '2 minutes') then
      return pg_catalog.jsonb_build_object('id', null, 'gate', 'running');
    end if;
    -- Every claim of the day counts, lost ones too (T-235 part 1 re-check H1): a released or crashed run may already have
    -- paid for a model call, so the 6 per owner and day stay a hard bound. T-320: combined claims have their own cap of 4.
    if (select count(*) from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind <> 'combined' and r.day = v_today) >= 6 then
      return pg_catalog.jsonb_build_object('id', null, 'gate', 'cap_reached');
    end if;
    if p_kind = 'regenerate' and exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind = 'regenerate'
                                         and r.started_at > pg_catalog.clock_timestamp() - interval '30 minutes') then
      return pg_catalog.jsonb_build_object('id', null, 'gate', 'rate_limited');
    end if;
    if p_kind = 'auto' and exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = p_uid and r.kind in ('auto', 'regenerate', 'manual')
                                   and r.started_at > pg_catalog.clock_timestamp() - interval '10 minutes') then
      return pg_catalog.jsonb_build_object('id', null, 'gate', 'cooldown');
    end if;
  end if;
  insert into brief.briefing_runs (lane_id, owner_user_id, kind) values (p_lane, p_uid, p_kind) returning id into v_id;
  return pg_catalog.jsonb_build_object('id', v_id, 'gate', null);
end;
$$;
comment on function brief.briefing_claim(text, uuid, text) is
  'T-235: claims one briefing run: stale (auto: latest briefing older than 3 h, or made before the user''s newest connection first synced, T-270), one running per owner (2 min), 6 per owner and New York day (every claim counts, lost ones too), Regenerate once per 30 min, 10 min pause after an auto/regenerate/manual attempt. A schedule claim is never gated by the cap; a running one is reused, a finished day answers gate done, a failed retry adds a counted claim. T-320: the kind combined has its own gates (brief.briefing_claim_combined) and is not counted by the other kinds. Returns {id, gate}. Definer wrappers only.';
revoke all on function brief.briefing_claim(text, uuid, text) from public, anon, authenticated, service_role;

-- core.briefing_run_state: body copied from 20261124150000; combined claims are not shown ("Updating summary..." is about the company summary).
create or replace function core.briefing_run_state(p_lane text)
returns table (running boolean, last_regenerate_at timestamptz, runs_today integer, latest_prepared_at timestamptz, last_attempt_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (pg_catalog.clock_timestamp() at time zone 'America/New_York')::date;
begin
  -- Not the owner / not AAL2 / no view: no row (the card then shows no controls).
  if v_uid is null or (select auth.jwt() ->> 'aal') is distinct from 'aal2' or p_lane is null
     or not core.may_brief(v_uid, p_lane) then
    return;
  end if;
  return query
  select exists (select 1 from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = v_uid and r.kind <> 'combined' and r.status = 'running' and r.started_at > pg_catalog.clock_timestamp() - interval '2 minutes'),
         (select max(r.started_at) from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = v_uid and r.kind = 'regenerate'),
         (select count(*)::integer from brief.briefing_runs r where r.lane_id = p_lane and r.owner_user_id = v_uid and r.kind <> 'combined' and r.day = v_today),
         (select max(b.prepared_at) from brief.briefings b where b.lane_id = p_lane and b.owner_user_id = v_uid and b.status <> 'failed'),
         (select max(b.prepared_at) from brief.briefings b where b.lane_id = p_lane and b.owner_user_id = v_uid);
end;
$$;
comment on function core.briefing_run_state(text) is
  'T-235: for a member holding own_mail (AAL2): a run is open (2 min), the last Regenerate, runs today (New York day, every claim incl. lost; per owner, T-247), the caller''s newest non-failed and newest briefing times. Combined-summary claims are not counted (T-320). No row for anyone else.';
revoke all on function core.briefing_run_state(text) from public, anon, service_role;
grant execute on function core.briefing_run_state(text) to authenticated;

-- The owner's wrapper. AAL2, owner role and own_mail in the lane, and the lane's policy is summary (a claim in a lane that would never be combined
-- is refused before it costs anything). p_regenerate marks the Regenerate menu item (30-minute gate).
create function core.briefing_claim_combined(p_lane text, p_regenerate boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or (select auth.jwt() ->> 'aal') is distinct from 'aal2' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_lane is null or p_regenerate is null or not core.has_lane_role(v_uid, p_lane, array['owner']) or not core.may_brief(v_uid, p_lane)
     or not exists (select 1 from core.lane_policies p where p.lane_id = p_lane and p.cross_lane_summary_allowed = 'summary') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return brief.briefing_claim_combined(p_lane, v_uid, p_regenerate);
end;
$$;
comment on function core.briefing_claim_combined(text, boolean) is
  'T-320: the signed-in owner (AAL2, own_mail, lane policy summary) claims a combined-summary run in one lane. 4 per New York day, one running, 10-minute pause, Regenerate once per 30 minutes. Returns {id, gate}.';
revoke all on function core.briefing_claim_combined(text, boolean) from public, anon, service_role;
grant execute on function core.briefing_claim_combined(text, boolean) to authenticated;

-- A later company refused, or the run could not start: the caller releases their OWN open combined claim (closed as lost; it still counts).
create function core.briefing_claim_combined_release(p_lane text, p_claim uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer;
begin
  if v_uid is null or (select auth.jwt() ->> 'aal') is distinct from 'aal2' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_lane is null or p_claim is null or not core.may_brief(v_uid, p_lane) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update brief.briefing_runs r set status = 'lost', finished_at = pg_catalog.clock_timestamp()
   where r.id = p_claim and r.lane_id = p_lane and r.owner_user_id = v_uid and r.status = 'running' and r.kind = 'combined';
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;
comment on function core.briefing_claim_combined_release(text, uuid) is
  'T-320: the claiming owner (AAL2, own_mail) releases their own open combined claim; closed as lost, still counted toward the 4 a day.';
revoke all on function core.briefing_claim_combined_release(text, uuid) from public, anon, service_role;
grant execute on function core.briefing_claim_combined_release(text, uuid) to authenticated;

-- ---------------------------------------------------------------- save, read, retention
create function core.combined_summary_save_own(p_lane text, p_combo uuid, p_lanes text[], p_sources uuid[], p_status text, p_content jsonb, p_model text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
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
  insert into brief.combined_summaries (combo_id, lane_id, owner_user_id, lanes, source_briefing_ids, status, content, model, expires_at)
  values (p_combo, p_lane, v_uid, p_lanes, p_sources, p_status, p_content, p_model, pg_catalog.clock_timestamp() + interval '24 hours')
  returning brief.combined_summaries.id into v_id;
  perform brief.briefing_runs_close(p_lane, v_uid, array['combined'], p_status);
  return v_id;
end;
$$;
comment on function core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text) is
  'T-320: the signed-in owner (AAL2) saves their own copy of a combined paragraph in p_lane: owner role + own_mail in p_lane, p_lanes inside their own_mail lanes and valid (sorted, 2 to 8, contains p_lane), lane policy summary, an open combined claim; the guard trigger checks the sources and content; expires in 24 hours; closes the claim.';
revoke all on function core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text) from public, anon, service_role;
grant execute on function core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text) to authenticated;

create function core.combined_summary_latest(p_lane text)
returns table (combo_id uuid, lanes text[], source_briefing_ids uuid[], status text, content jsonb, model text, prepared_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.combo_id, c.lanes, c.source_briefing_ids, c.status, c.content, c.model, c.prepared_at
  from brief.combined_summaries c
  where c.lane_id = p_lane and c.owner_user_id = (select auth.uid()) and c.expires_at > pg_catalog.now()
  order by c.prepared_at desc
  limit 1;
$$;
comment on function core.combined_summary_latest(text) is
  'T-320: the caller''s newest unexpired copy in p_lane. Invoker: RLS on brief.combined_summaries applies (AAL2, own row, own_mail in every listed lane).';
revoke all on function core.combined_summary_latest(text) from public, anon, service_role;
grant execute on function core.combined_summary_latest(text) to authenticated;

-- Retention: expired copies of one lane. The retention job calls the core wrapper (core is the exposed schema), like the other purges.
create function brief.combined_summaries_purge(p_lane text)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_n integer;
begin
  if p_lane is null or not exists (select 1 from core.lanes l where l.code = p_lane) then
    raise exception 'unknown lane' using errcode = '22023';
  end if;
  delete from brief.combined_summaries c where c.lane_id = p_lane and c.expires_at <= pg_catalog.clock_timestamp();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
comment on function brief.combined_summaries_purge(text) is 'T-320 retention: deletes the expired combined-summary copies of one lane (any lane that exists). service_role only.';
revoke all on function brief.combined_summaries_purge(text) from public, anon, authenticated;
grant execute on function brief.combined_summaries_purge(text) to service_role;
create function core.combined_summaries_purge(p_lane text)
returns integer
language sql
security invoker
set search_path = ''
as $$ select brief.combined_summaries_purge(p_lane); $$;
comment on function core.combined_summaries_purge(text) is 'T-320 retention entry for the retention job: brief.combined_summaries_purge. service_role only.';
revoke all on function core.combined_summaries_purge(text) from public, anon, authenticated;
grant execute on function core.combined_summaries_purge(text) to service_role;
