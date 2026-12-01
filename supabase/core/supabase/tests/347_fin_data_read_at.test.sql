-- T-332 (spec docs/specs/finance.md section 18), database part: one true as-of time per figure.
-- fin.normalize_runs.data_read_at = the START of the newest succeeded whole-connection sync (job sync, full or incremental, not webhook) that is recorded when the
-- processing run begins, never earlier than the previous run's value, never after the run's own start, null when unknown. core.home_finance_context and six readers
-- (home_finance, home_finance_detail, finance_overview, finance_receivables, finance_weekly, finance_cash) return it as data_read_at, and the newest qualifying sync
-- start as last_read_at. Tests D-1 to D-24 of section 18.11. 346 holds the old-versus-new equivalence of the function (re-based by T-332).
-- Synthetic data only ("Alpha Co", round amounts, example.test). Every sync time is a FIXED timestamp in the past, except D-10 which needs a start after the run's
-- own start (the year 2099); nothing depends on the time of day or on rows left by another run (the lanes' finance rows are cleared first).
begin;
select plan(94);
\ir helpers/lane_rls.psql
\ir helpers/normalizer_equivalence.psql

update core.lanes set enabled = true where code = 'APK';
delete from core.memberships where lane_id = 'APK' and user_id = pg_temp.uid('owner@example.test');
insert into core.memberships (user_id, lane_id, role) values (pg_temp.uid('outsider@example.test'), 'APK', 'owner');

delete from fin.payments where lane_id in ('PKG', 'APK');
delete from fin.transactions where lane_id in ('PKG', 'APK');
delete from fin.invoices where lane_id in ('PKG', 'APK');
delete from fin.bills where lane_id in ('PKG', 'APK');
delete from fin.cash_book_balances where lane_id in ('PKG', 'APK');
delete from fin.accounts where lane_id in ('PKG', 'APK');
delete from fin.report_cache where lane_id in ('PKG', 'APK');
delete from fin.normalize_runs where lane_id in ('PKG', 'APK');
delete from raw.source_records where lane_id in ('PKG', 'APK') and provider = 'quickbooks';
delete from core.sync_runs where connection_id in (select id from core.connections where lane_id in ('PKG', 'APK') and provider = 'quickbooks');
delete from core.connections where lane_id in ('PKG', 'APK') and provider = 'quickbooks';

-- ---------------------------------------------------------------- helpers
create function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlstate; end $$;
-- A sync run (started_at fixed in the past; finished 3 minutes later unless it is running).
create function pg_temp.sync(p_conn uuid, p_started text, p_status text default 'succeeded', p_trigger text default 'schedule', p_kind text default 'incremental',
                             p_job text default 'sync', p_lane text default 'PKG') returns void language sql as $$
  insert into core.sync_runs (lane_id, connection_id, job, kind, trigger, status, started_at, finished_at, error)
  values (p_lane, p_conn, p_job, p_kind, p_trigger, p_status, p_started::timestamptz, case when p_status = 'running' then null else p_started::timestamptz + interval '3 minutes' end,
          case when p_status = 'failed' then '{"kind": "transient", "disposition": "retry", "message": "synthetic failure", "http_status": null, "provider_error_code": null, "provider_tid": null, "retry_after_seconds": null, "endpoint": null}'::jsonb end)
$$;
-- Runs the normalizer for a connection and returns the read time the new run stored.
create function pg_temp.nz(p_conn uuid, p_lane text default 'PKG') returns timestamptz language plpgsql as $$
begin
  perform core.fin_qbo_normalize(p_lane, p_conn);
  return (select r.data_read_at from fin.normalize_runs r where r.connection_id = p_conn order by r.finished_at desc, r.created_at desc limit 1);
end $$;
-- A time as the tests compare it (UTC, to the minute), or '-' for null.
create function pg_temp.t(p timestamptz) returns text language sql as $$ select coalesce(to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI'), '-') $$;
-- A processing run row written directly (old rows, other connections): fixed times.
create function pg_temp.run(p_lane text, p_conn uuid, p_started text, p_read text, p_counts jsonb default '{"dead_invoices_sensitive": 0}') returns void language sql as $$
  insert into fin.normalize_runs (lane_id, connection_id, class_tracking, class_fallback, counts, started_at, finished_at, data_read_at)
  values (p_lane, p_conn, false, false, p_counts, p_started::timestamptz, p_started::timestamptz + interval '5 minutes', p_read::timestamptz)
$$;
create function pg_temp.raw(p_type text, p_id text, p_payload jsonb, p_conn uuid, p_lane text default 'PKG', p_synced timestamptz default '2026-11-06T08:00:00Z') returns void language sql as $$
  insert into raw.source_records (lane_id, connection_id, provider, object_type, external_id, payload, payload_hash, source_updated_at, deleted, synced_at)
  values (p_lane, p_conn, 'quickbooks', p_type, p_id, p_payload, '', '2026-11-05T09:00:00Z', false, p_synced)
  on conflict (connection_id, object_type, external_id) do update set payload = excluded.payload, synced_at = excluded.synced_at
$$;
-- One probe of a function as the CURRENT role: its times ('times': data_read_at|last_read_at) or its state. Context: state ok / no_access.
create function pg_temp.probe(p_fn text, p_lane text, p_what text default 'times') returns text language plpgsql as $$
declare j jsonb;
begin
  execute format('select to_jsonb(x) from core.%s($1) x limit 1', p_fn) into j using p_lane;
  if p_what = 'state' then
    return coalesce(j ->> 'state', case when (j ->> 'allowed')::boolean then 'ok' else 'no_access' end);
  end if;
  return pg_temp.t((j ->> 'data_read_at')::timestamptz) || '|' || pg_temp.t((j ->> 'last_read_at')::timestamptz);
end $$;
-- Every changed function agrees: one string when all seven return the same, several when they differ.
create function pg_temp.all_times(p_lane text) returns text language sql as $$
  select string_agg(distinct pg_temp.probe(f, p_lane), ' ; ')
  from unnest(array['home_finance_context', 'home_finance', 'home_finance_detail', 'finance_overview', 'finance_receivables', 'finance_weekly', 'finance_cash']) f
$$;
create function pg_temp.reader_states(p_lane text) returns text language sql as $$
  select string_agg(distinct pg_temp.probe(f, p_lane, 'state'), ' ; ')
  from unnest(array['home_finance', 'home_finance_detail', 'finance_overview', 'finance_receivables', 'finance_weekly', 'finance_cash']) f
$$;
create function pg_temp.anon_refused(p_lane text) returns integer language plpgsql as $$
declare f text; n integer := 0;
begin
  foreach f in array array['home_finance_context', 'home_finance', 'home_finance_detail', 'finance_overview', 'finance_receivables', 'finance_weekly', 'finance_cash'] loop
    if pg_temp.refusal(format('select * from core.%s(%L)', f, p_lane)) = '42501' then n := n + 1; end if;
  end loop;
  return n;
end $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'America/New_York')::date $$;
create function pg_temp.mstart() returns date language sql as $$ select date_trunc('month', pg_temp.today()::timestamp)::date $$;
create function pg_temp.pl(p_income text, p_expense text, p_basis text default 'Accrual') returns jsonb language sql as $$
  select jsonb_build_object('Header', jsonb_build_object('ReportName', 'ProfitAndLoss', 'TotalsWithheld', 'false', 'ReportBasis', p_basis),
    'Columns', jsonb_build_object('Column', '[]'::jsonb),
    'Rows', jsonb_build_object('Row', jsonb_build_array(
      jsonb_build_object('type', 'Data', 'level', 1, 'group', 'Income', 'ColData', jsonb_build_array(jsonb_build_object('value', 'Sales'), jsonb_build_object('value', p_income))),
      jsonb_build_object('type', 'Data', 'level', 1, 'group', 'Expenses', 'ColData', jsonb_build_array(jsonb_build_object('value', 'Software'), jsonb_build_object('value', p_expense))))))
$$;
-- The one cached AgedReceivables report of a lane (the reader takes the newest report date): replaced on every call.
create function pg_temp.agedrep(p_lane text, p_conn uuid, p_date text) returns void language plpgsql as $$
begin
  delete from fin.report_cache where lane_id = p_lane and report = 'ar_aging_summary';
  insert into fin.report_cache (lane_id, connection_id, report, params, payload, as_of, fetched_at)
  values (p_lane, p_conn, 'ar_aging_summary', jsonb_build_object('report_date', p_date),
    '{"Header": {"TotalsWithheld": "false"}, "Rows": {"Row": [{"type": "Summary", "level": 0, "ColData": [{"value": "TOTAL"}, {"value": "0.00"}]}]}}', '2026-11-26T12:00:00Z', '2026-11-26T12:00:00Z');
end $$;

-- ---------------------------------------------------------------- connections and configuration
-- 4701: the main PKG fixture. 4711 to 4719: one connection per normalizer scenario (disconnected before the readers are tested). 4702: lane APK.
insert into core.connections (id, lane_id, provider, external_account_id, status, last_sync_at, features) values
  ('00000000-0000-4000-8000-000000004701', 'PKG', 'quickbooks', 'realm-synthetic-47a', 'active', '2026-11-06T08:10:00Z', '{"class_tracking": true}'),
  ('00000000-0000-4000-8000-000000004702', 'APK', 'quickbooks', 'realm-synthetic-47b', 'active', '2026-11-20T08:10:00Z', '{"class_tracking": true}');
insert into core.connections (id, lane_id, provider, external_account_id, status, features)
select format('00000000-0000-4000-8000-0000000047%s', n)::uuid, 'PKG', 'quickbooks', 'realm-synthetic-47-' || n, 'active', '{"class_tracking": true}' from generate_series(11, 19) n;
insert into core.lane_config (lane_id, version, config)
select 'PKG', c.version + 1,
       jsonb_set(jsonb_set(jsonb_set(jsonb_set(c.config, '{qbo,entity_mapping_mode}', '"file"'), '{entities,own_entity}', '"PKG"'),
                 '{entities,bank_accounts}', '[{"qbo_account_id": "10", "owner_entity": "PKG"}]'), '{finance}', '{"reports": {"cash_history": true}}')
from core.lane_config_current c where c.lane_id = 'PKG';
insert into core.lane_config (lane_id, version, config)
select 'APK', c.version + 1, '{"qbo": {"realm_id": "1002", "entity_mapping_mode": "file"}, "entities": {"own_entity": "APK", "by_entity": {"APK": {"qbo_class_ids": [], "qbo_customer_ids": [], "stripe_product_ids": [], "ghl_tags": [], "ghl_products": []}}, "bank_accounts": []}}'
from core.lane_config_current c where c.lane_id = 'APK';

-- ================================================================ D-1: the column
select is((select format_type(a.atttypid, a.atttypmod) || '/' || (not a.attnotnull)::text from pg_attribute a where a.attrelid = 'fin.normalize_runs'::regclass and a.attname = 'data_read_at' and not a.attisdropped),
          'timestamp with time zone/true', 'D-1 column: data_read_at is a nullable timestamptz');
select ok(col_description('fin.normalize_runs'::regclass, (select a.attnum from pg_attribute a where a.attrelid = 'fin.normalize_runs'::regclass and a.attname = 'data_read_at')) ~ '^T-332: when the data this run processed was read from QuickBooks',
          'D-1 column: it has its comment');
select is(pg_temp.refusal($$insert into fin.normalize_runs (lane_id, connection_id, class_tracking, class_fallback, counts, started_at, finished_at, data_read_at)
  values ('PKG', '00000000-0000-4000-8000-000000004701', false, false, '{}', '2026-11-01T10:00:00Z', '2026-11-01T10:05:00Z', '2026-11-01T10:00:01Z')$$), '23514',
          'D-1 column: the check refuses a read time after the run''s start (23514)');
select is(pg_temp.refusal($$insert into fin.normalize_runs (lane_id, connection_id, class_tracking, class_fallback, counts, started_at, finished_at, data_read_at)
  values ('PKG', '00000000-0000-4000-8000-000000004701', false, false, '{}', '2026-11-01T10:00:00Z', '2026-11-01T10:05:00Z', '2026-11-01T10:00:00Z')$$), 'ok',
          'D-1 column, positive control: a read time equal to the start is accepted');
delete from fin.normalize_runs where connection_id = '00000000-0000-4000-8000-000000004701' and started_at = '2026-11-01T10:00:00Z';

-- ================================================================ D-2 to D-10: what the normalizer stores (one connection per scenario)
-- D-2: one succeeded scheduled sync 08:00 to 08:03.
select pg_temp.sync('00000000-0000-4000-8000-000000004711', '2026-11-02T08:00:00Z');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004711')), '2026-11-02T08:00', 'D-2: the run stores the START of the succeeded sync (08:00), not its end (08:03) and not its own start');

-- D-3: a newer sync still running, whose records are already in the raw table.
select pg_temp.sync('00000000-0000-4000-8000-000000004712', '2026-11-02T08:00:00Z');
select pg_temp.sync('00000000-0000-4000-8000-000000004712', '2026-11-02T12:00:00Z', 'running');
select pg_temp.raw('Account', '10', '{"Id": "10", "Name": "Operating Checking", "AccountType": "Bank", "CurrentBalance": 100}', '00000000-0000-4000-8000-000000004712', 'PKG', '2026-11-02T12:00:00Z');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004712')), '2026-11-02T08:00', 'D-3: a running newer sync is not counted: the run stores 08:00');
select is((select count(*)::int from fin.accounts where connection_id = '00000000-0000-4000-8000-000000004712'), 1, 'D-3: its record WAS processed (the stored time is a lower bound, never later than the truth)');

-- D-4: a newer failed sync, then a newer cancelled one.
select pg_temp.sync('00000000-0000-4000-8000-000000004713', '2026-11-02T08:00:00Z');
select pg_temp.sync('00000000-0000-4000-8000-000000004713', '2026-11-02T12:00:00Z', 'failed');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004713')), '2026-11-02T08:00', 'D-4: a newer failed sync is not counted');
select pg_temp.sync('00000000-0000-4000-8000-000000004713', '2026-11-02T13:00:00Z', 'cancelled');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004713')), '2026-11-02T08:00', 'D-4: nor a newer cancelled one');

-- D-5: a newer succeeded webhook sync.
select pg_temp.sync('00000000-0000-4000-8000-000000004714', '2026-11-02T08:00:00Z');
select pg_temp.sync('00000000-0000-4000-8000-000000004714', '2026-11-02T12:00:00Z', 'succeeded', 'webhook');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004714')), '2026-11-02T08:00', 'D-5: a newer succeeded webhook sync (a subset of types) is not counted');

-- D-6: newer succeeded rows of the reports job and the normalize job.
select pg_temp.sync('00000000-0000-4000-8000-000000004715', '2026-11-02T08:00:00Z');
select pg_temp.sync('00000000-0000-4000-8000-000000004715', '2026-11-02T12:00:00Z', 'succeeded', 'schedule', 'snapshot', 'reports');
select pg_temp.sync('00000000-0000-4000-8000-000000004715', '2026-11-02T13:00:00Z', 'succeeded', 'schedule', 'snapshot', 'normalize');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004715')), '2026-11-02T08:00', 'D-6: newer succeeded rows with job reports and job normalize are not counted');

-- D-7: a manual run and a connect (full) run are whole-connection reads: counted.
select pg_temp.sync('00000000-0000-4000-8000-000000004716', '2026-11-02T08:00:00Z');
select pg_temp.sync('00000000-0000-4000-8000-000000004716', '2026-11-02T09:00:00Z', 'succeeded', 'manual');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004716')), '2026-11-02T09:00', 'D-7: a newer succeeded manual run is counted (stores its start)');
select pg_temp.sync('00000000-0000-4000-8000-000000004716', '2026-11-02T10:00:00Z', 'succeeded', 'connect', 'full');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004716')), '2026-11-02T10:00', 'D-7: and a newer succeeded connect run (kind full)');

-- D-8: no succeeded sync and no earlier run: null; then an earlier run holding 08:00 and still no succeeded sync row: carried.
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004717')), '-', 'D-8: no succeeded sync and no earlier run: null (no time is invented)');
select pg_temp.run('PKG', '00000000-0000-4000-8000-000000004718', '2026-11-02T08:30:00Z', '2026-11-02T08:00:00Z');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004718')), '2026-11-02T08:00', 'D-8: an earlier run holding 08:00 and no succeeded sync row: the value is carried');

-- D-9: never backwards.
select pg_temp.sync('00000000-0000-4000-8000-000000004719', '2026-11-02T16:00:00Z');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004719')), '2026-11-02T16:00', 'D-9: run A stores 16:00');
set local session_replication_role = replica;
delete from core.sync_runs where connection_id = '00000000-0000-4000-8000-000000004719';
set local session_replication_role = origin;
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004719')), '2026-11-02T16:00', 'D-9: the 16:00 sync row is gone (trimmed): run B still stores 16:00, not null and not earlier');
select pg_temp.sync('00000000-0000-4000-8000-000000004719', '2026-11-02T20:00:00Z');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004719')), '2026-11-02T20:00', 'D-9: a newer succeeded sync (20:00) moves it forward: run C stores 20:00');

-- D-10: clock difference. A succeeded sync that starts after the processing run's own start stores the run's own start; "no time" stays null (never least()).
select pg_temp.sync('00000000-0000-4000-8000-000000004711', '2099-01-01T00:00:00Z');
select pg_temp.nz('00000000-0000-4000-8000-000000004711');
select ok((select r.data_read_at = r.started_at and r.data_read_at < '2099-01-01T00:00:00Z' from fin.normalize_runs r where r.connection_id = '00000000-0000-4000-8000-000000004711' order by r.finished_at desc limit 1),
          'D-10: a sync start later than the run''s own start (clock difference) stores the run''s own start');
select ok((select r.data_read_at is null from fin.normalize_runs r where r.connection_id = '00000000-0000-4000-8000-000000004717' order by r.finished_at desc limit 1),
          'D-10: a connection with no time still stores null (a least() would have stored the run''s start)');
select ok((select prosrc !~* 'least\s*\(\s*v_read_at' and prosrc ~ 'case when v_read_at > v_started then v_started else v_read_at end' from pg_proc where oid = 'core.fin_qbo_normalize(text, uuid)'::regprocedure),
          'D-10: the source caps with a case, not with least()');

-- every scenario connection is now disconnected: the readers below must ignore them (their runs are older, so a mistake would show)
update core.connections set status = 'disconnected' where id in (select format('00000000-0000-4000-8000-0000000047%s', n)::uuid from generate_series(11, 19) n);

-- ================================================================ the main fixture (connection 4701), D-11 and D-14
-- An OLD run row (written before the column existed): read time null. The newest qualifying sync start is still reported by the context.
select pg_temp.sync('00000000-0000-4000-8000-000000004701', '2026-11-06T08:00:00Z');
select pg_temp.run('PKG', '00000000-0000-4000-8000-000000004701', '2026-11-06T07:00:00Z', null);
select pg_temp.raw('Account', '10', '{"Id": "10", "Name": "Operating Checking", "AccountType": "Bank", "CurrentBalance": 1000}', '00000000-0000-4000-8000-000000004701');
select pg_temp.raw('Account', '15', '{"Id": "15", "Name": "Accounts Receivable (A/R)", "AccountType": "Accounts Receivable", "CurrentBalance": 400}', '00000000-0000-4000-8000-000000004701');
select pg_temp.raw('Account', '40', '{"Id": "40", "Name": "Sales", "AccountType": "Income"}', '00000000-0000-4000-8000-000000004701');
select pg_temp.raw('Customer', 'cust-1', '{"Id": "cust-1", "DisplayName": "Alpha Co"}', '00000000-0000-4000-8000-000000004701');
select pg_temp.raw('Invoice', 'I1', '{"Id": "I1", "TxnDate": "2026-09-01", "DueDate": "2026-09-30", "TotalAmt": 400, "Balance": 400, "CustomerRef": {"value": "cust-1"}}', '00000000-0000-4000-8000-000000004701');

select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '-|2026-11-06T08:00', 'D-11 old row: every reader and the context return data_read_at null (not recorded) and last_read_at 08:00; no other time is put in its place');
select is((select pg_temp.t(h.as_of) || '/' || pg_temp.t(c.last_normalized_at) || '/' || pg_temp.t(c.last_sync_at) from core.home_finance('PKG') h, core.home_finance_context('PKG') c),
          '2026-11-06T07:05/2026-11-06T07:05/2026-11-06T08:10', 'D-11 old row: the old keys are exactly what they were (as_of and last_normalized_at = the old run''s end, last_sync_at the connection''s)');
