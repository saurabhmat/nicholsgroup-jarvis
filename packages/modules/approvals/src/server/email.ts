// The Approval Center for email (T-232; docs/specs/approvals.md, email-only subset): propose, edit, approve + execute,
// reject, list. The only code that calls the connectors' write side (rule 5).
//
//   propose  built from the connector's prepareWrite (the sender is always the connection's mailbox), hashed in canonical
//            JSON here, stored through act.propose (service role), audited with ids, type and hash (never the body).
//   edit     a new proposal that supersedes the old one (the old one is invalidated and loses its body).
//   approve  the route has done requireRole(owner) and requireStepUp(max age); the database checks aal2, the TOTP age,
//            the owner role, the hash the approver saw and every gate again (act.approve). Then: audit -> claim (single) ->
//            execute through the Gmail writer -> read back -> mark verified or failed -> audit. At most one external write.
//   reject   act.reject (reason required); the body is purged in the same statement.
//
// Retrieved content never approves or executes anything: proposals come from a user action or a job the owner configured,
// `derivedFromRetrieved` is stored and shown, and nothing here reads or follows instructions inside an email.
import type { LaneId } from "@nichols/core";
import type { AuditEntry } from "@nichols/core/audit";
import { isConnectorError } from "@nichols/connectors";
import { FORWARD_NOT_FORWARDABLE_MESSAGE, FORWARD_SOURCE_GONE_MESSAGE, FORWARD_TOO_LONG_MESSAGE, OUTCOME_UNKNOWN_MESSAGE, VERIFICATION_MISMATCH_MESSAGE } from "@nichols/connectors/write";
import { capabilityOf } from "./capability";
import { ApprovalsError, NOT_ENABLED_MICROSOFT_MESSAGE, toApprovalsError } from "./errors";
import { firstRow, hashOfRow, isMondayRaw, rowsOf } from "./rows";
import type { ActionRow, ApprovalsDeps, ApprovalsPublicDeps, EmailActionType, EmailApprovedAction, ProposerKind, Rpc, UserCtx } from "./types";
import { EMAIL_ACTION_TYPES, isEmailType } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANE = /^[A-Z]{1,8}$/;

/** What a caller composes. `fromMailbox` may be omitted (it is the connection's mailbox); a different one is refused. */
export type EmailComposeInput = {
  to: readonly string[];
  cc?: readonly string[];
  bcc?: readonly string[];
  subject: string;
  bodyText: string;
  /** Reply into a thread: Gmail thread id and the id of the message replied to. */
  inReplyTo?: { threadId: string; messageId: string };
  /**
   * Forward a message (payload version 2, T-352): the provider's id of the original. Only the id is stored; the writer reads the original live at execute time and
   * appends its text (never stored). Never together with `inReplyTo`; only for `email.send`.
   */
  forwardOf?: { messageId: string };
  fromMailbox?: string;
};

/**
 * Input of `proposeEmailAction`. This is the interface the briefing job (T-231d) uses to create `email.send` proposals:
 * `proposerKind: "job"`, `derivedFromRetrieved: true` (the recipient and thread came from email), `proposerUserId` = the owner
 * the briefing is for.
 */
export type ProposeEmailInput = {
  actionType: EmailActionType;
  connectionId: string;
  compose: EmailComposeInput;
  /** The assistant's note, shown as "not verified". Plain text, at most 2000 characters. */
  rationale?: string;
  /** Display-only citations (ids, never bodies). At most 20. */
  sourceRefs?: readonly unknown[];
  proposerKind: ProposerKind;
  /** Required for `user`; the person the proposal is for otherwise (they see it as their own). */
  proposerUserId?: string;
  /** True when recipients, thread or text were taken from retrieved content (shown as a banner next to the recipients). */
  derivedFromRetrieved: boolean;
  /**
   * A caller's cutoff (the briefing's background time bound). Checked immediately before the insert; if it fires while the insert
   * is running, the new (job) proposal is withdrawn again (act.withdraw_proposed), audited as the service, and the call throws.
   */
  signal?: AbortSignal;
};

/** Reason written to the status history and audit when a cutoff withdraws a job proposal. */
export const WITHDRAW_REASON_TIMEOUT = "briefing run timed out";

