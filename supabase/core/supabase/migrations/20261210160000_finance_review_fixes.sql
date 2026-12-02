-- Review fixes (Dec 1, 2026), migration G. Applied migrations are not edited, so everything is a replacement here.
--  1. SECURITY (HIGH): core.finance_overview shows QuickBooks' A/R account line only when the latest processing run of EVERY current connection carries the key
--     `exclusion_marks` (spec 16.4: the key the future normalizer writes once it understands the connector's exclusion marker). Until then every invoice dropped for a
--     payroll, employee or excluded-person reason is filed under "deleted", core.finance_ar_total_readable cannot see it, and ar_account_difference would equal minus
--     that invoice's open balance. New reason not_verified_yet (first in the order: nothing else matters until the figures can be trusted); withheld keeps its meaning.
--     The run row lives in fin.normalize_runs (health view only), so one new definer function answers one boolean: core.finance_exclusion_marks_ready.
--     core.fin_qbo_normalize and core.finance_ar_total_readable are untouched. fin.accounts has no currency column, so the A/R account sum has no currency filter to add.
--  2. CODE (MEDIUM): core.finance_pnl_window. A section header whose account id is also on a Data row is ignored (not added), but now the section's closing Summary
--     (same level) must be present and equal the Data rows plus the verified nested header figures WITHOUT that header; otherwise parent_figure_unverified.
--     A header that is not ignored must still tie with its own figure included. A header with no id and no Data row repeating it is refused.
--  3. CODE (MEDIUM): core.fin_report_cache_has gets a last parameter p_as_of_after timestamptz default null: a row counts only if its as_of is strictly after it.
--     Drop and create: no overload remains (the 4-argument function was never in production).
-- Read-only.

create function core.finance_exclusion_marks_ready(p_lane text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  if coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' or not (p_lane = any (core.allowed_lanes(auth.uid(), 'finance'))) then
    return false;
  end if;
  return exists (select 1 from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected')
    and not exists (
      select 1 from core.connections k
      where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected'
        and not coalesce((
          select r.counts ? 'exclusion_marks'
          from fin.normalize_runs r
          where r.lane_id = p_lane and r.connection_id = k.id
          order by r.finished_at desc, r.started_at desc limit 1), false));
end;
$$;
comment on function core.finance_exclusion_marks_ready(text) is
  'T-336: true only when the latest normalize run of every current QuickBooks connection carries counts.exclusion_marks (the normalizer understands the connector''s exclusion marker, so dropped invoices are counted); false for a caller without the finance view at AAL2. Definer only to read that one fact.';
revoke all on function core.finance_exclusion_marks_ready(text) from public, anon;
grant execute on function core.finance_exclusion_marks_ready(text) to authenticated, service_role;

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
           (h.acct is not null and exists (select 1 from rws r where r.typ = 'Data' and r.acct = h.acct)) as dup,
           (select r.grp from rws r where r.ord <= h.ord and r.lvl = 0 and r.grp is not null order by r.ord desc limit 1) as hgrp,
           (select pg_catalog.min(r.ord) from rws r where r.ord > h.ord and r.lvl <= h.lvl) as close_ord
    from rws h
    where h.typ = 'Header' and h.amt is not null and h.amt <> 0
  ), chk as (
    select x.*,
           (select r.amt from rws r where r.ord = x.close_ord and r.typ = 'Summary' and r.lvl = x.lvl) as close_amt,
           (select coalesce(pg_catalog.sum(r.amt), 0) from rws r where r.typ = 'Data' and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as data_sum,
           (select pg_catalog.count(*) from rws r where r.typ = 'Data' and r.amt is null and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as data_bad,
           (select coalesce(pg_catalog.sum(r.amt), 0) from hdr r where not r.dup and r.ord > x.ord and (x.close_ord is null or r.ord < x.close_ord)) as hdr_sum
    from hdr x
  )
  select
    (select pg_catalog.count(*) from d)::integer,
    (select pg_catalog.count(*) from d where d.amt is null)::integer,
    (select pg_catalog.count(*) from chk)::integer,
    (select pg_catalog.count(*) from chk c
      where not coalesce(c.lvl is not null and (c.dup or c.acct is not null) and c.close_amt is not null and c.data_bad = 0
                         and c.close_amt = pg_catalog.round(case when c.dup then 0 else c.amt end + c.data_sum + c.hdr_sum, 2), false))::integer,
    (select pg_catalog.count(*) from rws r where r.lvl is null)::integer,
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'Income'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where not c.dup and c.hgrp = 'Income'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'OtherIncome'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where not c.dup and c.hgrp = 'OtherIncome'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'COGS'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where not c.dup and c.hgrp = 'COGS'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'Expenses'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where not c.dup and c.hgrp = 'Expenses'), 0),
    coalesce((select pg_catalog.sum(d.amt) from d where d.grp = 'OtherExpenses'), 0) + coalesce((select pg_catalog.sum(c.amt) from chk c where not c.dup and c.hgrp = 'OtherExpenses'), 0)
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
  'P&L figures (T-244, T-333, T-334) from the newest cached pnl report of one of p_connections (the lane current QuickBooks connections) in the requested basis (params.method = p_method) whose params.start_date = p_start and end_date in [p_end_from, p_end_to]; pnl_method is the basis stated in the report header; the five group sums and their totals come from Data rows plus section header figures that QuickBooks'' own Summary confirms; a reason when absent or unverified (a section header whose account id is also on a Data row is ignored when QuickBooks'' own section total confirms the Data rows without it). Invoker: RLS applies. Shared by home_finance and finance_pnl.';
revoke all on function core.finance_pnl_window(text, date, date, date, text, uuid[], text) from public, anon;
grant execute on function core.finance_pnl_window(text, date, date, date, text, uuid[], text) to authenticated, service_role;

create or replace function core.finance_overview(p_lane text)
returns table (
  state text,
  as_of timestamptz,
  last_sync_at timestamptz,
  last_normalized_at timestamptz,
  connection_status text,
  ar_total numeric(18,2),
  ar_invoices integer,
  unmapped_bills_open integer,
  reports jsonb,
  ar_account_balance numeric(18,2),
  ar_account_difference numeric(18,2),
  ar_account_as_of timestamptz,
  ar_account_reason text
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c record;
  v_state text;
  v_as_of timestamptz;
  v_has_data boolean;
  v_ar numeric(18,2);
  v_ar_n integer;
  v_un_bills integer;
  v_reports jsonb;
  v_ar_acct numeric(18,2); v_marks boolean; v_ar_acct_n integer; v_ar_acct_null integer; v_ar_reason text;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  select * into c from core.home_finance_context(p_lane);
  if not coalesce(c.allowed, false) then
    return query select 'no_access'::text, null::timestamptz, null::timestamptz, null::timestamptz, null::text, null::numeric, 0, 0, '[]'::jsonb,
      null::numeric, null::numeric, null::timestamptz, null::text;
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
    return query select v_state, v_as_of, c.last_sync_at, c.last_normalized_at, c.connection_status, null::numeric, 0, 0, '[]'::jsonb,
      null::numeric, null::numeric, null::timestamptz, null::text;
    return;
  end if;

  -- Open AR of the own entity: the same rows as the aging buckets of home_finance_detail (open, not voided/deleted, USD).
  select coalesce(pg_catalog.sum(i.balance), 0)::numeric(18,2), (pg_catalog.count(*))::integer into v_ar, v_ar_n
  from fin.invoices i
  where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and i.entity_code = c.own_entity and not i.voided and not i.deleted and i.balance > 0 and i.currency_code = 'USD';

  select (pg_catalog.count(*))::integer into v_un_bills
  from fin.bills b
  where b.lane_id = p_lane and b.connection_id = any (c.qbo_connections) and b.entity_code = 'unmapped' and not b.voided and not b.deleted and b.balance > 0;

  -- Report metadata only (never the payload): the newest cached report per type and start date (one per aging type), current connections only: nightly re-fetches of the same period do not pile up.
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'report', t.report, 'start_date', t.start_date, 'end_date', t.end_date, 'report_date', t.report_date,
           'method', t.method, 'class_filtered', t.class_filtered, 'as_of', t.as_of) order by t.report, t.as_of desc), '[]'::jsonb)
  into v_reports
  from (
    select * from (
      select distinct on (r.report, r.params ->> 'start_date', r.params ->> 'method', (r.params ? 'class'))
             r.report,
             pg_catalog.left(r.params ->> 'start_date', 10) as start_date,
             pg_catalog.left(r.params ->> 'end_date', 10) as end_date,
             pg_catalog.left(r.params ->> 'report_date', 10) as report_date,
             pg_catalog.left(r.params ->> 'method', 16) as method,
             (r.params ? 'class') as class_filtered,
             r.as_of
      from fin.report_cache r
      where r.lane_id = p_lane and r.connection_id = any (c.qbo_connections)
      order by r.report, r.params ->> 'start_date', r.params ->> 'method', (r.params ? 'class'), r.as_of desc, r.fetched_at desc
    ) d
    order by d.as_of desc
    limit 50
  ) t;

  -- T-336 (b): QuickBooks' own A/R account balance beside the invoices total. The sum of the stored current balances of the active, not deleted
  -- accounts of type 'Accounts Receivable' on the current connection. First reason that matches wins; with a reason the three figures are null. not_verified_yet: some current connection's latest processing run lacks counts.exclusion_marks.
  select pg_catalog.sum(a.current_balance)::numeric(18,2), (pg_catalog.count(*))::integer, (pg_catalog.count(*) filter (where a.current_balance is null))::integer
  into v_ar_acct, v_ar_acct_n, v_ar_acct_null
  from fin.accounts a
  where a.lane_id = p_lane and a.connection_id = any (c.qbo_connections) and a.type = 'Accounts Receivable' and a.active and not a.deleted;
  v_marks := core.finance_exclusion_marks_ready(p_lane);
  v_ar_reason := case
    when not v_marks then 'not_verified_yet'
    when pg_catalog.cardinality(c.qbo_connections) > 1 then 'several_connections'
    when c.mapping_mode = 'file_class' then 'not_one_company'
    when not core.finance_ar_total_readable(p_lane) then 'withheld'
    when v_ar_acct_n = 0 then 'no_ar_account'
    when v_ar_acct_null > 0 then 'unreadable'
    end;

  return query select 'ok'::text, v_as_of, c.last_sync_at, c.last_normalized_at, c.connection_status, v_ar, v_ar_n, v_un_bills, v_reports,
    case when v_ar_reason is null then v_ar_acct end,
    case when v_ar_reason is null then (v_ar - v_ar_acct)::numeric(18,2) end,
    case when v_ar_reason is null then c.last_normalized_at end,
    v_ar_reason;
