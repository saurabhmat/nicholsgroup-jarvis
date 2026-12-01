-- T-332 (spec docs/specs/finance.md section 18): one true as-of time per figure. Read-only for the figures: no row is changed, no table is added.
--
--   fin.normalize_runs.data_read_at (new, nullable, check <= started_at): when the data a processing run processed was read from QuickBooks =
--   the START of the newest sync of that connection that, when the run begins, is a succeeded whole-connection read (job sync, status succeeded,
--   kind full or incremental, trigger not webhook), never earlier than the previous run's value, never after the run's own start (written as a
--   case, never least(), which would turn "no time" into an invented time). Old rows hold null: no backfill. Never inside counts.
--
--   Functions replaced (each dropped and created again, because a column is added at the END of the result; comment, revoke and grant repeated,
--   so no overload and no lost grant remains). Base = the newest body found by searching every migration:
--     core.fin_qbo_normalize(text, uuid)        20261211110000_fin_normalize_fast_followup.sql  two changes only: the lookup (new v_read_at), data_read_at in the final insert
--     core.home_finance_context(text)           20261210100000_finance_left_out_bank_accounts.sql  + data_read_at, last_read_at (definer, as before)
--     core.home_finance(text)                   20261210110000_finance_basis_periods_parent.sql    + data_read_at, last_read_at
--     core.home_finance_detail(text)            20261123100000_finance_current_connections.sql     + data_read_at, last_read_at
--     core.finance_overview(text)               20261211100000_fin_normalize_fast.sql              + data_read_at, last_read_at; ar_account_as_of = data_read_at (was last_normalized_at)
--     core.finance_receivables(text)            20261206100000_finance_reports_ar_weekly.sql       + data_read_at, last_read_at; the check line's comparison day is the New York date of
--                                                                                                    data_read_at, falling back to the old rule (processing day, then today) when null
--     core.finance_weekly(text, integer)        20261206100000_finance_reports_ar_weekly.sql       + data_read_at, last_read_at
--     core.finance_cash(text, integer)          20261208100000_finance_cash_report.sql             + data_read_at, last_read_at (the columns JSON is unchanged)
--   Not changed: finance_week_detail, finance_pnl, finance_pnl_window, finance_default_basis, finance_ar_total_readable, finance_exclusion_marks_ready,
--   finance_report_weeks, fin_cash_*, fin_report_cache_*. Every existing key keeps its value, except finance_overview.ar_account_as_of and the
--   receivables check day (both fall back to today's rule while data_read_at is null). Security mode, stable, search_path = '', gate (finance view at
--   AAL2 through core.home_finance_context) and grants are exactly as before: readers to authenticated and service_role (not anon), the normalizer to
--   service_role only.
--
--   Callers (the deploy-order answer, spec 18.9, checked against the code): core.fin_qbo_normalize by the processing job (service_role) only; the
--   context and the readers by a person's own session only (apps/web/lib: home-finance.ts, home-finance-detail.ts, finance-page.ts, finance-reports.ts),
--   which read columns by name and ignore new ones. No job, retention task or other SQL function calls the readers, except the readers calling the context
--   with "select * into c" (unaffected by columns added at the end). So part 46 may run before the merge, and the new app also works on the old SQL.


-- ---------------------------------------------------------------- 1. the column
alter table fin.normalize_runs add column data_read_at timestamptz;
alter table fin.normalize_runs add constraint normalize_runs_data_read_at_check check (data_read_at is null or data_read_at <= started_at);
comment on column fin.normalize_runs.data_read_at is
  'T-332: when the data this run processed was read from QuickBooks: the start of the newest succeeded whole-connection sync (job sync, not webhook) recorded before the run began, never earlier than the previous run''s value, never after this run''s start; null when unknown.';

