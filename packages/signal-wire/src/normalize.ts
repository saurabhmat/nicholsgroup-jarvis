// The normaliser (docs/specs/signal.md 6.2): turns one signal-cli `receive` notification into the portal's events.
// It is an allow-list: it reads the few fields below and builds the event from them. Everything else in the envelope
// (numbers, device ids, receipts, typing, reactions, mentions' targets, quotes, previews, contact cards, attachment
// names, ids and files, story, call, polls, payments) is never copied. It never throws and never logs: an envelope it
// does not understand gives no event. A view-once message's text never reaches the output.
//
// signal-cli facts (checked Dec 9, 2026 against man/signal-cli-jsonrpc.5.adoc and the JSON classes under
// src/main/java/org/asamk/signal/json in github.com/AsamK/signal-cli):
//  - notification: {"method":"receive","params":{"envelope":{...},"account":"..."}}; in manual-subscription mode the
//    envelope is under params.result. Both are read.
//  - envelope: source*, timestamp, dataMessage | editMessage | syncMessage | storyMessage | callMessage |
//    receiptMessage | typingMessage.
//  - dataMessage: timestamp, message, expiresInSeconds, isExpirationUpdate, viewOnce, reaction, quote, mentions,
//    previews, attachments, sticker, remoteDelete {targetTimestamp, timestamp}, contacts, poll*, payment, pin*,
//    groupInfo {groupId, groupName, revision, type: "UPDATE" | "DELIVER"}.
//  - editMessage (envelope, and inside syncMessage.sentMessage): {targetSentTimestamp, dataMessage}.
//  - syncMessage.sentMessage: destinationUuid, destinationNumber, editMessage?, and the dataMessage fields unwrapped.
//  - There is NO envelope for "this device was unlinked": see unlinkedEvent() below.
import {
  CUT_SUFFIX,
  LIMITS,
  eventSchema,
  type SignalConversation,
  type SignalEvent,
} from "./schemas";

type Rec = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const rec = (v: unknown): Rec | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const aciOf = (v: unknown): string | undefined => {
  const s = str(v)?.toLowerCase();
  return s !== undefined && UUID.test(s) ? s : undefined;
};
const msOf = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined);

/** Cuts at `max` characters without splitting a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** Untrusted display name: trimmed, cut at 80 characters; empty becomes null. */
function name(v: unknown): string | null {
  const s = str(v)?.trim();
  return s === undefined || s === "" ? null : cut(s, LIMITS.nameMax);
}

function textOf(v: unknown): string | null {
  const s = str(v);
  if (s === undefined || s.trim() === "") return null;
  return s.length > LIMITS.eventTextMax ? `${cut(s, LIMITS.eventTextMax)}${CUT_SUFFIX}` : s;
}

/** undefined: no group fields; null: group fields present but unusable (the message is dropped, never made a direct one) */
function groupOf(data: Rec): SignalConversation | undefined | null {
  if (!present(data["groupInfo"])) return undefined;
  const info = rec(data["groupInfo"]);
  const groupId = info === undefined ? undefined : str(info["groupId"]);
  if (info === undefined || groupId === undefined || !/^[A-Za-z0-9+/_-]{1,64}={0,2}$/.test(groupId)) return null;
  const groupName = name(info["groupName"]);
  return groupName === null ? { kind: "group", group_id: groupId } : { kind: "group", group_id: groupId, group_name: groupName };
}

function count(v: unknown): number {
  return Array.isArray(v) ? Math.min(v.length, LIMITS.attachmentCountMax) : 0;
}

function present(v: unknown): boolean {
  return v !== undefined && v !== null;
}

const eventId = (connectionId: string, author: string, sentAt: number, kind: SignalEvent["kind"]): string => `${connectionId}:${author}:${sentAt}:${kind}`;

type Sender = { author: string; authorName: string | null };

/**
 * One data message (an incoming one or the unwrapped data of a sync copy) to zero or one event.
 * `incoming` true: dataMessage from another person. false: syncMessage.sentMessage (the person's own).
 */
function fromData(connectionId: string, data: Rec, sender: Sender, conversation: SignalConversation | undefined, fallbackTs: number | undefined, incoming: boolean): SignalEvent | undefined {
  if (conversation === undefined) return undefined;
  const sentAt = msOf(data["timestamp"]) ?? fallbackTs;
  if (sentAt === undefined) return undefined;

  // "delete for everyone" (the deleted message's own text is not in this event)
  const del = rec(data["remoteDelete"]);
  if (del !== undefined) {
    const target = msOf(del["targetTimestamp"]) ?? msOf(del["timestamp"]);
    if (target === undefined) return undefined;
    return build({
      kind: "remote_delete",
      event_id: eventId(connectionId, sender.author, sentAt, "remote_delete"),
      connection_id: connectionId,
      conversation,
      author_aci: sender.author,
      sent_at: sentAt,
      target_sent_at: target,
    });
  }

  // dropped: reactions (D-126), expiration timer changes, session and profile-key housekeeping, group updates without text
  if (present(data["reaction"]) || data["isExpirationUpdate"] === true || data["isEndSession"] === true || data["isProfileKeyUpdate"] === true) return undefined;

  const viewOnce = data["viewOnce"] === true;
  const sticker = present(data["sticker"]);
  const attachments = count(data["attachments"]);
  const text = viewOnce || sticker ? null : textOf(data["message"]);
  const hadText = textOf(data["message"]) !== null;
  const otherKinds = present(data["payment"]) || present(data["pollCreate"]) || present(data["pollVote"]) || present(data["pollTerminate"]) || present(data["pinMessage"]) || present(data["unpinMessage"]) || present(data["adminDelete"]) || (Array.isArray(data["contacts"]) && data["contacts"].length > 0);
  const unsupported = otherKinds && !hadText && attachments === 0 && !sticker && !viewOnce;

  const nothing = !hadText && attachments === 0 && !sticker && !viewOnce && !unsupported;
  if (nothing) return undefined; // group update, call-in-group notice, empty message: nothing to show

  const expires = typeof data["expiresInSeconds"] === "number" && Number.isSafeInteger(data["expiresInSeconds"]) && data["expiresInSeconds"] > 0 && data["expiresInSeconds"] <= LIMITS.expiresInSecondsMax ? data["expiresInSeconds"] : 0;
  const base = {
    event_id: eventId(connectionId, sender.author, sentAt, incoming ? "message" : "sent_elsewhere"),
    connection_id: connectionId,
    conversation,
    author_name: sender.authorName,
    sent_at: sentAt,
    text,
    expires_in_s: expires,
    attachment_count: attachments,
    flags: { view_once: viewOnce, sticker, unsupported },
  };
  return incoming ? build({ kind: "message", author_aci: sender.author, ...base }) : build({ kind: "sent_elsewhere", author_aci: "self", ...base });
}

