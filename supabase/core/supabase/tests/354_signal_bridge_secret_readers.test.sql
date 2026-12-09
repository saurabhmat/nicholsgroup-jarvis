-- T-394 (docs/specs/signal.md 4.3, 9.3): the functions around the company's bridge secrets: core.signal_bridge_secrets_read (service role only, the one function that returns a secret),
-- ..._forget_previous (service role only), ..._remove and ..._status (owner or admin_technical at AAL2; status never returns a value). Companies AA and BB, example.test, made-up values.
-- Every denial has a positive control. Cross-company: the owner of BB cannot remove or read the status of AA; a read for BB never returns AA's values.
begin;
select plan(47);
\ir helpers/lane_rls.psql

create function pg_temp.svc() returns text language sql as $$ select set_config('request.jwt.claims', '{"role":"service_role"}', true); $$;

insert into core.lanes (code, name, data_plane, enabled) values ('AA', 'Alpha Test', 'core', true), ('BB', 'Beta Test', 'core', true), ('CC', 'Gamma Off', 'core', false);
insert into core.lane_policies (lane_id) values ('AA'), ('BB'), ('CC');
insert into core.lane_config (lane_id, version, config) values
  ('AA', 1, '{"signal":{"bridge":{"id":"bridge-1","url":"https://bridge.example.test"}}}'),
  ('BB', 1, '{"signal":{"bridge":{"id":"bridge-2","url":"https://bridge-two.example.test"}}}'),
  ('CC', 1, '{}');
insert into core.memberships (lane_id, user_id, role, views) values
  ('AA', pg_temp.uid('owner@example.test'), 'owner', '{}'), ('AA', pg_temp.uid('admin-technical@example.test'), 'admin_technical', '{}'), ('AA', pg_temp.uid('viewer@example.test'), 'viewer', '{}'),
  ('BB', pg_temp.uid('finance-operator@example.test'), 'owner', '{}');

-- ---------------------------------------------------------------- grants and definitions
select ok(has_function_privilege('service_role', 'core.signal_bridge_secrets_read(text)', 'execute') and not has_function_privilege('authenticated', 'core.signal_bridge_secrets_read(text)', 'execute') and not has_function_privilege('anon', 'core.signal_bridge_secrets_read(text)', 'execute'), 'the reader of the secrets: service_role only');
select ok(has_function_privilege('service_role', 'core.signal_bridge_secrets_forget_previous(text)', 'execute') and not has_function_privilege('authenticated', 'core.signal_bridge_secrets_forget_previous(text)', 'execute') and not has_function_privilege('anon', 'core.signal_bridge_secrets_forget_previous(text)', 'execute'), 'forget_previous: service_role only');
select ok(has_function_privilege('authenticated', 'core.signal_bridge_secrets_remove(text)', 'execute') and not has_function_privilege('service_role', 'core.signal_bridge_secrets_remove(text)', 'execute') and not has_function_privilege('anon', 'core.signal_bridge_secrets_remove(text)', 'execute'), 'remove: authenticated only');
select ok(has_function_privilege('authenticated', 'core.signal_bridge_secrets_status(text)', 'execute') and not has_function_privilege('service_role', 'core.signal_bridge_secrets_status(text)', 'execute') and not has_function_privilege('anon', 'core.signal_bridge_secrets_status(text)', 'execute'), 'status: authenticated only');
select ok((select bool_and(p.prosecdef and p.proconfig = array['search_path=""']) from pg_proc p where p.oid in ('core.signal_bridge_secrets_read(text)'::regprocedure, 'core.signal_bridge_secrets_forget_previous(text)'::regprocedure, 'core.signal_bridge_secrets_remove(text)'::regprocedure, 'core.signal_bridge_secrets_status(text)'::regprocedure)), 'all four are security definer with an empty search_path');
select is((select string_agg(a, ',' order by a) from (select unnest(proargnames[array_length(proargtypes::oid[], 1) + 1:]) a from pg_proc where oid = 'core.signal_bridge_secrets_status(text)'::regprocedure) x), 'bridge_id,created_at,has_secrets,previous_valid_until', 'status returns no value column');

-- ---------------------------------------------------------------- nothing stored yet
select pg_temp.svc();
set local role service_role;
select is((select count(*)::int from core.signal_bridge_secrets_read('AA')), 0, 'no secrets stored: the reader returns no row');
select is(core.signal_bridge_secrets_forget_previous('AA'), 0, 'nothing to forget');
select throws_ok($$select * from core.signal_bridge_secrets_read('CC')$$, '42501', null, 'a disabled company: refused');
select throws_ok($$select * from core.signal_bridge_secrets_read(null)$$, '42501', null, 'no company: refused');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select has_secrets from core.signal_bridge_secrets_status('AA')), false, 'status before storing: no secrets');
select is(core.signal_bridge_secrets_remove('AA'), 0, 'remove with nothing stored returns 0');
reset role;

