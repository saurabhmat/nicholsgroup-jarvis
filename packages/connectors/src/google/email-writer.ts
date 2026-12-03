// The approvals-only Gmail write path (T-232): `email.send` and `email.save_draft`. A `ConnectorWriter` that only the
// approvals module may execute (rule 5): proposal -> a human approves the exact payload -> execute once -> verify -> audit.
// Exported only through the connectors write subpath; `api.ts` stays GET-only, the two POSTs live here.
//
// Before anything is sent, in this order: lane and connection brand, provider, the action's lane/connection, the approver,
// the payload hash (constant time), the authoritative connection row (status, `features.gmail_compose`), the lane's
// mailbox list, the target (mailbox = the connection's own mailbox), the payload schema, and `fromMailbox` = the mailbox.
//
// Never twice: the Message-ID is `<portal-{actionId}@{mailbox domain}>` and the message carries `X-Portal-Action-Id`.
// Before the POST the mailbox is searched for that Message-ID (`rfc822msgid:`); a hit skips the send. The POST itself is
// never retried by the HTTP client. If it fails in a way that may have been processed (timeout, 5xx, network), the mailbox
// is searched once more; no hit ends in `OUTCOME_UNKNOWN_MESSAGE` (a human checks the mailbox), never a blind resend.
//
// forward (T-352): after the lookup (an earlier copy ends the call) the writer reads the original LIVE (GET only, this connection's token), refuses before any send when it is gone or too long, composes
// the text in memory (../comms/forward-compose.ts) and sends it like any new message: no In-Reply-To, no References, no threadId. The original's text is never logged, audited, returned or put in an error.
import { timingSafeEqual } from "node:crypto";
import type { LaneId } from "@nichols/core";
import { OUTCOME_UNKNOWN_MESSAGE, VERIFICATION_MISMATCH_MESSAGE } from "../comms/email-write";
import { composeForward, emailTargetKeysOk, FORWARD_MAX_CHARS, forwardNotForwardable, forwardReadFailed, forwardSourceGone, forwardTooLong, formatAddress, type ForwardOriginal } from "../comms/forward-compose";
import { EmailComposeSchema, emailPayloadSchemaVersion, type EmailCompose } from "../comms/schemas";
import { ConnectorError, isConnectorError } from "../contract/errors";
import { assertStatusUsable } from "../contract/guards";
import { assertLaneBound, type LaneBoundConnection } from "../contract/lane-bound";
import type { ExecResult } from "../contract/schemas";
import { computePayloadSha256, type ApprovedActionShape, type ConnectorWriter } from "../contract/writer";
import type { ConnectorResponse, HttpClient } from "../http/client";
import type { ConnectorLogger } from "../log/index";
import type { LaneConfigReader } from "../vault/lane-config";
import { assertMailAccountAllowed, readMailPolicy } from "../mail-policy";
import type { ActionClaimReader } from "../vault/write-policy";
import type { SecretValue } from "../vault/secret";
import type { GoogleApi } from "./api";
import { GMAIL_BASE, GMAIL_RATE_LIMIT } from "./constants";
import { assertGoogleConnection } from "./guard";
import { cleanText, decodeEncodedWords, MAX_SINGLE_HEADER, parseAddressList, parseSubject } from "./headers";
import { createGoogleHttp } from "./http";
import { extractText, type GmailPart } from "./mime";
import { buildRfc822, PORTAL_ACTION_HEADER, portalMessageId, toBase64Url } from "./mime-build";
import type { GoogleTokenManager } from "./token-manager";

export const GOOGLE_EMAIL_ACTIONS = ["email.send", "email.save_draft"] as const;
/** The connection feature set by the connect callback when Google granted `gmail.compose` (T-232). */
export const GMAIL_COMPOSE_FEATURE = "gmail_compose";
export { OUTCOME_UNKNOWN_MESSAGE, VERIFICATION_MISMATCH_MESSAGE };

