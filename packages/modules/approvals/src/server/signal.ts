// "Send = your approval" for a Signal message (T-397; docs/specs/signal.md 10.1 - 10.6): ONE user step, `sendSignalMessage`: propose -> approve the hash just computed -> claim -> ONE send -> verify -> record,
// inline, for the exact text the person typed. Rule 5: this is the only way anything reaches the Signal writer, and it does so only through the approvals functions of the database (which check owner, role,
// AAL2, the step-up age, every gate and the single claim again at each step). The caller (the route of T-398) has already done: same site, session at AAL2, `requireStepUp` within the Signal window, the
// gates of spec 10.3 for the page, and the browser's text hash against `signalTextHash` of the text.
//
//   * whose message: a Signal send is the PERSON'S OWN: the same signed-in person proposes, approves and (through the job client, as for Teams and Monday) claims; the user id comes from the caller's verified
//     session object (`ctx.userId`), never from the input. The database refuses a proposal for a connection the person does not own, an approval by anyone else and a claim whose approver is not the proposer.
//   * what: the input has exactly three keys: the conversation id, the text and the client request id. Two recipients, an attachment, a mention, a quote or an edit cannot be expressed; any other key is refused
//     before the database. The connection is the person's own connection that holds the conversation (read through the person's own session: the database's row security shows only their own).
//   * the text: CRLF becomes LF, Unicode NFC, trimmed; 1 to 2,000 characters; the hash is over exactly what is proposed.
//   * the gates, in the database's order: `not_owner`, `shape`, `conversation`, `not_live`, `policy`, `drafts`, `messenger_text`, `not_connected` (and `step_up_required` at approve). Each has its own reason;
//     an unknown text is one generic reason, never passed through.
//   * a proposal that cannot be approved (a gate, the step-up, a hash mismatch, an exception) is rejected on the spot by the same person (its text is purged), so a person who keeps failing is never locked out
//     by the database's limit of open proposals. The same client request id after that finds the CLOSED action: `refused` / `request_closed`; the page makes a new id for the next try.
//   * ONE send: the single execution claim lets exactly one caller reach the writer; after an unknown outcome the writer only looks, never sends again; a double click is one action and one bridge call.
// The audit holds ids, the type, the hash and codes: never the text, a name or a number (rule 6).
import { createHash } from "node:crypto";
import { isConnectorError } from "@nichols/connectors";
import type { LaneBoundConnection } from "@nichols/connectors";
import {
  SIGNAL_ACTION_TYPE,
  SIGNAL_PAYLOAD_VERSION,
  isSignalFailureCode,
  isSignalUnknownCode,
  normalizeSignalText,
  parseSignalSend,
  signalProposalContent,
  signalTextProblem,
  type SignalSendFailureCode,
} from "@nichols/connectors/signal-write-pure";
import type { SignalApprovedAction, SignalSendResult as WriterResult } from "@nichols/connectors/write";
import type { LaneId } from "@nichols/core";
import { z } from "zod";
import { audit, checkLane, settledState } from "./email";
import { ApprovalsError } from "./errors";
import { firstSignalRow, hashOfRow, type SignalActionRow } from "./rows";
import type { ApprovalsPublicDeps, Rpc, UserCtx } from "./types";

const UUID_LOWER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SignalConn = LaneBoundConnection<"signal">;
/** The approvals-only Signal writer as the executor holds it: send once. (The reconciler is handed `lookup` only, see reconcile-signal.ts.) */
export interface SignalWriteSurface {
  executeWrite(laneId: LaneId, conn: SignalConn, action: SignalApprovedAction): Promise<WriterResult>;
}
export type SignalSendDeps = ApprovalsPublicDeps & {
  loadWriteConnection(laneId: LaneId, connectionId: string): Promise<SignalConn>;
  writer: SignalWriteSurface;
};

/** What the person typed, as the route hands it over. EXACTLY these three keys: any other key (a recipient, an attachment, a mention, a quote, an edit, a user id) is refused before the database. */
export const signalSendInputSchema = z.strictObject({
  conversationId: z.string().regex(UUID_LOWER, "uuid"),
  text: z.string().max(20_000),
  clientRequestId: z.string().regex(UUID_LOWER, "uuid"),
});
export type SignalSendInput = z.infer<typeof signalSendInputSchema>;

