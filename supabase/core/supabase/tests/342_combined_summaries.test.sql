-- T-320: brief.combined_summaries (one copy per company of a paragraph across the companies a person owns), core.combined_summary_save_own,
-- core.combined_summary_latest, brief.combined_summaries_purge, and the claim kind 'combined' (brief.briefing_claim, core.briefing_claim_combined).
-- Personas: owner@example.test is owner in PKG, APK and NC (APK and NC are enabled here, all three policies are 'summary'); admin-technical is
-- admin_technical in PKG; viewer is a viewer in PKG. Everything is synthetic and rolled back.
-- Covered: shape, grants, the one SELECT policy; own row read; another user's row denied; CROSS-LANE denial (a row listing a lane the reader is no longer
-- member of, no longer has own_mail in, or that is disabled is not selectable and not counted; a row listing a lane the reader never belonged to);
-- AAL1, expired, anon denied; the save function (owner only, policy, sources, lane list shape, content, open claim, closes the claim, 24 hours);
-- direct DML refused; the guard trigger for service_role; the claim gates (not in the 6 cap, not in run state, 4 per New York day across midnight,
-- the pause, the Regenerate interval, one running); purge.
begin;
select plan(164);
\ir helpers/lane_rls.psql

create temp table ids (k text primary key, id uuid);
grant all on ids to public;
create function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlstate; end $$;
-- Same, with the message: for the good path (a failure shows why) and for the refusals where the reason matters (a 23514 can come from five different checks).
create function pg_temp.refusal_msg(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlstate || ': ' || regexp_replace(replace(sqlerrm, 'brief.combined_summaries: ', ''), '^new row for relation "combined_summaries" violates check constraint "(\w+)".*$', '\1'); end $$;
-- A running combined claim of a persona in a lane (as the claim function would have made it), so a save has its claim.
create function pg_temp.open_claim(p_email text, p_lane text) returns void language sql security definer as $$
  insert into brief.briefing_runs (lane_id, owner_user_id, kind) values (p_lane, pg_temp.uid(p_email), 'combined');
$$;
-- The save as the owner does it, for one lane of a list; the sources are the ids of the owner's briefings in the lane order.
create function pg_temp.save_sql(p_lane text, p_lanes text, p_sources text, p_content text default '{"lines":["One sentence."],"notes":[]}', p_status text default 'ready') returns text language sql as $$
  select format('select core.combined_summary_save_own(%L, %L::uuid, %L::text[], %L::uuid[], %L, %L::jsonb, %L)', p_lane,
                '00000000-0000-4000-8000-0000000c0001', p_lanes, p_sources, p_status, p_content, 'mock');
$$;

-- The same, with a combo id of the caller's choice.
create function pg_temp.save_c(p_combo text, p_lane text, p_lanes text, p_sources text) returns text language sql as $$
  select format('select core.combined_summary_save_own(%L, %L::uuid, %L::text[], %L::uuid[], ''ready'', ''{"lines":["x"]}'', ''mock'')', p_lane, p_combo, p_lanes, p_sources);
$$;

update core.lanes set enabled = true where code in ('APK', 'NC');
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id in ('PKG', 'APK', 'NC');
delete from brief.briefing_runs;
delete from brief.briefings;
delete from brief.combined_summaries;
-- the admin is also a member of APK (a control for the cross-lane rows below)
insert into core.memberships (user_id, lane_id, role) values (pg_temp.uid('admin-technical@example.test'), 'APK', 'admin_technical')
  on conflict do nothing;

-- Saved summaries (the sources): the owner's in NC, APK and PKG; the admin's in PKG; a failed one of the owner's in PKG.
set local role service_role;
insert into ids select 'nc', core.briefing_save('NC', pg_temp.uid('owner@example.test'), 'schedule', 'ready', now() - interval '1 day', now(), '{"lines":["a"]}', '[]', '[]', 'mock');
insert into ids select 'apk', core.briefing_save('APK', pg_temp.uid('owner@example.test'), 'schedule', 'ready', now() - interval '1 day', now(), '{"lines":["a"]}', '[]', '[]', 'mock');
insert into ids select 'pkg', core.briefing_save('PKG', pg_temp.uid('owner@example.test'), 'schedule', 'ready', now() - interval '1 day', now(), '{"lines":["a"]}', '[]', '[]', 'mock');
insert into ids select 'admin_pkg', core.briefing_save('PKG', pg_temp.uid('admin-technical@example.test'), 'schedule', 'ready', now() - interval '1 day', now(), '{"lines":["a"]}', '[]', '[]', 'mock');
insert into ids select 'failed_nc', core.briefing_save('NC', pg_temp.uid('owner@example.test'), 'schedule', 'failed', now() - interval '1 day', now(), '{}', '[]', '[]', 'mock');
insert into ids select 'failed_pkg', core.briefing_save('PKG', pg_temp.uid('owner@example.test'), 'schedule', 'failed', now() - interval '1 day', now(), '{}', '[]', '[]', 'mock');
reset role;
create function pg_temp.id(p_k text) returns text language sql as $$ select id::text from ids where k = p_k $$;
create function pg_temp.src(p_a text, p_b text) returns text language sql as $$ select format('{%s,%s}', pg_temp.id(p_a), pg_temp.id(p_b)) $$;

-- ---------------------------------------------------------------- shape, grants, policy
select has_table('brief', 'combined_summaries', 'brief.combined_summaries exists');
select col_not_null('brief', 'combined_summaries', 'lane_id', 'lane_id is not null');
select col_type_is('brief', 'combined_summaries', 'expires_at', 'timestamp with time zone', 'expires_at is timestamptz');
select col_type_is('brief', 'combined_summaries', 'prepared_at', 'timestamp with time zone', 'prepared_at is timestamptz');
select ok((select relrowsecurity from pg_class where oid = 'brief.combined_summaries'::regclass), 'RLS is on');
select is((select count(*)::int from pg_policy where polrelid = 'brief.combined_summaries'::regclass), 1, 'one policy (no insert, update or delete policy)');
select ok((select polcmd = 'r' and polroles = array[(select oid from pg_roles where rolname = 'authenticated')]::oid[]
                  and pg_get_expr(polqual, polrelid) like '%aal2%' and pg_get_expr(polqual, polrelid) like '%owner_user_id%'
                  and pg_get_expr(polqual, polrelid) like '%own_mail%' and pg_get_expr(polqual, polrelid) like '%lanes <@%' and pg_get_expr(polqual, polrelid) like '%expires_at%'
           from pg_policy where polrelid = 'brief.combined_summaries'::regclass), 'the policy: SELECT, authenticated, aal2 + own row + own_mail in the lane + lanes <@ own_mail lanes + unexpired');
select ok(not has_table_privilege('authenticated', 'brief.combined_summaries', 'insert, update, delete, truncate') and not has_table_privilege('anon', 'brief.combined_summaries', 'select, insert, update, delete')
          and has_table_privilege('service_role', 'brief.combined_summaries', 'select, insert, delete') and not has_table_privilege('service_role', 'brief.combined_summaries', 'update'),
          'append-only grants: authenticated reads only, anon nothing, service_role selects, inserts and deletes but never updates');
select ok(has_function_privilege('authenticated', 'core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text)', 'execute')
          and has_function_privilege('authenticated', 'core.combined_summary_latest(text)', 'execute')
          and has_function_privilege('authenticated', 'core.briefing_claim_combined(text, boolean)', 'execute')
          and has_function_privilege('authenticated', 'core.briefing_claim_combined_release(text, uuid)', 'execute'), 'authenticated: save, latest, claim, release');
select ok(not has_function_privilege('anon', 'core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text)', 'execute')
          and not has_function_privilege('anon', 'core.combined_summary_latest(text)', 'execute')
          and not has_function_privilege('anon', 'core.briefing_claim_combined(text, boolean)', 'execute')
          and not has_function_privilege('anon', 'core.briefing_claim_combined_release(text, uuid)', 'execute')
          and not has_function_privilege('anon', 'brief.combined_lanes_ok(text, text[])', 'execute'), 'anon executes none of them');
select ok(has_function_privilege('service_role', 'brief.combined_summaries_purge(text)', 'execute') and has_function_privilege('service_role', 'core.combined_summaries_purge(text)', 'execute')
          and not has_function_privilege('authenticated', 'brief.combined_summaries_purge(text)', 'execute') and not has_function_privilege('authenticated', 'core.combined_summaries_purge(text)', 'execute')
          and not has_function_privilege('anon', 'core.combined_summaries_purge(text)', 'execute'), 'purge: service_role only');
select ok(not has_function_privilege('authenticated', 'brief.briefing_claim_combined(text, uuid, boolean)', 'execute') and not has_function_privilege('service_role', 'brief.briefing_claim_combined(text, uuid, boolean)', 'execute')
          and not has_function_privilege('authenticated', 'brief.combined_summaries_guard()', 'execute'), 'the internal claim and the guard are callable by no API role');
select ok(coalesce((select bool_and(prosecdef and proconfig = array['search_path=""']) from pg_proc where oid in (
  'core.combined_summary_save_own(text, uuid, text[], uuid[], text, jsonb, text)'::regprocedure, 'core.briefing_claim_combined(text, boolean)'::regprocedure,
  'core.briefing_claim_combined_release(text, uuid)'::regprocedure, 'brief.briefing_claim_combined(text, uuid, boolean)'::regprocedure, 'brief.combined_summaries_guard()'::regprocedure)), false),
  'every new definer function has an empty search_path');
select ok((select not prosecdef and provolatile = 's' and proconfig = array['search_path=""'] from pg_proc where oid = 'core.combined_summary_latest(text)'::regprocedure), 'latest is security invoker (RLS applies), stable, empty search_path');

-- ---------------------------------------------------------------- the lane list shape (the CHECK helper)
select ok(brief.combined_lanes_ok('NC', '{NC,PKG}'), 'a sorted pair containing the row''s lane is valid');
select ok(not brief.combined_lanes_ok('NC', '{PKG,NC}'), 'unsorted is refused');
select ok(not brief.combined_lanes_ok('NC', '{NC,NC,PKG}'), 'a duplicate is refused');
select ok(not brief.combined_lanes_ok('NC', '{NC}'), 'one lane is refused');
select ok(not brief.combined_lanes_ok('A', '{A,B,C,D,E,F,G,H,I}'), 'nine lanes are refused');
select ok(brief.combined_lanes_ok('A', '{A,B,C,D,E,F,G,H}'), 'eight lanes are valid');
select ok(not brief.combined_lanes_ok('PKG', '{APK,NC}'), 'a list without the row''s lane is refused');
select ok(not brief.combined_lanes_ok('NC', '{NC,pkg}') and not brief.combined_lanes_ok('NC', '{NC,TOOLONGCODE}') and not brief.combined_lanes_ok('NC', '{NC,NULL}'::text[]) and not brief.combined_lanes_ok('NC', array['NC', null]), 'lowercase, too-long and null codes are refused');
select ok(not brief.combined_lanes_ok(null, '{NC,PKG}') and not brief.combined_lanes_ok('NC', null) and not brief.combined_lanes_ok('NC', '{}'), 'null and empty are refused');

-- ---------------------------------------------------------------- the save: refusals first (nothing is stored)
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), 'P0001', 'the save needs the caller''s open combined claim (no_open_claim)');
reset role;
select pg_temp.open_claim('owner@example.test', 'PKG');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{PKG,NC}', pg_temp.src('pkg', 'nc'))), '22023', 'an unsorted list is refused');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,NC,PKG}', '{' || pg_temp.id('nc') || ',' || pg_temp.id('nc') || ',' || pg_temp.id('pkg') || '}')), '22023', 'a list with a duplicate is refused');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{PKG}', '{' || pg_temp.id('pkg') || '}')), '22023', 'a one-lane list is refused');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{APK,NC}', pg_temp.src('apk', 'nc'))), '22023', 'a list without p_lane is refused');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,NL,PKG}', '{' || pg_temp.id('nc') || ',' || pg_temp.id('nc') || ',' || pg_temp.id('pkg') || '}')), '42501', 'a list with a lane outside the caller''s lanes (NL is disabled) is refused');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG,ZZ}', '{' || pg_temp.id('nc') || ',' || pg_temp.id('nc') || ',' || pg_temp.id('pkg') || '}')), '42501', 'a list naming a lane the caller is not a member of is refused');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{A,B,C,D,E,F,G,H,I}', '{' || pg_temp.id('nc') || '}')), '42501', 'a nine-lane list is refused');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,pkg}', pg_temp.src('nc', 'pkg'))), '42501', 'lowercase codes are refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'admin_pkg'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'another user''s briefing as the source is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'failed_pkg'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'a failed briefing as the source is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'apk'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'a briefing of another lane as the source is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', '{' || pg_temp.id('nc') || '}')), '23514: the source must be the owner''s own non-failed briefing in this lane', 'the wrong number of sources is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["x"],"replies":[{"text":"hi"}]}')), '23514: reply drafts are never stored here', 'a content with a replies key is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["x"],"attention":[]}')), '23514: combined_summaries_content_check', 'a content with any other key is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '["x"]')), '23514: combined_summaries_content_check', 'a content that is not an object is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["' || repeat('x', 17000) || '"]}')), '23514: combined_summaries_content_check', 'a content over 16384 bytes is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["x"]}', 'partial')), '23514: combined_summaries_status_check', 'a status other than ready or failed is refused');
reset role;
-- M2: EVERY source is verified, in the position of its lane (here position 1 is NC's; the PKG copy's own source in position 2 is fine)
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('admin_pkg', 'pkg'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'M2: another person''s briefing in the OTHER lane''s position is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('failed_nc', 'pkg'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'M2: a failed briefing in the OTHER lane''s position is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', '{' || gen_random_uuid() || ',' || pg_temp.id('pkg') || '}')), '23514: the source must be the owner''s own non-failed briefing in this lane', 'M2: a random uuid in the OTHER lane''s position is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('pkg', 'nc'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'M2: the right briefings in the wrong positions are refused');
-- M3: content items are bounded (constraint combined_summaries_content_check)
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["a","b","c","d","e"]}')), '23514: combined_summaries_content_check', 'M3: five lines are refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["' || repeat('x', 401) || '"]}')), '23514: combined_summaries_content_check', 'M3: a 401-character line is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":[5]}')), '23514: combined_summaries_content_check', 'M3: a non-string line is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":[{"text":"x"}]}')), '23514: combined_summaries_content_check', 'M3: a nested object as a line is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":[],"notes":["Free text, with spaces"]}')), '23514: combined_summaries_content_check', 'M3: free text in notes is refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":[],"notes":["a","b","c","d","e","f","g","h","i"]}')), '23514: combined_summaries_content_check', 'M3: nine notes are refused');
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":[],"notes":[null]}')), '23514: combined_summaries_content_check', 'M3: a null note is refused');
select ok(brief.combined_content_ok(('{"lines":["' || repeat('x', 400) || '","b","c","d"],"notes":["a","b","c","d","e","f","g","h"]}')::jsonb), 'M3: boundary: four 400-character lines and eight notes are accepted');
select ok(brief.combined_content_ok('{"lines":[],"notes":["lines_ungrounded"]}'::jsonb) and brief.combined_content_ok('{}'::jsonb) and brief.combined_content_ok('{"lines":["x"]}'::jsonb) and brief.combined_content_ok(('{"notes":["' || repeat('a', 64) || '"]}')::jsonb), 'M3: a failed run''s content, an empty object, lines only and a 64-character code are accepted');
select ok(not brief.combined_content_ok(('{"notes":["' || repeat('a', 65) || '"]}')::jsonb) and not brief.combined_content_ok('[]'::jsonb) and not brief.combined_content_ok('{"lines":"x"}'::jsonb) and not brief.combined_content_ok('{"notes":["Upper"]}'::jsonb) and not brief.combined_content_ok('null'::jsonb), 'M3: a 65-character code, a non-object, a string for lines and an uppercase code are refused');
select is((select count(*)::int from brief.combined_summaries), 0, 'none of the refused saves stored anything');

