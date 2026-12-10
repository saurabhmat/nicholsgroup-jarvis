-- T-351 (Forward, database part): one pending user forward per (connection, original message), a check in act.insert_proposal
-- (20261213100000_forward_pending_check.sql) beside the reply's. Covered: the function differs from its previous definition by that
-- block only (source comparison against the previous source's md5); a second pending forward refused (23505 forward_already_pending);
-- allowed: the same message on another lane's connection, another message, a job proposal, a reply to the same message (and a forward
-- while a reply is pending), an edit through act.supersede, a forward after the first was verified / rejected / expired (swept) /
-- invalidated, and after it expired without a sweep; the D-19 purge keeps forwardOf and the target; CROSS-LANE denial (act_get and
-- act.approve) with a positive control. Synthetic data only.
begin;
select plan(39);
\ir helpers/lane_rls.psql

create function pg_temp.claims_amr(p_email text, p_aal text, p_at bigint) returns text language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', (select id from auth.users where email = p_email), 'role', 'authenticated', 'aal', p_aal,
                      'amr', case when p_at is null then '[]'::json else json_build_array(json_build_object('method', 'totp', 'timestamp', p_at)) end)::text, true);
$$;
create temp table ids (k text primary key, id uuid);
grant all on ids to public;

update core.lanes set enabled = true where code = 'APK';
update core.lane_policies set store_outbound_drafts = true, write_actions_allowed = array['email_send', 'email_draft'] where lane_id in ('PKG', 'APK');
insert into core.lane_config (lane_id, version, config)
select lane_id, version + 1, jsonb_set(config, '{approvals}', coalesce(config -> 'approvals', '{}'::jsonb) || '{"approvals_live": true}'::jsonb)
from core.lane_config where lane_id in ('PKG', 'APK') and version = (select max(c.version) from core.lane_config c where c.lane_id = core.lane_config.lane_id);
insert into core.connections (id, lane_id, provider, external_account_id, status, features, owner_user_id) values
  ('00000000-0000-4000-8000-000000003511', 'PKG', 'google', 'fw-pkg@example.test', 'active', '{"gmail_compose": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000003512', 'APK', 'google', 'fw-apk@example.test', 'active', '{"gmail_compose": true}', pg_temp.uid('owner@example.test')),
  ('00000000-0000-4000-8000-000000003513', 'PKG', 'google', 'fw-pkg2@example.test', 'active', '{"gmail_compose": true}', pg_temp.uid('owner@example.test'));

-- A forward of message p_msg (no thread, no inReplyTo), as the service does it; p_kind user or job.
create function pg_temp.fwd(p_k text, p_lane text, p_conn uuid, p_msg text, p_kind text) returns void language plpgsql as $$
declare v_id uuid;
begin
  v_id := act.propose(p_lane, 'email.send', p_conn, jsonb_build_object('mailbox', 'fw@example.test', 'forward_of', p_msg),
    jsonb_build_object('fromMailbox', 'fw@example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb,
                       'subject', 'Fwd: S', 'bodyText', 'CANARY own words', 'forwardOf', jsonb_build_object('messageId', p_msg)),
    2, encode(sha256(convert_to('fw-' || p_k, 'utf8')), 'hex'), null, '[]', p_kind, pg_temp.uid('owner@example.test'), false);
  insert into ids values (p_k, v_id);
end;
$$;
-- A reply to message p_msg (the existing shape).
create function pg_temp.rep(p_k text, p_conn uuid, p_msg text) returns void language plpgsql as $$
declare v_id uuid;
begin
  v_id := act.propose('PKG', 'email.send', p_conn, jsonb_build_object('mailbox', 'fw@example.test', 'thread_id', 'T-' || p_msg),
    jsonb_build_object('fromMailbox', 'fw@example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb,
                       'subject', 'Re: S', 'bodyText', 'CANARY reply', 'inReplyTo', jsonb_build_object('threadId', 'T-' || p_msg, 'messageId', p_msg)),
    1, encode(sha256(convert_to('fw-' || p_k, 'utf8')), 'hex'), null, '[]', 'user', pg_temp.uid('owner@example.test'), false);
  insert into ids values (p_k, v_id);