/** SHA-256 (lower-case hex) of the text as it is proposed (normalised). The route compares it with the browser's hash of the text it shows (the bytes approved are the bytes shown). */
export const signalTextHash = (rawText: string): string => createHash("sha256").update(normalizeSignalText(rawText), "utf8").digest("hex");

/** The gates a send can be refused at (nothing was sent), by name: the database's own, the text rules, and the replay of a closed request. */
export const SIGNAL_SEND_GATES = [
  "not_owner",
  "shape",
  "conversation",
  "not_live",
  "policy",
  "drafts",
  "messenger_text",
  "not_connected",
  "step_up_required",
  "request_reused",
  "too_many_pending",
  "hash_mismatch",
  "expired",
  "not_found",
  "text_empty",
  "text_too_long",
  "text_invalid",
  "request_closed",
  "refused",
  "unavailable",
] as const;
export type SignalSendGate = (typeof SIGNAL_SEND_GATES)[number];

/** Why the outcome is unknown: still being carried out, sent but not confirmed yet, or not known at all. */
export type SignalUnknownReason = "outcome_unknown" | "in_progress" | "sent_unverified" | "unavailable";
/** Why nothing was sent: one of the writer's fixed failure codes (the sentence is `signalFailureSentence(code)` of `@nichols/connectors/signal-write-pure`). */
export type SignalNotSentReason = SignalSendFailureCode;

/** The one fixed answer of a send. `sent`: the relay confirmed every recipient and the message is recorded. `partial`: a group where only some members got it (recorded as sent, the action ended failed / partial). */
export type SignalSendOutcome =
  | { status: "sent"; actionId: string }
  | { status: "partial"; actionId: string }
  | { status: "not_sent"; actionId: string | null; reason: SignalNotSentReason }
  | { status: "unknown"; actionId: string | null; reason: SignalUnknownReason }
  | { status: "refused"; actionId: string | null; gate: SignalSendGate };

const refusedOutcome = (gate: SignalSendGate, actionId: string | null = null): SignalSendOutcome => ({ status: "refused", actionId, gate });
const unknownOutcome = (reason: SignalUnknownReason, actionId: string | null): SignalSendOutcome => ({ status: "unknown", actionId, reason });

const GATE_TEXTS: Readonly<Record<string, SignalSendGate | "in_progress">> = {
  not_owner: "not_owner",
  approver_revoked: "not_owner",
  shape: "shape",
  conversation: "conversation",
  not_live: "not_live",
  policy: "policy",
  drafts: "drafts",
  messenger_text: "messenger_text",
  not_connected: "not_connected",
  step_up_required: "step_up_required",
  hash_mismatch: "hash_mismatch",
  expired: "expired",
  not_found: "not_found",
  client_request_id_reused: "request_reused",
  already_approved: "in_progress",
  not_pending: "in_progress",
  not_approved: "in_progress",
  already_claimed: "in_progress",
  not_executing: "in_progress",
};
/** The reason of a database refusal. The `act: <text>` token decides; a code with no text is read as its own; anything else is one generic fixed reason (the database's words are never passed on). */
export function signalGateOf(error: { code?: string | undefined; message?: string | undefined } | null | undefined): SignalSendGate | "in_progress" {
  const code = error?.code;
  if (code === "54000") return "too_many_pending";
  if (code === "23503") return "not_connected";
  const token = /act: ([a-z_]+)/.exec(error?.message ?? "")?.[1];
  if (token !== undefined && Object.hasOwn(GATE_TEXTS, token)) return GATE_TEXTS[token] as SignalSendGate | "in_progress";
  if (token !== undefined) return "refused";
  if (code === "P0002") return "not_found";
  if (code === "42501") return "not_owner";
  if (code === "22023" || code === "23514") return "shape";
  return "refused";
}

/** What the person is told for a failure code the action ended with: partial, a definite not-sent reason, or an unknown outcome. */
export function signalOutcomeOfFailure(actionId: string, code: string): SignalSendOutcome {
  if (code === "partial") return { status: "partial", actionId };
  if (isSignalUnknownCode(code)) return unknownOutcome("outcome_unknown", actionId);
  return { status: "not_sent", actionId, reason: isSignalFailureCode(code) ? code : "execution_refused" };
}