-- policy none or status in the row's lane (the owner role and the claim are fine)
update core.lane_policies set cross_lane_summary_allowed = 'none' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '42501', 'policy none in p_lane: the save is refused');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'status' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '42501', 'policy status in p_lane: the save is refused');
reset role;
-- policy none in ANOTHER lane of the list: the trigger refuses (the spec names only the row's lane; every listed lane is stricter)
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'PKG';
update core.lane_policies set cross_lane_summary_allowed = 'none' where lane_id = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '23514: every listed lane needs the lane policy summary', 'policy none in another listed lane: the guard trigger refuses');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'NC';

-- a viewer, an admin_technical, AAL1 and anon
select pg_temp.open_claim('viewer@example.test', 'PKG');
select pg_temp.open_claim('admin-technical@example.test', 'PKG');
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '42501', 'a viewer''s save is refused (owner only)');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '42501', 'an admin_technical''s save is refused (owner only)');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{PKG,APK}', pg_temp.src('pkg', 'apk'))), '42501', 'an admin_technical is refused even for a list of lanes they belong to');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '42501', 'AAL1: the save is refused');
reset role;
set local role anon;
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '42501', 'anon: the save is refused');
reset role;
select is((select count(*)::int from brief.combined_summaries), 0, 'none of those saves stored anything');

