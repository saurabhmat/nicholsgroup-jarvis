-- T-331 (item 2), T-333, T-334, T-336 (b): the database part of "Matching QuickBooks" (spec docs/specs/finance.md section 16).
-- Migration A (20261210100000): core.home_finance_context.bank_accounts_left_out; core.home_finance cash_left_out, cash_left_out_names, cash_unmapped_names.
-- Migration B (20261210110000): core.finance_default_basis; core.finance_pnl_window (7 arguments: the method, the header basis, the split sums, the
--   parent-account rule); core.finance_pnl (3 arguments, last_month); core.home_finance reads the default basis.
-- Migration C (20261210120000): core.finance_overview gains the A/R account balance, difference, as-of and reason.
-- Every changed or new function has: an own-lane positive case, a cross-lane denial (a finance reader of one company asking for another gets nothing,
-- including through the new keys), a no-finance-view denial, AAL1 and anon. Money is checked to the cent on synthetic rows. No real name or id anywhere.
-- Clock: window logic uses FIXED dates (2020 and 2021); the today-based parts use distinct as_of values and expectations computed independently of the
-- functions, so the file passes on any day.
begin;
select plan(178);
\ir helpers/lane_rls.psql

update core.lanes set enabled = true where code in ('APK');
-- The owner is a member of APK in the seed; drop that so APK is a lane the owner may NOT see. The outsider becomes an APK owner: a finance reader of
-- company B who asks for company A (the reverse direction of the cross-lane denial).
delete from core.memberships where lane_id = 'APK' and user_id = pg_temp.uid('owner@example.test');
insert into core.memberships (user_id, lane_id, role) values (pg_temp.uid('outsider@example.test'), 'APK', 'owner');

delete from fin.payments where lane_id in ('PKG', 'APK');
delete from fin.transactions where lane_id in ('PKG', 'APK');
delete from fin.invoices where lane_id in ('PKG', 'APK');
delete from fin.bills where lane_id in ('PKG', 'APK');
delete from fin.accounts where lane_id in ('PKG', 'APK');
delete from fin.report_cache where lane_id in ('PKG', 'APK');
delete from fin.normalize_runs where lane_id in ('PKG', 'APK');
delete from raw.source_records where lane_id in ('PKG', 'APK') and provider = 'quickbooks';
delete from core.sync_runs where connection_id in (select id from core.connections where lane_id in ('PKG', 'APK') and provider = 'quickbooks');
delete from core.connections where lane_id in ('PKG', 'APK') and provider = 'quickbooks';

create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'America/New_York')::date $$;
create function pg_temp.mstart() returns date language sql as $$ select date_trunc('month', pg_temp.today()::timestamp)::date $$;
-- Independent of the functions under test: the last day of last month, and its first day.
create function pg_temp.lm_end() returns date language sql as $$ select (date_trunc('month', pg_temp.today()::timestamp) - interval '1 day')::date $$;
create function pg_temp.lm_start() returns date language sql as $$ select date_trunc('month', pg_temp.lm_end()::timestamp)::date $$;
create function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlstate; end $$;

-- ---------------------------------------------------------------- privileges, attributes, comments
select ok((select bool_and(has_function_privilege('authenticated', p, 'execute') and has_function_privilege('service_role', p, 'execute') and not has_function_privilege('anon', p, 'execute'))
           from unnest(array['core.home_finance_context(text)', 'core.home_finance(text)', 'core.finance_default_basis(text)', 'core.finance_pnl(text, text, text)',
                             'core.finance_pnl_window(text, date, date, date, text, uuid[], text)', 'core.finance_overview(text)']::regprocedure[]) p),
          'authenticated and service_role execute the six changed or new functions; anon none');
select ok((select bool_and(not has_function_privilege('public', p, 'execute')) from unnest(array['core.home_finance_context(text)', 'core.home_finance(text)', 'core.finance_default_basis(text)',
          'core.finance_pnl(text, text, text)', 'core.finance_pnl_window(text, date, date, date, text, uuid[], text)', 'core.finance_overview(text)']::regprocedure[]) p),
          'public executes none of them');
select ok((select bool_and(proconfig = array['search_path=""'] and pg_get_userbyid(proowner) = 'postgres' and provolatile = 's' and obj_description(oid, 'pg_proc') is not null)
           from pg_proc where oid in ('core.home_finance_context(text)'::regprocedure, 'core.home_finance(text)'::regprocedure, 'core.finance_default_basis(text)'::regprocedure,
             'core.finance_pnl(text, text, text)'::regprocedure, 'core.finance_pnl_window(text, date, date, date, text, uuid[], text)'::regprocedure, 'core.finance_overview(text)'::regprocedure)),
          'all six: empty search_path, owner postgres, stable, commented');
select ok((select bool_and(prosecdef = (p.proname in ('home_finance_context', 'finance_default_basis'))) from pg_proc p
           where p.oid in ('core.home_finance_context(text)'::regprocedure, 'core.home_finance(text)'::regprocedure, 'core.finance_default_basis(text)'::regprocedure,
             'core.finance_pnl(text, text, text)'::regprocedure, 'core.finance_pnl_window(text, date, date, date, text, uuid[], text)'::regprocedure, 'core.finance_overview(text)'::regprocedure)),
          'security: the context and the default basis are definers; the other four are invoker (RLS applies)');
select ok((select count(*) = 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'finance_pnl')
          and (select count(*) = 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'finance_pnl_window')
          and (select count(*) = 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'finance_overview')
          and (select count(*) = 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'home_finance')
          and (select count(*) = 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'core' and p.proname = 'home_finance_context'),
          'no overload remains: one function of each name (PostgREST resolves by argument names)');
select ok(to_regprocedure('core.finance_pnl(text, text)') is null and to_regprocedure('core.finance_pnl_window(text, date, date, date, text, uuid[])') is null,
          'the 2-argument finance_pnl and the 6-argument window are gone');
select is((select string_agg(a, ',') from unnest((select proargnames from pg_proc where oid = 'core.finance_pnl(text, text, text)'::regprocedure)) a where a in ('p_lane', 'p_period', 'p_basis')),
          'p_lane,p_period,p_basis', 'finance_pnl takes p_lane, p_period, p_basis (a call with the first two resolves to it)');
select is((select pronargdefaults from pg_proc where oid = 'core.finance_pnl(text, text, text)'::regprocedure), 1::smallint, 'p_basis is the only argument with a default');
select ok(not exists (select 1 from unnest((select proargnames from pg_proc where oid = 'core.home_finance(text)'::regprocedure)) n where n ~* 'bank'),
          'home_finance: no output column is named like a bank balance');

-- ---------------------------------------------------------------- connections, config, ledger rows
insert into core.connections (id, lane_id, provider, external_account_id, status, last_sync_at) values
  ('00000000-0000-4000-8000-000000004402', 'PKG', 'quickbooks', '8800000000442', 'disconnected', now() - interval '30 days'),
  ('00000000-0000-4000-8000-000000004401', 'PKG', 'quickbooks', '8800000000441', 'active', now() - interval '2 hours'),
  ('00000000-0000-4000-8000-000000004403', 'APK', 'quickbooks', '8800000000443', 'active', now() - interval '1 hour');
insert into fin.normalize_runs (lane_id, connection_id, class_tracking, class_fallback, counts, started_at, finished_at) values
  ('PKG', '00000000-0000-4000-8000-000000004401', false, false, '{"dead_invoices_sensitive": 0, "exclusion_marks": true}', now() - interval '3 hours', now() - interval '2 hours 59 minutes'),
  ('APK', '00000000-0000-4000-8000-000000004403', false, false, '{"dead_invoices_sensitive": 0, "exclusion_marks": true}', now() - interval '3 hours', now() - interval '2 hours 59 minutes');

-- PKG config WITHOUT any of the new keys: two mapped bank accounts, the lane's own entity PKG, no class split.
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1,
  (config - 'qbo' - 'finance') || jsonb_build_object('entities', jsonb_build_object('own_entity', 'PKG',
    'by_entity', jsonb_build_object('PKG', jsonb_build_object('qbo_class_ids', '[]'::jsonb, 'qbo_customer_ids', '[]'::jsonb,
                                                              'stripe_product_ids', '[]'::jsonb, 'ghl_tags', '[]'::jsonb, 'ghl_products', '[]'::jsonb)),
    'bank_accounts', jsonb_build_array(jsonb_build_object('qbo_account_id', 'b-1', 'owner_entity', 'PKG'), jsonb_build_object('qbo_account_id', 'b-2', 'owner_entity', 'PKG'))))