reset role;
-- the next function run stores a time and the readers return it
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004701')), '2026-11-06T08:00', 'D-11: the next function run stores the 08:00 sync');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '2026-11-06T08:00|2026-11-06T08:00', 'D-11 / D-14: after that run every reader and the context return data_read_at 08:00 and last_read_at 08:00');
select is(pg_temp.reader_states('PKG'), 'ok', 'D-14: all six readers are in state ok');

-- D-19: the old keys keep the values the T-330 bodies gave: as_of = the run''s end, cash_as_of = the older of last sync END and the run''s end, last_sync_at = the connection''s.
select is((select (h.as_of = n.f and h.cash_as_of = least(n.s, n.f) and h.last_sync_at = n.s and o.as_of = n.f and o.last_normalized_at = n.f and o.last_sync_at = n.s
                   and c.last_normalized_at = n.f and c.last_sync_at = n.s and r.as_of = n.f and w.as_of = n.f and d.as_of = n.f and k.as_of = n.f)
           from core.home_finance('PKG') h, core.finance_overview('PKG') o, core.home_finance_context('PKG') c, core.finance_receivables('PKG') r, core.finance_weekly('PKG') w,
                core.home_finance_detail('PKG') d, core.finance_cash('PKG') k,
                (select max(r2.finished_at) as f, '2026-11-06T08:10:00Z'::timestamptz as s from fin.normalize_runs r2 where r2.connection_id = '00000000-0000-4000-8000-000000004701') n),
          true, 'D-19 old keys: as_of, cash_as_of, last_sync_at, last_normalized_at have the values of the T-330 bodies (processing end; the older of sync end and processing end), in every reader');