end;
$$;
create function pg_temp.hash(p_k text) returns text language sql as $$ select encode(sha256(convert_to('fw-' || p_k, 'utf8')), 'hex'); $$;
create function pg_temp.pending(p_conn uuid, p_msg text) returns int language sql as $$
  select count(*)::int from act.proposed_actions where connection_id = p_conn and status = 'proposed' and payload -> 'forwardOf' ->> 'messageId' = p_msg;
$$;
-- A moment in the past for a pending row (the guard forbids it, so the guard is off for this one statement, as the other tests do).
create function pg_temp.age(p_k text) returns void language plpgsql as $$
begin
  alter table act.proposed_actions disable trigger proposed_actions_guard;
  update act.proposed_actions set created_at = now() - interval '3 days', expires_at = now() - interval '1 day' where id = (select id from ids where k = p_k);
  alter table act.proposed_actions enable trigger proposed_actions_guard;
end;
$$;

-- ---------------------------------------------------------------- the function: this block and nothing else
-- NOTE FOR THE NEXT ENGINEER: the md5 test below is a ONE-TIME proof for migration 20261213100000 (the function differs from the
-- previous definition by this block only). When a later migration legitimately re-creates act.insert_proposal, delete the md5 test
-- (or rebase its literal to the md5 of the NEW source with this block removed). The "block exactly once" test stays valid as long as
-- the block stays in the function.
create function pg_temp.blk() returns text language sql as $b$select $blk$  -- T-351: the owner has one pending forward per message (the reply's mechanism: a check under the per-lane lock above, not an index,
  -- because an edit (supersede) inserts the new version while the old one is still pending). An edit passes p_supersedes and is not
  -- affected; an expired row (still 'proposed' until the sweep) does not hold the slot. The app maps this to forward_already_pending.
  if p_proposer_kind = 'user' and p_supersedes is null and p_payload -> 'forwardOf' ->> 'messageId' is not null
     and exists (select 1 from act.proposed_actions a
                 where a.lane_id = p_lane and a.connection_id = p_connection and a.status = 'proposed' and a.expires_at > pg_catalog.now()
                   and a.payload -> 'forwardOf' ->> 'messageId' = p_payload -> 'forwardOf' ->> 'messageId') then
    raise exception 'act: forward_already_pending' using errcode = '23505';
  end if;
$blk$::text$b$;
-- T-381 (changed on purpose): a later migration (20261218100000_monday_writes.sql) re-created act.insert_proposal with its additions between `-- T-381 begin` and `-- T-381 end` lines. They are removed here
-- first (T-397, changed on purpose: migration 20261219140000_signal_writes.sql adds `-- T-397 begin` / `-- T-397 end` blocks the same way, removed here too), so this proof keeps saying that the function is the previous definition plus the forward block and nothing else.
create function pg_temp.src() returns text language sql as $$ select regexp_replace(prosrc, E'\n[ ]*-- T-(381|397) begin\n((?!-- T-(381|397) end)[\\s\\S])*-- T-(381|397) end(?=\n)', '', 'g') from pg_proc where oid = 'act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid)'::regprocedure $$;
select is((length(pg_temp.src()) - length(replace(pg_temp.src(), pg_temp.blk(), ''))) / length(pg_temp.blk()), 1, 'the forward block is in act.insert_proposal exactly once');
select is(md5(replace(pg_temp.src(), pg_temp.blk(), '')), '6b3bdf2c12e33e57c3ace23187bb703a', 'without the block the source is the previous definition (20261202100000_approvals_teams.sql), byte for byte');
select ok((select not p.prosecdef and p.proconfig = array['search_path=""'] and p.proacl = array['postgres=X/postgres']::aclitem[] from pg_proc p where p.oid = 'act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid)'::regprocedure),
          'insert_proposal: still invoker, empty search_path, execute for its owner only');