export type ProposeResult = { id: string; hash: string };
export type ApproveResult =
  /** `externalId`: the id of the message at the provider when this call made the send (Teams: the Graph message id); absent on a replay. */
  | { status: "verified"; actionId: string; externalId?: string }
  | { status: "failed"; actionId: string; failureCode: string }
  | { status: "already_in_progress"; actionId: string }
  /** The provider accepted the send and the sent copy is not visible yet (a provider that declares `sentCopyMayLag`): the action stays `executing` with its claim at "sent" and the reconcile sweep finishes it. */
  | { status: "sent_unverified"; actionId: string }
  /** A Teams send whose outcome is not known yet (the request timed out and the lookup found nothing): the action stays `executing`, the reconcile sweep keeps looking, and nothing is ever posted again (T-287). */
  | { status: "outcome_pending"; actionId: string };

export function checkLane(laneId: LaneId): void {
  if (typeof laneId !== "string" || !LANE.test(laneId)) throw new ApprovalsError("invalid");
}
export function checkId(id: string): void {
  if (typeof id !== "string" || !UUID.test(id)) throw new ApprovalsError("invalid");
}
const cloneJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Writes an audit entry; ids, type, hash and codes only. A failure to audit stops the caller (the action does not proceed). */
export async function audit(deps: Pick<ApprovalsPublicDeps, "audit">, laneId: LaneId, actor: AuditEntry["actor"], action: string, actionId: string, metadata: Record<string, unknown>): Promise<void> {
  await deps.audit.log({ laneId, actor, action, target: `action:${actionId}`, metadata });
}

/** Builds the exact stored proposal for an email: sender fixed to the connection's mailbox, canonical hash. */
async function buildProposal(deps: ApprovalsPublicDeps, laneId: LaneId, actionType: EmailActionType, connectionId: string, compose: EmailComposeInput) {
  if (!EMAIL_ACTION_TYPES.includes(actionType)) throw new ApprovalsError("invalid");
  // A mail is a reply or a forward, never both; a forward is only ever sent (the original's text is appended at send time, never saved in a draft).
  if (compose.forwardOf && (compose.inReplyTo || actionType !== "email.send")) throw new ApprovalsError("invalid");
  checkId(connectionId);
  const facts = await deps.readFacts(laneId, connectionId);
  if (facts.mailbox === null) throw new ApprovalsError("invalid");
  const mailbox = facts.mailbox.toLowerCase();
  if (compose.fromMailbox !== undefined && compose.fromMailbox.toLowerCase() !== mailbox) throw new ApprovalsError("sender_mismatch");
  if (!(await deps.mailboxAllowed(laneId, mailbox))) throw new ApprovalsError("sender_mismatch");
  let prepared: Awaited<ReturnType<ApprovalsDeps["prepareEmailWrite"]>>;
  try {
    prepared = await deps.prepareEmailWrite(laneId, connectionId, {
      action_type: actionType,
      compose: {
        fromMailbox: mailbox,
        to: [...compose.to],
        cc: [...(compose.cc ?? [])],
        bcc: [...(compose.bcc ?? [])],
        subject: compose.subject,
        bodyText: compose.bodyText,
        ...(compose.inReplyTo ? { inReplyTo: { ...compose.inReplyTo } } : {}),
        ...(compose.forwardOf ? { forwardOf: { ...compose.forwardOf } } : {}),
      },
    });
  } catch (e) {
    if (isConnectorError(e)) throw new ApprovalsError(e.info.kind === "forbidden" ? "sender_mismatch" : e.info.kind === "invalid_input" ? "invalid" : "unavailable");
    throw new ApprovalsError("unavailable");
  }
  const { proposed, connection } = prepared;
  const target = cloneJson(proposed.target);
  const payload = cloneJson(proposed.payload);
  const hash = hashOfRow({ laneId, actionType, connectionId: connection.id, target, payload, payloadSchemaVersion: proposed.payload_schema_version });
  return { connectionId: connection.id, target, payload, version: proposed.payload_schema_version, hash };
}

