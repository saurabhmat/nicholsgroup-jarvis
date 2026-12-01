-- T-311: SYNTHETIC data for the group Home end-to-end specs, LOCAL stack only (CLAUDE.md rule 10: no real records; every address is on example.test).
-- Loaded by apps/web/scripts/e2e-reset.mjs ONLY when GROUP_SEED=1, after the reset; removed again by group-home-down.sql when the run ends.
-- Two companies (NC, PKG) with mail and calendar for the owner persona, one PKG QuickBooks connection (books for PKG only, as in the real set-up), saved summaries, one pending approval
-- in PKG, and a second person (admin-technical@) who has a mailbox in both companies but whose NC role has no mail view. No mail body or document text is stored (rule 6): subjects and
-- sender names only, as the existing home-shots fixture. Times are relative to now() (mail) or to the start of today in America/New_York (calendar), so the sections always have rows.
-- Every row carries its lane_id. Fixed ids end in 311xxxx so the down file can remove exactly these rows.
begin;

-- NC is a registered lane that is not enabled in the seed (only PKG is); the group run enables it (the test server lists NC,PKG). group-home-down.sql puts it back.
update core.lanes set enabled = true where code = 'NC';

-- Memberships: the second person is also a member of NC, with a role that holds no mail view (finance_operator). The seeded memberships stay as they are.
insert into core.memberships (user_id, lane_id, role, views)
select u.id, 'NC', 'finance_operator', '{}' from auth.users u where u.email = 'admin-technical@example.test'
on conflict do nothing;

-- NC is a mail-and-calendar company: a NEW (insert-only) config version limits its modules, as the real NC does (T-265). PKG keeps its seeded config.
insert into core.lane_config (lane_id, version, config)
select 'NC', coalesce(max(version), 0) + 1, '{"enabled_modules":["comms","calendar"],"limit_to_enabled_modules":true}'::jsonb from core.lane_config where lane_id = 'NC';

-- Connections: owner mailboxes in PKG and NC, the second person's mailboxes in both, one QuickBooks connection in PKG.
insert into core.connections (id, lane_id, provider, external_account_id, status, features, last_sync_at, owner_user_id)
select v.id::uuid, v.lane, v.provider, v.account, 'active', '{}', now() - interval '3 minutes', case when v.provider = 'google' then (select id from auth.users where email = v.owner) end
from (values
  ('00000000-0000-4000-8000-0000003110a1', 'PKG', 'google', 'ops@example.test', 'owner@example.test'),
  ('00000000-0000-4000-8000-0000003110a2', 'NC', 'google', 'nc-ops@example.test', 'owner@example.test'),
  ('00000000-0000-4000-8000-0000003110a3', 'PKG', 'google', 'admin-pkg@example.test', 'admin-technical@example.test'),
  ('00000000-0000-4000-8000-0000003110a4', 'NC', 'google', 'admin-nc@example.test', 'admin-technical@example.test'),
  ('00000000-0000-4000-8000-0000003110b1', 'PKG', 'quickbooks', '1001', 'owner@example.test')
) as v(id, lane, provider, account, owner);
insert into core.sync_cursors (lane_id, connection_id, stream, cursor_value, updated_at)
select c.lane_id, c.id, s.stream, 'group-1', now() - interval '3 minutes'
from core.connections c cross join (values ('mail'), ('calendar')) as s(stream)
where c.id in ('00000000-0000-4000-8000-0000003110a1', '00000000-0000-4000-8000-0000003110a2', '00000000-0000-4000-8000-0000003110a3', '00000000-0000-4000-8000-0000003110a4');