select is((select (k.columns -> 0 ->> 'as_of')::timestamptz from core.finance_cash('PKG') k), '2026-11-06T08:10:00Z'::timestamptz,
          'D-19 old keys: finance_cash columns[0].as_of keeps its old value (the older of the last sync end and the run end)');
reset role;

-- ================================================================ D-15: the A/R account line
-- Open the gate (the stand-in of 346 section 3: the latest run carries exclusion_marks = true). One current connection, mapping mode file, readable total: reason null.
update fin.normalize_runs set counts = counts || '{"exclusion_marks": true}' where connection_id = '00000000-0000-4000-8000-000000004701';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason from core.finance_overview('PKG')), null, 'D-15: with the gate open the A/R account line has no reason');
select is((select pg_temp.t(ar_account_as_of) || '/' || ar_account_balance::text from core.finance_overview('PKG')), '2026-11-06T08:00/400.00', 'D-15: ar_account_as_of equals data_read_at (08:00), not the processing time');
select isnt((select ar_account_as_of from core.finance_overview('PKG')), (select last_normalized_at from core.finance_overview('PKG')), 'D-15: and it is no longer last_normalized_at');
reset role;
update fin.normalize_runs set counts = counts - 'exclusion_marks' where connection_id = '00000000-0000-4000-8000-000000004701';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason || '/' || coalesce(ar_account_as_of::text, 'null') from core.finance_overview('PKG')), 'not_verified_yet/null', 'D-15: with a reason the time is null');
reset role;