-- ---------------------------------------------------------------- the save: the good case, both copies, the claim closed
delete from brief.briefing_runs;
select pg_temp.open_claim('owner@example.test', 'PKG');
select pg_temp.open_claim('owner@example.test', 'NC');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal_msg(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), 'ok', 'the PKG copy is saved');
select is(pg_temp.refusal(pg_temp.save_sql('PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), 'P0001', 'a second save needs a new claim: the first save closed the PKG claim');
select is(pg_temp.refusal_msg(pg_temp.save_sql('NC', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), 'ok', 'the NC copy (same combo id) is saved');
reset role;
select is((select string_agg(status, ',') from brief.briefing_runs where kind = 'combined'), 'done,done', 'both claims were closed (done) by the saves');
select ok((select bool_and(expires_at - prepared_at between interval '23 hours 59 minutes' and interval '24 hours') from brief.combined_summaries), 'every copy expires 24 hours after it was prepared');
select is((select count(distinct combo_id)::int || '/' || count(*)::int from brief.combined_summaries), '1/2', 'one combo id, one copy per company');
select ok((select bool_and(expires_at = prepared_at + interval '24 hours') from brief.combined_summaries), 'expires_at is exactly prepared_at + 24 hours (the save reads the clock once; the CHECK allows no more)');
-- The save used to take prepared_at and expires_at from two clock reads, so the expiry CHECK failed at random (about 1 run in 4). 40 saves in a row must all pass.
delete from brief.combined_summaries where lane_id = 'PKG' and combo_id <> '00000000-0000-4000-8000-0000000c0001';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
create temp table loop_result (n int, failures text);
grant all on loop_result to public;
do $$ declare i int; f text := ''; begin
  for i in 1..40 loop
    perform pg_temp.open_claim('owner@example.test', 'PKG');
    begin
      perform core.combined_summary_save_own('PKG', gen_random_uuid(), '{NC,PKG}', array[(select id from ids where k = 'nc'), (select id from ids where k = 'pkg')], 'ready', '{"lines":["x"]}', 'mock');
    exception when others then f := f || i || ':' || sqlstate || ' ' || sqlerrm || '; '; end;
  end loop;
  insert into loop_result values (40, f);
end $$;
reset role;
select is((select failures from loop_result), '', '40 consecutive saves never trip the expiry check (the save has one clock read)');
select is((select count(*)::int from brief.combined_summaries where lane_id = 'PKG'), 41, 'and all 40 were stored');
delete from brief.combined_summaries where lane_id = 'PKG' and combo_id <> '00000000-0000-4000-8000-0000000c0001';
-- L6: the save needs a FRESH claim (started within 10 minutes)
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, started_at) values ('PKG', pg_temp.uid('owner@example.test'), 'combined', now() - interval '11 minutes');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal_msg(pg_temp.save_c('00000000-0000-4000-8000-0000000c0020', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), 'P0001: no_open_claim', 'L6: a running claim 11 minutes old is not a claim: no_open_claim');
reset role;
update brief.briefing_runs set started_at = now() - interval '9 minutes';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal_msg(pg_temp.save_c('00000000-0000-4000-8000-0000000c0020', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), 'ok', 'L6: a running claim 9 minutes old saves');
reset role;
delete from brief.combined_summaries where lane_id = 'PKG' and combo_id <> '00000000-0000-4000-8000-0000000c0001';

select is((select string_agg(lane_id, ',' order by lane_id) from brief.combined_summaries), 'NC,PKG', 'each copy has its own lane id');

-- ---------------------------------------------------------------- reads: own row, other users, cross-lane
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 2, 'the owner at AAL2 reads their own two copies');
select is((select count(*)::int from core.combined_summary_latest('PKG')), 1, 'latest: the owner''s PKG copy');
select is((select lanes from core.combined_summary_latest('NC')), '{NC,PKG}'::text[], 'latest: lanes of the NC copy');
select is((select count(*)::int from core.combined_summary_latest('APK')), 0, 'latest: nothing in a lane without a copy');
reset role;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'another user (admin_technical in PKG) does not read the owner''s copy');
select is((select count(*)::int from core.combined_summary_latest('PKG')), 0, 'latest: another user gets nothing');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'a viewer does not read the owner''s copy');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'AAL1: nothing');
reset role;
set local role anon;
select is(pg_temp.refusal('select count(*) from brief.combined_summaries'), '42501', 'anon cannot read the table');
reset role;

