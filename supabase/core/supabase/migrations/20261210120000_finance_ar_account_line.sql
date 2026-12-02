-- T-336 (b) (spec docs/specs/finance.md 16.4): the Overview line beside QuickBooks' own A/R account. Migration C of three (A: 20261210100000;
-- B: 20261210110000). core.finance_overview(p_lane) gains four LAST output columns (drop and create, same grants, invoker, stable, empty search_path):
--   ar_account_balance      = sum of fin.accounts.current_balance of the active, not deleted accounts of type 'Accounts Receivable' on the lane's current connection
--   ar_account_difference   = ar_total minus ar_account_balance
--   ar_account_as_of        = the time of the lane's last normalizer run (the balances are stored by it; T-332 replaces this with the read time)
--   ar_account_reason       = first match: several_connections (more than one current QuickBooks connection), not_one_company (mapping mode
--                             file_class: the A/R account covers every class of the file), withheld (core.finance_ar_total_readable is false:
--                             invoices were dropped for a payroll, employee or excluded-person reason, so the difference would show their balance),
--                             no_ar_account, unreadable (a null balance). With a reason the three figures are null.
-- No_access, not_connected, mapping_missing and no_data states return the four columns null. The fin schema is not exposed: a finance reader sees these
-- figures only through this function. Callers: apps/web/lib/finance-page.ts (loadFinanceOverview, rpc("finance_overview", { p_lane })) only; the live
-- app reads columns by name and ignores the new ones. Read-only.

drop function core.finance_overview(text);
create function core.finance_overview(p_lane text)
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
  v_ar_acct numeric(18,2); v_ar_acct_n integer; v_ar_acct_null integer; v_ar_reason text;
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
  -- accounts of type 'Accounts Receivable' on the current connection. First reason that matches wins; with a reason the three figures are null.
  select pg_catalog.sum(a.current_balance)::numeric(18,2), (pg_catalog.count(*))::integer, (pg_catalog.count(*) filter (where a.current_balance is null))::integer
  into v_ar_acct, v_ar_acct_n, v_ar_acct_null
  from fin.accounts a
  where a.lane_id = p_lane and a.connection_id = any (c.qbo_connections) and a.type = 'Accounts Receivable' and a.active and not a.deleted;
  v_ar_reason := case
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
  'Finance page (T-244): own-entity open AR total (equals the aging bucket sum of home_finance_detail), open unmapped bills, last normalizer run and cached report METADATA (no payload) of the current QuickBooks connections; T-336: QuickBooks'' own A/R account balance, the difference to the invoices total and the processing time of the balance, or the reason they are withheld (several_connections, not_one_company, withheld, no_ar_account, unreadable). Invoker: RLS applies.';
revoke all on function core.finance_overview(text) from public, anon;
grant execute on function core.finance_overview(text) to authenticated, service_role;
