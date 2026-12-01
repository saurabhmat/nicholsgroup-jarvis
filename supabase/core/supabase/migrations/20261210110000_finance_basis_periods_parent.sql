-- T-333 + T-334 (spec docs/specs/finance.md 16.2 and 16.3): the Cash / Accrual basis, "last month", the group sums and the parent-account rule.
-- Migration B of three (A: 20261210100000 left-out bank accounts; C: 20261210120000 the A/R account line). Read-only: no table, no write.
--
--   * core.finance_default_basis(p_lane) (new, SECURITY DEFINER, search_path ''): 'accrual' or 'cash' from lane_config finance.accounting_method
--     ('accrual' when absent or not one of the two); NULL for a caller without the finance view at AAL2 for the lane. lane_config is readable only
--     with the config view; this hands out one word (the pattern of core.finance_report_weeks).
--   * core.finance_pnl_window(...) gains a LAST argument p_method ('accrual' | 'cash', else 22023). The 6-argument function is dropped in this
--     file, so no overload remains. It reads only cached rows whose params.method = p_method and that are not column-split reports
--     (not params ? 'columns'). pnl_method is the basis QuickBooks STATES in the report header (Header.ReportBasis, 'accrual' or 'cash', else null);
--     a header that states another basis than the request gives the reason basis_mismatch and no figure. New output columns at the end:
--     pnl_basis_requested (params.method of the row read) and the five group sums pnl_income_only, pnl_other_income, pnl_cogs,
--     pnl_expenses_only, pnl_other_expenses (numeric(18,2), 0 when the group has no row; income = the first two, expenses = the last three).
--     Parent-account rule: a section Header row that carries a non-zero figure is added ONCE to its group when its account id is on no Data row and
--     QuickBooks' own closing Summary of the section equals the header figure plus every Data figure and every other figure-carrying Header figure
--     inside it; otherwise the reason parent_figure_unverified and no figure (fail closed). Rows are numbered with ordinality; levels are the
--     connector's flattened levels.
--   * core.finance_pnl(p_lane, p_period, p_basis default null) replaces core.finance_pnl(text, text) (dropped here). A call with only p_lane and
--     p_period resolves to it (PostgREST resolves by argument names), so the live app keeps working. p_basis null = the default basis. 'last_month' is
--     a new period: the previous calendar month in America/New_York, window_end = its last day. New output columns at the end: basis, default_basis,
--     pnl_basis_requested and the five group sums.
--   * core.home_finance(p_lane) is replaced again (same return type as migration A, create or replace): the month figure reads the default basis.
--
--   Callers that exist today: core.finance_pnl_window is called by core.home_finance and core.finance_pnl only; core.finance_pnl by
--   apps/web/lib/finance-page.ts (named arguments p_lane, p_period); core.home_finance by apps/web/lib/home-finance.ts. No job, view or other function.
--   With no new config key and one cached basis (the default one) every figure is what 20261123100000 returned, apart from pnl_method, which now
--   comes from the report header (null when the header states none) and the new columns.
--   Payroll (D-25): rows removed before the report is cached stay removed in both bases; see the pgTAP file 344 for the tests of the argument.