-- Mail. Owner, PKG: four threads waiting on the owner; the one at 2 hours is the one PKG's saved summary marks "no reply needed". Owner, NC: four threads.
-- With rows at 0.5, 1, 2, 2.5, 3, 4, 5, 6 and 7 hours the group list shows five (NC 0.5, PKG 1, NC 2.5, PKG 3, NC 4: the 2-hour PKG thread is removed by the summary, so the NC 4-hour
-- thread moves up), "2 more in Pub K Group" and "1 more in Nichols Capital".
insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
values
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'google', 'g311-nc1', 'g311t-nc1', 'rhea.mason@lenders.example.test', 'Rhea Mason', '[{"address":"nc-ops@example.test"}]', 'Fixture NC 1: term sheet questions', now() - interval '30 minutes', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'google', 'g311-pkg1', 'g311t-pkg1', 'dana.whitfield@acme-federal.example.test', 'Dana Whitfield', '[{"address":"ops@example.test"}]', 'Fixture PKG 1: evidence package questions', now() - interval '1 hour', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'google', 'g311-pkg-noreply', 'g311t-pkg-noreply', 'marcus.lee@harborline.example.test', 'Marcus Lee', '[{"address":"ops@example.test"}]', 'Fixture PKG noreply: meeting notes shared', now() - interval '2 hours', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'google', 'g311-nc2', 'g311t-nc2', 'tom.becker@clearwater.example.test', 'Tom Becker', '[{"address":"nc-ops@example.test"}]', 'Fixture NC 2: closing checklist', now() - interval '150 minutes', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'google', 'g311-pkg3', 'g311t-pkg3', 'priya.nair@northgate.example.test', 'Priya Nair', '[{"address":"ops@example.test"}]', 'Fixture PKG 3: access question', now() - interval '3 hours', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'google', 'g311-nc3', 'g311t-nc3', 'elena.ruiz@summitgov.example.test', 'Elena Ruiz', '[{"address":"nc-ops@example.test"}]', 'Fixture NC 3: site visit scheduling', now() - interval '4 hours', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'google', 'g311-pkg4', 'g311t-pkg4', 'sam.okafor@brightpath.example.test', 'Sam Okafor', '[{"address":"ops@example.test"}]', 'Fixture PKG 4: onboarding forms', now() - interval '5 hours', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'google', 'g311-nc4', 'g311t-nc4', 'jordan.price@acme-federal.example.test', 'Jordan Price', '[{"address":"nc-ops@example.test"}]', 'Fixture NC 4: insurance certificate', now() - interval '6 hours', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'google', 'g311-pkg5', 'g311t-pkg5', 'avery.chen@northgate.example.test', 'Avery Chen', '[{"address":"ops@example.test"}]', 'Fixture PKG 5: questionnaire follow-up', now() - interval '7 hours', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  -- the second person's own mail (a role without a mail view in NC must show none of the NC row)
  ('PKG', '00000000-0000-4000-8000-0000003110a3', 'google', 'g311-adm-pkg', 'g311t-adm-pkg', 'dana.whitfield@acme-federal.example.test', 'Dana Whitfield', '[{"address":"admin-pkg@example.test"}]', 'Fixture admin PKG: access request', now() - interval '1 hour', false, false, '{INBOX,UNREAD}', true, 'INBOX'),
  ('NC', '00000000-0000-4000-8000-0000003110a4', 'google', 'g311-adm-nc', 'g311t-adm-nc', 'rhea.mason@lenders.example.test', 'Rhea Mason', '[{"address":"admin-nc@example.test"}]', 'Fixture admin NC: hidden by role', now() - interval '1 hour', false, false, '{INBOX,UNREAD}', true, 'INBOX');

-- Calendar. "Today" is the New York day. The same invitation (title, times, link) in both companies at 14:00; two different overlapping meetings at 16:00 (PKG) and 16:30 (NC).
-- Later days (1 to 5) for "Next 7 days", each with an outside attendee so it is notable; the same later invitation in both companies on day 3.
insert into cal.event_index (lane_id, connection_id, provider, calendar_id, event_id, title, organizer_email, organizer_name, start_at, end_at, timezone, attendees, status, online_meeting_url, source_url)
select v.lane, v.conn::uuid, 'google', 'primary', v.event_id, v.title, v.me, 'Ops',
  ((date_trunc('day', now() at time zone 'America/New_York') + v.start_offset) at time zone 'America/New_York'),
  ((date_trunc('day', now() at time zone 'America/New_York') + v.end_offset) at time zone 'America/New_York'),
  'America/New_York',
  jsonb_build_array(jsonb_build_object('email', v.me, 'name', 'Ops', 'response', 'accepted'), jsonb_build_object('email', v.guest, 'name', 'Guest', 'response', 'accepted')),
  'confirmed', v.url, 'https://calendar.example.test/event?eid=' || v.event_id
