-- T-396 (docs/specs/signal.md 9.1, 9.2, 11): what the Messages page reads. Schema comms is not exposed to the API, so the page reads through three core functions.
--   core.signal_conversation_list  SECURITY INVOKER: the caller's own conversations with a preview. The row security of comms.signal_conversations / signal_messages decides who sees a row (the owner of the
--                                  connection, at AAL2; no administrator, no other member, no other company), so this function adds nothing to what the tables allow and cannot widen it.
--   core.signal_message_page       SECURITY INVOKER: the newest messages of one conversation. A view-once, deleted, sticker, attachment-only or unsupported message never has a body in this answer
--                                  (the body column is returned only for kind 'text'); the author's account id is not returned (only whether the message is the caller's own).
--   core.signal_page_state         SECURITY DEFINER: one row for a person who may open Messages in the company: whether the company's policy keeps text and, only when the caller owns a Signal connection of
--                                  the company, the bridge's last health reading (numbers, a date, a fixed code). Nothing about another person; no row at all below AAL2 or outside the company.
-- No write, no secret, no call to the bridge.
create function core.signal_conversation_list(p_lane text, p_limit integer default 100)
returns table (
  id uuid, connection_id uuid, kind text, title text, last_message_at timestamptz, read_through timestamptz, unread boolean,
  preview_kind text, preview_text text, preview_from_self boolean, preview_timed boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.id, c.connection_id, c.kind, c.title, c.last_message_at, c.read_through,
         exists (
           select 1 from comms.signal_messages u
           where u.conversation_id = c.id and u.lane_id = c.lane_id and u.author <> 'self' and u.kind <> 'deleted'
             and (u.expires_at is null or u.expires_at > pg_catalog.now())
             and (c.read_through is null or u.sent_at > c.read_through)
         ),
         p.kind,
         case when p.kind = 'text' then pg_catalog.left(p.body, 120) end,
         (p.author = 'self'),
         (p.expires_at is not null)
  from comms.signal_conversations c
  left join lateral (
    select m.kind, m.body, m.author, m.expires_at
    from comms.signal_messages m
    where m.conversation_id = c.id and m.lane_id = c.lane_id and (m.expires_at is null or m.expires_at > pg_catalog.now())
    order by m.sent_at desc, m.id desc
    limit 1
  ) p on true
  where c.lane_id = p_lane
  order by c.last_message_at desc nulls last, c.id
  limit least(greatest(coalesce(p_limit, 100), 1), 200);
$$;
comment on function core.signal_conversation_list(text, integer) is
  'T-396 (signal 9.1): the caller''s own Signal conversations of one company, newest first, each with a preview (the text cut at 120 characters only for a text message) and an unread flag. Security invoker: row security of the Signal tables decides (owner of the connection, AAL2).';
revoke all on function core.signal_conversation_list(text, integer) from public, anon, service_role;
grant execute on function core.signal_conversation_list(text, integer) to authenticated;

create function core.signal_message_page(p_lane text, p_conversation uuid, p_limit integer default 51)
returns table (id uuid, from_self boolean, author_name text, sent_at timestamptz, body text, kind text, attachment_count integer, edited_at timestamptz, expires_at timestamptz, via text)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id, (m.author = 'self'), m.author_name, m.sent_at,
         case when m.kind = 'text' then m.body end,
         m.kind, m.attachment_count, m.edited_at, m.expires_at, m.via
  from comms.signal_messages m
  where m.lane_id = p_lane and m.conversation_id = p_conversation
    and (m.expires_at is null or m.expires_at > pg_catalog.now())
  order by m.sent_at desc, m.id desc
  limit least(greatest(coalesce(p_limit, 51), 1), 1001);
$$;
comment on function core.signal_message_page(text, uuid, integer) is
  'T-396 (signal 9.1, 7.1): the newest messages of one of the caller''s own conversations, newest first. The body only for kind text (never for view-once, deleted, sticker, attachment-only or unsupported); no account id. Rows past their timer are not returned. Security invoker: row security decides.';
revoke all on function core.signal_message_page(text, uuid, integer) from public, anon, service_role;
grant execute on function core.signal_message_page(text, uuid, integer) to authenticated;

create function core.signal_page_state(p_lane text)
returns table (keeps_text boolean, reachable boolean, checked_at timestamptz, program_released_on date, dropped_total integer, last_error_code text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or p_lane is null or (select auth.jwt() ->> 'aal') is distinct from 'aal2' or not core.may_resolve(v_uid)
     or not (p_lane = any ((core.allowed_lanes(v_uid, 'own_mail'))::text[])) then
    return;
  end if;
  return query
    select coalesce((select lp.store_messenger_text from core.lane_policies lp where lp.lane_id = p_lane), false),
           h.reachable, h.checked_at, h.program_released_on, h.dropped_total, h.last_error_code
    from (select 1) one
    left join comms.signal_bridge_health h
      on h.lane_id = p_lane and pg_catalog.cardinality(core.signal_connection_ids(v_uid, p_lane)) > 0;
end;
$$;
comment on function core.signal_page_state(text) is
  'T-396 (signal 9.1): one row for a person who holds own_mail in the company at AAL2: whether the policy keeps Signal text, and (only when the caller owns a Signal connection there) the last bridge reading: numbers, a date and a fixed code. No row otherwise.';
revoke all on function core.signal_page_state(text) from public, anon, service_role;
grant execute on function core.signal_page_state(text) to authenticated;