-- CROSS-LANE DENIAL, case 1: the owner is no longer a member of NC. Both copies list NC, so neither is selectable, and a count does not reveal them.
delete from core.memberships where user_id = pg_temp.uid('owner@example.test') and lane_id = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'CROSS-LANE: a copy listing a lane the reader is no longer a member of is not selectable (count is 0)');
select is((select count(*)::int from brief.combined_summaries where lane_id = 'PKG' and 'NC' = any (lanes)), 0, 'CROSS-LANE: filtering for the unreadable lane finds nothing either');
select is((select count(*)::int from core.combined_summary_latest('PKG')), 0, 'CROSS-LANE: latest does not return it');
reset role;
insert into core.memberships (user_id, lane_id, role) values (pg_temp.uid('owner@example.test'), 'NC', 'owner');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 2, 'positive control: with the membership back both copies are readable');
reset role;
-- case 2: the owner still belongs to NC but no longer holds own_mail there (finance_operator has no own_mail view)
update core.memberships set role = 'finance_operator' where user_id = pg_temp.uid('owner@example.test') and lane_id = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'CROSS-LANE: a copy listing a lane where the reader no longer holds own_mail is not selectable');
reset role;
update core.memberships set role = 'owner' where user_id = pg_temp.uid('owner@example.test') and lane_id = 'NC';
-- case 3: the lane is disabled
update core.lanes set enabled = false where code = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'CROSS-LANE: a copy listing a disabled lane is not selectable');
reset role;
update core.lanes set enabled = true where code = 'NC';
-- case 4: rows that were never the reader's lanes (inserted with the guard trigger off, as a hostile or buggy writer might): the admin belongs to PKG and APK, not NC
update core.memberships set role = 'owner' where user_id = pg_temp.uid('admin-technical@example.test') and lane_id in ('PKG', 'APK');
set local session_replication_role = replica;
insert into brief.combined_summaries (combo_id, lane_id, owner_user_id, lanes, source_briefing_ids, status, content, expires_at) values
  ('00000000-0000-4000-8000-0000000c0010', 'PKG', pg_temp.uid('admin-technical@example.test'), '{APK,PKG}', array[gen_random_uuid(), gen_random_uuid()], 'ready', '{"lines":["control"]}', now() + interval '1 hour'),
  ('00000000-0000-4000-8000-0000000c0011', 'PKG', pg_temp.uid('admin-technical@example.test'), '{NC,PKG}', array[gen_random_uuid(), gen_random_uuid()], 'ready', '{"lines":["hidden"]}', now() + interval '1 hour');