from (values
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'ops@example.test', 'g311-e-pkg-board', 'Fixture shared board sync', interval '14 hours', interval '15 hours', 'dana.whitfield@acme-federal.example.test', 'https://meet.example.test/fixture-board'),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'nc-ops@example.test', 'g311-e-nc-board', 'Fixture shared board sync', interval '14 hours', interval '15 hours', 'dana.whitfield@acme-federal.example.test', 'https://meet.example.test/fixture-board'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'ops@example.test', 'g311-e-pkg-call', 'Fixture PKG pricing call', interval '16 hours', interval '17 hours', 'tom.becker@clearwater.example.test', 'https://meet.example.test/fixture-pkg-call'),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'nc-ops@example.test', 'g311-e-nc-call', 'Fixture NC lender call', interval '16 hours 30 minutes', interval '17 hours 30 minutes', 'rhea.mason@lenders.example.test', 'https://meet.example.test/fixture-nc-call'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'ops@example.test', 'g311-e-pkg-d1', 'Fixture PKG later 1', interval '1 day 15 hours', interval '1 day 16 hours', 'marcus.lee@harborline.example.test', null),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'ops@example.test', 'g311-e-pkg-d3', 'Fixture shared later review', interval '3 days 14 hours', interval '3 days 15 hours', 'elena.ruiz@summitgov.example.test', 'https://meet.example.test/fixture-later'),
  ('PKG', '00000000-0000-4000-8000-0000003110a1', 'ops@example.test', 'g311-e-pkg-d5', 'Fixture PKG later 5', interval '5 days 13 hours', interval '5 days 14 hours', 'sam.okafor@brightpath.example.test', null),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'nc-ops@example.test', 'g311-e-nc-d2', 'Fixture NC later 2', interval '2 days 15 hours', interval '2 days 16 hours', 'rhea.mason@lenders.example.test', null),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'nc-ops@example.test', 'g311-e-nc-d3', 'Fixture shared later review', interval '3 days 14 hours', interval '3 days 15 hours', 'elena.ruiz@summitgov.example.test', 'https://meet.example.test/fixture-later'),
  ('NC', '00000000-0000-4000-8000-0000003110a2', 'nc-ops@example.test', 'g311-e-nc-d4', 'Fixture NC later 4', interval '4 days 10 hours', interval '4 days 11 hours', 'jordan.price@acme-federal.example.test', null)
) as v(lane, conn, me, event_id, title, start_offset, end_offset, guest, url);

-- Saved summaries (one per company, the owner's own). The guard asks core.may_brief, which resolves a person only for service_role (or the person's own AAL2 session): the insert runs as service_role.
select set_config('g311.owner', id::text, true) from auth.users where email = 'owner@example.test';
set local role service_role;
-- (Saved summaries continue) PKG's marks the "noreply" thread as needing no reply; NC's has no note. Synthetic text only.
insert into brief.briefings (id, lane_id, owner_user_id, trigger, status, prepared_at, window_from, window_to, content, coverage, source_refs, model)
select v.id::uuid, v.lane, current_setting('g311.owner')::uuid, 'manual', 'ready', now() - interval '20 minutes', now() - interval '1 day', now() - interval '20 minutes', v.content::jsonb, '[]'::jsonb, v.refs::jsonb, 'synthetic-fixture'
from (values
  ('00000000-0000-4000-8000-0000003110c1', 'PKG',
   '{"lines":["Fixture summary for Pub K Group: four threads wait on you, one of them needs no reply.","Fixture second line for Pub K Group.","Fixture third line for Pub K Group."],"attention":[{"ref":"r1","what":"Meeting notes were shared","why":"Information only","next":"Nothing to do","needsReply":false}],"deadlines":[],"priorities":[{"text":"Fixture priority for Pub K Group","reason":"Fixture reason","refs":[]},{"text":"Fixture shared priority","reason":"Fixture reason","refs":[]}],"replies":[],"moreReplies":[],"notes":[]}',
   '[{"ref":"r1","connectionId":"00000000-0000-4000-8000-0000003110a1","messageId":"g311-pkg-noreply","threadKey":"g311t-pkg-noreply","mailbox":"ops@example.test","fromAddress":"marcus.lee@harborline.example.test","fromName":"Marcus Lee","subject":"Fixture PKG noreply: meeting notes shared","receivedAt":"2026-01-01T00:00:00Z","sourceUrl":null,"reason":"unread","kind":"unread"}]'),
  ('00000000-0000-4000-8000-0000003110c2', 'NC',
   '{"lines":["Fixture summary for Nichols Capital: four threads wait on you."],"attention":[],"deadlines":[],"priorities":[{"text":"Fixture priority for Nichols Capital","reason":"Fixture reason","refs":[]},{"text":"fixture shared priority","reason":"Fixture reason","refs":[]}],"replies":[],"moreReplies":[],"notes":[]}',
   '[]')
) as v(id, lane, content, refs);
reset role;