from core.lane_config_current where lane_id = 'PKG';
-- APK config: own entity APK, one mapped account, the default basis CASH, and a left-out list (so a leak of it from APK to a PKG reader would show).
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1,
  (config - 'qbo') || jsonb_build_object('finance', jsonb_build_object('accounting_method', 'cash'),
    'entities', jsonb_build_object('own_entity', 'APK',
    'by_entity', jsonb_build_object('APK', jsonb_build_object('qbo_class_ids', '[]'::jsonb, 'qbo_customer_ids', '[]'::jsonb,
                                                              'stripe_product_ids', '[]'::jsonb, 'ghl_tags', '[]'::jsonb, 'ghl_products', '[]'::jsonb)),
    'bank_accounts', jsonb_build_array(jsonb_build_object('qbo_account_id', 'k-1', 'owner_entity', 'APK')),
    'bank_accounts_left_out', jsonb_build_array('k-2')))
from core.lane_config_current where lane_id = 'APK';

-- Accounts of PKG. b-1, b-2 mapped (own). b-3, b-4 unmapped. b-5, b-6 will be left out. b-7 inactive, b-8 deleted (a payroll account is tombstoned like this),
-- b-9 not a bank account: all three only appear in the left-out list. b-10 belongs to the disconnected connection.
insert into fin.accounts (lane_id, connection_id, source_id, name, type, is_bank, entity_code, active, deleted, current_balance) values
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-1', 'Operating', 'Bank', true, 'PKG', true, false, 100.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-2', 'Savings', 'Bank', true, 'PKG', true, false, 50.25),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-3', 'Zeta Clearing', 'Bank', true, 'PKG', true, false, 1.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-4', 'Alpha Holding', 'Bank', true, 'PKG', true, false, 2.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-5', 'Processor Two', 'Bank', true, 'PKG', true, false, 3.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-6', 'Processor One', 'Bank', true, 'PKG', true, false, 4.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-7', 'Closed Inactive', 'Bank', true, 'PKG', false, false, 0.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-8', 'Payroll Clearing', 'Bank', true, 'PKG', true, true, 5.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'b-9', 'Card Account', 'Credit Card', false, 'PKG', true, false, 6.00),
  ('PKG', '00000000-0000-4000-8000-000000004402', 'b-10', 'Old Sandbox Bank', 'Bank', true, 'PKG', true, false, 7.00),
  ('APK', '00000000-0000-4000-8000-000000004403', 'k-1', 'Other Co Operating', 'Bank', true, 'APK', true, false, 800.00),
  ('APK', '00000000-0000-4000-8000-000000004403', 'k-2', 'Other Co Hidden Processor', 'Bank', true, 'APK', true, false, 9.00),
  ('APK', '00000000-0000-4000-8000-000000004403', 'k-3', 'Other Co Unmapped', 'Bank', true, 'APK', true, false, 10.00);

-- ================================================================ A: a config WITHOUT the new key gives today's numbers
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state from core.home_finance('PKG')), 'ok', 'A: the state is ok');
select is((select cash_unmapped from core.home_finance('PKG')), 4, 'A, no key: unmapped = every unmapped live bank account (b-3, b-4, b-5, b-6), today''s count');
select is((select cash_left_out from core.home_finance('PKG')), 0, 'A, no key: nothing is left out');
select is((select cash_left_out_names from core.home_finance('PKG')), '[]'::jsonb, 'A, no key: no left-out names');
select is((select cash_unmapped_names from core.home_finance('PKG')), '["Alpha Holding", "Processor One", "Processor Two", "Zeta Clearing"]'::jsonb, 'A, no key: the unmapped names, sorted by name');
select is((select cash_total from core.home_finance('PKG')), 150.25::numeric, 'A, no key: cash is the sum of the two mapped accounts');
select is((select bank_accounts_left_out from core.home_finance_context('PKG')), '[]'::jsonb, 'A, no key: the context hands out an empty list');
select is((select allowed from core.home_finance_context('PKG')), true, 'A, positive control: the finance reader of PKG is allowed');
reset role;

-- The key present: b-5 and b-6 left out, plus ids that must be ignored (inactive, deleted, not a bank account, mapped, unknown, disconnected, a number).
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, jsonb_set(config, '{entities,bank_accounts_left_out}', '["b-5", "b-6", "b-7", "b-8", "b-9", "b-1", "b-10", "b-nobody", 12345]'::jsonb) from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select cash_left_out from core.home_finance('PKG')), 2, 'A: two accounts are left out (b-5, b-6); inactive, deleted, non-bank, mapped, unknown, disconnected-connection and non-string ids are ignored');
select is((select cash_unmapped from core.home_finance('PKG')), 2, 'A: unmapped no longer counts the left-out accounts (b-3, b-4 remain)');
select is((select cash_left_out_names from core.home_finance('PKG')), '["Processor One", "Processor Two"]'::jsonb, 'A: left-out names sorted by name');
select is((select cash_unmapped_names from core.home_finance('PKG')), '["Alpha Holding", "Zeta Clearing"]'::jsonb, 'A: unmapped names sorted by name');
select is((select cash_total from core.home_finance('PKG')), 150.25::numeric, 'A: a left-out id that is also mapped (b-1) still counts as mapped; cash is unchanged');
select is((select jsonb_array_length(cash_accounts) from core.home_finance('PKG')), 2, 'A: Cash by account still lists the two mapped accounts only');
select is((select (cash_unmapped_names || cash_left_out_names)::text !~ '(Payroll|Closed|Card Account|Sandbox|Other Co)' from core.home_finance('PKG')), true,
          'A: no payroll (deleted), inactive, non-bank, disconnected or other company''s account name appears in either list');
select is((select jsonb_array_length(bank_accounts_left_out) from core.home_finance_context('PKG')), 9, 'A: the context hands out the configured list as it is (home_finance does the filtering)');
reset role;

-- A config whose value is not an array reads as an empty list.
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, jsonb_set(config, '{entities,bank_accounts_left_out}', '"b-5"'::jsonb) from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select bank_accounts_left_out from core.home_finance_context('PKG')), '[]'::jsonb, 'A: a value that is not an array reads as []');
select is((select cash_unmapped from core.home_finance('PKG')), 4, 'A: and nothing is left out then');
reset role;
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, jsonb_set(config, '{entities,bank_accounts_left_out}', '["b-5", "b-6", "b-7", "b-8", "b-9", "b-1", "b-10", "b-nobody", 12345]'::jsonb) from core.lane_config_current where lane_id = 'PKG';

-- Caps: 25 more left-out accounts and 22 more unmapped ones; the lists hold 20 names, the counts say how many in all.
insert into fin.accounts (lane_id, connection_id, source_id, name, type, is_bank, entity_code, active, deleted, current_balance)
select 'PKG', '00000000-0000-4000-8000-000000004401', 'c-' || lpad(g::text, 2, '0'), 'Cap Out ' || lpad(g::text, 2, '0'), 'Bank', true, 'PKG', true, false, 1.00 from generate_series(1, 25) g;
insert into fin.accounts (lane_id, connection_id, source_id, name, type, is_bank, entity_code, active, deleted, current_balance)
select 'PKG', '00000000-0000-4000-8000-000000004401', 'd-' || lpad(g::text, 2, '0'), 'Cap Un ' || lpad(g::text, 2, '0'), 'Bank', true, 'PKG', true, false, 1.00 from generate_series(1, 22) g;
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, jsonb_set(config, '{entities,bank_accounts_left_out}', (config #> '{entities,bank_accounts_left_out}') || (select jsonb_agg('c-' || lpad(g::text, 2, '0')) from generate_series(1, 25) g))
from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select cash_left_out from core.home_finance('PKG')), 27, 'A cap: the count is the full count (25 + 2)');
select is((select jsonb_array_length(cash_left_out_names) from core.home_finance('PKG')), 20, 'A cap: left-out names are capped at 20');
select is((select cash_left_out_names -> 0 from core.home_finance('PKG')), '"Cap Out 01"'::jsonb, 'A cap: and sorted by name');
select is((select cash_unmapped from core.home_finance('PKG')), 24, 'A cap: unmapped count is the full count (22 + 2)');
select is((select jsonb_array_length(cash_unmapped_names) from core.home_finance('PKG')), 20, 'A cap: unmapped names are capped at 20');
select is((select cash_unmapped_names -> 0 from core.home_finance('PKG')), '"Alpha Holding"'::jsonb, 'A cap: sorted by name (the first of 24)');
reset role;
-- back to the plain fixture for the rest
delete from fin.accounts where lane_id = 'PKG' and (source_id like 'c-%' or source_id like 'd-%');
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, jsonb_set(config, '{entities,bank_accounts_left_out}', '["b-5", "b-6", "b-7", "b-8", "b-9", "b-1", "b-10", "b-nobody", 12345]'::jsonb) from core.lane_config_current where lane_id = 'PKG';