set local session_replication_role = origin;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select string_agg(combo_id::text, ',') from brief.combined_summaries), '00000000-0000-4000-8000-0000000c0010', 'CROSS-LANE: the admin reads the row listing only lanes they belong to, not the one that lists NC');
select is((select count(*)::int from brief.combined_summaries where combo_id = '00000000-0000-4000-8000-0000000c0011'), 0, 'CROSS-LANE: the row listing a lane the reader never belonged to is not selectable, and not counted');
reset role;
delete from brief.combined_summaries where owner_user_id = pg_temp.uid('admin-technical@example.test');
update core.memberships set role = 'admin_technical' where user_id = pg_temp.uid('admin-technical@example.test') and lane_id in ('PKG', 'APK');

-- M1: the read re-checks, for every listed lane, the owner role and the policy summary NOW (own_mail alone is held by viewers and admins too)
update core.memberships set role = 'viewer' where user_id = pg_temp.uid('owner@example.test') and lane_id = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'M1: demoted to viewer in one listed lane (still own_mail there): no row from the table');
select is((select count(*)::int from core.combined_summary_latest('PKG')) + (select count(*)::int from core.combined_summary_latest('NC')), 0, 'M1: demoted to viewer in one listed lane: nothing from core.combined_summary_latest');
reset role;
update core.memberships set role = 'owner' where user_id = pg_temp.uid('owner@example.test') and lane_id = 'NC';
update core.lane_policies set cross_lane_summary_allowed = 'none' where lane_id = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries) + (select count(*)::int from core.combined_summary_latest('PKG')), 0, 'M1: a listed lane''s policy set to none: nothing is readable');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'status' where lane_id = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries) + (select count(*)::int from core.combined_summary_latest('PKG')), 0, 'M1: a listed lane''s policy set to status: nothing is readable');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'none' where lane_id = 'PKG';
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'NC';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'M1: the policy of the other listed lane (PKG) set to none: nothing is readable');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries) || '/' || (select count(*)::int from core.combined_summary_latest('PKG')), '2/1', 'M1: positive control: with the role and both policies back, both copies and latest are readable again');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role anon;
select is(pg_temp.refusal($$select core.combined_lanes_readable('{NC,PKG}')$$), '42501', 'M1: anon cannot call the policy helper');
reset role;
select ok(has_function_privilege('authenticated', 'core.combined_lanes_readable(text[])', 'execute') and not has_function_privilege('anon', 'core.combined_lanes_readable(text[])', 'execute')
          and not has_function_privilege('service_role', 'core.combined_lanes_readable(text[])', 'execute')
          and (select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'core.combined_lanes_readable(text[])'::regprocedure), 'M1: the helper is a definer with an empty search_path, for authenticated only');