-- Money (PKG only): a bank account the lane config maps to PKG, one invoice past due, a finished normalize run, and the sync rows it was made from (the "as of"). NC has no QuickBooks.
-- T-332: the "as of" of every processed figure is the READ time of the run (data_read_at: the start of the newest succeeded whole-connection sync, not a webhook, not the reports or processing job),
-- never the processing time or the connection's last sync. The four times are four different minutes on purpose so a page can be told which one it draws:
--   15 minutes ago  start of the succeeded scheduled sync  = the run's data_read_at   (what the page must show)
--   12 / 10 minutes ago  the processing run's start / finish
--    5 minutes ago  a succeeded WEBHOOK sync (a subset of entity types: it must NOT count as a read)
--    4 minutes ago  a succeeded REPORTS job row (must NOT count either)
--    3 minutes ago  core.connections.last_sync_at (set above)
insert into core.sync_runs (id, lane_id, connection_id, kind, trigger, status, started_at, finished_at, job)
values
  ('00000000-0000-4000-8000-0000003110e1', 'PKG', '00000000-0000-4000-8000-0000003110b1', 'incremental', 'schedule', 'succeeded', now() - interval '15 minutes', now() - interval '14 minutes', 'sync'),
  ('00000000-0000-4000-8000-0000003110e2', 'PKG', '00000000-0000-4000-8000-0000003110b1', 'incremental', 'webhook', 'succeeded', now() - interval '5 minutes', now() - interval '4 minutes 30 seconds', 'sync'),
  ('00000000-0000-4000-8000-0000003110e3', 'PKG', '00000000-0000-4000-8000-0000003110b1', 'snapshot', 'schedule', 'succeeded', now() - interval '4 minutes', now() - interval '3 minutes 30 seconds', 'reports');
insert into fin.normalize_runs (lane_id, connection_id, mapping_mode, class_tracking, class_fallback, counts, started_at, finished_at, data_read_at)
values ('PKG', '00000000-0000-4000-8000-0000003110b1', 'file_class', true, false, '{}', now() - interval '12 minutes', now() - interval '10 minutes', now() - interval '15 minutes');
insert into fin.accounts (lane_id, connection_id, provider, source_id, name, type, subtype, is_bank, entity_code, active, current_balance)
values ('PKG', '00000000-0000-4000-8000-0000003110b1', 'quickbooks', 'bank-synthetic-1', 'Synthetic operating account', 'Bank', 'Checking', true, 'PKG', true, 48250.00);
insert into fin.invoices (lane_id, connection_id, provider, source_id, customer_id, customer_name, issue_date, due_date, total, balance, entity_code, currency_code)
values ('PKG', '00000000-0000-4000-8000-0000003110b1', 'quickbooks', 'inv-g311-1', 'cust-1', 'Synthetic Customer', current_date - 70, current_date - 45, 1200.00, 1200.00, 'PKG', 'USD');

-- One approval waiting in PKG (a saved email draft proposal; synthetic target and payload, no mail text).
insert into act.proposed_actions (id, lane_id, action_type, connection_id, provider, target, payload, payload_schema_version, payload_sha256, rationale, proposer_kind, status, expires_at)
values ('00000000-0000-4000-8000-0000003110d1', 'PKG', 'email.save_draft', '00000000-0000-4000-8000-0000003110a1', 'google', '{"fixture":true}', '{"fixture":true}', 1, repeat('a', 64), 'Synthetic fixture proposal', 'user', 'proposed', now() + interval '2 days');
commit;
