-- T-330 item 1 and T-336 (a), database part; re-based by T-332: core.fin_qbo_normalize is fast, counts what the connector marked, and (T-332) stores when the data was read.
-- THIS FILE HAS TWO KINDS OF SECTIONS. Cut along the markers "ONE-TIME PROOF" / "PERMANENT".
--   ONE-TIME PROOF (section 1b): old-versus-new equivalence. The REFERENCE ("old") is now the body of migration 20261211110000_fin_normalize_fast_followup.sql (the T-330
--     function, the last one before T-332; helpers/normalizer_equivalence.psql holds it as git text). T-332 changes the function on purpose by ONE stored column
--     (fin.normalize_runs.data_read_at): every other table and every returned count must be IDENTICAL in all eight states, and the read time of each state is asserted
--     against a value written in this test. The five dead_* keys that T-336 (a) moved are compared like every other key: both bodies count marked tombstones the same way.
--     The NEXT intended change to the function re-bases the reference (paste the then-current body into the helper) or removes this section.
--   Section 1a (the three helpers against their old bodies) is gone: it proved T-330's helper change, T-332 does not touch fin.qbo_scan, and a re-based 1a would compare
--     the helpers with themselves. Their grants stay asserted in section 4.
--   PERMANENT (keep): 1c the harness's own mutation test (its MECHANISM stays: build a changed copy of the function in pg_temp, run the comparison, assert a
--     difference; it is pointed at the CURRENT body, whatever it is), 2 the counts of marked tombstones, 3 the gate (value check), 4 the run as the API role, grants, refusals,
--     lane isolation, safeupdate scan (315). exclusion_marks is NOT written (not decidable from the data); when it is, update section 2's "not written" assertion.
--     The read time itself is tested in 347_fin_data_read_at.test.sql.
begin;
select plan(74);
\ir helpers/lane_rls.psql
\ir helpers/normalizer_equivalence.psql

update core.lanes set enabled = true where code = 'APK';
delete from core.memberships where lane_id = 'APK' and user_id = pg_temp.uid('owner@example.test');
insert into core.memberships (user_id, lane_id, role) values (pg_temp.uid('outsider@example.test'), 'APK', 'owner');

create function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlstate; end $$;
create function pg_temp.raw(p_type text, p_id text, p_payload jsonb, p_deleted boolean default false,
                            p_synced timestamptz default '2026-11-06T10:00:00Z',
                            p_conn uuid default '00000000-0000-4000-8000-000000004601', p_lane text default 'PKG') returns void
language sql as $$
  insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
  values (p_lane, p_conn, 'quickbooks', p_type, p_id, p_payload, '', '2026-11-06T09:00:00Z', p_deleted, p_synced)
  on conflict (connection_id, object_type, external_id) do update
    set payload = excluded.payload, deleted = excluded.deleted, synced_at = excluded.synced_at
$$;
-- A new lane_config version for PKG (the next one, whatever the local database holds): mapping mode, own entity, class ids, payroll ids.
create function pg_temp.cfg(p_mode text, p_payroll jsonb) returns void language sql as $$
  insert into core.lane_config (lane_id, version, config)
  select 'PKG', (select max(version) from core.lane_config where lane_id = 'PKG') + 1,
         jsonb_set(jsonb_set(jsonb_set(jsonb_set(c.config, '{qbo,entity_mapping_mode}', to_jsonb(p_mode)), '{entities,own_entity}', '"PKG"'),
                   '{entities,by_entity,PKG,qbo_class_ids}', '["class-a"]'),
                   '{finance}', jsonb_build_object('payroll', jsonb_build_object('account_ids', p_payroll, 'excluded_entity_ids', '["777"]'::jsonb)))
  from core.lane_config_current c where c.lane_id = 'PKG' $$;
create table pg_temp.results (n serial, label text, same boolean, differences jsonb, old_counts jsonb, new_counts jsonb, read_in_compare timestamptz, read_stored timestamptz);
-- Compare OLD and NEW from the committed state, then advance by running the NEW function for real.
create function pg_temp.step(p_label text) returns void language plpgsql as $$
declare v jsonb;
begin
  v := pg_temp.nz_compare('PKG', '00000000-0000-4000-8000-000000004601');
  perform core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004601');
  insert into results (label, same, differences, old_counts, new_counts, read_in_compare, read_stored)
  values (p_label, (v ->> 'same')::boolean, v -> 'differences', v -> 'old_counts', v -> 'new_counts', (v ->> 'new_data_read_at')::timestamptz,
          (select r.data_read_at from fin.normalize_runs r where r.connection_id = '00000000-0000-4000-8000-000000004601' order by r.finished_at desc, r.created_at desc limit 1));
end $$;

-- A sync run of the connection (T-332): started_at fixed in the past; finished 3 minutes later unless it is running.
create function pg_temp.sync(p_started text, p_status text default 'succeeded', p_trigger text default 'schedule', p_kind text default 'incremental', p_job text default 'sync',
                             p_conn uuid default '00000000-0000-4000-8000-000000004601', p_lane text default 'PKG') returns void language sql as $$
  insert into core.sync_runs (lane_id, connection_id, job, kind, trigger, status, started_at, finished_at, error)
  values (p_lane, p_conn, p_job, p_kind, p_trigger, p_status, p_started::timestamptz, case when p_status = 'running' then null else p_started::timestamptz + interval '3 minutes' end,
          case when p_status = 'failed' then '{"kind": "transient", "disposition": "retry", "message": "synthetic failure", "http_status": null, "provider_error_code": null, "provider_tid": null, "retry_after_seconds": null, "endpoint": null}'::jsonb end)
$$;