-- expired
update brief.combined_summaries set prepared_at = now() - interval '25 hours', expires_at = now() - interval '1 hour';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select count(*)::int from brief.combined_summaries), 0, 'expired copies are not selectable');
select is((select count(*)::int from core.combined_summary_latest('PKG')), 0, 'latest ignores an expired copy');
reset role;

-- ---------------------------------------------------------------- direct DML
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$insert into brief.combined_summaries (combo_id, lane_id, owner_user_id, lanes, source_briefing_ids, status, expires_at) values (gen_random_uuid(), 'PKG', pg_temp.uid('owner@example.test'), '{NC,PKG}', array[gen_random_uuid(), gen_random_uuid()], 'ready', now() + interval '1 hour')$$), '42501', 'authenticated: a direct insert is refused');
select is(pg_temp.refusal($$update brief.combined_summaries set status = 'failed' where lane_id = 'PKG'$$), '42501', 'authenticated: a direct update is refused');
select is(pg_temp.refusal($$delete from brief.combined_summaries where lane_id = 'PKG'$$), '42501', 'authenticated: a direct delete is refused');
reset role;

-- ---------------------------------------------------------------- the guard trigger for service_role (a writer that skips the save function)
delete from brief.combined_summaries;
create function pg_temp.svc_insert(p_owner text, p_lane text, p_lanes text, p_sources text, p_content text default '{"lines":["x"]}', p_expires text default '1 hour') returns text language sql as $$
  select format('insert into brief.combined_summaries (combo_id, lane_id, owner_user_id, lanes, source_briefing_ids, status, content, expires_at) values (gen_random_uuid(), %L, pg_temp.uid(%L), %L::text[], %L::uuid[], ''ready'', %L::jsonb, now() + %L::interval)',
                p_lane, p_owner, p_lanes, p_sources, p_content, p_expires);
$$;
set local role service_role;
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), 'ok', 'service_role: a valid insert goes through the trigger');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('viewer@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'))), '23514: the owner does not hold own_mail in every listed lane', 'service_role: a viewer as owner of the row is refused (not own_mail in NC)');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('admin-technical@example.test', 'PKG', '{APK,PKG}', pg_temp.src('apk', 'admin_pkg'))), '23514: the owner is not owner in every listed lane', 'service_role: an admin_technical as owner is refused (owner role)');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'admin_pkg'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'service_role: another user''s briefing as the source is refused');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'failed_pkg'))), '23514: the source must be the owner''s own non-failed briefing in this lane', 'service_role: a failed briefing as the source is refused');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{PKG,NC}', pg_temp.src('pkg', 'nc'))), '23514: the lane list is not valid', 'service_role: an unsorted list is refused (CHECK)');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{PKG}', '{' || pg_temp.id('pkg') || '}')), '23514: the lane list is not valid', 'service_role: a one-lane list is refused (CHECK)');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{A,B,C,D,E,F,G,H,I}', '{' || pg_temp.id('pkg') || '}')), '23514: the lane list is not valid', 'service_role: a nine-lane list is refused (CHECK)');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["x"],"replies":[]}')), '23514: reply drafts are never stored here', 'service_role: a content with replies is refused');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'), '{"lines":["x"]}', '25 hours')), '23514: a paragraph lives at most 24 hours', 'service_role: more than 24 hours is refused');
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{APK,PKG}', pg_temp.src('apk', 'pkg'), '{"lines":["x"]}', '-1 hour')), '23514: combined_summaries_expiry_check', 'service_role: an already expired row is refused (expires_at after prepared_at)');
select is(pg_temp.refusal($$update brief.combined_summaries set status = 'failed' where lane_id = 'PKG'$$), '42501', 'service_role: an update is refused (append-only)');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'none' where lane_id = 'APK';
set local role service_role;
select is(pg_temp.refusal_msg(pg_temp.svc_insert('owner@example.test', 'PKG', '{APK,PKG}', pg_temp.src('apk', 'pkg'))), '23514: every listed lane needs the lane policy summary', 'service_role: a listed lane with policy none is refused');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'APK';

-- ---------------------------------------------------------------- claims
delete from brief.combined_summaries;
delete from brief.briefing_runs;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), null, 'a combined claim in PKG is granted');
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), 'running', 'a second one while one runs: running');
select is((select running from core.briefing_run_state('PKG')), false, 'core.briefing_run_state does not show a combined claim as running');
select is((select runs_today from core.briefing_run_state('PKG')), 0, 'core.briefing_run_state does not count combined claims');
select isnt((select core.briefing_claim_regenerate('PKG') ->> 'id'), null, 'a summary claim (Regenerate) is not blocked by a running combined claim');
reset role;
select is((select count(*)::int from brief.briefing_runs where lane_id = 'PKG' and kind = 'combined'), 1, 'one combined claim row');