async function stateOf(job: Rpc, laneId: LaneId, actionId: string): Promise<{ status: string; failureCode: string | null } | null> {
  try {
    const { data, error } = await job("act_action_state", { p_lane: laneId, p_id: actionId });
    const row = !error && Array.isArray(data) ? (data[0] as { status?: unknown; failure_code?: unknown } | undefined) : undefined;
    return row && typeof row.status === "string" ? { status: row.status, failureCode: typeof row.failure_code === "string" ? row.failure_code : null } : null;
  } catch {
    return null;
  }
}

/** Where a request for an action that is already past `proposed` finds it (a replay, a double click): the settled state, or "being carried out". Never starts a second send. */
async function replayOf(job: Rpc, laneId: LaneId, actionId: string): Promise<SignalSendOutcome> {
  const st = await stateOf(job, laneId, actionId);
  if (!st) return unknownOutcome("unavailable", actionId);
  switch (st.status) {
    case "verified":
      return { status: "sent", actionId };
    case "failed":
      return signalOutcomeOfFailure(actionId, st.failureCode ?? "outcome_unknown");
    case "executing": {
      const c = await job("act_claim_outcome", { p_lane: laneId, p_id: actionId });
      return unknownOutcome(!c.error && c.data === "sent" ? "sent_unverified" : "in_progress", actionId);
    }
    case "approved":
    case "proposed":
      return unknownOutcome("in_progress", actionId);
    default: // rejected, expired, invalidated: closed without being carried out (the database returns the closed action for the same request id)
      return refusedOutcome("request_closed", actionId);
  }
}

/** Closes a proposal that will not be carried out, as the same person (its text is purged by the database). Best effort: a failure leaves it to expire (one hour). */
async function closeProposal(deps: SignalSendDeps, ctx: UserCtx, actionId: string): Promise<void> {
  try {
    const { error } = await ctx.rpc("act_reject", { p_lane: ctx.laneId, p_id: actionId, p_reason: "The message was not sent" });
    if (!error) await audit(deps, ctx.laneId, { kind: "user", userId: ctx.userId }, "action.rejected", actionId, { reason: "not_approved" }).catch(() => undefined);
  } catch {
    // left to expire
  }
}

/** The person's own Signal connection that holds this conversation, or the gate that says why there is none. Read through the person's own session: row security shows only their own conversations. */
async function connectionOfConversation(ctx: UserCtx, conversationId: string): Promise<{ connectionId: string } | { gate: SignalSendGate }> {
  let own: Awaited<ReturnType<Rpc>>;
  let list: Awaited<ReturnType<Rpc>>;
  try {
    own = await ctx.rpc("signal_connection_ids", { p_uid: ctx.userId, p_lane: ctx.laneId });
    if (own.error) return { gate: "unavailable" };
    list = await ctx.rpc("signal_conversation_list", { p_lane: ctx.laneId, p_limit: 200 });
    if (list.error) return { gate: "unavailable" };
  } catch {
    return { gate: "unavailable" };
  }
  const ids = Array.isArray(own.data) ? own.data.filter((x): x is string => typeof x === "string") : [];
  if (ids.length === 0) return { gate: "not_connected" };
  const rows = Array.isArray(list.data) ? (list.data as { id?: unknown; connection_id?: unknown }[]) : [];
  const hit = rows.find((r) => r.id === conversationId);
  if (!hit || typeof hit.connection_id !== "string" || !ids.includes(hit.connection_id)) return { gate: "conversation" };
  return { connectionId: hit.connection_id };
}

/**
 * The one user step of a Signal send (spec 10.3). Returns what happened as a `SignalSendOutcome`; throws only `ApprovalsError("invalid")` for an input that is not exactly the three keys. A refusal is
 * `refused` with the gate's name and nothing was sent; `not_sent` carries a fixed failure code; `unknown` means it may or may not have reached Signal (never sent twice: the sweep looks it up).
 */
