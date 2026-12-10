-- T-403 (D-129): a company's own Microsoft apps. core.microsoft_app_secrets (private map to Vault secret ids), core.microsoft_app_secret_store (owner or admin_technical at AAL2),
-- core.microsoft_app_secrets_status (same people; never a value), core.microsoft_app_secret_read (service role only, the one function that returns the value).
-- Companies AA (settings name both apps), BB (names none) and CC (names the mail app only), example.test, made-up values. Every denial has a positive control.
begin;
select plan(44);
\ir helpers/lane_rls.psql

create function pg_temp.svc() returns text language sql as $$ select set_config('request.jwt.claims', '{"role":"service_role"}', true); $$;

insert into core.lanes (code, name, data_plane, enabled) values ('AA', 'Alpha Test', 'core', true), ('BB', 'Beta Test', 'core', true), ('CC', 'Gamma Test', 'core', true), ('DD', 'Delta Off', 'core', false);
insert into core.lane_policies (lane_id) values ('AA'), ('BB'), ('CC'), ('DD');
insert into core.lane_config (lane_id, version, config) values
  ('AA', 1, '{"microsoft":{"tenant_ids":["11111111-1111-4111-8111-111111111111"],"app_client_id":"22222222-2222-4222-8222-222222222222"},"teams":{"tenant_ids":["11111111-1111-4111-8111-111111111111"],"allowed_domains":["example.test"],"app_client_id":"33333333-3333-4333-8333-333333333333"}}'),
  ('BB', 1, '{}'),
  ('CC', 1, '{"microsoft":{"tenant_ids":["44444444-4444-4444-8444-444444444444"],"app_client_id":"55555555-5555-4555-8555-555555555555"}}'),
  ('DD', 1, '{"microsoft":{"tenant_ids":["44444444-4444-4444-8444-444444444444"],"app_client_id":"66666666-6666-4666-8666-666666666666"}}');
insert into core.memberships (lane_id, user_id, role, views) values
  ('AA', pg_temp.uid('owner@example.test'), 'owner', '{}'), ('AA', pg_temp.uid('admin-technical@example.test'), 'admin_technical', '{}'), ('AA', pg_temp.uid('viewer@example.test'), 'viewer', '{}'),
  ('BB', pg_temp.uid('finance-operator@example.test'), 'owner', '{}');

-- ---------------------------------------------------------------- schema, grants, definitions
select ok((select relrowsecurity from pg_class where oid = 'core.microsoft_app_secrets'::regclass), 'RLS is on for the secret map');
select ok(not has_any_column_privilege('authenticated', 'core.microsoft_app_secrets', 'select, insert, update, references') and not has_any_column_privilege('anon', 'core.microsoft_app_secrets', 'select, insert, update, references')
          and not has_any_column_privilege('service_role', 'core.microsoft_app_secrets', 'select, insert, update, references') and not has_table_privilege('authenticated', 'core.microsoft_app_secrets', 'delete, truncate'), 'the map is private: no grant to authenticated, anon or service_role');
select is((select count(*)::int from pg_policy where polrelid = 'core.microsoft_app_secrets'::regclass), 0, 'the map has no policy');
select ok(has_function_privilege('authenticated', 'core.microsoft_app_secret_store(text, text, text)', 'execute') and not has_function_privilege('service_role', 'core.microsoft_app_secret_store(text, text, text)', 'execute') and not has_function_privilege('anon', 'core.microsoft_app_secret_store(text, text, text)', 'execute'), 'store: authenticated only');
select ok(has_function_privilege('authenticated', 'core.microsoft_app_secrets_status(text)', 'execute') and not has_function_privilege('service_role', 'core.microsoft_app_secrets_status(text)', 'execute') and not has_function_privilege('anon', 'core.microsoft_app_secrets_status(text)', 'execute'), 'status: authenticated only');
select ok(has_function_privilege('service_role', 'core.microsoft_app_secret_read(text, text)', 'execute') and not has_function_privilege('authenticated', 'core.microsoft_app_secret_read(text, text)', 'execute') and not has_function_privilege('anon', 'core.microsoft_app_secret_read(text, text)', 'execute'), 'read: service_role only (authenticated can never read the value)');
select ok((select bool_and(p.prosecdef and p.proconfig = array['search_path=""']) from pg_proc p where p.oid in ('core.microsoft_app_secret_store(text, text, text)'::regprocedure, 'core.microsoft_app_secrets_status(text)'::regprocedure, 'core.microsoft_app_secret_read(text, text)'::regprocedure)), 'all three are security definer with an empty search_path');
select is((select string_agg(a, ',' order by a) from (select unnest(proargnames[array_length(proargtypes::oid[], 1) + 1:]) a from pg_proc where oid = 'core.microsoft_app_secrets_status(text)'::regprocedure) x), 'is_set,kind,set_at', 'status returns no value column');

-- ---------------------------------------------------------------- nothing stored yet
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select string_agg(kind || ':' || is_set::text, ',' order by kind) from core.microsoft_app_secrets_status('AA')), 'microsoft:false,teams:false', 'status before: nothing stored for either app');
reset role;
select pg_temp.svc();
set local role service_role;
select is(core.microsoft_app_secret_read('AA', 'microsoft'), null, 'read before: null (no secret, the connector refuses; it never falls back)');
reset role;