-- the 6-per-lane cap does not count combined claims
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at)
select 'PKG', pg_temp.uid('owner@example.test'), 'combined', 'done', now() - interval '3 hours', now() - interval '3 hours' - n * interval '1 minute' from generate_series(1, 3) n;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at)
select 'PKG', pg_temp.uid('owner@example.test'), 'auto', 'done', now() - interval '3 hours', now() - interval '3 hours' - n * interval '1 minute' from generate_series(1, 5) n;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_regenerate('PKG') ->> 'gate'), null, '5 summary claims and 3 combined claims today: a summary claim still passes the 6 cap (combined claims are not in it)');
select is((select core.briefing_claim_regenerate('PKG') ->> 'gate'), 'running', 'the one-running gate of the summary claims still works');
reset role;
-- 6 summary claims block a summary claim but not a combined one
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at)
select 'PKG', pg_temp.uid('owner@example.test'), 'auto', 'done', now() - interval '3 hours', now() - interval '3 hours' - n * interval '1 minute' from generate_series(1, 6) n;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_regenerate('PKG') ->> 'gate'), 'cap_reached', 'six summary claims today: a summary claim is refused (unchanged)');
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), null, 'six summary claims today: a combined claim is still granted (own cap)');
reset role;

-- 4 per owner and lane per New York day, lost ones count. Boundary: three claims today (one lost), all old enough for the pause and the Regenerate interval:
-- the 4th is GRANTED, the 5th (with the 4th done and old) is refused. A cap of 3 or 5 fails one of these two.
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at)
select 'PKG', pg_temp.uid('owner@example.test'), 'combined', case when n = 1 then 'lost' else 'done' end, now() - interval '2 hours', now() - interval '3 hours' - n * interval '1 minute' from generate_series(1, 3) n;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG', true) ->> 'gate'), null, 'three combined claims today (one lost), all older than 30 minutes: the 4th (a Regenerate) is GRANTED');
reset role;
update brief.briefing_runs set status = 'done', finished_at = now() - interval '2 hours', started_at = now() - interval '3 hours' where status = 'running';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), 'cap_reached', 'four combined claims today, none recent: the 5th is refused with cap_reached');
select is((select core.briefing_claim_combined('NC') ->> 'gate'), null, 'the cap is per lane: NC is unaffected');
reset role;
-- across midnight Eastern: four claims whose New York day is yesterday do not count today, even if made minutes ago
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at, day)
select 'PKG', pg_temp.uid('owner@example.test'), 'combined', 'done', now() - interval '11 minutes', now() - interval '12 minutes' - n * interval '1 minute',
       ((now() at time zone 'America/New_York')::date - 1) from generate_series(1, 4) n;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select isnt((select core.briefing_claim_combined('PKG') ->> 'id'), null, 'four claims of the previous New York day: a new day starts at midnight Eastern, the claim is granted');
reset role;
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at, day)
select 'PKG', pg_temp.uid('owner@example.test'), 'combined', 'done', now() - interval '3 hours', now() - interval '3 hours' - n * interval '1 minute',
       (now() at time zone 'America/New_York')::date from generate_series(1, 4) n;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), 'cap_reached', 'four claims of today''s New York day: refused');
reset role;
-- the day of a claim is the New York calendar day of its start, on both sides of midnight and on both clock-change days
select is((select string_agg((t at time zone 'America/New_York')::date::text, ',' order by n) from unnest(array[
  timestamptz '2026-11-30 04:59:00+00', timestamptz '2026-11-30 05:01:00+00',          -- before and after midnight Eastern (EST)
  timestamptz '2026-03-09 03:59:00+00', timestamptz '2026-03-09 04:01:00+00',          -- before and after midnight on the spring-forward week (EDT)
  timestamptz '2026-11-02 03:59:00+00', timestamptz '2026-11-02 05:01:00+00']) with ordinality as x (t, n)),
  '2026-11-29,2026-11-30,2026-03-08,2026-03-09,2026-11-01,2026-11-02', 'the New York day of an instant is right either side of midnight, across both clock changes');
insert into brief.briefing_runs (lane_id, owner_user_id, kind) values ('NC', pg_temp.uid('owner@example.test'), 'combined');
select ok((select day in ((started_at at time zone 'America/New_York')::date, ((started_at + interval '1 second') at time zone 'America/New_York')::date) from brief.briefing_runs where lane_id = 'NC' and kind = 'combined'), 'the day column defaults to the New York date of the claim''s own start time (read from the row, not from now(): cannot flip at midnight)');

-- the 10-minute pause, the one-running gate and the Regenerate interval
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at) values
  ('PKG', pg_temp.uid('owner@example.test'), 'combined', 'done', now() - interval '4 minutes', now() - interval '5 minutes');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), 'cooldown', 'a combined attempt 5 minutes ago: the 10-minute pause');
reset role;
update brief.briefing_runs set started_at = now() - interval '11 minutes', finished_at = now() - interval '10 minutes';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG', true) ->> 'gate'), 'rate_limited', '11 minutes ago: Regenerate is held to once per 30 minutes');
select is((select core.briefing_claim_combined('PKG', false) ->> 'gate'), null, '11 minutes ago: an automatic claim is granted');
reset role;
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, status, finished_at, started_at) values
  ('PKG', pg_temp.uid('owner@example.test'), 'combined', 'done', now() - interval '30 minutes', now() - interval '31 minutes');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select isnt((select core.briefing_claim_combined('PKG', true) ->> 'id'), null, '31 minutes ago: Regenerate is granted');