-- Non-ok states carry 0 and [] (a lane that is not connected; a lane whose mapping is missing).
update core.connections set status = 'disconnected' where id = '00000000-0000-4000-8000-000000004401';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || cash_left_out || '/' || cash_left_out_names::text || '/' || cash_unmapped_names::text from core.home_finance('PKG')), 'not_connected/0/[]/[]', 'A: not_connected carries 0 and empty lists');
reset role;
update core.connections set status = 'active' where id = '00000000-0000-4000-8000-000000004401';

-- A: denial. Cross-lane (the owner of PKG asks for APK, which has rows and a left-out list), reverse direction (the APK reader asks for PKG), AAL1,
-- no finance view, anon.
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || cash_left_out || '/' || cash_left_out_names::text || '/' || cash_unmapped_names::text || '/' || cash_unmapped from core.home_finance('APK')), 'no_access/0/[]/[]/0',
          'A, cross-lane: a PKG finance reader asking for APK gets no_access and no name');
select is((select allowed::text || '/' || bank_accounts_left_out::text || '/' || bank_accounts::text from core.home_finance_context('APK')), 'false/[]/[]', 'A, cross-lane: the context of APK hands out nothing (not its left-out list)');
reset role;
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || cash_left_out || '/' || cash_left_out_names::text || '/' || cash_unmapped_names::text from core.home_finance('PKG')), 'no_access/0/[]/[]', 'A, cross-lane (reverse): an APK finance reader asking for PKG gets no_access and no name');
select is((select cash_unmapped_names::text || cash_left_out_names::text from core.home_finance('APK')), '["Other Co Unmapped"]["Other Co Hidden Processor"]', 'A, positive control: the APK reader sees APK''s own lists');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select state || '/' || cash_left_out || '/' || cash_left_out_names::text || '/' || cash_unmapped_names::text from core.home_finance('PKG')), 'no_access/0/[]/[]', 'A, AAL1: no_access, empty lists');
select is((select bank_accounts_left_out from core.home_finance_context('PKG')), '[]'::jsonb, 'A, AAL1: the context hands out nothing');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || cash_left_out_names::text || '/' || cash_unmapped_names::text from core.home_finance('PKG')), 'no_access/[]/[]', 'A, no finance view (admin_technical): no_access, empty lists');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select cash_left_out from core.home_finance('PKG')), 2, 'A, positive control: a viewer with the finance view reads the counts');
reset role;
set local role anon;
select is(pg_temp.refusal($$select * from core.home_finance('PKG')$$), '42501', 'A, anon: home_finance is refused');
select is(pg_temp.refusal($$select * from core.home_finance_context('PKG')$$), '42501', 'A, anon: home_finance_context is refused');
reset role;

-- ================================================================ B: the default basis
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(core.finance_default_basis('PKG'), 'accrual', 'B: no accounting_method in the config: accrual (positive control)');
select is(core.finance_default_basis('APK'), null, 'B, cross-lane: a PKG finance reader asking for APK (config cash) gets null, not "cash"');
select throws_ok($$select core.finance_default_basis(null)$$, '22004', null, 'B: a lane is required');
reset role;
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(core.finance_default_basis('APK'), 'cash', 'B, positive control: the APK reader gets cash for APK');
select is(core.finance_default_basis('PKG'), null, 'B, cross-lane (reverse): the APK reader asking for PKG gets null');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is(core.finance_default_basis('PKG'), null, 'B, AAL1: null');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is(core.finance_default_basis('PKG'), null, 'B, no finance view: null');
reset role;
set local role anon;
select is(pg_temp.refusal($$select core.finance_default_basis('PKG')$$), '42501', 'B, anon: refused');
reset role;
-- config values: cash, a junk string, a number, a wrong case
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config || '{"finance": {"accounting_method": "cash"}}'::jsonb from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(core.finance_default_basis('PKG'), 'cash', 'B: finance.accounting_method = cash gives cash');
reset role;
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config || '{"finance": {"accounting_method": "Cash"}}'::jsonb from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(core.finance_default_basis('PKG'), 'accrual', 'B: a value that is not exactly accrual or cash gives accrual');
reset role;
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config || '{"finance": {"accounting_method": 7}}'::jsonb from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(core.finance_default_basis('PKG'), 'accrual', 'B: a number gives accrual');
reset role;
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config - 'finance' from core.lane_config_current where lane_id = 'PKG';

-- ================================================================ B: the window reader, FIXED dates
create function pg_temp.r(p_type text, p_level int, p_group text, p_name text, p_id text, p_value text) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('type', p_type, 'level', p_level, 'group', p_group,
    'ColData', jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('value', p_name, 'id', p_id)), jsonb_build_object('value', p_value))))
$$;
create function pg_temp.rep(p_rows jsonb, p_basis text default 'Accrual', p_withheld text default 'false') returns jsonb language sql as $$
  select jsonb_build_object('Header', jsonb_strip_nulls(jsonb_build_object('ReportName', 'ProfitAndLoss', 'TotalsWithheld', p_withheld, 'ReportBasis', p_basis)),
    'Columns', jsonb_build_object('Column', '[]'::jsonb), 'Rows', jsonb_build_object('Row', p_rows))
$$;
create function pg_temp.put(p_lane text, p_conn uuid, p_start date, p_end date, p_method text, p_payload jsonb, p_as_of timestamptz, p_extra jsonb default '{}') returns void language sql as $$
  insert into fin.report_cache (lane_id, connection_id, report, params, payload, as_of, fetched_at)
  values (p_lane, p_conn, 'pnl', jsonb_build_object('start_date', to_char(p_start, 'YYYY-MM-DD'), 'end_date', to_char(p_end, 'YYYY-MM-DD'), 'method', p_method) || p_extra, p_payload, p_as_of, p_as_of)
$$;
create function pg_temp.w(p_start date, p_end date, p_method text) returns text language sql as $$
  select coalesce(pnl_reason, 'ok') || '|' || coalesce(pnl_income::text, '-') || '|' || coalesce(pnl_expenses::text, '-') || '|' || coalesce(pnl_net::text, '-') || '|' || coalesce(pnl_method, '-') || '|' || coalesce(pnl_basis_requested, '-')
  from core.finance_pnl_window('PKG', p_start, p_start, p_end, null, array['00000000-0000-4000-8000-000000004401']::uuid[], p_method)
$$;
-- Same, but only the five sums.
create function pg_temp.sums(p_start date, p_end date, p_method text) returns text language sql as $$
  select concat_ws('/', pnl_income_only, pnl_other_income, pnl_cogs, pnl_expenses_only, pnl_other_expenses)
  from core.finance_pnl_window('PKG', p_start, p_start, p_end, null, array['00000000-0000-4000-8000-000000004401']::uuid[], p_method)
$$;

-- Window 1 (March 2020): accrual fetched FIRST, cash fetched later. Window 2 (April 2020): cash first, accrual later. Different figures per basis.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-03-01', date '2020-03-14', 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '1000.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '400.00')), 'Accrual'), timestamptz '2020-03-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-03-01', date '2020-03-14', 'cash',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '900.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '350.00')), 'Cash'), timestamptz '2020-03-15 02:00:05+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-04-01', date '2020-04-14', 'cash',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '90.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '35.00')), 'Cash'), timestamptz '2020-04-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-04-01', date '2020-04-14', 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '100.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '40.00')), 'Accrual'), timestamptz '2020-04-15 02:00:05+00');

select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.w(date '2020-03-01', date '2020-03-31', 'accrual'), 'ok|1000.00|400.00|600.00|accrual|accrual', 'B window: accrual asked, cash fetched later: the accrual row (basis from the header; requested basis echoed)');
select is(pg_temp.w(date '2020-03-01', date '2020-03-31', 'cash'), 'ok|900.00|350.00|550.00|cash|cash', 'B window: cash asked: the cash row');
select is(pg_temp.w(date '2020-04-01', date '2020-04-30', 'accrual'), 'ok|100.00|40.00|60.00|accrual|accrual', 'B window: accrual asked, accrual fetched last');
select is(pg_temp.w(date '2020-04-01', date '2020-04-30', 'cash'), 'ok|90.00|35.00|55.00|cash|cash', 'B window: cash asked, cash fetched first: the cash row');
select is(pg_temp.refusal($$select * from core.finance_pnl_window('PKG', date '2020-03-01', date '2020-03-01', date '2020-03-31', null, '{}', 'Cash')$$), '22023', 'B window: a method that is not exactly accrual or cash is refused (22023)');
select is(pg_temp.refusal($$select * from core.finance_pnl_window('PKG', date '2020-03-01', date '2020-03-01', date '2020-03-31', null, '{}', null)$$), '22023', 'B window: a null method is refused (22023)');
select is(pg_temp.refusal($$select * from core.finance_pnl_window('PKG', date '2020-03-01', date '2020-03-01', date '2020-03-31', null, '{}', 'x')$$), '22023', 'B window: an unknown method is refused (22023)');
select is(pg_temp.refusal($$select * from core.finance_pnl_window(null, date '2020-03-01', date '2020-03-01', date '2020-03-31', null, '{}', 'cash')$$), '22004', 'B window: a lane is required (22004)');
select is((select pnl_reason from core.finance_pnl_window('PKG', date '2020-03-01', date '2020-03-01', date '2020-03-31', null, '{}', 'cash')), 'report_not_cached', 'B window: no connections, nothing read');
reset role;