-- ================================================================ D-17 and D-18, first half
-- The stored weekly snapshot of the Friday keeps the Balance Sheet report's own time; the P&L keeps the report's own time in both bases.
insert into fin.cash_book_balances (lane_id, connection_id, account_id, balance_date, book_balance, as_of)
select 'PKG', a.connection_id, a.id, core.business_week_start(pg_temp.today()) - 1, 900.00, '2026-10-30T21:00:00Z'
from fin.accounts a where a.connection_id = '00000000-0000-4000-8000-000000004701' and a.source_id = '10';
insert into fin.report_cache (lane_id, connection_id, report, params, payload, as_of, fetched_at) values
  ('PKG', '00000000-0000-4000-8000-000000004701', 'pnl', jsonb_build_object('start_date', to_char(pg_temp.mstart(), 'YYYY-MM-DD'), 'end_date', to_char(pg_temp.today(), 'YYYY-MM-DD'), 'method', 'accrual'),
   pg_temp.pl('1000.00', '300.00', 'Accrual'), '2026-11-05T09:00:00Z', '2026-11-05T09:00:00Z'),
  ('PKG', '00000000-0000-4000-8000-000000004701', 'pnl', jsonb_build_object('start_date', to_char(pg_temp.mstart(), 'YYYY-MM-DD'), 'end_date', to_char(pg_temp.today(), 'YYYY-MM-DD'), 'method', 'cash'),
   pg_temp.pl('900.00', '250.00', 'Cash'), '2026-11-05T09:30:00Z', '2026-11-05T09:30:00Z');
