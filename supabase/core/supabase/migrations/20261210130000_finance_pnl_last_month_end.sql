-- T-334 (spec docs/specs/finance.md 16.3), follow-up to migration B (20261210110000), written because B was already applied to the local database
-- when its test found the fault (a migration that was applied is never edited): core.finance_pnl asked the window for a report whose end date is
-- ANYWHERE from the first day of last month to its last day. For 'last_month' the spec says p_end_from = p_end_to = the last day of the month, so a
-- report that ends earlier in that month (a part-month report) must not be read. The other periods are unchanged (end_from = start).
-- Same signature, same grants and comment, so this is create or replace. Read-only.

create or replace function core.finance_pnl(p_lane text, p_period text, p_basis text default null)
returns table (
  state text,
  as_of timestamptz,
  last_sync_at timestamptz,
  connection_status text,
  period text,
  window_start date,
  window_end date,
  pnl_reason text,
  pnl_income numeric(18,2),
  pnl_expenses numeric(18,2),
  pnl_net numeric(18,2),
  pnl_start date,
  pnl_end date,
  pnl_method text,
  pnl_partial boolean,
  pnl_as_of timestamptz,
  basis text,
  default_basis text,
  pnl_basis_requested text,
  pnl_income_only numeric(18,2),
  pnl_other_income numeric(18,2),
  pnl_cogs numeric(18,2),
  pnl_expenses_only numeric(18,2),
  pnl_other_expenses numeric(18,2)
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c record;
  pw record;
  v_today date := (pg_catalog.now() at time zone 'America/New_York')::date;
  v_start date;
  v_end_from date;
  v_end_to date;
  v_window_end date;
  v_default text;
  v_basis text;
  v_state text;
  v_as_of timestamptz;
  v_has_data boolean;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  if p_period is null or p_period not in ('week', 'mtd', 'last_month', 'ytd') then
    raise exception 'period must be week, mtd, last_month or ytd' using errcode = '22023';
  end if;
  if p_basis is not null and p_basis not in ('accrual', 'cash') then
    raise exception 'basis must be accrual or cash' using errcode = '22023';
  end if;
  -- Business week = Saturday to Friday (rule 11): the most recent Saturday on or before today.
  v_window_end := v_today;
  if p_period = 'week' then
    v_start := v_today - ((pg_catalog.date_part('dow', v_today)::integer + 1) % 7);
    v_end_from := v_start;
    v_end_to := v_start + 6;
  elsif p_period = 'mtd' then
    v_start := pg_catalog.date_trunc('month', v_today::timestamp)::date;
    v_end_from := v_start;
    v_end_to := (v_start + interval '1 month' - interval '1 day')::date;
  elsif p_period = 'last_month' then
    -- The previous calendar month (New York); its report ends on its last day, and so does the window.
    v_start := (pg_catalog.date_trunc('month', v_today::timestamp) - interval '1 month')::date;
    v_end_to := (pg_catalog.date_trunc('month', v_today::timestamp)::date - 1);
    v_end_from := v_end_to;
    v_window_end := v_end_to;
  else
    v_start := pg_catalog.date_trunc('year', v_today::timestamp)::date;
    v_end_from := v_start;
    v_end_to := (v_start + interval '1 year' - interval '1 day')::date;
  end if;
  select * into c from core.home_finance_context(p_lane);
  if not coalesce(c.allowed, false) then
    return query select 'no_access'::text, null::timestamptz, null::timestamptz, null::text, p_period, null::date, null::date,
      null::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::text, null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
    return;
  end if;
  v_default := core.finance_default_basis(p_lane);
  v_basis := coalesce(p_basis, v_default, 'accrual');
  v_as_of := coalesce(c.last_normalized_at, c.last_sync_at);
  v_has_data := c.last_normalized_at is not null
    or exists (select 1 from fin.invoices i where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections))
    or exists (select 1 from fin.report_cache r where r.lane_id = p_lane and r.connection_id = any (c.qbo_connections));
  v_state := case
    when not c.connected then 'not_connected'
    when c.own_entity is null then 'mapping_missing'
    when not v_has_data then 'no_data'
    else 'ok' end;
  if v_state <> 'ok' then
    return query select v_state, v_as_of, c.last_sync_at, c.connection_status, p_period, v_start, v_window_end,
      null::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      v_basis, v_default, null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
    return;
  end if;
  select * into pw from core.finance_pnl_window(p_lane, v_start, v_end_from, v_end_to, c.mapping_mode, c.qbo_connections, v_basis);
  return query select 'ok'::text, v_as_of, c.last_sync_at, c.connection_status, p_period, v_start, v_window_end,
    pw.pnl_reason, pw.pnl_income, pw.pnl_expenses, pw.pnl_net, pw.pnl_start, pw.pnl_end, pw.pnl_method, coalesce(pw.pnl_partial, false), pw.pnl_as_of,
    v_basis, v_default, pw.pnl_basis_requested, pw.pnl_income_only, pw.pnl_other_income, pw.pnl_cogs, pw.pnl_expenses_only, pw.pnl_other_expenses;
end;
$$;
comment on function core.finance_pnl(text, text, text) is
  'Finance page net income (T-244, T-333, T-334) for week (Sat to today, New York), mtd, last_month (the previous calendar month) or ytd (calendar year) in the asked basis (null = the default, lane_config finance.accounting_method) from the cached P&L report; same gating and states as home_finance. Invoker: RLS applies.';
revoke all on function core.finance_pnl(text, text, text) from public, anon;
grant execute on function core.finance_pnl(text, text, text) to authenticated, service_role;