end;
$$;
comment on function core.finance_overview(text) is
  'Finance page (T-244): own-entity open AR total (equals the aging bucket sum of home_finance_detail), open unmapped bills, last normalizer run and cached report METADATA (no payload) of the current QuickBooks connections; T-336: QuickBooks'' own A/R account balance, the difference to the invoices total and the processing time of the balance, or the reason they are withheld (not_verified_yet, several_connections, not_one_company, withheld, no_ar_account, unreadable). Invoker: RLS applies.';
revoke all on function core.finance_overview(text) from public, anon;
grant execute on function core.finance_overview(text) to authenticated, service_role;
drop function core.fin_report_cache_has(text, uuid, text, jsonb);
create function core.fin_report_cache_has(p_lane text, p_connection_id uuid, p_report text, p_params jsonb, p_as_of_after timestamptz default null)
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
      and r.params_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_params::text, 'UTF8')), 'hex')
      and (p_as_of_after is null or r.as_of > p_as_of_after));
end;
$$;
comment on function core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz) is
  'Is a QuickBooks report with exactly these params (the writer''s cache key) cached for this connection of the lane, and, when p_as_of_after is given, read strictly after that instant? One boolean; false for a connection that is not the lane''s. Service_role only (T-334).';
revoke all on function core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function core.fin_report_cache_has(text, uuid, text, jsonb, timestamptz) to service_role;