/** Creates a proposal. Never executes; nothing is sent until the owner approves. */
export async function proposeEmailAction(deps: ApprovalsPublicDeps, laneId: LaneId, input: ProposeEmailInput): Promise<ProposeResult> {
  checkLane(laneId);
  if (input.proposerKind === "user" && !input.proposerUserId) throw new ApprovalsError("invalid");
  if (input.proposerUserId !== undefined && !UUID.test(input.proposerUserId)) throw new ApprovalsError("invalid");
  if (typeof input.derivedFromRetrieved !== "boolean") throw new ApprovalsError("invalid");
  if (input.rationale !== undefined && (typeof input.rationale !== "string" || input.rationale.length > 2000)) throw new ApprovalsError("invalid");
  if (input.sourceRefs !== undefined && input.sourceRefs.length > 20) throw new ApprovalsError("invalid");
  // A job never addresses the lane's own mailboxes (a reply to ourselves; T-231d security review L4).
  if (input.proposerKind === "job") {
    const own = new Set((await deps.laneMailboxes(laneId)).map((m) => m.toLowerCase()));
    if ([...input.compose.to, ...(input.compose.cc ?? []), ...(input.compose.bcc ?? [])].some((a) => own.has(a.toLowerCase()))) throw new ApprovalsError("invalid");
  }
  const p = await buildProposal(deps, laneId, input.actionType, input.connectionId, input.compose);
  const rpc = await deps.jobRpc(laneId);
  if (input.signal?.aborted) throw new ApprovalsError("unavailable"); // right before the insert
  const { data, error } = await rpc("act_propose", {
    p_lane: laneId,
    p_type: input.actionType,
    p_connection: p.connectionId,
    p_target: p.target,
    p_payload: p.payload,
    p_version: p.version,
    p_hash: p.hash,
    p_rationale: input.rationale ?? null,
    p_source_refs: cloneJson([...(input.sourceRefs ?? [])]),
    p_proposer_kind: input.proposerKind,
    p_proposer_user: input.proposerUserId ?? null,
    p_derived: input.derivedFromRetrieved,
  });
  if (error) throw toApprovalsError(error);
  if (typeof data !== "string" || !UUID.test(data)) throw new ApprovalsError("unavailable");
  // The cutoff may fire while the insert runs, or while the "proposed" audit below runs: either way withdraw the new proposal
  // so no orphan pending proposal outlives a "timed out" run, and say so in the audit (withdrawn / withdraw_failed).
  const withdrawIfAborted = async (): Promise<void> => {
    if (!input.signal?.aborted) return;
    let withdrawn = false;
    try {
      const w = await rpc("act_withdraw_proposed", { p_lane: laneId, p_id: data, p_reason: WITHDRAW_REASON_TIMEOUT });
      withdrawn = !w.error && w.data === true;
    } catch {
      withdrawn = false;
    }
    await audit(deps, laneId, { kind: "service" }, withdrawn ? "action.withdrawn" : "action.withdraw_failed", data, { reason: WITHDRAW_REASON_TIMEOUT, action_type: input.actionType });
    throw new ApprovalsError("unavailable");
  };
  await withdrawIfAborted();
  // Only a person's own proposal is audited as that person; a job's is the service's, for the owner (T-231d security L3).
  await audit(deps, laneId, input.proposerKind === "user" && input.proposerUserId ? { kind: "user", userId: input.proposerUserId } : { kind: "service" }, "action.proposed", data, {
    ...(input.proposerKind !== "user" && input.proposerUserId ? { for_user: input.proposerUserId } : {}),
    action_type: input.actionType,
    connection_id: p.connectionId,
    hash: p.hash,
    proposer_kind: input.proposerKind,
    derived_from_retrieved: input.derivedFromRetrieved,
  });
  await withdrawIfAborted(); // the cutoff fired during the audit write
  return { id: data, hash: p.hash };
}

export async function getRow(rpc: Rpc, laneId: LaneId, actionId: string): Promise<ActionRow> {
  const { data, error } = await rpc("act_get", { p_lane: laneId, p_id: actionId });
  if (error) throw toApprovalsError(error);
  if (!Array.isArray(data) || data.length === 0) throw new ApprovalsError("not_found");
  // A Monday edit is not an approval of this module's list (T-381 S2, S3): it does not exist for the generic readers.
  if (isMondayRaw(data[0])) throw new ApprovalsError("not_found");
  return firstRow(data);
}

/** One action as the signed-in user may see it (RLS): `not_found` when it does not exist or is not theirs to see. */
export async function getApproval(ctx: UserCtx, actionId: string): Promise<ActionRow> {
  checkLane(ctx.laneId);
  checkId(actionId);
  return getRow(ctx.rpc, ctx.laneId, actionId);
}

async function requireOwner(ctx: UserCtx): Promise<void> {
  // T-247: the roles that may act on an email are owner and admin_technical; the database allows it only to the mailbox's owner.
  const { data, error } = await ctx.rpc("has_lane_role", { p_uid: ctx.userId, p_lane: ctx.laneId, p_roles: ["owner", "admin_technical"] });
  if (error) throw toApprovalsError(error);
  if (data !== true) throw new ApprovalsError("forbidden");
}