/** T-193 replaces this with the branded `ApprovedAction`; until then the approver is carried explicitly. */
export type GoogleEmailApprovedAction = ApprovedActionShape & { readonly approved_by: string };

export type GoogleEmailWriterDeps = {
  connections: { load(laneId: LaneId, connectionId: string): Promise<LaneBoundConnection<string>> };
  tokens: GoogleTokenManager;
  /** GET-only API (reads: lookup by Message-ID, the message replied to, read-back). */
  api: GoogleApi;
  laneConfig: Pick<LaneConfigReader, "mailboxes" | "mailDomains">;
  /** The approvals database's check that this action is executing with an open claim (security review H1). */
  claims: Pick<ActionClaimReader, "claimOpen">;
  logger?: ConnectorLogger;
  /** Test hook: waits between the two lookups after an ambiguous failure (Gmail search can lag). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Test hook: the HTTP client for the Gmail host (POSTs). */
  httpFor?: (laneId: LaneId, conn: LaneBoundConnection<string>, baseUrl: string) => HttpClient;
};

export interface GoogleEmailWriter extends ConnectorWriter<GoogleEmailApprovedAction, "google"> {
  /** Reads the message back and compares thread, Message-ID, recipients and subject with the approved payload. Throws `VERIFICATION_MISMATCH_MESSAGE`. */
  verifyWrite(laneId: LaneId, conn: LaneBoundConnection<"google">, action: GoogleEmailApprovedAction, externalId: string): Promise<void>;
  /**
   * Read-only marker lookup for recovery (T-192): the ids of the messages in the mailbox whose Message-ID is this action's
   * deterministic `<portal-{id}@domain>` (at most 5, only the mailbox's own sent or draft copy: an inbound message carrying the Message-ID is ignored). Runs the same checks as `verifyWrite` but not
   * the open-claim check, sends nothing and writes nothing. An empty list does NOT prove nothing was sent (Gmail search can lag).
   */
  findWrite(laneId: LaneId, conn: LaneBoundConnection<"google">, action: GoogleEmailApprovedAction): Promise<string[]>;
}

/** What the reconciler may hold: look up and read back, never `executeWrite`. */
export type GoogleEmailReconciler = Pick<GoogleEmailWriter, "findWrite" | "verifyWrite">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refused = (message: string) => new ConnectorError({ kind: "invalid_input", message });
const PATH_MESSAGES = "/gmail/v1/users/me/messages";
const PATH_MESSAGE = "/gmail/v1/users/me/messages/{id}";
const PATH_SEND = "/gmail/v1/users/me/messages/send";
const PATH_DRAFTS = "/gmail/v1/users/me/drafts";
/** Failures after which the provider certainly did not create the message. */
const DEFINITE_KINDS: ReadonlySet<string> = new Set(["invalid_input", "forbidden", "reconnect_required", "unsupported_op", "lane_mismatch", "rate_limited", "not_found"]);

type MessageRef = { id: string; threadId?: string };
type MetaMessage = { id: string; threadId?: string; labelIds?: string[]; payload?: { headers?: { name: string; value: string }[] } };

function assertPayloadHash(action: GoogleEmailApprovedAction): void {
  let expected: string;
  try {
    expected = computePayloadSha256(action);
  } catch {
    throw refused("The approved action cannot be verified");
  }
  const given = action.payload_sha256;
  if (typeof given !== "string" || !/^[0-9a-f]{64}$/.test(given) || !timingSafeEqual(Buffer.from(given, "utf8"), Buffer.from(expected, "utf8"))) {
    throw refused("The approved action does not match its approval");
  }
}

function header(m: MetaMessage, name: string): string | undefined {
  return m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;
}
/**
 * True when the From header is exactly ONE mailbox whose bare address is `mailbox` (case-insensitive). Uses the quote-,
 * comment- and encoded-word-aware parser of `headers.ts`: `"Last, First" <a@b>`, `=?UTF-8?B?..?= <a@b>` and `a@b (note)` are
 * accepted; `"<a@b>" <evil@x>` is the address in the LAST angle brackets (evil@x), and two addresses are refused.
 */