-- ---------------------------------------------------------------- connections
insert into core.connections (id, lane_id, provider, external_account_id, status, features) values
  ('00000000-0000-4000-8000-000000004601', 'PKG', 'quickbooks', 'realm-synthetic-46a', 'active', '{"class_tracking": true}'),
  ('00000000-0000-4000-8000-000000004602', 'APK', 'quickbooks', 'realm-synthetic-46b', 'active', '{"class_tracking": true}');
select pg_temp.cfg('file', '["900"]'::jsonb);
insert into core.lane_config (lane_id, version, config)
select 'APK', c.version + 1, '{"qbo": {"realm_id": "1002", "entity_mapping_mode": "file"}, "entities": {"own_entity": "APK", "by_entity": {"APK": {"qbo_class_ids": [], "qbo_customer_ids": [], "stripe_product_ids": [], "ghl_tags": [], "ghl_products": []}}}}'
from core.lane_config_current c where c.lane_id = 'APK';

-- ---------------------------------------------------------------- the fixture (synthetic, round amounts)
select pg_temp.raw('Account', '10', '{"Id": "10", "Name": "Operating Checking", "AccountType": "Bank", "AccountSubType": "Checking", "CurrentBalance": 100}');
select pg_temp.raw('Account', '20', '{"Id": "20", "Name": "Office Supplies", "AccountType": "Expense"}');
select pg_temp.raw('Account', '30', '{"Id": "30", "Name": "Accounts Payable (A/P)", "AccountType": "Accounts Payable"}');
select pg_temp.raw('Account', '40', '{"Id": "40", "Name": "Sales", "AccountType": "Income"}');
select pg_temp.raw('Account', '900', '{"Id": "900", "Name": "Staff Costs", "AccountType": "Expense"}');
select pg_temp.raw('Account', '910', '{"Id": "910", "Name": "Payroll Clearing Acct", "AccountType": "Other Current Liability"}');
select pg_temp.raw('Account', '911', '{"Id": "911", "Name": "Clearing Child", "AccountType": "Other Current Liability", "ParentRef": {"value": "910"}}');
select pg_temp.raw('Account', '50', '{"Id": "50", "Name": "Taxes X", "AccountType": "Expense", "AccountSubType": "PayrollTaxExpenses"}');
select pg_temp.raw('Account', '99', '{"Id": "99"}', true);
select pg_temp.raw('Customer', 'cust-pkg', '{"Id": "cust-pkg", "DisplayName": "Acme Synthetic"}');
select pg_temp.raw('Customer', '777', '{"Id": "777", "DisplayName": "Contractor Person"}');
select pg_temp.raw('Vendor', 'v1', '{"Id": "v1", "DisplayName": "Vendor One"}');
select pg_temp.raw('Vendor', '777', '{"Id": "777", "DisplayName": "Contractor Person"}');
select pg_temp.raw('Invoice', 'I1', '{"Id": "I1", "TxnDate": "2026-10-01", "DueDate": "2026-10-31", "TotalAmt": 1000, "Balance": 400.5, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 500, "SalesItemLineDetail": {"ClassRef": {"value": "class-a"}}}, {"Amount": 500, "SalesItemLineDetail": {"ClassRef": {"value": "class-b"}}}]}');
select pg_temp.raw('Invoice', 'I2', '{"Id": "I2", "TxnDate": "2026-10-02", "TotalAmt": 200, "Balance": 0, "CustomerRef": {"value": "cust-pkg"}, "ClassRef": {"value": "class-a"}}');
select pg_temp.raw('Invoice', 'I3', '{"Id": "I3", "TxnDate": "2026-10-03", "TotalAmt": 300, "Balance": 300, "Voided": true, "CustomerRef": {"value": "cust-pkg"}}');
select pg_temp.raw('Invoice', 'I-pay', '{"Id": "I-pay", "TxnDate": "2026-10-11", "TotalAmt": 11, "Balance": 11, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 11, "SalesItemLineDetail": {"ItemAccountRef": {"value": "900"}}}]}');
select pg_temp.raw('Invoice', 'I-ent', '{"Id": "I-ent", "TxnDate": "2026-10-11", "TotalAmt": 12, "Balance": 12, "CustomerRef": {"value": "777"}}');
select pg_temp.raw('Invoice', 'I-bad', '{"Id": "I-bad", "TxnDate": "2026-02-30", "TotalAmt": 13, "Balance": 13, "CustomerRef": {"value": "cust-pkg"}}');
select pg_temp.raw('Invoice', 'I-del', '{"Id": "I-del"}', true);
select pg_temp.raw('Invoice', 'I-mk-pay', '{"Id": "I-mk-pay", "Excluded": "payroll"}', true);
select pg_temp.raw('Invoice', 'I-mk-emp', '{"Id": "I-mk-emp", "Excluded": "employee"}', true);
select pg_temp.raw('Invoice', 'I-mk-ent', '{"Id": "I-mk-ent", "Excluded": "entity"}', true);
select pg_temp.raw('Invoice', 'I-mk-bogus', '{"Id": "I-mk-bogus", "Excluded": "something"}', true);
select pg_temp.raw('Invoice', 'I-live-x', '{"Id": "I-live-x", "Excluded": "payroll", "TxnDate": "2026-10-04", "TotalAmt": 14, "Balance": 14, "CustomerRef": {"value": "cust-pkg"}}');
select pg_temp.raw('Bill', 'B1', '{"Id": "B1", "TxnDate": "2026-10-05", "DueDate": "2026-11-10", "TotalAmt": 250, "Balance": 250, "VendorRef": {"value": "v1"}, "APAccountRef": {"value": "30"}, "Line": [{"Amount": 250, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}, "ClassRef": {"value": "class-a"}}}]}');
select pg_temp.raw('Bill', 'B-pay', '{"Id": "B-pay", "TxnDate": "2026-10-09", "TotalAmt": 500, "Balance": 500, "VendorRef": {"value": "v1"}, "APAccountRef": {"value": "30"}, "Line": [{"Amount": 500, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "900"}}}]}');
select pg_temp.raw('Bill', 'B-del', '{"Id": "B-del"}', true);
select pg_temp.raw('Bill', 'B-mk', '{"Id": "B-mk", "Excluded": "payroll"}', true);
select pg_temp.raw('Payment', 'P1', '{"Id": "P1", "TxnDate": "2026-10-10", "TotalAmt": 600, "UnappliedAmt": 0, "CustomerRef": {"value": "cust-pkg"}, "DepositToAccountRef": {"value": "10"}, "Line": [{"Amount": 400, "LinkedTxn": [{"TxnId": "I1", "TxnType": "Invoice"}]}, {"Amount": 200, "LinkedTxn": [{"TxnId": "I2", "TxnType": "Invoice"}]}]}');
select pg_temp.raw('Payment', 'P2', '{"Id": "P2", "TxnDate": "2026-10-11", "TotalAmt": 50, "UnappliedAmt": 50, "CustomerRef": {"value": "cust-pkg"}}');
select pg_temp.raw('Payment', 'P3', '{"Id": "P3", "TxnDate": "2026-10-12", "TotalAmt": 30, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 30, "LinkedTxn": [{"TxnId": "I-del", "TxnType": "Invoice"}]}]}');
select pg_temp.raw('Payment', 'P4', '{"Id": "P4", "TxnDate": "2026-10-13", "TotalAmt": 20, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 20, "LinkedTxn": [{"TxnId": "I-later", "TxnType": "Invoice"}]}]}');
select pg_temp.raw('Payment', 'P5', '{"Id": "P5", "TxnDate": "2026-10-14", "TotalAmt": 70, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 70, "LinkedTxn": [{"TxnId": "I-mk-pay", "TxnType": "Invoice"}]}]}');
select pg_temp.raw('Payment', 'P6', '{"Id": "P6", "TxnDate": "2026-10-15", "TotalAmt": 80, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 80, "LinkedTxn": [{"TxnId": "I3", "TxnType": "Invoice"}]}]}');
select pg_temp.raw('BillPayment', 'BP1', '{"Id": "BP1", "TxnDate": "2026-10-20", "TotalAmt": 250, "VendorRef": {"value": "v1"}, "CheckPayment": {"BankAccountRef": {"value": "10"}}, "Line": [{"Amount": 250, "LinkedTxn": [{"TxnId": "B1", "TxnType": "Bill"}]}]}');
select pg_temp.raw('BillPayment', 'BP2', '{"Id": "BP2", "TxnDate": "2026-10-21", "TotalAmt": 500, "VendorRef": {"value": "v1"}, "CheckPayment": {"BankAccountRef": {"value": "10"}}, "Line": [{"Amount": 500, "LinkedTxn": [{"TxnId": "B-del", "TxnType": "Bill"}]}]}');
select pg_temp.raw('Purchase', 'PU1', '{"Id": "PU1", "TxnDate": "2026-10-22", "TotalAmt": 50, "AccountRef": {"value": "10"}, "EntityRef": {"value": "v1", "type": "Vendor"}, "Line": [{"Id": "1", "Amount": 30, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}, "ClassRef": {"value": "class-a"}}}, {"Id": "2", "Amount": 20, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}}}]}');
select pg_temp.raw('Purchase', 'PU-cr', '{"Id": "PU-cr", "TxnDate": "2026-10-27", "TotalAmt": 40, "Credit": true, "AccountRef": {"value": "10"}, "Line": [{"Id": "1", "Amount": 40, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}}}]}');
select pg_temp.raw('Purchase', 'PU-item', '{"Id": "PU-item", "TxnDate": "2026-10-28", "TotalAmt": 15, "AccountRef": {"value": "10"}, "Line": [{"Id": "1", "Amount": 15, "ItemBasedExpenseLineDetail": {"ItemRef": {"value": "item1"}}}]}');
select pg_temp.raw('Purchase', 'PU-emp', '{"Id": "PU-emp", "TxnDate": "2026-10-27", "TotalAmt": 33, "AccountRef": {"value": "10"}, "EntityRef": {"value": "88", "type": "Employee"}, "Line": [{"Id": "1", "Amount": 33, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}}}]}');
select pg_temp.raw('Purchase', 'PU-mk', '{"Id": "PU-mk", "Excluded": "employee"}', true);
select pg_temp.raw('Deposit', 'D1', '{"Id": "D1", "TxnDate": "2026-10-24", "TotalAmt": 100, "DepositToAccountRef": {"value": "10"}, "Line": [{"Id": "1", "Amount": 100, "DepositLineDetail": {"AccountRef": {"value": "40"}, "ClassRef": {"value": "class-a"}}}, {"Id": "2", "Amount": 5, "LinkedTxn": [{"TxnId": "P1", "TxnType": "Payment"}]}]}');
select pg_temp.raw('JournalEntry', 'J1', '{"Id": "J1", "TxnDate": "2026-10-25", "TotalAmt": 75, "Line": [{"Id": "0", "Amount": 75, "JournalEntryLineDetail": {"PostingType": "Debit", "AccountRef": {"value": "20"}, "ClassRef": {"value": "class-a"}}}, {"Id": "1", "Amount": 75, "JournalEntryLineDetail": {"PostingType": "Credit", "AccountRef": {"value": "10"}}}]}');
select pg_temp.raw('JournalEntry', 'J-pay', '{"Id": "J-pay", "TxnDate": "2026-10-26", "TotalAmt": 9, "Line": [{"Id": "0", "Amount": 9, "JournalEntryLineDetail": {"PostingType": "Debit", "AccountRef": {"value": "910"}}}, {"Id": "1", "Amount": 9, "JournalEntryLineDetail": {"PostingType": "Credit", "AccountRef": {"value": "10"}}}]}');
select pg_temp.raw('Invoice', 'I-eur', '{"Id": "I-eur", "TxnDate": "2026-10-06", "TotalAmt": 15, "Balance": 15, "CurrencyRef": {"value": "EUR"}, "CustomerRef": {"value": "cust-pkg"}}');
select pg_temp.raw('Invoice', 'I-lc', '{"Id": "I-lc", "TxnDate": "2026-10-06", "TotalAmt": 16, "Balance": 16, "CurrencyRef": {"value": "usd"}, "CustomerRef": {"value": "cust-pkg"}}');
select pg_temp.raw('Payment', 'P-eur', '{"Id": "P-eur", "TxnDate": "2026-10-16", "TotalAmt": 15, "CurrencyRef": {"value": "EUR"}, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 15, "LinkedTxn": [{"TxnId": "I-eur", "TxnType": "Invoice"}]}]}');
select pg_temp.raw('Purchase', 'PU-eur', '{"Id": "PU-eur", "TxnDate": "2026-10-29", "TotalAmt": 10, "CurrencyRef": {"value": "EUR"}, "AccountRef": {"value": "10"}, "Line": [{"Id": "1", "Amount": 10, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}}}]}');
select pg_temp.raw('Invoice', 'X1', '{"Id": "X1", "TxnDate": "2026-10-01", "TotalAmt": 1, "Balance": 1}', false, '2026-11-06T10:00:00Z', '00000000-0000-4000-8000-000000004602', 'APK');