create function pg_temp.keeps() returns text language sql as $$
  select concat_ws(' ', pg_temp.t((select (k.columns -> 1 ->> 'as_of')::timestamptz from core.finance_cash('PKG') k)),
                        pg_temp.t((select p.pnl_as_of from core.finance_pnl('PKG', 'mtd', 'accrual') p)), pg_temp.t((select p.pnl_as_of from core.finance_pnl('PKG', 'mtd', 'cash') p)),
                        pg_temp.t((select h.pnl_as_of from core.home_finance('PKG') h)))
$$;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.keeps(), '2026-10-30T21:00 2026-11-05T09:00 2026-11-05T09:30 2026-11-05T09:00',
          'D-17 / D-18: the Friday snapshot keeps its Balance Sheet time; net income keeps the report''s time in both bases (finance_pnl accrual, cash; home_finance, default basis accrual) with data_read_at 08:00');
select is((select (k.history_enabled::text || '/' || pg_temp.t(k.data_read_at)) from core.finance_cash('PKG') k), 'true/2026-11-06T08:00', 'D-17: the history is on and the top-level data_read_at is the read time');
reset role;

-- ================================================================ D-12: AR can no longer show a new time with old figures
select pg_temp.sync('00000000-0000-4000-8000-000000004701', '2026-11-06T16:00:00Z');
select pg_temp.raw('Invoice', 'I1', '{"Id": "I1", "TxnDate": "2026-09-01", "DueDate": "2026-09-30", "TotalAmt": 400, "Balance": 250, "CustomerRef": {"value": "cust-1"}}', '00000000-0000-4000-8000-000000004701', 'PKG', '2026-11-06T16:00:00Z');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select pg_temp.t(data_read_at) || '|' || pg_temp.t(last_read_at) || '|' || ar_total::text from core.finance_overview('PKG')), '2026-11-06T08:00|2026-11-06T16:00|400.00',
          'D-12: a newer sync succeeded and nothing was processed: the AR card says 08:00 (read) with the OLD total 400.00; the newer read is reported as last_read_at 16:00');
select is((select pg_temp.t(data_read_at) || '|' || ar_over_30::text from core.home_finance('PKG')), '2026-11-06T08:00|400.00', 'D-12: home_finance (AR over 30 days): 08:00 with the old figure');
select is(pg_temp.all_times('PKG'), '2026-11-06T08:00|2026-11-06T16:00', 'D-12: every reader says 08:00 / 16:00');
reset role;
-- the noon-style case: a failed sync later, then the daily processing run
select pg_temp.sync('00000000-0000-4000-8000-000000004701', '2026-11-06T20:00:00Z', 'failed');
select pg_temp.sync('00000000-0000-4000-8000-000000004701', '2026-11-06T21:00:00Z', 'running');
select pg_temp.sync('00000000-0000-4000-8000-000000004701', '2026-11-06T22:00:00Z', 'succeeded', 'webhook');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004701')), '2026-11-06T16:00', 'D-12: after a failed sync the processing run processed the 16:00 data and stores 16:00, never its own time');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select pg_temp.t(data_read_at) || '|' || pg_temp.t(last_read_at) || '|' || ar_total::text from core.finance_overview('PKG')), '2026-11-06T16:00|2026-11-06T16:00|250.00',
          'D-12: the AR card now says 16:00 with the new total 250.00; last_read_at is still 16:00 (a failed, a running and a succeeded webhook sync, all later, are not reads)');
