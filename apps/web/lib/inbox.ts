// Functional Inbox (T-202). The list is metadata from comms.message_index through core.inbox_messages (SECURITY
// INVOKER: RLS applies, so only mail of lanes the user may read in the comms view). Opening a message first proves,
// with the user's own lane client, that the message is visible (core.inbox_message_ref), then reads the text live from
// the row's own provider (Gmail or Outlook, through the facade with the owner check): never stored (rule 6), shown as plain untrusted text
// (rule 9), nothing written anywhere (rule 5).
import type { Guards } from "@nichols/core/auth";
import type { LaneClient } from "@nichols/core/lane-router";
import { gmailThreadUrl } from "@nichols/connectors/comms";
import { httpsUrl, needsSourceLabels, openInText, parseCoverageRows, sourceLabel, sourceTags, type SourceTag } from "@nichols/briefing/domain";
import { briefingFor } from "./briefing";
import { displayText } from "./display-text";
import { withTimeout } from "./with-timeout";
import { coverageRows } from "./lane-reads";

export const INBOX_FILTERS = ["all", "unread", "important"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];
export const PAGE_SIZE = 50;

export type InboxRow = {
  messageId: string;
  fromName: string | null;
  fromAddress: string | null;
  subject: string | null;
  receivedAt: string;
  isRead: boolean;
  isImportant: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  /** T-327: the connection (mailbox) this row came from, when Coverage listed it for the caller; the group Inbox counts rows per mailbox from it. Never from message content. */
  connectionId?: string;
  /**
   * T-260, T-327: the row's provider and account and its own "Open in Gmail" / "Open in Outlook" link. Present when the company page labels its rows (the viewer has a mailbox that is
   * not Google's, or two or more mailboxes; D-86) or the group page asked for every label (`allSources`); a single-Google-mailbox company list carries no such key. `openUrl` is the row's `source_url` when it is an https link, else null.
   */
  source?: RowSource;
};

export type RowSource = { provider: string; /** "Outlook \u00b7 name@example.test" */ label: string; /** "Open in Outlook" */ openLabel: string; openUrl: string | null };

export type InboxCursor = { before: string; id: string };

/** T-327: one of the caller's own mail connections in a company, as Coverage lists it (the address is data of the connection row, never of a message). */
export type MailboxTag = { connectionId: string; provider: string; account: string };

export type InboxView = {
  filter: InboxFilter;
  rows: InboxRow[];
  next: InboxCursor | null;
  unavailable?: true;
  /** T-328: the caller's own mail connections in this company (Coverage), sorted by address; absent when Coverage failed or listed none. */
  mailboxes?: MailboxTag[];
  /** T-328: the mailbox the list was narrowed to; present only when the address named one of `mailboxes` (anything else is ignored). */
  chosen?: string;
  /** T-327 (D-86): the rows carry their mailbox label by the company page's own rule (a non-Google mailbox, or two or more mailboxes). The group page decides for itself when it asked for every label. */
  labelled?: true;
};

/** What a caller may ask of the list loader beyond the filter and the cursor. Default (no options): exactly the company Inbox page's own read. */
export type InboxOptions = {
  /** T-327: tag every row with its mailbox whatever the provider (the group Inbox). Default: only by the company rule. */
  allSources?: boolean;
  /** T-328: a connection id from the address (shape-checked). It is used ONLY when it is one of the caller's own mail connections in this lane, as Coverage lists them; else ignored. */
  mailbox?: string;
};

// Gmail ids are short and use letters, digits, `_` and `-`; Microsoft Graph ids (immutable ids) are longer and may carry `=`. The set is the connectors'
// ProviderIdParamSchema (comms/schemas.ts): no `/`, `\`, `%`, `?` or `#`, so an id is always one safe path segment (it is encoded again in every URL).
const MESSAGE_ID = /^[A-Za-z0-9_=@.+:-]{1,512}$/;

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

const CONNECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** T-328: a connection id as written in an address: one plain uuid string (lower-cased); repeated, malformed or anything else is undefined. Shape only: it is still looked up among the caller's own mailboxes before any use. */
export const mailboxIdOf = (v: unknown): string | undefined => (typeof v === "string" && CONNECTION_ID.test(v) ? v.toLowerCase() : undefined);

export const isMessageId = (v: unknown): v is string => typeof v === "string" && MESSAGE_ID.test(v) && v !== "." && v !== "..";

