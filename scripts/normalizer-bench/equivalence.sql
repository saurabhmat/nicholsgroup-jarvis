-- T-330: OLD versus NEW core.fin_qbo_normalize on the benchmark dataset (lane BNCH), across a series of states. Local database only.
-- Run:  psql ... -v ON_ERROR_STOP=1 -f scripts/normalizer-bench/equivalence.sql   (load.sql first; cleanup.sql afterwards). About 10 minutes on the build server.
-- Method: for each state, pg_temp.nz_compare runs the REFERENCE function (the body of migration 20261211110000, re-based by T-332; the helper file holds it)
-- and then the NEW function from the SAME committed starting state, each inside a sub-transaction that is rolled back, takes an
-- ordered digest of every table the function writes (fin.accounts, invoices, bills, payments, transactions, normalize_runs) and compares the
-- digests and the returned counts. The state then advances by running the NEW function for real, so the next state starts from its output.
-- "same" must be true on every row; "differences" lists the tables or count keys that differ.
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
\set c '00000000-0000-4000-8000-0000000b0001'
\ir ../../supabase/core/supabase/tests/helpers/normalizer_equivalence.psql

create temp table results (n serial, scenario text, same boolean, differences jsonb, txn_rows bigint, seconds numeric);
create function pg_temp.step(p_label text) returns void language plpgsql as $$
declare v_t timestamptz := clock_timestamp(); v_j jsonb;
begin
  v_j := pg_temp.nz_compare('BNCH', '00000000-0000-4000-8000-0000000b0001');
  insert into results (scenario, same, differences, txn_rows, seconds)
  values (p_label, (v_j ->> 'same')::boolean, v_j -> 'differences', (v_j #>> '{new_digest,transactions,0}')::bigint, round(extract(epoch from clock_timestamp() - v_t)::numeric, 1));
  -- advance: the new function, for real
  perform core.fin_qbo_normalize('BNCH', '00000000-0000-4000-8000-0000000b0001');
end $$;
create function pg_temp.cfg(p_mode text, p_payroll_ids jsonb) returns void language sql as $$
  insert into core.lane_config (lane_id, version, config)
  select 'BNCH', c.version + 1,
         jsonb_set(jsonb_set(c.config, '{qbo,entity_mapping_mode}', to_jsonb(p_mode)), '{finance,payroll,account_ids}', p_payroll_ids)
  from core.lane_config_current c where c.lane_id = 'BNCH' $$;

-- S0: first run on empty fin.*
begin; set local session_replication_role = replica;
delete from fin.payments where lane_id = 'BNCH'; delete from fin.transactions where lane_id = 'BNCH'; delete from fin.invoices where lane_id = 'BNCH';
delete from fin.bills where lane_id = 'BNCH'; delete from fin.accounts where lane_id = 'BNCH'; delete from fin.normalize_runs where lane_id = 'BNCH';
commit;
select pg_temp.step('S0 first run, empty fin.*');
select pg_temp.step('S1 second run, nothing to change');

-- S2: records edited and added
update raw.source_records set payload = jsonb_set(payload, '{TotalAmt}', '9999') where connection_id = :'c' and object_type = 'Invoice' and external_id in ('I20', 'I21', 'I22');
update raw.source_records set payload = jsonb_set(payload, '{CustomerRef,value}', '"C1500"') where connection_id = :'c' and object_type = 'Invoice' and external_id = 'I23';
update raw.source_records set payload = jsonb_set(payload, '{DisplayName}', '"Customer Renamed Synthetic"') where connection_id = :'c' and object_type = 'Customer' and external_id in ('C5', 'C6');
update raw.source_records set payload = jsonb_set(payload, '{Line,0,LinkedTxn,0,TxnId}', '"I2000"') where connection_id = :'c' and object_type = 'Payment' and external_id in ('P50', 'P52');
update raw.source_records set payload = jsonb_set(payload, '{Line}', (payload -> 'Line') - 1) where connection_id = :'c' and object_type = 'Payment' and external_id in ('P60', 'P62', 'P64');
update raw.source_records set payload = jsonb_set(payload, '{TotalAmt}', '7777') where connection_id = :'c' and object_type = 'Payment' and external_id = 'P70';
update raw.source_records set payload = jsonb_set(payload, '{Line}', '[]') where connection_id = :'c' and object_type = 'Purchase' and external_id in ('U30', 'U32', 'U36');
update raw.source_records set payload = jsonb_set(payload, '{Line,0,AccountBasedExpenseLineDetail,AccountRef,value}', '"20"') where connection_id = :'c' and object_type = 'Purchase' and external_id in ('U31', 'U33');
update raw.source_records set payload = jsonb_set(payload, '{TxnDate}', '"2026-02-30"') where connection_id = :'c' and object_type = 'Purchase' and external_id = 'U34';
update raw.source_records set payload = jsonb_set(payload, '{Line,0,Amount}', '555') where connection_id = :'c' and object_type = 'JournalEntry' and external_id in ('J10', 'J11');
update raw.source_records set payload = jsonb_set(payload, '{Line,0,DepositLineDetail,AccountRef,value}', '"21"') where connection_id = :'c' and object_type = 'Deposit' and external_id in ('D10', 'D11');
update raw.source_records set payload = jsonb_set(payload, '{Name}', '"Renamed Synthetic Account"') where connection_id = :'c' and object_type = 'Account' and external_id in ('20', '21', '22');
update raw.source_records set payload = jsonb_set(payload, '{CurrentBalance}', '4242.42') where connection_id = :'c' and object_type = 'Account' and external_id in ('1', '2');
insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at) values
 ('BNCH', :'c', 'quickbooks', 'Invoice', 'INEW1', '{"Id": "INEW1", "TxnDate": "2026-11-25", "DueDate": "2026-12-25", "TotalAmt": 500, "Balance": 500, "CustomerRef": {"value": "C7"}, "Line": [{"Amount": 500, "DetailType": "SalesItemLineDetail", "SalesItemLineDetail": {"ClassRef": {"value": "K1"}}}]}', '', now(), false, '2026-11-30T10:00:00Z'),
 ('BNCH', :'c', 'quickbooks', 'Payment', 'PNEW1', '{"Id": "PNEW1", "TxnDate": "2026-11-26", "TotalAmt": 500, "UnappliedAmt": 0, "CustomerRef": {"value": "C7"}, "DepositToAccountRef": {"value": "1"}, "Line": [{"Amount": 500, "LinkedTxn": [{"TxnId": "INEW1", "TxnType": "Invoice"}]}]}', '', now(), false, '2026-11-30T10:00:00Z'),
 ('BNCH', :'c', 'quickbooks', 'Bill', 'BNEW1', '{"Id": "BNEW1", "TxnDate": "2026-11-20", "DueDate": "2026-12-20", "TotalAmt": 300, "Balance": 300, "VendorRef": {"value": "V3"}, "APAccountRef": {"value": "8"}, "Line": [{"Amount": 300, "DetailType": "AccountBasedExpenseLineDetail", "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "30"}, "ClassRef": {"value": "K2"}}}]}', '', now(), false, '2026-11-30T10:00:00Z'),
 ('BNCH', :'c', 'quickbooks', 'Purchase', 'UNEW1', '{"Id": "UNEW1", "TxnDate": "2026-11-21", "TotalAmt": 80, "AccountRef": {"value": "1"}, "Line": [{"Amount": 80, "DetailType": "AccountBasedExpenseLineDetail", "AccountBasedExpenseLineDetail": {"AccountRef": {"value": "31"}}}]}', '', now(), false, '2026-11-30T10:00:00Z'),
 ('BNCH', :'c', 'quickbooks', 'Deposit', 'DNEW1', '{"Id": "DNEW1", "TxnDate": "2026-11-22", "TotalAmt": 90, "DepositToAccountRef": {"value": "2"}, "Line": [{"Amount": 90, "DetailType": "DepositLineDetail", "DepositLineDetail": {"AccountRef": {"value": "40"}}}]}', '', now(), false, '2026-11-30T10:00:00Z'),
 ('BNCH', :'c', 'quickbooks', 'Account', 'ANEW1', '{"Id": "ANEW1", "Name": "New Synthetic Account", "AccountType": "Expense", "CurrentBalance": 12.5}', '', now(), false, '2026-11-30T10:00:00Z');
select pg_temp.step('S2 records edited and added');

-- S3: records removed, marked Excluded, and one brought back
update raw.source_records set deleted = true, payload = jsonb_build_object('Id', external_id) where connection_id = :'c' and ((object_type = 'Invoice' and external_id in ('I30', 'I1')) or (object_type = 'Bill' and external_id = 'B30') or (object_type = 'Purchase' and external_id in ('U40', 'U41')) or (object_type = 'Payment' and external_id = 'P80'));
update raw.source_records set deleted = true, payload = jsonb_build_object('Id', external_id, 'Excluded', 'payroll') where connection_id = :'c' and object_type = 'Invoice' and external_id in ('I31', 'I32');
update raw.source_records set deleted = true, payload = jsonb_build_object('Id', external_id, 'Excluded', 'employee') where connection_id = :'c' and ((object_type = 'Bill' and external_id = 'B31') or (object_type = 'Invoice' and external_id = 'I33') or (object_type = 'Purchase' and external_id = 'U42'));
update raw.source_records set deleted = true, payload = jsonb_build_object('Id', external_id, 'Excluded', 'entity') where connection_id = :'c' and ((object_type = 'Purchase' and external_id = 'U43') or (object_type = 'Invoice' and external_id = 'I34') or (object_type = 'Customer' and external_id = 'C20') or (object_type = 'Deposit' and external_id = 'D40') or (object_type = 'JournalEntry' and external_id = 'J40'));
update raw.source_records set deleted = true, payload = jsonb_build_object('Id', external_id, 'Excluded', 'payroll') where connection_id = :'c' and object_type = 'Account' and external_id in ('30', '31');
update raw.source_records set deleted = true, payload = jsonb_build_object('Id', external_id, 'Excluded', 'bogus') where connection_id = :'c' and object_type = 'Invoice' and external_id = 'I35';
update raw.source_records set deleted = false, payload = (select payload || '{"Id": "B225"}' from raw.source_records where connection_id = :'c' and object_type = 'Bill' and external_id = 'B1') where connection_id = :'c' and object_type = 'Bill' and external_id = 'B225';
select pg_temp.step('S3 removed, marked Excluded, one revived');

-- S4: a payroll account reclassified through config (accounts 15 and 16 become payroll; so do the records that reference them)
select pg_temp.cfg('file', '["260", "261", "15", "16"]'::jsonb);
select pg_temp.step('S4 payroll accounts reclassified (config)');

-- S5: a full reload makes most records "unseen": all but those whose id ends in 7 are re-read after the cutoff
update raw.source_records set synced_at = '2026-11-30T12:00:00Z' where connection_id = :'c' and external_id !~ '7$';
insert into core.sync_runs (lane_id, connection_id, kind, trigger, status, started_at, finished_at) values ('BNCH', :'c', 'full', 'manual', 'succeeded', '2026-11-30T10:30:00Z', '2026-11-30T11:00:00Z');
select pg_temp.step('S5 full-reload cutoff: records not re-read are unseen');
update raw.source_records set synced_at = '2026-11-30T12:00:00Z' where connection_id = :'c' and external_id ~ '7$' and external_id ~ '^[A-Z]+[0-9]*[0-4]7$';
select pg_temp.step('S6 some of the unseen records read again');

-- S7: mapping mode file_class with class tracking on, then off (class fallback), then back to file
select pg_temp.cfg('file_class', '["260", "261", "15", "16"]'::jsonb);
select pg_temp.step('S7 mapping mode file_class, class tracking on');
update core.connections set features = '{"class_tracking": false}' where id = :'c';
select pg_temp.step('S8 mapping mode file_class, class tracking off (fallback)');
update core.connections set features = '{"class_tracking": true}' where id = :'c';
select pg_temp.cfg('file', '["260", "261", "15", "16"]'::jsonb);
select pg_temp.step('S9 back to file mode, tracking on');
select pg_temp.step('S10 once more, nothing to change');

select n, scenario, same, differences, txn_rows, seconds from results order by n;
select bool_and(same) as all_same, count(*) as states from results;