-- Header cases: no basis stated; a basis that differs; an unknown word; lower case; a column-split report.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-05-01', date '2020-05-14', 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '10.00')), null), timestamptz '2020-05-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-06-01', date '2020-06-14', 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '10.00')), 'Cash'), timestamptz '2020-06-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-07-01', date '2020-07-14', 'cash',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '10.00')), 'weird'), timestamptz '2020-07-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-08-01', date '2020-08-14', 'cash',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '10.00')), 'cash'), timestamptz '2020-08-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-09-01', date '2020-09-14', 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '10.00')), 'Accrual'), timestamptz '2020-09-15 02:00+00', '{"columns": "month"}');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.w(date '2020-05-01', date '2020-05-31', 'accrual'), 'ok|10.00|0.00|10.00|-|accrual', 'B header: no basis stated: pnl_method is null and pnl_basis_requested says what was asked');
select is(pg_temp.w(date '2020-06-01', date '2020-06-30', 'accrual'), 'basis_mismatch|-|-|-|-|-', 'B header: a header that states another basis than the request: basis_mismatch and no figure');
select is(pg_temp.w(date '2020-07-01', date '2020-07-31', 'cash'), 'ok|10.00|0.00|10.00|-|cash', 'B header: a header word that is not accrual or cash counts as not stated');
select is(pg_temp.w(date '2020-08-01', date '2020-08-31', 'cash'), 'ok|10.00|0.00|10.00|cash|cash', 'B header: a lower case basis is read');
select is(pg_temp.w(date '2020-09-01', date '2020-09-30', 'accrual'), 'report_not_cached|-|-|-|-|-', 'B: a row whose params hold "columns" is never read');
select is(pg_temp.w(date '2020-05-01', date '2020-05-31', 'cash'), 'report_not_cached|-|-|-|-|-', 'B: asking for the other basis than the cached one finds nothing (no fallback to the other basis)');
reset role;

-- The five group sums add up to income and expenses; a group without a row is 0.00; a two-decimal rounding.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2020-10-01', date '2020-10-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Data', 1, 'Income', 'Sales', null, '1000.10'), pg_temp.r('Data', 1, 'Income', 'Services', null, '200.20'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '9999.99'),
    pg_temp.r('Data', 1, 'OtherIncome', 'Interest', null, '5.05'),
    pg_temp.r('Data', 1, 'COGS', 'Hosting', null, '100.01'),
    pg_temp.r('Data', 1, 'Expenses', 'Software', null, '300.30'), pg_temp.r('Data', 1, 'Expenses', 'Rent', null, '50.50'),
    pg_temp.r('Summary', 0, 'Expenses', 'Total Expenses', null, '8888.88'))), timestamptz '2020-10-15 02:00+00');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.sums(date '2020-10-01', date '2020-10-31', 'accrual'), '1200.30/5.05/100.01/350.80/0.00', 'B sums: the five group sums to the cent; the group with no row is 0.00; Summary rows are not summed');
select is((select pnl_income = pnl_income_only + pnl_other_income and pnl_expenses = pnl_cogs + pnl_expenses_only + pnl_other_expenses and pnl_net = pnl_income - pnl_expenses
           from core.finance_pnl_window('PKG', date '2020-10-01', date '2020-10-01', date '2020-10-31', null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'accrual')), true, 'B sums: income and expenses are the sums of the splits; net is income less expenses');
select is(pg_temp.w(date '2020-10-01', date '2020-10-31', 'accrual'), 'ok|1205.35|450.81|754.54|accrual|accrual', 'B sums: income 1205.35, expenses 450.81, net 754.54');
select is((select pg_typeof(pnl_income_only)::text || pg_typeof(pnl_other_expenses)::text from core.finance_pnl_window('PKG', date '2020-10-01', date '2020-10-01', date '2020-10-31', null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'accrual')), 'numericnumeric', 'B sums: numeric columns');
reset role;

-- The parent-account rule. Rows as the connector flattens them: a section Header at level 0 carries the group; nested Header rows carry none.
-- F1: a parent with a figure, two sub-accounts and a Summary that ties (100 + 40 + 10 = 150): added ONCE.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-01-01', date '2021-01-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '100.00'),
    pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'), pg_temp.r('Data', 2, 'Income', 'Sub B', '903', '10.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent', null, '150.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '150.00'))), timestamptz '2021-01-15 02:00+00');
-- F2: the Summary does not tie (160): refused.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-02-01', date '2021-02-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '100.00'),
    pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'), pg_temp.r('Data', 2, 'Income', 'Sub B', '903', '10.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent', null, '160.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '160.00'))), timestamptz '2021-02-15 02:00+00');
-- F3: the header figure equals the whole section total (it repeats the Summary): refused.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-03-01', date '2021-03-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '50.00'),
    pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'), pg_temp.r('Data', 2, 'Income', 'Sub B', '903', '10.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent', null, '50.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '50.00'))), timestamptz '2021-03-15 02:00+00');
-- F4: an empty header figure and a zero header figure: nothing changes (only Data rows are summed).
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-04-01', date '2021-04-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', ''),
    pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent', null, '40.00'),
    pg_temp.r('Header', 1, null, 'Zero Parent', '904', '0.00'),
    pg_temp.r('Data', 2, 'Income', 'Sub C', '905', '10.00'),
    pg_temp.r('Summary', 1, null, 'Total Zero Parent', null, '10.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '50.00'))), timestamptz '2021-04-15 02:00+00');
-- F5 (ruling of Dec 1, 2026, tightened by the review): the header repeats a Data row (same account id) and QuickBooks' Summary (140) equals the Data rows alone: the header is ignored, the report is shown (140.00).
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-05-01', date '2021-05-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '100.00'),
    pg_temp.r('Data', 2, 'Income', 'Parent (own)', '901', '100.00'), pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent', null, '140.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '140.00'))), timestamptz '2021-05-15 02:00+00');
-- F5b: the same rows, but QuickBooks' Summary (240) counts the header on top of the Data rows: the header is not a repeat, the reader cannot tell: refused.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-05-20', date '2021-05-25', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '100.00'),
    pg_temp.r('Data', 2, 'Income', 'Parent (own)', '901', '100.00'), pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent', null, '240.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '240.00'))), timestamptz '2021-05-25 02:00+00');
-- F5c: the same repeat, but the closing Summary is withheld: refused.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-05-26', date '2021-05-28', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '100.00'),
    pg_temp.r('Data', 2, 'Income', 'Parent (own)', '901', '100.00'), pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00')), 'Accrual', 'true'), timestamptz '2021-05-28 02:00+00');
-- F6: the closing Summary is withheld (a payroll row was removed below it): refused, whatever the figures.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-06-01', date '2021-06-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Expenses', 'Expenses', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '100.00'),
    pg_temp.r('Data', 2, 'Expenses', 'Sub A', '902', '40.00')), 'Accrual', 'true'), timestamptz '2021-06-15 02:00+00');
-- F7: two levels of nesting: 30 + (20 + 10) + 5 = 65, every Summary ties.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-07-01', date '2021-07-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'P1', '911', '30.00'),
    pg_temp.r('Header', 2, null, 'P2', '912', '20.00'),
    pg_temp.r('Data', 3, 'Income', 'Sub Deep', '913', '10.00'),
    pg_temp.r('Summary', 2, null, 'Total P2', null, '30.00'),
    pg_temp.r('Data', 2, 'Income', 'Sub Other', '914', '5.00'),
    pg_temp.r('Summary', 1, null, 'Total P1', null, '65.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '65.00'))), timestamptz '2021-07-15 02:00+00');
-- F8: a parent in the Expenses section and one in Other income: each goes to its own group.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-08-01', date '2021-08-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Expenses', 'Expenses', null, ''),
    pg_temp.r('Header', 1, null, 'Parent X', '921', '70.00'),
    pg_temp.r('Data', 2, 'Expenses', 'Sub X', '922', '30.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent X', null, '100.00'),
    pg_temp.r('Summary', 0, 'Expenses', 'Total Expenses', null, '100.00'),
    pg_temp.r('Header', 0, 'OtherIncome', 'Other Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent Y', '931', '8.00'),
    pg_temp.r('Data', 2, 'OtherIncome', 'Sub Y', '932', '2.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent Y', null, '10.00'),
    pg_temp.r('Summary', 0, 'OtherIncome', 'Total Other Income', null, '10.00'),
    pg_temp.r('Data', 1, 'Income', 'Sales', '940', '1.00'))), timestamptz '2021-08-15 02:00+00');