-- ---------------------------------------------------------------- 2. the normalizer (base: 20261211110000_fin_normalize_fast_followup.sql)
create or replace function core.fin_qbo_normalize(p_lane text, p_connection_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_started timestamptz := clock_timestamp();
  v_features jsonb;
  v_cfg jsonb;
  v_mode text;
  v_own text;
  v_tracking boolean;
  v_fallback boolean;
  v_class_map jsonb;
  v_cust_map jsonb;
  v_bank_map jsonb;
  v_pay_ids text[];
  v_pay_subtypes text[];
  v_excl text[];
  v_cutoff timestamptz;
  v_read_at timestamptz;
  v_full_started timestamptz;
  v_ins integer;
  v_upd integer;
  v_tomb integer;
  v_stale integer;
  v_counts jsonb := '{}'::jsonb;
  v_invalid integer;
  v_realloc_n integer;
  v_realloc jsonb;
  v_dead_deleted integer;
  v_dead_unseen integer;
  v_dead_payroll integer;
  v_dead_entity integer;
  v_dead_employee integer;
  v_dead_linked integer;
  v_dead_inv_sensitive integer;
  v_refused_voided integer;
  v_unknown_invoice integer;
  v_non_usd integer;
  v_multi integer;
  v_fallback_rows integer := 0;
  v_unmapped integer;
  v_null_account integer;
  v_err_table text;
  v_err_constraint text;
  -- T-242: the section that was running, for the error message (fixed words only, never data).
  v_step text := 'config';
  v_entity_types constant text[] := array['Account', 'Customer', 'Vendor', 'Invoice', 'Bill', 'Payment', 'BillPayment', 'Purchase', 'Deposit', 'JournalEntry'];
  v_code_re constant text := '^[A-Za-z0-9_]{1,32}$';
  v_payroll_re constant text := '(payroll|salar(y|ies)|\ywages?\y|compensation)';
begin
  if p_lane is null or p_connection_id is null then
    raise exception 'fin.qbo_normalize: a lane and a connection are required' using errcode = '22004';
  end if;
  select c.features into v_features
  from core.connections c
  join core.lanes l on l.code = c.lane_id and l.enabled
  where c.id = p_connection_id and c.lane_id = p_lane and c.provider = 'quickbooks' and c.status in ('active', 'degraded');
  if not found then
    raise exception 'fin.qbo_normalize: usable QuickBooks connection not found in this lane' using errcode = '42501';
  end if;
  -- One normalizer per connection at a time (the second call waits, then finds nothing to change).
  perform pg_advisory_xact_lock(hashtextextended('fin_qbo_normalize:' || p_connection_id::text, 0));

  select c.config into v_cfg from core.lane_config_current c where c.lane_id = p_lane;
  v_mode := v_cfg #>> '{qbo,entity_mapping_mode}';
  if v_mode is null or v_mode not in ('file', 'file_class') then
    raise exception 'fin.qbo_normalize: lane_config has no QuickBooks entity mapping' using errcode = '22023';
  end if;

  -- Everything below runs in one block whose handler re-raises a constant message: a constraint violation would otherwise carry
  -- the failing row (names, amounts) in DETAIL to the caller and the Postgres log. Only the SQLSTATE and the table and
  -- constraint NAMES are kept (schema objects, never data). The checks above stay outside, with their own messages.
  begin
  -- ------------------------------------------------------------ lane_config (rule 2: nothing company-specific in code)
  v_own := v_cfg #>> '{entities,own_entity}';
  if v_own !~ v_code_re then v_own := null; end if;
  v_tracking := coalesce((v_features -> 'class_tracking') = 'true'::jsonb, false);
  v_fallback := v_mode = 'file_class' and not v_tracking;

  select coalesce(jsonb_object_agg(m.id, m.ent), '{}'::jsonb) into v_class_map from (
    select c.id, case when count(distinct e.key) = 1 then min(e.key) else '' end as ent
    from jsonb_each(case when jsonb_typeof(v_cfg #> '{entities,by_entity}') = 'object' then v_cfg #> '{entities,by_entity}' else '{}'::jsonb end) e
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(e.value -> 'qbo_class_ids') = 'array' then e.value -> 'qbo_class_ids' else '[]'::jsonb end) c(id)
    where e.key ~ v_code_re
    group by c.id) m;
  select coalesce(jsonb_object_agg(m.id, m.ent), '{}'::jsonb) into v_cust_map from (
    select c.id, case when count(distinct e.key) = 1 then min(e.key) else '' end as ent
    from jsonb_each(case when jsonb_typeof(v_cfg #> '{entities,by_entity}') = 'object' then v_cfg #> '{entities,by_entity}' else '{}'::jsonb end) e
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(e.value -> 'qbo_customer_ids') = 'array' then e.value -> 'qbo_customer_ids' else '[]'::jsonb end) c(id)
    where e.key ~ v_code_re
    group by c.id) m;
  select coalesce(jsonb_object_agg(b ->> 'qbo_account_id', b ->> 'owner_entity'), '{}'::jsonb) into v_bank_map
  from jsonb_array_elements(case when jsonb_typeof(v_cfg #> '{entities,bank_accounts}') = 'array' then v_cfg #> '{entities,bank_accounts}' else '[]'::jsonb end) b
  where jsonb_typeof(b -> 'qbo_account_id') = 'string' and (b ->> 'owner_entity') ~ v_code_re;

  v_pay_ids := coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(v_cfg #> '{finance,payroll,account_ids}') = 'array' then v_cfg #> '{finance,payroll,account_ids}' else '[]'::jsonb end)), '{}');
  -- Same default as QBO_PAYROLL_SUBTYPES in packages/core/src/lane-config (a test pins the two lists together).
  v_pay_subtypes := case when jsonb_typeof(v_cfg #> '{finance,payroll,account_subtypes}') = 'array'
    then array(select lower(x) from jsonb_array_elements_text(v_cfg #> '{finance,payroll,account_subtypes}') x)
    else array['payrollexpenses', 'payrolltaxexpenses', 'payrollclearing', 'payrolltaxpayable', 'payrollwagepayable', 'directdepositpayable', 'costoflabor'] end;
  v_excl := coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(v_cfg #> '{finance,payroll,excluded_entity_ids}') = 'array' then v_cfg #> '{finance,payroll,excluded_entity_ids}' else '[]'::jsonb end)), '{}');

  -- ------------------------------------------------------------ full-reload deletion gap
  select max(r.started_at) into v_full_started
  from core.sync_runs r
  where r.connection_id = p_connection_id and r.lane_id = p_lane and r.kind = 'full' and r.status = 'succeeded';
  v_cutoff := v_full_started - interval '15 minutes';
  -- Never move back: if sync_runs rows were ever trimmed, the cutoff of an earlier run stays in force (a dead record must not
  -- come back to life as a ledger row).
  select greatest(v_cutoff, max(r.unseen_cutoff)) into v_cutoff from fin.normalize_runs r where r.connection_id = p_connection_id;

  -- ------------------------------------------------------------ T-332: when was the data read from QuickBooks
  -- The START of the newest sync of this connection that is, right now, a succeeded whole-connection read (not a webhook subset, not the reports
  -- or normalize job): every record such a run delivered was read at or after that start, so the time is never later than the truth. Looked up
  -- here, BEFORE the working tables are built: a sync that finishes after this point is never claimed, even if its records are processed.
  select max(r.started_at) into v_read_at
  from core.sync_runs r
  where r.connection_id = p_connection_id and r.lane_id = p_lane and r.job = 'sync'
    and r.status = 'succeeded' and r.kind in ('full', 'incremental') and r.trigger <> 'webhook';
  -- Never move back (greatest ignores a null on either side): the raw table only moves forward, so this run's data is at least as fresh as the previous run's.
  select greatest(v_read_at, max(n.data_read_at)) into v_read_at from fin.normalize_runs n where n.connection_id = p_connection_id;
  -- Never after this run's own start (clock difference between the job server and the database). Written as a case, NOT least(): least() ignores a
  -- null and would turn "no time" into this run's start (an invented time).
  v_read_at := case when v_read_at > v_started then v_started else v_read_at end;

  v_step := 'effective';
  -- ------------------------------------------------------------ working tables (dropped at the end)
  drop table if exists pg_temp.q_payroll, pg_temp.q_eff, pg_temp.q_cust, pg_temp.q_vend, pg_temp.q_inv, pg_temp.q_bill,
    pg_temp.q_pay, pg_temp.q_alloc, pg_temp.q_prow, pg_temp.q_txn, pg_temp.q_bpent, pg_temp.q_realloc;

  create temp table pg_temp.q_payroll (id text primary key) on commit drop;
  with recursive acct as (
    select r.external_id as id, r.payload #>> '{ParentRef,value}' as parent,
           (lower(coalesce(r.payload ->> 'AccountSubType', '')) = any (v_pay_subtypes)
            or coalesce(r.payload ->> 'Name', '') ~* v_payroll_re
            or coalesce(r.payload ->> 'FullyQualifiedName', '') ~* v_payroll_re) as hit
    from raw.source_records r
    where r.connection_id = p_connection_id and r.lane_id = p_lane and r.provider = 'quickbooks' and r.object_type = 'Account' and not r.deleted
  ), p as (
    select a.id from acct a where a.hit or a.id = any (v_pay_ids)
    union
    select a.id from acct a join p on a.parent = p.id
  )
  insert into pg_temp.q_payroll
  select id from p union select unnest(v_pay_ids)
  -- A raw Account tombstone: T-051 tombstones an account that became payroll (by subtype or name) and QuickBooks does not
  -- delete accounts that have transactions, so a transaction that references a deleted account is treated as payroll (fail closed).
  union select r.external_id from raw.source_records r
        where r.connection_id = p_connection_id and r.lane_id = p_lane and r.provider = 'quickbooks' and r.object_type = 'Account' and r.deleted;

  -- Effective records: every entity record of the connection with why = null when live, else the reason it is dead.
  create temp table pg_temp.q_eff on commit drop as
  select r.id as raw_id, r.object_type, r.external_id, r.payload, r.source_updated_at,
         case
           when r.deleted then case when r.payload ->> 'Excluded' in ('payroll', 'employee', 'entity') then r.payload ->> 'Excluded' else 'deleted' end
           when v_cutoff is not null and r.synced_at < v_cutoff then 'unseen'
           when r.object_type = 'Account' and r.external_id in (select id from pg_temp.q_payroll) then 'payroll'
           when r.object_type in ('Customer', 'Vendor') and r.external_id = any (v_excl) then 'entity'
           when r.object_type <> all (array['Account', 'Customer', 'Vendor'])
                and s.account_refs && (select coalesce(array_agg(id), '{}') from pg_temp.q_payroll) then 'payroll'
           when r.object_type <> all (array['Account', 'Customer', 'Vendor']) and s.is_employee then 'employee'
           when r.object_type <> all (array['Account', 'Customer', 'Vendor'])
                and s.entity_refs && v_excl then 'entity'
         end as why
  from raw.source_records r
  -- One walk of the payload, and only for a record that can still reach the reference rules (live, seen, not an account, customer or vendor).
  left join lateral fin.qbo_scan(case when not r.deleted and not (v_cutoff is not null and r.synced_at < v_cutoff)
                                      and r.object_type <> all (array['Account', 'Customer', 'Vendor']) then r.payload end) s on true
  where r.connection_id = p_connection_id and r.lane_id = p_lane and r.provider = 'quickbooks' and r.object_type = any (v_entity_types);
  create unique index on pg_temp.q_eff (object_type, external_id);
  analyze pg_temp.q_eff (object_type, external_id, why);

  -- T-051 re-review M2: a payment of a dead (deleted, unseen or excluded) invoice or bill gets no ledger rows.
  update pg_temp.q_eff p set why = 'linked'
  where p.why is null and p.object_type in ('Payment', 'BillPayment')
    and exists (
      select 1
      from jsonb_array_elements(case when jsonb_typeof(p.payload -> 'Line') = 'array' then p.payload -> 'Line' else '[]'::jsonb end) l
      cross join lateral jsonb_array_elements(case when jsonb_typeof(l -> 'LinkedTxn') = 'array' then l -> 'LinkedTxn' else '[]'::jsonb end) lt
      join pg_temp.q_eff t on t.object_type = lt ->> 'TxnType' and t.external_id = lt ->> 'TxnId'
      where (lt ->> 'TxnType') in ('Invoice', 'Bill') and t.why is not null);
  analyze pg_temp.q_eff (object_type, external_id, why);

  select count(*) filter (where why = 'deleted'), count(*) filter (where why = 'unseen'), count(*) filter (where why = 'payroll'),
         count(*) filter (where why = 'entity'), count(*) filter (where why = 'linked'), count(*) filter (where why = 'employee')
    into v_dead_deleted, v_dead_unseen, v_dead_payroll, v_dead_entity, v_dead_linked, v_dead_employee
  from pg_temp.q_eff;
  v_counts := v_counts || jsonb_build_object('dead_deleted', v_dead_deleted, 'dead_unseen', v_dead_unseen, 'dead_payroll', v_dead_payroll,
                                            'dead_entity', v_dead_entity, 'dead_linked', v_dead_linked, 'dead_employee', v_dead_employee);
  -- T-300: Invoice records dropped for a payroll, employee or excluded-entity reason are absent from fin.invoices but inside QuickBooks' own
  -- AgedReceivables total. core.finance_receivables shows that total only when the latest run of every current connection has this key at 0.
  select count(*) filter (where object_type = 'Invoice' and why in ('payroll', 'employee', 'entity')) into v_dead_inv_sensitive from pg_temp.q_eff;
  v_counts := v_counts || jsonb_build_object('dead_invoices_sensitive', v_dead_inv_sensitive);

  -- Names for customers and vendors (masked once, here).
  create temp table pg_temp.q_cust on commit drop as
  select e.external_id as id, left(fin.mask_digit_runs(e.payload ->> 'DisplayName'), 200) as name
  from pg_temp.q_eff e where e.object_type = 'Customer' and e.why is null and nullif(e.payload ->> 'DisplayName', '') is not null;
  create temp table pg_temp.q_vend on commit drop as
  select e.external_id as id, left(fin.mask_digit_runs(e.payload ->> 'DisplayName'), 200) as name
  from pg_temp.q_eff e where e.object_type = 'Vendor' and e.why is null and nullif(e.payload ->> 'DisplayName', '') is not null;
  -- Index: the invoice, bill and payment inserts look a customer or vendor name up by id once per row.
  create index on pg_temp.q_cust (id);
  create index on pg_temp.q_vend (id);
  -- Statistics on the key only: the name column is content and must not land in the shared statistics catalog.
  analyze pg_temp.q_cust (id);
  analyze pg_temp.q_vend (id);

  v_step := 'accounts';
  -- ============================================================ accounts
  with w as (
    insert into fin.accounts as t (lane_id, connection_id, source_id, raw_record_id, source_updated_at, name, type, subtype,
                                   is_bank, entity_code, owner_entity_code, active, current_balance, deleted)
    select p_lane, p_connection_id, e.external_id, e.raw_id, e.source_updated_at,
           left(coalesce(nullif(fin.mask_digit_runs(coalesce(e.payload ->> 'FullyQualifiedName', e.payload ->> 'Name')), ''), '(unnamed account)'), 200),
           left(coalesce(nullif(e.payload ->> 'AccountType', ''), 'Unknown'), 64),
           left(nullif(e.payload ->> 'AccountSubType', ''), 64),
           coalesce(e.payload ->> 'AccountType', '') = 'Bank',
           coalesce(v_bank_map ->> e.external_id, case when v_mode = 'file' then coalesce(v_own, 'unmapped') else 'unmapped' end),
           v_bank_map ->> e.external_id,
           (e.payload -> 'Active') is distinct from 'false'::jsonb,
           fin.qbo_money(e.payload -> 'CurrentBalance'),
           false
    from pg_temp.q_eff e
    where e.object_type = 'Account' and e.why is null
    on conflict (connection_id, source_id) do update
      set raw_record_id = excluded.raw_record_id, source_updated_at = excluded.source_updated_at, name = excluded.name,
          type = excluded.type, subtype = excluded.subtype, is_bank = excluded.is_bank, entity_code = excluded.entity_code,
          owner_entity_code = excluded.owner_entity_code, active = excluded.active, current_balance = excluded.current_balance, deleted = false
      where (t.raw_record_id, t.source_updated_at, t.name, t.type, t.subtype, t.is_bank, t.entity_code, t.owner_entity_code, t.active, t.current_balance, t.deleted)
            is distinct from (excluded.raw_record_id, excluded.source_updated_at, excluded.name, excluded.type, excluded.subtype,
                              excluded.is_bank, excluded.entity_code, excluded.owner_entity_code, excluded.active, excluded.current_balance, false)
    returning (xmax = 0) as ins)
  select count(*) filter (where ins), count(*) filter (where not ins) into v_ins, v_upd from w;
  update fin.accounts t set deleted = true, active = false, name = '(deleted account)', subtype = null, current_balance = null
  from pg_temp.q_eff e
  where e.object_type = 'Account' and e.why is not null and t.connection_id = p_connection_id and t.source_id = e.external_id and not t.deleted;
  get diagnostics v_tomb = row_count;
  v_counts := v_counts || jsonb_build_object('accounts', jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'tombstoned', v_tomb));

  -- ============================================================ invoices
  v_step := 'invoices';
  create temp table pg_temp.q_inv on commit drop as
  select e.raw_id, e.external_id as id, e.source_updated_at, e.payload #>> '{CustomerRef,value}' as cust,
         fin.qbo_date(e.payload ->> 'TxnDate') as issue_date, fin.qbo_date(e.payload ->> 'DueDate') as due_date,
         fin.qbo_money(e.payload -> 'TotalAmt') as total, fin.qbo_money(e.payload -> 'Balance') as balance,
         fin.qbo_doc_classes(e.payload) as classes,
         coalesce(e.payload #>> '{CurrencyRef,value}', 'USD') as currency,
         coalesce((e.payload -> 'Voided') = 'true'::jsonb, false) as voided
  from pg_temp.q_eff e where e.object_type = 'Invoice' and e.why is null;
  select count(*) into v_invalid from pg_temp.q_inv
  where issue_date is null or total is null or balance is null or currency !~ '^[A-Z]{3}$' or not fin.qbo_ids_ok(classes || array[coalesce(cust, 'x')]);
  with w as (
    insert into fin.invoices as t (lane_id, connection_id, source_id, raw_record_id, source_updated_at, customer_id, customer_name,
                                   issue_date, due_date, total, balance, class_id, multi_class, entity_code, currency_code, voided, deleted)
    select p_lane, p_connection_id, i.id, i.raw_id, i.source_updated_at, i.cust, (select c.name from pg_temp.q_cust c where c.id = i.cust),
           i.issue_date, i.due_date, i.total, i.balance,
           case when cardinality(i.classes) = 1 then i.classes[1] end, cardinality(i.classes) > 1,
           fin.qbo_resolve_entity(v_mode, v_own, v_tracking, i.classes, i.cust, v_class_map, v_cust_map),
           i.currency, i.voided, false
    from pg_temp.q_inv i
    where i.issue_date is not null and i.total is not null and i.balance is not null and i.currency ~ '^[A-Z]{3}$' and fin.qbo_ids_ok(i.classes || array[coalesce(i.cust, 'x')])
    on conflict (connection_id, source_id) do update
      set raw_record_id = excluded.raw_record_id, source_updated_at = excluded.source_updated_at, customer_id = excluded.customer_id,
          customer_name = excluded.customer_name, issue_date = excluded.issue_date, due_date = excluded.due_date,
          total = excluded.total, balance = excluded.balance, class_id = excluded.class_id, multi_class = excluded.multi_class,
          entity_code = excluded.entity_code, currency_code = excluded.currency_code, voided = excluded.voided, deleted = false
      where (t.raw_record_id, t.source_updated_at, t.customer_id, t.customer_name, t.issue_date, t.due_date, t.total, t.balance, t.class_id,
             t.multi_class, t.entity_code, t.currency_code, t.voided, t.deleted)
            is distinct from (excluded.raw_record_id, excluded.source_updated_at, excluded.customer_id, excluded.customer_name,
                              excluded.issue_date, excluded.due_date, excluded.total, excluded.balance, excluded.class_id,
                              excluded.multi_class, excluded.entity_code, excluded.currency_code, excluded.voided, false)
    returning (xmax = 0) as ins)
  select count(*) filter (where ins), count(*) filter (where not ins) into v_ins, v_upd from w;
  update fin.invoices t set deleted = true, total = 0, balance = 0, customer_id = null, customer_name = null, class_id = null, multi_class = false
  from pg_temp.q_eff e
  where e.object_type = 'Invoice' and e.why is not null and t.connection_id = p_connection_id and t.source_id = e.external_id and not t.deleted;
  get diagnostics v_tomb = row_count;
  v_counts := v_counts || jsonb_build_object('invoices', jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'tombstoned', v_tomb, 'invalid', v_invalid));
  select count(*) filter (where classes is not null and cardinality(classes) > 1), count(*) filter (where currency <> 'USD')
    into v_multi, v_non_usd
  from pg_temp.q_inv where issue_date is not null and total is not null and balance is not null and currency ~ '^[A-Z]{3}$' and fin.qbo_ids_ok(classes || array[coalesce(cust, 'x')]);
  v_counts := v_counts || jsonb_build_object('multi_class_invoices', v_multi, 'non_usd_invoices', v_non_usd);
  if v_fallback then
    select v_fallback_rows + count(*) into v_fallback_rows from pg_temp.q_inv where issue_date is not null and total is not null and balance is not null and currency ~ '^[A-Z]{3}$' and fin.qbo_ids_ok(classes || array[coalesce(cust, 'x')]);
  end if;

  -- ============================================================ bills
  v_step := 'bills';
  create temp table pg_temp.q_bill on commit drop as
  select e.raw_id, e.external_id as id, e.source_updated_at, e.payload #>> '{VendorRef,value}' as vend,
         fin.qbo_date(e.payload ->> 'TxnDate') as issue_date, fin.qbo_date(e.payload ->> 'DueDate') as due_date,
         fin.qbo_money(e.payload -> 'TotalAmt') as total, fin.qbo_money(e.payload -> 'Balance') as balance,
         fin.qbo_doc_classes(e.payload) as classes,
         coalesce(e.payload #>> '{CurrencyRef,value}', 'USD') as currency,
         coalesce((e.payload -> 'Voided') = 'true'::jsonb, false) as voided
  from pg_temp.q_eff e where e.object_type = 'Bill' and e.why is null;
  select count(*) into v_invalid from pg_temp.q_bill
  where issue_date is null or total is null or balance is null or currency !~ '^[A-Z]{3}$' or not fin.qbo_ids_ok(classes || array[coalesce(vend, 'x')]);
  with w as (
    insert into fin.bills as t (lane_id, connection_id, source_id, raw_record_id, source_updated_at, vendor_id, vendor_name,
                                issue_date, due_date, total, balance, class_id, multi_class, entity_code, currency_code, voided, deleted)
    select p_lane, p_connection_id, b.id, b.raw_id, b.source_updated_at, b.vend, (select c.name from pg_temp.q_vend c where c.id = b.vend),
           b.issue_date, b.due_date, b.total, b.balance,
           case when cardinality(b.classes) = 1 then b.classes[1] end, cardinality(b.classes) > 1,
           fin.qbo_resolve_entity(v_mode, v_own, v_tracking, b.classes, null, v_class_map, v_cust_map),
           b.currency, b.voided, false
    from pg_temp.q_bill b
    where b.issue_date is not null and b.total is not null and b.balance is not null and b.currency ~ '^[A-Z]{3}$' and fin.qbo_ids_ok(b.classes || array[coalesce(b.vend, 'x')])
    on conflict (connection_id, source_id) do update
      set raw_record_id = excluded.raw_record_id, source_updated_at = excluded.source_updated_at, vendor_id = excluded.vendor_id,
          vendor_name = excluded.vendor_name, issue_date = excluded.issue_date, due_date = excluded.due_date,
          total = excluded.total, balance = excluded.balance, class_id = excluded.class_id, multi_class = excluded.multi_class,
          entity_code = excluded.entity_code, currency_code = excluded.currency_code, voided = excluded.voided, deleted = false
      where (t.raw_record_id, t.source_updated_at, t.vendor_id, t.vendor_name, t.issue_date, t.due_date, t.total, t.balance, t.class_id,
             t.multi_class, t.entity_code, t.currency_code, t.voided, t.deleted)
            is distinct from (excluded.raw_record_id, excluded.source_updated_at, excluded.vendor_id, excluded.vendor_name,
                              excluded.issue_date, excluded.due_date, excluded.total, excluded.balance, excluded.class_id,
                              excluded.multi_class, excluded.entity_code, excluded.currency_code, excluded.voided, false)
    returning (xmax = 0) as ins)
  select count(*) filter (where ins), count(*) filter (where not ins) into v_ins, v_upd from w;
  update fin.bills t set deleted = true, total = 0, balance = 0, vendor_id = null, vendor_name = null, class_id = null, multi_class = false
  from pg_temp.q_eff e
  where e.object_type = 'Bill' and e.why is not null and t.connection_id = p_connection_id and t.source_id = e.external_id and not t.deleted;
  get diagnostics v_tomb = row_count;
  v_counts := v_counts || jsonb_build_object('bills', jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'tombstoned', v_tomb, 'invalid', v_invalid));
  select count(*) filter (where classes is not null and cardinality(classes) > 1), count(*) filter (where currency <> 'USD')
    into v_multi, v_non_usd
  from pg_temp.q_bill where issue_date is not null and total is not null and balance is not null and currency ~ '^[A-Z]{3}$' and fin.qbo_ids_ok(classes || array[coalesce(vend, 'x')]);
  v_counts := v_counts || jsonb_build_object('multi_class_bills', v_multi, 'non_usd_bills', v_non_usd);
  if v_fallback then
    select v_fallback_rows + count(*) into v_fallback_rows from pg_temp.q_bill where issue_date is not null and total is not null and balance is not null and currency ~ '^[A-Z]{3}$' and fin.qbo_ids_ok(classes || array[coalesce(vend, 'x')]);
  end if;

  v_step := 'payments';
  -- ============================================================ payments (invoices are loaded; unknown invoices stay unapplied)
  create temp table pg_temp.q_pay on commit drop as
  select e.raw_id, e.external_id as id, e.source_updated_at, e.payload,
         fin.qbo_date(e.payload ->> 'TxnDate') as txn_date, fin.qbo_money(e.payload -> 'TotalAmt') as total,
         fin.qbo_money(e.payload -> 'UnappliedAmt') as unapplied, e.payload #>> '{CustomerRef,value}' as cust,
         coalesce(e.payload #>> '{CurrencyRef,value}', 'USD') as currency,
         coalesce((e.payload -> 'Voided') = 'true'::jsonb, false) as voided,
         null::text as ent
  from pg_temp.q_eff e where e.object_type = 'Payment' and e.why is null;
  select count(*) into v_invalid from pg_temp.q_pay where txn_date is null or total is null or currency !~ '^[A-Z]{3}$' or not fin.qbo_ids_ok(array[coalesce(cust, 'x')]);
  delete from pg_temp.q_pay where txn_date is null or total is null or currency !~ '^[A-Z]{3}$' or not fin.qbo_ids_ok(array[coalesce(cust, 'x')]);
  -- Index: q_alloc, q_prow and the transaction upsert join payments by id. Statistics on the key only (the payload is content).
  create index on pg_temp.q_pay (id);
  analyze pg_temp.q_pay (id);

  -- One row per allocation to an invoice, in line order. invoice_id: null when the invoice is not in fin (not in raw yet, or
  -- skipped as invalid: unapplied, linked later in place) or is voided (link refused). A dead invoice never gets here: the payment is dead ('linked').
  create temp table pg_temp.q_alloc on commit drop as
  select l.pay_id, (row_number() over (partition by l.pay_id order by l.n))::integer - 1 as alloc_no, l.amount, l.inv_src,
         (fi.id is null) as unknown,
         (ie.external_id is not null and (coalesce((ie.payload -> 'Voided') = 'true'::jsonb, false)
                                          or coalesce(fi.voided, false) or coalesce(fi.deleted, false))) as refused,
         fi.id as fin_invoice_id, fi.entity_code as inv_entity
  from (
    select p.id as pay_id, x.n, fin.qbo_money(x.line -> 'Amount') as amount,
           (select lt ->> 'TxnId' from jsonb_array_elements(case when jsonb_typeof(x.line -> 'LinkedTxn') = 'array' then x.line -> 'LinkedTxn' else '[]'::jsonb end) lt
            where lt ->> 'TxnType' = 'Invoice' limit 1) as inv_src
    from pg_temp.q_pay p
    cross join lateral jsonb_array_elements(case when jsonb_typeof(p.payload -> 'Line') = 'array' then p.payload -> 'Line' else '[]'::jsonb end) with ordinality x(line, n)
  ) l
  left join pg_temp.q_eff ie on ie.object_type = 'Invoice' and ie.external_id = l.inv_src
  left join fin.invoices fi on fi.connection_id = p_connection_id and fi.source_id = l.inv_src
  where l.inv_src is not null and l.amount is not null;
  -- Index: the payment entity update and q_prow ask for the allocations of one payment (they scanned the table once per payment).
  create index on pg_temp.q_alloc (pay_id);
  analyze pg_temp.q_alloc (pay_id);

  update pg_temp.q_pay p set ent = coalesce(
    (select case when count(distinct a.inv_entity) = 1 then min(a.inv_entity) end from pg_temp.q_alloc a
     where a.pay_id = p.id and a.inv_entity is not null and not a.unknown and not a.refused),
    fin.qbo_resolve_entity(v_mode, v_own, v_tracking, '{}'::text[], p.cust, v_class_map, v_cust_map))
  -- T-242: an explicit top-level predicate. PostgREST sessions (the authenticator role) preload pg-safeupdate, which refuses an
  -- UPDATE or DELETE without a WHERE clause with SQLSTATE 21000; the WHERE inside the subquery above does not count. Every payment
  -- row has an id, so this keeps all rows.
  where p.id is not null;

  create temp table pg_temp.q_prow on commit drop as
  select a.pay_id, a.alloc_no, a.amount,
         case when a.unknown or a.refused then null else a.fin_invoice_id end as invoice_id,
         case when a.unknown or a.refused then null else a.inv_entity end as ent
  from pg_temp.q_alloc a
  union all
  select p.id, n.c, case when n.c = 0 then p.total else p.unapplied end, null::uuid, null::text
  from pg_temp.q_pay p
  cross join lateral (select count(*)::integer as c from pg_temp.q_alloc a where a.pay_id = p.id) n
  where n.c = 0 or coalesce(p.unapplied, 0) > 0;
  -- Index: the stale-allocation update and the reallocation log match payment rows by (payment, allocation).
  create index on pg_temp.q_prow (pay_id, alloc_no);
  analyze pg_temp.q_prow (pay_id, alloc_no);

  -- T-242: one row per (payment, allocation) is what the upsert needs (by construction it is; a duplicate would be a bug). Checked
  -- with a hash aggregate (cheap) and refused with 21000 under its own step, never silently dropped (rule 7: no lost money rows).
  v_step := 'payment_keys';
  if exists (select 1 from pg_temp.q_prow group by pay_id, alloc_no having count(*) > 1) then
    raise exception 'duplicate payment allocation key' using errcode = '21000';
  end if;
  v_step := 'payments';
  -- Reallocation log (ids only): an existing allocation row whose invoice link changes or is removed.
  create temp table pg_temp.q_realloc on commit drop as
  select f.id as payment_row, f.invoice_id as from_invoice, r.invoice_id as to_invoice, row_number() over (order by f.id) as rn
  from pg_temp.q_prow r
  join fin.payments f on f.connection_id = p_connection_id and f.source_id = r.pay_id and f.alloc_no = r.alloc_no
  where f.invoice_id is not null and f.invoice_id is distinct from r.invoice_id and not f.deleted;
  select count(*), coalesce(jsonb_agg(jsonb_build_object('payment_row', payment_row, 'from_invoice', from_invoice, 'to_invoice', to_invoice) order by rn) filter (where rn <= 200), '[]'::jsonb)
    into v_realloc_n, v_realloc
  from pg_temp.q_realloc;
  select count(*) filter (where a.refused), count(*) filter (where a.unknown) into v_refused_voided, v_unknown_invoice from pg_temp.q_alloc a;

  with w as (
    insert into fin.payments as t (lane_id, connection_id, source_id, raw_record_id, source_updated_at, invoice_id, paid_at, amount,
                                   entity_code, voided, deleted, currency_code, alloc_no, customer_name)
    select p_lane, p_connection_id, p.id, p.raw_id, p.source_updated_at, r.invoice_id,
           (p.txn_date::timestamp at time zone 'America/New_York'), r.amount, coalesce(r.ent, p.ent), p.voided, false, p.currency,
           r.alloc_no, (select c.name from pg_temp.q_cust c where c.id = p.cust)
    from pg_temp.q_prow r join pg_temp.q_pay p on p.id = r.pay_id
    on conflict (connection_id, source_id, alloc_no) do update
      set raw_record_id = excluded.raw_record_id, source_updated_at = excluded.source_updated_at, invoice_id = excluded.invoice_id,
          paid_at = excluded.paid_at, amount = excluded.amount, entity_code = excluded.entity_code, voided = excluded.voided,
          currency_code = excluded.currency_code, customer_name = excluded.customer_name, deleted = false
      where (t.raw_record_id, t.source_updated_at, t.invoice_id, t.paid_at, t.amount, t.entity_code, t.voided, t.currency_code, t.customer_name, t.deleted)
            is distinct from (excluded.raw_record_id, excluded.source_updated_at, excluded.invoice_id, excluded.paid_at, excluded.amount,
                              excluded.entity_code, excluded.voided, excluded.currency_code, excluded.customer_name, false)
    returning (xmax = 0) as ins)
  select count(*) filter (where ins), count(*) filter (where not ins) into v_ins, v_upd from w;
  -- Allocations a payment no longer has.
  update fin.payments t set deleted = true
  where t.connection_id = p_connection_id and not t.deleted
    and exists (select 1 from pg_temp.q_prow r where r.pay_id = t.source_id)
    and not exists (select 1 from pg_temp.q_prow r where r.pay_id = t.source_id and r.alloc_no = t.alloc_no);
  get diagnostics v_stale = row_count;
  update fin.payments t set deleted = true, amount = 0, invoice_id = null, customer_name = null
  from pg_temp.q_eff e
  where e.object_type = 'Payment' and e.why is not null and t.connection_id = p_connection_id and t.source_id = e.external_id and not t.deleted;
  get diagnostics v_tomb = row_count;
  v_counts := v_counts || jsonb_build_object('payments', jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'tombstoned', v_tomb,
    'stale_allocations', v_stale, 'invalid', v_invalid, 'unapplied_unknown_invoice', v_unknown_invoice,
    'links_refused_voided_invoice', v_refused_voided, 'reallocated', v_realloc_n));
  select count(*) filter (where p.currency <> 'USD') into v_non_usd from pg_temp.q_prow r join pg_temp.q_pay p on p.id = r.pay_id;
  v_counts := v_counts || jsonb_build_object('non_usd_payments', v_non_usd);
  if v_fallback then
    select v_fallback_rows + count(*) into v_fallback_rows from pg_temp.q_prow;
  end if;

  v_step := 'transactions';
  -- ============================================================ transactions (accounts are loaded)
  create temp table pg_temp.q_txn on commit drop as
  with docs as (
    select e.raw_id, e.object_type, e.external_id, e.source_updated_at, e.payload,
           fin.qbo_doc_classes(e.payload) as classes, fin.qbo_date(e.payload ->> 'TxnDate') as txn_date,
           coalesce(e.payload #>> '{CurrencyRef,value}', 'USD') as currency,
           coalesce((e.payload -> 'Voided') = 'true'::jsonb, false) as voided,
           e.object_type = 'Purchase' and coalesce((e.payload -> 'Credit') = 'true'::jsonb, false) as credit,
           case e.object_type
             when 'Payment' then e.payload #>> '{CustomerRef,value}'
             when 'Purchase' then case when e.payload #>> '{EntityRef,type}' = 'Customer' then e.payload #>> '{EntityRef,value}' end
           end as cust
    from pg_temp.q_eff e
    where e.why is null and e.object_type in ('Purchase', 'Deposit', 'JournalEntry', 'Bill', 'BillPayment', 'Payment')
  )
  select d.raw_id, d.object_type as txn_type, d.external_id as source_id, 0 as line_no, d.source_updated_at, d.txn_date, d.currency,
         d.voided, d.cust, d.classes as eclasses, case when cardinality(d.classes) = 1 then d.classes[1] end as class_id,
         h.acct, h.amount
  from docs d
  cross join lateral (select
    case d.object_type
      when 'Purchase' then d.payload #>> '{AccountRef,value}'
      when 'Deposit' then d.payload #>> '{DepositToAccountRef,value}'
      when 'Payment' then d.payload #>> '{DepositToAccountRef,value}'
      when 'BillPayment' then coalesce(d.payload #>> '{CheckPayment,BankAccountRef,value}', d.payload #>> '{CreditCardPayment,CCAccountRef,value}')
      when 'Bill' then d.payload #>> '{APAccountRef,value}'
    end as acct,
    fin.qbo_money(d.payload -> 'TotalAmt') * case when d.object_type in ('Purchase', 'BillPayment', 'Bill') then -1 else 1 end
      * case when d.credit then -1 else 1 end as amount) h
  where d.object_type <> 'JournalEntry' and h.acct is not null
  union all
  select d.raw_id, d.object_type, d.external_id, l.n::integer, d.source_updated_at, d.txn_date, d.currency, d.voided, d.cust,
         case when c.lc is null then '{}'::text[] else array[c.lc] end, c.lc, x.acct, fin.qbo_money(l.line -> 'Amount') * x.sign * case when d.credit then -1 else 1 end
  from docs d
  cross join lateral jsonb_array_elements(case when jsonb_typeof(d.payload -> 'Line') = 'array' then d.payload -> 'Line' else '[]'::jsonb end) with ordinality l(line, n)
  cross join lateral (select coalesce(fin.qbo_line_class(l.line), d.payload #>> '{ClassRef,value}') as lc) c
  cross join lateral (select
    case
      when d.object_type in ('Purchase', 'Bill') and (l.line -> 'AccountBasedExpenseLineDetail') is not null then l.line #>> '{AccountBasedExpenseLineDetail,AccountRef,value}'
      when d.object_type = 'Deposit' then l.line #>> '{DepositLineDetail,AccountRef,value}'
      when d.object_type = 'JournalEntry' then l.line #>> '{JournalEntryLineDetail,AccountRef,value}'
    end as acct,
    case
      when d.object_type in ('Purchase', 'Bill') and ((l.line -> 'AccountBasedExpenseLineDetail') is not null or (l.line -> 'ItemBasedExpenseLineDetail') is not null) then 1
      when d.object_type = 'Deposit' and (l.line -> 'DepositLineDetail') is not null then -1
      when d.object_type = 'JournalEntry' and l.line #>> '{JournalEntryLineDetail,PostingType}' = 'Debit' then 1
      when d.object_type = 'JournalEntry' and l.line #>> '{JournalEntryLineDetail,PostingType}' = 'Credit' then -1
    end as sign) x
  where x.sign is not null;
  select count(*) into v_invalid from pg_temp.q_txn where txn_date is null or amount is null or currency !~ '^[A-Z]{3}$' or not fin.qbo_ids_ok(array[coalesce(class_id, 'x'), coalesce(cust, 'x')]);
  delete from pg_temp.q_txn where txn_date is null or amount is null or currency !~ '^[A-Z]{3}$' or not fin.qbo_ids_ok(array[coalesce(class_id, 'x'), coalesce(cust, 'x')]);
  -- Index: the stale-lines update asks whether a stored ledger line is still in the built set (it scanned the set once per ledger row: 38 of 50 seconds).
  create index on pg_temp.q_txn (txn_type, source_id, line_no);
  analyze pg_temp.q_txn (txn_type, source_id, line_no);
  -- T-242: one row per (txn_type, source_id, line_no), as the upsert needs (by construction; checked, refused under its own step).
  v_step := 'transaction_keys';
  if exists (select 1 from pg_temp.q_txn group by txn_type, source_id, line_no having count(*) > 1) then
    raise exception 'duplicate posting line key' using errcode = '21000';
  end if;
  v_step := 'transactions';

  -- A BillPayment takes the entity of the live bill(s) it pays when they agree (like a payment takes its invoice's), else unmapped.
  create temp table pg_temp.q_bpent on commit drop as
  select e.external_id as id,
         (select case when count(distinct b.entity_code) = 1 then min(b.entity_code) end
          from jsonb_array_elements(case when jsonb_typeof(e.payload -> 'Line') = 'array' then e.payload -> 'Line' else '[]'::jsonb end) l
          cross join lateral jsonb_array_elements(case when jsonb_typeof(l -> 'LinkedTxn') = 'array' then l -> 'LinkedTxn' else '[]'::jsonb end) lt
          join fin.bills b on b.connection_id = p_connection_id and b.source_id = lt ->> 'TxnId' and not b.deleted and not b.voided
          where lt ->> 'TxnType' = 'Bill') as ent
  from pg_temp.q_eff e where e.object_type = 'BillPayment' and e.why is null;
  -- Index: the transaction upsert joins bill-payment entities by id.
  create index on pg_temp.q_bpent (id);
  analyze pg_temp.q_bpent (id);

  with w as (
    insert into fin.transactions as t (lane_id, connection_id, source_id, raw_record_id, source_updated_at, txn_type, line_no, txn_date,
                                       posted_at, account_id, class_id, entity_code, amount, is_uncategorized, voided, deleted, currency_code)
    select p_lane, p_connection_id, q.source_id, q.raw_id, q.source_updated_at, q.txn_type, q.line_no, q.txn_date,
           (q.txn_date::timestamp at time zone 'America/New_York'), a.id, q.class_id,
           case when q.txn_type = 'Payment'
                then coalesce(pe.ent, fin.qbo_resolve_entity(v_mode, v_own, v_tracking, '{}'::text[], q.cust, v_class_map, v_cust_map))
                when q.txn_type = 'BillPayment' then coalesce(bp.ent, 'unmapped')
                else fin.qbo_resolve_entity(v_mode, v_own, v_tracking, q.eclasses, q.cust, v_class_map, v_cust_map) end,
           q.amount, coalesce(a.name ~* '^(uncategorized|ask my accountant)', false), q.voided, false, q.currency
    from pg_temp.q_txn q
    left join fin.accounts a on a.connection_id = p_connection_id and a.source_id = q.acct and not a.deleted
    left join pg_temp.q_pay pe on q.txn_type = 'Payment' and pe.id = q.source_id
    left join pg_temp.q_bpent bp on q.txn_type = 'BillPayment' and bp.id = q.source_id
    on conflict (connection_id, txn_type, source_id, line_no) do update
      set raw_record_id = excluded.raw_record_id, source_updated_at = excluded.source_updated_at, txn_date = excluded.txn_date,
          posted_at = excluded.posted_at, account_id = excluded.account_id, class_id = excluded.class_id,
          entity_code = excluded.entity_code, amount = excluded.amount, is_uncategorized = excluded.is_uncategorized,
          voided = excluded.voided, currency_code = excluded.currency_code, deleted = false
      where (t.raw_record_id, t.source_updated_at, t.txn_date, t.posted_at, t.account_id, t.class_id, t.entity_code, t.amount,
             t.is_uncategorized, t.voided, t.currency_code, t.deleted)
            is distinct from (excluded.raw_record_id, excluded.source_updated_at, excluded.txn_date, excluded.posted_at, excluded.account_id,
                              excluded.class_id, excluded.entity_code, excluded.amount, excluded.is_uncategorized, excluded.voided,
                              excluded.currency_code, false)
    returning (xmax = 0) as ins)
  select count(*) filter (where ins), count(*) filter (where not ins) into v_ins, v_upd from w;
  -- Lines a live document no longer has.
  update fin.transactions t set deleted = true
  where t.connection_id = p_connection_id and not t.deleted
    and exists (select 1 from pg_temp.q_eff e where e.why is null and e.object_type = t.txn_type and e.external_id = t.source_id
                and fin.qbo_date(e.payload ->> 'TxnDate') is not null)
    and not exists (select 1 from pg_temp.q_txn q where q.txn_type = t.txn_type and q.source_id = t.source_id and q.line_no = t.line_no);
  get diagnostics v_stale = row_count;
  update fin.transactions t set deleted = true, amount = 0, account_id = null, class_id = null, is_uncategorized = false
  from pg_temp.q_eff e
  where e.why is not null and e.object_type = t.txn_type and e.external_id = t.source_id
    and t.connection_id = p_connection_id and not t.deleted;
  get diagnostics v_tomb = row_count;
  v_counts := v_counts || jsonb_build_object('transactions', jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'tombstoned', v_tomb,
    'stale_lines', v_stale, 'invalid', v_invalid));
  select count(*) filter (where currency <> 'USD') into v_non_usd from pg_temp.q_txn;
  v_counts := v_counts || jsonb_build_object('non_usd_transactions', v_non_usd);
  if v_fallback then
    select v_fallback_rows + count(*) into v_fallback_rows from pg_temp.q_txn;
  end if;

  v_step := 'summary';
  select (select count(*) from fin.invoices where connection_id = p_connection_id and entity_code = 'unmapped' and not voided and not deleted)
       + (select count(*) from fin.bills where connection_id = p_connection_id and entity_code = 'unmapped' and not voided and not deleted)
       + (select count(*) from fin.transactions where connection_id = p_connection_id and entity_code = 'unmapped' and not voided and not deleted)
    into v_unmapped;
  select count(*) into v_null_account from fin.transactions
  where connection_id = p_connection_id and account_id is null and not voided and not deleted and line_no > 0;
  v_counts := v_counts || jsonb_build_object('unmapped_rows', v_unmapped, 'class_fallback_rows', v_fallback_rows,
    'null_account_lines', v_null_account,
    'invalid_records', coalesce((v_counts -> 'invoices' ->> 'invalid')::integer, 0) + coalesce((v_counts -> 'bills' ->> 'invalid')::integer, 0)
                     + coalesce((v_counts -> 'payments' ->> 'invalid')::integer, 0) + coalesce((v_counts -> 'transactions' ->> 'invalid')::integer, 0));

  drop table pg_temp.q_payroll, pg_temp.q_eff, pg_temp.q_cust, pg_temp.q_vend, pg_temp.q_inv, pg_temp.q_bill,
    pg_temp.q_pay, pg_temp.q_alloc, pg_temp.q_prow, pg_temp.q_txn, pg_temp.q_bpent, pg_temp.q_realloc;

  insert into fin.normalize_runs (lane_id, connection_id, mapping_mode, class_tracking, class_fallback, unseen_cutoff, counts,
                                  reallocation_count, reallocations, started_at, finished_at, data_read_at)
  values (p_lane, p_connection_id, v_mode, v_tracking, v_fallback, v_cutoff, v_counts, v_realloc_n, v_realloc, v_started, clock_timestamp(), v_read_at);
  return v_counts || jsonb_build_object('class_tracking', v_tracking, 'class_fallback', v_fallback);
  exception when others then
    get stacked diagnostics v_err_table = table_name, v_err_constraint = constraint_name;
    raise exception 'fin.qbo_normalize failed: SQLSTATE %, table %, constraint %, step %', sqlstate, coalesce(nullif(v_err_table, ''), '-'), coalesce(nullif(v_err_constraint, ''), '-'), v_step
      using errcode = sqlstate;
  end;
end;
$$;

comment on function core.fin_qbo_normalize(text, uuid) is
  'Normalizes one QuickBooks connection''s raw.source_records into fin.* (T-056; T-243: stores Account.CurrentBalance; T-242: the error names the step, built keys checked, every UPDATE/DELETE has a WHERE for pg-safeupdate; T-330: its working tables are analyzed and indexed so the plan does not depend on the size of fin.*; T-336 a: a tombstone the connector marked Excluded is counted under its reason). Idempotent, lane-checked, never deletes, tombstones deleted/unseen/excluded records, tags entities from lane_config. Service_role only. T-332: also stores in fin.normalize_runs.data_read_at when the data was read from QuickBooks (the start of the newest succeeded whole-connection sync, never later than the truth).';
revoke all on function core.fin_qbo_normalize(text, uuid) from public, anon, authenticated;
grant execute on function core.fin_qbo_normalize(text, uuid) to service_role;

-- ---------------------------------------------------------------- 3. the context (base: 20261210100000_finance_left_out_bank_accounts.sql)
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
  bank_accounts_left_out jsonb,
  data_read_at timestamptz,
  last_read_at timestamptz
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
    return query select false, false, null::text, null::timestamptz, null::timestamptz, null::text, null::text, '[]'::jsonb, '{}'::uuid[], '[]'::jsonb, null::timestamptz, null::timestamptz;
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
    case when jsonb_typeof(v_cfg #> '{entities,bank_accounts_left_out}') = 'array' then v_cfg #> '{entities,bank_accounts_left_out}' else '[]'::jsonb end,
    -- T-332: when the processed data was read from QuickBooks (fin.normalize_runs.data_read_at). For each current connection its LATEST run
    -- (the order core.finance_ar_total_readable uses); the lane's value is the OLDEST of them, and null when the lane has no current connection,
    -- when any current connection has no run, or when any latest run has no time (never another time in its place).
    (select case when pg_catalog.count(*) = 0 or pg_catalog.count(*) filter (where x.t is null) > 0 then null else pg_catalog.min(x.t) end
       from (select (select r.data_read_at from fin.normalize_runs r where r.lane_id = p_lane and r.connection_id = k.id
                      order by r.finished_at desc, r.started_at desc limit 1) as t
               from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected') x),
    -- T-332: the newest START of a succeeded whole-connection sync (job sync, full or incremental, not webhook) of the current connections:
    -- "QuickBooks was last read" (the same conditions as the normalizer's lookup).
    (select pg_catalog.max(s.started_at) from core.sync_runs s
      where s.lane_id = p_lane and s.job = 'sync' and s.status = 'succeeded' and s.kind in ('full', 'incremental') and s.trigger <> 'webhook'
        and s.connection_id in (select k.id from core.connections k where k.lane_id = p_lane and k.provider = 'quickbooks' and k.status <> 'disconnected'));
end;
$$;
comment on function core.home_finance_context(text) is
  'Home finance (T-233): QuickBooks connection facts, last normalizer run and entity/bank mapping (and, T-331, the bank accounts left out of cash on purpose) for a caller who holds the finance view at AAL2. Definer only to read those; allowed = false for anyone else. T-332: data_read_at is when the figures processed from QuickBooks were read (the oldest, over the current connections, of the latest processing run''s read time; null when any is unknown) and last_read_at the start of the newest succeeded whole-connection sync.';
revoke all on function core.home_finance_context(text) from public, anon;
grant execute on function core.home_finance_context(text) to authenticated, service_role;

-- ---------------------------------------------------------------- 4. core.home_finance (base: 20261210110000_finance_basis_periods_parent.sql)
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
  cash_unmapped_names jsonb,
  data_read_at timestamptz,
  last_read_at timestamptz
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
      0, '[]'::jsonb, '[]'::jsonb, null::timestamptz, null::timestamptz;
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
      0, '[]'::jsonb, '[]'::jsonb, c.data_read_at, c.last_read_at;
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
    v_cash_left_out, v_left_out_names, v_unmapped_names, c.data_read_at, c.last_read_at;
end;
$$;
comment on function core.home_finance(text) is
  'Home finance (T-233, T-243): cash book balance (own entity bank accounts from fin.accounts current balances, D-18), AR over 30 days, P&L month to date, each with a reason when absent; T-331: how many bank accounts are left out of cash on purpose or not mapped, with their names (at most 20 each). Figures from fin.* only. Invoker: RLS applies. T-332: data_read_at is the time of every figure it returns that is processed from QuickBooks (core.home_finance_context: when the data was read; null when not recorded), last_read_at the start of the newest succeeded whole-connection sync. For Cash (the total and every account) and AR over 30 days; the P&L columns keep the report''s own time.';
revoke all on function core.home_finance(text) from public, anon;
grant execute on function core.home_finance(text) to authenticated, service_role;

-- ---------------------------------------------------------------- 5. core.home_finance_detail (base: 20261123100000_finance_current_connections.sql)
drop function if exists core.home_finance_detail(text);
create function core.home_finance_detail(p_lane text)
returns table (
  state text,
  as_of timestamptz,
  bills_due_14_total numeric(18,2),
  bills_due_14_count integer,
  aging jsonb,
  oldest jsonb,
  unmapped_invoices integer,
  unmapped_bills integer,
  data_read_at timestamptz,
  last_read_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c record;
  v_today date := (pg_catalog.now() at time zone 'America/New_York')::date;
  v_state text;
  v_as_of timestamptz;
  v_has_data boolean;
  v_bills_total numeric(18,2);
  v_bills_n integer;
  v_aging jsonb;
  v_oldest jsonb;
  v_un_inv integer;
  v_un_bills integer;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  select * into c from core.home_finance_context(p_lane);
  if not coalesce(c.allowed, false) then
    return query select 'no_access'::text, null::timestamptz, null::numeric, null::integer, '[]'::jsonb, '[]'::jsonb, 0, 0, null::timestamptz, null::timestamptz;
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
    return query select v_state, v_as_of, null::numeric, null::integer, '[]'::jsonb, '[]'::jsonb, 0, 0, c.data_read_at, c.last_read_at;
    return;
  end if;

  -- Bills due from today to today + 14 (inclusive). Overdue bills are not part of this figure.
  select coalesce(pg_catalog.sum(b.balance), 0)::numeric(18,2), (pg_catalog.count(*))::integer
  into v_bills_total, v_bills_n
  from fin.bills b
  where b.lane_id = p_lane and b.connection_id = any (c.qbo_connections) and b.entity_code = c.own_entity and not b.voided and not b.deleted and b.balance > 0
    and b.due_date between v_today and v_today + 14;

  select (pg_catalog.count(*))::integer into v_un_bills
  from fin.bills b
  where b.lane_id = p_lane and b.connection_id = any (c.qbo_connections) and b.entity_code = 'unmapped' and not b.voided and not b.deleted and b.balance > 0
    and b.due_date between v_today and v_today + 14;

  -- AR aging over open own-entity invoices.
  with open_inv as (
    select i.balance,
           case when coalesce(i.due_date, i.issue_date) >= v_today then 'current'
                when v_today - coalesce(i.due_date, i.issue_date) <= 30 then '1_30'
                when v_today - coalesce(i.due_date, i.issue_date) <= 60 then '31_60'
                when v_today - coalesce(i.due_date, i.issue_date) <= 90 then '61_90'
                else '90_plus' end as bucket
    from fin.invoices i
    where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and i.entity_code = c.own_entity and not i.voided and not i.deleted
      and i.balance > 0 and i.currency_code = 'USD'
  )
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'bucket', k.bucket,
           'total', (select coalesce(pg_catalog.sum(o.balance), 0)::numeric(18,2) from open_inv o where o.bucket = k.bucket),
           'count', (select (pg_catalog.count(*))::integer from open_inv o where o.bucket = k.bucket))
         order by k.ord)
  into v_aging
  from (values (1, 'current'), (2, '1_30'), (3, '31_60'), (4, '61_90'), (5, '90_plus')) k(ord, bucket);

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'customer', t.customer_name, 'balance', t.balance, 'days_overdue', t.days_overdue) order by t.rn), '[]'::jsonb)
  into v_oldest
  from (
    select i.customer_name, i.balance::numeric(18,2) as balance, (v_today - coalesce(i.due_date, i.issue_date))::integer as days_overdue,
           pg_catalog.row_number() over (order by v_today - coalesce(i.due_date, i.issue_date) desc, i.balance desc, i.id) as rn
    from fin.invoices i
    where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and i.entity_code = c.own_entity and not i.voided and not i.deleted
      and i.balance > 0 and i.currency_code = 'USD' and coalesce(i.due_date, i.issue_date) < v_today
  ) t
  where t.rn <= 3;

  select (pg_catalog.count(*))::integer into v_un_inv
  from fin.invoices i
  where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and i.entity_code = 'unmapped' and not i.voided and not i.deleted and i.balance > 0 and i.currency_code = 'USD';

  return query select 'ok'::text, v_as_of, v_bills_total, v_bills_n, v_aging, v_oldest, v_un_inv, v_un_bills, c.data_read_at, c.last_read_at;
end;
$$;
comment on function core.home_finance_detail(text) is
  'Home finance detail (T-237): own-entity bills due in the next 14 days (overdue bills excluded; unmapped_bills counts the same window), AR aging buckets by coalesce(due_date, issue_date) like home_finance and the three oldest overdue invoices (customer name, balance, days only). Figures from fin.* only; same gating and state values as home_finance. Invoker: RLS applies. T-332: data_read_at is the time of every figure it returns that is processed from QuickBooks (core.home_finance_context: when the data was read; null when not recorded), last_read_at the start of the newest succeeded whole-connection sync.';
revoke all on function core.home_finance_detail(text) from public, anon;
grant execute on function core.home_finance_detail(text) to authenticated, service_role;

-- ---------------------------------------------------------------- 6. core.finance_overview (base: 20261211100000_fin_normalize_fast.sql)
drop function if exists core.finance_overview(text);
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
  ar_account_reason text,
  data_read_at timestamptz,
  last_read_at timestamptz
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
      null::numeric, null::numeric, null::timestamptz, null::text, null::timestamptz, null::timestamptz;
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
      null::numeric, null::numeric, null::timestamptz, null::text, c.data_read_at, c.last_read_at;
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
    when v_marks is not true then 'not_verified_yet'
    when pg_catalog.cardinality(c.qbo_connections) > 1 then 'several_connections'
    when c.mapping_mode = 'file_class' then 'not_one_company'
    when not core.finance_ar_total_readable(p_lane) then 'withheld'
    when v_ar_acct_n = 0 then 'no_ar_account'
    when v_ar_acct_null > 0 then 'unreadable'
    end;

  return query select 'ok'::text, v_as_of, c.last_sync_at, c.last_normalized_at, c.connection_status, v_ar, v_ar_n, v_un_bills, v_reports,
    case when v_ar_reason is null then v_ar_acct end,
    case when v_ar_reason is null then (v_ar - v_ar_acct)::numeric(18,2) end,
    -- T-332: the A/R account balance is fin.accounts.current_balance, read in the same sync as every other account: the read time, not the processing time.
    case when v_ar_reason is null then c.data_read_at end,
    v_ar_reason, c.data_read_at, c.last_read_at;
end;
$$;
comment on function core.finance_overview(text) is
  'Finance page (T-244): own-entity open AR total (equals the aging bucket sum of home_finance_detail), open unmapped bills, last normalizer run and cached report METADATA (no payload) of the current QuickBooks connections; T-336: QuickBooks'' own A/R account balance, the difference to the invoices total and the processing time of the balance, or the reason they are withheld (not_verified_yet, several_connections, not_one_company, withheld, no_ar_account, unreadable). Invoker: RLS applies. T-332: data_read_at is the time of every figure it returns that is processed from QuickBooks (core.home_finance_context: when the data was read; null when not recorded), last_read_at the start of the newest succeeded whole-connection sync.';
revoke all on function core.finance_overview(text) from public, anon;
grant execute on function core.finance_overview(text) to authenticated, service_role;

-- ---------------------------------------------------------------- 7. core.finance_receivables (base: 20261206100000_finance_reports_ar_weekly.sql)
drop function if exists core.finance_receivables(text);
create function core.finance_receivables(p_lane text)
returns table (
  state text,
  as_of timestamptz,
  last_sync_at timestamptz,
  connection_status text,
  business_date date,
  buckets jsonb,
  total numeric(18,2),
  invoice_count integer,
  customers jsonb,
  customer_count integer,
  customers_shown integer,
  customer_cap integer,
  invoice_cap integer,
  check_reason text,
  check_total numeric(18,2),
  check_report_date date,
  check_difference numeric(18,2),
  data_read_at timestamptz,
  last_read_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c record;
  v_today date := (pg_catalog.now() at time zone 'America/New_York')::date;
  v_state text;
  v_as_of timestamptz;
  v_has_data boolean;
  v_buckets jsonb;
  v_total numeric(18,2);
  v_n integer;
  v_customers jsonb;
  v_cust_n integer;
  v_cust_shown integer;
  v_cap constant integer := 50;
  v_inv_cap constant integer := 25;
  rep record;
  v_rep_total_txt text;
    v_check_reason text;
  v_check_total numeric(18,2);
  v_check_date date;
  v_check_diff numeric(18,2);
  v_d date;
  v_t numeric(18,2);
  v_df numeric(18,2);
  v_fig_re constant text := '^-?[0-9]{1,30}(\.[0-9]{1,6})?$';
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  select * into c from core.home_finance_context(p_lane);
  if not coalesce(c.allowed, false) then
    return query select 'no_access'::text, null::timestamptz, null::timestamptz, null::text, v_today, '[]'::jsonb, null::numeric, 0, '[]'::jsonb, 0, 0, v_cap, v_inv_cap,
      null::text, null::numeric, null::date, null::numeric, null::timestamptz, null::timestamptz;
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
    return query select v_state, v_as_of, c.last_sync_at, c.connection_status, v_today, '[]'::jsonb, null::numeric, 0, '[]'::jsonb, 0, 0, v_cap, v_inv_cap,
      null::text, null::numeric, null::date, null::numeric, c.data_read_at, c.last_read_at;
    return;
  end if;

  with open_inv as (
    select i.customer_id, i.customer_name, i.issue_date, i.due_date, i.balance, i.id,
           (v_today - coalesce(i.due_date, i.issue_date)) as days_past,
           case when coalesce(i.due_date, i.issue_date) >= v_today then 'current'
                when v_today - coalesce(i.due_date, i.issue_date) <= 30 then '1_30'
                when v_today - coalesce(i.due_date, i.issue_date) <= 60 then '31_60'
                when v_today - coalesce(i.due_date, i.issue_date) <= 90 then '61_90'
                else '90_plus' end as bucket,
           coalesce(i.customer_id, '') as ckey
    from fin.invoices i
    where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and i.entity_code = c.own_entity and not i.voided and not i.deleted
      and i.balance > 0 and i.currency_code = 'USD'
  ), inv_r as (
    select o.*, (pg_catalog.row_number() over (partition by o.ckey order by o.days_past desc, o.balance desc, o.id))::integer as ord from open_inv o
  ), cust as (
    -- One row per QuickBooks customer id (invoices with no customer id share one row), biggest balance first.
    select o.ckey,
           (pg_catalog.array_agg(o.customer_name order by o.issue_date desc, o.id) filter (where o.customer_name is not null))[1] as name,
           coalesce(pg_catalog.sum(o.balance) filter (where o.bucket = 'current'), 0)::numeric(18,2) as b_current,
           coalesce(pg_catalog.sum(o.balance) filter (where o.bucket = '1_30'), 0)::numeric(18,2) as b_1_30,
           coalesce(pg_catalog.sum(o.balance) filter (where o.bucket = '31_60'), 0)::numeric(18,2) as b_31_60,
           coalesce(pg_catalog.sum(o.balance) filter (where o.bucket = '61_90'), 0)::numeric(18,2) as b_61_90,
           coalesce(pg_catalog.sum(o.balance) filter (where o.bucket = '90_plus'), 0)::numeric(18,2) as b_90_plus,
           pg_catalog.sum(o.balance)::numeric(18,2) as total,
           (pg_catalog.count(*))::integer as n
    from open_inv o group by o.ckey
  ), cust_r as (
    select x.*, (pg_catalog.row_number() over (order by x.total desc, x.name nulls last, x.ckey))::integer as rn from cust x
  )
  select
    (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'bucket', k.bucket,
              'total', (select coalesce(pg_catalog.sum(o.balance), 0)::numeric(18,2) from open_inv o where o.bucket = k.bucket),
              'count', (select (pg_catalog.count(*))::integer from open_inv o where o.bucket = k.bucket))
            order by k.ord)
     from (values (1, 'current'), (2, '1_30'), (3, '31_60'), (4, '61_90'), (5, '90_plus')) k(ord, bucket)),
    (select coalesce(pg_catalog.sum(o.balance), 0)::numeric(18,2) from open_inv o),
    (select (pg_catalog.count(*))::integer from open_inv o),
    (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'name', x.name, 'current', x.b_current, '1_30', x.b_1_30, '31_60', x.b_31_60, '61_90', x.b_61_90, '90_plus', x.b_90_plus,
              'total', x.total, 'invoices', x.n, 'detail_shown', least(x.n, v_inv_cap),
              'detail', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                           'issue_date', d.issue_date, 'due_date', d.due_date, 'days_overdue', greatest(d.days_past, 0), 'balance', d.balance)
                           order by d.ord), '[]'::jsonb)
                         from inv_r d where d.ckey = x.ckey and d.ord <= v_inv_cap)) order by x.rn), '[]'::jsonb)
     from cust_r x where x.rn <= v_cap),
    (select (pg_catalog.count(*))::integer from cust)
  into v_buckets, v_total, v_n, v_customers, v_cust_n;
  v_cust_shown := least(v_cust_n, v_cap);

  -- The check line: the newest cached QuickBooks AgedReceivables report of the current connection, its TOTAL row (the last column).
  -- Fail closed (D-25, rule 13): QuickBooks' total includes invoices the normalizer dropped for a payroll, employee or excluded-entity reason
  -- (they are not in fin.invoices), so the difference would show their balance. The total is shown only when the latest normalize run of
  -- every current connection counted none (core.finance_ar_total_readable); a run from before that count existed counts as "some".
  -- With several current QuickBooks files the computed total covers all of them and a report covers one: no comparison.
  select r.* into rep from fin.report_cache r
  where r.lane_id = p_lane and r.report = 'ar_aging_summary' and r.connection_id = any (c.qbo_connections)
  order by r.params ->> 'report_date' desc nulls last, r.as_of desc, r.fetched_at desc limit 1;
  if pg_catalog.cardinality(c.qbo_connections) > 1 then
    v_check_reason := 'several_connections';
  elsif not found then
    v_check_reason := 'not_cached';
  elsif not core.finance_ar_total_readable(p_lane) or coalesce(rep.payload #>> '{Header,TotalsWithheld}', 'false') = 'true' then
    v_check_reason := 'withheld';
  else
    select e.j #>> '{ColData,-1,value}' into v_rep_total_txt
    from jsonb_array_elements(case when jsonb_typeof(rep.payload #> '{Rows,Row}') = 'array' then rep.payload #> '{Rows,Row}' else '[]'::jsonb end) e(j)
    where e.j ->> 'type' = 'Summary' and pg_catalog.upper(pg_catalog.btrim(e.j #>> '{ColData,0,value}')) = 'TOTAL'
    limit 1;
    if v_rep_total_txt is null then
      v_check_reason := 'withheld';
    elsif v_rep_total_txt !~ v_fig_re or coalesce(rep.params ->> 'report_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      v_check_reason := 'unreadable';
    else
      begin
        -- An impossible date (2026-13-45) or a figure too big for numeric(18,2) passes the pattern but not the cast: unreadable, never an error.
        v_d := (rep.params ->> 'report_date')::date;
        v_t := pg_catalog.round(v_rep_total_txt::numeric, 2);
        v_df := (v_total - v_t)::numeric(18,2);
      exception when others then
        v_check_reason := 'unreadable';
      end;
      if v_check_reason is null then
        -- The report is a picture of one day; the computed total is of the data as read from QuickBooks. A report dated before the day the data
        -- was read is not comparable (T-332: the read day, not the processing day; with no read time recorded the rule of before: the processing day).
        if v_d < coalesce((c.data_read_at at time zone 'America/New_York')::date, (c.last_normalized_at at time zone 'America/New_York')::date, v_today) then
          v_check_reason := 'older_than_data';
        else
          v_check_total := v_t;
          v_check_date := v_d;
          v_check_diff := v_df;
        end if;
      end if;
    end if;
  end if;

  return query select 'ok'::text, v_as_of, c.last_sync_at, c.connection_status, v_today, v_buckets, v_total, v_n, v_customers, v_cust_n, v_cust_shown, v_cap, v_inv_cap,
    v_check_reason, v_check_total, v_check_date, v_check_diff, c.data_read_at, c.last_read_at;
end;
$$;
comment on function core.finance_receivables(text) is
  'Aged AR by customer (T-300): the open own-entity invoices of core.home_finance_detail (same set, same buckets), one row per QuickBooks customer id (50 rows, 25 invoices each, counts returned), a totals figure and the QuickBooks AgedReceivables TOTAL with the difference when a comparable cached report exists. Same gate and states as home_finance_detail. Invoker: RLS applies. T-332: data_read_at is the time of every figure it returns that is processed from QuickBooks (core.home_finance_context: when the data was read; null when not recorded), last_read_at the start of the newest succeeded whole-connection sync.';
revoke all on function core.finance_receivables(text) from public, anon;
grant execute on function core.finance_receivables(text) to authenticated, service_role;

-- ---------------------------------------------------------------- 8. core.finance_weekly (base: 20261206100000_finance_reports_ar_weekly.sql)
drop function if exists core.finance_weekly(text, integer);
create function core.finance_weekly(p_lane text, p_weeks integer default null)
returns table (
  state text,
  as_of timestamptz,
  last_sync_at timestamptz,
  connection_status text,
  business_date date,
  weeks jsonb,
  data_read_at timestamptz,
  last_read_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c record;
  v_today date := (pg_catalog.now() at time zone 'America/New_York')::date;
  v_cur date := (pg_catalog.now() at time zone 'America/New_York')::date - ((pg_catalog.date_part('dow', (pg_catalog.now() at time zone 'America/New_York')::date)::integer + 1) % 7);
  v_state text;
  v_as_of timestamptz;
  v_has_data boolean;
  v_weeks jsonb;
  v_weeks_n integer;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  if p_weeks is not null and (p_weeks < 1 or p_weeks > 13) then
    raise exception 'weeks must be 1 to 13' using errcode = '22023';
  end if;
  v_weeks_n := coalesce(p_weeks, core.finance_report_weeks(p_lane), 4);
  select * into c from core.home_finance_context(p_lane);
  if not coalesce(c.allowed, false) then
    return query select 'no_access'::text, null::timestamptz, null::timestamptz, null::text, v_today, '[]'::jsonb, null::timestamptz, null::timestamptz;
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
    return query select v_state, v_as_of, c.last_sync_at, c.connection_status, v_today, '[]'::jsonb, c.data_read_at, c.last_read_at;
    return;
  end if;

  with wk as (
    select g.n, (v_cur - 7 * g.n) as w_start, (v_cur - 7 * g.n + 6) as w_end, least(v_cur - 7 * g.n + 6, v_today) as w_through
    from generate_series(0, v_weeks_n) g(n)
  ), inv as (
    select w.n, (pg_catalog.count(*))::integer as cnt, coalesce(pg_catalog.sum(i.total), 0)::numeric(18,2) as amt
    from wk w
    join fin.invoices i on i.issue_date between w.w_start and w.w_through
    where i.lane_id = p_lane and i.connection_id = any (c.qbo_connections) and i.entity_code = c.own_entity and not i.voided and not i.deleted
      and i.currency_code = 'USD'
    group by w.n
  ), pay as (
    -- One payment = one (connection, source id); its amount is the sum of its rows.
    select p.n, (pg_catalog.count(*))::integer as cnt, coalesce(pg_catalog.sum(p.amt), 0)::numeric(18,2) as amt
    from (
      select w.n, f.connection_id, f.source_id, pg_catalog.sum(f.amount) as amt
      from wk w
      join fin.payments f on (f.paid_at at time zone 'America/New_York')::date between w.w_start and w.w_through
      where f.lane_id = p_lane and f.connection_id = any (c.qbo_connections) and f.entity_code = c.own_entity and not f.voided and not f.deleted
        and f.currency_code = 'USD'
      group by w.n, f.connection_id, f.source_id
    ) p
    group by p.n
  )
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'start', w.w_start, 'end', w.w_end, 'through', w.w_through, 'is_current', (w.n = 0),
           'invoiced_count', coalesce(i.cnt, 0), 'invoiced_amount', coalesce(i.amt, 0)::numeric(18,2),
           'received_count', coalesce(p.cnt, 0), 'received_amount', coalesce(p.amt, 0)::numeric(18,2))
         order by w.n)
  into v_weeks
  from wk w left join inv i on i.n = w.n left join pay p on p.n = w.n;

  return query select 'ok'::text, v_as_of, c.last_sync_at, c.connection_status, v_today, v_weeks, c.data_read_at, c.last_read_at;
end;
$$;
comment on function core.finance_weekly(text, integer) is
  'Invoices issued (count, sum of total) and customer payments received (count of payments, sum of all their rows) per business week, Saturday to Friday America/New_York (T-301): the current week to date, then p_weeks (1 to 13) completed weeks, newest first. Own entity, current connections, USD, not voided, not deleted. Same gate and states as home_finance_detail. Invoker: RLS applies. T-332: data_read_at is the time of every figure it returns that is processed from QuickBooks (core.home_finance_context: when the data was read; null when not recorded), last_read_at the start of the newest succeeded whole-connection sync.';
revoke all on function core.finance_weekly(text, integer) from public, anon;
grant execute on function core.finance_weekly(text, integer) to authenticated, service_role;

-- ---------------------------------------------------------------- 9. core.finance_cash (base: 20261208100000_finance_cash_report.sql)
drop function if exists core.finance_cash(text, integer);
create function core.finance_cash(p_lane text, p_weeks integer default null)
returns table (
  state text,
  as_of timestamptz,
  last_sync_at timestamptz,
  connection_status text,
  business_date date,
  reason text,
  weeks integer,
  history_enabled boolean,
  columns jsonb,
  accounts jsonb,
  totals jsonb,
  data_read_at timestamptz,
  last_read_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  c record;
  v_today date := (pg_catalog.now() at time zone 'America/New_York')::date;
  v_cur date := core.business_week_start((pg_catalog.now() at time zone 'America/New_York')::date);
  v_hist boolean;
  v_state text;
  v_as_of timestamptz;
  v_has_data boolean;
  v_weeks_n integer;
  v_reason text;
  v_today_as_of timestamptz;
  v_cols jsonb := '[]';
  v_accts jsonb := '[]';
  v_tot jsonb := '[]';
  v_own_n integer;
begin
  if p_lane is null then
    raise exception 'lane is required' using errcode = '22004';
  end if;
  if p_weeks is not null and (p_weeks < 1 or p_weeks > 13) then
    raise exception 'weeks must be 1 to 13' using errcode = '22023';
  end if;
  v_weeks_n := coalesce(p_weeks, core.finance_report_weeks(p_lane), 4);
  -- The weekly history is shown only when the lane's config switches it on (default off); otherwise the Today column only.
  v_hist := core.fin_cash_history_enabled(p_lane);
  select * into c from core.home_finance_context(p_lane);
  if not coalesce(c.allowed, false) then
    return query select 'no_access'::text, null::timestamptz, null::timestamptz, null::text, v_today, null::text, v_weeks_n, false, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, null::timestamptz, null::timestamptz;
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
    return query select v_state, v_as_of, c.last_sync_at, c.connection_status, v_today, null::text, v_weeks_n, false, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, c.data_read_at, c.last_read_at;
    return;
  end if;

  if pg_catalog.jsonb_array_length(c.bank_accounts) = 0 then
    v_reason := 'bank_mapping_missing';
  else
    -- Today: the stored current balance, as of the older of the last sync and the last normalize (as the Overview's Cash by account).
    v_today_as_of := least(coalesce(c.last_sync_at, c.last_normalized_at), coalesce(c.last_normalized_at, c.last_sync_at));
    with cols as (
      -- 0 = today; n = 1..N: the Friday that ends the n-th completed business week (Saturday to Friday).
      select g.n, case when g.n = 0 then v_today else v_cur - 7 * (g.n - 1) - 1 end as d from generate_series(0, case when v_hist then v_weeks_n else 0 end) g(n)
    ), bank as (
      -- Exactly the accounts "Cash by account" lists (core.home_finance): current connections, active, not deleted, mapped to the own entity.
      select a.id, a.source_id as acct_id, a.name as acct_name, a.current_balance as bal, a.entity_code
      from fin.accounts a
      where a.lane_id = p_lane and a.is_bank and a.active and not a.deleted and a.connection_id = any (c.qbo_connections)
    ), mapped as (
      select b.*,
        (select count(distinct m.j ->> 'owner_entity') from pg_catalog.jsonb_array_elements(c.bank_accounts) m(j) where m.j ->> 'qbo_account_id' = b.acct_id) as owners,
        exists (select 1 from pg_catalog.jsonb_array_elements(c.bank_accounts) m(j) where m.j ->> 'qbo_account_id' = b.acct_id and m.j ->> 'owner_entity' = c.own_entity) as own,
        (b.entity_code <> c.own_entity) as elsewhere
      from bank b
    ), own as (
      select m.*, (pg_catalog.row_number() over (order by m.acct_name, m.acct_id))::integer as rn from mapped m where m.own
    ), cell as (
      select o.id, o.rn, k.n, k.d,
             case when k.n = 0 then o.bal
                  else (select b.book_balance from fin.cash_book_balances b
                        where b.lane_id = p_lane and b.account_id = o.id and b.balance_date = k.d and b.connection_id = any (c.qbo_connections)) end as bal
      from own o cross join cols k
    ), chg as (
      select x.*, pg_catalog.lead(x.bal) over (partition by x.id order by x.n) as older from cell x
    ), tot as (
      select x.n, (pg_catalog.count(*))::integer as accounts, (pg_catalog.count(x.bal))::integer as have, pg_catalog.sum(x.bal) as s from cell x group by x.n
    ), tot2 as (
      select t.n, t.accounts, t.have, (case when t.have = t.accounts and t.accounts > 0 then t.s end)::numeric(18,2) as total from tot t
    ), tot3 as (
      select t.*, pg_catalog.lead(t.total) over (order by t.n) as older_total from tot2 t
    )
    select
      (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'kind', case when k.n = 0 then 'today' else 'week_end' end,
          'date', k.d,
          'as_of', case when k.n = 0 then v_today_as_of
                        else (select pg_catalog.min(b.as_of) from fin.cash_book_balances b
                              where b.lane_id = p_lane and b.account_id in (select o.id from own o) and b.balance_date = k.d and b.connection_id = any (c.qbo_connections)) end,
          'read', t.have, 'accounts', t.accounts) order by k.n)
       from cols k join tot3 t on t.n = k.n),
      (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'name', o.acct_name, 'shared', (o.owners > 1 or o.elsewhere),
          'cells', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'book_balance', x.bal::numeric(18,2),
                      'change', (case when x.bal is not null and x.older is not null then x.bal - x.older end)::numeric(18,2)) order by x.n)
                    from chg x where x.id = o.id)) order by o.rn)
       from own o),
      (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'book_balance', t.total,
          'change', (case when t.total is not null and t.older_total is not null then t.total - t.older_total end)::numeric(18,2),
          'missing', t.accounts - t.have) order by t.n)
       from tot3 t),
      (select (pg_catalog.count(*))::integer from own)
    into v_cols, v_accts, v_tot, v_own_n;
    if v_own_n = 0 then
      v_reason := 'no_own_bank_accounts';
      v_cols := '[]'; v_accts := '[]'; v_tot := '[]';
    end if;
  end if;

  return query select 'ok'::text, v_as_of, c.last_sync_at, c.connection_status, v_today, v_reason, v_weeks_n, v_hist,
    coalesce(v_cols, '[]'::jsonb), coalesce(v_accts, '[]'::jsonb), coalesce(v_tot, '[]'::jsonb), c.data_read_at, c.last_read_at;
end;
$$;
comment on function core.finance_cash(text, integer) is
  'Cash report (T-302): the book balance of each own bank account (as Cash by account lists them) today and at the end (Friday, New York) of each of p_weeks (1 to 13) completed business weeks, newest first, each cell with its change from the next older column, per-column as_of, and a total row that is null when any account of the column has no stored balance. Same gate and states as home_finance_detail. Invoker: RLS applies. T-332: data_read_at is the time of every figure it returns that is processed from QuickBooks (core.home_finance_context: when the data was read; null when not recorded), last_read_at the start of the newest succeeded whole-connection sync.';
revoke all on function core.finance_cash(text, integer) from public, anon;
grant execute on function core.finance_cash(text, integer) to authenticated, service_role;
