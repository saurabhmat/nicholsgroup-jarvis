-- T-334 (spec docs/specs/finance.md 16.3), follow-up to migration B, by the lead's ruling of Dec 1, 2026 on the spec's internal contradiction: a section Header
-- that carries a figure and whose account id is ALSO on a Data row is not added and does NOT refuse the report (the Data row counts the amount once, as the reader
-- does today). A header with no account id, or whose figure the closing Summary does not confirm, is still refused (parent_figure_unverified). Such an ignored
-- header's figure is also left out of an enclosing header's check. Same signature, grants; create or replace. Read-only.

create or replace function core.finance_pnl_window(p_lane text, p_start date, p_end_from date, p_end_to date, p_mapping_mode text, p_connections uuid[], p_method text)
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
      -- ruling of Dec 1, 2026: a header whose account id is also on a Data row is not added (the Data row already counts the amount once) and does not refuse the report
      and not (h.acct is not null and exists (select 1 from rws r where r.typ = 'Data' and r.acct = h.acct))
  ), chk as (
    select x.*,
           (x.acct is not null and not exists (select 1 from rws r where r.typ = 'Data' and r.acct = x.acct)) as id_ok,
           (select r.amt from rws r where r.ord = x.close_ord and r.typ = 'Summary' and r.lvl = x.lvl) as close_amt,
           (select coalesce(pg_catalog.sum(r.amt), 0) from rws r where r.typ = 'Data' and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as data_sum,
           (select pg_catalog.count(*) from rws r where r.typ = 'Data' and r.amt is null and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as data_bad,
           (select coalesce(pg_catalog.sum(r.amt), 0) from hdr r where r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as hdr_sum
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
  'P&L figures (T-244, T-333, T-334) from the newest cached pnl report of one of p_connections (the lane current QuickBooks connections) in the requested basis (params.method = p_method) whose params.start_date = p_start and end_date in [p_end_from, p_end_to]; pnl_method is the basis stated in the report header; the five group sums and their totals come from Data rows plus section header figures that QuickBooks'' own Summary confirms; a reason when absent or unverified (a section header whose account id is also on a Data row is ignored). Invoker: RLS applies. Shared by home_finance and finance_pnl.';
revoke all on function core.finance_pnl_window(text, date, date, date, text, uuid[], text) from public, anon;
grant execute on function core.finance_pnl_window(text, date, date, date, text, uuid[], text) to authenticated, service_role;
