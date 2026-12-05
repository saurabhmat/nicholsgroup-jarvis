-- T-368: the `teams` AI policy category. Covered: the check constraint accepts it and still refuses an unknown name; no lane has it after the migration (seed state);
-- core.ai_tool_gate accepts it (allowed only for a lane whose policy lists it; category_denied otherwise) and still refuses 'web' and an unknown name;
-- core.ai_chat_turn and core.ai_tool_categories pass it on only for the lane whose policy has it and only to a caller who gets categories today
-- (cross-lane: a member of another company never sees it; AAL1, viewer, admin_technical and outsider get nothing).
-- Not run by the builder (T-368): the lead runs `pnpm test:db`.
begin;
select plan(21);
\ir helpers/lane_rls.psql

update core.lanes set enabled = true where code in ('APK', 'PKI');
delete from core.memberships where lane_id = 'APK' and user_id = pg_temp.uid('owner@example.test');
delete from core.ai_chat_rate;

create function pg_temp.gate(p_email text, p_lane text, p_view text, p_category text, p_aal text default 'aal2')
returns text language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.claims(p_email, p_aal);
  set local role authenticated;
  v := core.ai_tool_gate(p_lane, p_view, p_category);
  reset role;
  return case when (v ->> 'allowed')::boolean then 'allowed' else v ->> 'reason' end;
end;
$$;
create function pg_temp.turn_cats(p_email text, p_lane text, p_aal text default 'aal2') returns text language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.claims(p_email, p_aal);
  set local role authenticated;
  v := core.ai_chat_turn(p_lane);
  reset role;
  return case when (v ->> 'allowed')::boolean then (select string_agg(c, ',' order by c) from jsonb_array_elements_text(v -> 'categories') c) else v ->> 'reason' end;
end;
$$;
create function pg_temp.cats(p_email text, p_lane text, p_aal text default 'aal2') returns text[] language plpgsql as $$
declare v text[];
begin
  perform pg_temp.claims(p_email, p_aal);
  set local role authenticated;
  v := core.ai_tool_categories(p_lane);
  reset role;
  return v;
end;
$$;

-- ---------------------------------------------------------------- the constraint, and the seed state
select is((select count(*)::int from core.lane_policies where 'teams' = any (llm_allowed_categories)), 0, 'after the migration and the seed no lane has the teams category');
select lives_ok($$update core.lane_policies set llm_allowed_categories = array['email', 'calendar', 'docs', 'finance', 'finance_summary', 'tasks', 'brain_import', 'web', 'teams'] where lane_id = 'PKI'$$,
  'the constraint accepts teams and keeps every earlier category');
select throws_ok($$update core.lane_policies set llm_allowed_categories = array['email', 'teams_write'] where lane_id = 'PKI'$$, '23514', null, 'an unknown category is still refused');

-- PKG: email only. APK: teams only (and its owner is not a PKG member).
update core.lane_policies set llm_allowed_categories = array['email'] where lane_id = 'PKG';
update core.lane_policies set llm_allowed_categories = array['teams'] where lane_id = 'APK';
update core.lane_policies set llm_allowed_categories = array['email'] where lane_id = 'PKI';

-- ---------------------------------------------------------------- the gate
select is(pg_temp.gate('owner@example.test', 'PKG', 'own_mail', 'teams'), 'category_denied', 'a lane whose policy lacks teams: the gate says category_denied (not invalid category)');
select throws_ok($$select pg_temp.gate('owner@example.test', 'PKG', 'own_mail', 'teams_write')$$, '22023', 'invalid category', 'an unknown category is still refused by the gate');
select throws_ok($$select pg_temp.gate('owner@example.test', 'PKG', 'own_mail', 'web')$$, '22023', 'invalid category', 'web is still not an assistant category');
update core.lane_policies set llm_allowed_categories = array['email', 'teams'] where lane_id = 'PKG';
select is(pg_temp.gate('owner@example.test', 'PKG', 'own_mail', 'teams'), 'allowed', 'a lane whose policy lists teams: allowed for the owner at AAL2');
select is(pg_temp.gate('owner@example.test', 'PKG', 'own_mail', 'teams', 'aal1'), 'mfa_required', 'AAL1 is refused');
select is(pg_temp.gate('owner@example.test', 'APK', 'own_mail', 'teams'), 'not_member', 'cross-lane: the owner of PKG is refused in APK even though APK lists teams');
select is(pg_temp.gate('admin-technical@example.test', 'PKG', 'own_mail', 'teams'), 'role_denied', 'admin_technical is refused');
select is(pg_temp.gate('viewer@example.test', 'PKG', 'own_mail', 'teams'), 'view_denied', 'a viewer without the assistant view is refused');

-- ---------------------------------------------------------------- the chat turn and the categories
select is(pg_temp.turn_cats('owner@example.test', 'PKG'), 'email,teams', 'ai_chat_turn passes teams on for the lane whose policy lists it');
update core.lane_policies set llm_allowed_categories = array['email'] where lane_id = 'PKG';
select is(pg_temp.turn_cats('owner@example.test', 'PKG'), 'email', 'ai_chat_turn does not return teams for a lane whose policy lacks it (another company policy does not leak)');
update core.lane_policies set llm_allowed_categories = array['teams'] where lane_id = 'PKG';
select is(pg_temp.turn_cats('owner@example.test', 'PKG'), 'teams', 'a lane with only teams opens the chat with that one category');
select is(pg_temp.cats('owner@example.test', 'PKG'), array['teams']::text[], 'ai_tool_categories returns teams for the owner of that lane');
select is(pg_temp.cats('owner@example.test', 'APK'), '{}'::text[], 'cross-lane: ai_tool_categories returns nothing for APK to a non-member (its teams category does not leak)');
select is(pg_temp.cats('owner@example.test', 'PKG', 'aal1'), '{}'::text[], 'AAL1 gets none');
select is(pg_temp.cats('viewer@example.test', 'PKG'), '{}'::text[], 'a viewer gets none');
select is(pg_temp.cats('admin-technical@example.test', 'PKG'), '{}'::text[], 'admin_technical gets none');

-- ---------------------------------------------------------------- the category is per company, not per membership
-- The same person is a member of BOTH companies (owner of PKG and of APK); only APK lists teams. The gate answers per company.
insert into core.memberships (user_id, lane_id, role) values (pg_temp.uid('owner@example.test'), 'APK', 'owner');
update core.lane_policies set llm_allowed_categories = array['email'] where lane_id = 'PKG';
select is(pg_temp.gate('owner@example.test', 'PKG', 'own_mail', 'teams'), 'category_denied', 'a member of both companies: PKG does not list teams, so its gate says category_denied');
select is(pg_temp.gate('owner@example.test', 'APK', 'own_mail', 'teams'), 'allowed', 'the same person in APK, which lists teams: allowed (the category follows the company, not the membership)');

select * from finish();
rollback;