select is((select count(*)::int from pg_proc where proname = 'insert_proposal' and pronamespace = 'act'::regnamespace), 1, 'one overload only');

-- ---------------------------------------------------------------- the rule
select lives_ok($$select pg_temp.fwd('f1', 'PKG', '00000000-0000-4000-8000-000000003511', 'MA', 'user')$$, 'the first forward of MA is proposed');
select throws_ok($$select pg_temp.fwd('f1x', 'PKG', '00000000-0000-4000-8000-000000003511', 'MA', 'user')$$, '23505', 'act: forward_already_pending', 'a second pending user forward of MA on the same connection is refused');
select lives_ok($$select pg_temp.fwd('fb', 'PKG', '00000000-0000-4000-8000-000000003511', 'MB', 'user')$$, 'another message on the same connection is allowed');
select lives_ok($$select pg_temp.fwd('fapk', 'APK', '00000000-0000-4000-8000-000000003512', 'MA', 'user')$$, 'the same message id on ANOTHER LANE''s connection is allowed');
select lives_ok($$select pg_temp.fwd('fjob', 'PKG', '00000000-0000-4000-8000-000000003511', 'MA', 'job')$$, 'a job proposal of the same message is not caught');
select lives_ok($$select pg_temp.rep('r1', '00000000-0000-4000-8000-000000003511', 'MA')$$, 'a reply to the same message while a forward is pending is allowed');
select lives_ok($$select pg_temp.rep('r2', '00000000-0000-4000-8000-000000003511', 'MC')$$, 'a reply to MC is pending');
select lives_ok($$select pg_temp.fwd('fc', 'PKG', '00000000-0000-4000-8000-000000003511', 'MC', 'user')$$, 'a forward of MC while a reply is pending is allowed');
select throws_ok($$select pg_temp.rep('r2x', '00000000-0000-4000-8000-000000003511', 'MC')$$, '23505', 'act: reply_already_pending', 'the reply rule is unchanged: a second reply to MC is still refused');

-- ---------------------------------------------------------------- an edit through act.supersede (unchanged function)
select lives_ok(format($$select act.supersede('PKG', %L, '{"mailbox":"fw@example.test","forward_of":"MA"}'::jsonb, %L::jsonb, 2, %L, null, '[]', %L, false)$$,
  (select id from ids where k = 'f1'),
  jsonb_build_object('fromMailbox', 'fw@example.test', 'to', jsonb_build_array('dana@sender.example.test'), 'cc', '[]'::jsonb, 'bcc', '[]'::jsonb, 'subject', 'Fwd: S', 'bodyText', 'edited', 'forwardOf', jsonb_build_object('messageId', 'MA'))::text,
  pg_temp.hash('f1e'), pg_temp.uid('owner@example.test')), 'an edit of the pending forward through act.supersede is allowed');
select is(pg_temp.pending('00000000-0000-4000-8000-000000003511', 'MA'), 2, 'after the edit the user forward and the job proposal of MA are pending (the old forward is not)');
select is((select count(*)::int from act.proposed_actions where connection_id = '00000000-0000-4000-8000-000000003511' and status = 'proposed' and proposer_kind = 'user' and payload -> 'forwardOf' ->> 'messageId' = 'MA'), 1, 'exactly one pending USER forward of MA remains');
select is((select status || ':' || (superseded_by_id is not null)::text from act.proposed_actions where id = (select id from ids where k = 'f1')), 'invalidated:true', 'the old forward is invalidated and linked to the new one');