-- ---------------------------------------------------------------- store, then read
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('a', 43), repeat('b', 43))$$, 'AA stores a pair');
select is((select has_secrets || '/' || bridge_id || '/' || (created_at is not null) || '/' || (previous_valid_until is null) from core.signal_bridge_secrets_status('AA')), 'true/bridge-1/true/true', 'status: secrets exist, bridge id, created, no previous pair');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.signal_bridge_secret_store('BB', 'bridge-2', repeat('x', 43), repeat('y', 43))$$, 'BB stores its own pair');
reset role;
select pg_temp.svc();
set local role service_role;
select is((select string_agg(direction || ':' || generation || ':' || secret, ',' order by direction) from core.signal_bridge_secrets_read('AA')), 'from:current:' || repeat('b', 43) || ',to:current:' || repeat('a', 43), 'the reader gives AA the current pair');
select is((select count(*)::int from core.signal_bridge_secrets_read('BB') where secret in (repeat('a', 43), repeat('b', 43))), 0, 'cross-company: a read for BB never returns AA''s values');
select is((select string_agg(direction || ':' || secret, ',' order by direction) from core.signal_bridge_secrets_read('BB')), 'from:' || repeat('y', 43) || ',to:' || repeat('x', 43), 'control: BB gets its own pair');
reset role;

-- ---------------------------------------------------------------- replace: the previous pair is read for 30 minutes
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.signal_bridge_secret_store('AA', 'bridge-1', repeat('c', 43), repeat('d', 43))$$, 'AA replaces the pair');
select is((select (previous_valid_until between now() + interval '29 minutes' and now() + interval '31 minutes')::text from core.signal_bridge_secrets_status('AA')), 'true', 'status: the previous pair is accepted for about 30 minutes');
reset role;
select pg_temp.svc();
set local role service_role;
select is((select string_agg(generation || ':' || direction || ':' || secret, ',' order by generation, direction) from core.signal_bridge_secrets_read('AA')),
  'current:from:' || repeat('d', 43) || ',current:to:' || repeat('c', 43) || ',previous:from:' || repeat('b', 43) || ',previous:to:' || repeat('a', 43), 'the reader gives the current and the previous pair');
select is(core.signal_bridge_secrets_forget_previous('AA'), 0, 'forget_previous does nothing while the 30 minutes run');
reset role;
update core.signal_bridge_secrets set valid_until = now() - interval '1 minute' where lane_id = 'AA' and generation = 'previous';
select pg_temp.svc();
set local role service_role;
select is((select count(*)::int from core.signal_bridge_secrets_read('AA')), 2, 'after valid_until the reader returns the current pair only, even before it is forgotten');
select is(core.signal_bridge_secrets_forget_previous('AA'), 2, 'forget_previous forgets the expired pair');
select is(core.signal_bridge_secrets_forget_previous('AA'), 0, '...and is repeatable');
reset role;
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'AA') || '/' || (select count(*)::int from vault.decrypted_secrets where name like 'signal_bridge:AA:%'), '2/2', 'two rows and two Vault secrets remain');
select is((select count(*)::int from vault.decrypted_secrets where decrypted_secret in (repeat('a', 43), repeat('b', 43))), 0, 'the previous values are gone from the Vault');
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'BB'), 2, 'BB was untouched by AA''s forget');

-- ---------------------------------------------------------------- denials
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select * from core.signal_bridge_secrets_read('AA')$$, '42501', null, 'an owner cannot read the secrets back (authenticated has no execute)');
select throws_ok($$select core.signal_bridge_secrets_forget_previous('AA')$$, '42501', null, 'an owner cannot call forget_previous');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select * from core.signal_bridge_secrets_status('AA')$$, '42501', null, 'a viewer cannot read the status');
select throws_ok($$select core.signal_bridge_secrets_remove('AA')$$, '42501', null, 'a viewer cannot remove');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select * from core.signal_bridge_secrets_status('AA')$$, '42501', null, 'cross-company: the owner of BB cannot read the status of AA');
select throws_ok($$select core.signal_bridge_secrets_remove('AA')$$, '42501', null, 'cross-company: the owner of BB cannot remove AA''s secrets');
select is((select has_secrets from core.signal_bridge_secrets_status('BB')), true, 'control: the owner of BB reads BB''s own status');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal1');
set local role authenticated;
select throws_ok($$select * from core.signal_bridge_secrets_status('AA')$$, '42501', null, 'AAL1: status refused');
select throws_ok($$select core.signal_bridge_secrets_remove('AA')$$, '42501', null, 'AAL1: remove refused');
reset role;
set local role anon;
select throws_ok($$select core.signal_bridge_secrets_remove('AA')$$, '42501', null, 'anon cannot remove');
select throws_ok($$select * from core.signal_bridge_secrets_read('AA')$$, '42501', null, 'anon cannot read');
reset role;
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'AA'), 2, 'after all the refusals AA still holds its pair');

-- ---------------------------------------------------------------- remove
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is(core.signal_bridge_secrets_remove('AA'), 2, 'admin_technical removes AA''s secrets: two forgotten');
select is((select has_secrets from core.signal_bridge_secrets_status('AA')), false, 'status afterwards: none');
select is(core.signal_bridge_secrets_remove('AA'), 0, 'a second remove returns 0');
reset role;
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'AA') || '/' || (select count(*)::int from vault.secrets where name like 'signal_bridge:AA:%'), '0/0', 'no row and no Vault secret of AA remain');
select is((select count(*)::int from core.signal_bridge_secrets where lane_id = 'BB'), 2, 'BB''s pair is still there');
select is((select count(*)::int from audit.events where action = 'signal.bridge_secrets_removed' and target = 'bridge:bridge-1'), 1, 'one audit row for the remove, naming the bridge id only');
select is((select count(*)::int from audit.events where action like 'signal.bridge%' and (metadata::text ~ '[a-f]{20}' or target ~ '[a-f]{20}')), 0, 'no audit row holds a secret');

select * from finish();
rollback;