export async function sendSignalMessage(deps: SignalSendDeps, ctx: UserCtx, input: unknown): Promise<SignalSendOutcome> {
  checkLane(ctx.laneId);
  if (typeof ctx.userId !== "string" || !UUID.test(ctx.userId) || typeof ctx.rpc !== "function") throw new ApprovalsError("invalid");
  const parsed = signalSendInputSchema.safeParse(input);
  if (!parsed.success) throw new ApprovalsError("invalid");
  const laneId = ctx.laneId;
  const actor = { kind: "user" as const, userId: ctx.userId };
  const text = normalizeSignalText(parsed.data.text);
  const problem = signalTextProblem(text);
  if (problem !== null) return refusedOutcome(problem === "empty" ? "text_empty" : problem === "too_long" ? "text_too_long" : "text_invalid");

  const found = await connectionOfConversation(ctx, parsed.data.conversationId);
  if ("gate" in found) return refusedOutcome(found.gate);

  const { target, payload } = signalProposalContent({ clientRequestId: parsed.data.clientRequestId, conversationId: parsed.data.conversationId, text });
  if (parseSignalSend(SIGNAL_ACTION_TYPE, target, payload) === null) return refusedOutcome("shape");
  const hash = hashOfRow({ laneId, actionType: SIGNAL_ACTION_TYPE, connectionId: found.connectionId, target, payload, payloadSchemaVersion: SIGNAL_PAYLOAD_VERSION });

  // propose (the same client request id is the same action; a replay finds it, in whatever state it is in)
  const job = await deps.jobRpc(laneId).catch(() => null);
  if (job === null) return refusedOutcome("unavailable");
  let actionId: string;
  try {
    const proposed = await job("act_propose", {
      p_lane: laneId,
      p_type: SIGNAL_ACTION_TYPE,
      p_connection: found.connectionId,
      p_target: target,
      p_payload: payload,
      p_version: SIGNAL_PAYLOAD_VERSION,
      p_hash: hash,
      p_rationale: null,
      p_source_refs: [],
      p_proposer_kind: "user",
      p_proposer_user: ctx.userId,
      p_derived: false,
    });
    if (proposed.error) {
      const gate = signalGateOf(proposed.error);
      return refusedOutcome(gate === "in_progress" ? "refused" : gate);
    }
    if (typeof proposed.data !== "string" || !UUID.test(proposed.data)) return refusedOutcome("unavailable");
    actionId = proposed.data;
  } catch {
    // The insert may have committed and its answer been lost: an unknown outcome is never "nothing proposed". The proposal (if any) expires in an hour or is found by the same request id.
    return unknownOutcome("unavailable", null);
  }
  // Ids, type and hash only: never the text, a name or a number.
  await audit(deps, laneId, actor, "action.proposed", actionId, { action_type: SIGNAL_ACTION_TYPE, connection_id: found.connectionId, hash, proposer_kind: "user", derived_from_retrieved: false }).catch(() => undefined);

  // a replay of an action that is already past `proposed` (a double click, a retry): say where it is, never start a second one
  const state = await stateOf(job, laneId, actionId);
  if (state !== null && state.status !== "proposed") return replayOf(job, laneId, actionId);

  // approve the hash just computed, as the same person (the database: AAL2, owner, the Signal step-up window, the gates, proposer-only). Pressing Send IS the approval of this exact text.
  let approveError: { code?: string | undefined; message?: string | undefined } | null = null;
  try {
    const approved = await ctx.rpc("act_approve", { p_lane: laneId, p_id: actionId, p_hash_seen: hash });
    approveError = approved.error;
  } catch {
    approveError = { message: "approve unavailable" };
  }
  if (approveError !== null) {
    const gate = signalGateOf(approveError);
    // a concurrent request for the same action got there first (a double click): report where it is instead of failing
    if (gate === "in_progress") return replayOf(job, laneId, actionId);
    const now = await stateOf(job, laneId, actionId);
    if (now?.status === "approved") {
      // the approve went through and only its answer was lost: carry on (the single claim keeps it to one send)
    } else if (now?.status === "proposed" || now === null) {
      await audit(deps, laneId, actor, "action.gate_blocked", actionId, { reason: gate }).catch(() => undefined);
      await closeProposal(deps, ctx, actionId);
      return refusedOutcome(gate === "refused" && now === null ? "unavailable" : gate, actionId);
    } else return replayOf(job, laneId, actionId);
  } else {
    await audit(deps, laneId, actor, "action.approved", actionId, { action_type: SIGNAL_ACTION_TYPE, hash }).catch(() => undefined);
  }
  try {
    return await executeApprovedSignal(deps, laneId, actionId);
  } catch (e) {
    // the claim was refused (a gate closed between the approval and the claim, the approver is not the proposer): nothing was sent
    const gate = e instanceof SignalClaimRefusal ? e.gate : "unavailable";
    return gate === "in_progress" ? replayOf(job, laneId, actionId) : refusedOutcome(gate, actionId);
  }
}

