-- T-368: the `teams` AI policy category (D-114; Saurabh, Dec 5, 2026, reverses D-69 for READING). A company's Teams chats may reach the AI model only when
-- its lane policy lists `teams`. This migration gives NO company the category: a human adds it per company (production: the lead's part file).
--
-- 1. core.lane_policies.llm_allowed_categories accepts 'teams' (every earlier category is kept, as 20261113140000_news.sql did for 'web').
-- 2. core.ai_tool_gate accepted a fixed list of category names ('invalid category' otherwise): a copy of the newest definition
--    (20261109100000_brain_import.sql) with 'teams' added to that list. Nothing else changes (same checks, order, grants, rate limit).
-- 3. core.ai_chat_turn (newest: 20261113140000_news.sql) and core.ai_tool_categories (20261108100000) are NOT changed: the first leaves out only
--    'brain_import' and 'web', so 'teams' is passed on to the app; the second returns the whole list for a caller who may use the assistant.
--    The app keeps only the names it has tools for.
-- Tests: 349_teams_policy.test.sql.

alter table core.lane_policies drop constraint if exists lane_policies_llm_allowed_categories_check;
alter table core.lane_policies add constraint lane_policies_llm_allowed_categories_check
  check (llm_allowed_categories <@ array['email', 'calendar', 'docs', 'finance', 'finance_summary', 'tasks', 'brain_import', 'web', 'teams']::text[]);


create or replace function core.ai_tool_gate(p_lane text, p_view text, p_category text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_enabled boolean;
  v_categories text[];
  v_window timestamptz;
  v_calls integer;
  -- The limit is not a parameter: a member calling this RPC directly must not be able to pick a window that resets
  -- the counter (T-101 security review M1). Per-lane override: lane_config.assistant.tool_calls_per_minute (1..1000).
  v_limit integer := 30;
  v_raw text;
begin
  if p_lane is null or p_lane !~ '^[A-Z]{1,8}$' then
    raise exception 'invalid lane' using errcode = '22023';
  end if;
  if p_view is null or not (p_view = any (core.view_names())) then
    raise exception 'invalid view' using errcode = '22023';
  end if;
  if p_category is null or not (p_category = any (array['email', 'calendar', 'docs', 'finance', 'finance_summary', 'tasks', 'brain_import', 'teams']::text[])) then
    raise exception 'invalid category' using errcode = '22023';
  end if;

  if v_uid is null or coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' then
    return jsonb_build_object('allowed', false, 'reason', 'mfa_required', 'role', null);
  end if;

  select m.role, l.enabled into v_role, v_enabled
  from core.memberships m
  join core.lanes l on l.code = m.lane_id
  where m.user_id = v_uid and m.lane_id = p_lane;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'not_member', 'role', null);
  end if;
  -- admin_technical has no access to any content (spec §3), whatever views exist.
  if v_role = 'admin_technical' then
    return jsonb_build_object('allowed', false, 'reason', 'role_denied', 'role', v_role);
  end if;
  if not v_enabled then
    return jsonb_build_object('allowed', false, 'reason', 'lane_disabled', 'role', v_role);
  end if;

  select lp.llm_allowed_categories into v_categories from core.lane_policies lp where lp.lane_id = p_lane;
  if not (p_category = any (coalesce(v_categories, '{}'::text[]))) then
    return jsonb_build_object('allowed', false, 'reason', 'category_denied', 'role', v_role);
  end if;

  if not (p_lane = any (core.allowed_lanes(v_uid, 'assistant'))) or not (p_lane = any (core.allowed_lanes(v_uid, p_view))) then
    return jsonb_build_object('allowed', false, 'reason', 'view_denied', 'role', v_role);
  end if;

  select c.config -> 'assistant' ->> 'tool_calls_per_minute' into v_raw
  from core.lane_config c where c.lane_id = p_lane order by c.version desc limit 1;
  if v_raw ~ '^[0-9]{1,4}$' and v_raw::integer between 1 and 1000 then
    v_limit := v_raw::integer;
  end if;

  -- Fixed 60-second window; the counter only increments while under the limit, so a denied call does not extend it.
  v_window := pg_catalog.date_trunc('minute', now());
  delete from core.ai_tool_rate r where r.lane_id = p_lane and r.user_id = v_uid and r.window_start < v_window;
  insert into core.ai_tool_rate as r (lane_id, user_id, window_start, calls)
  values (p_lane, v_uid, v_window, 1)
  on conflict (lane_id, user_id, window_start) do update set calls = r.calls + 1 where r.calls < v_limit
  returning r.calls into v_calls;
  if v_calls is null then
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited', 'role', v_role);
  end if;

  return jsonb_build_object('allowed', true, 'reason', null, 'role', v_role);
end;
$$;
comment on function core.ai_tool_gate(text, text, text) is
  'Assistant policy gate (T-101): aal2, membership/role, lane enabled, llm_allowed_categories, assistant + required view, rate limit (30/min or lane_config.assistant.tool_calls_per_minute), for auth.uid() only. Returns {allowed, reason, role}; no data.';
revoke all on function core.ai_tool_gate(text, text, text) from public, anon, service_role;
grant execute on function core.ai_tool_gate(text, text, text) to authenticated;