function fromEdit(connectionId: string, edit: Rec, author: string, conversation: SignalConversation | undefined, fallbackTs: number | undefined): SignalEvent | undefined {
  if (conversation === undefined) return undefined;
  const target = msOf(edit["targetSentTimestamp"]);
  const data = rec(edit["dataMessage"]);
  if (target === undefined || data === undefined) return undefined;
  const text = textOf(data["message"]);
  const sentAt = msOf(data["timestamp"]) ?? fallbackTs;
  if (text === null || sentAt === undefined) return undefined;
  return build({
    kind: "edit",
    event_id: eventId(connectionId, author, sentAt, "edit"),
    connection_id: connectionId,
    conversation,
    author_aci: author,
    sent_at: sentAt,
    target_sent_at: target,
    text,
  });
}

/** The strict schema has the last word: an event that does not fit is dropped, never half-sent. */
function build(candidate: unknown): SignalEvent | undefined {
  const parsed = eventSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Normalises one signal-cli `receive` notification (the JSON-RPC notification, its `params`, or the bare envelope).
 * `connectionId` is the portal's connection id for the account the relay received it for (the relay maps account to
 * connection; the account itself is never read here). Returns [] for anything dropped, including malformed input.
 */
export function normalizeReceive(notification: unknown, connectionId: string): SignalEvent[] {
  try {
    if (!UUID.test(connectionId)) return [];
    const top = rec(notification);
    if (top === undefined) return [];
    const params = rec(top["params"]) ?? top;
    const envelope = rec(rec(params["result"])?.["envelope"]) ?? rec(params["envelope"]) ?? rec(top["envelope"]);
    if (envelope === undefined) return [];
    const event = fromEnvelope(connectionId, envelope);
    return event === undefined ? [] : [event];
  } catch {
    return []; // never throw, never echo: the input holds message text
  }
}

function fromEnvelope(connectionId: string, envelope: Rec): SignalEvent | undefined {
  const envelopeTs = msOf(envelope["timestamp"]);
  const sourceAci = aciOf(envelope["sourceUuid"]);

  // receipts, typing, stories, calls: dropped before anything else is read
  const sync = rec(envelope["syncMessage"]);
  if (sync !== undefined) {
    const sent = rec(sync["sentMessage"]);
    if (sent === undefined) return undefined; // read sync, contacts sync, blocked list, ...: dropped
    const group = groupOf(sent);
    if (group === null) return undefined;
    const destination = aciOf(sent["destinationUuid"]);
    const conversation: SignalConversation | undefined = group ?? (destination === undefined ? undefined : { kind: "direct", aci: destination });
    const edit = rec(sent["editMessage"]);
    if (edit !== undefined) return fromEdit(connectionId, edit, "self", conversation, envelopeTs);
    return fromData(connectionId, sent, { author: "self", authorName: null }, conversation, envelopeTs, false);
  }

  if (sourceAci === undefined) return undefined; // the author must have an account id; a number is never used as an id
  const authorName = name(envelope["sourceName"]);

  const editMessage = rec(envelope["editMessage"]);
  if (editMessage !== undefined) {
    const inner = rec(editMessage["dataMessage"]);
    const group = inner !== undefined ? groupOf(inner) : undefined;
    if (group === null) return undefined;
    const conversation = group ?? { kind: "direct" as const, aci: sourceAci };
    return fromEdit(connectionId, editMessage, sourceAci, conversation, envelopeTs);
  }

  const data = rec(envelope["dataMessage"]);
  if (data === undefined) return undefined; // receipt, typing, story, call, or an unknown kind
  const group = groupOf(data);
  if (group === null) return undefined;
  const conversation: SignalConversation = group ?? { kind: "direct", aci: sourceAci };
  return fromData(connectionId, data, { author: sourceAci, authorName }, conversation, envelopeTs, true);
}

/**
 * The `unlinked` event. signal-cli has no envelope for it: when the phone removes the device the server refuses the
 * account ("Authorization failed", account marked not registered), which signal-cli reports as an error and as
 * `listAccounts` no longer showing the account, not as a `receive` notification. The relay (T-390/T-391) decides when
 * an account is unlinked and builds the event here; `at` is the time it noticed (ms).
 */
export function unlinkedEvent(connectionId: string, at: number): SignalEvent | undefined {
  return build({ kind: "unlinked", event_id: eventId(connectionId, "self", at, "unlinked"), connection_id: connectionId });
}