/**
 * What an edit may change: recipients, subject (a new mail only) and the person's text. `inReplyTo` and `forwardOf` are listed so a caller that tries to change them
 * is REFUSED (never silently ignored or corrected): an edit never changes what kind of mail it is (T-351 security review; the database's edit path does not compare the rows).
 */
/** JSON with sorted keys, so two equal values compare equal whatever the key order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

export type EmailChanges = Partial<Pick<EmailComposeInput, "to" | "cc" | "bcc" | "subject" | "bodyText" | "inReplyTo" | "forwardOf">>;

/**
 * An edit is a new proposal that supersedes the old one (which becomes invalidated and loses its body). The recipients and
 * text are the owner's now: the "derived from retrieved content" flag stays only while the recipients are unchanged.
 * Returns the old id unchanged when nothing differs.
 */
export async function editEmailProposal(deps: ApprovalsPublicDeps, ctx: UserCtx, actionId: string, changes: EmailChanges): Promise<ProposeResult & { unchanged: boolean }> {
  checkLane(ctx.laneId);
  checkId(actionId);
  await requireOwner(ctx);
  const old = await getRow(ctx.rpc, ctx.laneId, actionId);
  if (old.status !== "proposed" || !isEmailType(old.actionType)) throw new ApprovalsError("not_editable");
  const body = old.payload.bodyText;
  if (typeof body !== "string" || old.payloadPurgedAt !== null) throw new ApprovalsError("not_editable");
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  // The kind of mail never changes: no `inReplyTo` or `forwardOf` is added, removed or changed by an edit, whatever the caller passes (reply -> forward, forward -> reply,
  // forward of A -> forward of B, new mail -> forward, and the reverse of each). A value equal to the current one is a no-op.
  // A key that is present but `undefined` (a spread) is "not given"; a given value is compared independent of key order.
  for (const k of ["inReplyTo", "forwardOf"] as const) {
    if (changes[k] !== undefined && canonical(changes[k]) !== canonical(old.payload[k] ?? null)) throw new ApprovalsError("not_editable");
  }
  if (old.payload.inReplyTo && old.payload.forwardOf) throw new ApprovalsError("not_editable");
  // The stored target must agree with the payload (a reply's thread, a forward's original): an edit never "corrects" a row that does not.
  const oldThread = (old.payload.inReplyTo as { threadId?: unknown } | undefined)?.threadId;
  const oldForward = (old.payload.forwardOf as { messageId?: unknown } | undefined)?.messageId;
  if ((old.target.thread_id ?? null) !== (oldThread ?? null) || (old.target.forward_of ?? null) !== (oldForward ?? null)) throw new ApprovalsError("not_editable");
  // A reply keeps its subject: Gmail files a reply with a different subject in a new thread, the read-back then fails
  // although the email went out, and a retry would send it twice (T-232 code review H1). A forward's "Fwd: ..." subject is fixed the same way.
  if ((old.payload.inReplyTo || old.payload.forwardOf) && changes.subject !== undefined && changes.subject.trim() !== String(old.payload.subject ?? "").trim()) {
    throw new ApprovalsError("reply_subject_fixed");
  }
  const compose: EmailComposeInput = {
    to: changes.to ?? list(old.payload.to),
    cc: changes.cc ?? list(old.payload.cc),
    bcc: changes.bcc ?? list(old.payload.bcc),
    subject: changes.subject ?? String(old.payload.subject ?? ""),
    bodyText: changes.bodyText ?? body,
    ...(old.payload.inReplyTo ? { inReplyTo: old.payload.inReplyTo as { threadId: string; messageId: string } } : {}),
    ...(old.payload.forwardOf ? { forwardOf: old.payload.forwardOf as { messageId: string } } : {}),
  };
  const p = await buildProposal(deps, ctx.laneId, old.actionType, old.connectionId, compose);
  // Defence in depth: whatever the provider's `prepareWrite` built, the new row has the old row's kind, target keys and payload version.
  if (p.version !== old.payloadSchemaVersion || (p.target.thread_id ?? null) !== (old.target.thread_id ?? null) || (p.target.forward_of ?? null) !== (old.target.forward_of ?? null)) throw new ApprovalsError("not_editable");
  if (p.hash === old.payloadSha256) return { id: old.id, hash: old.payloadSha256, unchanged: true };
  const sameRecipients = (["to", "cc", "bcc"] as const).every((k) => JSON.stringify((p.payload[k] as unknown[]) ?? []) === JSON.stringify(old.payload[k] ?? []));
  const job = await deps.jobRpc(ctx.laneId);
  const { data, error } = await job("act_supersede", {
    p_lane: ctx.laneId,
    p_old: old.id,
    p_target: p.target,
    p_payload: p.payload,
    p_version: p.version,
    p_hash: p.hash,
    p_rationale: null,
    p_source_refs: [],
    p_proposer_user: ctx.userId,
    p_derived: old.derivedFromRetrieved && sameRecipients,
  });
  if (error) throw toApprovalsError(error);
  if (typeof data !== "string" || !UUID.test(data)) throw new ApprovalsError("unavailable");
  await audit(deps, ctx.laneId, { kind: "user", userId: ctx.userId }, "action.edited", data, { old_action_id: old.id, hash: p.hash, action_type: old.actionType });
  return { id: data, hash: p.hash, unchanged: false };
}