select is(pg_temp.keeps(), '2026-10-30T21:00 2026-11-05T09:00 2026-11-05T09:30 2026-11-05T09:00', 'D-17 / D-18: after the read time moved to 16:00 the snapshot time and the P&L times are unchanged');
select is((select pg_temp.t((k.columns -> 0 ->> 'as_of')::timestamptz) || '/' || pg_temp.t(k.data_read_at) from core.finance_cash('PKG') k), '2026-11-06T08:10/2026-11-06T16:00',
          'D-17: the Today column keeps its old as_of (the older of sync end and run end) while data_read_at is the read time');
reset role;

-- ================================================================ D-21: the normalizer's own lane and connection checks
-- another lane's sync row and another connection's sync row, both LATER than 4701's, never set 4701's time
select pg_temp.sync('00000000-0000-4000-8000-000000004702', '2026-11-10T08:00:00Z', 'succeeded', 'schedule', 'incremental', 'sync', 'APK');
select pg_temp.sync('00000000-0000-4000-8000-000000004713', '2026-11-28T08:00:00Z');
select is(pg_temp.t(pg_temp.nz('00000000-0000-4000-8000-000000004701')), '2026-11-06T16:00', 'D-21: a later sync row of another lane''s connection and one of another connection of this lane are ignored: 4701 still stores 16:00');
select ok(not has_function_privilege('anon', 'core.fin_qbo_normalize(text, uuid)', 'execute') and not has_function_privilege('authenticated', 'core.fin_qbo_normalize(text, uuid)', 'execute')
          and has_function_privilege('service_role', 'core.fin_qbo_normalize(text, uuid)', 'execute'), 'D-21: anon and authenticated cannot execute the normalizer, service_role can');
create temp table before_runs on commit drop as select count(*) as n from fin.normalize_runs where connection_id = '00000000-0000-4000-8000-000000004701';
set local role service_role;
select is(pg_temp.refusal($$select core.fin_qbo_normalize('APK', '00000000-0000-4000-8000-000000004701')$$), '42501', 'D-21: service_role with lane B (APK) and a connection of lane A (PKG): refused (42501)');
select is(pg_temp.refusal($$select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004702')$$), '42501', 'D-21: and the other way round: refused (42501)');
select is(pg_temp.refusal($$select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004701')$$), 'ok', 'D-21 positive control: service_role with the right lane and connection runs');
reset role;
select is((select count(*) from fin.normalize_runs where connection_id = '00000000-0000-4000-8000-000000004701'), (select n + 1 from before_runs), 'D-21: the two refused calls wrote no run row (only the positive control wrote one)');
set local role anon;
select is(pg_temp.refusal($$select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004701')$$), '42501', 'D-21: anon is refused');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$select core.fin_qbo_normalize('PKG', '00000000-0000-4000-8000-000000004701')$$), '42501', 'D-21: a signed-in finance owner is refused');
reset role;

-- ================================================================ D-13: two current connections, and a disconnected one
insert into core.connections (id, lane_id, provider, external_account_id, status) values
  ('00000000-0000-4000-8000-000000004731', 'PKG', 'quickbooks', 'realm-synthetic-47c', 'active'),
  ('00000000-0000-4000-8000-000000004732', 'PKG', 'quickbooks', 'realm-synthetic-47d', 'active'),
  ('00000000-0000-4000-8000-000000004733', 'PKG', 'quickbooks', 'realm-synthetic-47e', 'disconnected');
select pg_temp.sync('00000000-0000-4000-8000-000000004731', '2026-11-07T09:00:00Z');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '-|2026-11-07T09:00', 'D-13: two more current connections that have no run: the lane value is null (4701''s 16:00 is not shown for them); last_read_at is the newest read, 09:00 of the second');
reset role;
select pg_temp.run('PKG', '00000000-0000-4000-8000-000000004731', '2026-11-07T09:10:00Z', '2026-11-07T09:00:00Z');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '-|2026-11-07T09:00', 'D-13: two connections have a time, a third current one has no run at all: null, not the oldest of the others');
reset role;
select pg_temp.run('PKG', '00000000-0000-4000-8000-000000004732', '2026-11-07T10:00:00Z', null);
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '-|2026-11-07T09:00', 'D-13: a current connection whose latest run has a null time: null');
reset role;
update core.connections set status = 'disconnected' where id = '00000000-0000-4000-8000-000000004732';
-- a disconnected connection with a much newer run and a newer sync
select pg_temp.sync('00000000-0000-4000-8000-000000004733', '2026-11-30T08:00:00Z');
select pg_temp.run('PKG', '00000000-0000-4000-8000-000000004733', '2026-11-30T08:10:00Z', '2026-11-30T08:00:00Z');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '2026-11-06T16:00|2026-11-07T09:00', 'D-13: latest reads Nov 6 16:00 and Nov 7 09:00: the lane value is the OLDEST (Nov 6 16:00), last_read_at the NEWEST (Nov 7 09:00); disconnected connections (newer run, newer sync) are ignored');
select is(pg_temp.reader_states('PKG'), 'ok', 'D-13: still state ok with two current connections');
reset role;

-- ================================================================ D-14 states, D-16, D-20 on lane APK (lane B)
-- APK: one connection, a succeeded sync at 08:00 on Nov 20, no run yet: no_data.
select pg_temp.sync('00000000-0000-4000-8000-000000004702', '2026-11-20T08:00:00Z', 'succeeded', 'schedule', 'incremental', 'sync', 'APK');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.reader_states('APK'), 'no_data', 'D-14: no run, no invoice, no report: the readers say no_data');
select is(pg_temp.all_times('APK'), '-|2026-11-20T08:00', 'D-14 state no_data: data_read_at null, last_read_at Nov 20 08:00 (the newest of the lane''s two succeeded syncs) in every reader');
reset role;
-- mapping_missing: own entity removed from the configuration
insert into core.lane_config (lane_id, version, config) select 'APK', version + 1, config #- '{entities,own_entity}' from core.lane_config_current where lane_id = 'APK';
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.reader_states('APK'), 'mapping_missing', 'D-14: no own entity configured: mapping_missing');
select is(pg_temp.all_times('APK'), '-|2026-11-20T08:00', 'D-14 state mapping_missing: the same times');
reset role;
insert into core.lane_config (lane_id, version, config) select 'APK', version + 1, jsonb_set(config, '{entities,own_entity}', '"APK"') from core.lane_config_current where lane_id = 'APK';
-- an OLD run (no read time), processed on Nov 20 at 09:00 New York day Nov 20: state ok
select pg_temp.run('APK', '00000000-0000-4000-8000-000000004702', '2026-11-20T09:00:00Z', null);
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.reader_states('APK'), 'ok', 'D-14: with a run the readers are ok');
select is(pg_temp.all_times('APK'), '-|2026-11-20T08:00', 'D-14: an old run with no read time: null; last_read_at 08:00');
reset role;
-- not_connected: the connection is disconnected
update core.connections set status = 'disconnected' where id = '00000000-0000-4000-8000-000000004702';
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.reader_states('APK'), 'not_connected', 'D-14: no current connection: not_connected');
select is(pg_temp.all_times('APK'), '-|-', 'D-14 state not_connected: both times null (a disconnected connection''s rows are ignored)');
reset role;
update core.connections set status = 'active' where id = '00000000-0000-4000-8000-000000004702';

