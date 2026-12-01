-- T-311: removes exactly what group-home.sql added (LOCAL stack only). Proposals and lane config versions are never deleted by the app (guard triggers, restrict keys), so this file runs as the
-- local superuser with session_replication_role = replica (triggers and keys off), inside one transaction, and only for rows with this fixture's ids.
begin;
set local session_replication_role = replica;
delete from act.status_history where action_id = '00000000-0000-4000-8000-0000003110d1';
delete from act.proposed_actions where id = '00000000-0000-4000-8000-0000003110d1';
delete from brief.briefings where id in ('00000000-0000-4000-8000-0000003110c1', '00000000-0000-4000-8000-0000003110c2');
delete from fin.invoices where connection_id = '00000000-0000-4000-8000-0000003110b1';
delete from fin.accounts where connection_id = '00000000-0000-4000-8000-0000003110b1';
delete from fin.normalize_runs where connection_id = '00000000-0000-4000-8000-0000003110b1';
delete from core.sync_runs where connection_id = '00000000-0000-4000-8000-0000003110b1';
delete from cal.event_index where connection_id::text like '00000000-0000-4000-8000-0000003110a_';
delete from comms.message_index where connection_id::text like '00000000-0000-4000-8000-0000003110a_';
delete from core.sync_cursors where connection_id::text like '00000000-0000-4000-8000-0000003110__';
delete from core.connections where id::text like '00000000-0000-4000-8000-0000003110__';
delete from core.memberships where lane_id = 'NC' and role = 'finance_operator' and user_id = (select id from auth.users where email = 'admin-technical@example.test');
delete from core.lane_config where lane_id = 'NC' and version > 1;
update core.lanes set enabled = false where code = 'NC';
commit;