class SignalClaimRefusal extends Error {
  override readonly name = "SignalClaimRefusal";
  constructor(readonly gate: SignalSendGate | "in_progress") {
    super(gate);
  }
}
class TamperError extends Error {
  override readonly name = "TamperError";
}

/** The failure to record for a refusal raised by the writer BEFORE any request left (nothing was sent). */
function beforeFailureOf(e: unknown): SignalSendFailureCode {
  if (e instanceof TamperError) return "payload_changed";
  if (isConnectorError(e) && e.info.kind === "reconnect_required") return "connection_unhealthy";
  if (isConnectorError(e) && e.info.kind === "connection_unavailable") return "connection_unavailable";
  return "execution_refused";
}

/** The approved action as the writer takes it, from the claimed (locked) row: the hash and the approver are the ones the database recorded. */
export function signalActionOf(laneId: LaneId, row: SignalActionRow, approvedBy: string): SignalApprovedAction {
  return {
    id: row.id,
    lane_id: laneId as SignalApprovedAction["lane_id"],
    connection_id: row.connectionId,
    action_type: row.actionType,
    target: row.target as SignalApprovedAction["target"],
    payload: row.payload as SignalApprovedAction["payload"],
    payload_schema_version: row.payloadSchemaVersion,
    payload_sha256: row.payloadSha256,
    approved_by: approvedBy,
  };
}

/**
 * approved -> executing (the single claim) -> ONE send -> record the timestamp -> record the message -> verified or failed. Only `sendSignalMessage` calls this (a person's own, approved action); a second
 * call finds the claim taken and says so without touching the bridge. A claim the database refuses throws a `SignalClaimRefusal` (nothing was sent).
 * The order after the bridge answered is fixed (T-397 notes): `act_claim_sent` with the bridge's millisecond timestamp, `signal_record_sent` (the text is recorded BEFORE the terminal state because the text is
 * purged with it), then `act_mark_verified` or `act_mark_failed`. For an answer that means "not sent" there is neither a claim_sent nor a record.
 */
