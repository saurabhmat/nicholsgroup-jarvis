-- T-331 (item 2, spec docs/specs/finance.md 16.1): bank accounts left out of cash on purpose. Migration A of three (A: this file; B: 20261210110000
-- Cash / Accrual basis, last month and the parent-account rule; C: 20261210120000 the A/R account line).
--   * core.home_finance_context(p_lane): one more LAST output column, bank_accounts_left_out jsonb (lane_config entities.bank_accounts_left_out
--     when it is a JSON array, else '[]'). Same gate (finance view at AAL2, definer), same grants. The return type changes: drop and create.
--     Every caller reads it with "select * into c", so a column at the end changes none of them.
--   * core.home_finance(p_lane): three more LAST output columns. cash_left_out = bank-type, active, not deleted accounts of a current
--     connection with no mapping entry whose QuickBooks id is in the left-out list; cash_left_out_names and cash_unmapped_names = their names
--     (sorted by name then id, at most 20; the counts say how many in all); cash_unmapped no longer counts left-out accounts. A left-out id that is
--     also mapped counts as mapped; one that is not an active, not deleted bank-type account is ignored. All three are 0 / '[]' in every state
--     other than ok and for no_access. Drop and create (the return type changes), same grants, same invoker / stable / empty search_path.
--   Without the config key every figure is exactly what 20261123100000 returned. Read-only: no table, no write.
--   Callers (T-333 deploy answer): core.home_finance is called by apps/web/lib/home-finance.ts only (the person's own session); the live app
--   reads columns by name and ignores the new ones. Names go to readers who already see "Cash by account" (finance view, AAL2).

drop function if exists core.home_finance_context(text);
create function core.home_finance_context(p_lane text)
returns table (
  allowed boolean,
  connected boolean,
  connection_status text,
  last_sync_at timestamptz,
  last_normalized_at timestamptz,
  own_entity text,
  mapping_mode text,
  bank_accounts jsonb,
  qbo_connections uuid[],
  bank_accounts_left_out jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cfg jsonb;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  if coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' or not (p_lane = any (core.allowed_lanes(auth.uid(), 'finance'))) then
    return query select false, false, null::text, null::timestamptz, null::timestamptz, null::text, null::text, '[]'::jsonb, '{}'::uuid[], '[]'::jsonb;
    return;
  end if;
  select cc.config into v_cfg from core.lane_config_current cc where cc.lane_id = p_lane;
  return query
  select
    true,
    exists (select 1 from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected'),
    (select k.status from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected'
       order by (k.status = 'active') desc, k.created_at desc limit 1),
    (select max(k.last_sync_at) from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected'),
    -- T-243 re-check L-2: only runs of the current (not disconnected) QuickBooks connections; a replaced connection's run is not "as of".
    (select max(r.finished_at) from fin.normalize_runs r
      where r.lane_id = p_lane
        and r.connection_id in (select k.id from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected')),
    case when jsonb_typeof(v_cfg #> '{entities,own_entity}') = 'string' then v_cfg #>> '{entities,own_entity}' end,
    case when jsonb_typeof(v_cfg #> '{qbo,entity_mapping_mode}') = 'string' then v_cfg #>> '{qbo,entity_mapping_mode}' end,
    case when jsonb_typeof(v_cfg #> '{entities,bank_accounts}') = 'array' then v_cfg #> '{entities,bank_accounts}' else '[]'::jsonb end,
    coalesce((select array_agg(k.id) from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected'), '{}'::uuid[]),
    case when jsonb_typeof(v_cfg #> '{entities,bank_accounts_left_out}') = 'array' then v_cfg #> '{entities,bank_accounts_left_out}' else '[]'::jsonb end;
end;
$$;
comment on function core.home_finance_context(text) is
  'Home finance (T-233): QuickBooks connection facts, last normalizer run and entity/bank mapping (and, T-331, the bank accounts left out of cash on purpose) for a caller who holds the finance view at AAL2. Definer only to read those; allowed = false for anyone else.';
revoke all on function core.home_finance_context(text) from public, anon;
grant execute on function core.home_finance_context(text) to authenticated, service_role;

drop function if exists core.home_finance(text);
create function core.home_finance(p_lane text)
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
  -- T-244: the extraction is core.finance_pnl_window (shared with core.finance_pnl, the Finance page). The cached request is
  -- the one the reports job makes for this month: start_date = first day of the month, end_date inside the month (New York).
  select * into pw from core.finance_pnl_window(p_lane, v_month_start, v_month_start,
    (v_month_start + interval '1 month' - interval '1 day')::date, c.mapping_mode, c.qbo_connections);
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