function fromIsMailbox(value: string | undefined, mailbox: string): boolean {
  const list = parseAddressList(value, 3, MAX_SINGLE_HEADER);
  return list.length === 1 && list[0]?.address === mailbox.toLowerCase();
}
const addressSet = (value: string | undefined): string[] =>
  [...new Set((value ?? "").split(",").map((p) => (/<([^<>]+)>/.exec(p)?.[1] ?? p).trim().toLowerCase()).filter((p) => p !== ""))].sort();

export function createGoogleEmailWriter(deps: GoogleEmailWriterDeps): GoogleEmailWriter {
  const http = (laneId: LaneId, conn: LaneBoundConnection<string>): HttpClient =>
    deps.httpFor
      ? deps.httpFor(laneId, conn, GMAIL_BASE)
      : createGoogleHttp({ baseUrl: GMAIL_BASE, laneId, connectionId: conn.id, rateLimitKey: `${conn.id}:write`, rateLimit: GMAIL_RATE_LIMIT, ...(deps.logger ? { logger: deps.logger } : {}) });

  /** Every check that must pass before Gmail is called; returns the authoritative row and the parsed compose. */
  async function prepare(laneId: LaneId, conn: LaneBoundConnection<"google">, action: GoogleEmailApprovedAction) {
    assertLaneBound(laneId, conn);
    assertGoogleConnection(conn);
    if (action.lane_id !== laneId || action.connection_id !== conn.id) throw new ConnectorError({ kind: "lane_mismatch", message: "The approved action is for another lane or connection" });
    if (!(GOOGLE_EMAIL_ACTIONS as readonly string[]).includes(action.action_type)) throw new ConnectorError({ kind: "unsupported_op", message: "Unsupported Google action" });
    if (typeof action.approved_by !== "string" || !UUID.test(action.approved_by)) throw refused("The approving user is required");
    if (typeof action.id !== "string" || !UUID.test(action.id)) throw refused("The action id is not valid");
    assertPayloadHash(action);
    const row = await deps.connections.load(laneId, conn.id);
    assertGoogleConnection(row);
    if (row.id !== conn.id) throw new ConnectorError({ kind: "lane_mismatch", message: "Connection row does not match" });
    assertStatusUsable(row.status);
    if (row.features[GMAIL_COMPOSE_FEATURE] !== true) throw new ConnectorError({ kind: "forbidden", message: "This connection was not granted permission to send or save drafts" });
    const mailbox = row.external_account_id.toLowerCase();
    // T-247: the account's domain must be allowed for the lane (and listed, when the lane keeps an exact list); only the mailbox's owner
    // sends from it (the approver recorded by the database is the owner: act.approve), checked again here.
    assertMailAccountAllowed(await readMailPolicy(deps.laneConfig, laneId), mailbox);
    if (typeof row.owner_user_id !== "string" || row.owner_user_id !== action.approved_by) throw new ConnectorError({ kind: "forbidden", message: "Only the mailbox's owner can send from it" });
    const target = action.target as Record<string, unknown> | null;
    // The target is exactly {mailbox}, {mailbox, thread_id} or {mailbox, forward_of}; every other key set is refused before any request.
    if (!emailTargetKeysOk(target) || String(target.mailbox).toLowerCase() !== mailbox) throw refused("The approved action targets another mailbox");
    const parsed = EmailComposeSchema.safeParse(action.payload);
    if (!parsed.success) throw refused("The approved email is not valid");
    const compose: EmailCompose = parsed.data;
    if (compose.fromMailbox.toLowerCase() !== mailbox) throw refused("The sender is not this connection's mailbox");
    if ((compose.inReplyTo?.threadId ?? undefined) !== (target.thread_id as string | undefined)) throw refused("The reply thread does not match the target");
    if ((compose.forwardOf?.messageId ?? undefined) !== (target.forward_of as string | undefined)) throw refused("The forwarded message does not match the target");
    // Version 2 exactly when the payload is a forward; a forward is only ever sent (never saved as a draft).
    if (action.payload_schema_version !== emailPayloadSchemaVersion(compose)) throw refused("The approved email has the wrong payload version");
    if (compose.forwardOf && action.action_type !== "email.send") throw refused("A forward can only be sent");
    return { row, compose, mailbox };
  }

  /**
   * The ONE lookup of "is this action's message already in the mailbox", shared by the execute path (pre-send duplicate check
   * and post-failure lookup) and the reconciler's `findWrite`, so they cannot drift (T-192 security M1 and follow-up).
   * Searches only the sending mailbox's own `in:sent` (email.send) or `in:drafts` (email.save_draft): never Inbox, Spam or
   * Trash (no `includeSpamTrash`). A hit counts only when, read back, it carries our Message-ID or X-Portal-Action-Id AND its
   * From is the sending mailbox (bare address, case-insensitive) AND it has the expected SENT / DRAFT label. An inbound or
   * forged message with our Message-ID therefore never blocks a send and never decides an outcome.
   */
  async function findOwnCopies(laneId: LaneId, conn: LaneBoundConnection<string>, action: GoogleEmailApprovedAction, mailbox: string): Promise<string[]> {
    const isSend = action.action_type === "email.send";
    const messageId = portalMessageId(action.id, mailbox);
    const res = await deps.api.get<{ messages?: MessageRef[] }>(laneId, conn, PATH_MESSAGES, undefined, {
      q: `rfc822msgid:${messageId.replace(/^<|>$/g, "")} in:${isSend ? "sent" : "drafts"}`,
      maxResults: 5,
    });
    const own: string[] = [];
    for (const hit of res.data?.messages ?? []) {
      if (!hit || typeof hit.id !== "string" || hit.id === "") continue;
      const m = await readMeta(laneId, conn, hit.id, ["Message-ID", "From", PORTAL_ACTION_HEADER]);
      const mid = header(m, "Message-ID")?.trim().toLowerCase();
      const marker = header(m, PORTAL_ACTION_HEADER)?.trim().toLowerCase();
      const ours = mid === messageId.toLowerCase() || marker === action.id.toLowerCase();
      if (ours && fromIsMailbox(header(m, "From"), mailbox) && (m.labelIds ?? []).includes(isSend ? "SENT" : "DRAFT")) own.push(m.id);
    }
    return own;
  }

  async function readMeta(laneId: LaneId, conn: LaneBoundConnection<string>, id: string, headers: string[]): Promise<MetaMessage> {
    const res = await deps.api.get<MetaMessage>(laneId, conn, PATH_MESSAGE, { id }, { format: "metadata", metadataHeaders: headers });
    if (!res.data || typeof res.data.id !== "string") throw new ConnectorError({ kind: "provider_error", message: "Gmail message is not valid" });
    return res.data;
  }

  /**
   * The original of a forward, read LIVE with this connection's own token through the GET-only API (one `format=full` read: headers and parts). It lives only in the
   * returned value: nothing here logs it, and every error is a fixed text. Gone (404, or in Trash or Spam as the Mail page treats it) is `forward_source_gone`; longer than
   * `FORWARD_MAX_CHARS` is `forward_too_long`; any other read failure is a definite "could not be read" (nothing has been created or sent at this point).
   */
  async function readOriginal(laneId: LaneId, conn: LaneBoundConnection<string>, messageId: string): Promise<ForwardOriginal> {
    let data: unknown;
    try {
      data = (await deps.api.get<unknown>(laneId, conn, PATH_MESSAGE, { id: messageId }, { format: "full" })).data;
    } catch (e) {
      if (isConnectorError(e) && e.info.kind === "not_found") throw forwardSourceGone();
      if (isConnectorError(e) && DEFINITE_KINDS.has(e.info.kind)) throw e; // e.g. reconnect_required: nothing was sent either, and the person is told to reconnect
      throw forwardReadFailed();
    }
    if (typeof data !== "object" || data === null) throw forwardReadFailed();
    const m = data as { labelIds?: unknown; internalDate?: unknown; payload?: unknown };
    if (typeof m.payload !== "object" || m.payload === null) throw forwardReadFailed();
    if (Array.isArray(m.labelIds) && m.labelIds.some((l) => l === "TRASH" || l === "SPAM")) throw forwardSourceGone();
    // A draft is never forwarded (the same fixed refusal as Microsoft): a Gmail draft's message id is expected to change when the draft is edited, but that is not something this code can prove.
    if (Array.isArray(m.labelIds) && m.labelIds.includes("DRAFT")) throw forwardNotForwardable();
    const payload = m.payload as GmailPart;
    const { text, truncated } = extractText(payload, FORWARD_MAX_CHARS);
    if (truncated) throw forwardTooLong();
    const h = (name: string): string | undefined => payload.headers?.find((x) => x.name?.toLowerCase() === name)?.value;
    const from = parseAddressList(h("from"), 1, MAX_SINGLE_HEADER)[0];
    const ms = typeof m.internalDate === "string" && /^\d{1,16}$/.test(m.internalDate) ? Number(m.internalDate) : Date.parse(h("date") ?? "");
    const render = (raw: string | undefined) => parseAddressList(raw).map((a) => formatAddress(a.name, a.address));
    return { from: from ? formatAddress(from.name, from.address) : null, date: Number.isFinite(ms) ? new Date(ms).toISOString() : null, subject: parseSubject(h("subject")), to: render(h("to")), cc: render(h("cc")), text };
  }

  async function post<T>(laneId: LaneId, conn: LaneBoundConnection<string>, path: string, body: unknown): Promise<ConnectorResponse<T>> {
    const client = http(laneId, conn);
    let used: SecretValue | undefined;
    const request = (rejected?: SecretValue) =>
      client.request<T>({
        method: "POST",
        path,
        body,
        retry: false, // never an automatic second send
        auth: {
          scheme: "Bearer",
          secret: async () => {
            used = await deps.tokens.accessToken(laneId, conn, rejected ? { rejected } : undefined);
            return used;
          },
        },
      });
    try {
      return await request();
    } catch (e) {
      // A 401 means the request was not processed: refresh once and try once more.
      if (isConnectorError(e) && e.info.kind === "forbidden" && e.info.http_status === 401 && used) return request(used);
      throw e;
    }
  }

  const executeWrite: GoogleEmailWriter["executeWrite"] = async (laneId, conn, action) => {
    const { row, compose, mailbox } = await prepare(laneId, conn, action);
    // Defence in depth (security review H1): whoever holds this writer, nothing is sent unless the approvals database
    // has this exact action approved (same hash, same approver) and claimed with nothing sent yet.
    if (!(await deps.claims.claimOpen(laneId, action.id, action.payload_sha256, action.approved_by))) {
      throw new ConnectorError({ kind: "forbidden", message: "This action is not approved and claimed for execution" });
    }
    const executed_at = () => new Date((deps.now ?? Date.now)()).toISOString();

    const existing = (await findOwnCopies(laneId, row, action, mailbox))[0];
    if (existing) return { outcome: "already_applied", external_id: existing, executed_at: executed_at(), provider_tid: null } satisfies ExecResult;

    let reply: { messageId: string; references: string } | undefined;
    if (compose.inReplyTo) {
      const parent = await readMeta(laneId, row, compose.inReplyTo.messageId, ["Message-ID", "References"]);
      const parentId = header(parent, "Message-ID");
      if (parent.threadId !== compose.inReplyTo.threadId || !parentId || /[\r\n]/.test(parentId)) throw refused("The message being replied to is not in the approved thread");
      const refs = (header(parent, "References") ?? "").replace(/\s+/g, " ").trim();
      reply = { messageId: parentId.trim(), references: `${refs} ${parentId.trim()}`.trim() };
    }
    // A forward: read the original now (after the lookup above, so an already-sent forward is still found when its original is gone later), refuse before any send when it is
    // gone or too long, and compose the text in memory. No `In-Reply-To`, no `References`, no thread: a forward starts its own thread.
    const bodyText = compose.forwardOf ? composeForward(compose.bodyText, await readOriginal(laneId, row, compose.forwardOf.messageId)) : compose.bodyText;
    const raw = toBase64Url(
      buildRfc822({ actionId: action.id, from: mailbox, to: compose.to, cc: compose.cc, bcc: compose.bcc, subject: compose.subject, bodyText, ...(reply ? { reply } : {}) }),
    );
    const threadId = compose.inReplyTo?.threadId;
    try {
      const res =
        action.action_type === "email.send"
          ? await post<{ id?: string }>(laneId, row, PATH_SEND, { raw, ...(threadId ? { threadId } : {}) })
          : await post<{ id?: string; message?: { id?: string } }>(laneId, row, PATH_DRAFTS, { message: { raw, ...(threadId ? { threadId } : {}) } });
      const data = res.data as { id?: string; message?: { id?: string } };
      const id = action.action_type === "email.send" ? data?.id : data?.message?.id;
      if (typeof id !== "string" || id === "") throw new ConnectorError({ kind: "provider_error", message: OUTCOME_UNKNOWN_MESSAGE });
      return { outcome: "accepted", external_id: id, executed_at: executed_at(), provider_tid: res.providerTid };
    } catch (e) {
      if (isConnectorError(e) && DEFINITE_KINDS.has(e.info.kind) && e.info.message !== OUTCOME_UNKNOWN_MESSAGE) throw e;
      // The provider may have processed it: look for the deterministic Message-ID (twice: Gmail search can lag), and
      // never send again.
      let found = (await findOwnCopies(laneId, row, action, mailbox).catch(() => []))[0];
      if (!found) {
        await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(2000);
        found = (await findOwnCopies(laneId, row, action, mailbox).catch(() => []))[0];
      }
      if (found) return { outcome: "already_applied", external_id: found, executed_at: executed_at(), provider_tid: null };
      throw new ConnectorError({ kind: "provider_error", message: OUTCOME_UNKNOWN_MESSAGE });
    }
  };

  return {
    provider: "google",
    actionTypes: GOOGLE_EMAIL_ACTIONS,
    executeWrite,
    async findWrite(laneId, conn, action) {
      const { row, mailbox } = await prepare(laneId, conn, action);
      return findOwnCopies(laneId, row, action, mailbox);
    },
    async verifyWrite(laneId, conn, action, externalId) {
      const { row, compose, mailbox } = await prepare(laneId, conn, action);
      const mismatch = () => new ConnectorError({ kind: "provider_error", message: VERIFICATION_MISMATCH_MESSAGE });
      const m = await readMeta(laneId, row, externalId, ["Message-ID", "To", "Cc", "Subject", PORTAL_ACTION_HEADER]);
      const expectedLabel = action.action_type === "email.send" ? "SENT" : "DRAFT";
      const mid = header(m, "Message-ID")?.trim().toLowerCase();
      const marker = header(m, PORTAL_ACTION_HEADER)?.trim().toLowerCase();
      if (mid !== portalMessageId(action.id, mailbox) && marker !== action.id.toLowerCase()) throw mismatch();
      if (!(m.labelIds ?? []).includes(expectedLabel)) throw mismatch();
      if (compose.inReplyTo && m.threadId !== compose.inReplyTo.threadId) throw mismatch(); // a forward has no thread check
      const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
      if (!same(addressSet(header(m, "To")), [...compose.to].sort())) throw mismatch();
      if (!same(addressSet(header(m, "Cc")), [...compose.cc].sort())) throw mismatch();
      if (cleanText(decodeEncodedWords(header(m, "Subject") ?? "")) !== cleanText(compose.subject)) throw mismatch();
    },
  };
}
