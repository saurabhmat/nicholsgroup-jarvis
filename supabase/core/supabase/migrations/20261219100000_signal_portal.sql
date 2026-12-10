-- T-393 (docs/specs/signal.md 7.2 to 7.4, 8.2): Signal in the portal, database part. Provider `signal` (a Signal account linked to the portal as a second device), the owner-only rule,
-- the per-person account limit, the three portal tables, the writer functions, the bridge secret store and the two policy fields. Models: 20261130100000_teams_connections.sql (provider,
-- owner, identity), 20261204100000_teams_several_accounts.sql (the limit), 20261203100000_teams_activity.sql (owner-only comms table, `comms` writers and thin `core` wrappers).
-- This migration changes NO company's settings, policy or approvals_live, and nothing of mail, Teams, Monday or QuickBooks.
--
-- Newest definition each replaced object started from:
--   connections_provider_check, webhook_events_provider_check ........ 20261130100000_teams_connections.sql lines 25-27 and 33-35
--   connections_owner_only_mail ...................................... 20261130100000_teams_connections.sql lines 42-44
--   core.connections_identity_immutable .............................. 20261130100000_teams_connections.sql lines 61-88 (one clause added: a pending Signal row's placeholder account id is replaced once)
--   policy connections_select on core.connections .................... 20261124100000_connections_owner_own_mail.sql lines 124-134 (the lane-wide branch leaves out Signal rows)
--   lane_policies_write_actions_allowed_check ........................ 20261202100000_approvals_teams.sql lines 24-26 (`signal_send` added)
-- core.oauth_states is NOT changed: a Signal link is a QR code, never an OAuth connect, so no state row of that provider exists (its check is a separate constraint).
-- act.proposed_actions_provider_check and every approvals function are NOT changed here: the send action is T-397.
--
-- Decisions where the spec was silent (also in .agent/pr/T-393.md):
--   * the number hint is a NEW column core.connections.signal_number_hint (two digits), not account_identity: account_identity is the composio / Google key and is immutable once set.
--   * a pending Signal row is made BEFORE the account id is known (the QR code comes first), so it carries the placeholder `pending:<connection id>`; the one update that replaces it with the
--     account id (lower-case UUID) is allowed by the immutability trigger only for a pending Signal row and only once. A non-pending Signal row must carry the account id (check).
--   * features: a Signal row always carries both `signal_read` and `signal_send` (check), as the spec says "always written".
--   * the account limit reads `signal.max_accounts_per_person` of the newest lane_config (1..2; anything else is 1) and raises D0024, as Teams does.
--   * admins: the lane-wide branch of the connections policy leaves out Signal rows; core.signal_connections_health(lane) is the one reader of a Signal row's health columns (no account id, no hint).
--   * core.signal_bridge_secrets (private, RLS on, no policy, no grant) maps (company, direction, current|previous) to a Vault secret id, as core.connection_secrets does.
--   * core.signal_bridge_health_put is the one service-only writer of comms.signal_bridge_health (`comms` is not exposed to the API, so the table needs a function to be written).
--   * comms.signal_ingest returns {"status": "ok"|"not_kept", "accepted": [event ids]}; a refused connection or a malformed event RAISES (nothing written, the whole batch).
-- Tests: 353_signal.test.sql. Catalog tests 050, 335, 336, 337 and 339 list the new objects on purpose.

-- ---------------------------------------------------------------- 1. core.lane_policies
alter table core.lane_policies add column store_messenger_text boolean not null default false;
alter table core.lane_policies add column messenger_text_retention_days integer not null default 90
  constraint lane_policies_messenger_text_retention_days_check check (messenger_text_retention_days between 1 and 365);
comment on column core.lane_policies.store_messenger_text is 'T-393 (signal 7.1): true = the company''s Signal message text may be kept in its own database, readable by the connection''s owner only. Changed by operator files only.';
comment on column core.lane_policies.messenger_text_retention_days is 'T-393: days a kept Signal message is kept (1 - 365, default 90), then deleted by comms.signal_purge.';

alter table core.lane_policies drop constraint if exists lane_policies_write_actions_allowed_check;
alter table core.lane_policies add constraint lane_policies_write_actions_allowed_check
  check (write_actions_allowed <@ array['email_draft', 'email_send', 'calendar', 'monday', 'notion', 'qbo_disconnect', 'teams_send', 'signal_send']::text[]);

-- ---------------------------------------------------------------- 2. core.connections: provider, owner, account, hint
alter table core.connections drop constraint connections_provider_check;
alter table core.connections add constraint connections_provider_check
  check (provider in ('quickbooks', 'stripe', 'gohighlevel', 'google', 'microsoft', 'microsoft_teams', 'monday', 'notion', 'timesolv', 'signal'));

alter table core.webhook_events drop constraint webhook_events_provider_check;
alter table core.webhook_events add constraint webhook_events_provider_check
  check (provider in ('quickbooks', 'stripe', 'gohighlevel', 'google', 'microsoft', 'microsoft_teams', 'monday', 'notion', 'timesolv', 'signal'));

alter table core.connections drop constraint connections_owner_only_mail;
alter table core.connections add constraint connections_owner_only_mail
  check (owner_user_id is null or provider in ('google', 'microsoft', 'microsoft_teams', 'signal'));
alter table core.connections add constraint connections_signal_has_owner
  check (provider <> 'signal' or owner_user_id is not null);

alter table core.connections add column signal_number_hint text;
comment on column core.connections.signal_number_hint is 'T-393: the last two digits of a Signal account''s number, for "Linked as the Signal account ending in 00". Signal rows only; never the number.';
alter table core.connections add constraint connections_signal_hint_check
  check (signal_number_hint is null or (provider = 'signal' and signal_number_hint ~ '^[0-9]{2}$'));
-- the account id (ACI, lower-case UUID) of a linked account; a pending row (the QR code is shown before the account is known) holds `pending:<uuid>` until the link finishes
alter table core.connections add constraint connections_signal_account_check
  check (provider <> 'signal'
         or external_account_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or (status = 'pending' and external_account_id ~ '^pending:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));
alter table core.connections add constraint connections_signal_features_check
  check (provider <> 'signal' or (features ?& array['signal_read', 'signal_send']));

create or replace function core.connections_identity_immutable() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.lane_id is distinct from old.lane_id or new.provider is distinct from old.provider
     -- T-393: a PENDING Signal row's placeholder account id is replaced once by the real account id; nothing else about the account changes, ever
     or (new.external_account_id is distinct from old.external_account_id
         and not (old.provider = 'signal' and old.status = 'pending' and old.external_account_id ~ '^pending:' and new.external_account_id !~ '^pending:'))
     or new.transport is distinct from old.transport or new.toolkit is distinct from old.toolkit
     or (old.account_identity is not null and new.account_identity is distinct from old.account_identity) then
    raise exception 'core.connections: lane, provider, account, transport and toolkit cannot change' using errcode = '42501';
  end if;
  -- T-247: the owner is set once (a legacy row has none) and never changes or clears.
  if old.owner_user_id is not null and new.owner_user_id is distinct from old.owner_user_id then
    raise exception 'core.connections: the owner cannot change' using errcode = '42501';
  end if;
  -- T-254: the Microsoft tenant and cloud are set once (null -> value, together by the check) and never change or clear.
  if (old.tenant_id is not null and new.tenant_id is distinct from old.tenant_id)
     or (old.cloud is not null and new.cloud is distinct from old.cloud) then
    raise exception 'core.connections: the tenant and cloud cannot change' using errcode = '42501';
  end if;
  -- T-278: the Entra object id of a Teams account is set once and never changes or clears.
  if old.entra_object_id is not null and new.entra_object_id is distinct from old.entra_object_id then
    raise exception 'core.connections: the Entra object id cannot change' using errcode = '42501';
  end if;
  -- T-393: the number hint of a Signal account is set once with the account id and never changes or clears.
  if old.signal_number_hint is not null and new.signal_number_hint is distinct from old.signal_number_hint then
    raise exception 'core.connections: the number hint cannot change' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function core.connections_identity_immutable() from public, anon, authenticated;

grant select (signal_number_hint) on core.connections to authenticated;

-- ---------------------------------------------------------------- 3. who reads a Signal row
-- Own rows only (the owner, with own_mail); the lane-wide branch (owner and admin_technical read the health of every connection) leaves Signal rows out: a Signal row's account id is its owner's alone.
drop policy connections_select on core.connections;
create policy connections_select on core.connections
  for select to authenticated
  using (
    (select auth.jwt() ->> 'aal') = 'aal2'
    and (
      (provider <> 'signal'
       and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'connections'))::text[]))
      or (owner_user_id = (select auth.uid())
          and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'own_mail'))::text[]))
    )
  );