-- ---------------------------------------------------------------- store (admin_technical), read, status
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', 'fake-secret-1')$$, 'admin_technical stores the mail app secret');
reset role;
select is((select count(*)::int from core.microsoft_app_secrets where lane_id = 'AA' and kind = 'microsoft'), 1, 'one map row');
select ok((select d.decrypted_secret = 'fake-secret-1' from core.microsoft_app_secrets s join vault.decrypted_secrets d on d.id = s.vault_secret_id where s.lane_id = 'AA' and s.kind = 'microsoft'), 'the Vault holds the value given');
select is((select set_by from core.microsoft_app_secrets where lane_id = 'AA' and kind = 'microsoft'), pg_temp.uid('admin-technical@example.test'), 'set_by is the person');
select pg_temp.svc();
set local role service_role;
select is(core.microsoft_app_secret_read('AA', 'microsoft'), 'fake-secret-1', 'the service role reads it');
select is(core.microsoft_app_secret_read('AA', 'teams'), null, 'the Teams app of the same company has none (kinds do not mix)');
select is(core.microsoft_app_secret_read('BB', 'microsoft'), null, 'cross-company: a read for BB never returns AA''s value');
select throws_ok($$select core.microsoft_app_secret_read('DD', 'microsoft')$$, '42501', null, 'a disabled company is refused');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.microsoft_app_secret_store('AA', 'teams', 'fake-secret-teams')$$, 'the owner stores the Teams app secret');
select is((select string_agg(kind || ':' || is_set::text, ',' order by kind) from core.microsoft_app_secrets_status('AA')), 'microsoft:true,teams:true', 'status after: both stored');
select ok((select bool_and(set_at between now() - interval '1 minute' and now() + interval '1 minute') from core.microsoft_app_secrets_status('AA')), 'status has the time');
reset role;

-- ---------------------------------------------------------------- replace
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select lives_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', 'fake-secret-2')$$, 'the owner replaces the mail app secret');
reset role;
select is((select count(*)::int from core.microsoft_app_secrets where lane_id = 'AA'), 2, 'still one row per kind');
select is((select count(*)::int from vault.secrets where name like 'microsoft_app:AA:%'), 2, 'the old Vault secret is deleted on a replace');
select is((select count(*)::int from vault.decrypted_secrets where name like 'microsoft_app:AA:%' and decrypted_secret = 'fake-secret-1'), 0, '...the first value is gone from the Vault');
select pg_temp.svc();
set local role service_role;
select is(core.microsoft_app_secret_read('AA', 'microsoft'), 'fake-secret-2', 'the service role reads the new value');
reset role;

-- ---------------------------------------------------------------- denials, each with a control
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', 'fake-secret-3')$$, '42501', null, 'a viewer cannot store');
select throws_ok($$select * from core.microsoft_app_secrets_status('AA')$$, '42501', null, 'a viewer cannot read the status');
select throws_ok($$select * from core.microsoft_app_secrets$$, '42501', null, 'a viewer cannot read the map');
select throws_ok($$select core.microsoft_app_secret_read('AA', 'microsoft')$$, '42501', null, 'authenticated cannot call the reader');
reset role;
select pg_temp.claims('finance-operator@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', 'fake-secret-3')$$, '42501', null, 'cross-company: the owner of BB cannot store for AA');
select throws_ok($$select * from core.microsoft_app_secrets_status('AA')$$, '42501', null, 'cross-company: the owner of BB cannot read AA''s status');
select throws_ok($$select core.microsoft_app_secret_store('BB', 'microsoft', 'fake-secret-3')$$, '22023', null, 'control: for their own company the call passes the role check and stops at the settings (BB names no app)');
select lives_ok($$select * from core.microsoft_app_secrets_status('BB')$$, 'control: the owner of BB reads BB''s status');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal1');
set local role authenticated;
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', 'fake-secret-3')$$, '42501', null, 'AAL1: refused');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', '')$$, '22023', null, 'an empty value is refused');
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', 'has a space')$$, '22023', null, 'a value with a space is refused');
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', repeat('a', 257))$$, '22023', null, 'a value over 256 characters is refused');
select lives_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', repeat('a', 256))$$, 'control: 256 characters are accepted');
select throws_ok($$select core.microsoft_app_secret_store('AA', 'other', 'fake-secret-3')$$, '22023', null, 'an unknown kind is refused');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', null)$$, '42501', null, 'a null value is refused');
reset role;
set local role anon;
select throws_ok($$select core.microsoft_app_secret_store('AA', 'microsoft', 'fake-secret-3')$$, '42501', null, 'anon cannot call it');
reset role;
select is((select count(*)::int from audit.events where action like 'microsoft.app_secret%' and (metadata::text ~ 'fake-secret|aaaaaaaaaa' or target ~ 'fake-secret|aaaaaaaaaa')), 0, 'no audit row holds a secret');
select is((select string_agg(action || ' ' || target, ',' order by id) from audit.events where action like 'microsoft.app_secret%' and lane_id = 'AA'), 'microsoft.app_secret_stored app:microsoft,microsoft.app_secret_stored app:teams,microsoft.app_secret_replaced app:microsoft,microsoft.app_secret_replaced app:microsoft', 'the audit rows name the kind only');

select * from finish();
rollback;
