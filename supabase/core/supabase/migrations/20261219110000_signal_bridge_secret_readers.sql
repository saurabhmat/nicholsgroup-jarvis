-- T-394 (docs/specs/signal.md 4.3, 9.3): the functions T-393 left for the portal's Signal connector and the Settings card, around core.signal_bridge_secrets (private) and core.signal_bridge_secret_store.
--   * core.signal_bridge_secrets_read(lane)           SERVICE ROLE ONLY (the lane's job client, as core.connection_token_read): the current pair and, until valid_until, the previous pair, for signing and checking.
--                                                      The ONLY function that returns a secret. authenticated and anon cannot call it; no audit row per read (it runs on every call, like the token reader).
--   * core.signal_bridge_secrets_forget_previous(lane) SERVICE ROLE ONLY: deletes the previous pair once its 30 minutes are over (rows and Vault secrets). Returns how many secrets it forgot.
--   * core.signal_bridge_secrets_remove(lane)          owner or admin_technical of the company at AAL2 (like core.signal_bridge_secret_store): deletes both pairs, current and previous. Audit names the bridge id only.
--   * core.signal_bridge_secrets_status(lane)          owner or admin_technical of the company at AAL2: whether secrets exist, when the current pair was created, until when a previous pair is accepted. No value.
-- Every function is security definer with an empty search_path, takes the company code, and refuses (42501) anyone who may not act for that company. No secret is ever written to an audit row.

-- ---------------------------------------------------------------- read (service role only)
create function core.signal_bridge_secrets_read(p_lane text) returns table (direction text, generation text, secret text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_lane is null or not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'signal bridge secret: lane is not available' using errcode = '42501';
  end if;
  return query
    select s.direction, s.generation, d.decrypted_secret::text
    from core.signal_bridge_secrets s
    join vault.decrypted_secrets d on d.id = s.vault_secret_id
    where s.lane_id = p_lane
      and (s.generation = 'current' or (s.generation = 'previous' and s.valid_until > pg_catalog.now()));
end;
$$;
comment on function core.signal_bridge_secrets_read(text) is
  'T-394 (signal 4.3): the company''s bridge secrets for signing and checking: the current pair, and the previous pair while valid_until is in the future. service_role only (the lane job client), like core.connection_token_read. Never audited per call.';
revoke all on function core.signal_bridge_secrets_read(text) from public, anon, authenticated;
grant execute on function core.signal_bridge_secrets_read(text) to service_role;

-- ---------------------------------------------------------------- forget the previous pair (service role only)
create function core.signal_bridge_secrets_forget_previous(p_lane text) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if p_lane is null or not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'signal bridge secret: lane is not available' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('signal_bridge_secret:' || p_lane, 0));
  select coalesce(pg_catalog.array_agg(s.vault_secret_id), '{}') into v_ids
    from core.signal_bridge_secrets s where s.lane_id = p_lane and s.generation = 'previous' and s.valid_until <= pg_catalog.now();
  if pg_catalog.cardinality(v_ids) = 0 then
    return 0;
  end if;
  delete from core.signal_bridge_secrets s where s.lane_id = p_lane and s.vault_secret_id = any (v_ids);
  delete from vault.secrets v where v.id = any (v_ids);
  perform audit.log(p_lane, 'service', null, 'signal.bridge_secrets_forgotten', 'bridge:' || p_lane, '{}');
  return pg_catalog.cardinality(v_ids);
end;
$$;
comment on function core.signal_bridge_secrets_forget_previous(text) is
  'T-394 (signal 4.3): forgets the previous bridge secret pair once its 30 minutes are over (rows and Vault secrets); returns how many. service_role only; audit names the company only.';
revoke all on function core.signal_bridge_secrets_forget_previous(text) from public, anon, authenticated;
grant execute on function core.signal_bridge_secrets_forget_previous(text) to service_role;

-- ---------------------------------------------------------------- remove both pairs (owner, admin_technical)
create function core.signal_bridge_secrets_remove(p_lane text) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_ids uuid[];
  v_bridge text;
begin
  if v_uid is null or p_lane is null or not core.has_lane_role(v_uid, p_lane, array['owner', 'admin_technical']) then
    raise exception 'signal bridge secret: not allowed' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('signal_bridge_secret:' || p_lane, 0));
  select coalesce(pg_catalog.array_agg(s.vault_secret_id), '{}'), pg_catalog.max(s.bridge_id) into v_ids, v_bridge
    from core.signal_bridge_secrets s where s.lane_id = p_lane;
  if pg_catalog.cardinality(v_ids) = 0 then
    return 0;
  end if;
  delete from core.signal_bridge_secrets s where s.lane_id = p_lane and s.vault_secret_id = any (v_ids);
  delete from vault.secrets v where v.id = any (v_ids);
  perform audit.log(p_lane, 'user', v_uid, 'signal.bridge_secrets_removed', 'bridge:' || v_bridge, '{}');
  return pg_catalog.cardinality(v_ids);
end;
$$;
comment on function core.signal_bridge_secrets_remove(text) is
  'T-394 (signal 4.3): owner or admin_technical of the company at AAL2 deletes both bridge secret pairs (rows and Vault secrets); returns how many; audit names the bridge id only.';
revoke all on function core.signal_bridge_secrets_remove(text) from public, anon, service_role;
grant execute on function core.signal_bridge_secrets_remove(text) to authenticated;

-- ---------------------------------------------------------------- status for the card (owner, admin_technical); no value
create function core.signal_bridge_secrets_status(p_lane text) returns table (has_secrets boolean, created_at timestamptz, previous_valid_until timestamptz, bridge_id text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or p_lane is null or not core.has_lane_role(v_uid, p_lane, array['owner', 'admin_technical']) then
    raise exception 'signal bridge secret: not allowed' using errcode = '42501';
  end if;
  return query
    select exists (select 1 from core.signal_bridge_secrets s where s.lane_id = p_lane and s.generation = 'current'),
           (select pg_catalog.max(s.created_at) from core.signal_bridge_secrets s where s.lane_id = p_lane and s.generation = 'current'),
           (select pg_catalog.max(s.valid_until) from core.signal_bridge_secrets s where s.lane_id = p_lane and s.generation = 'previous' and s.valid_until > pg_catalog.now()),
           (select pg_catalog.max(s.bridge_id) from core.signal_bridge_secrets s where s.lane_id = p_lane and s.generation = 'current');
end;
$$;
comment on function core.signal_bridge_secrets_status(text) is
  'T-394 (signal 9.3): whether the company has bridge secrets, when the current pair was created and until when a previous pair is still accepted. Owner or admin_technical at AAL2. Never returns a value.';
revoke all on function core.signal_bridge_secrets_status(text) from public, anon, service_role;
grant execute on function core.signal_bridge_secrets_status(text) to authenticated;
