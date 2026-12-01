-- T-330 item 1 and T-336 (a), database part: core.fin_qbo_normalize ("processing") is made fast, and counts what the connector marked.
-- WHAT WAS SLOW (measured on a synthetic file of production scale, scripts/normalizer-bench): the working tables (pg_temp.q_*) were built
-- without statistics or indexes, so the planner guessed one row for them. The "lines a live document no longer has" UPDATE then ran as a
-- nested loop that scanned every working row once per ledger row (about 300 million row visits, 46 of the 55 seconds of a run that has
-- nothing to change); the payment steps scanned the allocation table once per payment (about 4 seconds). Which plan Postgres chooses
-- depends on the size of the real tables, which is why the run time jumped from 45 to 105 seconds without any code change.
-- WHAT CHANGED (the results are identical; see the equivalence test scripts/normalizer-bench/equivalence.sh and pgTAP 346):
--   1. ANALYZE of the working tables the later statements join (q_eff, q_cust, q_vend, q_pay, q_alloc, q_prow, q_txn, q_bpent), and an
--      index on each join key (plain, not unique: no new error path).
--   2. (T-336 a) a record the connector dropped for a payroll, employee or excluded-person reason (payload ->> 'Excluded') is filed under
--      that reason instead of "deleted"; every later step tests only "why is not null", so no ledger row changes. dead_deleted drops
--      them, dead_payroll / dead_entity gain them, the new key dead_employee counts the third word, and dead_invoices_sensitive (an
--      Invoice with a reason) now counts them. NOT written: the key exclusion_marks (see the notes: it cannot be decided from the data).
-- Signature, grants, security mode, search_path, the advisory lock, the single transaction, the error handling and every other returned
-- count are unchanged. Every UPDATE and DELETE keeps its top-level WHERE (pg-safeupdate).

