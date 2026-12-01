-- T-330 benchmark dataset: removes EVERYTHING load.sql created (lane BNCH and its connection, config, raw records, fin rows, runs).
-- Local database only. Run as the postgres superuser (psql). Triggers are bypassed (session_replication_role = replica) because the
-- ledger and audit-style tables are append-only for every other role; this is a test lane that never exists in production.
\set ON_ERROR_STOP on
begin;
set local session_replication_role = replica;
delete from fin.payments where lane_id = 'BNCH';
delete from fin.transactions where lane_id = 'BNCH';
delete from fin.invoices where lane_id = 'BNCH';
delete from fin.bills where lane_id = 'BNCH';
delete from fin.accounts where lane_id = 'BNCH';
delete from fin.normalize_runs where lane_id = 'BNCH';
delete from fin.report_cache where lane_id = 'BNCH';
delete from raw.source_records where lane_id = 'BNCH';
delete from core.sync_runs where lane_id = 'BNCH';
delete from core.connections where lane_id = 'BNCH';
delete from core.lane_config where lane_id = 'BNCH';
delete from core.lanes where code = 'BNCH';
commit;
select 'lane' as what, count(*) from core.lanes where code = 'BNCH'
union all select 'raw', count(*) from raw.source_records where lane_id = 'BNCH'
union all select 'fin_txn', count(*) from fin.transactions where lane_id = 'BNCH'
union all select 'fin_inv', count(*) from fin.invoices where lane_id = 'BNCH'
union all select 'all_raw', count(*) from raw.source_records
union all select 'all_fin_txn', count(*) from fin.transactions;