-- D-16: the check line of the receivables report. Old rule while data_read_at is null: the report must not be dated before the processing day (New York date of the run's end, Nov 20).
select pg_temp.agedrep('APK', '00000000-0000-4000-8000-000000004702', '2026-11-20');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select coalesce(check_reason, 'comparable') from core.finance_receivables('APK')), 'comparable', 'D-16: read time null, report dated the processing day (Nov 20): comparable (the old rule holds)');
reset role;
select pg_temp.agedrep('APK', '00000000-0000-4000-8000-000000004702', '2026-11-19');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select coalesce(check_reason, 'comparable') from core.finance_receivables('APK')), 'older_than_data', 'D-16: read time null, report dated before the processing day: older_than_data (the old rule holds)');
reset role;
-- A run processed on Nov 25 (New York day Nov 25) that read the data on Nov 20 at 08:00Z (New York Nov 20).
select pg_temp.run('APK', '00000000-0000-4000-8000-000000004702', '2026-11-25T09:00:00Z', '2026-11-20T08:00:00Z');
select pg_temp.agedrep('APK', '00000000-0000-4000-8000-000000004702', '2026-11-20');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select coalesce(check_reason, 'comparable') || '/' || pg_temp.t(data_read_at) from core.finance_receivables('APK')), 'comparable/2026-11-20T08:00',
          'D-16: processed Nov 25, read Nov 20: a report dated the READ day (Nov 20) is comparable (the old rule would have refused it as older than the processing day)');
reset role;
select pg_temp.agedrep('APK', '00000000-0000-4000-8000-000000004702', '2026-11-19');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select coalesce(check_reason, 'comparable') from core.finance_receivables('APK')), 'older_than_data', 'D-16: and a report dated the day before the read day is older_than_data');
reset role;
-- The time zone: a read at 03:30Z on Nov 20 is Nov 19 at 22:30 in New York.
select pg_temp.run('APK', '00000000-0000-4000-8000-000000004702', '2026-11-26T09:00:00Z', '2026-11-20T03:30:00Z');
select pg_temp.agedrep('APK', '00000000-0000-4000-8000-000000004702', '2026-11-19');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select coalesce(check_reason, 'comparable') from core.finance_receivables('APK')), 'comparable', 'D-16 time zone: read at 03:30Z Nov 20 (Nov 19 in New York): a report dated Nov 19 is comparable');
reset role;
select pg_temp.agedrep('APK', '00000000-0000-4000-8000-000000004702', '2026-11-18');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select coalesce(check_reason, 'comparable') from core.finance_receivables('APK')), 'older_than_data', 'D-16 time zone: and a report dated Nov 18 is older_than_data');
reset role;
select pg_temp.agedrep('APK', '00000000-0000-4000-8000-000000004702', '2026-11-19');

-- ================================================================ D-20: lane isolation of the context and the six changed readers
-- Lane A = PKG (read time Nov 6 16:00 / last read Nov 7 09:00); lane B = APK (read time Nov 20 03:30 / last read Nov 20 08:00).
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '2026-11-06T16:00|2026-11-07T09:00', 'D-20 own lane: a PKG finance owner gets PKG''s times from all seven functions');
select is(pg_temp.all_times('APK'), '-|-', 'D-20 cross-lane denial: the PKG owner (no APK membership) asking for APK gets no time from any of the seven functions');
select is((select string_agg(distinct pg_temp.probe(f, 'APK', 'state'), ',') from unnest(array['home_finance_context', 'home_finance', 'home_finance_detail', 'finance_overview', 'finance_receivables', 'finance_weekly', 'finance_cash']) f),
          'no_access', 'D-20 cross-lane denial: and the answer is no_access (allowed = false for the context)');
reset role;
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '-|-', 'D-20 cross-lane denial: the APK owner asking for PKG gets no time (through the new keys too)');
select is(pg_temp.all_times('APK'), '2026-11-20T03:30|2026-11-20T08:00', 'D-20 positive control: the same person asking for APK gets APK''s times');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '-|-', 'D-20 no finance view: a PKG administrator without the finance view gets no time');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '-|-', 'D-20 AAL1: the PKG owner without MFA gets no time');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.all_times('PKG'), '2026-11-06T16:00|2026-11-07T09:00', 'D-20 positive control for AAL1 and the no-finance case: the same owner at aal2 gets the times');
reset role;
set local role anon;
select is(pg_temp.anon_refused('PKG'), 7, 'D-20 anon: all seven functions refuse (42501)');
reset role;