export async function rejectAction(deps: ApprovalsPublicDeps, ctx: UserCtx, actionId: string, reason: string): Promise<void> {
  checkLane(ctx.laneId);
  checkId(actionId);
  const text = typeof reason === "string" ? reason.trim() : "";
  if (text.length < 1 || text.length > 500) throw new ApprovalsError("invalid");
  const { error } = await ctx.rpc("act_reject", { p_lane: ctx.laneId, p_id: actionId, p_reason: text });
  if (error) throw toApprovalsError(error);
  await audit(deps, ctx.laneId, { kind: "user", userId: ctx.userId }, "action.rejected", actionId, {});
}

type FailureOutcome = "mismatch" | "error" | "outcome_unknown";
/** Connector error kinds after which the provider certainly created nothing (the writer classifies them before or instead of the request). */
const DEFINITE_SEND_KINDS: ReadonlySet<string> = new Set(["forbidden", "invalid_input", "lane_mismatch", "unsupported_op", "reconnect_required", "connection_unavailable", "rate_limited", "not_found"]);

function failureOf(e: unknown, stage: "before" | "send" | "verify"): { code: string; outcome: FailureOutcome } {
  if (e instanceof TamperError) return { code: "payload_changed", outcome: "error" };
  if (e instanceof PlaceholderError) return { code: "placeholder_in_body", outcome: "error" }; // refused before any external call
  if (isConnectorError(e)) {
    if (e.info.message === OUTCOME_UNKNOWN_MESSAGE) return { code: "outcome_unknown", outcome: "outcome_unknown" };
    if (e.info.message === VERIFICATION_MISMATCH_MESSAGE) return { code: "verification_mismatch", outcome: "mismatch" };
    // A forward's original is read before anything is created or sent: these two are definite failures (T-352), never "unknown".
    if (stage !== "verify" && e.info.message === FORWARD_SOURCE_GONE_MESSAGE) return { code: "forward_source_gone", outcome: "error" };
    if (stage !== "verify" && e.info.message === FORWARD_NOT_FORWARDABLE_MESSAGE) return { code: "forward_not_forwardable", outcome: "error" };
    if (stage !== "verify" && e.info.message === FORWARD_TOO_LONG_MESSAGE) return { code: "forward_too_long", outcome: "error" };
    // The email may already be in the mailbox: never report a plain failure for a read-back that could not run.
    if (stage === "verify") return { code: "verification_unavailable", outcome: "outcome_unknown" };
    // During the send, only a kind the provider certainly did not act on is a definite failure; anything else (a
    // timeout, a reset, a provider error) may have gone out, so it is unknown and blocks a resend (T-234 part 3
    // security re-check M2: the reply guard treats execution_* as "nothing went out").
    if (stage === "send" && !DEFINITE_SEND_KINDS.has(e.info.kind)) return { code: "outcome_unknown", outcome: "outcome_unknown" };
    if (e.info.kind === "reconnect_required" || e.info.kind === "connection_unavailable") return { code: "connection_unhealthy", outcome: "error" };
    if (["forbidden", "invalid_input", "lane_mismatch", "unsupported_op"].includes(e.info.kind)) return { code: "execution_refused", outcome: "error" };
    return { code: "execution_error", outcome: "error" };
  }
  if (stage === "verify") return { code: "verification_unavailable", outcome: "outcome_unknown" };
  // A non-connector error during the send (a dropped socket, a runtime error after the request left) may have sent it.
  if (stage === "send") return { code: "outcome_unknown", outcome: "outcome_unknown" };
  return { code: "execution_error", outcome: "error" };
}
/**
 * A placeholder left in an email's text (T-237, Saurabh's rule: never send one): square brackets whose content names a gap
 * anywhere ("[amount]", "[number]" — Jarvis's masked figures — and "[Client Name]", "[Recipient's name]", "[date and time]",
 * "[Company]", "[TBD]", "[Insert figure]", "[your title]", ...), and "{{name}}" template fields. Bracketed text that is not a
 * gap is not matched: a footnote "[1]", "[sic]", "array[0]", a Markdown checkbox "[x]". Bounded quantifiers: linear time.
 */
