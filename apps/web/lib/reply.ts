// Reply from the dashboard (T-234 part 3), server side. Three things, all for the OWNER, all through the user's own lane client
// and the approvals module (rule 5: nothing here writes to Gmail; "Send" is propose/edit + the approvals route's approve):
//   replyContext  read-only: what the drawer shows. The thread, the sending mailbox, the subject and the default recipient are
//                 re-derived here from mail METADATA (core.inbox_message_ref under RLS) on every call; the client supplies a
//                 message id and nothing else. A pending email.send for that message (the T-231d draft, or an earlier save) is
//                 loaded; the thread text is read live, truncated, plain, untrusted, never stored (rules 6 and 9).
//   draftReply    the on-demand AI draft, only when no proposal exists: lane policy gate ("email" category), rate limit, the
//                 one thread read live and wrapped as untrusted data, the same checks as the briefing's drafts (grounding,
//                 foreign links and addresses, masking). The draft is returned, never stored (D-19).
//   saveReply     create or update the email.send proposal with exactly the edited To, Cc and Body. The subject is "Re: ..." from
//                 metadata and never changes; the client's thread, subject and mailbox are never read.
// Errors are fixed codes; never row text, provider text or a prompt.
import { wrapUntrusted, UNTRUSTED_DATA_RULE, type LLMProvider } from "@nichols/ai";
import {
  ApprovalsError,
  toApprovalsError,
  capabilityOf,
  editEmailProposal,
  rejectAction,
  getApproval,
  listApprovals,
  proposeEmailAction,
  type ActionRow,
  type ApprovalsPublicDeps,
  type CapabilityFacts,
  type UserCtx,
} from "@nichols/approvals/server";
import { checkContent, domainOf, extractJson, isNoReplyAddress, maskContent, maskFigures, type BriefRef } from "@nichols/briefing/domain";
import type { LaneClient } from "@nichols/core/lane-router";
import { z } from "zod";
import { displayText, isMessageId, rawAddresses } from "./inbox";
import { derivesFromMail, normalizeLists } from "./recipients";
import { reSubject } from "./briefing-run";
import { REPLY_ALL_NOBODY, REPLY_ALL_TOO_MANY, REPLY_MESSAGES, type ReplyErrorCode } from "./reply-messages";

export { REPLY_ERROR_CODES, REPLY_MESSAGES, type ReplyErrorCode } from "./reply-messages";

export class ReplyError extends Error {
  override readonly name = "ReplyError";
  readonly code: ReplyErrorCode;
  /** rate_limited only: whole seconds until the next draft is allowed. */
  readonly retryAfterS: number | null;
  constructor(code: ReplyErrorCode, retryAfterS: number | null = null) {
    super(REPLY_MESSAGES[code]);
    this.code = code;
    this.retryAfterS = retryAfterS;
  }
}

type Db = Pick<LaneClient, "schema">;

export type ReplyDeps = {
  /** The one message's text, live, through the caller's own guarded reader (the same one the thread view uses). */
  /** `expectedOwnerId`: the signed-in user; the connection must be theirs (T-247 defence in depth). */
  readBody: (laneId: string, connectionId: string, messageId: string, expectedOwnerId?: string) => Promise<{ text: string; truncated: boolean }>;
  /** The AI provider (the mock in tests). */
  llm: () => { configured: true; provider: LLMProvider } | { configured: false };
  /** At most one draft per thread per user per minute. `wait` = whole seconds until a draft is allowed (0 = now); `take` uses the slot (called only after a successful draft). */
  limiter: { wait: (key: string) => number; take: (key: string) => boolean };
  now: () => number;
};

// ---------------------------------------------------------------------------------------------------------- limiter