export async function executeApprovedSignal(deps: SignalSendDeps, laneId: LaneId, actionId: string): Promise<SignalSendOutcome> {
  checkLane(laneId);
  if (typeof actionId !== "string" || !UUID.test(actionId)) throw new ApprovalsError("invalid");
  const job = await deps.jobRpc(laneId);
  // "An unaudited action never runs": the start is written before the claim and before any external call.
  await audit(deps, laneId, { kind: "service" }, "action.execute_started", actionId, {});
  const claimed = await job("act_claim_execution", { p_lane: laneId, p_id: actionId });
  if (claimed.error) {
    const gate = signalGateOf(claimed.error);
    if (gate === "in_progress") return replayOf(job, laneId, actionId);
    await audit(deps, laneId, { kind: "service" }, "action.gate_blocked", actionId, { reason: gate }).catch(() => undefined);
    throw new SignalClaimRefusal(gate);
  }
  let stage: "before" | "send" | "record" = "before";
  let timestamp: string | null = null;
  let sentRecorded = false;
  let recorded = false;
  try {
    const row = firstSignalRow(claimed.data); // inside the try: a row that cannot be read ends the claimed action as a failure
    const approvedBy = row.approvedBy;
    // Immediately before the external call: the stored content must still be what was approved, and the approver is the proposer.
    if (row.laneId !== laneId) throw new TamperError();
    if (hashOfRow(row) !== row.payloadSha256 || row.approvedHash !== row.payloadSha256) throw new TamperError();
    if (typeof approvedBy !== "string" || !UUID.test(approvedBy) || row.proposerUserId !== approvedBy) throw new TamperError();
    if (parseSignalSend(row.actionType, row.target, row.payload) === null) throw new TamperError();
    const action = signalActionOf(laneId, row, approvedBy);
    const conn = await deps.loadWriteConnection(laneId, row.connectionId);
    stage = "send";
    const res = await deps.writer.executeWrite(laneId, conn, action);
    // The writer returned: from here the request may have left, and nothing is a plain refusal unless the writer says "not sent".
    stage = "record";
    if (res.kind === "unknown") {
      await audit(deps, laneId, { kind: "service" }, "action.outcome_pending", actionId, {}).catch(() => undefined);
      return unknownOutcome("outcome_unknown", actionId);
    }
    if (res.kind === "not_sent") return await finishFailed(deps, job, laneId, actionId, res.code, "error");
    timestamp = res.timestamp;
    const sent = await job("act_claim_sent", { p_lane: laneId, p_id: actionId, p_external_id: timestamp });
    if (sent.error) throw new SignalRecordPending();
    sentRecorded = true;
    const rec = await job("signal_record_sent", { p_lane: laneId, p_action: actionId });
    if (rec.error) throw new SignalRecordPending();
    recorded = true;
    if (res.kind === "partial") return await finishFailed(deps, job, laneId, actionId, "partial", "error");
    const done = await job("act_mark_verified", { p_lane: laneId, p_id: actionId, p_external_id: timestamp, p_outcome: res.alreadyApplied ? "already_applied" : "accepted" });
    if (done.error) throw new SignalRecordPending();
  } catch (e) {
    // An execute that lost a race to the reconciler or the disconnect purge: the row is already finished. Report what the database says.
    const settled = await settledState(job, laneId, actionId);
    if (settled) {
      if (settled.status === "failed") return signalOutcomeOfFailure(actionId, settled.failureCode);
      return { status: "sent", actionId };
    }
    if (e instanceof SignalRecordPending || stage === "record") {
      // The bridge accepted the message; only recording it failed. Never turn a sent message into "failed": the row stays executing and the sweep finishes it from the relay's record.
      console.error("[approvals] a sent Signal message could not be recorded", { laneId, actionId });
      await audit(deps, laneId, { kind: "service" }, "action.record_failed", actionId, { stage: recorded ? "verify" : sentRecorded ? "message" : "claim" }).catch(() => undefined);
      return unknownOutcome("sent_unverified", actionId);
    }
    if (stage === "send" && !isConnectorError(e)) {
      // The writer throws a ConnectorError only for a refusal made BEFORE any request left (and returns a value once it has left). Anything else escaping it (a bug, a crash) says nothing about whether the
      // request left: the outcome is unknown, never a failure and never a second send.
      await audit(deps, laneId, { kind: "service" }, "action.outcome_pending", actionId, {}).catch(() => undefined);
      return unknownOutcome("outcome_unknown", actionId);
    }
    return await finishFailed(deps, job, laneId, actionId, beforeFailureOf(e), "error");
  }
  await audit(deps, laneId, { kind: "service" }, "action.verified", actionId, { outcome: "accepted", external_id: timestamp }).catch(() => undefined);
  return { status: "sent", actionId };
}

class SignalRecordPending extends Error {
  override readonly name = "SignalRecordPending";
}

/** Ends the claimed action failed with a fixed code; the person's answer is the code's. Never throws for a database that cannot be reached: the action then stays executing and the sweep ends it. */
async function finishFailed(deps: SignalSendDeps, job: Rpc, laneId: LaneId, actionId: string, code: SignalSendFailureCode, outcome: "error"): Promise<SignalSendOutcome> {
  let marked: Awaited<ReturnType<Rpc>>;
  try {
    marked = await job("act_mark_failed", { p_lane: laneId, p_id: actionId, p_code: code, p_outcome: outcome });
  } catch {
    marked = { data: null, error: { message: "mark_failed unavailable" } };
  }
  if (marked.error) {
    const after = await settledState(job, laneId, actionId);
    if (after) return after.status === "failed" ? signalOutcomeOfFailure(actionId, after.failureCode) : { status: "sent", actionId };
    await audit(deps, laneId, { kind: "service" }, "action.failed", actionId, { failure: code, outcome }).catch(() => undefined);
    return unknownOutcome("unavailable", actionId);
  }
  await audit(deps, laneId, { kind: "service" }, "action.failed", actionId, { failure: code, outcome }).catch(() => undefined);
  return signalOutcomeOfFailure(actionId, code);
}