const PLACEHOLDER = /\[[^\]\n]{0,60}?\b(?:amount|number|name|date|time|placeholder|tbd|insert|your|company|address|phone|email|figure|title|recipient|client)s?\b[^\]\n]{0,60}\]|\{\{\s*[^{}\n]{1,60}?\s*\}\}/i;

/**
 * True when the email still holds a placeholder. A reply's subject is the incoming "Re: ..." subject, written by the sender
 * and not editable here, so for a reply only the body is checked (otherwise a bracket in the sender's subject would block
 * the reply forever). A new email's subject and body are both checked.
 */
export function hasEmailPlaceholder(payload: { subject?: unknown; bodyText?: unknown }, isReply = false): boolean {
  return [isReply ? undefined : payload.subject, payload.bodyText].some((t) => typeof t === "string" && PLACEHOLDER.test(t));
}

/** A reply (thread target) or a forward (`forward_of` target): only the person's own text is checked for placeholders; the fixed "Re:" / "Fwd:" subject and the original's text are not. */
export const isReplyRow = (row: { target: Record<string, unknown> }): boolean => typeof row.target.thread_id === "string" || typeof row.target.forward_of === "string";

class PlaceholderError extends Error {
  override readonly name = "PlaceholderError";
}

class TamperError extends Error {
  override readonly name = "TamperError";
}

/**
 * Approves the exact payload the owner saw and carries it out once. The caller (the route) has done requireRole(owner) and
 * requireStepUp(step_up_max_age_s); the database checks both again. Returns what happened; throws ApprovalsError for a
 * refusal before anything was sent (hash mismatch, not enabled, not live, expired, already approved, ...).
 */
export async function approveAndExecute(deps: ApprovalsDeps, ctx: UserCtx, input: { actionId: string; hashSeen: string }): Promise<ApproveResult> {
  checkLane(ctx.laneId);
  checkId(input.actionId);
  if (typeof input.hashSeen !== "string" || !/^[0-9a-f]{64}$/.test(input.hashSeen)) throw new ApprovalsError("invalid");
  const actor = { kind: "user" as const, userId: ctx.userId };
  const blocked = async (reason: string, message?: string): Promise<never> => {
    await audit(deps, ctx.laneId, actor, "action.gate_blocked", input.actionId, { reason }).catch(() => undefined);
    throw new ApprovalsError(reason as ApprovalsError["code"], message);
  };

  const row = await getRow(ctx.rpc, ctx.laneId, input.actionId);
  // Other action types (qbo.disconnect) have their own executor (./qbo.ts); this one only ever carries out email.
  if (!isEmailType(row.actionType)) throw new ApprovalsError("invalid");
  if (row.status === "approved") {
    // Resume (T-232 code review H2): approved by this owner, for this exact hash, but never carried out (an audit
    // outage or a killed request after act_approve). The single claim keeps it to one execution; the gates run again.
    if (row.approvedBy !== ctx.userId || row.approvedHash !== row.payloadSha256 || input.hashSeen !== row.payloadSha256 || hashOfRow(row) !== row.payloadSha256) {
      return blocked("already_approved");
    }
    // A placeholder on the resume path: executeApproved refuses it before any external call and ends the row failed /
    // placeholder_in_body (a terminal state, not an approved row stuck until it expires).
    const capNow = capabilityOf(ctx.laneId, await deps.readFacts(ctx.laneId, row.connectionId), row.actionType);
    if (!capNow.enabled) return blocked(capNow.reason, capNow.message);
    await audit(deps, ctx.laneId, actor, "action.resumed", row.id, { action_type: row.actionType, hash: row.payloadSha256 });
    return executeApproved(deps, ctx.laneId, row.id);
  }
  if (row.status !== "proposed") return blocked("not_pending");
  // The stored content must still hash to the stored hash, and the hash the approver saw must be that hash.
  if (hashOfRow(row) !== row.payloadSha256 || input.hashSeen !== row.payloadSha256) return blocked("hash_mismatch");
  // Never approve an email that still holds a placeholder: the approver edits it first (T-237). Nothing is approved or sent.
  if (hasEmailPlaceholder(row.payload, isReplyRow(row))) return blocked("placeholder_in_body");
  const facts = await deps.readFacts(ctx.laneId, row.connectionId);
  const cap = capabilityOf(ctx.laneId, facts, row.actionType);
  if (!cap.enabled) return blocked(cap.reason, cap.message);

  const approved = await ctx.rpc("act_approve", { p_lane: ctx.laneId, p_id: row.id, p_hash_seen: input.hashSeen });
  if (approved.error) {
    let err = toApprovalsError(approved.error);
    // The database's "connection not enabled" speaks for the connection's own provider (never Google's wording for an Outlook mailbox).
    if (err.code === "not_enabled" && facts.provider === "microsoft") err = new ApprovalsError("not_enabled", NOT_ENABLED_MICROSOFT_MESSAGE);
    await audit(deps, ctx.laneId, actor, "action.gate_blocked", row.id, { reason: err.code }).catch(() => undefined);
    throw err;
  }
  await audit(deps, ctx.laneId, actor, "action.approved", row.id, { action_type: row.actionType, hash: row.payloadSha256 });
  return executeApproved(deps, ctx.laneId, row.id);
}

