-- T-398 (docs/specs/signal.md 10.1, 10.5): "New message" to a contact or a group. The target of a Signal send is always a conversation id, so the conversation row must exist BEFORE the proposal.
-- Schema comms is not exposed and the Signal tables are written only by ingest, so one small definer function finds or creates the conversation of the caller's own connection for one account id or group id.
--   * who: the owner of the connection (core.signal_connection_ids: the caller at AAL2 holding own_mail in the company); anyone else, another company's connection and an unknown id are all P0002.
--   * what: kind `direct` (a lower-case UUID that is not the connection's own account) or `group` (a group id of at most 64 characters, as the table checks). The route has read both from the bridge.
--   * the company must keep Signal text (store_messenger_text): a row is kept data, rule 6. The title is untrusted: control and bidirectional characters removed, cut at 80, null when nothing is left; an existing title is kept.
--   * a new row is dated now(), so that it appears at the top of the person's list (a row with no date would sort last and could fall off the list).
--   * at most 1,000 conversations per connection (54000).
-- The function does not call the bridge: the route has already read the contact from the bridge. It sends nothing.
create function core.signal_conversation_ensure(p_lane text, p_connection uuid, p_kind text, p_peer text, p_title text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_status text;
  v_own text;
  v_title text;
  v_id uuid;
begin
  if v_uid is null or p_lane is null or p_connection is null or p_peer is null or p_kind is null then
    raise exception 'signal conversation: not found' using errcode = 'P0002';
  end if;
  if not (p_connection = any (core.signal_connection_ids(v_uid, p_lane))) then
    raise exception 'signal conversation: not found' using errcode = 'P0002';
  end if;
  select c.status, pg_catalog.lower(c.external_account_id) into v_status, v_own
    from core.connections c where c.id = p_connection and c.lane_id = p_lane and c.provider = 'signal' and c.owner_user_id = v_uid;
  if v_status is null then
    raise exception 'signal conversation: not found' using errcode = 'P0002';
  end if;
  if v_status not in ('active', 'degraded') then
    raise exception 'signal conversation: not connected' using errcode = '23503';
  end if;
  if p_kind not in ('direct', 'group')
     or (p_kind = 'direct' and (p_peer !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or p_peer = v_own))
     or (p_kind = 'group' and (p_peer !~ '^[A-Za-z0-9+/_-]{1,64}={0,2}$' or pg_catalog.length(p_peer) > 64)) then
    raise exception 'signal conversation: bad contact' using errcode = '22023';
  end if;
  if not exists (select 1 from core.lane_policies p where p.lane_id = p_lane and p.store_messenger_text) then
    raise exception 'signal conversation: messenger text is not kept' using errcode = '55000';
  end if;
  v_title := pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_title, ''), '[[:cntrl:]\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]', '', 'g')), 80);
  if v_title = '' then v_title := null; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('signal_conversation_ensure:' || p_connection::text, 0));
  select sc.id into v_id from comms.signal_conversations sc where sc.connection_id = p_connection and sc.lane_id = p_lane and sc.kind = p_kind and sc.peer_ref = p_peer;
  if v_id is not null then
    update comms.signal_conversations sc set title = coalesce(sc.title, v_title) where sc.id = v_id and sc.title is null and v_title is not null;
    return v_id;
  end if;
  if (select pg_catalog.count(*) from comms.signal_conversations sc where sc.connection_id = p_connection and sc.lane_id = p_lane) >= 1000 then
    raise exception 'signal conversation: too many conversations' using errcode = '54000';
  end if;
  insert into comms.signal_conversations (lane_id, connection_id, kind, peer_ref, title, last_message_at)
  values (p_lane, p_connection, p_kind, p_peer, v_title, pg_catalog.now())
  returning id into v_id;
  return v_id;
end;
$$;
comment on function core.signal_conversation_ensure(text, uuid, text, text, text) is
  'T-398 (signal 10.1): finds or creates the direct (account id) or group (group id) conversation of the caller''s own Signal connection; P0002 for anyone but the owner (AAL2) or another company; 22023 bad contact; 23503 connection not usable; 55000 text not kept; 54000 at 1,000 conversations. authenticated only; sends nothing.';
revoke all on function core.signal_conversation_ensure(text, uuid, text, text, text) from public, anon, service_role;
grant execute on function core.signal_conversation_ensure(text, uuid, text, text, text) to authenticated;