-- ---------------------------------------------------------------- a forward after the first ended
-- rejected (the owner, through the real function); the D-19 purge keeps forwardOf and the target
select pg_temp.claims_amr('owner@example.test', 'aal2', extract(epoch from now())::bigint);
set local role authenticated;
select lives_ok(format($$select core.act_reject('PKG', %L, 'not needed')$$, (select id from ids where k = 'fb')), 'the owner rejects the forward of MB');
reset role;
select is((select (payload ? 'bodyText')::text || ':' || (payload -> 'forwardOf' ->> 'messageId') || ':' || (target ->> 'forward_of') || ':' || (target ->> 'mailbox') || ':' || (payload_purged_at is not null)::text
           from act.proposed_actions where id = (select id from ids where k = 'fb')), 'false:MB:MB:fw@example.test:true', 'D-19 purge: bodyText removed, forwardOf and the target kept');
select lives_ok($$select pg_temp.fwd('fb2', 'PKG', '00000000-0000-4000-8000-000000003511', 'MB', 'user')$$, 'a forward of MB after the first was rejected is allowed');
-- verified (approve, claim, sent, verified: the real functions)
select lives_ok($$select pg_temp.fwd('fd', 'PKG', '00000000-0000-4000-8000-000000003511', 'MD', 'user')$$, 'a forward of MD is pending');
select pg_temp.claims_amr('owner@example.test', 'aal2', extract(epoch from now())::bigint);
set local role authenticated;
select core.act_approve('PKG', (select id from ids where k = 'fd'), pg_temp.hash('fd'));
reset role;
set local role service_role;
select core.act_claim_execution('PKG', (select id from ids where k = 'fd'));
select core.act_claim_sent('PKG', (select id from ids where k = 'fd'), 'gmail-fw-1');
select core.act_mark_verified('PKG', (select id from ids where k = 'fd'), 'gmail-fw-1', 'accepted');
reset role;
select is((select status from act.proposed_actions where id = (select id from ids where k = 'fd')), 'verified', 'the forward of MD is verified');
select lives_ok($$select pg_temp.fwd('fd2', 'PKG', '00000000-0000-4000-8000-000000003511', 'MD', 'user')$$, 'a forward of MD after the first was verified is allowed');
-- expired: swept by the real function, and not swept
select pg_temp.fwd('fe', 'PKG', '00000000-0000-4000-8000-000000003511', 'ME', 'user');
select pg_temp.age('fe');
select lives_ok($$select pg_temp.fwd('fe2', 'PKG', '00000000-0000-4000-8000-000000003511', 'ME', 'user')$$, 'a forward of ME after the first expired WITHOUT a sweep (still proposed) is allowed');
select pg_temp.fwd('fg', 'PKG', '00000000-0000-4000-8000-000000003511', 'MG', 'user');
select pg_temp.age('fg');
select is((select core.act_expire_stale('PKG')), 2, 'the sweep expires the two aged forwards');
select lives_ok($$select pg_temp.fwd('fg2', 'PKG', '00000000-0000-4000-8000-000000003511', 'MG', 'user')$$, 'a forward of MG after the first expired (swept) is allowed');
-- invalidated: the edit's old row, then the edited one ended
select pg_temp.claims_amr('owner@example.test', 'aal2', extract(epoch from now())::bigint);
set local role authenticated;
select core.act_reject('PKG', (select id from act.proposed_actions where connection_id = '00000000-0000-4000-8000-000000003511' and status = 'proposed' and proposer_kind = 'user' and payload -> 'forwardOf' ->> 'messageId' = 'MA'), 'no');
reset role;
select ok(exists (select 1 from act.proposed_actions where payload -> 'forwardOf' ->> 'messageId' = 'MA' and status = 'invalidated' and connection_id = '00000000-0000-4000-8000-000000003511'), 'the edit left an invalidated forward of MA');
-- (a pending job proposal of the message also holds the slot, like the reply rule: the owner rejects it first)
select pg_temp.claims_amr('owner@example.test', 'aal2', extract(epoch from now())::bigint);
set local role authenticated;
select core.act_reject('PKG', (select id from ids where k = 'fjob'), 'no');
reset role;
select lives_ok($$select pg_temp.fwd('f1z', 'PKG', '00000000-0000-4000-8000-000000003511', 'MA', 'user')$$, 'a forward of MA after the first was invalidated (edited) and the edited one rejected is allowed');