-- F9: a parent header with no account id cannot be checked against the Data rows: refused.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-09-01', date '2021-09-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', null, '100.00'),
    pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'),
    pg_temp.r('Summary', 1, null, 'Total Parent', null, '140.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '140.00'))), timestamptz '2021-09-15 02:00+00');
-- F10: two parents side by side, one verified and one not: the whole report is refused (never a partial figure).
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-10-01', date '2021-10-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'Parent', '901', '100.00'), pg_temp.r('Data', 2, 'Income', 'Sub A', '902', '40.00'), pg_temp.r('Summary', 1, null, 'Total Parent', null, '140.00'),
    pg_temp.r('Header', 1, null, 'Parent B', '903', '10.00'), pg_temp.r('Data', 2, 'Income', 'Sub B', '904', '1.00'), pg_temp.r('Summary', 1, null, 'Total Parent B', null, '99.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '250.00'))), timestamptz '2021-10-15 02:00+00');
-- F11: reading: the inner header (id 913, 20) repeats the Data row 'P2 own' (20); Total P2 = the Data rows alone (20); the outer parent (30) has Total P1 = 30 + 20 = 50.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2022-01-01', date '2022-01-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''),
    pg_temp.r('Header', 1, null, 'P1', '911', '30.00'),
    pg_temp.r('Header', 2, null, 'P2', '913', '20.00'),
    pg_temp.r('Data', 3, 'Income', 'P2 own', '913', '20.00'),
    pg_temp.r('Summary', 2, null, 'Total P2', null, '20.00'),
    pg_temp.r('Summary', 1, null, 'Total P1', null, '50.00'),
    pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '50.00'))), timestamptz '2022-01-15 02:00+00');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.w(date '2021-01-01', date '2021-01-31', 'accrual'), 'ok|150.00|0.00|150.00|accrual|accrual', 'B parent F1: a parent figure with a Summary that ties is added once (150.00, not 250.00)');
select is(pg_temp.sums(date '2021-01-01', date '2021-01-31', 'accrual'), '150.00/0.00/0.00/0.00/0.00', 'B parent F1: it lands in the Income group');
select is(pg_temp.w(date '2021-02-01', date '2021-02-28', 'accrual'), 'parent_figure_unverified|-|-|-|-|-', 'B parent F2: a Summary that does not tie: parent_figure_unverified and no figure');
select is(pg_temp.w(date '2021-03-01', date '2021-03-31', 'accrual'), 'parent_figure_unverified|-|-|-|-|-', 'B parent F3: a header figure equal to the whole section total: refused');
select is(pg_temp.w(date '2021-04-01', date '2021-04-30', 'accrual'), 'ok|50.00|0.00|50.00|accrual|accrual', 'B parent F4: an empty or zero header figure changes nothing (Data rows only)');
select is(pg_temp.w(date '2021-05-01', date '2021-05-31', 'accrual'), 'ok|140.00|0.00|140.00|accrual|accrual', 'B parent F5: the header repeats a Data row and the Summary confirms the Data rows alone: ignored, shown');
select is(pg_temp.w(date '2021-05-20', date '2021-05-31', 'accrual'), 'parent_figure_unverified|-|-|-|-|-', 'B parent F5b: the Summary includes the header on top of the Data rows (240): refused, never 100 short');
select is(pg_temp.w(date '2021-05-26', date '2021-05-31', 'accrual'), 'parent_figure_unverified|-|-|-|-|-', 'B parent F5c: the repeat with a withheld Summary: refused');
select is(pg_temp.w(date '2022-01-01', date '2022-01-31', 'accrual'), 'ok|50.00|0.00|50.00|accrual|accrual', 'B parent F11: an ignored inner header does not break the enclosing parent check (30 + the Data row 20)');
select is(pg_temp.w(date '2021-06-01', date '2021-06-30', 'accrual'), 'parent_figure_unverified|-|-|-|-|-', 'B parent F6: a withheld closing Summary: refused');
select is(pg_temp.w(date '2021-07-01', date '2021-07-31', 'accrual'), 'ok|65.00|0.00|65.00|accrual|accrual', 'B parent F7: two levels of nesting, every Summary ties: 30 + 20 + 10 + 5 = 65.00, each figure once');
select is(pg_temp.sums(date '2021-08-01', date '2021-08-31', 'accrual'), '1.00/10.00/0.00/100.00/0.00', 'B parent F8: each parent goes to its own group (Expenses 70 + 30, OtherIncome 8 + 2)');
select is(pg_temp.w(date '2021-09-01', date '2021-09-30', 'accrual'), 'parent_figure_unverified|-|-|-|-|-', 'B parent F9: a parent header without an account id: refused');
select is(pg_temp.w(date '2021-10-01', date '2021-10-31', 'accrual'), 'parent_figure_unverified|-|-|-|-|-', 'B parent F10: one unverified parent refuses the whole report');
reset role;

-- ================================================================ B: payroll (D-25, spec 16.2): two bases cached, payroll rows removed
-- The reports job removes every payroll row BEFORE a report is cached, in both bases, and withholds every Summary above a removed row and every
-- computed-only total (Net Income). Here: the two bases hold different non-payroll figures; the (removed) payroll amounts were 7777.77 (accrual) and
-- 6666.66 (cash). The reader sums Data rows only, so: (1) nothing it returns contains a payroll amount; (2) it never returns a report total: a
-- poisoned Summary that DID include payroll changes nothing; (3) both bases are flagged "totals withheld"; (4) the difference between the bases is
-- the difference of the non-payroll rows only.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-11-01', date '2021-11-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''), pg_temp.r('Data', 1, 'Income', 'Sales', '950', '5000.00'), pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '5000.00'),
    pg_temp.r('Header', 0, 'Expenses', 'Expenses', null, ''), pg_temp.r('Data', 1, 'Expenses', 'Software', '951', '1200.00')), 'Accrual', 'true'), timestamptz '2021-11-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-11-01', date '2021-11-14', 'cash',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''), pg_temp.r('Data', 1, 'Income', 'Sales', '950', '4500.00'), pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '4500.00'),
    pg_temp.r('Header', 0, 'Expenses', 'Expenses', null, ''), pg_temp.r('Data', 1, 'Expenses', 'Software', '951', '1000.00')), 'Cash', 'true'), timestamptz '2021-11-15 02:00+00');
-- the same two reports with a Summary that includes payroll (what a leak would look like): the reader must not care
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-12-01', date '2021-12-14', 'accrual',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''), pg_temp.r('Data', 1, 'Income', 'Sales', '950', '5000.00'), pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '5000.00'),
    pg_temp.r('Header', 0, 'Expenses', 'Expenses', null, ''), pg_temp.r('Data', 1, 'Expenses', 'Software', '951', '1200.00'),
    pg_temp.r('Summary', 0, 'Expenses', 'Total Expenses', null, '8977.77'), pg_temp.r('Summary', 0, 'NetIncome', 'Net Income', null, '-3977.77')), 'Accrual', 'true'), timestamptz '2021-12-15 02:00+00');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', date '2021-12-01', date '2021-12-14', 'cash',
  pg_temp.rep(jsonb_build_array(
    pg_temp.r('Header', 0, 'Income', 'Income', null, ''), pg_temp.r('Data', 1, 'Income', 'Sales', '950', '4500.00'), pg_temp.r('Summary', 0, 'Income', 'Total Income', null, '4500.00'),
    pg_temp.r('Header', 0, 'Expenses', 'Expenses', null, ''), pg_temp.r('Data', 1, 'Expenses', 'Software', '951', '1000.00'),
    pg_temp.r('Summary', 0, 'Expenses', 'Total Expenses', null, '7666.66'), pg_temp.r('Summary', 0, 'NetIncome', 'Net Income', null, '-3166.66')), 'Cash', 'true'), timestamptz '2021-12-15 02:00+00');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.w(date '2021-11-01', date '2021-11-30', 'accrual'), 'ok|5000.00|1200.00|3800.00|accrual|accrual', 'payroll: accrual figures are the non-payroll rows only');
select is(pg_temp.w(date '2021-11-01', date '2021-11-30', 'cash'), 'ok|4500.00|1000.00|3500.00|cash|cash', 'payroll: cash figures are the non-payroll rows only');
select is((select pnl_partial from core.finance_pnl_window('PKG', date '2021-11-01', date '2021-11-01', date '2021-11-30', null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'accrual'))
          and (select pnl_partial from core.finance_pnl_window('PKG', date '2021-11-01', date '2021-11-01', date '2021-11-30', null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'cash')),
          true, 'payroll: both bases say "totals withheld" (the page then says "before payroll")');