-- One walk of a payload instead of three. The normalizer asks every live record for its account references, its entity references and
-- whether it names an employee; each of fin.qbo_account_refs, fin.qbo_entity_refs and fin.qbo_is_employee walked the whole payload
-- (jsonb_path_query 'lax $.**') on its own: 3.8 of the 4 seconds of the "effective" step. fin.qbo_scan is now the ONE definition of
-- the three rules (the predicates are word for word those of the three functions of 20261106100000_fin_qbo_normalizer.sql), and the three
-- functions are thin wrappers over it, so they cannot drift apart. pgTAP 346 compares each of them with a copy of its old body on
-- every fixture payload and on adversarial ones.
create function fin.qbo_scan(p jsonb)
returns table (account_refs text[], entity_refs text[], is_employee boolean)
language sql
immutable
parallel safe
set search_path = ''
as $$
  select
    coalesce(array_agg(distinct x.value #>> '{value}')
             filter (where jsonb_typeof(x.value) = 'object' and x.key ~* 'AccountRef$' and jsonb_typeof(x.value -> 'value') = 'string'), '{}'::text[]),
    coalesce(array_agg(distinct x.value #>> '{value}')
             filter (where jsonb_typeof(x.value) = 'object' and x.key in ('EntityRef', 'VendorRef', 'CustomerRef') and jsonb_typeof(x.value -> 'value') = 'string'), '{}'::text[]),
    coalesce(bool_or((x.key in ('type', 'Type') and jsonb_typeof(x.value) = 'string' and lower(x.value #>> '{}') = 'employee')
                     or (length(x.key) >= 8 and x.key ~* '^employee')
                     or (x.key in ('Entity', 'EntityRef') and jsonb_typeof(x.value) = 'object'
                         and jsonb_typeof(coalesce(x.value -> 'type', x.value -> 'Type')) = 'string'
                         and lower(coalesce(x.value -> 'type', x.value -> 'Type') #>> '{}') not in ('customer', 'vendor'))), false)
  from jsonb_path_query(p, 'lax $.**') n
  cross join lateral jsonb_each(case when jsonb_typeof(n) = 'object' then n else '{}'::jsonb end) x
$$;
revoke all on function fin.qbo_scan(jsonb) from public, anon, authenticated;
comment on function fin.qbo_scan(jsonb) is 'T-330: account references, entity references and the employee test of one QuickBooks payload in one walk; the single definition behind fin.qbo_account_refs, fin.qbo_entity_refs and fin.qbo_is_employee.';

create or replace function fin.qbo_account_refs(p jsonb) returns text[]
language sql immutable parallel safe set search_path = '' as $$ select s.account_refs from fin.qbo_scan(p) s $$;
create or replace function fin.qbo_entity_refs(p jsonb) returns text[]
language sql immutable parallel safe set search_path = '' as $$ select s.entity_refs from fin.qbo_scan(p) s $$;
create or replace function fin.qbo_is_employee(p jsonb) returns boolean
language sql immutable parallel safe set search_path = '' as $$ select s.is_employee from fin.qbo_scan(p) s $$;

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
  create index on pg_temp.q_cust (id);
  create index on pg_temp.q_vend (id);
  analyze pg_temp.q_cust;
  analyze pg_temp.q_vend;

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
  create index on pg_temp.q_pay (id);
  analyze pg_temp.q_pay;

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
  create index on pg_temp.q_alloc (pay_id);
  analyze pg_temp.q_alloc;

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
  create index on pg_temp.q_prow (pay_id, alloc_no);
  analyze pg_temp.q_prow;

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
  create index on pg_temp.q_txn (txn_type, source_id, line_no);
  analyze pg_temp.q_txn;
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
  create index on pg_temp.q_bpent (id);
  analyze pg_temp.q_bpent;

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
                                  reallocation_count, reallocations, started_at, finished_at)
  values (p_lane, p_connection_id, v_mode, v_tracking, v_fallback, v_cutoff, v_counts, v_realloc_n, v_realloc, v_started, clock_timestamp());
  return v_counts || jsonb_build_object('class_tracking', v_tracking, 'class_fallback', v_fallback);
  exception when others then
    get stacked diagnostics v_err_table = table_name, v_err_constraint = constraint_name;
    raise exception 'fin.qbo_normalize failed: SQLSTATE %, table %, constraint %, step %', sqlstate, coalesce(nullif(v_err_table, ''), '-'), coalesce(nullif(v_err_constraint, ''), '-'), v_step
      using errcode = sqlstate;
  end;
end;
$$;

comment on function core.fin_qbo_normalize(text, uuid) is
  'Normalizes one QuickBooks connection''s raw.source_records into fin.* (T-056; T-243: stores Account.CurrentBalance; T-242: the error names the step, built keys checked, every UPDATE/DELETE has a WHERE for pg-safeupdate; T-330: its working tables are analyzed and indexed so the plan does not depend on the size of fin.*; T-336 a: a tombstone the connector marked Excluded is counted under its reason). Idempotent, lane-checked, never deletes, tombstones deleted/unseen/excluded records, tags entities from lane_config. Service_role only.';
revoke all on function core.fin_qbo_normalize(text, uuid) from public, anon, authenticated;
grant execute on function core.fin_qbo_normalize(text, uuid) to service_role;

-- ---------------------------------------------------------------- T-336 (a): the gate compares the VALUE of exclusion_marks
-- core.finance_exclusion_marks_ready and core.finance_overview are replaced with exactly one change each (20261210160000 is the source):
--   finance_exclusion_marks_ready: the latest run's counts -> 'exclusion_marks' must be the JSON boolean true (before: the key merely existed);
--   finance_overview: a null answer of the gate reads as "not ready" (before: "when not v_marks", which a null would skip).
create or replace function core.finance_exclusion_marks_ready(p_lane text)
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
          select (r.counts -> 'exclusion_marks') = 'true'::jsonb
          from fin.normalize_runs r
          where r.lane_id = p_lane and r.connection_id = k.id
          order by r.finished_at desc, r.started_at desc limit 1), false));
end;
$$;
comment on function core.finance_exclusion_marks_ready(text) is
  'T-336: true only when the latest normalize run of every current QuickBooks connection carries counts.exclusion_marks as the JSON boolean true (a missing key, false, null, a string or an array is not ready) (the normalizer understands the connector''s exclusion marker, so dropped invoices are counted); false for a caller without the finance view at AAL2. Definer only to read that one fact.';
revoke all on function core.finance_exclusion_marks_ready(text) from public, anon;
grant execute on function core.finance_exclusion_marks_ready(text) to authenticated, service_role;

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
    case when v_ar_reason is null then c.last_normalized_at end,
    v_ar_reason;
end;
$$;
comment on function core.finance_overview(text) is
  'Finance page (T-244): own-entity open AR total (equals the aging bucket sum of home_finance_detail), open unmapped bills, last normalizer run and cached report METADATA (no payload) of the current QuickBooks connections; T-336: QuickBooks'' own A/R account balance, the difference to the invoices total and the processing time of the balance, or the reason they are withheld (not_verified_yet, several_connections, not_one_company, withheld, no_ar_account, unreadable). Invoker: RLS applies.';
revoke all on function core.finance_overview(text) from public, anon;
grant execute on function core.finance_overview(text) to authenticated, service_role;