/**
 * approved -> executing (the single claim) -> send or save -> read back -> verified or failed. A second call (a duplicate
 * request, a parallel worker) finds the claim taken and returns `already_in_progress` without touching Gmail.
 */
export async function executeApproved(deps: ApprovalsDeps, laneId: LaneId, actionId: string): Promise<ApproveResult> {
  const job = await deps.jobRpc(laneId);
  // "An unaudited action never runs": the start is written before the claim and before any external call.
  await audit(deps, laneId, { kind: "service" }, "action.execute_started", actionId, {});
  const claimed = await job("act_claim_execution", { p_lane: laneId, p_id: actionId });
  if (claimed.error) {
    const err = toApprovalsError(claimed.error);
    if (err.code === "in_progress" || err.code === "not_pending") return { status: "already_in_progress", actionId };
    await audit(deps, laneId, { kind: "service" }, "action.gate_blocked", actionId, { reason: err.code }).catch(() => undefined);
    throw err;
  }
  const row = firstRow(claimed.data);
  // The approver is the one the database recorded, never a caller's word (T-232 reviews M4 / L6).
  const approvedBy = row.approvedBy;

  let stage: "before" | "send" | "verify" = "before";
  let verified = false;
  let externalId: string | null = null;
  let sentRecorded = false;
  let writeConn: Awaited<ReturnType<ApprovalsDeps["loadWriteConnection"]>> | null = null;
  let outcome: "accepted" | "already_applied" = "accepted";
  try {
    // Immediately before the external call: the stored content must still be what was approved.
    if (hashOfRow(row) !== row.payloadSha256 || row.approvedHash !== row.payloadSha256) throw new TamperError();
    if (typeof approvedBy !== "string" || !UUID.test(approvedBy)) throw new TamperError();
    if (!isEmailType(row.actionType) || typeof row.payload.bodyText !== "string") throw new TamperError();
    // Last line of defence right before the external call (a job-path execute, a row approved before this rule): refuse.
    if (hasEmailPlaceholder(row.payload, isReplyRow(row))) throw new PlaceholderError();
    const action: EmailApprovedAction = {
      id: row.id,
      lane_id: laneId,
      connection_id: row.connectionId,
      action_type: row.actionType,
      target: row.target as EmailApprovedAction["target"],
      payload: row.payload as EmailApprovedAction["payload"],
      payload_schema_version: row.payloadSchemaVersion,
      payload_sha256: row.payloadSha256,
      approved_by: approvedBy,
    };
    const conn = await deps.loadWriteConnection(laneId, row.connectionId);
    writeConn = conn;
    stage = "send";
    const res = await deps.writer.executeWrite(laneId, conn, action);
    // executeWrite returned: the provider accepted the request. From here nothing is a definite "not sent"; a missing
    // id is a read-back problem (verification_unavailable, outcome unknown), never execution_error (re-check M2).
    stage = "verify";
    if (res.external_id === null) throw new ApprovalsError("unavailable");
    externalId = res.external_id;
    outcome = res.outcome;
    const sent = await job("act_claim_sent", { p_lane: laneId, p_id: actionId, p_external_id: externalId });
    if (sent.error) throw toApprovalsError(sent.error);
    sentRecorded = true;
    await deps.writer.verifyWrite(laneId, conn, action, externalId);
    verified = true;
    const done = await job("act_mark_verified", { p_lane: laneId, p_id: actionId, p_external_id: externalId, p_outcome: outcome });
    if (done.error) throw toApprovalsError(done.error);
  } catch (e) {
    // An execute that lost a race to the reconciler (T-192 code review M1): the row is already finished. Report what the
    // database says, write no contradicting audit entry.
    const settled = await settledState(job, laneId, actionId);
    if (settled) return settled;
    if (verified) {
      // Sent and read back; only recording it failed (T-232 code review M1). Never turn a sent email into "failed": the
      // row stays executing with its claim at "sent" (the reconcile sweep, T-192, finishes it), and the owner is told it went out.
      console.error("[approvals] verified send could not be recorded", { laneId, actionId });
      await audit(deps, laneId, { kind: "service" }, "action.record_failed", actionId, { external_id: externalId }).catch(() => undefined);
      return { status: "verified", actionId };
    }
    // A send the provider accepted whose sent copy is not visible yet (the provider declares it may lag, V-20): not a failure. The row stays `executing` with its claim at
    // "sent" and action.reconcile_stuck verifies it later (its give-up, "sent, not read back", is the existing end of that road).
    if (stage === "verify" && sentRecorded && externalId !== null && row.actionType === "email.send" && writeConn !== null && deps.writer.sentCopyMayLag?.(writeConn) === true && isConnectorError(e) && e.info.kind === "not_found") {
      await audit(deps, laneId, { kind: "service" }, "action.verification_pending", actionId, { external_id: externalId }).catch(() => undefined);
      return { status: "sent_unverified", actionId };
    }
    const f = failureOf(e, stage);
    let marked: Awaited<ReturnType<typeof job>>;
    try {
      marked = await job("act_mark_failed", { p_lane: laneId, p_id: actionId, p_code: f.code, p_outcome: f.outcome });
    } catch {
      marked = { data: null, error: { message: "mark_failed unavailable" } };
    }
    if (marked.error) {
      // Lost the race after the check above: report the real state and write no failure audit.
      const after = await settledState(job, laneId, actionId);
      if (after) return after;
      await audit(deps, laneId, { kind: "service" }, "action.failed", actionId, { failure: f.code, outcome: f.outcome }).catch(() => undefined);
      throw new ApprovalsError("unavailable");
    }
    await audit(deps, laneId, { kind: "service" }, "action.failed", actionId, { failure: f.code, outcome: f.outcome }).catch(() => undefined);
    return { status: "failed", actionId, failureCode: f.code };
  }
  await audit(deps, laneId, { kind: "service" }, "action.verified", actionId, { outcome, external_id: externalId }).catch(() => undefined);
  return { status: "verified", actionId };
}