select is(pg_temp.w(date '2021-12-01', date '2021-12-31', 'accrual'), pg_temp.w(date '2021-11-01', date '2021-11-30', 'accrual'), 'payroll: a Summary that includes payroll changes nothing in the accrual figures (the reader never returns a report total)');
select is(pg_temp.w(date '2021-12-01', date '2021-12-31', 'cash'), pg_temp.w(date '2021-11-01', date '2021-11-30', 'cash'), 'payroll: a Summary that includes payroll changes nothing in the cash figures');
select is((select (select pnl_expenses from core.finance_pnl_window('PKG', date '2021-12-01', date '2021-12-01', date '2021-12-31', null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'accrual'))
                - (select pnl_expenses from core.finance_pnl_window('PKG', date '2021-12-01', date '2021-12-01', date '2021-12-31', null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'cash'))), 200.00::numeric,
          'payroll: accrual minus cash expenses is the difference of the non-payroll rows (1200 - 1000), not of the payroll amounts');
select is((select bool_and(not exists (select 1 from core.finance_pnl_window('PKG', date '2021-12-01', date '2021-12-01', date '2021-12-31', null, array['00000000-0000-4000-8000-000000004401']::uuid[], m) w
                              where to_jsonb(w)::text ~ '(7777|6666|8977|7666|3977|3166)')
                  ) from unnest(array['accrual', 'cash']) m), true,
          'payroll: nothing the window returns, in either basis, contains a payroll amount or a payroll-including total');
select is((select (select count(*) from jsonb_array_elements(payload #> '{Rows,Row}') e where e ->> 'type' = 'Summary' and e ->> 'group' = 'Expenses') from fin.report_cache where lane_id = 'PKG' and params ->> 'start_date' = '2021-11-01' and params ->> 'method' = 'accrual')::int, 0,
          'payroll: the projected fixture has no Summary above the removed row and no computed-only total (the shape the reader is built for)');
reset role;
-- a payroll-named account is tombstoned (deleted) in fin.accounts, so no list names it; the fixture row b-8 above is such an account.
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select (cash_unmapped_names || cash_left_out_names)::text !~ 'Payroll' from core.home_finance('PKG')), true, 'payroll: a tombstoned payroll bank account is in neither list');
reset role;

-- ================================================================ B: finance_pnl (3 arguments, last_month) and home_finance, today-based
-- mtd (accrual newest, cash older) and last month (accrual, cash), plus a decoy last-month row that ends the day before the last day.
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', pg_temp.mstart(), pg_temp.today(), 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '1000.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '300.00'))), now() - interval '1 hour');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', pg_temp.mstart(), pg_temp.today(), 'cash',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '800.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '250.00')), 'Cash'), now() - interval '2 hours');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', pg_temp.lm_start(), pg_temp.lm_end(), 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '2000.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '500.00'))), now() - interval '3 hours');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', pg_temp.lm_start(), pg_temp.lm_end(), 'cash',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '1500.00'), pg_temp.r('Data', 1, 'Expenses', 'Software', null, '400.00')), 'Cash'), now() - interval '3 hours 5 minutes');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004401', pg_temp.lm_start(), pg_temp.lm_end() - 1, 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '99999.00'))), now() - interval '10 minutes');
-- another lane's mtd rows (cash and accrual) and a disconnected connection's newer row: never read
select pg_temp.put('APK', '00000000-0000-4000-8000-000000004403', pg_temp.mstart(), pg_temp.today(), 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '777777.00'))), now() - interval '1 hour');
select pg_temp.put('APK', '00000000-0000-4000-8000-000000004403', pg_temp.mstart(), pg_temp.today(), 'cash',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '555555.00')), 'Cash'), now() - interval '1 hour');
select pg_temp.put('PKG', '00000000-0000-4000-8000-000000004402', pg_temp.mstart(), pg_temp.today(), 'accrual',
  pg_temp.rep(jsonb_build_array(pg_temp.r('Data', 1, 'Income', 'Sales', null, '333333.00'))), now() - interval '5 minutes');

select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select pnl_net from core.finance_pnl('PKG', 'mtd')), 700.00::numeric, 'finance_pnl, a 2-argument call: the default basis (accrual) month, newest accrual row (700.00)');
select is((select basis || '/' || default_basis || '/' || pnl_method || '/' || pnl_basis_requested from core.finance_pnl('PKG', 'mtd')), 'accrual/accrual/accrual/accrual', 'finance_pnl: basis, default_basis, the stated basis and the requested one');
select is((select pnl_net from core.finance_pnl('PKG', 'mtd', null)), 700.00::numeric, 'finance_pnl: an explicit null basis is the default');
select is((select pnl_net from core.finance_pnl(p_lane => 'PKG', p_period => 'mtd')), 700.00::numeric, 'finance_pnl: the call the live app makes (named p_lane and p_period only, as PostgREST sends them) resolves to the new function');
select is((select state from core.finance_overview(p_lane => 'PKG')) || '/' || (select state from core.home_finance(p_lane => 'PKG')), 'ok/ok', 'finance_overview and home_finance: the named-argument calls of the live app resolve');
select is((select pnl_net from core.finance_pnl('PKG', 'mtd', 'cash')), 550.00::numeric, 'finance_pnl: p_basis cash reads the cash row although the accrual row is newer (550.00)');
select is((select basis || '/' || default_basis || '/' || pnl_method from core.finance_pnl('PKG', 'mtd', 'cash')), 'cash/accrual/cash', 'finance_pnl: basis cash, default still accrual, stated basis cash');
select is((select pnl_net from core.finance_pnl('PKG', 'mtd', 'accrual')), 700.00::numeric, 'finance_pnl: p_basis accrual');
select throws_ok($$select * from core.finance_pnl('PKG', 'mtd', 'Cash')$$, '22023', null, 'finance_pnl: an invalid basis is refused (22023)');
select throws_ok($$select * from core.finance_pnl('PKG', 'mtd', '')$$, '22023', null, 'finance_pnl: an empty basis is refused (22023)');
select throws_ok($$select * from core.finance_pnl('PKG', 'quarter')$$, '22023', null, 'finance_pnl: an unknown period is refused (22023)');
select throws_ok($$select * from core.finance_pnl(null, 'mtd')$$, '22004', null, 'finance_pnl: a lane is required (22004)');
select is((select pnl_income_only || '/' || pnl_expenses_only || '/' || pnl_other_income || '/' || pnl_cogs || '/' || pnl_other_expenses from core.finance_pnl('PKG', 'mtd')), '1000.00/300.00/0.00/0.00/0.00', 'finance_pnl: the split sums come through');
select is((select window_start || '..' || window_end from core.finance_pnl('PKG', 'mtd')), pg_temp.mstart() || '..' || pg_temp.today(), 'finance_pnl: the mtd window is unchanged (first of the month to today)');
-- last_month
select is((select window_start || '..' || window_end from core.finance_pnl('PKG', 'last_month')), pg_temp.lm_start() || '..' || pg_temp.lm_end(), 'last_month: the window is the previous calendar month and ends on its last day, not today');
select is((select pnl_net from core.finance_pnl('PKG', 'last_month')), 1500.00::numeric, 'last_month: the report that ends on the last day (1500.00); the newer decoy that ends a day earlier is not matched');
select is((select pnl_start || '..' || pnl_end from core.finance_pnl('PKG', 'last_month')), pg_temp.lm_start() || '..' || pg_temp.lm_end(), 'last_month: pnl_start and pnl_end are the report''s own dates');
select is((select pnl_net from core.finance_pnl('PKG', 'last_month', 'cash')), 1100.00::numeric, 'last_month: the cash basis (1500 - 400)');
select is((select pnl_income - (pnl_income_only + pnl_other_income) || '/' || (pnl_expenses - (pnl_cogs + pnl_expenses_only + pnl_other_expenses)) from core.finance_pnl('PKG', 'last_month')), '0.00/0.00', 'last_month: the split sums add up to income and expenses');
select is((select state from core.finance_pnl('PKG', 'last_month')), 'ok', 'last_month: ok');
select is((select period from core.finance_pnl('PKG', 'last_month')), 'last_month', 'last_month: the period is echoed');
-- a lane's week and ytd are not disturbed by last month's rows
select is((select pnl_reason from core.finance_pnl('PKG', 'ytd')), 'report_not_cached', 'ytd: nothing cached for the year window (last month''s rows are not read)');
-- home_finance follows the default basis
select is((select pnl_net || '/' || pnl_method from core.home_finance('PKG')), '700.00/accrual', 'home_finance: the month in the default basis (accrual)');
reset role;
-- default basis cash in the config: home_finance and finance_pnl follow, an explicit accrual still reads accrual
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config || '{"finance": {"accounting_method": "cash"}}'::jsonb from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select pnl_net || '/' || pnl_method from core.home_finance('PKG')), '550.00/cash', 'home_finance: with finance.accounting_method = cash the month is the cash row');
select is((select pnl_net from core.finance_pnl('PKG', 'mtd')), 550.00::numeric, 'finance_pnl: p_basis null follows the config (cash)');
select is((select basis || '/' || default_basis from core.finance_pnl('PKG', 'mtd')), 'cash/cash', 'finance_pnl: basis and default_basis both cash');
select is((select pnl_net from core.finance_pnl('PKG', 'mtd', 'accrual')), 700.00::numeric, 'finance_pnl: an explicit accrual still reads accrual');
reset role;
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config - 'finance' from core.lane_config_current where lane_id = 'PKG';