/** `?filter=unread&before=<iso>&bid=<id>`; anything malformed falls back to the first page of "all". */
export function parseInboxQuery(params: SearchParams): { filter: InboxFilter; cursor: InboxCursor | null } {
  const f = one(params.filter);
  const filter: InboxFilter = (INBOX_FILTERS as readonly string[]).includes(f ?? "") ? (f as InboxFilter) : "all";
  const before = one(params.before);
  const id = one(params.bid);
  const t = before !== undefined ? Date.parse(before) : Number.NaN;
  const cursor = !Number.isNaN(t) && isMessageId(id) ? { before: new Date(t).toISOString(), id } : null;
  return { filter, cursor };
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** The label and link of one row (T-260), from its connection's tag; null when the provider is unknown or the connection is not in Coverage. */
function rowSource(tag: SourceTag | undefined, url: unknown): RowSource | null {
  const label = tag ? sourceLabel(tag, "mail") : null;
  const openLabel = tag ? openInText(tag.provider, "mail") : null;
  return tag && label && openLabel ? { provider: tag.provider, label, openLabel, openUrl: httpsUrl(url) } : null;
}

export function toRows(data: unknown, tags?: Record<string, SourceTag>, show: { source?: boolean; id?: boolean } = {}): InboxRow[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((r: Record<string, unknown>) => {
    const t = typeof r.received_at === "string" ? Date.parse(r.received_at) : Number.NaN;
    if (!isMessageId(r.message_id) || Number.isNaN(t)) return [];
    const tag = tags && typeof r.connection_id === "string" && Object.hasOwn(tags, r.connection_id) ? tags[r.connection_id] : undefined;
    const known = tag ? rowSource(tag, r.source_url) : null;
    const source = show.source !== false ? known : null;
    return [
      {
        ...(source ? { source } : {}),
        ...(show.id === true && known && typeof r.connection_id === "string" ? { connectionId: r.connection_id } : {}),
        messageId: r.message_id,
        fromName: str(r.from_name),
        fromAddress: str(r.from_address),
        subject: str(r.subject),
        receivedAt: new Date(t).toISOString(),
        isRead: r.is_read === true,
        isImportant: r.is_important === true,
        isStarred: r.is_starred === true,
        hasAttachments: r.has_attachments === true,
      },
    ];
  });
}

type Db = Pick<LaneClient, "schema">;

/**
 * T-260, T-327: the caller's own mail connections in a company from Coverage (core.briefing_coverage answers only for the caller's own accounts), by connection id. A Coverage failure is
 * undefined: the rows still show, unlabelled. T-276: the list loader STARTS this together with the list. It never throws (every failure is undefined), so a list that fails first leaves no
 * unhandled rejection behind.
 */
async function mailTags(client: Db, laneId: string): Promise<Record<string, SourceTag> | undefined> {
  try {
    const { data, error } = await coverageRows(client, laneId);
    if (error) return undefined;
    return sourceTags(parseCoverageRows(data).map((c) => ({ stream: c.stream, connectionId: c.connectionId, provider: c.provider, account: c.account })), "mail");
  } catch {
    return undefined;
  }
}

/** The tags as a list for chips: known providers only, by address then id (a stable order). Empty: undefined. */
function mailboxList(tags: Record<string, SourceTag> | undefined): MailboxTag[] | undefined {
  if (!tags) return undefined;
  const list = Object.entries(tags)
    .filter(([, t]) => sourceLabel(t, "mail") !== null)
    .map(([connectionId, t]) => ({ connectionId, provider: t.provider, account: t.account }))
    .sort((a, b) => a.account.localeCompare(b.account) || a.connectionId.localeCompare(b.connectionId));
  return list.length > 0 ? list : undefined;
}

/**
 * T-327: the caller's own mailboxes in one company, with that company's own lane check first (RLS and the comms view apply: a role without mail has none). For the group page's chips of a company
 * it does not list. Undefined when Coverage could not answer or lists none.
 */
export async function mailboxesFor(g: Pick<Guards, "requireLane">, laneId: string): Promise<MailboxTag[] | undefined> {
  const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
  return mailboxList(await mailTags(client, laneId));
}

export async function loadInbox(client: Db, laneId: string, filter: InboxFilter, cursor: InboxCursor | null, opts: InboxOptions = {}): Promise<InboxView> {
  const list = (connection: string | null) =>
    Promise.resolve(
      client.schema("core").rpc("inbox_messages", {
        p_lane: laneId,
        p_filter: filter,
        p_limit: PAGE_SIZE,
        ...(cursor ? { p_before: cursor.before, p_before_id: cursor.id } : {}),
        // T-328: only when a mailbox is chosen (and proven to be the caller's own); with none the call is exactly what it was before the parameter existed.
        ...(connection ? { p_connection: connection } : {}),
      }),
    );
  let chosen: string | null = null;
  let listP: ReturnType<typeof list>;
  let tagsP: ReturnType<typeof mailTags>;
  if (opts.mailbox !== undefined) {
    // The Coverage read must answer first: the id is used only if it is one of the caller's own mail connections of THIS company.
    tagsP = mailTags(client, laneId);
    const tags = await tagsP;
    chosen = tags && Object.hasOwn(tags, opts.mailbox) && sourceLabel(tags[opts.mailbox] as SourceTag, "mail") !== null ? opts.mailbox : null;
    listP = list(chosen);
  } else {
    // The list and the labels are asked together (the list first), as before.
    listP = list(null);
    tagsP = mailTags(client, laneId);
  }
  const { data, error } = await listP;
  if (error) throw new Error("inbox unavailable");
  const tags = await tagsP;
  const mailboxes = mailboxList(tags);
  // D-86: this company's own Inbox names the mailbox when a mailbox is not Google's or when there are two or more; the group page asks for every label and decides itself.
  const labelled = needsSourceLabels((mailboxes ?? []).map((m) => m.provider)) || (mailboxes?.length ?? 0) >= 2;
  const rows = toRows(data, tags, { source: labelled || opts.allSources === true, id: opts.allSources === true || (mailboxes?.length ?? 0) >= 2 });
  const last = rows[rows.length - 1];
  return {
    filter,
    rows,
    next: rows.length === PAGE_SIZE && last ? { before: last.receivedAt, id: last.messageId } : null,
    ...(mailboxes ? { mailboxes } : {}),
    ...(chosen ? { chosen } : {}),
    ...(labelled ? { labelled: true as const } : {}),
  };
}

export async function inboxFor(g: Pick<Guards, "requireLane">, laneId: string, params: SearchParams, options: Pick<InboxOptions, "allSources"> = {}, load = loadInbox): Promise<InboxView> {
  const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
  const { filter, cursor } = parseInboxQuery(params);
  const mailbox = mailboxIdOf(one(params.mailbox));
  const opts: InboxOptions = { ...(options.allSources ? { allSources: true } : {}), ...(mailbox ? { mailbox } : {}) };
  try {
    return await (Object.keys(opts).length > 0 ? load(client, laneId, filter, cursor, opts) : load(client, laneId, filter, cursor));
  } catch {
    console.error("[inbox] list unavailable", { laneId });
    return { filter, rows: [], next: null, unavailable: true };
  }
}

// ---------------------------------------------------------------------------------------------------------- Still waiting (T-240)

/** `?view=waiting` shows the threads Home counts as "Still waiting": qualifying mail older than the fresh window. Anything else is the normal list. */
export const isWaitingView = (params: SearchParams): boolean => one(params.view) === "waiting";

export type WaitingView = { rows: InboxRow[]; /** The fresh window in hours (lane_config), for the page text. */ freshHours: number; unavailable?: true };

/**
 * The rows behind Home's "Still waiting" line, from the same ranking (rankAttention), newest first, with the caller's own lane client
 * (RLS and the comms view apply: a role without mail sees nothing). Metadata only. `load` is injected for tests.
 */
export async function waitingFor(g: Pick<Guards, "requireLane">, laneId: string, now: Date, load: typeof briefingFor = briefingFor): Promise<WaitingView> {
  const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
  const view = await load(client, laneId, now, "America/New_York");
  const freshHours = view.config.attention.fresh_hours;
  if (!view.mail.access) return { rows: [], freshHours, ...(view.mail.unavailable ? { unavailable: true as const } : {}) };
  const sourceOf = view.mail.sourceOf;
  const rows = view.mail.stillWaiting.flatMap((a): InboxRow[] => {
    if (!isMessageId(a.thread.messageId)) return [];
    const source = sourceOf ? rowSource(sourceOf[a.thread.connectionId], a.thread.sourceUrl) : null;
    return [{ ...(source ? { source } : {}), messageId: a.thread.messageId, fromName: a.thread.fromName, fromAddress: a.thread.fromAddress, subject: a.thread.subject, receivedAt: a.thread.receivedAt, isRead: a.thread.unreadCount === 0, isImportant: a.thread.isImportant, isStarred: false, hasAttachments: false }];
  });
  return { rows, freshHours };
}

// ---------------------------------------------------------------------------------------------------------- one message

export type MessageMeta = {
  messageId: string;
  fromName: string | null;
  fromAddress: string | null;
  to: string[];
  cc: string[];
  subject: string | null;
  receivedAt: string;
  /** The connected mailbox this message sits in (from Coverage), or null when it could not be told. */
  mailbox: string | null;
  /** Google rows: "Open in Gmail": https://mail.google.com/mail/?authuser=<mailbox>#all/<thread id>; null unless both are usable. Other providers: null. */
  gmailUrl: string | null;
  /** T-260: the row's own connection provider ("google" or "microsoft"), the link that opens the message in its mailbox and its label ("Open in Gmail" / "Open in Outlook"). openMessage always sets them; absent (an older caller) = a Google row, read through `gmailUrl`. */
  provider?: string;
  openUrl?: string | null;
  openLabel?: string;
  /** T-350: what the Reply buttons need, from the same proof row: the provider's thread (null / `m:` = not replyable) and the RAW address strings of To and Cc (untrusted header data, validated by `replyAllRecipients`; never drawn). */
  threadId?: string | null;
  toAddresses?: string[];
  ccAddresses?: string[];
};

export type MessageView =
  | { state: "not_found" }
  | { state: "ok"; meta: MessageMeta; text: string; truncated: boolean }
  | { state: "body_unavailable"; meta: MessageMeta; reason: "reconnect" | "gone" | "error" | "timeout" };

/** The live body read: injected so tests never call Google. Returns the revealed text (the caller never stores it). */
export type ReadBody = (laneId: string, connectionId: string, messageId: string, format?: "html") => Promise<{ text: string; truncated: boolean; contentType?: "text/plain" | "text/html" }>;

export { displayText };

const safe = (v: string | null): string | null => (v === null ? null : displayText(v));

function addresses(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((a: unknown) => {
    if (typeof a !== "object" || a === null) return [];
    const { name, address } = a as { name?: unknown; address?: unknown };
    const addr = typeof address === "string" ? address : null;
    const nm = typeof name === "string" && name.trim() !== "" ? name : null;
    return addr ? [nm ? `${nm} <${addr}>` : addr] : [];
  });
}

/** The `address` strings of a recipients column, as stored (at most 500 entries; a plain string entry counts as its own address). Header data: validated by its users, never trusted. The one reader for the pane and for Reply all. */
export function rawAddresses(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 500).flatMap((a: unknown) => {
    const address = typeof a === "object" && a !== null ? (a as { address?: unknown }).address : typeof a === "string" ? a : undefined;
    return typeof address === "string" && address.length <= 1000 ? [address] : [];
  });
}