-- ---------------------------------------------------------------- the default basis
create function core.finance_default_basis(p_lane text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cfg jsonb;
  v_m text;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  if coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' or not (p_lane = any (core.allowed_lanes(auth.uid(), 'finance'))) then
    return null;
  end if;
  select cc.config into v_cfg from core.lane_config_current cc where cc.lane_id = p_lane;
  v_m := case when pg_catalog.jsonb_typeof(v_cfg #> '{finance,accounting_method}') = 'string' then v_cfg #>> '{finance,accounting_method}' end;
  if v_m = 'cash' then
    return 'cash';
  end if;
  return 'accrual';
end;
$$;
comment on function core.finance_default_basis(text) is
  'T-333: the default profit and loss basis (lane_config finance.accounting_method: accrual or cash, accrual when absent or invalid); null for a caller without the finance view at AAL2. Definer only to read that one word.';
revoke all on function core.finance_default_basis(text) from public, anon;
grant execute on function core.finance_default_basis(text) to authenticated, service_role;

-- ---------------------------------------------------------------- the window reader
drop function core.finance_pnl_window(text, date, date, date, text, uuid[]);
create function core.finance_pnl_window(p_lane text, p_start date, p_end_from date, p_end_to date, p_mapping_mode text, p_connections uuid[], p_method text)
returns table (
  pnl_reason text,
  pnl_income numeric(18,2),
  pnl_expenses numeric(18,2),
  pnl_net numeric(18,2),
  pnl_start date,
  pnl_end date,
  pnl_method text,
  pnl_partial boolean,
  pnl_as_of timestamptz,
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
  rep record;
  v_rows jsonb;
  v_basis text;
  v_data_rows integer; v_bad integer; v_hdr_n integer; v_hdr_bad integer; v_lvl_bad integer;
  v_inc numeric(18,2); v_oinc numeric(18,2); v_cogs numeric(18,2); v_exp numeric(18,2); v_oexp numeric(18,2);
  v_pnl_re constant text := '^-?[0-9]{1,16}(\.[0-9]{1,6})?$';
begin
  if p_lane is null or p_start is null or p_end_from is null or p_end_to is null then
    raise exception 'lane and window are required' using errcode = '22004';
  end if;
  if p_method is null or p_method not in ('accrual', 'cash') then
    raise exception 'method must be accrual or cash' using errcode = '22023';
  end if;
  select r.* into rep from fin.report_cache r
  where r.lane_id = p_lane and r.report = 'pnl' and r.connection_id = any (p_connections)
    and r.params ->> 'start_date' = pg_catalog.to_char(p_start, 'YYYY-MM-DD')
    and r.params ->> 'end_date' >= pg_catalog.to_char(p_end_from, 'YYYY-MM-DD')
    and r.params ->> 'end_date' <= pg_catalog.to_char(p_end_to, 'YYYY-MM-DD')
    and r.params ->> 'method' = p_method
    and not (r.params ? 'columns')
  order by r.as_of desc, r.fetched_at desc limit 1;
  if not found then
    return query select 'report_not_cached'::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
    return;
  end if;
  -- The basis QuickBooks states in the report header; anything but accrual or cash counts as "not stated".
  v_basis := case when pg_catalog.lower(rep.payload #>> '{Header,ReportBasis}') in ('accrual', 'cash') then pg_catalog.lower(rep.payload #>> '{Header,ReportBasis}') end;
  if v_basis is not null and v_basis <> p_method then
    return query select 'basis_mismatch'::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
    return;
  elsif p_mapping_mode = 'file_class' and not (rep.params ? 'class') then
    return query select 'report_not_split_by_class'::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
    return;
  elsif coalesce(rep.payload #>> '{Header,SummarizeColumnsBy}', 'Total') <> 'Total' then
    return query select 'report_has_columns'::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
    return;
  end if;
  v_rows := case when pg_catalog.jsonb_typeof(rep.payload #> '{Rows,Row}') = 'array' then rep.payload #> '{Rows,Row}' else '[]'::jsonb end;

  with rws as (
    select e.ord::integer as ord,
           e.j ->> 'type' as typ,
           case when (e.j ->> 'level') ~ '^[0-9]{1,3}$' then (e.j ->> 'level')::integer end as lvl,
           e.j ->> 'group' as grp,
           e.j #>> '{ColData,0,id}' as acct,
           case when (e.j #>> '{ColData,1,value}') ~ v_pnl_re then pg_catalog.round((e.j #>> '{ColData,1,value}')::numeric, 2) end as amt
    from pg_catalog.jsonb_array_elements(v_rows) with ordinality as e(j, ord)
  ), d as (
    select r.* from rws r where r.typ = 'Data' and r.grp in ('Income', 'OtherIncome', 'COGS', 'Expenses', 'OtherExpenses')
  ), hdr as (
    -- section Header rows that carry a figure; the group is the one of the nearest row at level 0 (itself included) that has one;
    -- the section ends at the first following row whose level is not greater than its own.
    select h.ord, h.lvl, h.amt, h.acct,
           (select r.grp from rws r where r.ord <= h.ord and r.lvl = 0 and r.grp is not null order by r.ord desc limit 1) as hgrp,
           (select pg_catalog.min(r.ord) from rws r where r.ord > h.ord and r.lvl <= h.lvl) as close_ord
    from rws h
    where h.typ = 'Header' and h.amt is not null and h.amt <> 0
  ), chk as (
    select x.*,
           (x.acct is not null and not exists (select 1 from rws r where r.typ = 'Data' and r.acct = x.acct)) as id_ok,
           (select r.amt from rws r where r.ord = x.close_ord and r.typ = 'Summary' and r.lvl = x.lvl) as close_amt,
           (select coalesce(pg_catalog.sum(r.amt), 0) from rws r where r.typ = 'Data' and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as data_sum,
           (select pg_catalog.count(*) from rws r where r.typ = 'Data' and r.amt is null and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as data_bad,
           (select coalesce(pg_catalog.sum(r.amt), 0) from rws r where r.typ = 'Header' and r.amt is not null and r.amt <> 0 and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as hdr_sum
    from hdr x
  )
  select
    (select pg_catalog.count(*) from d)::integer,
    (select pg_catalog.count(*) from d where d.amt is null)::integer,
    (select pg_catalog.count(*) from chk)::integer,
    (select pg_catalog.count(*) from chk c
      where not coalesce(c.lvl is not null and c.id_ok and c.close_amt is not null and c.data_bad = 0
                         and c.close_amt = pg_catalog.round(c.amt + c.data_sum + c.hdr_sum, 2), false))::integer,
    (select pg_catalog.count(*) from rws r where r.lvl is null)::integer,
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'Income'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where c.hgrp = 'Income'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'OtherIncome'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where c.hgrp = 'OtherIncome'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'COGS'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where c.hgrp = 'COGS'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'Expenses'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where c.hgrp = 'Expenses'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'OtherExpenses'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where c.hgrp = 'OtherExpenses'), 0)
  into v_data_rows, v_bad, v_hdr_n, v_hdr_bad, v_lvl_bad, v_inc, v_oinc, v_cogs, v_exp, v_oexp;

  if v_data_rows = 0 then
    return query select 'report_empty'::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
  elsif v_bad > 0 then
    return query select 'figure_unreadable'::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
  elsif v_hdr_bad > 0 or (v_hdr_n > 0 and v_lvl_bad > 0) then
    return query select 'parent_figure_unverified'::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      null::text, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric;
  else
    return query select null::text, (v_inc + v_oinc)::numeric(18,2), (v_cogs + v_exp + v_oexp)::numeric(18,2),
      (v_inc + v_oinc - v_cogs - v_exp - v_oexp)::numeric(18,2), (rep.params ->> 'start_date')::date, (rep.params ->> 'end_date')::date,
      v_basis, coalesce(rep.payload #>> '{Header,TotalsWithheld}', 'false') = 'true', rep.as_of,
      rep.params ->> 'method', v_inc, v_oinc, v_cogs, v_exp, v_oexp;
  end if;
end;
$$;
comment on function core.finance_pnl_window(text, date, date, date, text, uuid[], text) is
  'P&L figures (T-244, T-333, T-334) from the newest cached pnl report of one of p_connections (the lane current QuickBooks connections) in the requested basis (params.method = p_method) whose params.start_date = p_start and end_date in [p_end_from, p_end_to]; pnl_method is the basis stated in the report header; the five group sums and their totals come from Data rows plus section header figures that QuickBooks'' own Summary confirms; a reason when absent or unverified. Invoker: RLS applies. Shared by home_finance and finance_pnl.';
revoke all on function core.finance_pnl_window(text, date, date, date, text, uuid[], text) from public, anon;
grant execute on function core.finance_pnl_window(text, date, date, date, text, uuid[], text) to authenticated, service_role;

-- ---------------------------------------------------------------- the Finance page reader
drop function core.finance_pnl(text, text);
create function core.finance_pnl(p_lane text, p_period text, p_basis text default null)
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
    v_end_to := v_start + 6;
  elsif p_period = 'mtd' then
    v_start := pg_catalog.date_trunc('month', v_today::timestamp)::date;
    v_end_to := (v_start + interval '1 month' - interval '1 day')::date;
  elsif p_period = 'last_month' then
    -- The previous calendar month (New York); its report ends on its last day, and so does the window.
    v_start := (pg_catalog.date_trunc('month', v_today::timestamp) - interval '1 month')::date;
    v_end_to := (pg_catalog.date_trunc('month', v_today::timestamp)::date - 1);
    v_window_end := v_end_to;
  else
    v_start := pg_catalog.date_trunc('year', v_today::timestamp)::date;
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
  select * into pw from core.finance_pnl_window(p_lane, v_start, v_start, v_end_to, c.mapping_mode, c.qbo_connections, v_basis);
  return query select 'ok'::text, v_as_of, c.last_sync_at, c.connection_status, p_period, v_start, v_window_end,
    pw.pnl_reason, pw.pnl_income, pw.pnl_expenses, pw.pnl_net, pw.pnl_start, pw.pnl_end, pw.pnl_method, coalesce(pw.pnl_partial, false), pw.pnl_as_of,
    v_basis, v_default, pw.pnl_basis_requested, pw.pnl_income_only, pw.pnl_other_income, pw.pnl_cogs, pw.pnl_expenses_only, pw.pnl_other_expenses;
end;
$$;
comment on function core.finance_pnl(text, text, text) is
  'Finance page net income (T-244, T-333, T-334) for week (Sat to today, New York), mtd, last_month (the previous calendar month) or ytd (calendar year) in the asked basis (null = the default, lane_config finance.accounting_method) from the cached P&L report; same gating and states as home_finance. Invoker: RLS applies.';
revoke all on function core.finance_pnl(text, text, text) from public, anon;
grant execute on function core.finance_pnl(text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------- Home: the default basis (carries migration A's change)
create or replace function core.home_finance(p_lane text)
returns table (
  state text,
  as_of timestamptz,
  last_sync_at timestamptz,
  connection_status text,
  business_date date,
  cash_reason text,
  cash_total numeric(18,2),
  cash_as_of timestamptz,
  cash_accounts jsonb,
  cash_unmapped integer,
  ar_reason text,
  ar_over_30 numeric(18,2),
  ar_invoices integer,
  ar_unmapped integer,
  pnl_reason text,
  pnl_income numeric(18,2),
  pnl_expenses numeric(18,2),
  pnl_net numeric(18,2),
  pnl_start date,
  pnl_end date,
  pnl_method text,
  pnl_partial boolean,
  pnl_as_of timestamptz,
  cash_left_out integer,
  cash_left_out_names jsonb,
  cash_unmapped_names jsonb
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c record;
  v_today date := (pg_catalog.now() at time zone 'America/New_York')::date;
  v_month_start date := pg_catalog.date_trunc('month', (pg_catalog.now() at time zone 'America/New_York'))::date;
  v_state text;
  v_as_of timestamptz;
  v_has_data boolean;
  pw record;
  v_cash_reason text; v_cash_total numeric(18,2); v_cash_as_of timestamptz; v_cash_accounts jsonb := '[]'; v_cash_unmapped integer := 0;
  v_cash_left_out integer := 0; v_left_out_names jsonb := '[]'; v_unmapped_names jsonb := '[]'; v_left text[];
  v_banks_n integer;
  v_ar_reason text; v_ar_sum numeric(18,2); v_ar_n integer; v_ar_unmapped integer; v_inv_any boolean;
  v_pnl_reason text; v_inc numeric(18,2); v_exp numeric(18,2); v_pstart date; v_pend date; v_pmethod text; v_ppartial boolean; v_pas timestamptz;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  select * into c from core.home_finance_context(p_lane);
  if not coalesce(c.allowed, false) then
    return query select 'no_access'::text, null::timestamptz, null::timestamptz, null::text, v_today,
      null::text, null::numeric, null::timestamptz, '[]'::jsonb, 0,
      null::text, null::numeric, 0, 0,
      null::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      0, '[]'::jsonb, '[]'::jsonb;
    return;
  end if;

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
    return query select v_state, v_as_of, c.last_sync_at, c.connection_status, v_today,
      null::text, null::numeric, null::timestamptz, '[]'::jsonb, 0,
      null::text, null::numeric, 0, 0,
      null::text, null::numeric, null::numeric, null::numeric, null::date, null::date, null::text, false, null::timestamptz,
      0, '[]'::jsonb, '[]'::jsonb;
    return;
  end if;

  -- ------------------------------------------------------------ cash (book balance)
  -- T-243: the sum of the current balances (QuickBooks Account.CurrentBalance, kept by the normalizer in fin.accounts) of the
  -- lane's active bank accounts, as of the last books sync. The balance sheet is not read.
  if jsonb_array_length(c.bank_accounts) = 0 then
    v_cash_reason := 'bank_mapping_missing';
  else
    -- The least of the two: a balance is only as fresh as the older of the last sync and the last normalize that stored it.
    v_cash_as_of := least(coalesce(c.last_sync_at, c.last_normalized_at), coalesce(c.last_normalized_at, c.last_sync_at));
    -- T-331: QuickBooks ids of bank-type accounts that are deliberately not cash accounts of this company (strings only).
    v_left := coalesce((select pg_catalog.array_agg(e.v #>> '{}') from pg_catalog.jsonb_array_elements(c.bank_accounts_left_out) e(v)
                        where pg_catalog.jsonb_typeof(e.v) = 'string'), '{}'::text[]);
    with bank as (
      select a.source_id as acct_id, a.name as acct_name, a.current_balance as bal, a.entity_code
      from fin.accounts a
      where a.lane_id = p_lane and a.is_bank and a.active and not a.deleted and a.connection_id = any (c.qbo_connections)
    ), mapped as (
      select b.*,
        (select count(distinct m.j ->> 'owner_entity') from jsonb_array_elements(c.bank_accounts) m(j) where m.j ->> 'qbo_account_id' = b.acct_id) as owners,
        exists (select 1 from jsonb_array_elements(c.bank_accounts) m(j) where m.j ->> 'qbo_account_id' = b.acct_id and m.j ->> 'owner_entity' = c.own_entity) as own,
        (b.entity_code <> c.own_entity) as elsewhere
      from bank b
    )
    select
      coalesce(pg_catalog.sum(x.bal) filter (where x.own), 0),
      coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', x.acct_name, 'book_balance', x.bal,
        'shared', (x.owners > 1 or x.elsewhere)) order by x.acct_name, x.acct_id) filter (where x.own), '[]'::jsonb),
      (pg_catalog.count(*) filter (where x.owners = 0 and not (x.acct_id = any (v_left))))::integer,
      (pg_catalog.count(*) filter (where x.own))::integer,
      (pg_catalog.count(*) filter (where x.owners = 0 and x.acct_id = any (v_left)))::integer,
      (select coalesce(pg_catalog.jsonb_agg(t.n order by t.n, t.i), '[]'::jsonb)
         from (select y.acct_name as n, y.acct_id as i from mapped y where y.owners = 0 and y.acct_id = any (v_left) order by y.acct_name, y.acct_id limit 20) t),
      (select coalesce(pg_catalog.jsonb_agg(t.n order by t.n, t.i), '[]'::jsonb)
         from (select y.acct_name as n, y.acct_id as i from mapped y where y.owners = 0 and not (y.acct_id = any (v_left)) order by y.acct_name, y.acct_id limit 20) t)
    into v_cash_total, v_cash_accounts, v_cash_unmapped, v_banks_n, v_cash_left_out, v_left_out_names, v_unmapped_names
    from mapped x;
    if v_banks_n = 0 then
      v_cash_reason := 'no_own_bank_accounts';
    elsif exists (select 1 from jsonb_array_elements(v_cash_accounts) a(j) where a.j ->> 'book_balance' is null) then
      v_cash_reason := 'balance_unreadable';
    end if;
  end if;

  -- ------------------------------------------------------------ AR over 30 days
  select exists (select 1 from fin.invoices i where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and not i.voided and not i.deleted) into v_inv_any;
  if not v_inv_any then
    v_ar_reason := 'no_invoices';
  else
    select coalesce(pg_catalog.sum(i.balance) filter (where i.entity_code = c.own_entity), 0),
           (pg_catalog.count(*) filter (where i.entity_code = c.own_entity))::integer,
           (pg_catalog.count(*) filter (where i.entity_code = 'unmapped'))::integer
    into v_ar_sum, v_ar_n, v_ar_unmapped
    from fin.invoices i
    where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and not i.voided and not i.deleted and i.balance > 0 and i.currency_code = 'USD'
      and coalesce(i.due_date, i.issue_date) < v_today - 30;
  end if;

  -- ------------------------------------------------------------ P&L month to date
  -- T-333: the month is read in the lane's default basis (core.finance_default_basis); Home and the group pages show that basis only.
  -- T-244: the extraction is core.finance_pnl_window (shared with core.finance_pnl, the Finance page). The cached request is
  -- the one the reports job makes for this month: start_date = first day of the month, end_date inside the month (New York).
  select * into pw from core.finance_pnl_window(p_lane, v_month_start, v_month_start,
    (v_month_start + interval '1 month' - interval '1 day')::date, c.mapping_mode, c.qbo_connections, coalesce(core.finance_default_basis(p_lane), 'accrual'));
  v_pnl_reason := case when pw.pnl_reason = 'report_not_cached' then 'month_report_not_cached' else pw.pnl_reason end;
  v_inc := pw.pnl_income; v_exp := pw.pnl_expenses; v_pstart := pw.pnl_start; v_pend := pw.pnl_end;
  v_pmethod := pw.pnl_method; v_ppartial := pw.pnl_partial; v_pas := pw.pnl_as_of;

  return query select 'ok'::text, v_as_of, c.last_sync_at, c.connection_status, v_today,
    v_cash_reason, case when v_cash_reason is null then v_cash_total end, case when v_cash_reason is null then v_cash_as_of end,
    case when v_cash_reason is null then v_cash_accounts else '[]'::jsonb end, v_cash_unmapped,
    v_ar_reason, case when v_ar_reason is null then v_ar_sum end, case when v_ar_reason is null then v_ar_n else 0 end,
    case when v_ar_reason is null then v_ar_unmapped else 0 end,
    v_pnl_reason, case when v_pnl_reason is null then v_inc end, case when v_pnl_reason is null then v_exp end,
    case when v_pnl_reason is null then v_inc - v_exp end,
    case when v_pnl_reason is null then v_pstart end, case when v_pnl_reason is null then v_pend end,
    case when v_pnl_reason is null then v_pmethod end, coalesce(v_ppartial, false), case when v_pnl_reason is null then v_pas end,
    v_cash_left_out, v_left_out_names, v_unmapped_names;
end;
$$;
comment on function core.home_finance(text) is
  'Home finance (T-233, T-243): cash book balance (own entity bank accounts from fin.accounts current balances, D-18), AR over 30 days, P&L month to date, each with a reason when absent; T-331: how many bank accounts are left out of cash on purpose or not mapped, with their names (at most 20 each). Figures from fin.* only. Invoker: RLS applies.';

revoke all on function core.home_finance(text) from public, anon;
grant execute on function core.home_finance(text) to authenticated, service_role;
