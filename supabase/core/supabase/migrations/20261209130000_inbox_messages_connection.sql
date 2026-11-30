-- T-328: the Inbox list can be asked for ONE mailbox. core.inbox_messages gains a LAST parameter p_connection uuid default null.
--   * null: exactly the result of the function before this migration (same rows, columns, order, paging).
--   * a value: ONE added condition on the same query (and m.connection_id = p_connection), on top of every condition that applies today:
--     lane, the caller's own mailboxes (core.mailbox_ids), the own_mail view and AAL2 (row level security of comms.message_index),
--     folder, filter and paging. A connection that is not one of the caller's own mailboxes in p_lane (another person's, the caller's
--     own in another company, another kind, unknown) matches no row: the answer is the same empty set, with no error and no other
--     branch, so the parameter cannot read, count or detect a mailbox the call without it would not show.
--   * Postgres cannot add a parameter with create or replace (it would create a second function with the same name, and PostgREST
--     resolves calls by argument names, so old calls would become ambiguous): the old signature is dropped and the new one created in
--     this migration, with the same attributes, grants and comment. Only one core.inbox_messages remains.
-- Nothing in the database depends on the function (checked: no view, function or policy calls it).
drop function core.inbox_messages(text, text, timestamptz, text, integer);

create function core.inbox_messages(p_lane text, p_filter text, p_before timestamptz default null, p_before_id text default null, p_limit integer default 50, p_connection uuid default null)
returns table (
  message_id text,
  connection_id uuid,
  thread_id text,
  from_name text,
  from_address text,
  subject text,
  received_at timestamptz,
  is_read boolean,
  is_important boolean,
  is_starred boolean,
  has_attachments boolean,
  source_url text
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if p_lane is null or p_filter is null then
    raise exception 'lane and filter are required' using errcode = '22004';
  end if;
  if p_filter not in ('all', 'unread', 'important') then
    raise exception 'unknown filter' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'limit must be 1 to 100' using errcode = '22023';
  end if;
  if (p_before is null) <> (p_before_id is null) then
    raise exception 'paging needs both before and before_id' using errcode = '22023';
  end if;
  v_ids := core.mailbox_ids((select auth.uid()), p_lane);
  return query
  select m.message_id, m.connection_id, m.thread_id, m.from_name, m.from_address, m.subject, m.received_at,
         m.is_read, m.is_important, m.is_starred, m.has_attachments, m.source_url
  from comms.message_index m
  where m.lane_id = p_lane
    and m.connection_id = any (v_ids)
    and (p_connection is null or m.connection_id = p_connection)
    and not m.deleted
    and m.folder = 'INBOX'
    and (p_filter = 'all' or (p_filter = 'unread' and not m.is_read) or (p_filter = 'important' and m.is_important))
    and (p_before is null or (m.received_at, m.message_id) < (p_before, p_before_id))
  order by m.received_at desc, m.message_id desc
  limit p_limit;
end;
$$;
comment on function core.inbox_messages(text, text, timestamptz, text, integer, uuid) is
  'Inbox (T-202; T-247: the caller''s own mailboxes only): inbox metadata, newest first, filtered, keyset-paged, at most 100 rows. Invoker: RLS on comms.message_index applies; the own-mailbox filter is explicit.';
revoke all on function core.inbox_messages(text, text, timestamptz, text, integer, uuid) from public, anon;
grant execute on function core.inbox_messages(text, text, timestamptz, text, integer, uuid) to authenticated;