/** The mailbox address of a connection, from Coverage (core.briefing_coverage answers only for the caller's own comms view). Null on any failure: the link is then left out, the message still opens. */
async function mailboxOf(client: Db, laneId: string, connectionId: string): Promise<string | null> {
  try {
    const { data, error } = await client.schema("core").rpc("briefing_coverage", { p_lane: laneId });
    if (error) return null;
    return parseCoverageRows(data).find((c) => c.stream === "mail" && c.connectionId === connectionId)?.account || null;
  } catch {
    return null;
  }
}

/** The proved part of an open mail: its metadata and the connection to read the body from. Never holds text. */
export type MessageRef = { meta: MessageMeta; connectionId: string };

/** The body part of an open mail (the same three outcomes as MessageView, without the metadata). */
export type BodyView = { state: "ok"; text: string; truncated: boolean; /** T-361: "text/html" only when the mail was read as HTML (`text` is then the mail's UNCLEANED markup: clean it with lib/mail-html.ts before drawing; never store or log it). */ contentType: "text/plain" | "text/html" } | { state: "body_unavailable"; reason: "reconnect" | "gone" | "error" | "timeout" };

/**
 * Proves visibility under RLS with the user's client and returns the metadata (T-349: split from the body read so the pane can draw the header at once and stream the body). A message the user may not see
 * (other lane, no comms view, AAL1, unknown or malformed id) is null, and no provider is called for it.
 */