-- ================================================================ ONE-TIME PROOF 1b: old (the body of 20261211110000) versus new over eight states
-- ---------------------------------------------------------------- equivalence over eight states
select pg_temp.step('E0 first run');
-- T-332: the sync rows of the fixture. E0 ran with none (read time null). Before E1: one succeeded scheduled sync at 08:00, and rows the lookup must skip (a failed, a webhook, a
-- reports, a normalize and a cancelled run, all LATER), and a succeeded sync of the other lane's connection (later still).
select pg_temp.sync('2026-11-06T08:00:00Z');
select pg_temp.sync('2026-11-06T09:00:00Z', 'failed');
select pg_temp.sync('2026-11-06T10:00:00Z', 'succeeded', 'webhook');
select pg_temp.sync('2026-11-06T11:00:00Z', 'succeeded', 'schedule', 'snapshot', 'reports');
select pg_temp.sync('2026-11-06T11:30:00Z', 'succeeded', 'schedule', 'snapshot', 'normalize');
select pg_temp.sync('2026-11-06T12:00:00Z', 'cancelled');
select pg_temp.sync('2026-11-20T08:00:00Z', 'succeeded', 'schedule', 'incremental', 'sync', '00000000-0000-4000-8000-000000004602', 'APK');
select pg_temp.step('E1 second run, nothing to change');
-- records edited and added (and a newer manual sync that succeeded)
select pg_temp.sync('2026-11-07T08:00:00Z', 'succeeded', 'manual');
update raw.source_records set payload = jsonb_set(payload, '{TotalAmt}', '1111') where external_id = 'I2' and object_type = 'Invoice' and connection_id = '00000000-0000-4000-8000-000000004601';
update raw.source_records set payload = jsonb_set(payload, '{Line,0,LinkedTxn,0,TxnId}', '"I2"') where external_id = 'P1' and connection_id = '00000000-0000-4000-8000-000000004601';
update raw.source_records set payload = jsonb_set(payload, '{Line}', '[]') where external_id = 'PU1' and connection_id = '00000000-0000-4000-8000-000000004601';
update raw.source_records set payload = jsonb_set(payload, '{Name}', '"Renamed Synthetic"') where external_id = '20' and object_type = 'Account' and connection_id = '00000000-0000-4000-8000-000000004601';
select pg_temp.raw('Invoice', 'I-new', '{"Id": "I-new", "TxnDate": "2026-11-01", "TotalAmt": 77, "Balance": 77, "CustomerRef": {"value": "cust-pkg"}}');
select pg_temp.raw('Payment', 'P-new', '{"Id": "P-new", "TxnDate": "2026-11-02", "TotalAmt": 77, "CustomerRef": {"value": "cust-pkg"}, "Line": [{"Amount": 77, "LinkedTxn": [{"TxnId": "I-new", "TxnType": "Invoice"}]}]}');
select pg_temp.step('E2 records edited and added');
-- removed (plain), removed with a mark, a live invoice becomes a marked tombstone
select pg_temp.raw('Invoice', 'I2', '{"Id": "I2", "Excluded": "payroll"}', true);
select pg_temp.raw('Bill', 'B1', '{"Id": "B1"}', true);
select pg_temp.raw('Purchase', 'PU-cr', '{"Id": "PU-cr", "Excluded": "entity"}', true);
select pg_temp.step('E3 removed, marked, a live invoice becomes a marked tombstone');
-- a payroll account reclassified through config: account 20 becomes payroll (and a newer sync is still running: not counted)
select pg_temp.sync('2026-11-08T08:00:00Z', 'running');
select pg_temp.cfg('file', '["900", "20"]'::jsonb);
select pg_temp.step('E4 payroll account reclassified');
-- a full reload: only the records read again after the cutoff stay seen
update raw.source_records set synced_at = '2026-11-30T12:00:00Z' where connection_id = '00000000-0000-4000-8000-000000004601' and external_id not in ('I1', 'P1');
insert into core.sync_runs (lane_id, connection_id, kind, trigger, status, started_at, finished_at)
values ('PKG', '00000000-0000-4000-8000-000000004601', 'full', 'manual', 'succeeded', '2026-11-30T10:30:00Z', '2026-11-30T11:00:00Z');
select pg_temp.step('E5 full-reload cutoff, I1 and P1 unseen');
select pg_temp.sync('2026-11-30T12:00:00Z', 'failed');
select pg_temp.cfg('file_class', '["900", "20"]'::jsonb);
select pg_temp.step('E6 mapping mode file_class, class tracking on');
update core.connections set features = '{"class_tracking": false}' where id = '00000000-0000-4000-8000-000000004601';
select pg_temp.sync('2026-11-30T13:00:00Z', 'succeeded', 'webhook');
select pg_temp.sync('2026-11-30T14:00:00Z', 'succeeded', 'schedule', 'snapshot', 'reports');
select pg_temp.step('E7 file_class, class tracking off');