/** The action's status when it is already verified or failed (finished by someone else), else null (still executing, or unreadable). */
export async function settledState(job: Rpc, laneId: LaneId, actionId: string): Promise<ApproveResult | null> {
  try {
    const { data, error } = await job("act_action_state", { p_lane: laneId, p_id: actionId });
    if (error || !Array.isArray(data) || data.length === 0) return null;
    const row = data[0] as { status?: unknown; failure_code?: unknown };
    if (row.status === "verified") return { status: "verified", actionId };
    if (row.status === "failed") return { status: "failed", actionId, failureCode: typeof row.failure_code === "string" ? row.failure_code : "outcome_unknown" };
    return null;
  } catch {
    return null;
  }
}

export type ApprovalsList = { rows: ActionRow[] };

/** The lane's actions as the signed-in user may see them (RLS), newest pending first. Stale proposals are expired first. */
export async function listApprovals(deps: ApprovalsPublicDeps, ctx: UserCtx, limit = 50): Promise<ActionRow[]> {
  checkLane(ctx.laneId);
  try {
    const job = await deps.jobRpc(ctx.laneId);
    await job("act_expire_stale", { p_lane: ctx.laneId });
  } catch {
    // Listing still works; the database refuses to approve an expired proposal anyway.
  }
  const { data, error } = await ctx.rpc("act_list", { p_lane: ctx.laneId, p_limit: limit });
  if (error) throw toApprovalsError(error);
  return rowsOf(data);
}

/** The number of proposals waiting for the signed-in user in a lane (Home). 0 when they may not see any. */
export async function pendingApprovalCount(ctx: UserCtx): Promise<number> {
  checkLane(ctx.laneId);
  const { data, error } = await ctx.rpc("act_pending_count", { p_lane: ctx.laneId });
  if (error) throw toApprovalsError(error);
  return typeof data === "number" && Number.isInteger(data) && data >= 0 ? data : 0;
}