export async function openMessageRef(client: Db, laneId: string, messageId: string): Promise<MessageRef | null> {
  if (!isMessageId(messageId)) return null;
  const { data, error } = await client.schema("core").rpc("inbox_message_ref", { p_lane: laneId, p_message_id: messageId });
  if (error) throw new Error("message unavailable");
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || typeof row.connection_id !== "string" || (row.provider !== "google" && row.provider !== "microsoft") || typeof row.received_at !== "string") return null;
  const mailbox = await mailboxOf(client, laneId, row.connection_id);
  const gmailUrl = row.provider === "google" ? gmailThreadUrl(mailbox, str(row.thread_id)) : null;
  const meta: MessageMeta = {
    messageId,
    // Every header text of the pane goes through the same text path as the subject (rule 9): control and bidi characters are removed.
    fromName: safe(str(row.from_name)),
    fromAddress: safe(str(row.from_address)),
    to: addresses(row.to_recipients).map(displayText),
    cc: addresses(row.cc_recipients).map(displayText),
    subject: safe(str(row.subject)),
    receivedAt: new Date(Date.parse(row.received_at)).toISOString(),
    mailbox,
    gmailUrl,
    provider: row.provider,
    // Google keeps the link built from the mailbox and thread id (never the stored URL); Microsoft uses the row's own https link, which the connector checked
    // against the lane's Outlook hosts when it was stored (never built from mailbox content).
    openUrl: row.provider === "google" ? gmailUrl : httpsUrl(row.source_url),
    openLabel: openInText(row.provider, "mail") ?? "",
    threadId: str(row.thread_id),
    toAddresses: rawAddresses(row.to_recipients),
    ccAddresses: rawAddresses(row.cc_recipients),
  };
  return { meta, connectionId: row.connection_id };
}