-- The health columns of the company's Signal rows for owner and admin_technical (the `connections` view): never the account id, never the number hint. A function (definer) and not a view:
-- the table's own policy hides Signal rows from the lane-wide branch, and the catalog test (050) wants every view to be security_invoker.
create function core.signal_connections_health(p_lane text)
returns table (id uuid, lane_id text, status text, features jsonb, owner_user_id uuid, features_checked_at timestamptz, last_sync_at timestamptz, last_error jsonb, created_at timestamptz, updated_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.lane_id, c.status, c.features, c.owner_user_id, c.features_checked_at, c.last_sync_at, c.last_error, c.created_at, c.updated_at
  from core.connections c
  where c.provider = 'signal'
    and c.lane_id = p_lane
    and (select auth.jwt() ->> 'aal') = 'aal2'
    and c.lane_id = any (core.allowed_lanes((select auth.uid()), 'connections'))
  order by c.created_at, c.id;
$$;
comment on function core.signal_connections_health(text) is 'T-393: the health columns of a company''s Signal connections for the roles holding the `connections` view, at AAL2. No account id, no number hint. No row for anyone else.';
revoke all on function core.signal_connections_health(text) from public, anon, service_role;
grant execute on function core.signal_connections_health(text) to authenticated;

-- ---------------------------------------------------------------- 4. my Signal connections (one definition)
create function core.signal_connection_ids(p_uid uuid, p_lane text default null) returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(c.id order by c.id), '{}'::uuid[])
  from core.connections c
  where core.may_resolve(p_uid)
    and p_uid is not null
    and c.owner_user_id = p_uid
    and c.provider = 'signal'
    and (p_lane is null or c.lane_id = p_lane)
    and c.lane_id = any (core.allowed_lanes(p_uid, 'own_mail'));
$$;
comment on function core.signal_connection_ids(uuid, text) is
  'T-393: ids of the Signal connections p_uid owns (in p_lane, or any lane when null), while p_uid holds own_mail there. Empty unless p_uid is the caller at AAL2 or the caller is service_role.';