-- ---------------------------------------------------------------- the rule is per connection, and only a pending row holds the slot
select lives_ok($$select pg_temp.fwd('fpk2', 'PKG', '00000000-0000-4000-8000-000000003513', 'MA', 'user')$$, 'the same message id on ANOTHER connection of the SAME lane is allowed (the rule is per connection)');

-- ---------------------------------------------------------------- CROSS-LANE denial
-- The APK mailbox owner (the owner persona) holds the APK membership: the positive control reads and approves an APK forward, and while that
-- forward is approved (not 'proposed') a new forward of the same message is allowed (only proposed rows hold the slot, as for replies).
select pg_temp.fwd('fapk2', 'APK', '00000000-0000-4000-8000-000000003512', 'MX', 'user');
select pg_temp.claims_amr('owner@example.test', 'aal2', extract(epoch from now())::bigint);
set local role authenticated;
select is((select count(*)::int from core.act_get('APK', (select id from ids where k = 'fapk'))), 1, 'control: the APK mailbox owner, a member of APK, reads the APK forward');
select lives_ok(format($$select core.act_approve('APK', %L, %L)$$, (select id from ids where k = 'fapk'), pg_temp.hash('fapk')), 'control: the APK mailbox owner approves the APK forward');
reset role;
select is((select status from act.proposed_actions where id = (select id from ids where k = 'fapk')), 'approved', 'control: the APK forward is approved');
select lives_ok($$select pg_temp.fwd('fapk3', 'APK', '00000000-0000-4000-8000-000000003512', 'MA', 'user')$$, 'while the first forward is approved (not proposed) a new forward of the same message is allowed');
-- LANE ONLY: the same person, still the owner of the APK mailbox (the connection row is untouched), loses the APK membership (as 304 does, no trigger disabled).
delete from core.memberships where lane_id = 'APK' and user_id = pg_temp.uid('owner@example.test');
select pg_temp.claims_amr('owner@example.test', 'aal2', extract(epoch from now())::bigint);
set local role authenticated;
select is((select count(*)::int from core.act_get('APK', (select id from ids where k = 'fapk2'))), 0, 'CROSS-LANE: the mailbox owner without the APK membership cannot read the APK forward (act_get)');
select throws_ok(format($$select core.act_approve('APK', %L, %L)$$, (select id from ids where k = 'fapk2'), pg_temp.hash('fapk2')), '42501', 'act: the owner role in this lane is required', 'CROSS-LANE: the mailbox owner without the APK membership cannot approve the APK forward (the lane refusal)');
select is((select count(*)::int from core.act_get('PKG', (select id from ids where k = 'fd'))), 1, 'control: the same person still reads in PKG');
reset role;
select is((select status from act.proposed_actions where id = (select id from ids where k = 'fapk2')), 'proposed', 'the refused approval left the APK forward pending');
-- A different person: a PKG-only member (not a member of APK, not the mailbox owner).
select pg_temp.claims_amr('admin-technical@example.test', 'aal2', extract(epoch from now())::bigint);
set local role authenticated;
select is((select count(*)::int from core.act_get('APK', (select id from ids where k = 'fapk2'))), 0, 'CROSS-USER and lane: a PKG-only user cannot read the APK forward (act_get)');
select throws_ok(format($$select core.act_approve('APK', %L, %L)$$, (select id from ids where k = 'fapk2'), pg_temp.hash('fapk2')), '42501', 'act: the owner role in this lane is required', 'CROSS-USER and lane: a PKG-only user cannot approve the APK forward');
reset role;

select * from finish();
rollback;