/** T-360: the longest the pane waits for the provider's body. Far below the route's `maxDuration`, so the page always answers before the platform cuts the function. */
export const BODY_LIMIT_MS = 15_000;
const BODY_TIMED_OUT = Symbol("body timed out");

/** The live body read of a proved message (the text is display-safe: control and bidi characters removed). A failure or a time out is a state, never a thrown error and never logged beyond its kind. */
export async function readMessageBody(laneId: string, ref: MessageRef, readBody: ReadBody, limitMs: number = BODY_LIMIT_MS, format?: "html"): Promise<BodyView> {
  try {
    const body = await withTimeout(format === "html" ? readBody(laneId, ref.connectionId, ref.meta.messageId, "html") : readBody(laneId, ref.connectionId, ref.meta.messageId), limitMs, BODY_TIMED_OUT);
    if (body === BODY_TIMED_OUT) {
      console.error("[inbox] body unavailable", { laneId, kind: "timeout" });
      return { state: "body_unavailable", reason: "timeout" };
    }
    // HTML is cleaned (and made display-safe) by lib/mail-html.ts, not here; plain text loses its control and bidi characters.
    if (format === "html" && body.contentType === "text/html") return { state: "ok", text: body.text, truncated: body.truncated, contentType: "text/html" };
    return { state: "ok", text: displayText(body.text), truncated: body.truncated, contentType: "text/plain" };
  } catch (e) {
    const kind = typeof e === "object" && e !== null && "info" in e ? (e as { info?: { kind?: unknown } }).info?.kind : undefined;
    // Kind only: never the message, never the body.
    console.error("[inbox] body unavailable", { laneId, kind: typeof kind === "string" ? kind : "unknown" });
    return { state: "body_unavailable", reason: kind === "reconnect_required" || kind === "forbidden" ? "reconnect" : kind === "not_found" ? "gone" : "error" };
  }
}

/** Proves visibility, then reads the body live (the two steps above). Not visible: `not_found`, and the provider is never called. */
export async function openMessage(client: Db, laneId: string, messageId: string, readBody: ReadBody): Promise<MessageView> {
  const ref = await openMessageRef(client, laneId, messageId);
  if (!ref) return { state: "not_found" };
  const body = await readMessageBody(laneId, ref, readBody);
  return body.state === "ok" ? { state: "ok", meta: ref.meta, text: body.text, truncated: body.truncated } : { state: "body_unavailable", meta: ref.meta, reason: body.reason };
}

export async function messageFor(g: Pick<Guards, "requireLane">, laneId: string, messageId: string, readBody: ReadBody): Promise<MessageView> {
  const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
  return openMessage(client, laneId, messageId, readBody);
}

/** T-349: the pane's proof and metadata (lane-checked, RLS), without the body. */
export async function messageRefFor(g: Pick<Guards, "requireLane">, laneId: string, messageId: string): Promise<MessageRef | null> {
  const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
  return openMessageRef(client, laneId, messageId);
}

/**
 * T-367: the caller's own mailboxes in one company, read with a lane client the caller already holds (the assistant tools get it from the gate, which ran requireLane). Same Coverage read as the
 * Mail bar (core.briefing_coverage answers only for the caller's own accounts, in this company). Undefined when Coverage could not answer or lists none.
 */
export async function mailboxesOfClient(client: Db, laneId: string): Promise<MailboxTag[] | undefined> {
  return mailboxList(await mailTags(client, laneId));
}