reset role;
-- an open claim older than 2 minutes no longer says "running" (the pause still holds); older than 10 minutes it is closed as lost
delete from brief.briefing_runs;
insert into brief.briefing_runs (lane_id, owner_user_id, kind, started_at) values ('PKG', pg_temp.uid('owner@example.test'), 'combined', now() - interval '3 minutes');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), 'cooldown', 'a claim open for 3 minutes: not running any more, the pause holds');
reset role;
update brief.briefing_runs set started_at = now() - interval '12 minutes';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select isnt((select core.briefing_claim_combined('PKG') ->> 'id'), null, 'a claim open for 12 minutes: closed as lost, a new claim is granted');
reset role;
select is((select count(*)::int from brief.briefing_runs where status = 'lost' and kind = 'combined'), 1, 'the old claim was closed as lost (and still counts)');
-- who may claim
delete from brief.briefing_runs;
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$select core.briefing_claim_combined('PKG')$$), '42501', 'an admin_technical may not claim (owner only)');
reset role;
select pg_temp.claims('viewer@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$select core.briefing_claim_combined('PKG')$$), '42501', 'a viewer may not claim');
reset role;
select pg_temp.claims('owner@example.test', 'aal1');
set local role authenticated;
select is(pg_temp.refusal($$select core.briefing_claim_combined('PKG')$$), '42501', 'AAL1 may not claim');
reset role;
set local role anon;
select is(pg_temp.refusal($$select core.briefing_claim_combined('PKG')$$), '42501', 'anon may not claim');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'status' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$select core.briefing_claim_combined('PKG')$$), '42501', 'policy status: no claim (nothing is spent for a lane that would never be combined)');
reset role;
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'PKG';
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$select core.briefing_claim_combined('ZZ')$$), '42501', 'a lane the caller does not belong to: no claim');
select is(pg_temp.refusal($$select core.briefing_claim_combined('PKG', null)$$), '42501', 'a null Regenerate flag is refused');
-- release: the owner's own open combined claim only
reset role;
delete from brief.briefing_runs;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined('PKG') ->> 'gate'), null, 'a fresh claim for the release tests');
reset role;
create temp table rel (id uuid, auto_id uuid);
grant all on rel to public;
insert into brief.briefing_runs (lane_id, owner_user_id, kind) values ('PKG', pg_temp.uid('owner@example.test'), 'auto');
insert into rel select (select id from brief.briefing_runs where kind = 'combined' and status = 'running'), (select id from brief.briefing_runs where kind = 'auto' and status = 'running');
select pg_temp.claims('admin-technical@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined_release('PKG', (select id from rel))), false, 'another user (admin_technical, who holds own_mail) releasing the owner''s running claim gets false');
reset role;
select is((select status from brief.briefing_runs where id = (select id from rel)), 'running', '... and the owner''s claim is still running');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined_release('PKG', (select auth_id from (select auto_id as auth_id from rel) x))), false, 'the owner releasing their own claim of ANOTHER kind (auto) through the combined release gets false');
reset role;
select is((select status from brief.briefing_runs where id = (select auto_id from rel)), 'running', '... and the auto claim is unchanged');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined_release('PKG', (select id from rel))), true, 'the owner releases their own open combined claim');
reset role;
select is((select status from brief.briefing_runs where id = (select id from rel)), 'lost', 'closed as lost (it still counts toward the 4 a day)');
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is((select core.briefing_claim_combined_release('PKG', (select id from rel))), false, 'a second release of the same claim gets false');
reset role;

-- ---------------------------------------------------------------- purge
delete from brief.briefing_runs;
delete from brief.combined_summaries;
set local role service_role;
do $$ begin
  execute pg_temp.svc_insert('owner@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'));
  execute pg_temp.svc_insert('owner@example.test', 'PKG', '{NC,PKG}', pg_temp.src('nc', 'pkg'));
  execute pg_temp.svc_insert('owner@example.test', 'NC', '{NC,PKG}', pg_temp.src('nc', 'pkg'));
  execute pg_temp.svc_insert('owner@example.test', 'APK', '{APK,PKG}', pg_temp.src('apk', 'pkg'));
end $$;
reset role;
-- three PKG rows (one from above plus one), one NC, one APK; expire two PKG rows and the APK row
update brief.combined_summaries set prepared_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
 where id in (select id from brief.combined_summaries where lane_id = 'PKG' order by id limit 1) or lane_id = 'APK';
set local role service_role;
select is(core.combined_summaries_purge('PKG'), 1, 'purge: deletes only the expired PKG row');
reset role;
select is((select string_agg(lane_id, ',' order by lane_id) from brief.combined_summaries), 'APK,NC,PKG', 'purge: the unexpired rows of its lane and the expired row of another lane remain');
set local role service_role;
select is(brief.combined_summaries_purge('APK'), 1, 'purge: the expired APK row goes with its own lane''s call');
select is(pg_temp.refusal($$select brief.combined_summaries_purge('ZZ')$$), '22023', 'purge: an unknown lane is refused');
reset role;
select pg_temp.claims('owner@example.test', 'aal2');
set local role authenticated;
select is(pg_temp.refusal($$select core.combined_summaries_purge('PKG')$$), '42501', 'authenticated cannot purge');
reset role;

select * from finish();
rollback;