-- States other than ok carry the basis and the default and no figure.
update core.connections set status = 'disconnected' where id = '00000000-0000-4000-8000-000000004401';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || basis || '/' || default_basis || '/' || (pnl_net is null)::text from core.finance_pnl('PKG', 'mtd', 'cash')), 'not_connected/cash/accrual/true', 'finance_pnl: not_connected still says which basis was asked and the default, with no figure');
reset role;
update core.connections set status = 'active' where id = '00000000-0000-4000-8000-000000004401';

-- B: denial: cross-lane (both directions), AAL1, no finance view, anon, for finance_pnl, the window and home_finance
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || (basis is null)::text || '/' || (default_basis is null)::text || '/' || (pnl_net is null and pnl_income_only is null and window_start is null)::text from core.finance_pnl('APK', 'mtd', 'cash')), 'no_access/true/true/true',
          'B, cross-lane: a PKG finance reader asking finance_pnl for APK gets no_access, no basis, no default, no figure');
select is((select state || '/' || (basis is null)::text from core.finance_pnl('APK', 'last_month')), 'no_access/true', 'B, cross-lane: last_month for APK is no_access');
select is((select state || '/' || (pnl_net is null)::text from core.home_finance('APK')), 'no_access/true', 'B, cross-lane: home_finance for APK is no_access');
select is((select pnl_reason from core.finance_pnl_window('APK', pg_temp.mstart(), pg_temp.mstart(), pg_temp.mstart() + 40, null, array['00000000-0000-4000-8000-000000004403']::uuid[], 'cash')), 'report_not_cached', 'B, cross-lane: the window function reads nothing of APK (RLS), in either basis');
select is((select pnl_reason from core.finance_pnl_window('APK', pg_temp.mstart(), pg_temp.mstart(), pg_temp.mstart() + 40, null, array['00000000-0000-4000-8000-000000004403']::uuid[], 'accrual')), 'report_not_cached', 'B, cross-lane: nor in the other basis');
reset role;
select is((select pnl_net from core.finance_pnl_window('APK', pg_temp.mstart(), pg_temp.mstart(), pg_temp.mstart() + 40, null, array['00000000-0000-4000-8000-000000004403']::uuid[], 'cash')), 555555.00::numeric, 'fixture check: APK does have a cash row');
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || (pnl_net is null)::text from core.finance_pnl('PKG', 'mtd')), 'no_access/true', 'B, cross-lane (reverse): an APK finance reader asking for PKG gets no_access');
select is((select pnl_reason from core.finance_pnl_window('PKG', pg_temp.mstart(), pg_temp.mstart(), pg_temp.mstart() + 40, null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'accrual')), 'report_not_cached', 'B, cross-lane (reverse): the window reads nothing of PKG');
select is((select pnl_net from core.finance_pnl('APK', 'mtd')), 555555.00::numeric, 'B, positive control: the APK reader gets APK''s own month in APK''s default basis (cash)');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select state || '/' || (basis is null)::text || '/' || (pnl_net is null)::text from core.finance_pnl('PKG', 'mtd', 'cash')), 'no_access/true/true', 'B, AAL1: finance_pnl is no_access');
select is((select pnl_reason from core.finance_pnl_window('PKG', pg_temp.mstart(), pg_temp.mstart(), pg_temp.mstart() + 40, null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'cash')), 'report_not_cached', 'B, AAL1: the window reads nothing');
select is((select state from core.home_finance('PKG')), 'no_access', 'B, AAL1: home_finance is no_access');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || (basis is null)::text from core.finance_pnl('PKG', 'mtd')), 'no_access/true', 'B, no finance view: finance_pnl is no_access');
select is((select pnl_reason from core.finance_pnl_window('PKG', pg_temp.mstart(), pg_temp.mstart(), pg_temp.mstart() + 40, null, array['00000000-0000-4000-8000-000000004401']::uuid[], 'cash')), 'report_not_cached', 'B, no finance view: the window reads nothing');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select pnl_net from core.finance_pnl('PKG', 'mtd', 'cash')), 550.00::numeric, 'B, positive control: a viewer with the finance view reads the cash figure');
reset role;
set local role anon;
select is(pg_temp.refusal($$select * from core.finance_pnl('PKG', 'mtd')$$), '42501', 'B, anon: finance_pnl is refused');
select is(pg_temp.refusal($$select * from core.finance_pnl_window('PKG', date '2020-03-01', date '2020-03-01', date '2020-03-31', null, '{}', 'cash')$$), '42501', 'B, anon: the window is refused');
reset role;

-- ================================================================ C: finance_overview, the A/R account line
-- Invoices (own entity PKG): 300.00 + 200.25 open = 500.25. Accounts of type Accounts Receivable on the current connection: 400.00 + 50.10 = 450.10.
insert into fin.invoices (lane_id, connection_id, source_id, customer_name, issue_date, due_date, total, balance, entity_code, voided, deleted, currency_code) values
  ('PKG', '00000000-0000-4000-8000-000000004401', 'i-1', 'Synthetic A', pg_temp.today() - 50, pg_temp.today() - 20, 300.00, 300.00, 'PKG', false, false, 'USD'),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'i-2', 'Synthetic B', pg_temp.today() - 10, pg_temp.today() + 20, 200.25, 200.25, 'PKG', false, false, 'USD'),
  ('APK', '00000000-0000-4000-8000-000000004403', 'a-1', 'Other lane', pg_temp.today() - 10, pg_temp.today() + 20, 7000.00, 7000.00, 'APK', false, false, 'USD');
insert into fin.accounts (lane_id, connection_id, source_id, name, type, is_bank, entity_code, active, deleted, current_balance) values
  ('PKG', '00000000-0000-4000-8000-000000004401', 'r-1', 'Accounts Receivable', 'Accounts Receivable', false, 'PKG', true, false, 400.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'r-2', 'Accounts Receivable (Foreign)', 'Accounts Receivable', false, 'PKG', true, false, 50.10),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'r-3', 'Old Receivable', 'Accounts Receivable', false, 'PKG', false, false, 1111.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'r-4', 'Deleted Receivable', 'Accounts Receivable', false, 'PKG', true, true, 2222.00),
  ('PKG', '00000000-0000-4000-8000-000000004402', 'r-5', 'Sandbox Receivable', 'Accounts Receivable', false, 'PKG', true, false, 3333.00),
  ('PKG', '00000000-0000-4000-8000-000000004401', 'r-6', 'Other Asset', 'Other Current Asset', false, 'PKG', true, false, 4444.00),
  ('APK', '00000000-0000-4000-8000-000000004403', 'q-1', 'Other Co Receivable', 'Accounts Receivable', false, 'APK', true, false, 5555.00);