select is((select count(*)::int from pg_temp.results), 8, 'eight states were compared');
select is((select jsonb_agg(label) from pg_temp.results where not same), null, 'equivalence: no state differs (rows of the six tables and every returned count equal, the dead_* keys included; only data_read_at is new)');
select is((select differences from pg_temp.results where label like 'E0%'), '[]'::jsonb, 'equivalence E0 (first run, empty fin.*): no difference');
select is((select differences from pg_temp.results where label like 'E1%'), '[]'::jsonb, 'equivalence E1 (nothing to change): no difference');
select is((select differences from pg_temp.results where label like 'E2%'), '[]'::jsonb, 'equivalence E2 (edited and added): no difference');
select is((select differences from pg_temp.results where label like 'E3%'), '[]'::jsonb, 'equivalence E3 (removed and marked): no difference');
select is((select differences from pg_temp.results where label like 'E4%'), '[]'::jsonb, 'equivalence E4 (payroll account reclassified): no difference');
select is((select differences from pg_temp.results where label like 'E5%'), '[]'::jsonb, 'equivalence E5 (full-reload cutoff): no difference');
select is((select differences from pg_temp.results where label like 'E6%'), '[]'::jsonb, 'equivalence E6 (file_class, tracking on): no difference');
select is((select differences from pg_temp.results where label like 'E7%'), '[]'::jsonb, 'equivalence E7 (file_class, tracking off): no difference');
-- The read time of each state, against values WRITTEN HERE (not computed by the function under test).
select is((select jsonb_agg(coalesce(to_char(read_stored at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI'), 'null') order by n) from pg_temp.results),
          '["null", "2026-11-06T08:00", "2026-11-07T08:00", "2026-11-07T08:00", "2026-11-07T08:00", "2026-11-30T10:30", "2026-11-30T10:30", "2026-11-30T10:30"]'::jsonb,
          'read time per state: E0 none (null), E1 the 08:00 sync (later failed, webhook, reports, normalize and cancelled rows and the other lane skipped), E2 the newer manual sync, E3 and E4 carried (a running sync is not counted), E5 the full reload, E6 and E7 carried (a failed sync, a webhook and a reports run are not counted)');
select is((select count(*)::int from pg_temp.results where read_in_compare is distinct from read_stored), 0, 'read time: the run the harness compared stored the same time as the real run of the same state');
-- The comparison compared something: each state wrote rows, and the later states changed things.
select ok((select (new_counts -> 'invoices' ->> 'inserted')::int > 0 and (new_counts -> 'payments' ->> 'inserted')::int > 3 and (new_counts -> 'transactions' ->> 'inserted')::int > 10 and (new_counts -> 'accounts' ->> 'inserted')::int >= 4 and (new_counts -> 'bills' ->> 'inserted')::int > 0
                  from pg_temp.results where label like 'E0%'), 'control E0: the first run inserted invoices, bills, accounts, payments and transactions');
select ok((select (new_counts -> 'invoices' ->> 'inserted')::int + (new_counts -> 'invoices' ->> 'updated')::int + (new_counts -> 'transactions' ->> 'inserted')::int + (new_counts -> 'transactions' ->> 'updated')::int + (new_counts -> 'payments' ->> 'updated')::int = 0
                  from pg_temp.results where label like 'E1%'), 'control E1: the second run had nothing to change');
select ok((select (new_counts -> 'invoices' ->> 'updated')::int >= 1 and (new_counts -> 'transactions' ->> 'stale_lines')::int >= 1 and (new_counts -> 'payments' ->> 'reallocated')::int >= 1
                  from pg_temp.results where label like 'E2%'), 'control E2: an invoice updated, a stale line, a reallocation');
select ok((select (new_counts -> 'invoices' ->> 'tombstoned')::int >= 1 and (new_counts -> 'bills' ->> 'tombstoned')::int >= 1 and (new_counts -> 'transactions' ->> 'tombstoned')::int >= 1
                  from pg_temp.results where label like 'E3%'), 'control E3: an invoice, a bill and ledger lines were tombstoned');
select ok((select (new_counts ->> 'dead_unseen')::int >= 2 from pg_temp.results where label like 'E5%'), 'control E5: records are unseen after the cutoff');
select ok((select (new_counts ->> 'class_fallback')::boolean is not true and (old_counts ->> 'class_fallback_rows')::int = 0 from pg_temp.results where label like 'E6%')
          and (select (new_counts ->> 'class_fallback')::boolean from pg_temp.results where label like 'E7%'), 'control E6/E7: class fallback only without class tracking');
select ok((select (new_counts ->> 'non_usd_invoices')::int = 1 and (new_counts ->> 'non_usd_payments')::int = 1 and (new_counts ->> 'non_usd_transactions')::int >= 1 and (new_counts -> 'invoices' ->> 'invalid')::int = 2
                  and (old_counts ->> 'non_usd_invoices') = (new_counts ->> 'non_usd_invoices') and (old_counts ->> 'non_usd_payments') = (new_counts ->> 'non_usd_payments') and (old_counts ->> 'non_usd_transactions') = (new_counts ->> 'non_usd_transactions')
                  from pg_temp.results where label like 'E0%'),
          'control E0: the EUR invoice, payment and purchase are counted as non-dollar (1, 1, at least 1) and the lower-case currency and the bad date are the 2 invalid invoices; old and new agree on real values');
-- the digest itself sees a one-row difference (negative control of the harness)
create function pg_temp.digest_control() returns boolean language plpgsql as $$
declare d1 jsonb; d2 jsonb;
begin
  begin
    d1 := pg_temp.nz_digest('00000000-0000-4000-8000-000000004601');
    update fin.transactions set amount = amount + 1 where connection_id = '00000000-0000-4000-8000-000000004601' and source_id = 'J1' and line_no = 1;
    d2 := pg_temp.nz_digest('00000000-0000-4000-8000-000000004601');
    raise exception 'back' using errcode = 'P0099';
  exception when sqlstate 'P0099' then null;
  end;
  return d1 is distinct from d2 and d1 -> 'invoices' = d2 -> 'invoices' and d1 -> 'transactions' is distinct from d2 -> 'transactions';
end $$;
select ok(pg_temp.digest_control(), 'negative control: the digest differs when one ledger row differs, and only in that table');

-- ================================================================ PERMANENT 1c: the harness's own mutation test
-- A copy of the NEW function in pg_temp with ONE expression changed (the time zone of the posting time: America/New_York -> UTC, which changes stored posted_at and
-- paid_at for the fixture). The comparison harness must report a difference; without this only the digest's sensitivity would be proven, not the harness's.
do $m$ begin
  execute replace(replace(pg_get_functiondef('core.fin_qbo_normalize(text, uuid)'::regprocedure), 'FUNCTION core.fin_qbo_normalize(', 'FUNCTION pg_temp.mut_normalize('), 'America/New_York', 'UTC');
end $m$;
create temp table mut on commit drop as select pg_temp.nz_compare('PKG', '00000000-0000-4000-8000-000000004601', 'pg_temp.mut_normalize') as j;
select is((select (j ->> 'same')::boolean from mut), false, 'mutation test: the harness reports a difference for a copy of the function with the posting time zone changed');
select ok((select j -> 'differences' ? 'table transactions' and j -> 'differences' ? 'table payments' from mut), 'mutation test: it names the tables that differ (transactions and payments)');
-- ================================================================ PERMANENT 2: T-336 (a): the counts
-- ---------------------------------------------------------------- T-336 (a): the counts
-- Rebuild a state that holds the whole fixture (unseen reset, mode file, tracking on), then read the counts of a fresh run.
update raw.source_records set synced_at = '2026-11-30T13:00:00Z' where connection_id = '00000000-0000-4000-8000-000000004601';
update core.connections set features = '{"class_tracking": true}' where id = '00000000-0000-4000-8000-000000004601';
select pg_temp.cfg('file', '["900"]'::jsonb);
select pg_temp.raw('Invoice', 'I2', '{"Id": "I2", "TxnDate": "2026-10-02", "TotalAmt": 200, "Balance": 0, "CustomerRef": {"value": "cust-pkg"}}', false, '2026-11-30T13:00:00Z');
select pg_temp.raw('Bill', 'B1', '{"Id": "B1", "TxnDate": "2026-10-05", "DueDate": "2026-11-10", "TotalAmt": 250, "Balance": 250, "VendorRef": {"value": "v1"}, "APAccountRef": {"value": "30"}, "Line": [{"Amount": 250, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}}}]}', false, '2026-11-30T13:00:00Z');
select pg_temp.raw('Purchase', 'PU-cr', '{"Id": "PU-cr", "TxnDate": "2026-10-27", "TotalAmt": 40, "Credit": true, "AccountRef": {"value": "10"}, "Line": [{"Id": "1", "Amount": 40, "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "20"}}}]}', false, '2026-11-30T13:00:00Z');
select pg_temp.raw('Invoice', 'I-mk-pay', '{"Id": "I-mk-pay"}', true, '2026-11-30T13:00:00Z');
set local role service_role;
create temp table c1 on commit drop as select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004601') as r;
reset role;
-- Fixture truth (counted by hand). Dropped for a reason: payroll = accounts 900, 910, 911, 50, invoice I-pay, bill B-pay, marked bill B-mk, journal entry J-pay (8);
-- entity = customer 777, vendor 777, invoice I-ent, marked invoice I-mk-ent (4); employee = marked invoice I-mk-emp, marked purchase PU-mk, purchase PU-emp (3).
-- Plain deleted (5): account 99, I-del, I-mk-pay (written again WITHOUT its mark above), B-del, and I-mk-bogus (its word is none of the three).
select is((select r -> 'dead_invoices_sensitive' from c1), '4'::jsonb, 'T-336 a: dead_invoices_sensitive: I-pay and I-ent (by rule) plus the marked I-mk-emp and I-mk-ent');
select is((select r -> 'dead_employee' from c1), '3'::jsonb, 'T-336 a: dead_employee counts marked I-mk-emp, marked PU-mk and the live Purchase PU-emp that names an employee');
select is((select r -> 'dead_entity' from c1), '4'::jsonb, 'T-336 a: dead_entity: customer 777, vendor 777, invoice I-ent by rule, marked I-mk-ent');
select is((select r -> 'dead_payroll' from c1), '8'::jsonb, 'T-336 a: dead_payroll: four accounts, I-pay, B-pay, J-pay and the marked bill B-mk');
select is((select r -> 'dead_deleted' from c1), '5'::jsonb, 'T-336 a: dead_deleted: account 99, I-del, I-mk-pay (no mark), B-del, and I-mk-bogus (a word that is none of the three)');
select ok(not ((select r from c1) ? 'exclusion_marks') and not exists (select 1 from fin.normalize_runs r where r.connection_id = '00000000-0000-4000-8000-000000004601' and r.counts ? 'exclusion_marks'),
          'exclusion_marks is NOT written, returned or stored (the condition for true cannot be decided from the data the function sees; a human decision, see the notes)');
select ok(not ((select r::text from c1) ~ 'I-mk|B-mk|PU-mk|777|Contractor'), 'the counts hold no id and no name of a dropped record');
select is((select count(*)::int from fin.invoices where connection_id = '00000000-0000-4000-8000-000000004601' and source_id in ('I-mk-emp', 'I-mk-ent', 'I-mk-bogus', 'I-del', 'I-pay', 'I-ent')), 0,
          'T-336 a: no ledger row exists for a dropped invoice, marked or not');
select is((select count(*)::int from fin.invoices where connection_id = '00000000-0000-4000-8000-000000004601' and source_id = 'I-live-x' and not deleted), 1,
          'control: a LIVE record that carries an Excluded key is not dropped (the key is read on tombstones only)');
-- a live invoice that becomes a marked tombstone leaves a tombstone row with no amount, no name and no customer
select pg_temp.raw('Invoice', 'I1', '{"Id": "I1", "Excluded": "employee"}', true, '2026-11-30T13:00:00Z');
set local role service_role;
create temp table c2 on commit drop as select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004601') as r;
reset role;
select is((select row(total, balance, customer_id, customer_name, class_id, deleted)::text from fin.invoices where connection_id = '00000000-0000-4000-8000-000000004601' and source_id = 'I1'),
          '(0.00,0.00,,,,t)', 'T-336 a: a live invoice that is now a marked tombstone: deleted, total 0, balance 0, no customer, no name, no class');
select is((select (r -> 'dead_invoices_sensitive')::int - (select (r -> 'dead_invoices_sensitive')::int from c1) from c2), 1, 'T-336 a: it is counted in dead_invoices_sensitive (one more than before)');
select is((select (r -> 'dead_employee')::int - (select (r -> 'dead_employee')::int from c1) from c2), 1, 'T-336 a: and in dead_employee');
select is((select (r -> 'dead_deleted')::int - (select (r -> 'dead_deleted')::int from c1) from c2), 0, 'T-336 a: and not in dead_deleted');
-- the unmarked deletion beside it is not counted (control for the control)
select pg_temp.raw('Invoice', 'I-mk-ent', '{"Id": "I-mk-ent"}', true, '2026-11-30T13:00:00Z');
set local role service_role;
create temp table c3 on commit drop as select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004601') as r;
reset role;
select is((select (r -> 'dead_invoices_sensitive')::int - (select (r -> 'dead_invoices_sensitive')::int from c2) from c3), -1, 'T-336 a: an invoice whose mark is gone is no longer counted as dropped for a reason (an unmarked deletion is not)');
select is((select (r -> 'dead_deleted')::int - (select (r -> 'dead_deleted')::int from c2) from c3), 1, 'T-336 a: it is filed as deleted instead');

-- ================================================================ PERMANENT 4: the run as the API runs it
-- ---------------------------------------------------------------- the run as the API runs it, refusals, lane isolation
select ok(has_function_privilege('service_role', 'core.fin_qbo_normalize(text, uuid)', 'execute') and not has_function_privilege('authenticated', 'core.fin_qbo_normalize(text, uuid)', 'execute')
          and not has_function_privilege('anon', 'core.fin_qbo_normalize(text, uuid)', 'execute'), 'only service_role executes the normalizer (grants unchanged)');
select is((select prosecdef::text || '/' || array_to_string(proconfig, ',') from pg_proc where oid = 'core.fin_qbo_normalize(text, uuid)'::regprocedure), 'true/search_path=""', 'security definer with an empty search_path (unchanged)');
select ok((select prosrc ~ 'where p\.id is not null' and prosrc ~ 'pg_advisory_xact_lock' from pg_proc where oid = 'core.fin_qbo_normalize(text, uuid)'::regprocedure),
          'the explicit WHERE of the payment-entity update (pg-safeupdate, see 315) and the advisory lock are kept');
select ok(has_function_privilege('service_role', 'fin.qbo_scan(jsonb)', 'execute') and not has_function_privilege('authenticated', 'fin.qbo_scan(jsonb)', 'execute') and not has_function_privilege('anon', 'fin.qbo_scan(jsonb)', 'execute'),
          'fin.qbo_scan: service_role may execute it, authenticated and anon may not');
select ok(has_function_privilege('service_role', 'fin.qbo_account_refs(jsonb)', 'execute') and has_function_privilege('service_role', 'fin.qbo_entity_refs(jsonb)', 'execute') and has_function_privilege('service_role', 'fin.qbo_is_employee(jsonb)', 'execute'),
          'the three wrappers keep their service_role grant');
set local role service_role;
select is((select fin.qbo_account_refs('{"a": {"AccountRef": {"value": "5"}}}')::text || fin.qbo_entity_refs('{"EntityRef": {"value": "9"}}')::text || fin.qbo_is_employee('{"type": "Employee"}')::text), '{5}{9}true',
          'the three wrappers really run as service_role (they call fin.qbo_scan)');
reset role;
set local role anon;
select is(pg_temp.refusal($$select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004601')$$), '42501', 'anon cannot run the normalizer');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004601')$$), '42501', 'a signed-in person (aal2) cannot run the normalizer');
reset role;
select is((pg_temp.nz_digest('00000000-0000-4000-8000-000000004602') -> 'invoices' ->> 0)::int, 0, 'lane isolation: nothing of the other lane was written by the runs above');
select is((pg_temp.refusal($$select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004602')$$)), '42501', 'lane isolation: another lane''s connection is refused for this lane');
select is((pg_temp.refusal($$select core.fin_qbo_normalize('APK', '00000000-0000-4000-8000-000000004601')$$)), '42501', 'lane isolation: and the other way round');
select is((pg_temp.refusal($$select core.fin_qbo_normalize(null, '00000000-0000-4000-8000-000000004601')$$)), '22004', 'a null lane is refused');
create temp table pkg_before on commit drop as select pg_temp.nz_digest('00000000-0000-4000-8000-000000004601') as d;
set local role service_role;
create temp table c4 on commit drop as select core.fin_qbo_normalize('APK', '00000000-0000-4000-8000-000000004602') as r;
reset role;
select is((select r #>> '{invoices,inserted}' from c4), '1', 'the other lane''s own run reads its own record (positive control)');
select is((select d - 'run' from pkg_before), (pg_temp.nz_digest('00000000-0000-4000-8000-000000004601') - 'run'), 'lane isolation: the run of the other lane changed no row of this lane');
select is((select count(*)::int from fin.invoices where lane_id = 'APK' and source_id <> 'X1'), 0, 'lane isolation: this lane''s records were not read into the other lane');

-- ================================================================ PERMANENT 3: the gate
-- ---------------------------------------------------------------- the gate: the VALUE of exclusion_marks
create function pg_temp.setmarks(p jsonb) returns void language sql as
$$ update fin.normalize_runs set counts = p where connection_id = '00000000-0000-4000-8000-000000004601' $$;
create function pg_temp.ready(p_lane text default 'PKG') returns boolean language sql as $$ select core.finance_exclusion_marks_ready(p_lane) $$;
create function pg_temp.reason() returns text language sql as $$ select ar_account_reason from core.finance_overview('PKG') $$;
-- The runs of this connection are the function's own (no exclusion_marks key): not ready, and the overview says so.
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: the real run has no exclusion_marks key: not ready');
select is(pg_temp.reason(), 'not_verified_yet', 'overview: and says not_verified_yet');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": true}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), true, 'gate, positive control: the JSON boolean true is ready');
select isnt(pg_temp.reason(), 'not_verified_yet', 'overview, positive control: with true the reason is not not_verified_yet');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": false}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: false is not ready');
select is(pg_temp.reason(), 'not_verified_yet', 'overview: false gives not_verified_yet');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": null}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: a JSON null is not ready');
select is(pg_temp.reason(), 'not_verified_yet', 'overview: a JSON null gives not_verified_yet');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": "true"}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: the string "true" is not ready');
select is(pg_temp.reason(), 'not_verified_yet', 'overview: the string "true" gives not_verified_yet');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": [true]}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: an array value is not ready');
select is(pg_temp.reason(), 'not_verified_yet', 'overview: an array value gives not_verified_yet');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": 1}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: the number 1 is not ready');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": {"x": true}}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: an object value is not ready');
reset role;
select pg_temp.setmarks('{"dead_invoices_sensitive": 0, "exclusion_marks": true}');
-- who may ask
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready('PKG'), false, 'gate, cross-lane: an APK finance reader asking for PKG (ready) gets false');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: AAL1 gets false');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: a person without the finance view gets false');
reset role;
set local role anon;
select is(pg_temp.refusal($$select core.finance_exclusion_marks_ready('PKG')$$), '42501', 'gate: anon is refused');
reset role;
-- a second current connection whose latest run lacks the value: not ready
insert into core.connections (id, lane_id, provider, external_account_id, status) values ('00000000-0000-4000-8000-000000004603', 'PKG', 'quickbooks', 'realm-synthetic-46c', 'active');
insert into fin.normalize_runs (lane_id, connection_id, class_tracking, class_fallback, counts, started_at, finished_at)
values ('PKG', '00000000-0000-4000-8000-000000004603', false, false, '{"dead_invoices_sensitive": 0, "exclusion_marks": "yes"}', now() - interval '3 hours', now() - interval '2 hours');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), false, 'gate: two current connections, one run with a non-true value: not ready');
reset role;
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 0, "exclusion_marks": true}' where connection_id = '00000000-0000-4000-8000-000000004603';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.ready(), true, 'gate, positive control: both runs have true: ready');
reset role;
-- a null answer of the gate reads as not ready (the gate cannot answer null today; a stand-in that does proves the overview's side)
select ok((select prosrc ~ 'when v_marks is not true then' from pg_proc where oid = 'core.finance_overview(text)'::regprocedure), 'overview: the source reads a null answer as not ready');
create or replace function core.finance_exclusion_marks_ready(p_lane text) returns boolean language sql as $$ select null::boolean $$;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.reason(), 'not_verified_yet', 'overview: a gate that answers null gives not_verified_yet (not figures)');
reset role;

select * from finish();
rollback;