-- ================================================================ D-22: fin.normalize_runs RLS is unchanged
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from fin.normalize_runs where lane_id = 'PKG'), 0, 'D-22: a health-view member of lane B (APK) sees no run of lane A');
select ok((select count(*) > 0 from fin.normalize_runs where lane_id = 'APK'), 'D-22 positive control: and sees lane B''s own runs');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from fin.normalize_runs where lane_id = 'PKG'), 0, 'D-22: a finance-only member (no health view) sees no run, so no read time through the table');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select pg_temp.t(data_read_at) from fin.normalize_runs where connection_id = '00000000-0000-4000-8000-000000004701' order by finished_at desc limit 1), '2026-11-06T16:00', 'D-22 positive control: a health-view member of PKG reads the column');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select count(*)::int from fin.normalize_runs where lane_id = 'PKG'), 0, 'D-22: AAL1 sees no run');
reset role;
set local role anon;
select is(pg_temp.refusal($$select data_read_at from fin.normalize_runs$$), '42501', 'D-22: anon cannot read the table');
reset role;
select is((select count(*)::int from pg_policy where polrelid = 'fin.normalize_runs'::regclass), 1, 'D-22: the table still has its one policy');

-- ================================================================ D-23, D-24: the function's return value and statements
select is((select (j -> 'differences') from (select pg_temp.nz_compare('PKG', '00000000-0000-4000-8000-000000004701') as j) x), '[]'::jsonb, 'D-23: the new function equals the 20261211110000 body on this fixture (tables and counts, nothing else differs)');
select is((select array(select k from jsonb_object_keys(j -> 'new_counts') k order by k) = array(select k from jsonb_object_keys(j -> 'old_counts') k order by k)
           from (select pg_temp.nz_compare('PKG', '00000000-0000-4000-8000-000000004701') as j) x), true, 'D-23: the returned keys are the same as the 20261211110000 body returns (nothing added)');
select is((select count(*)::int from regexp_matches((select prosrc from pg_proc where oid = 'core.fin_qbo_normalize(text, uuid)'::regprocedure), '\m(update|delete)\M', 'gi')),
          (select count(*)::int from regexp_matches((select prosrc from pg_proc where oid = 'pg_temp.old_qbo_normalize(text, uuid)'::regprocedure), '\m(update|delete)\M', 'gi')),
          'D-24: no UPDATE or DELETE was added to the function (the number of the keywords equals the reference body; pgTAP 315 scans every function for the WHERE of each)');

-- ================================================================ the shape of what was built
select is((select count(*)::int from pg_proc p where p.pronamespace = 'core'::regnamespace and p.proname in
            ('home_finance_context', 'home_finance', 'home_finance_detail', 'finance_overview', 'finance_receivables', 'finance_weekly', 'finance_cash', 'fin_qbo_normalize')), 8,
          'one function of each name: no overload remains');
select ok((select bool_and(has_function_privilege('authenticated', f, 'execute') and has_function_privilege('service_role', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
           from unnest(array['core.home_finance_context(text)', 'core.home_finance(text)', 'core.home_finance_detail(text)', 'core.finance_overview(text)', 'core.finance_receivables(text)',
                             'core.finance_weekly(text, integer)', 'core.finance_cash(text, integer)']::regprocedure[]) f),
          'grants: authenticated and service_role execute the context and the six readers, anon none');
select ok((select bool_and(p.proconfig = array['search_path=""'] and p.provolatile = 's' and (p.prosecdef = (p.proname = 'home_finance_context')))
           from pg_proc p where p.oid in ('core.home_finance_context(text)'::regprocedure, 'core.home_finance(text)'::regprocedure, 'core.home_finance_detail(text)'::regprocedure, 'core.finance_overview(text)'::regprocedure,
                                          'core.finance_receivables(text)'::regprocedure, 'core.finance_weekly(text, integer)'::regprocedure, 'core.finance_cash(text, integer)'::regprocedure)),
          'security mode unchanged: only the context is a definer; all seven are stable with an empty search_path');
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p where p.oid = 'core.fin_qbo_normalize(text, uuid)'::regprocedure), 'the normalizer is still a definer with an empty search_path');
select ok((select bool_and(pg_get_function_result(f) ~ ', data_read_at timestamp with time zone, last_read_at timestamp with time zone\)$')
           from unnest(array['core.home_finance_context(text)', 'core.home_finance(text)', 'core.home_finance_detail(text)', 'core.finance_overview(text)', 'core.finance_receivables(text)',
                             'core.finance_weekly(text, integer)', 'core.finance_cash(text, integer)']::regprocedure[]) f),
          'the two new columns are the LAST two of the context and of each of the six readers, in this order');
select ok((select bool_and(obj_description(f, 'pg_proc') ~ 'T-332') from unnest(array['core.home_finance_context(text)', 'core.home_finance(text)', 'core.home_finance_detail(text)', 'core.finance_overview(text)',
                             'core.finance_receivables(text)', 'core.finance_weekly(text, integer)', 'core.finance_cash(text, integer)', 'core.fin_qbo_normalize(text, uuid)']::regprocedure[]) f),
          'every replaced function has its comment with the T-332 sentence');
select is((select pg_get_function_result('core.finance_overview(text)'::regprocedure)),
          'TABLE(state text, as_of timestamp with time zone, last_sync_at timestamp with time zone, last_normalized_at timestamp with time zone, connection_status text, ar_total numeric, ar_invoices integer, unmapped_bills_open integer, reports jsonb, ar_account_balance numeric, ar_account_difference numeric, ar_account_as_of timestamp with time zone, ar_account_reason text, data_read_at timestamp with time zone, last_read_at timestamp with time zone)',
          'finance_overview: every old column in its old place, then data_read_at and last_read_at');

select * from finish();
rollback;