revoke all on function core.signal_connection_ids(uuid, text) from public, anon;
grant execute on function core.signal_connection_ids(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------- 5. the account limit (as core.teams_account_limit and the Teams trigger)
create function core.signal_account_limit(p_lane text) returns int
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_raw jsonb;
  v_num numeric;
begin
  if p_lane is null then
    return 1;
  end if;
  select c.config #> '{signal,max_accounts_per_person}' into v_raw
  from core.lane_config c where c.lane_id = p_lane order by c.version desc limit 1;
  if v_raw is null or pg_catalog.jsonb_typeof(v_raw) <> 'number' then
    return 1;
  end if;
  v_num := (v_raw #>> '{}')::numeric;
  if v_num <> pg_catalog.trunc(v_num) or v_num < 1 or v_num > 2 then
    return 1;
  end if;
  return v_num::int;
end;
$$;
comment on function core.signal_account_limit(text) is
  'T-393: how many Signal connections one person may have in the company (lane_config signal.max_accounts_per_person, an integer 1 - 2); anything else, and a lane without a config, is 1; service_role only.';
revoke all on function core.signal_account_limit(text) from public, anon, authenticated;
grant execute on function core.signal_account_limit(text) to service_role;

create function core.connections_signal_account_limit() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_others int;
begin
  if new.status in ('disconnected', 'pending') or new.owner_user_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status not in ('disconnected', 'pending') then
    return new;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('signal_account_limit:' || new.lane_id || ':' || new.owner_user_id::text, 0));
  select pg_catalog.count(*)::int into v_others from core.connections o
  where o.lane_id = new.lane_id and o.provider = 'signal' and o.owner_user_id = new.owner_user_id
    and o.id <> new.id and o.status not in ('disconnected', 'pending');
  if v_others >= core.signal_account_limit(new.lane_id) then
    raise exception 'core.connections: this person already has as many Signal connections in this company as it allows' using errcode = 'D0024';
  end if;
  return new;
end;
$$;
comment on function core.connections_signal_account_limit() is
  'T-393: trigger; a Signal connection becoming usable (insert, or an update of status out of pending or disconnected) is refused with D0024 when its owner would exceed the company limit; advisory lock per (lane, owner); no API execute.';
revoke all on function core.connections_signal_account_limit() from public, anon, authenticated;
create trigger connections_signal_account_limit
  before insert or update of status on core.connections
  for each row when (new.provider = 'signal')
  execute function core.connections_signal_account_limit();

-- ---------------------------------------------------------------- 6. tables
create table comms.signal_conversations (
  id uuid primary key default gen_random_uuid(),
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  connection_id uuid not null,
  kind text not null check (kind in ('direct', 'group')),
  -- direct: the other person's account id (lower-case UUID); group: the group id (base64, at most 64 characters)
  peer_ref text not null check (
    (kind = 'direct' and peer_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    or (kind = 'group' and peer_ref ~ '^[A-Za-z0-9+/_-]{1,64}={0,2}$' and length(peer_ref) <= 64)),
  title text check (title is null or length(title) <= 80),
  last_message_at timestamptz,
  read_through timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (connection_id, lane_id) references core.connections (id, lane_id) on update restrict on delete restrict,
  unique (connection_id, kind, peer_ref),
  unique (id, connection_id, lane_id)
);
comment on table comms.signal_conversations is
  'T-393 (signal 7.3): one Signal conversation of one connection (a person or a group). Title is untrusted and cut at 80. Owner-only select at AAL2; written only by comms.signal_ingest; deleted on disconnect, purge and policy off.';
create index signal_conversations_lane_idx on comms.signal_conversations (lane_id);
create trigger signal_conversations_set_updated_at before update on comms.signal_conversations
  for each row execute function core.set_updated_at();

create table comms.signal_messages (
  id uuid primary key default gen_random_uuid(),
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  connection_id uuid not null,
  conversation_id uuid not null,
  author text not null check (author = 'self' or author ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  author_name text check (author_name is null or length(author_name) <= 80),
  sent_at_ms bigint not null check (sent_at_ms > 0 and sent_at_ms <= 9007199254740991),
  sent_at timestamptz not null,
  body text check (body is null or length(body) <= 10018),
  kind text not null check (kind in ('text', 'view_once', 'attachment_only', 'sticker', 'unsupported', 'deleted')),
  attachment_count integer not null default 0 check (attachment_count between 0 and 100),
  edited_at timestamptz,
  expires_at timestamptz,
  purge_after timestamptz not null,
  via text check (via is null or via in ('phone', 'portal')),
  received_at timestamptz not null default now(),
  -- only a text message carries text: a view-once, deleted, sticker, attachment-only or unsupported row never does
  check (body is null or kind = 'text'),
  foreign key (connection_id, lane_id) references core.connections (id, lane_id) on update restrict on delete restrict,
  foreign key (conversation_id, connection_id, lane_id) references comms.signal_conversations (id, connection_id, lane_id) on update restrict on delete restrict,
  unique (connection_id, conversation_id, author, sent_at_ms)
);
comment on table comms.signal_messages is
  'T-393 (signal 7.3): a kept Signal message. The text is kept only while core.lane_policies.store_messenger_text is true, for messenger_text_retention_days; view-once never. Owner-only select at AAL2; written only by comms.signal_ingest and comms.signal_record_sent.';
create index signal_messages_lane_idx on comms.signal_messages (lane_id);
create index signal_messages_conversation_idx on comms.signal_messages (conversation_id, sent_at desc);
create index signal_messages_purge_after_idx on comms.signal_messages (purge_after);
create index signal_messages_expires_idx on comms.signal_messages (expires_at) where expires_at is not null;

-- a conversation belongs to a Signal connection and to nothing else (the composite foreign key proves the lane; this proves the provider; messages inherit it through their conversation)
create function comms.signal_conversation_provider_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from core.connections c where c.id = new.connection_id and c.lane_id = new.lane_id and c.provider = 'signal') then
    raise exception 'comms.signal_conversations: not a Signal connection of this lane' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function comms.signal_conversation_provider_guard() from public, anon, authenticated;
create trigger signal_conversation_provider_guard before insert or update of connection_id, lane_id on comms.signal_conversations
  for each row execute function comms.signal_conversation_provider_guard();

create table comms.signal_bridge_health (
  lane_id text primary key references core.lanes (code) on update restrict on delete restrict,
  checked_at timestamptz not null,
  reachable boolean not null,
  program_version text check (program_version is null or length(program_version) between 1 and 32),
  program_released_on date,
  queue_pending integer check (queue_pending is null or queue_pending >= 0),
  dropped_total integer check (dropped_total is null or dropped_total >= 0),
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z][a-z0-9_]{0,63}$')
);
comment on table comms.signal_bridge_health is
  'T-393 (signal 7.3): the last health reading of a company''s bridge: numbers, a version and an error code only. Read by owner and admin_technical (the connections view); written by core.signal_bridge_health_put (service_role).';

-- the Vault secrets of a company's bridge (two directions, the current pair and, for 30 minutes after a replace, the previous pair); private like core.connection_secrets
create table core.signal_bridge_secrets (
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  direction text not null check (direction in ('to', 'from')),
  generation text not null check (generation in ('current', 'previous')),
  bridge_id text not null check (bridge_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  vault_secret_id uuid not null unique,
  created_at timestamptz not null default now(),
  valid_until timestamptz,
  primary key (lane_id, direction, generation),
  check ((generation = 'previous') = (valid_until is not null))
);
comment on table core.signal_bridge_secrets is 'T-393: company -> Vault secret ids of the portal-to-bridge secrets (signal 4.3). Private: reached only through core.signal_bridge_secret_* functions; never returns a secret.';
alter table core.signal_bridge_secrets enable row level security;
revoke all on core.signal_bridge_secrets from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 7. RLS
alter table comms.signal_conversations enable row level security;
create policy signal_conversations_select on comms.signal_conversations
  for select to authenticated
  using (
    (select auth.jwt() ->> 'aal') = 'aal2'
    and connection_id = any (core.signal_connection_ids((select auth.uid()), lane_id))
  );
revoke all on comms.signal_conversations from public, anon, authenticated, service_role;
grant select on comms.signal_conversations to authenticated;

alter table comms.signal_messages enable row level security;
create policy signal_messages_select on comms.signal_messages
  for select to authenticated
  using (
    (select auth.jwt() ->> 'aal') = 'aal2'
    and connection_id = any (core.signal_connection_ids((select auth.uid()), lane_id))
  );
revoke all on comms.signal_messages from public, anon, authenticated, service_role;
grant select on comms.signal_messages to authenticated;

alter table comms.signal_bridge_health enable row level security;
create policy signal_bridge_health_select on comms.signal_bridge_health
  for select to authenticated
  using (
    (select auth.jwt() ->> 'aal') = 'aal2'
    and lane_id = any ((select core.allowed_lanes((select auth.uid()), 'connections'))::text[])
  );
revoke all on comms.signal_bridge_health from public, anon, authenticated, service_role;
grant select on comms.signal_bridge_health to authenticated;

-- ---------------------------------------------------------------- 8. event shape (pure)
-- The shape of ONE event of spec 6.2 / packages/signal-wire: exactly the keys of its kind, every id a pattern, every text and number bounded. p_connection is the connection of the call.
create function comms.signal_event_ok(p_e jsonb, p_connection uuid) returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  c_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_kind text;
  v_keys text[];
  v_conv jsonb;
  v_cleaned text;
begin
  if p_e is null or pg_catalog.jsonb_typeof(p_e) <> 'object' or pg_catalog.jsonb_typeof(p_e -> 'kind') <> 'string' then
    return false;
  end if;
  v_kind := p_e ->> 'kind';
  v_keys := case v_kind
    when 'message' then array['attachment_count', 'author_aci', 'author_name', 'connection_id', 'conversation', 'event_id', 'expires_in_s', 'flags', 'kind', 'sent_at', 'text']
    when 'sent_elsewhere' then array['attachment_count', 'author_aci', 'author_name', 'connection_id', 'conversation', 'event_id', 'expires_in_s', 'flags', 'kind', 'sent_at', 'text']
    when 'edit' then array['author_aci', 'connection_id', 'conversation', 'event_id', 'kind', 'sent_at', 'target_sent_at', 'text']
    when 'remote_delete' then array['author_aci', 'connection_id', 'conversation', 'event_id', 'kind', 'sent_at', 'target_sent_at']
    when 'unlinked' then array['connection_id', 'event_id', 'kind']
    else null end;
  if v_keys is null or (select pg_catalog.array_agg(k order by k) from pg_catalog.jsonb_object_keys(p_e) k) is distinct from v_keys then
    return false;
  end if;
  -- ids
  if pg_catalog.jsonb_typeof(p_e -> 'connection_id') <> 'string' or (p_e ->> 'connection_id') <> p_connection::text then
    return false;
  end if;
  if pg_catalog.jsonb_typeof(p_e -> 'event_id') <> 'string'
     or (p_e ->> 'event_id') !~ ('^' || c_uuid || ':(self|' || c_uuid || '):[0-9]{1,16}:(message|sent_elsewhere|edit|remote_delete|unlinked)$')
     or pg_catalog.length(p_e ->> 'event_id') > 120
     or (p_e ->> 'event_id') !~ (':' || v_kind || '$')
     or (p_e ->> 'event_id') not like (p_connection::text || ':%') then
    return false;
  end if;
  if v_kind = 'unlinked' then
    return true;
  end if;
  -- author
  if pg_catalog.jsonb_typeof(p_e -> 'author_aci') <> 'string' then
    return false;
  end if;
  if v_kind = 'message' and (p_e ->> 'author_aci') !~ ('^' || c_uuid || '$') then
    return false;
  elsif v_kind = 'sent_elsewhere' and (p_e ->> 'author_aci') <> 'self' then
    return false;
  elsif (p_e ->> 'author_aci') !~ ('^(self|' || c_uuid || ')$') then
    return false;
  end if;
  -- conversation
  v_conv := p_e -> 'conversation';
  if pg_catalog.jsonb_typeof(v_conv) <> 'object' or pg_catalog.jsonb_typeof(v_conv -> 'kind') <> 'string' then
    return false;
  end if;
  if (v_conv ->> 'kind') = 'direct' then
    if (select pg_catalog.array_agg(k order by k) from pg_catalog.jsonb_object_keys(v_conv) k) is distinct from array['aci', 'kind']
       or pg_catalog.jsonb_typeof(v_conv -> 'aci') <> 'string' or (v_conv ->> 'aci') !~ ('^' || c_uuid || '$') then
      return false;
    end if;
  elsif (v_conv ->> 'kind') = 'group' then
    v_cleaned := (select pg_catalog.string_agg(k, ',' order by k) from pg_catalog.jsonb_object_keys(v_conv) k);
    if v_cleaned not in ('group_id,kind', 'group_id,group_name,kind')
       or pg_catalog.jsonb_typeof(v_conv -> 'group_id') <> 'string'
       or (v_conv ->> 'group_id') !~ '^[A-Za-z0-9+/_-]{1,64}={0,2}$' or pg_catalog.length(v_conv ->> 'group_id') > 64
       or (v_conv ? 'group_name' and (pg_catalog.jsonb_typeof(v_conv -> 'group_name') <> 'string' or pg_catalog.length(v_conv ->> 'group_name') > 80)) then
      return false;
    end if;
  else
    return false;
  end if;
  -- sent_at (ms)
  if pg_catalog.jsonb_typeof(p_e -> 'sent_at') <> 'number' or (p_e ->> 'sent_at') !~ '^[1-9][0-9]{0,15}$' or (p_e ->> 'sent_at')::numeric > 9007199254740991 then
    return false;
  end if;
  if v_kind in ('edit', 'remote_delete') then
    if pg_catalog.jsonb_typeof(p_e -> 'target_sent_at') <> 'number' or (p_e ->> 'target_sent_at') !~ '^[1-9][0-9]{0,15}$' or (p_e ->> 'target_sent_at')::numeric > 9007199254740991 then
      return false;
    end if;
    if v_kind = 'edit' and (pg_catalog.jsonb_typeof(p_e -> 'text') <> 'string' or pg_catalog.length(p_e ->> 'text') > 10018) then
      return false;
    end if;
    return true;
  end if;
  -- message and sent_elsewhere
  if pg_catalog.jsonb_typeof(p_e -> 'text') = 'string' then
    if pg_catalog.length(p_e ->> 'text') > 10018 then return false; end if;
  elsif pg_catalog.jsonb_typeof(p_e -> 'text') <> 'null' then
    return false;
  end if;
  if pg_catalog.jsonb_typeof(p_e -> 'author_name') = 'string' then
    if pg_catalog.length(p_e ->> 'author_name') > 80 then return false; end if;
  elsif pg_catalog.jsonb_typeof(p_e -> 'author_name') <> 'null' then
    return false;
  end if;
  if pg_catalog.jsonb_typeof(p_e -> 'expires_in_s') <> 'number' or (p_e ->> 'expires_in_s') !~ '^[0-9]{1,8}$' or (p_e ->> 'expires_in_s')::bigint > 31536000 then
    return false;
  end if;
  if pg_catalog.jsonb_typeof(p_e -> 'attachment_count') <> 'number' or (p_e ->> 'attachment_count') !~ '^[0-9]{1,3}$' or (p_e ->> 'attachment_count')::int > 100 then
    return false;
  end if;
  if pg_catalog.jsonb_typeof(p_e -> 'flags') <> 'object'
     or (select pg_catalog.array_agg(k order by k) from pg_catalog.jsonb_object_keys(p_e -> 'flags') k) is distinct from array['sticker', 'unsupported', 'view_once']
     or pg_catalog.jsonb_typeof(p_e -> 'flags' -> 'view_once') <> 'boolean'
     or pg_catalog.jsonb_typeof(p_e -> 'flags' -> 'sticker') <> 'boolean'
     or pg_catalog.jsonb_typeof(p_e -> 'flags' -> 'unsupported') <> 'boolean' then
    return false;
  end if;
  return true;
end;
$$;
comment on function comms.signal_event_ok(jsonb, uuid) is 'T-393: whether one event of the Signal wire contract (spec 6.2) has exactly its keys, patterns and bounds, and names the given connection. Pure; no API execute.';
revoke all on function comms.signal_event_ok(jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- 9. the writers (definer, search_path fixed)
-- comms.signal_ingest: service role only. Returns {"status": "ok"|"not_kept", "accepted": [event ids]}. P0002 for a connection that is not an ACTIVE signal connection of an enabled lane (one answer for
-- unknown, another company's, inactive); 22023 for a batch that is not 1..50 well-formed events (nothing written). Text is kept only when the company's policy says so.
create function comms.signal_ingest(p_lane text, p_connection uuid, p_events jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep boolean;
  v_days integer;
  v_e jsonb;
  v_kind text;
  v_conv_kind text;
  v_peer text;
  v_title text;
  v_conv uuid;
  v_text text;
  v_msg_kind text;
  v_ms bigint;
  v_author text;
  v_expires integer;
  v_n integer;
  v_accepted text[] := '{}';
  c_new integer := 0;
  c_dup integer := 0;
  c_edit integer := 0;
  c_del integer := 0;
  c_unlinked integer := 0;
begin
  if p_lane is null or p_connection is null or p_events is null then
    raise exception 'signal ingest: not found' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from core.connections c join core.lanes l on l.code = c.lane_id and l.enabled
    where c.id = p_connection and c.lane_id = p_lane and c.provider = 'signal' and c.status = 'active'
  ) then
    raise exception 'signal ingest: not found' using errcode = 'P0002';
  end if;
  select p.store_messenger_text, p.messenger_text_retention_days into v_keep, v_days from core.lane_policies p where p.lane_id = p_lane;
  if v_keep is not true then
    return pg_catalog.jsonb_build_object('status', 'not_kept', 'accepted', '[]'::jsonb);
  end if;
  if pg_catalog.jsonb_typeof(p_events) <> 'array' or pg_catalog.jsonb_array_length(p_events) not between 1 and 50 then
    raise exception 'signal ingest: malformed batch' using errcode = '22023';
  end if;
  -- the whole batch is checked first: one bad event writes nothing
  for v_e in select e.value from pg_catalog.jsonb_array_elements(p_events) e loop
    if not comms.signal_event_ok(v_e, p_connection) then
      raise exception 'signal ingest: malformed event' using errcode = '22023';
    end if;
  end loop;

  for v_e in select e.value from pg_catalog.jsonb_array_elements(p_events) e loop
    v_kind := v_e ->> 'kind';
    if v_kind = 'unlinked' then
      update core.connections c set status = 'reconnect_required'
       where c.id = p_connection and c.lane_id = p_lane and c.provider = 'signal' and c.status in ('active', 'degraded');
      get diagnostics v_n = row_count;
      c_unlinked := c_unlinked + v_n;
      v_accepted := v_accepted || (v_e ->> 'event_id');
      continue;
    end if;

    v_conv_kind := v_e #>> '{conversation,kind}';
    v_peer := case when v_conv_kind = 'direct' then v_e #>> '{conversation,aci}' else v_e #>> '{conversation,group_id}' end;
    v_ms := (v_e ->> 'sent_at')::bigint;
    v_author := v_e ->> 'author_aci';

    if v_kind in ('message', 'sent_elsewhere') then
      v_title := case when v_conv_kind = 'group' then v_e #>> '{conversation,group_name}'
                      when v_kind = 'message' then v_e ->> 'author_name' else null end;
      insert into comms.signal_conversations as sc (lane_id, connection_id, kind, peer_ref, title, last_message_at)
      values (p_lane, p_connection, v_conv_kind, v_peer, v_title, pg_catalog.to_timestamp(v_ms::double precision / 1000))
      on conflict (connection_id, kind, peer_ref) do update
        set title = coalesce(excluded.title, sc.title),
            last_message_at = greatest(coalesce(sc.last_message_at, excluded.last_message_at), excluded.last_message_at),
            updated_at = pg_catalog.now()
      returning sc.id into v_conv;
      v_text := v_e ->> 'text';
      v_msg_kind := case
        when (v_e #>> '{flags,view_once}')::boolean then 'view_once'
        when (v_e #>> '{flags,sticker}')::boolean then 'sticker'
        when (v_e #>> '{flags,unsupported}')::boolean then 'unsupported'
        when v_text is not null and v_text <> '' then 'text'
        when (v_e ->> 'attachment_count')::int > 0 then 'attachment_only'
        else 'unsupported' end;
      v_expires := (v_e ->> 'expires_in_s')::int;
      insert into comms.signal_messages (lane_id, connection_id, conversation_id, author, author_name, sent_at_ms, sent_at, body, kind, attachment_count, expires_at, purge_after, via, received_at)
      values (p_lane, p_connection, v_conv, v_author, v_e ->> 'author_name', v_ms, pg_catalog.to_timestamp(v_ms::double precision / 1000),
              case when v_msg_kind = 'text' then v_text else null end, v_msg_kind, (v_e ->> 'attachment_count')::int,
              case when v_expires > 0 then pg_catalog.now() + pg_catalog.make_interval(secs => v_expires) else null end,
              pg_catalog.now() + pg_catalog.make_interval(days => v_days),
              case when v_kind = 'sent_elsewhere' then 'phone' else null end, pg_catalog.now())
      on conflict (connection_id, conversation_id, author, sent_at_ms) do nothing;
      get diagnostics v_n = row_count;
      if v_n = 1 then c_new := c_new + 1; else c_dup := c_dup + 1; end if;

    elsif v_kind = 'edit' then
      select sc.id into v_conv from comms.signal_conversations sc
       where sc.connection_id = p_connection and sc.lane_id = p_lane and sc.kind = v_conv_kind and sc.peer_ref = v_peer;
      if v_conv is not null then
        update comms.signal_messages m set body = v_e ->> 'text', kind = 'text', edited_at = pg_catalog.now()
         where m.connection_id = p_connection and m.lane_id = p_lane and m.conversation_id = v_conv
           and m.author = v_author and m.sent_at_ms = (v_e ->> 'target_sent_at')::bigint and m.kind in ('text', 'attachment_only');
        get diagnostics v_n = row_count;
        c_edit := c_edit + v_n;
      end if;

    elsif v_kind = 'remote_delete' then
      select sc.id into v_conv from comms.signal_conversations sc
       where sc.connection_id = p_connection and sc.lane_id = p_lane and sc.kind = v_conv_kind and sc.peer_ref = v_peer;
      if v_conv is not null then
        update comms.signal_messages m set body = null, kind = 'deleted', attachment_count = 0
         where m.connection_id = p_connection and m.lane_id = p_lane and m.conversation_id = v_conv
           and m.author = v_author and m.sent_at_ms = (v_e ->> 'target_sent_at')::bigint and m.kind <> 'deleted';
        get diagnostics v_n = row_count;
        c_del := c_del + v_n;
      end if;
    end if;
    v_conv := null;
    v_accepted := v_accepted || (v_e ->> 'event_id');
  end loop;

  if c_new + c_edit + c_del + c_unlinked > 0 then
    perform audit.log(p_lane, 'service', null, 'signal.ingested', 'connection:' || p_connection::text,
      pg_catalog.jsonb_build_object('events', pg_catalog.jsonb_array_length(p_events), 'new', c_new, 'duplicates', c_dup, 'edits', c_edit, 'deletes', c_del, 'unlinked', c_unlinked));
  end if;
  return pg_catalog.jsonb_build_object('status', 'ok', 'accepted', pg_catalog.to_jsonb(v_accepted));
end;
$$;
comment on function comms.signal_ingest(text, uuid, jsonb) is
  'T-393: stores a batch (1 - 50) of Signal events of an ACTIVE signal connection when the company keeps text (else {status: not_kept}, nothing written); idempotent per message (author + Signal timestamp); applies edit and remote_delete; an unlinked event sets reconnect_required; audit with counts only. service_role only.';
revoke all on function comms.signal_ingest(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function comms.signal_ingest(text, uuid, jsonb) to service_role;

-- comms.signal_record_sent: a STUB. T-397 gives it its body (section 10.4); until then it refuses everything.
create function comms.signal_record_sent(p_lane text, p_action uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'signal record sent: not available yet' using errcode = '0A000';
end;
$$;
comment on function comms.signal_record_sent(text, uuid) is 'T-393: stub that refuses every call (feature_not_supported); T-397 writes the verified outgoing message. service_role only.';
revoke all on function comms.signal_record_sent(text, uuid) from public, anon, authenticated;
grant execute on function comms.signal_record_sent(text, uuid) to service_role;

-- comms.signal_mark_read: the OWNER of the connection moves the conversation's read mark forward (never back), at most 5 minutes ahead of now. One answer (P0002) for everything else.
create function comms.signal_mark_read(p_lane text, p_conversation uuid, p_read_through timestamptz)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_conn uuid;
  v_cur timestamptz;
begin
  if v_uid is null or p_lane is null or p_conversation is null then
    raise exception 'signal mark read: not found' using errcode = 'P0002';
  end if;
  select c.connection_id, c.read_through into v_conn, v_cur from comms.signal_conversations c where c.id = p_conversation and c.lane_id = p_lane;
  if v_conn is null or not (v_conn = any (core.signal_connection_ids(v_uid, p_lane))) then
    raise exception 'signal mark read: not found' using errcode = 'P0002';
  end if;
  if p_read_through is null or p_read_through > pg_catalog.now() + interval '5 minutes' then
    raise exception 'signal mark read: time out of range' using errcode = '22023';
  end if;
  if v_cur is not null and p_read_through <= v_cur then
    return v_cur;
  end if;
  update comms.signal_conversations c set read_through = p_read_through
   where c.id = p_conversation and c.lane_id = p_lane and c.connection_id = v_conn;
  return p_read_through;
end;
$$;
comment on function comms.signal_mark_read(text, uuid, timestamptz) is 'T-393: the owner of the connection moves a conversation''s read mark forward (not back, not more than 5 minutes ahead of now). Portal-only: Signal''s own read state is never touched. P0002 for anyone else.';
revoke all on function comms.signal_mark_read(text, uuid, timestamptz) from public, anon, service_role;
grant execute on function comms.signal_mark_read(text, uuid, timestamptz) to authenticated;

-- comms.signal_purge: service role. Deletes the company's rows past expires_at or purge_after, every row of a connection that is disconnected, and EVERY row when the policy does not keep text;
-- then the conversations left without a message. Returns the counts.
create function comms.signal_purge(p_lane text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msgs integer;
  v_convs integer;
begin
  if p_lane is null or not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'lane is not available' using errcode = '42501';
  end if;
  delete from comms.signal_messages m
  where m.lane_id = p_lane
    and ((m.expires_at is not null and m.expires_at <= pg_catalog.now())
         or m.purge_after <= pg_catalog.now()
         or not coalesce((select p.store_messenger_text from core.lane_policies p where p.lane_id = p_lane), false)
         or exists (select 1 from core.connections c where c.id = m.connection_id and c.lane_id = m.lane_id and c.status = 'disconnected'));
  get diagnostics v_msgs = row_count;
  delete from comms.signal_conversations sc
  where sc.lane_id = p_lane
    and not exists (select 1 from comms.signal_messages m where m.conversation_id = sc.id and m.lane_id = sc.lane_id);
  get diagnostics v_convs = row_count;
  if v_msgs + v_convs > 0 then
    perform audit.log(p_lane, 'service', null, 'signal.purged', null, pg_catalog.jsonb_build_object('messages', v_msgs, 'conversations', v_convs));
  end if;
  return pg_catalog.jsonb_build_object('messages', v_msgs, 'conversations', v_convs);
end;
$$;
comment on function comms.signal_purge(text) is 'T-393: retention: deletes Signal messages past their timer or retention, every message of a disconnected connection and every message of a company whose policy does not keep text, then empty conversations. service_role only, enabled lanes only; counts only.';
revoke all on function comms.signal_purge(text) from public, anon, authenticated;
grant execute on function comms.signal_purge(text) to service_role;

-- As core.teams_actions_purge_connection / core.monday_actions_purge_connection: open actions (proposed, approved) were never claimed, so nothing was written: they end invalidated (the action guard purges
-- their content). The type is allowed by T-397; until then no signal.* row can exist and this changes nothing. service_role only (comms.signal_disconnect, the definer, calls it for the owner).
create function core.signal_actions_purge_connection(p_lane text, p_connection uuid) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open integer;
begin
  if p_lane is null or p_connection is null then
    raise exception 'signal actions purge: lane and connection are required' using errcode = '22004';
  end if;
  if not exists (select 1 from core.connections c where c.id = p_connection and c.lane_id = p_lane and c.provider = 'signal') then
    raise exception 'signal actions purge: no such Signal connection in this lane' using errcode = 'P0002';
  end if;
  perform pg_catalog.set_config('act.reason', 'the Signal connection was disconnected', true);
  update act.proposed_actions set status = 'invalidated'
  where lane_id = p_lane and connection_id = p_connection and action_type like 'signal.%' and status in ('proposed', 'approved');
  get diagnostics v_open = row_count;
  return v_open;
end;
$$;
comment on function core.signal_actions_purge_connection(text, uuid) is 'T-393: closes the open signal.* actions of a disconnected Signal connection of the lane (content purged by the guard). service_role only, lane-checked; none can exist before T-397.';
revoke all on function core.signal_actions_purge_connection(text, uuid) from public, anon, authenticated;
grant execute on function core.signal_actions_purge_connection(text, uuid) to service_role;

-- comms.signal_disconnect: the OWNER of the connection (or service_role) deletes everything kept for it, closes its open signal.* actions (content purged by the action guard) and marks the
-- connection disconnected. The account id stays on the row (the row is the audit trail of what was linked); the row no longer holds the account (D-23). Returns the counts.
create function comms.signal_disconnect(p_lane text, p_connection uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msgs integer;
  v_convs integer;
  v_actions integer;
begin
  if p_lane is null or p_connection is null then
    raise exception 'signal disconnect: not found' using errcode = 'P0002';
  end if;
  if pg_catalog.current_setting('role', true) is distinct from 'service_role'
     and (v_uid is null or not (p_connection = any (core.signal_connection_ids(v_uid, p_lane)))) then
    raise exception 'signal disconnect: not found' using errcode = 'P0002';
  end if;
  perform 1 from core.connections c where c.id = p_connection and c.lane_id = p_lane and c.provider = 'signal' for update;
  if not found then
    raise exception 'signal disconnect: not found' using errcode = 'P0002';
  end if;
  delete from comms.signal_messages m where m.lane_id = p_lane and m.connection_id = p_connection;
  get diagnostics v_msgs = row_count;
  delete from comms.signal_conversations sc where sc.lane_id = p_lane and sc.connection_id = p_connection;
  get diagnostics v_convs = row_count;
  -- open signal.* actions: nothing was sent, so they end invalidated (the type is allowed by T-397; until then no such row can exist)
  v_actions := core.signal_actions_purge_connection(p_lane, p_connection);
  update core.connections c set status = 'disconnected', token_expires_at = null
   where c.id = p_connection and c.lane_id = p_lane and c.provider = 'signal';
  perform audit.log(p_lane, case when v_uid is null then 'service' else 'user' end, v_uid, 'signal.disconnected', 'connection:' || p_connection::text,
    pg_catalog.jsonb_build_object('messages', v_msgs, 'conversations', v_convs, 'actions', v_actions));
  return pg_catalog.jsonb_build_object('messages', v_msgs, 'conversations', v_convs, 'actions', v_actions);
end;
$$;
comment on function comms.signal_disconnect(text, uuid) is 'T-393: the connection''s owner (AAL2) or service_role deletes every kept conversation and message of the connection, invalidates its open signal.* actions and marks it disconnected; audit with counts only; P0002 for anyone else.';
revoke all on function comms.signal_disconnect(text, uuid) from public, anon;
grant execute on function comms.signal_disconnect(text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- 10. thin wrappers in `core` (comms is not exposed to PostgREST); every UPDATE and DELETE above has a top-level WHERE (safeupdate)
create function core.signal_ingest(p_lane text, p_connection uuid, p_events jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select comms.signal_ingest(p_lane, p_connection, p_events); $$;
comment on function core.signal_ingest(text, uuid, jsonb) is 'T-393: wrapper of comms.signal_ingest for the webhook (comms is not exposed to PostgREST). service_role only.';
revoke all on function core.signal_ingest(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function core.signal_ingest(text, uuid, jsonb) to service_role;

create function core.signal_record_sent(p_lane text, p_action uuid) returns void
language sql security invoker set search_path = '' as $$ select comms.signal_record_sent(p_lane, p_action); $$;
comment on function core.signal_record_sent(text, uuid) is 'T-393: wrapper of the comms.signal_record_sent stub. service_role only.';
revoke all on function core.signal_record_sent(text, uuid) from public, anon, authenticated;
grant execute on function core.signal_record_sent(text, uuid) to service_role;

create function core.signal_mark_read(p_lane text, p_conversation uuid, p_read_through timestamptz) returns timestamptz
language sql security invoker set search_path = '' as $$ select comms.signal_mark_read(p_lane, p_conversation, p_read_through); $$;
comment on function core.signal_mark_read(text, uuid, timestamptz) is 'T-393: wrapper of comms.signal_mark_read. authenticated only; the caller must own the connection.';
revoke all on function core.signal_mark_read(text, uuid, timestamptz) from public, anon, service_role;
grant execute on function core.signal_mark_read(text, uuid, timestamptz) to authenticated;

create function core.signal_purge(p_lane text) returns jsonb
language sql security invoker set search_path = '' as $$ select comms.signal_purge(p_lane); $$;
comment on function core.signal_purge(text) is 'T-393: wrapper of comms.signal_purge for the retention job. service_role only.';
revoke all on function core.signal_purge(text) from public, anon, authenticated;
grant execute on function core.signal_purge(text) to service_role;

create function core.signal_disconnect(p_lane text, p_connection uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select comms.signal_disconnect(p_lane, p_connection); $$;
comment on function core.signal_disconnect(text, uuid) is 'T-393: wrapper of comms.signal_disconnect. authenticated (the owner) and service_role.';
revoke all on function core.signal_disconnect(text, uuid) from public, anon;
grant execute on function core.signal_disconnect(text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- 11. the health writer (service role)
create function core.signal_bridge_health_put(
  p_lane text, p_reachable boolean, p_program_version text, p_program_released_on date, p_queue_pending integer, p_dropped_total integer, p_last_error_code text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_lane is null or p_reachable is null or not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'lane is not available' using errcode = '42501';
  end if;
  insert into comms.signal_bridge_health as h (lane_id, checked_at, reachable, program_version, program_released_on, queue_pending, dropped_total, last_error_code)
  values (p_lane, pg_catalog.now(), p_reachable, p_program_version, p_program_released_on, p_queue_pending, p_dropped_total, p_last_error_code)
  on conflict (lane_id) do update
    set checked_at = excluded.checked_at, reachable = excluded.reachable, program_version = excluded.program_version, program_released_on = excluded.program_released_on,
        queue_pending = excluded.queue_pending, dropped_total = excluded.dropped_total, last_error_code = excluded.last_error_code;
end;
$$;
comment on function core.signal_bridge_health_put(text, boolean, text, date, integer, integer, text) is 'T-393: writes the company''s one bridge health row (numbers, a version, an error code). service_role only; enabled lanes only.';
revoke all on function core.signal_bridge_health_put(text, boolean, text, date, integer, integer, text) from public, anon, authenticated;
grant execute on function core.signal_bridge_health_put(text, boolean, text, date, integer, integer, text) to service_role;

-- ---------------------------------------------------------------- 12. the bridge secrets (signal 4.3): owner or admin_technical, Vault, never returned
-- Stores the company's pair (portal-to-bridge, bridge-to-portal). The previous current pair moves to `previous` and stays usable for 30 minutes (valid_until); an older previous pair is deleted.
-- The bridge id must be the one in the company's newest settings. Returns nothing. Pass the secrets as bind parameters only (a failing statement is logged with its text). Audit: the bridge id only.
create function core.signal_bridge_secret_store(p_lane text, p_bridge_id text, p_to text, p_from text) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_dir text;
  v_secret text;
  v_old uuid[];
  v_id uuid;
begin
  if v_uid is null or p_lane is null or p_bridge_id is null or p_to is null or p_from is null
     or not core.has_lane_role(v_uid, p_lane, array['owner', 'admin_technical']) then
    raise exception 'signal bridge secret: not allowed' using errcode = '42501';
  end if;
  if p_bridge_id !~ '^[a-z0-9][a-z0-9-]{0,62}$' or p_to !~ '^[A-Za-z0-9_-]{43,128}$' or p_from !~ '^[A-Za-z0-9_-]{43,128}$' or p_to = p_from then
    raise exception 'signal bridge secret: invalid value' using errcode = '22023';
  end if;
  if not exists (
    select 1 from (select c.config from core.lane_config c where c.lane_id = p_lane order by c.version desc limit 1) n
    where n.config #>> '{signal,bridge,id}' = p_bridge_id
  ) then
    raise exception 'signal bridge secret: the bridge id is not the company''s setting' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('signal_bridge_secret:' || p_lane, 0));
  select coalesce(pg_catalog.array_agg(s.vault_secret_id), '{}') into v_old from core.signal_bridge_secrets s where s.lane_id = p_lane and s.generation = 'previous';
  delete from core.signal_bridge_secrets s where s.lane_id = p_lane and s.generation = 'previous';
  delete from vault.secrets v where v.id = any (v_old);
  update core.signal_bridge_secrets s set generation = 'previous', valid_until = pg_catalog.now() + interval '30 minutes'
   where s.lane_id = p_lane and s.generation = 'current';
  foreach v_dir in array array['to', 'from'] loop
    v_secret := case when v_dir = 'to' then p_to else p_from end;
    v_id := vault.create_secret(v_secret, 'signal_bridge:' || p_lane || ':' || v_dir || ':' || pg_catalog.gen_random_uuid()::text, 'Signal bridge secret (T-393)');
    insert into core.signal_bridge_secrets (lane_id, direction, generation, bridge_id, vault_secret_id) values (p_lane, v_dir, 'current', p_bridge_id, v_id);
  end loop;
  perform audit.log(p_lane, 'user', v_uid, 'signal.bridge_secrets_stored', 'bridge:' || p_bridge_id, '{}');
end;
$$;
comment on function core.signal_bridge_secret_store(text, text, text, text) is
  'T-393 (signal 4.3): owner or admin_technical of the company at AAL2 stores the bridge secret pair in the Vault; the previous pair stays for 30 minutes; never returns a secret; audit names the bridge id only.';
revoke all on function core.signal_bridge_secret_store(text, text, text, text) from public, anon, service_role;
grant execute on function core.signal_bridge_secret_store(text, text, text, text) to authenticated;
