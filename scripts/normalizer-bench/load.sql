-- T-330 benchmark dataset: a SYNTHETIC QuickBooks file of production scale and shape, in a lane and connection of its own.
-- Why here (scripts/, not supabase/core/supabase/tests/): the pgTAP runner executes every .sql under tests/, and this must never
-- run in the suite, a seed or a migration. Local database only. Re-runnable: it removes its own lane first (cleanup.sql).
-- Run:  psql "$LOCAL_DB" -v ON_ERROR_STOP=1 -f scripts/normalizer-bench/load.sql      (cleanup.sql removes it again)
-- Names, ids and amounts are invented and round; no real record.
-- Counts (production scale, Dec 1, 2026; deleted in brackets): Account 335 (54), Bill 229 (9), BillPayment 198, Class 13, CompanyInfo 1,
-- Customer 1798, Deposit 1971 (15), Invoice 3112 (1), JournalEntry 679 (78), Payment 3122, Preferences 1, Purchase 6564 (571), Vendor 376.
-- Plus (not in production's list, for the removal paths): marked tombstones (Excluded) and records tied to payroll accounts, an
-- excluded customer, an employee entity and invalid records.
\set ON_ERROR_STOP on
-- GUARD (fails closed): only the LOCAL stack. The local seed has exactly the synthetic users of @example.test; a database that holds no seed user, or any user
-- with another address, is not the local stack (production has real users) and this script stops before changing anything.
do $guard$
begin
  if not exists (select 1 from auth.users where email = 'owner@example.test')
     or exists (select 1 from auth.users where email is distinct from null and email not like '%@example.test') then
    raise exception 'normalizer-bench: this is not the local seeded stack (expects the synthetic @example.test users only): refusing to run';
  end if;
end
$guard$;
\i scripts/normalizer-bench/cleanup.sql

begin;
insert into core.lanes (code, name, data_plane, enabled) values ('BNCH', 'Benchmark lane', 'core', true);
insert into core.connections (id, lane_id, provider, external_account_id, status, features)
values ('00000000-0000-4000-8000-0000000b0001', 'BNCH', 'quickbooks', 'realm-synthetic-bench', 'active', '{"class_tracking": true}');
insert into core.lane_config (lane_id, version, config) values ('BNCH', 1, $cfg$
{"qbo": {"realm_id": "9001", "entity_mapping_mode": "file"},
 "entities": {"own_entity": "BNCH", "by_entity": {"BNCH": {"qbo_class_ids": ["K1","K2","K3"], "qbo_customer_ids": [], "stripe_product_ids": [], "ghl_tags": [], "ghl_products": []},
                                                  "BNC2": {"qbo_class_ids": ["K4","K5"], "qbo_customer_ids": ["C1500"], "stripe_product_ids": [], "ghl_tags": [], "ghl_products": []}},
              "bank_accounts": [{"qbo_account_id": "1", "owner_entity": "BNCH"}, {"qbo_account_id": "2", "owner_entity": "BNCH"}, {"qbo_account_id": "3", "owner_entity": "BNC2"}]},
 "finance": {"payroll": {"account_ids": ["260", "261"], "excluded_entity_ids": ["C1790", "V370"]}}}
$cfg$::jsonb);
-- One succeeded full run long ago: no 'unseen' records until a test moves the cutoff.
insert into core.sync_runs (lane_id, connection_id, kind, trigger, status, started_at, finished_at)
values ('BNCH', '00000000-0000-4000-8000-0000000b0001', 'full', 'schedule', 'succeeded', '2026-01-01T00:00:00Z', '2026-01-01T00:10:00Z');
-- T-332: rows the read-time lookup of core.fin_qbo_normalize must skip (all later than the run above, so a wrong filter would change the stored time):
-- a failed sync, a webhook sync, a reports row and a normalize row (job reports / normalize have kind snapshot).
insert into core.sync_runs (lane_id, connection_id, kind, trigger, status, started_at, finished_at, error)
values ('BNCH', '00000000-0000-4000-8000-0000000b0001', 'incremental', 'schedule', 'failed', '2026-01-02T00:00:00Z', '2026-01-02T00:01:00Z', '{"kind": "transient", "disposition": "retry", "message": "synthetic failure", "http_status": null, "provider_error_code": null, "provider_tid": null, "retry_after_seconds": null, "endpoint": null}');
insert into core.sync_runs (lane_id, connection_id, kind, trigger, status, started_at, finished_at)
values ('BNCH', '00000000-0000-4000-8000-0000000b0001', 'incremental', 'webhook', 'succeeded', '2026-01-03T00:00:00Z', '2026-01-03T00:01:00Z');
insert into core.sync_runs (lane_id, connection_id, job, kind, trigger, status, started_at, finished_at)
values ('BNCH', '00000000-0000-4000-8000-0000000b0001', 'reports', 'snapshot', 'schedule', 'succeeded', '2026-01-04T00:00:00Z', '2026-01-04T00:01:00Z'),
       ('BNCH', '00000000-0000-4000-8000-0000000b0001', 'normalize', 'snapshot', 'schedule', 'succeeded', '2026-01-05T00:00:00Z', '2026-01-05T00:01:00Z');

create function pg_temp.r(p_type text, p_id text, p_payload jsonb, p_deleted boolean default false) returns void language sql as $$
  insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
  values ('BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', p_type, p_id, p_payload, '', timestamptz '2026-11-20T10:00:00Z' + (random() * 0) * interval '1 second', p_deleted, '2026-11-30T10:00:00Z')
$$;
-- Deterministic pseudo-random in [0, n): no setseed dependency.
create function pg_temp.h(i integer, salt integer, n integer) returns integer language sql immutable as $$
  select (abs(('x' || substr(md5(i::text || ':' || salt::text), 1, 7))::bit(28)::integer) % n) $$;
create function pg_temp.d(i integer) returns text language sql immutable as $$
  select to_char(date '2025-01-01' + pg_temp.h(i, 1, 690), 'YYYY-MM-DD') $$;

-- ---- Accounts 335: 1-3 bank, 7 A/R, 8 A/P, 9..260 expense/income/other, 240..259 payroll by subtype or name (some sub-accounts), 260-261 payroll by config id;
--      282..335 removed (54), 262..281 plain.
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Account', i::text,
  case
    when i > 281 then jsonb_build_object('Id', i::text)
    else jsonb_strip_nulls(jsonb_build_object('Id', i::text,
      'Name', case when i between 240 and 249 then 'Payroll Costs ' || i when i between 250 and 259 then 'Child ' || i else 'Account ' || i end,
      'FullyQualifiedName', case when i between 250 and 259 then 'Parent:Child ' || i else 'Account ' || i end,
      'AccountType', case when i <= 3 then 'Bank' when i = 7 then 'Accounts Receivable' when i = 8 then 'Accounts Payable' when i % 3 = 0 then 'Income' when i % 3 = 1 then 'Expense' else 'Other Current Liability' end,
      'AccountSubType', case when i between 230 and 239 then 'PayrollExpenses' when i <= 3 then 'Checking' else 'OtherMiscellaneousServiceCost' end,
      'Active', case when i % 50 = 0 then false else true end,
      'CurrentBalance', case when i <= 7 then (i * 1000)::numeric(18,2) when i % 4 = 0 then (i * 10)::numeric(18,2) end,
      'ParentRef', case when i between 250 and 259 then jsonb_build_object('value', (i - 10)::text) end))
  end,
  '', '2026-11-20T09:00:00Z', i > 281, '2026-11-30T10:00:00Z'
from generate_series(1, 335) i;

-- ---- Classes 13, CompanyInfo, Preferences (not entity types: read by nothing in the normalizer, but present in the table).
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Class', 'K' || i, jsonb_build_object('Id', 'K' || i, 'Name', 'Class ' || i), '', '2026-11-20T09:00:00Z', false, '2026-11-30T10:00:00Z'
from generate_series(1, 13) i;
select pg_temp.r('CompanyInfo', '1', '{"Id": "1", "CompanyName": "Benchmark Co"}');
select pg_temp.r('Preferences', '1', '{"Id": "1", "AccountingInfoPrefs": {"TrackDepartments": false, "ClassTrackingPerTxn": true}}');

-- ---- Customers 1798 (ids C1..C1798; C1790 excluded by config), Vendors 376 (V1..V376; V370 excluded by config).
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Customer', 'C' || i,
       jsonb_build_object('Id', 'C' || i, 'DisplayName', 'Customer ' || i || ' Synthetic', 'Active', true, 'Balance', 0), '', '2026-11-20T09:00:00Z', false, '2026-11-30T10:00:00Z'
from generate_series(1, 1798) i;
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Vendor', 'V' || i,
       jsonb_build_object('Id', 'V' || i, 'DisplayName', 'Vendor ' || i || ' Synthetic', 'Active', true), '', '2026-11-20T09:00:00Z', false, '2026-11-30T10:00:00Z'
from generate_series(1, 376) i;

-- ---- Invoices 3112 (I1..I3112): 1 deleted (I3112); 46 multi-class; 2 on a payroll account; 2 for the excluded customer; 2 invalid; 1 employee.
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Invoice', 'I' || i,
  case when i = 3112 then jsonb_build_object('Id', 'I' || i) else
  jsonb_build_object('Id', 'I' || i, 'SyncToken', '0', 'TxnDate', pg_temp.d(i), 'DueDate', case when i % 97 <> 0 then pg_temp.d(i + 30) end,
    'TotalAmt', (100 * (1 + pg_temp.h(i, 2, 90)))::numeric(18,2), 'Balance', case when i % 3 = 0 then (100 * (1 + pg_temp.h(i, 2, 90)))::numeric(18,2) else 0 end,
    'CurrencyRef', jsonb_build_object('value', 'USD'),
    'CustomerRef', jsonb_build_object('value', case when i in (5, 6) then 'C1790' else 'C' || (1 + pg_temp.h(i, 3, 1789)) end),
    'Line', case when i % 70 = 0 then
        jsonb_build_array(
          jsonb_build_object('Id', '1', 'LineNum', 1, 'Amount', 50, 'DetailType', 'SalesItemLineDetail', 'SalesItemLineDetail', jsonb_build_object('ClassRef', jsonb_build_object('value', 'K1'), 'ItemRef', jsonb_build_object('value', 'item1'))),
          jsonb_build_object('Id', '2', 'LineNum', 2, 'Amount', 50, 'DetailType', 'SalesItemLineDetail', 'SalesItemLineDetail', jsonb_build_object('ClassRef', jsonb_build_object('value', 'K2'), 'ItemRef', jsonb_build_object('value', 'item1'))),
          jsonb_build_object('DetailType', 'SubTotalLineDetail', 'Amount', 100, 'SubTotalLineDetail', '{}'::jsonb))
      else
        jsonb_build_array(
          jsonb_build_object('Id', '1', 'LineNum', 1, 'Amount', 100, 'DetailType', 'SalesItemLineDetail',
            'SalesItemLineDetail', jsonb_strip_nulls(jsonb_build_object('ClassRef', case when i % 5 <> 0 then jsonb_build_object('value', 'K' || (1 + i % 3)) end,
               'ItemRef', jsonb_build_object('value', 'item1'),
               'ItemAccountRef', case when i in (7, 8) then jsonb_build_object('value', '240') when i % 2 = 0 then jsonb_build_object('value', '40') end))))
      end,
    'LinkedTxn', '[]'::jsonb)
    || case when i = 9 then jsonb_build_object('TxnDate', '2026-02-30') else '{}'::jsonb end
    || case when i = 10 then jsonb_build_object('CurrencyRef', jsonb_build_object('value', 'usd')) else '{}'::jsonb end
    || case when i = 11 then jsonb_build_object('SalesRep', jsonb_build_object('type', 'Employee', 'value', 'E1')) else '{}'::jsonb end
    || case when i = 12 then jsonb_build_object('Voided', true) else '{}'::jsonb end
    || case when i = 13 then jsonb_build_object('CurrencyRef', jsonb_build_object('value', 'EUR')) else '{}'::jsonb end
  end, '', '2026-11-20T09:00:00Z', i = 3112, '2026-11-30T10:00:00Z'
from generate_series(1, 3112) i;

-- ---- Bills 229 (B1..B229; 9 deleted B221..B229; B3 on a payroll account).
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Bill', 'B' || i,
  case when i > 220 then jsonb_build_object('Id', 'B' || i) else
  jsonb_build_object('Id', 'B' || i, 'TxnDate', pg_temp.d(i + 5), 'DueDate', pg_temp.d(i + 35), 'TotalAmt', (200 * (1 + pg_temp.h(i, 4, 20)))::numeric(18,2),
    'Balance', case when i % 2 = 0 then (200 * (1 + pg_temp.h(i, 4, 20)))::numeric(18,2) else 0 end,
    'VendorRef', jsonb_build_object('value', 'V' || (1 + pg_temp.h(i, 5, 370))), 'APAccountRef', jsonb_build_object('value', '8'),
    'Line', jsonb_build_array(jsonb_build_object('Id', '1', 'Amount', 200, 'DetailType', 'AccountBasedExpenseLineDetail',
        'AccountBasedExpenseLineDetail', jsonb_build_object('AccountRef', jsonb_build_object('value', case when i = 3 then '240' else (9 + pg_temp.h(i, 6, 200))::text end),
            'ClassRef', jsonb_build_object('value', 'K' || (1 + i % 3))))))
  end, '', '2026-11-20T09:00:00Z', i > 220, '2026-11-30T10:00:00Z'
from generate_series(1, 229) i;

-- ---- BillPayments 198 (BP1..BP198): each pays one bill; BP1 pays a deleted bill (dead through the link).
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'BillPayment', 'BP' || i,
  jsonb_build_object('Id', 'BP' || i, 'TxnDate', pg_temp.d(i + 40), 'TotalAmt', 200, 'PayType', 'Check', 'VendorRef', jsonb_build_object('value', 'V' || (1 + pg_temp.h(i, 5, 370))),
    'CheckPayment', jsonb_build_object('BankAccountRef', jsonb_build_object('value', (1 + i % 3)::text)),
    'Line', jsonb_build_array(jsonb_build_object('Amount', 200, 'LinkedTxn', jsonb_build_array(jsonb_build_object('TxnId', 'B' || case when i = 1 then 225 else i end, 'TxnType', 'Bill'))))),
  '', '2026-11-20T09:00:00Z', false, '2026-11-30T10:00:00Z'
from generate_series(1, 198) i;

-- ---- Payments 3122 (P1..P3122): 1-2 lines each linked to invoices; every 25th unapplied only; P2 links a deleted invoice (dead through the link); P3 an unknown invoice.
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Payment', 'P' || i,
  jsonb_build_object('Id', 'P' || i, 'TxnDate', pg_temp.d(i + 10), 'TotalAmt', (100 * (1 + i % 2))::numeric(18,2),
    'UnappliedAmt', case when i % 25 = 0 then (100 * (1 + i % 2))::numeric(18,2) else 0 end,
    'CustomerRef', jsonb_build_object('value', 'C' || (1 + pg_temp.h(i, 7, 1789))), 'DepositToAccountRef', jsonb_build_object('value', (1 + i % 3)::text),
    'Line', case when i % 25 = 0 then '[]'::jsonb else
      jsonb_build_array(jsonb_build_object('Amount', 100, 'LinkedTxn', jsonb_build_array(jsonb_build_object('TxnId', 'I' || case when i = 2 then 3112 when i = 3 then 9999 else 1 + (i % 3110) end, 'TxnType', 'Invoice')))) ||
      case when i % 2 = 0 then jsonb_build_array(jsonb_build_object('Amount', 100, 'LinkedTxn', jsonb_build_array(jsonb_build_object('TxnId', 'I' || (1 + ((i + 1500) % 3110)), 'TxnType', 'Invoice')))) else '[]'::jsonb end
      end),
  '', '2026-11-20T09:00:00Z', false, '2026-11-30T10:00:00Z'
from generate_series(1, 3122) i;

-- ---- Deposits 1971 (D1..D1971; 15 deleted D1957..D1971): 1-3 lines; every 7th has a linked-payment line (no account detail).
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Deposit', 'D' || i,
  case when i > 1956 then jsonb_build_object('Id', 'D' || i) else
  jsonb_build_object('Id', 'D' || i, 'TxnDate', pg_temp.d(i + 3), 'TotalAmt', (100 * (1 + i % 5))::numeric(18,2),
    'DepositToAccountRef', jsonb_build_object('value', (1 + i % 3)::text),
    'Line', jsonb_build_array(jsonb_build_object('Amount', 100, 'DetailType', 'DepositLineDetail', 'DepositLineDetail', jsonb_build_object('AccountRef', jsonb_build_object('value', (9 + pg_temp.h(i, 8, 200))::text), 'ClassRef', jsonb_build_object('value', 'K' || (1 + i % 5))))) ||
      case when i % 5 = 0 then jsonb_build_array(jsonb_build_object('Amount', 100, 'DetailType', 'DepositLineDetail', 'DepositLineDetail', jsonb_build_object('AccountRef', jsonb_build_object('value', '40')))) else '[]'::jsonb end ||
      case when i % 7 = 0 then jsonb_build_array(jsonb_build_object('Amount', 100, 'LinkedTxn', jsonb_build_array(jsonb_build_object('TxnId', 'P' || i, 'TxnType', 'Payment')))) else '[]'::jsonb end)
    || case when i = 1 then jsonb_build_object('Line', jsonb_build_array(jsonb_build_object('Amount', 100, 'DetailType', 'DepositLineDetail', 'DepositLineDetail', jsonb_build_object('AccountRef', jsonb_build_object('value', '241'))))) else '{}'::jsonb end
  end, '', '2026-11-20T09:00:00Z', i > 1956, '2026-11-30T10:00:00Z'
from generate_series(1, 1971) i;

-- ---- JournalEntries 679 (J1..J679; 78 deleted J602..J679): 2-6 lines, balanced Debit/Credit; J5 touches a payroll account.
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'JournalEntry', 'J' || i,
  case when i > 601 then jsonb_build_object('Id', 'J' || i) else
  jsonb_build_object('Id', 'J' || i, 'TxnDate', pg_temp.d(i + 7), 'TotalAmt', 300,
    'Line', (select jsonb_agg(jsonb_build_object('Id', n::text, 'Amount', 100, 'DetailType', 'JournalEntryLineDetail',
         'JournalEntryLineDetail', jsonb_build_object('PostingType', case when n % 2 = 1 then 'Debit' else 'Credit' end,
            'AccountRef', jsonb_build_object('value', case when i = 5 and n = 1 then '241' when n % 5 = 0 then '9999' else (9 + pg_temp.h(i * 10 + n, 9, 200))::text end),
            'ClassRef', jsonb_build_object('value', 'K' || (1 + n % 4)))) order by n)
       from generate_series(1, 2 + 2 * (i % 3)) n))
  end, '', '2026-11-20T09:00:00Z', i > 601, '2026-11-30T10:00:00Z'
from generate_series(1, 679) i;

-- ---- Purchases 6564 (U1..U6564; 571 deleted U5994..U6564): 1-3 account-based lines; every 9th has an item-based line (no account); every 40th a credit;
--      U1 payroll account; U2 an employee entity; U3 the excluded vendor; EntityRef a customer every 11th.
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
select 'BNCH', '00000000-0000-4000-8000-0000000b0001', 'quickbooks', 'Purchase', 'U' || i,
  case when i > 5993 then jsonb_build_object('Id', 'U' || i) else
  jsonb_build_object('Id', 'U' || i, 'TxnDate', pg_temp.d(i + 11), 'TotalAmt', (50 * (1 + pg_temp.h(i, 10, 30)))::numeric(18,2), 'PaymentType', 'Check',
    'AccountRef', jsonb_build_object('value', (1 + i % 3)::text), 'Credit', i % 40 = 0,
    'EntityRef', case when i = 2 then jsonb_build_object('value', 'E1', 'type', 'Employee') when i = 3 then jsonb_build_object('value', 'V370', 'type', 'Vendor')
                      when i % 11 = 0 then jsonb_build_object('value', 'C' || (1 + pg_temp.h(i, 11, 1789)), 'type', 'Customer') else jsonb_build_object('value', 'V' || (1 + pg_temp.h(i, 11, 370)), 'type', 'Vendor') end,
    'Line', jsonb_build_array(jsonb_build_object('Id', '1', 'Amount', 50, 'DetailType', 'AccountBasedExpenseLineDetail',
        'AccountBasedExpenseLineDetail', jsonb_build_object('AccountRef', jsonb_build_object('value', case when i = 1 then '240' else (9 + pg_temp.h(i, 12, 200))::text end),
            'ClassRef', jsonb_build_object('value', 'K' || (1 + i % 6))))) ||
      case when i % 9 = 0 then jsonb_build_array(jsonb_build_object('Id', '2', 'Amount', 50, 'DetailType', 'ItemBasedExpenseLineDetail', 'ItemBasedExpenseLineDetail', jsonb_build_object('ItemRef', jsonb_build_object('value', 'item2')))) else '[]'::jsonb end ||
      case when i % 4 = 0 then jsonb_build_array(jsonb_build_object('Id', '3', 'Amount', 50, 'DetailType', 'AccountBasedExpenseLineDetail', 'AccountBasedExpenseLineDetail', jsonb_build_object('AccountRef', jsonb_build_object('value', (9 + pg_temp.h(i, 13, 200))::text)))) else '[]'::jsonb end)
  end, '', '2026-11-20T09:00:00Z', i > 5993, '2026-11-30T10:00:00Z'
from generate_series(1, 6564) i;

-- ---- Marked tombstones (what the connector writes since T-336 (a): Id and one reason word): an Invoice twice, a Bill, a Purchase, a Customer.
select pg_temp.r('Invoice', 'IX1', '{"Id": "IX1", "Excluded": "payroll"}', true);
select pg_temp.r('Invoice', 'IX2', '{"Id": "IX2", "Excluded": "employee"}', true);
select pg_temp.r('Invoice', 'IX3', '{"Id": "IX3", "Excluded": "entity"}', true);
select pg_temp.r('Bill', 'BX1', '{"Id": "BX1", "Excluded": "payroll"}', true);
select pg_temp.r('Purchase', 'UX1', '{"Id": "UX1", "Excluded": "employee"}', true);
select pg_temp.r('Customer', 'CX1', '{"Id": "CX1", "Excluded": "entity"}', true);
commit;
analyze raw.source_records;
select object_type, count(*) as n, count(*) filter (where deleted) as removed, round(avg(octet_length(payload::text))) as avg_bytes
from raw.source_records where lane_id = 'BNCH' group by 1 order by 1;