-- (the config has no key for the mapping mode: not file_class)
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || ar_total from core.finance_overview('PKG')), 'ok/500.25', 'C: the invoices total is unchanged (500.25)');
select is((select ar_account_balance from core.finance_overview('PKG')), 450.10::numeric, 'C: the A/R account balance is the sum of the active, not deleted A/R accounts of the current connection (inactive, deleted, sandbox, other type, other lane left out)');
select is((select ar_account_difference from core.finance_overview('PKG')), 50.15::numeric, 'C: the difference is invoices total minus the account balance, to the cent (500.25 - 450.10)');
select is((select ar_account_reason from core.finance_overview('PKG')), null, 'C: no reason when the figures are shown');
-- T-332: the as-of of the A/R account balance is when the data was READ from QuickBooks (data_read_at), no longer when it was processed (last_normalized_at). The fixture's runs are
-- old-style rows without a read time (the as-of would be null, tested in 347); they get one, an hour before their own start.
reset role;
update fin.normalize_runs set data_read_at = started_at - interval '1 hour' where connection_id = '00000000-0000-4000-8000-000000004401';
set local role authenticated;
select ok((select ar_account_as_of = data_read_at and ar_account_as_of <> last_normalized_at and ar_account_as_of is not null from core.finance_overview('PKG')), 'C: the as-of is the read time of the lane''s last normalizer run (data_read_at), not its processing time');
select is((select pg_typeof(ar_account_balance)::text || ',' || pg_typeof(ar_account_difference)::text || ',' || pg_typeof(ar_account_as_of)::text from core.finance_overview('PKG')), 'numeric,numeric,timestamp with time zone', 'C: numeric and timestamptz columns');
select is((select count(*)::int from core.finance_overview('PKG')), 1, 'C: one row');
reset role;
-- no_ar_account: the lane's A/R accounts all inactive
update fin.accounts set active = false where lane_id = 'PKG' and source_id in ('r-1', 'r-2');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason || '/' || (ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null)::text from core.finance_overview('PKG')), 'no_ar_account/true', 'C: no active A/R account: no_ar_account and no figure (never a zero)');
reset role;
update fin.accounts set active = true where lane_id = 'PKG' and source_id in ('r-1', 'r-2');
-- unreadable: a null balance
update fin.accounts set current_balance = null where lane_id = 'PKG' and source_id = 'r-2';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason || '/' || (ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null)::text from core.finance_overview('PKG')), 'unreadable/true', 'C: a null balance: unreadable and no figure');
reset role;
update fin.accounts set current_balance = 50.10 where lane_id = 'PKG' and source_id = 'r-2';
-- not_verified_yet (security review, HIGH): the normalizer does not write exclusion_marks yet. An invoice dropped for a payroll reason is filed as deleted, the
-- count says 0, and without this reason the difference would be minus its balance. Fixture: a tombstoned Invoice (deleted) whose record is gone from fin.invoices.
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 0}' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason || '/' || (ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null)::text || '/' || ar_total from core.finance_overview('PKG')), 'not_verified_yet/true/500.25',
          'C, the leak case: the run says 0 dropped invoices but has no exclusion_marks key: not_verified_yet, the three figures are null');
select is((select core.finance_exclusion_marks_ready('PKG')), false, 'C: the helper says not ready');
reset role;
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 3}' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason from core.finance_overview('PKG')), 'not_verified_yet', 'C: a count without the key is not trusted either: not_verified_yet');
reset role;
-- two current connections, only one run has the key
insert into core.connections (id, lane_id, provider, external_account_id, status, last_sync_at) values
  ('00000000-0000-4000-8000-000000004405', 'PKG', 'quickbooks', '8800000000445', 'active', now() - interval '1 hour');
insert into fin.normalize_runs (lane_id, connection_id, class_tracking, class_fallback, counts, started_at, finished_at)
values ('PKG', '00000000-0000-4000-8000-000000004405', false, false, '{"dead_invoices_sensitive": 0, "exclusion_marks": true}', now() - interval '3 hours', now() - interval '2 hours 59 minutes');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason from core.finance_overview('PKG')), 'not_verified_yet', 'C: two current connections, only one run has the key: not_verified_yet');
reset role;
delete from fin.normalize_runs where connection_id = '00000000-0000-4000-8000-000000004405';
delete from core.connections where id = '00000000-0000-4000-8000-000000004405';
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 0, "exclusion_marks": true}' where lane_id = 'PKG';
-- withheld: invoices were dropped for a payroll, employee or excluded-person reason
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 2, "exclusion_marks": true}' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason || '/' || (ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null)::text || '/' || ar_total from core.finance_overview('PKG')), 'withheld/true/500.25', 'C: dropped invoices: withheld, the three figures are null, the invoices total is still shown');
reset role;
-- a run without the count is not readable either (fail closed)
update fin.normalize_runs set counts = '{"exclusion_marks": true}' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason from core.finance_overview('PKG')), 'withheld', 'C: a run with the marker but without the dropped-invoice count: withheld (fail closed)');
reset role;
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 0, "exclusion_marks": true}' where lane_id = 'PKG';
-- not_one_company: mapping mode file_class (it beats withheld; here the counts are clean, the mode alone decides)
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config || '{"qbo": {"entity_mapping_mode": "file_class"}}'::jsonb from core.lane_config_current where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason || '/' || (ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null)::text from core.finance_overview('PKG')), 'not_one_company/true', 'C: mapping mode file_class: not_one_company, no figure');
reset role;
-- order of the reasons: withheld AND file_class: not_one_company wins
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 1, "exclusion_marks": true}' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason from core.finance_overview('PKG')), 'not_one_company', 'C: reason order: not_one_company before withheld');
reset role;
-- several_connections: a second CURRENT connection; it wins over every other reason
insert into core.connections (id, lane_id, provider, external_account_id, status, last_sync_at) values
  ('00000000-0000-4000-8000-000000004404', 'PKG', 'quickbooks', '8800000000444', 'active', now() - interval '1 hour');
insert into fin.normalize_runs (lane_id, connection_id, class_tracking, class_fallback, counts, started_at, finished_at)
values ('PKG', '00000000-0000-4000-8000-000000004404', false, false, '{"dead_invoices_sensitive": 0, "exclusion_marks": true}', now() - interval '3 hours', now() - interval '2 hours 59 minutes');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_reason || '/' || (ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null)::text from core.finance_overview('PKG')), 'several_connections/true', 'C: two current connections: several_connections (before every other reason)');
reset role;
delete from fin.normalize_runs where connection_id = '00000000-0000-4000-8000-000000004404';
delete from core.connections where id = '00000000-0000-4000-8000-000000004404';
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 0, "exclusion_marks": true}' where lane_id = 'PKG';
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, config - 'qbo' from core.lane_config_current where lane_id = 'PKG';
-- a disconnected connection is not counted as "several"
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_balance from core.finance_overview('PKG')), 450.10::numeric, 'C: a disconnected connection (and its A/R account) is not counted: 450.10 again');
reset role;

-- C: states other than ok carry the four columns null
update core.connections set status = 'disconnected' where id = '00000000-0000-4000-8000-000000004401';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || (ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null and ar_account_reason is null)::text from core.finance_overview('PKG')), 'not_connected/true', 'C: not_connected: the four columns are null');
reset role;
update core.connections set status = 'active' where id = '00000000-0000-4000-8000-000000004401';

-- C: denial
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || (ar_total is null and ar_account_balance is null and ar_account_difference is null and ar_account_as_of is null and ar_account_reason is null and reports = '[]'::jsonb)::text from core.finance_overview('APK')), 'no_access/true',
          'C, cross-lane: a PKG finance reader asking for APK gets no_access and not the A/R account balance of APK');
reset role;
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || (ar_account_balance is null and ar_account_reason is null)::text from core.finance_overview('PKG')), 'no_access/true', 'C, cross-lane (reverse): an APK finance reader asking for PKG gets no_access');
select is((select ar_account_balance from core.finance_overview('APK')), 5555.00::numeric, 'C, positive control: the APK reader gets APK''s own A/R account balance (5555.00)');
select is((select ar_account_difference from core.finance_overview('APK')), 1445.00::numeric, 'C: and APK''s difference (7000.00 - 5555.00)');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select state || '/' || (ar_account_balance is null and ar_account_reason is null)::text from core.finance_overview('PKG')), 'no_access/true', 'C, AAL1: no_access, nothing');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select state || '/' || (ar_account_balance is null and ar_account_reason is null)::text from core.finance_overview('PKG')), 'no_access/true', 'C, no finance view: no_access, nothing');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select ar_account_balance from core.finance_overview('PKG')), 450.10::numeric, 'C, positive control: a viewer with the finance view reads the figure');
reset role;
set local role anon;
select is(pg_temp.refusal($$select * from core.finance_overview('PKG')$$), '42501', 'C, anon: finance_overview is refused');
reset role;

-- C: the helper behind not_verified_yet answers one boolean, only for a finance reader of that lane at AAL2
update fin.normalize_runs set counts = '{"dead_invoices_sensitive": 0, "exclusion_marks": true}' where lane_id in ('PKG', 'APK');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(core.finance_exclusion_marks_ready('PKG'), true, 'C helper: ready when the latest run of every current connection has the key (positive control)');
select is(core.finance_exclusion_marks_ready('APK'), false, 'C helper, cross-lane: a PKG finance reader asking for APK (which is ready) gets false');
select throws_ok($$select core.finance_exclusion_marks_ready(null)$$, '22004', null, 'C helper: a lane is required');
reset role;
select pg_temp.claims('outsider@example.test', 'aal2');
set local role authenticated;
select is(core.finance_exclusion_marks_ready('APK'), true, 'C helper, positive control: the APK reader gets true for APK');
select is(core.finance_exclusion_marks_ready('PKG'), false, 'C helper, cross-lane (reverse): the APK reader asking for PKG gets false');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is(core.finance_exclusion_marks_ready('PKG'), false, 'C helper, AAL1: false');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is(core.finance_exclusion_marks_ready('PKG'), false, 'C helper, no finance view: false');
reset role;
set local role anon;
select is(pg_temp.refusal($$select core.finance_exclusion_marks_ready('PKG')$$), '42501', 'C helper, anon: refused');
reset role;

select * from finish();
rollback;