/** In-memory, per process: at most `max` takes per key in `windowMs`. (Per instance on serverless: a second instance has its own count; the model call is also bounded by the provider's own limits. Logged in docs/plan-review.md.) */
export function createLimiter(opts: { windowMs: number; max: number; now?: () => number }): { wait: (key: string) => number; take: (key: string) => boolean } {
  const hits = new Map<string, number[]>();
  const now = opts.now ?? Date.now;
  const recentOf = (key: string, t: number) => (hits.get(key) ?? []).filter((x) => t - x < opts.windowMs);
  return {
    // Seconds until the next take is allowed (0 = allowed now). Does not use a slot.
    wait(key) {
      const t = now();
      const recent = recentOf(key, t);
      if (recent.length < opts.max) return 0;
      const oldest = Math.min(...recent);
      return Math.max(1, Math.ceil((oldest + opts.windowMs - t) / 1000));
    },
    take(key) {
      const t = now();
      const recent = recentOf(key, t);
      if (recent.length >= opts.max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      // Bound the map: drop keys with nothing recent.
      if (hits.size > 2000) for (const [k, v] of hits) if (v.every((x) => t - x >= opts.windowMs)) hits.delete(k);
      return true;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------- metadata

export type MessageRef = {
  messageId: string;
  /** The provider of the message's OWN connection (never the lane's): decides which writer the proposal is prepared for (T-262). */
  provider: "google" | "microsoft";
  connectionId: string;
  threadId: string;
  fromName: string | null;
  fromAddress: string | null;
  subject: string | null;
  receivedAt: string;
  /** T-350: the raw addresses of the mail's To and Cc METADATA (untrusted header data; never the body). Reply all validates them (`replyAllRecipients`). Absent = none known. */
  to?: readonly string[];
  cc?: readonly string[];
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/**
 * The message's metadata under RLS (the user's own client): a message the user may not see, in another lane, or malformed is
 * `not_found`. Only Gmail and Outlook messages that belong to a real thread (a Gmail thread, an Outlook conversation) can be replied to; the Microsoft case is
 * further gated by `assertReplyAllowed` (the connection must hold the write permissions and the lane must allow an email write).
 */
export async function loadMessageRef(ctx: UserCtx, messageId: string): Promise<MessageRef> {
  const ref = await readRef(ctx, messageId);
  if (!ref.threadId || ref.threadId.startsWith("m:")) throw new ReplyError("not_replyable");
  // T-249: a no-reply / system sender ("no-reply@accounts.google.com") takes no replies: no drawer context, no AI draft, no save.
  if (isNoReplyAddress(ref.fromAddress)) throw new ReplyError("no_reply_sender");
  return { ...ref, threadId: ref.threadId };
}

/** T-354: a mail's metadata as a forward needs it: no thread is needed (a mail without one can be forwarded) and a no-reply sender is fine (you may forward a notification). Same proof under RLS as `loadMessageRef`. */
export type ForwardRef = Omit<MessageRef, "threadId"> & { threadId: string | null };

export async function loadForwardRef(ctx: UserCtx, messageId: string): Promise<ForwardRef> {
  return readRef(ctx, messageId);
}

/** The one proof of a message for every reply and forward action: `core.inbox_message_ref` under the person's own lane client (RLS: this lane, a mailbox that is theirs). Anything else is `not_found`. */
async function readRef(ctx: UserCtx, messageId: string): Promise<ForwardRef> {
  if (!isMessageId(messageId)) throw new ApprovalsError("not_found");
  const { data, error } = await ctx.rpc("inbox_message_ref", { p_lane: ctx.laneId, p_message_id: messageId });
  if (error) throw new ApprovalsError("unavailable");
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || typeof row.connection_id !== "string" || (row.provider !== "google" && row.provider !== "microsoft")) throw new ApprovalsError("not_found");
  return {
    messageId,
    provider: row.provider,
    connectionId: row.connection_id,
    threadId: str(row.thread_id),
    fromName: str(row.from_name),
    fromAddress: str(row.from_address),
    subject: str(row.subject),
    receivedAt: typeof row.received_at === "string" ? row.received_at : "",
    to: rawAddresses(row.to_recipients),
    cc: rawAddresses(row.cc_recipients),
  };
}

/**
 * T-262: Reply for a Microsoft row only where its connection holds `graph_mail_write` and the lane policy allows an email write; anything else is `not_found`
 * (fail closed, as before T-262). Google rows keep today's behaviour exactly (the drawer shows the capability message when sending is not enabled).
 */
export async function assertReplyAllowed(approvals: ApprovalsPublicDeps, laneId: UserCtx["laneId"], ref: Pick<MessageRef, "provider" | "connectionId">): Promise<CapabilityFacts> {
  const facts = await approvals.readFacts(laneId, ref.connectionId);
  if (ref.provider === "microsoft" && !(facts.mailbox !== null && facts.provider === "microsoft" && facts.composeGranted && facts.writeActionsAllowed.some((a) => a === "email_send" || a === "email_draft"))) {
    throw new ApprovalsError("not_found");
  }
  return facts;
}

/** "Re: <subject>" from metadata: one line, at most 998 characters (the proposal's own limit). */
export const replySubject = (subject: string | null): string => reSubject(subject === null ? null : displayText(subject)).slice(0, 990);

/**
 * T-354: "Fwd: <subject>" from metadata, fixed (the client never sends a subject): every line break, tab and other control becomes a space, display-spoofing characters are removed, one line, at most 990 characters.
 * An original that already starts with "Fwd:" or "Fw:" is not prefixed twice.
 */
export const fwdSubject = (subject: string | null): string => {
  const one = displayText((subject ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")).replace(/ {2,}/g, " ").trim();
  return (/^fwd?:/i.test(one) ? one : `Fwd: ${one}`.trim()).slice(0, 990);
};

export type ReplyPolicy = { aiEmail: boolean; storesDrafts: boolean };

/** lane_policies under RLS. Unreadable -> nothing allowed (fail closed). */
export async function readReplyPolicy(db: Db, laneId: string): Promise<ReplyPolicy> {
  try {
    const r = await db.schema("core").from("lane_policies").select("llm_allowed_categories, store_outbound_drafts").eq("lane_id", laneId).maybeSingle();
    if (r.error || !r.data) return { aiEmail: false, storesDrafts: false };
    const d = r.data as { llm_allowed_categories?: unknown; store_outbound_drafts?: unknown };
    return { aiEmail: Array.isArray(d.llm_allowed_categories) && d.llm_allowed_categories.includes("email"), storesDrafts: d.store_outbound_drafts === true };
  } catch {
    return { aiEmail: false, storesDrafts: false };
  }
}

const addressOf = (v: string | null): string | null => (v && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(v) ? v.toLowerCase() : null);

// ---------------------------------------------------------------------------------------------------------- recipients (T-350)

/** The route's address rule, in ONE place (the approvals route imports it): a plain address, at most 320 characters. */
export const addressSchema = z.email().max(320);
export type ReplyMode = "reply" | "reply_all";
/** T-354: the composer's three modes. `propose_reply` takes the first two only; Forward has its own action. */
export type ComposeMode = ReplyMode | "forward";
export const REPLY_ALL_MAX = 50;
/** Reply and Reply all take up to 100 addresses per list (the payload schema's own limit). */
export const MAX_PER_LIST = 100;

/** One address from header data: a name part is dropped ("Name <a@b>" gives a@b), lower-cased, and it must pass the route's address rule. Anything else is null. */
export function bareAddress(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const angle = /<([^<>]*)>\s*$/.exec(v);
  const raw = (angle ? (angle[1] ?? "") : v).trim().toLowerCase();
  if (raw === "" || raw.length > 320) return null;
  return addressSchema.safeParse(raw).success ? raw : null;
}

export type ReplyAllResult = { offered: true; to: string[]; cc: string[] } | { offered: false; reason: string };

/**
 * 3.4.1, from mail METADATA only (never the body): To = the sender then the original To; Cc = the original Cc. Each address is reduced to its bare, lower-case, valid form (invalid ones are dropped); the sending
 * mailbox and no-reply addresses are removed (colleagues stay); duplicates are removed and an address in To leaves Cc. More than 50 addresses in all: not offered. Bcc is never filled in (there is none here).
 * A mail the person sent (the sender is the sending mailbox) therefore keeps the original To list. With nobody left in To the mail has no one to reply to: not offered.
 */
export function replyAllRecipients(ref: Pick<MessageRef, "fromAddress" | "to" | "cc">, sendingMailbox: string | null): ReplyAllResult {
  const own = sendingMailbox === null ? null : sendingMailbox.toLowerCase();
  const seen = new Set<string>();
  const take = (list: readonly (string | null)[]): string[] => {
    const out: string[] = [];
    for (const a of list) {
      if (a === null || a === own || isNoReplyAddress(a) || seen.has(a)) continue;
      seen.add(a);
      out.push(a);
    }
    return out;
  };
  const to = take([bareAddress(ref.fromAddress), ...(ref.to ?? []).map(bareAddress)]);
  const cc = take((ref.cc ?? []).map(bareAddress)); // an address already in To is in `seen`: it leaves Cc
  if (to.length + cc.length > REPLY_ALL_MAX) return { offered: false, reason: REPLY_ALL_TOO_MANY };
  if (to.length === 0) return { offered: false, reason: REPLY_ALL_NOBODY };
  return { offered: true, to, cc };
}

/**
 * The server's own check of the lists the client submits (never trusting the client): each address passes the route's rule and is lower-cased, duplicates are removed (an address in To leaves Cc), at most 100 per list,
 * at least one in To, and the sending mailbox is not a recipient. Anything else is `invalid`.
 */
export function checkRecipients(input: { to: readonly string[]; cc: readonly string[] }, sendingMailbox: string | null): { to: string[]; cc: string[] } {
  const own = sendingMailbox === null ? null : sendingMailbox.toLowerCase();
  for (const list of [input.to, input.cc]) {
    if (list.length > MAX_PER_LIST) throw new ApprovalsError("invalid");
    for (const raw of list) {
      if (typeof raw !== "string" || !addressSchema.safeParse(raw).success || raw.toLowerCase() === own) throw new ApprovalsError("invalid");
    }
  }
  // The same normalisation as the composer's chips (lib/recipients.ts): lower-case, no duplicates, an address in To is not in Cc.
  const lists = normalizeLists(input);
  if (lists.to.length === 0) throw new ApprovalsError("invalid");
  return lists;
}

/** Default recipient: the sender, unless that is one of the lane's own mailboxes (then empty: the owner types it). */
export function defaultRecipients(ref: MessageRef, ownMailboxes: readonly string[]): string[] {
  const from = addressOf(ref.fromAddress);
  if (!from) return [];
  return ownMailboxes.map((m) => m.toLowerCase()).includes(from) ? [] : [from];
}

// ---------------------------------------------------------------------------------------------------------- reply state

export type ReplyState = {
  /** The newest pending (proposed, unexpired) email.send / save_draft for THIS message: the T-231d draft or an earlier save. */
  pendingId: string | null;
  /** Another action in this THREAD is approved or executing, or failed with an unknown outcome in the last 24 h: check Sent first (T-192). */
  blocked: boolean;
  /** When the newest verified email.send to this thread went out, if any. */
  alreadySentAt: string | null;
};

/**
 * One database call under the owner's own RLS (core.act_reply_state): no row limit, per thread. A failure is `unavailable`
 * (never "no state": a guess would allow a blind second send).
 */
export async function loadReplyState(ctx: UserCtx, ref: MessageRef): Promise<ReplyState> {
  const { data, error } = await ctx.rpc("act_reply_state", { p_lane: ctx.laneId, p_connection: ref.connectionId, p_thread_id: ref.threadId, p_message_id: ref.messageId });
  if (error) throw toApprovalsError(error);
  const r = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!r || typeof r.blocked !== "boolean") throw new ApprovalsError("unavailable");
  return {
    pendingId: typeof r.pending_id === "string" ? r.pending_id : null,
    blocked: r.blocked,
    alreadySentAt: typeof r.already_sent_at === "string" ? r.already_sent_at : null,
  };
}

/** The pending proposal row, or null when it is no longer pending / has no readable body (then the drawer starts a new one). */
async function loadPending(ctx: UserCtx, state: ReplyState, now: number): Promise<ActionRow | null> {
  if (!state.pendingId) return null;
  try {
    const r = await getApproval(ctx, state.pendingId);
    return r.status === "proposed" && Date.parse(r.expiresAt) > now && r.payloadPurgedAt === null && typeof r.payload.bodyText === "string" ? r : null;
  } catch (e) {
    if (e instanceof ApprovalsError && e.code === "not_found") return null;
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------- context

export const PREVIEW_CHARS = 2000;

export type ReplyContext = {
  messageId: string;
  /** T-350: the mode the defaults are for. */
  mode: ComposeMode;
  /** T-350: whether Reply all is offered for this mail (3.4.1), and why not. */
  replyAll: { offered: boolean; reason?: string };
  /** The signed-in user's id (from the server session): part of the local draft's key only, never trusted for access. */
  userId: string;
  /** "Sends as": the connection's mailbox. */
  mailbox: string;
  /** The fixed subject. */
  subject: string;
  /** Plain-text sender line for "Replying to". */
  replyingTo: string;
  /** When the message replied to arrived (metadata, an ISO instant; the drawer shows it in Eastern time). Null when unknown. */
  receivedAt: string | null;
  defaults: { to: string[]; cc: string[] };
  /** T-350 review: the plain Reply defaults whatever the mode (the composer compares a pending draft's lists with them). Addresses only, computed on the server. */
  replyDefaults: { to: string[]; cc: string[] };
  /** T-350 review: the pending proposal for this mail is not an `email.send` (a saved draft): the Mail composer cannot send it from here. */
  otherDraft: boolean;
  /** Domains of the lane's mailboxes: a recipient outside them is flagged "Outside your company". */
  internalDomains: string[];
  proposal: null | {
    id: string;
    hash: string;
    expiresAt: string;
    to: string[];
    cc: string[];
    bcc: string[];
    bodyText: string;
    origin: "briefing" | "owner";
    derivedFromRetrieved: boolean;
    rationale: string | null;
  };
  /** Can this mailbox send now (the T-232 capability); the message is the exact NOT_ENABLED / NOT_LIVE text. */
  send: { enabled: boolean; message: string | null; settingsHref: string | null };
  storesDrafts: boolean;
  aiAllowed: boolean;
  /** An earlier send may have gone out: Send and Save are off until the owner has checked the Sent folder. */
  blocked: boolean;
  /** A reply to this conversation was already sent (verified): sending another needs an explicit second click. */
  alreadySent: { at: string } | null;
  /** The start of the message replied to: plain text, untrusted, not stored. Null when it could not be read. */
  preview: { text: string; truncated: boolean } | null;
};

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export async function replyContext(ctx: UserCtx, db: Db, approvals: ApprovalsPublicDeps, deps: ReplyDeps, messageId: string, mode: ComposeMode = "reply", opts: { preview?: boolean } = {}): Promise<ReplyContext> {
  if (mode === "forward") return forwardContext(ctx, db, approvals, deps, messageId);
  const ref = await loadMessageRef(ctx, messageId);
  const facts = await assertReplyAllowed(approvals, ctx.laneId, ref); // first: a refused Microsoft row reads nothing else
  const [policy, state, own] = await Promise.all([
    readReplyPolicy(db, ctx.laneId),
    loadReplyState(ctx, ref),
    approvals.laneMailboxes(ctx.laneId).catch(() => [] as string[]),
  ]);
  if (facts.mailbox === null) throw new ApprovalsError("not_found");
  const proposal = await loadPending(ctx, state, deps.now());
  const blocked = state.blocked;
  const cap = capabilityOf(ctx.laneId, facts, "email.send");
  const all = replyAllRecipients(ref, facts.mailbox);
  const replyDefaults = { to: defaultRecipients(ref, own), cc: [] as string[] };
  const defaults = mode === "reply_all" ? (all.offered ? { to: all.to, cc: all.cc } : { to: [], cc: [] }) : replyDefaults;
  let preview: ReplyContext["preview"] = null;
  // The Mail composer asks for no preview (`preview: false`): the mail's body is read by the pane alone (rule 6: no extra read of other people's text). Home's drawer reads it as before.
  if (opts.preview !== false) {
    try {
      const b = await deps.readBody(ctx.laneId, ref.connectionId, ref.messageId, ctx.userId);
      const text = displayText(b.text);
      preview = { text: text.slice(0, PREVIEW_CHARS), truncated: b.truncated || text.length > PREVIEW_CHARS };
    } catch {
      preview = null; // the drawer still works without it
    }
  }
  return {
    messageId: ref.messageId,
    mode,
    replyAll: all.offered ? { offered: true } : { offered: false, reason: all.reason },
    userId: ctx.userId,
    mailbox: facts.mailbox,
    subject: proposal && typeof proposal.payload.subject === "string" ? proposal.payload.subject : replySubject(ref.subject),
    replyingTo: displayText(ref.fromName && ref.fromAddress ? `${ref.fromName} <${ref.fromAddress}>` : (ref.fromAddress ?? ref.fromName ?? "Unknown sender")),
    receivedAt: ref.receivedAt !== "" ? ref.receivedAt : null,
    defaults,
    replyDefaults,
    otherDraft: proposal !== null && proposal.actionType !== "email.send",
    internalDomains: [...new Set([...own, facts.mailbox].map((m) => domainOf(m)).filter((d) => d !== ""))],
    proposal: proposal
      ? {
          id: proposal.id,
          hash: proposal.payloadSha256,
          expiresAt: proposal.expiresAt,
          to: strs(proposal.payload.to),
          cc: strs(proposal.payload.cc),
          bcc: strs(proposal.payload.bcc),
          bodyText: String(proposal.payload.bodyText),
          origin: proposal.proposerKind === "job" ? "briefing" : "owner",
          derivedFromRetrieved: proposal.derivedFromRetrieved,
          rationale: proposal.rationale,
        }
      : null,
    send: { enabled: cap.enabled, message: cap.message, settingsHref: cap.settingsHref },
    storesDrafts: policy.storesDrafts,
    aiAllowed: policy.aiEmail,
    blocked,
    alreadySent: state.alreadySentAt ? { at: state.alreadySentAt } : null,
    preview,
  };
}

// ---------------------------------------------------------------------------------------------------------- forward (T-354)

const forwardedId = (r: ActionRow): string | null => {
  const f = r.payload.forwardOf;
  return typeof f === "object" && f !== null && typeof (f as { messageId?: unknown }).messageId === "string" ? (f as { messageId: string }).messageId : null;
};

/**
 * The person's own pending forward of this message on this mailbox's connection, or null (not proposed any more, expired, purged, or a row of another message or connection). A forward has no thread, so `act_reply_state` does not
 * apply: the person's own rows come from `act_list` (RLS: only the signed-in owner's; pending rows are listed first). A pending row that is not an `email.send` is returned too: the caller refuses to send it (`save_draft_pending`).
 */
async function loadPendingForward(ctx: UserCtx, approvals: ApprovalsPublicDeps, ref: Pick<ForwardRef, "messageId" | "connectionId">, now: number): Promise<ActionRow | null> {
  const rows = await listApprovals(approvals, ctx, 100);
  return rows.find((r) => r.status === "proposed" && r.connectionId === ref.connectionId && forwardedId(r) === ref.messageId && Date.parse(r.expiresAt) > now && r.payloadPurgedAt === null && typeof r.payload.bodyText === "string") ?? null;
}

/**
 * Forward's context (spec 3.4.3): what the composer shows, from METADATA only (rule 6: the original's text is neither read nor returned; the composer's line names the sender and date). Nothing is filled in (To and Cc are empty),
 * the subject is fixed ("Fwd: ..."), the sending mailbox is the connection of the mail. Forward needs no thread and accepts a no-reply sender. The gates are the ones Reply has (a Microsoft write grant, the lane policy).
 */
export async function forwardContext(ctx: UserCtx, db: Db, approvals: ApprovalsPublicDeps, deps: Pick<ReplyDeps, "now">, messageId: string): Promise<ReplyContext> {
  const ref = await loadForwardRef(ctx, messageId);
  const facts = await assertReplyAllowed(approvals, ctx.laneId, ref);
  if (facts.mailbox === null) throw new ApprovalsError("not_found");
  const [policy, own, pending] = await Promise.all([
    readReplyPolicy(db, ctx.laneId),
    approvals.laneMailboxes(ctx.laneId).catch(() => [] as string[]),
    loadPendingForward(ctx, approvals, ref, deps.now()),
  ]);
  const cap = capabilityOf(ctx.laneId, facts, "email.send");
  const proposal = pending !== null && pending.actionType === "email.send" ? pending : null;
  return {
    messageId: ref.messageId,
    mode: "forward",
    replyAll: { offered: false },
    userId: ctx.userId,
    mailbox: facts.mailbox,
    subject: proposal && typeof proposal.payload.subject === "string" ? proposal.payload.subject : fwdSubject(ref.subject),
    replyingTo: displayText(ref.fromName && ref.fromAddress ? `${ref.fromName} <${ref.fromAddress}>` : (ref.fromAddress ?? ref.fromName ?? "Unknown sender")),
    receivedAt: ref.receivedAt !== "" ? ref.receivedAt : null,
    defaults: { to: [], cc: [] },
    replyDefaults: { to: [], cc: [] },
    otherDraft: pending !== null && pending.actionType !== "email.send",
    internalDomains: [...new Set([...own, facts.mailbox].map((m) => domainOf(m)).filter((d) => d !== ""))],
    proposal: proposal
      ? {
          id: proposal.id,
          hash: proposal.payloadSha256,
          expiresAt: proposal.expiresAt,
          to: strs(proposal.payload.to),
          cc: strs(proposal.payload.cc),
          bcc: strs(proposal.payload.bcc),
          bodyText: String(proposal.payload.bodyText),
          origin: proposal.proposerKind === "job" ? "briefing" : "owner",
          derivedFromRetrieved: proposal.derivedFromRetrieved,
          rationale: proposal.rationale,
        }
      : null,
    send: { enabled: cap.enabled, message: cap.message, settingsHref: cap.settingsHref },
    storesDrafts: policy.storesDrafts,
    aiAllowed: false, // Forward has no AI draft
    blocked: false, // the "check Sent first" rule is per thread; a forward has none (the writer looks for an earlier copy before any send)
    alreadySent: null,
    preview: null,
  };
}

export type ForwardInput = { messageId: string; to: readonly string[]; cc: readonly string[]; bodyText: string; /** As `SaveInput.baseHash`: the hash of the pending forward the composer LOADED (null: none). Another current pending forward is `changed`. */ baseHash?: string | null };

/**
 * Creates the owner's forward proposal for this message, or edits the pending one (supersede when the content changed, the same id when it did not). The server builds everything but the person's words and recipients: the sending mailbox
 * (the mail's own connection), the fixed subject, and `forwardOf.messageId` (the proven message of THIS route's lane and THIS person's mailbox; the client names no mail but the one it asks about). Stores nothing of the original (rule 6).
 * Two simultaneous proposals: the database refuses the second (`forward_already_pending`) and the pending one is found again, so there is never a second forward.
 */
export async function saveForward(ctx: UserCtx, db: Db, approvals: ApprovalsPublicDeps, deps: Pick<ReplyDeps, "now">, input: ForwardInput): Promise<{ id: string; hash: string; unchanged: boolean }> {
  const ref = await loadForwardRef(ctx, input.messageId);
  const facts = await assertReplyAllowed(approvals, ctx.laneId, ref);
  const lists = checkRecipients(input, facts.mailbox);
  const policy = await readReplyPolicy(db, ctx.laneId);
  if (!policy.storesDrafts) throw new ApprovalsError("drafts_not_allowed");
  const edit = (id: string) => editEmailProposal(approvals, ctx, id, { to: lists.to, cc: lists.cc, bodyText: input.bodyText }); // subject, forwardOf and bcc stay as stored
  const pending = await loadPendingForward(ctx, approvals, ref, deps.now());
  // A pending row that is not an email.send is never edited or sent from here.
  if (pending && pending.actionType !== "email.send") throw new ReplyError("save_draft_pending");
  // The composer approves only what it showed: a pending forward that appeared, changed or went away since it loaded is `changed`; nothing is edited or proposed.
  if (input.baseHash !== undefined && (pending?.payloadSha256 ?? null) !== input.baseHash) throw new ReplyError("changed");
  if (pending) return edit(pending.id);
  try {
    const r = await proposeEmailAction(approvals, ctx.laneId, {
      actionType: "email.send",
      connectionId: ref.connectionId,
      compose: { to: lists.to, cc: lists.cc, bcc: [], subject: fwdSubject(ref.subject), bodyText: input.bodyText, forwardOf: { messageId: ref.messageId } },
      sourceRefs: [{ kind: "message", id: ref.messageId }],
      proposerKind: "user",
      proposerUserId: ctx.userId,
      derivedFromRetrieved: false, // the recipients are typed by the person; nothing comes from the mail
    });
    return { id: r.id, hash: r.hash, unchanged: false };
  } catch (e) {
    // The database's `act: forward_already_pending` (a second tab or a double click won the race). Any other failure, a real outage included, is reported as it is.
    if (!(e instanceof ApprovalsError) || e.code !== "forward_already_pending") throw e;
    const winner = await loadPendingForward(ctx, approvals, ref, deps.now());
    // Not in the first 100 rows (expired rows still marked `proposed` can fill them when the sweep failed): the person is sent to the Approvals page (409, fixed text), never a 503.
    if (!winner) throw e;
    if (input.baseHash !== undefined) throw new ReplyError("changed"); // the composer never showed that forward
    if (winner.actionType !== "email.send") throw new ReplyError("save_draft_pending");
    return edit(winner.id);
  }
}

// ---------------------------------------------------------------------------------------------------------- save (propose or edit)

export type SaveInput = { messageId: string; to: readonly string[]; cc: readonly string[]; bodyText: string; confirmResend?: boolean; /** T-350 review: the hash of the pending proposal the composer LOADED (null: it loaded none). When the field is present and the current pending proposal's hash is not that base, nothing is edited or proposed (`changed`). Absent (Home's drawer): as before. */ baseHash?: string | null; /** T-350: only decides what `derivedFromRetrieved` is compared with (and whether Reply all is offered); nothing else is taken from it. */ mode?: ReplyMode };

/**
 * Creates the owner's email.send proposal for this message, or edits the pending one (supersede when the content changed, the
 * same id when it did not). Returns the id and the hash of exactly what was saved: approve with that hash.
 * Refused: while an earlier action in the thread may have gone out (`check_sent_first`), and when a reply to the thread was
 * already sent unless the owner confirmed (`already_replied`). Two simultaneous proposals: the database refuses the second
 * (`reply_already_pending`) and this edits the one that won.
 */
export async function saveReply(ctx: UserCtx, db: Db, approvals: ApprovalsPublicDeps, deps: Pick<ReplyDeps, "now">, input: SaveInput): Promise<{ id: string; hash: string; unchanged: boolean }> {
  const ref = await loadMessageRef(ctx, input.messageId);
  const facts = await assertReplyAllowed(approvals, ctx.laneId, ref);
  const mode = input.mode ?? "reply";
  // T-350: the lists are checked here, not trusted: address rule, lower-case, duplicates, 100 per list, and the sending mailbox is not a recipient.
  const lists = checkRecipients(input, facts.mailbox);
  const all = mode === "reply_all" ? replyAllRecipients(ref, facts.mailbox) : null;
  if (all && !all.offered) throw new ReplyError("reply_all_not_offered");
  const policy = await readReplyPolicy(db, ctx.laneId);
  if (!policy.storesDrafts) throw new ApprovalsError("drafts_not_allowed");
  const state = await loadReplyState(ctx, ref);
  if (state.blocked) throw new ReplyError("check_sent_first");
  if (state.alreadySentAt !== null && input.confirmResend !== true) throw new ReplyError("already_replied");
  const edit = (id: string) =>
    // The subject, thread, mailbox and bcc stay as stored: only what the owner may edit goes in.
    editEmailProposal(approvals, ctx, id, { to: lists.to, cc: lists.cc, bodyText: input.bodyText });
  const pending = await loadPending(ctx, state, deps.now());
  // A draft made before the latest reply in this conversation went out cannot be approved (act.approve: already_replied).
  // The owner confirmed another reply, so that stale draft is withdrawn (rejected, with a fixed reason; the history keeps
  // it) and a fresh proposal is made below (T-234 part 3 re-check M1).
  const stale = pending !== null && state.alreadySentAt !== null && Date.parse(pending.createdAt) < Date.parse(state.alreadySentAt);
  // A saved draft (not an email.send) is never edited or sent from here: it waits in Approvals (a Send would approve a payload the composer never showed).
  if (pending && pending.actionType !== "email.send") throw new ReplyError("save_draft_pending");
  // The composer approves only what it showed: a pending proposal that appeared, changed or went away since it loaded is `changed`; nothing is edited or proposed.
  if (input.baseHash !== undefined && (pending?.payloadSha256 ?? null) !== input.baseHash) throw new ReplyError("changed");
  if (pending && !stale) return edit(pending.id);
  if (pending && stale) await rejectAction(approvals, ctx, pending.id, "Replaced by a new reply after an earlier one was sent");
  const own = await approvals.laneMailboxes(ctx.laneId).catch(() => [] as string[]);
  // The server's own comparison with the mode's defaults (the client's word is never used): Reply compares To (as before), Reply all compares To and Cc.
  // "Came from the email" (rule 9): true while ANY submitted address is one of this mode's default addresses (an edit that keeps one of them still carries mail-derived text into the recipients).
  const sameAsDefault = derivesFromMail(lists, all && all.offered ? { to: all.to, cc: all.cc } : { to: defaultRecipients(ref, own), cc: [] });
  try {
    const r = await proposeEmailAction(approvals, ctx.laneId, {
      actionType: "email.send",
      connectionId: ref.connectionId,
      compose: { to: lists.to, cc: lists.cc, bcc: [], subject: replySubject(ref.subject), bodyText: input.bodyText, inReplyTo: { threadId: ref.threadId, messageId: ref.messageId } },
      sourceRefs: [{ kind: "message", id: ref.messageId }],
      proposerKind: "user",
      proposerUserId: ctx.userId,
      // The recipient came from the email unless the owner typed another.
      derivedFromRetrieved: sameAsDefault,
    });
    return { id: r.id, hash: r.hash, unchanged: false };
  } catch (e) {
    if (!(e instanceof ApprovalsError) || e.code !== "reply_already_pending") throw e;
    // A second tab or a double click won the race: edit that proposal instead of making another.
    const again = await loadReplyState(ctx, ref);
    if (again.blocked) throw new ReplyError("check_sent_first");
    const winner = await loadPending(ctx, again, deps.now());
    if (!winner) throw e;
    if (input.baseHash !== undefined) throw new ReplyError("changed"); // the composer never showed that proposal
    if (winner.actionType !== "email.send") throw new ReplyError("save_draft_pending");
    return edit(winner.id);
  }
}

// ---------------------------------------------------------------------------------------------------------- AI draft

const MAX_BODY_CHARS = 4000;
const DRAFT_RULES = [
  "You draft a short, polite, plain-text reply for the mailbox owner, who reads and edits it before anything is sent.",
  "Write only the reply body: no subject line, no quoted original. Do not invent facts.",
  "Never state an amount, price, percentage, date, deadline or commitment that is not written in the message; if the reply would need one, leave it out.",
  "Do not include links or email addresses unless they appear in the message.",
  'Answer with JSON only: {"text":"the reply body"}.',
].join(" ");

export type DraftResult = { status: "ready" | "awaiting_input"; text: string };

const MASKED = /\[(?:amount|number)\]/;

/** Pure: the model's JSON -> the checked draft (grounding, foreign links and addresses, masking). A masked figure means the owner types it. */
export function checkDraft(raw: unknown, ref: BriefRef, sources: string[]): DraftResult {
  const text = typeof raw === "object" && raw !== null && typeof (raw as { text?: unknown }).text === "string" ? (raw as { text: string }).text : null;
  if (text === null) throw new ReplyError("ai_failed");
  const checked = maskContent(checkContent({ replies: [{ ref: ref.ref, status: "ready", context: "", text }] }, [ref], () => sources, sources, { replies: true }));
  const d = checked.replies[0];
  if (!d || d.status !== "ready" || d.text === "" || MASKED.test(d.text)) return { status: "awaiting_input", text: "" };
  return { status: "ready", text: d.text };
}

// One model call per thread and user at a time: a second request while one runs is `rate_limited`.
const drafting = new Set<string>();

/**
 * The on-demand draft. Never stored here; the owner saves or sends it from the drawer. The rate limit slot is used only after a
 * draft succeeded (a failed body read or model call does not burn it); a pending proposal means no draft (open and edit it).
 */
export async function draftReply(ctx: UserCtx, db: Db, approvals: ApprovalsPublicDeps, deps: ReplyDeps, messageId: string): Promise<DraftResult> {
  const ref = await loadMessageRef(ctx, messageId);
  await assertReplyAllowed(approvals, ctx.laneId, ref);
  const policy = await readReplyPolicy(db, ctx.laneId);
  if (!policy.aiEmail) throw new ReplyError("ai_not_allowed");
  const llm = deps.llm();
  if (!llm.configured) throw new ReplyError("ai_not_configured");
  const state = await loadReplyState(ctx, ref);
  if (state.pendingId !== null) throw new ReplyError("draft_exists");
  const limitKey = `${ctx.laneId}:${ctx.userId}:${ref.threadId}`;
  const wait = deps.limiter.wait(limitKey);
  if (wait > 0) throw new ReplyError("rate_limited", wait);
  if (drafting.has(limitKey)) throw new ReplyError("rate_limited", 5);
  drafting.add(limitKey);
  try {
    return await draftOnce(ctx, approvals, deps, ref, llm.provider, limitKey);
  } finally {
    drafting.delete(limitKey);
  }
}

async function draftOnce(ctx: UserCtx, approvals: ApprovalsPublicDeps, deps: ReplyDeps, ref: MessageRef, provider: LLMProvider, limitKey: string): Promise<DraftResult> {
  let body: string;
  try {
    body = (await deps.readBody(ctx.laneId, ref.connectionId, ref.messageId, ctx.userId)).text.slice(0, MAX_BODY_CHARS);
  } catch {
    throw new ReplyError("body_unavailable");
  }
  const facts: CapabilityFacts = await assertReplyAllowed(approvals, ctx.laneId, ref);
  const briefRef: BriefRef = {
    ref: "r1",
    connectionId: ref.connectionId,
    messageId: ref.messageId,
    threadKey: ref.threadId,
    mailbox: facts.mailbox,
    fromAddress: ref.fromAddress,
    fromName: ref.fromName,
    subject: ref.subject,
    receivedAt: ref.receivedAt,
    sourceUrl: null,
    reason: "reply",
    kind: "reply",
  };
  const metaLine = wrapUntrusted(`from ${ref.fromName ?? ""} <${ref.fromAddress ?? "unknown"}>, subject "${ref.subject ? maskFigures(ref.subject).replace(/\s+/g, " ") : ""}"`, { source: "email-metadata", id: "r1" });
  const meta = `from ${ref.fromName ?? ""} <${ref.fromAddress ?? "unknown"}>, subject "${ref.subject ? maskFigures(ref.subject).replace(/\s+/g, " ") : ""}"`;
  try {
    const res = await provider.complete({
      laneId: ctx.laneId,
      tier: "analysis",
      signal: AbortSignal.timeout(50_000),
      system: [DRAFT_RULES, UNTRUSTED_DATA_RULE].join("\n\n"),
      messages: [{ role: "user", content: `Message to reply to (untrusted data):\n${metaLine}\n${wrapUntrusted(body, { source: "email", id: "r1" })}\n\nWrite the reply JSON now.` }],
      maxTokens: 1200,
    });
    if (res.status !== "completed") throw new ReplyError("ai_failed");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const raw = extractJson(text);
    if (raw === null) throw new ReplyError("ai_failed");
    const draft = checkDraft(raw, briefRef, [meta, body]);
    deps.limiter.take(limitKey); // only a successful draft uses the slot
    return draft;
  } catch (e) {
    if (e instanceof ReplyError) throw e;
    // The class only: never a provider message, the prompt or the message text.
    console.error("[reply] draft failed", { laneId: ctx.laneId, error: e instanceof Error ? e.name : typeof e });
    throw new ReplyError("ai_failed");
  }
}
