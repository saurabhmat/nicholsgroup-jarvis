-- T-403 (D-129; docs/specs/microsoft.md 5.1): a company may have its OWN two Entra apps (mail and calendar; Teams). The Application ID is a company setting
-- (lane_config microsoft.app_client_id, teams.app_client_id); the client secret is a token and lives in the Vault only.
--   * core.microsoft_app_secrets (private: RLS on, no policy, no grant to anyone) maps (company, kind) to the Vault secret id, with when and by whom it was set. No value.
--   * core.microsoft_app_secret_store(lane, kind, secret)   owner or admin_technical of the company at AAL2: stores or replaces the secret in the Vault; the company's newest settings must
--                                                            name an app for that kind; the old Vault secret is deleted on a replace. Audit names the kind only. Never returns a value.
--   * core.microsoft_app_secrets_status(lane)               owner or admin_technical at AAL2: per kind whether a secret is stored and since when. No value.
--   * core.microsoft_app_secret_read(lane, kind)            SERVICE ROLE ONLY (the lane's job client, like core.connection_token_read): the value, for the connectors. The ONLY function that returns it.
-- Every function is security definer with an empty search_path, takes the company code, and refuses (42501) anyone who may not act for that company.

create table core.microsoft_app_secrets (
  lane_id text not null references core.lanes (code) on update restrict on delete restrict,
  kind text not null check (kind in ('microsoft', 'teams')),
  vault_secret_id uuid not null unique,
  set_at timestamptz not null default now(),
  set_by uuid not null,
  primary key (lane_id, kind)
);
comment on table core.microsoft_app_secrets is 'T-403: company -> Vault secret id of the client secret of the company''s own Microsoft app (mail or Teams). Private: reached only through core.microsoft_app_secret* functions; never holds or returns a value.';
alter table core.microsoft_app_secrets enable row level security;
revoke all on core.microsoft_app_secrets from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- store or replace (owner, admin_technical)
create function core.microsoft_app_secret_store(p_lane text, p_kind text, p_secret text) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_old uuid;
  v_id uuid;
begin
  if v_uid is null or p_lane is null or p_kind is null or p_secret is null
     or not core.has_lane_role(v_uid, p_lane, array['owner', 'admin_technical']) then
    raise exception 'microsoft app secret: not allowed' using errcode = '42501';
  end if;
  if p_kind not in ('microsoft', 'teams') or pg_catalog.length(p_secret) not between 1 and 256 or p_secret !~ '^[^[:space:][:cntrl:]]+$' then
    raise exception 'microsoft app secret: invalid value' using errcode = '22023';
  end if;
  if not exists (
    select 1 from (select c.config from core.lane_config c where c.lane_id = p_lane order by c.version desc limit 1) n
    where n.config #>> array[p_kind, 'app_client_id'] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'microsoft app secret: the company''s settings name no app for this kind' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('microsoft_app_secret:' || p_lane || ':' || p_kind, 0));
  select s.vault_secret_id into v_old from core.microsoft_app_secrets s where s.lane_id = p_lane and s.kind = p_kind;
  v_id := vault.create_secret(p_secret, 'microsoft_app:' || p_lane || ':' || p_kind || ':' || pg_catalog.gen_random_uuid()::text, 'Microsoft app client secret (T-403)');
  insert into core.microsoft_app_secrets (lane_id, kind, vault_secret_id, set_at, set_by) values (p_lane, p_kind, v_id, pg_catalog.now(), v_uid)
    on conflict (lane_id, kind) do update set vault_secret_id = excluded.vault_secret_id, set_at = excluded.set_at, set_by = excluded.set_by;
  if v_old is not null then
    delete from vault.secrets v where v.id = v_old;
  end if;
  perform audit.log(p_lane, 'user', v_uid, case when v_old is null then 'microsoft.app_secret_stored' else 'microsoft.app_secret_replaced' end, 'app:' || p_kind, '{}');
end;
$$;
comment on function core.microsoft_app_secret_store(text, text, text) is
  'T-403 (D-129): owner or admin_technical of the company at AAL2 stores or replaces the client secret of the company''s own Microsoft app (kind microsoft or teams) in the Vault; the newest settings must name an app for the kind; never returns the value; audit names the kind only. Pass the value as a bind parameter only.';
revoke all on function core.microsoft_app_secret_store(text, text, text) from public, anon, service_role;
grant execute on function core.microsoft_app_secret_store(text, text, text) to authenticated;

-- ---------------------------------------------------------------- status for the card (owner, admin_technical); no value
create function core.microsoft_app_secrets_status(p_lane text) returns table (kind text, is_set boolean, set_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or p_lane is null or not core.has_lane_role(v_uid, p_lane, array['owner', 'admin_technical']) then
    raise exception 'microsoft app secret: not allowed' using errcode = '42501';
  end if;
  return query
    select k.kind, (s.vault_secret_id is not null), s.set_at
    from (values ('microsoft'), ('teams')) k (kind)
    left join core.microsoft_app_secrets s on s.lane_id = p_lane and s.kind = k.kind
    order by k.kind;
end;
$$;
comment on function core.microsoft_app_secrets_status(text) is
  'T-403 (D-129): per kind (microsoft, teams) whether the company''s own app has a stored secret and since when. Owner or admin_technical at AAL2. Never returns a value.';
revoke all on function core.microsoft_app_secrets_status(text) from public, anon, service_role;
grant execute on function core.microsoft_app_secrets_status(text) to authenticated;

-- ---------------------------------------------------------------- read (service role only)
create function core.microsoft_app_secret_read(p_lane text, p_kind text) returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_lane is null or p_kind is null or not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'microsoft app secret: lane is not available' using errcode = '42501';
  end if;
  return (
    select d.decrypted_secret::text
    from core.microsoft_app_secrets s
    join vault.decrypted_secrets d on d.id = s.vault_secret_id
    where s.lane_id = p_lane and s.kind = p_kind
  );
end;
$$;
comment on function core.microsoft_app_secret_read(text, text) is
  'T-403 (D-129): the client secret of the company''s own Microsoft app, or null when none is stored. service_role only (the lane job client), like core.connection_token_read. The only function that returns it. Never audited per call.';
revoke all on function core.microsoft_app_secret_read(text, text) from public, anon, authenticated;
grant execute on function core.microsoft_app_secret_read(text, text) to service_role;
