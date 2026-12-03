-- T-351 (Forward, database part): one pending user forward per (connection, original message), as a check in act.insert_proposal
-- directly after the reply_already_pending check. The function is the newest definition (20261202100000_approvals_teams.sql:322-469)
-- with exactly that block added; nothing else changes. No table, column, index, policy or grant change (the revoke is restated).

create or replace function act.insert_proposal(
  p_lane text, p_type text, p_connection uuid, p_target jsonb, p_payload jsonb, p_version integer, p_hash text,
  p_rationale text, p_source_refs jsonb, p_proposer_kind text, p_proposer_user uuid, p_derived boolean, p_supersedes uuid
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_provider text;
  v_account text;
  v_owner uuid;
  v_status text;
  v_id uuid;
  v_dup uuid;
  v_dup_hash text;
begin
  if p_lane is null or p_type is null or p_connection is null or p_target is null or p_payload is null or p_hash is null then
    raise exception 'act: lane, type, connection, target, payload and hash are required' using errcode = '22004';
  end if;
  if not act.is_allowed_type(p_type) or act.is_denied_type(p_type) then
    raise exception 'act: this action type is not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from core.lanes l where l.code = p_lane and l.enabled) then
    raise exception 'act: the lane is not enabled' using errcode = '42501';
  end if;
  -- D-19: an email proposal stores the composed body, and a Teams proposal the composed text, which the lane must have allowed.
  if (p_type like 'email.%' or act.is_teams_type(p_type)) and not exists (select 1 from core.lane_policies lp where lp.lane_id = p_lane and lp.store_outbound_drafts) then
    raise exception 'act: this lane does not allow storing outbound drafts' using errcode = '42501';
  end if;
  select c.provider, c.external_account_id, c.owner_user_id, c.status into v_provider, v_account, v_owner, v_status from core.connections c
  where c.id = p_connection and c.lane_id = p_lane and c.status <> 'disconnected';
  if v_provider is null then
    raise exception 'act: the connection does not belong to this lane or is disconnected' using errcode = '23503';
  end if;
  if p_type = 'qbo.disconnect' then
    -- A person's proposal only, for a QuickBooks connection, with exactly the realm as target and nothing in the payload.
    if p_proposer_kind <> 'user' or p_proposer_user is null or not core.has_lane_role(p_proposer_user, p_lane, act.write_roles(p_type)) then
      raise exception 'act: the owner or admin_technical role is required to propose this' using errcode = '42501';
    end if;
    if v_provider <> 'quickbooks' or p_target is distinct from pg_catalog.jsonb_build_object('realm_id', v_account) or p_payload <> '{}'::jsonb then
      raise exception 'act: the target or payload is not valid for this action' using errcode = '22023';
    end if;
  elsif act.is_teams_type(p_type) then
    -- T-286: a person's own message from their own Teams connection (never a job, never an edit of an earlier action): the composer's Send is the only way in.
    if v_provider <> 'microsoft_teams' then
      raise exception 'act: the connection does not belong to this lane and provider' using errcode = '23503';
    end if;
    if p_proposer_kind <> 'user' or p_proposer_user is null or p_supersedes is not null
       or v_owner is null or p_proposer_user is distinct from v_owner
       or not exists (select 1 from core.memberships m join core.lanes l on l.code = m.lane_id
                      where m.user_id = v_owner and m.lane_id = p_lane and l.enabled and 'own_mail' = any (core.role_views(m.role) || m.views)
                        and m.role = any (act.write_roles(p_type))) then
      raise exception 'act: a Teams message must be proposed by the owner of the Teams connection' using errcode = '42501';
    end if;
    if not act.teams_shape_ok(p_type, p_target, p_payload) then
      raise exception 'act: the target or payload is not valid for this action' using errcode = '22023';
    end if;
    -- The same gates as approve and claim, so no text is stored for a send that could never be approved.
    if coalesce(act.lane_setting(p_lane, 'approvals_live'), 'false') <> 'true' then
      raise exception 'act: not_live' using errcode = 'P0001';
    end if;
    if not act.type_allowed(p_lane, p_type) then
      raise exception 'act: type_not_allowed' using errcode = 'P0001';
    end if;
    if v_status not in ('active', 'degraded') or not act.teams_connection_ok(p_lane, p_connection, p_type) then
      raise exception 'act: connection_not_enabled' using errcode = 'P0001';
    end if;
  elsif v_provider not in ('google', 'microsoft') then
    raise exception 'act: the connection does not belong to this lane and provider' using errcode = '23503';
  end if;
  -- T-247: an email proposal is made for the mailbox owner (a job names them as proposer_user_id): nobody else's mailbox, and the owner must still hold own_mail here.
  -- (membership read directly, not through core.allowed_lanes: this function is security invoker and reached only by service_role code (through act.propose / supersede), and the check
  -- must not depend on the caller's role setting)
  if p_type like 'email.%' and (v_owner is null or p_proposer_user is distinct from v_owner
       or not exists (select 1 from core.memberships m join core.lanes l on l.code = m.lane_id
                      where m.user_id = v_owner and m.lane_id = p_lane and l.enabled and 'own_mail' = any (core.role_views(m.role) || m.views)
                        -- ... and holds the role that may approve this type (no undecidable draft is stored, e.g. none for a viewer)
                        and m.role = any (act.write_roles(p_type)))) then
    raise exception 'act: an email proposal must be made for the mailbox owner' using errcode = '42501';
  end if;
  -- One proposal writer per lane at a time: the cap and the duplicate check below cannot race (T-232 review M2, T-231d).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('act.insert_proposal:' || p_lane));
  -- T-286: one send per composed message. The same client request id on this connection is the same action: a double click or a network retry gets the existing action back
  -- (its status says what happened); the same id with different content is refused.
  if act.is_teams_type(p_type) then
    select a.id, a.payload_sha256 into v_dup, v_dup_hash from act.proposed_actions a
    where a.connection_id = p_connection and a.action_type like 'teams.%' and a.target ->> 'client_request_id' = p_target ->> 'client_request_id';
    if v_dup is not null then
      if v_dup_hash = p_hash then
        return v_dup;
      end if;
      raise exception 'act: client_request_id_reused' using errcode = '23505';
    end if;
  end if;
  -- The cap counts only unexpired proposals (expiry is lazy: an expired row still says 'proposed' until act.expire_stale).
  -- T-247 review: per mailbox owner for email (one user cannot fill the other's slots); other types stay lane-wide among themselves.
  -- T-286: Teams actions are counted per person among themselves, and no longer fill the slots of the other non-email types.
  if (select count(*) from act.proposed_actions a where a.lane_id = p_lane and a.status = 'proposed' and a.expires_at > pg_catalog.now()
        and (a.action_type like 'email.%') = (p_type like 'email.%') and (p_type not like 'email.%' or a.proposer_user_id = p_proposer_user)
        and (a.action_type like 'teams.%') = (p_type like 'teams.%') and (p_type not like 'teams.%' or a.proposer_user_id = p_proposer_user)
        and a.id is distinct from p_supersedes) >= 20 then
    raise exception 'act: too many pending proposals in this lane' using errcode = '54000';
  end if;
  if p_type = 'qbo.disconnect' and exists (
       select 1 from act.proposed_actions a
       where a.lane_id = p_lane and a.connection_id = p_connection and a.action_type = 'qbo.disconnect'
         and ((a.status = 'proposed' and a.expires_at > pg_catalog.now()) or a.status in ('approved', 'executing'))) then
    raise exception 'act: disconnect_already_pending' using errcode = '23505';
  end if;
  -- T-231d: jobs (the daily briefing) have their own, smaller cap, so mail that lands in "attention" can never fill the
  -- lane's slots and lock the owner's own proposals out (T-231d security review M4).
  if p_proposer_kind = 'job' and p_supersedes is null
     and (select count(*) from act.proposed_actions a where a.lane_id = p_lane and a.status = 'proposed' and a.proposer_kind = 'job'
            and (a.action_type like 'email.%') = (p_type like 'email.%') and (p_type not like 'email.%' or a.proposer_user_id = p_proposer_user)
            and a.expires_at > pg_catalog.now()) >= 6 then
    raise exception 'act: too many pending proposals in this lane (prepared replies)' using errcode = '54000';
  end if;
  -- T-231d: a job proposes at most one reply per message replied to: never while one is pending, approved, being sent
  -- or sent, and not again for 7 days after the owner rejected one (T-231d security review L1). A user's own proposals
  -- and edits (supersede) are not limited by this.
  if p_proposer_kind = 'job' and p_supersedes is null and p_payload -> 'inReplyTo' ->> 'messageId' is not null
     and exists (select 1 from act.proposed_actions a
                 where a.lane_id = p_lane and a.connection_id = p_connection
                   and a.payload -> 'inReplyTo' ->> 'messageId' = p_payload -> 'inReplyTo' ->> 'messageId'
                   and ((a.status = 'proposed' and a.expires_at > pg_catalog.now())
                        or a.status in ('approved', 'executing', 'verified')
                        or (a.status = 'failed' and act.is_unknown_failure(a.failure_code) and a.updated_at > pg_catalog.now() - interval '24 hours')
                        or (a.status = 'rejected' and a.updated_at > pg_catalog.now() - interval '7 days'))) then
    raise exception 'act: a reply to this message is already waiting for approval' using errcode = '23505';
  end if;
  -- T-234 part 3: the owner has one pending reply per message. A second proposal (two tabs, a double click) is refused; the app
  -- loads and edits the pending one. An edit (supersede) passes p_supersedes and is not affected.
  if p_proposer_kind = 'user' and p_supersedes is null and p_payload -> 'inReplyTo' ->> 'messageId' is not null
     and exists (select 1 from act.proposed_actions a
                 where a.lane_id = p_lane and a.connection_id = p_connection and a.status = 'proposed' and a.expires_at > pg_catalog.now()
                   and a.payload -> 'inReplyTo' ->> 'messageId' = p_payload -> 'inReplyTo' ->> 'messageId') then
    raise exception 'act: reply_already_pending' using errcode = '23505';
  end if;
  -- T-351: the owner has one pending forward per message (the reply's mechanism: a check under the per-lane lock above, not an index,
  -- because an edit (supersede) inserts the new version while the old one is still pending). An edit passes p_supersedes and is not
  -- affected; an expired row (still 'proposed' until the sweep) does not hold the slot. The app maps this to forward_already_pending.
  if p_proposer_kind = 'user' and p_supersedes is null and p_payload -> 'forwardOf' ->> 'messageId' is not null
     and exists (select 1 from act.proposed_actions a
                 where a.lane_id = p_lane and a.connection_id = p_connection and a.status = 'proposed' and a.expires_at > pg_catalog.now()
                   and a.payload -> 'forwardOf' ->> 'messageId' = p_payload -> 'forwardOf' ->> 'messageId') then
    raise exception 'act: forward_already_pending' using errcode = '23505';
  end if;
  insert into act.proposed_actions (lane_id, action_type, connection_id, provider, target, payload, payload_schema_version, payload_sha256,
                                    rationale, source_refs, proposer_kind, proposer_user_id, derived_from_retrieved, supersedes_id, expires_at)
  values (p_lane, p_type, p_connection, v_provider, p_target, p_payload, p_version, p_hash,
          p_rationale, coalesce(p_source_refs, '[]'::jsonb), p_proposer_kind, p_proposer_user, coalesce(p_derived, false), p_supersedes,
          pg_catalog.now() + pg_catalog.make_interval(hours => act.expiry_hours(p_lane, p_type)))
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function act.insert_proposal(text, text, uuid, jsonb, jsonb, integer, text, text, jsonb, text, uuid, boolean, uuid) from public, anon, authenticated;
