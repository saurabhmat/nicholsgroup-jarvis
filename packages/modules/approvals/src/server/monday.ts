// The Approval Center for Monday edits (T-381; docs/specs/tasks-monday.md 9.3 - 9.5, 13.4): `monday.item.update`, `monday.item.move`, `monday.item.archive`, `monday.item.create`, `monday.subitem.create`,
// `monday.comment.create`. ONE user step, `runMondayEdit`: propose -> approve the hash just computed -> claim -> ONE write -> read back, inline, for the exact change the person made. Rule 5: this is the only
// way anything reaches the Monday writer, and it does so only through the approvals functions of the database (which check owner, role, AAL2, the step-up age, every gate and the single claim again at each
// step). The caller (the route of T-382) has already done: same site, session at AAL2, `requireStepUp` within the Monday window, the module visible.
//
//   * whose action: a Monday edit is the PROPOSER'S OWN (T-381 security review S2): the same signed-in person proposes, approves and (through the job client, as for Teams) claims; the database refuses an
//     approve by anyone else and a claim whose approver is not the proposer. Nothing else in the app approves or executes a `monday.*` action (`approveAndExecuteAction` refuses them; the approvals list
//     leaves them out, S3).
//   * what: the browser sends an INTENT (`../monday-intent.ts`): what the person chose and what they saw. The server reads Monday through the connector's read side and builds the exact target and
//     payload: the live write guard (board, company, owners-only), the item's place against the declared board for EVERY type (S1), the column's live type (editable, in the allow-list), the live labels
//     and groups, and the drift check (`before` against what the server reads now: a difference is `changed_in_monday`, nothing proposed).
//   * the gates, in the database's order, at propose (and again at approve and claim): `not_owner`, `shape`, `not_live`, `policy`, `drafts`, `not_connected`, `board`. Every refusal text is mapped to a
//     fixed reason; an unknown text is one generic reason, never passed through (C2).
//   * C1: a proposal that cannot be approved (a gate, the step-up, a hash mismatch, an exception) is rejected on the spot by the same person (its content is purged), so a person who keeps failing is
//     never locked out by the database's limit of open proposals. The same client request id after that finds the CLOSED action (the database returns an existing action for the same id and hash, in
//     whatever state it is in): `not_saved` / `request_closed`; the page makes a new id for the next try.
//   * ONE write: the single execution claim lets exactly one caller reach the writer; after an unknown outcome the writer only looks, never sends again; a double click is one action and one request.
// The audit holds ids, the type, the hash and codes: never a name, a value or a comment (rule 6).
import { createHash, timingSafeEqual } from "node:crypto";
import { isConnectorError } from "@nichols/connectors";
import type { MondayWriteGuard, MondayReads } from "@nichols/connectors/monday-reader";
import {
  MONDAY_PAYLOAD_VERSION,
  cellMatches,
  cellText,
  columnVerdict,
  isArchiveLabel,
  itemVerdict,
  mondayProposalContent,
  parseMondayAction,
  sameText,
  statusLabels,
  toMondayValue,
  type MondayAction,
} from "@nichols/connectors/monday-write-pure";
import { MONDAY_WRITE_FAILURES, mondayFailureCodeOf, type MondayApprovedAction } from "@nichols/connectors/write";
import type { LaneBoundConnection } from "@nichols/connectors";
import type { ExecResult } from "@nichols/connectors";
import type { LaneId } from "@nichols/core";
import { MONDAY_ACTION_OF_INTENT, MONDAY_EDIT_REASONS, isMondayEditReason, mondayFooter, mondayIntentSchema, normalizeMondayText, type MondayEditIntent, type MondayEditReason, type MondayEditResult, type MondayEditStatus } from "../monday-intent";
import { audit, checkId, checkLane, type ApproveResult } from "./email";
import { hashOfRow, firstMondayRow, type MondayActionRow } from "./rows";
import { settledState } from "./email";
import type { ApprovalsPublicDeps, Rpc } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_CONNECTION = "00000000-0000-0000-0000-000000000000";

export type MondayConn = LaneBoundConnection<"monday">;
/** The approvals-only Monday writer as the executor holds it: execute once and read back. (The reconciler is handed `findWrite`, `verifyWrite` and `settleWrite` only, see reconcile-monday.ts.) */
export interface MondayWriteSurface {
  executeWrite(laneId: LaneId, conn: MondayConn, action: MondayApprovedAction): Promise<ExecResult>;
  verifyWrite(laneId: LaneId, conn: MondayConn, action: MondayApprovedAction, externalId: string): Promise<void>;
}
export type MondayEditDeps = ApprovalsPublicDeps & {
  /** The company's Monday connection (lane-bound), or null: from the connector's reader entry. */
  findConnection(laneId: LaneId): Promise<LaneBoundConnection | null>;
  /** The connector's read side: the item's place and cells, the board's live columns and groups. */
  reads: Pick<MondayReads, "itemPlaces" | "itemStates" | "boardSchema">;
  /** The board check of the write guard (spec 9.5 item 8) over the company's current settings. */
  writeGuard: Pick<MondayWriteGuard, "board">;
  loadWriteConnection(laneId: LaneId, connectionId: string): Promise<MondayConn>;
  writer: MondayWriteSurface;
  /** Counts one Monday request against the company's daily allowance (best effort). */
  meter?: (laneId: LaneId) => void;
};

/** The fixed sentence for a reason that is a writer failure code, or null (never text from Monday or from the change). */
export function mondayEditFailureText(code: string): string | null {
  return Object.hasOwn(MONDAY_WRITE_FAILURES, code) ? ((MONDAY_WRITE_FAILURES as Record<string, string>)[code] ?? null) : null;
}

const GATE_TEXTS: Readonly<Record<string, MondayEditReason>> = {
  not_owner: "not_owner",
  not_supported: "not_supported",
  shape: "shape",
  not_live: "not_live",
  policy: "policy",
  drafts: "drafts",
  not_connected: "not_connected",
  board: "board",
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
/** C2: the reason of a database refusal. The `act: <text>` token decides; a code with no text (P0002, 54000) is read as its own; anything else is one generic fixed reason. */
export function mondayReasonOf(error: { code?: string | undefined; message?: string | undefined } | null | undefined): MondayEditReason {
  const code = error?.code;
  // Errcodes whose text is not a single token come first (A3): the limit of open proposals (`act: too many pending proposals in this lane`) and the connection lookup of a proposal.
  if (code === "54000") return "too_many_pending";
  if (code === "23503") return "not_connected";
  const token = /act: ([a-z_]+)/.exec(error?.message ?? "")?.[1];
  if (token !== undefined && Object.hasOwn(GATE_TEXTS, token)) return GATE_TEXTS[token] as MondayEditReason;
  if (token !== undefined) return "refused";
  if (code === "P0002") return "not_found";
  if (code === "42501") return "not_owner";
  if (code === "22023" || code === "23514") return "shape";
  return "refused";
}
const result = (status: MondayEditStatus, actionId: string | null, reason: MondayEditReason | null): MondayEditResult => ({ status, actionId, reason });
const notSaved = (reason: MondayEditReason, actionId: string | null = null) => result("not_saved", actionId, reason);

/** Failure codes that mean the change may or may not have reached Monday (shown as "Not sure: check the board"). */
const UNKNOWN_CODES: ReadonlySet<string> = new Set(["outcome_unknown", "ambiguous_match", "verification_mismatch", "outcome_pending", "verification_unavailable"]); // and every `reconcile_*` code, below
const isUnknownCode = (code: string): boolean => UNKNOWN_CODES.has(code) || code.startsWith("reconcile_");
/** The reason of a failure code: the code itself when the page has a sentence for it; a swept action's other `reconcile_*` codes (and `reconcile_error`) are an unknown outcome; any other code is the generic refusal. */
const reasonOfFailure = (code: string): MondayEditReason => (isMondayEditReason(code) ? code : isUnknownCode(code) ? "outcome_unknown" : "refused");

/** What an `ApproveResult` of the executor is, as the page says it. */
export function mondayResultOf(r: ApproveResult): MondayEditResult {
  switch (r.status) {
    case "verified":
      return result("saved", r.actionId, null);
    case "failed":
      return isUnknownCode(r.failureCode) ? result("unknown", r.actionId, reasonOfFailure(r.failureCode)) : notSaved(reasonOfFailure(r.failureCode), r.actionId);
    case "already_in_progress":
      return result("unknown", r.actionId, "in_progress");
    case "sent_unverified":
      return result("unknown", r.actionId, "sent_unverified");
    case "outcome_pending":
      return result("unknown", r.actionId, "outcome_unknown");
  }
}

const sha256Hex = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");
const HEX64 = /^[0-9a-f]{64}$/;
function sameHash(a: string, b: string): boolean {
  if (!HEX64.test(a) || !HEX64.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** A read of Monday failed before anything was proposed: nothing was saved. */
function readFailure(e: unknown): MondayEditResult {
  if (isConnectorError(e)) {
    if (e.info.kind === "reconnect_required") return notSaved("connection_unhealthy");
    if (e.info.kind === "connection_unavailable") return notSaved("connection_unavailable");
    if (e.info.kind === "rate_limited") return notSaved("throttled");
    if (e.info.kind === "transient" || e.info.kind === "timeout") return notSaved("monday_unavailable");
  }
  return notSaved("unavailable");
}

export type MondayEditInput = {
  laneId: LaneId;
  /** The signed-in person: the proposer, the approver and the author of the comment. */
  userId: string;
  /** Their portal sign-in address (the comment footer). */
  email: string;
  /** The person's own (RLS) client's `core` rpc, from the route's `requireLane`: propose, approve and reject go through the database as THIS person. */
  rpc: Rpc;
  intent: unknown;
};

type Built = { action: MondayAction; connectionId: string };

/** Reads Monday and builds the exact action for the intent, or says why not. Never writes. */
async function buildAction(deps: MondayEditDeps, input: MondayEditInput, intent: MondayEditIntent, conn: LaneBoundConnection): Promise<Built | MondayEditResult> {
  const { laneId } = input;
  const meter = { meter: () => deps.meter?.(laneId) };
  const c = { clientRequestId: intent.clientRequestId, boardId: intent.boardId };
  // 8 (board): the company's CURRENT settings (hidden, configured here, discovery with the exact folder check, owners-only: the person is an owner, checked above)
  const gate = await deps.writeGuard.board(laneId, conn, intent.boardId, { isOwner: true, ...meter });
  if (gate.verdict === "owners_only") return notSaved("owners_only");
  if (gate.verdict === "not_enabled") return notSaved("not_connected");
  if (gate.verdict !== "ok" || gate.settings === null) return notSaved("board");
  const settings = gate.settings;

  // S1: the item (or the parent) lives on the declared board, for EVERY type, before anything is proposed
  const subject = intent.kind === "create_item" ? null : intent.kind === "create_subitem" ? intent.parentItemId : intent.itemId;
  let itemBoard = intent.boardId;
  let placeGroup: string | null = null;
  if (subject !== null) {
    const place = (await deps.reads.itemPlaces(laneId, conn, [subject], meter)).find((p) => p.itemId === subject);
    const v = itemVerdict(place, intent.boardId, { allowSubitem: intent.kind === "update" || intent.kind === "archive" || intent.kind === "comment" });
    if (v === "item_gone") return notSaved("item_gone");
    if (v === "not_on_board") return notSaved("item_not_on_board");
    if (v === "subitem_not_supported") return notSaved("subitem_not_supported");
    itemBoard = (place as { boardId: string | null }).boardId ?? "";
    placeGroup = (place as { groupId: string | null }).groupId;
    if (!/^[1-9][0-9]{0,19}$/.test(itemBoard)) return notSaved("item_gone");
  }

  switch (intent.kind) {
    case "update": {
      const schema = await deps.reads.boardSchema(laneId, conn, itemBoard, meter);
      if (!schema) return notSaved("item_gone");
      const columns = new Map(schema.columns.map((col) => [col.id, col]));
      const state = (await deps.reads.itemStates(laneId, conn, [intent.itemId], meter)).find((s) => s.id === intent.itemId);
      if (!state || (state.state !== null && state.state !== "active")) return notSaved("item_gone");
      const values: Record<string, unknown> = {};
      const before: Record<string, string> = {};
      for (const [col, input2] of Object.entries(intent.values)) {
        const column = columns.get(col);
        if (columnVerdict(column, gate.columnAllowlist) !== "ok" || column === undefined) return notSaved("column");
        const v = toMondayValue(column, input2, settings.archive_labels);
        if (!v.ok) return notSaved("value");
        values[col] = v.value;
        // drift (P-4): what the person saw against what the server reads now. A cell that already holds the INTENDED value is not drift: a repeat of a saved request finds its action (B1).
        const seen = intent.before[col] ?? "";
        if ([...seen].length > (column.type === "long_text" ? 10_000 : 2000)) return notSaved("value"); // the person's "before" cannot be longer than the cell text of its type
        if (!sameText(cellText(state.cells.get(col)), seen) && !cellMatches(column.type, v.value, state.cells.get(col))) return result("changed_in_monday", null, "changed_in_monday");
        // the stored `before` is what the person saw (normalised), so a repeat of the same request has the same hash
        before[col] = cellText({ text: seen, value: null });
      }
      if (intent.name !== undefined) {
        const seen = intent.before.name ?? "";
        if ([...seen].length > 255) return notSaved("value");
        if (!sameText(state.name, seen) && !sameText(state.name, intent.name)) return result("changed_in_monday", null, "changed_in_monday");
        before.name = cellText({ text: seen, value: null });
      }
      return { connectionId: conn.id, action: { type: "monday.item.update", ...c, itemId: intent.itemId, values, name: intent.name, before } };
    }
    case "move": {
      const schema = await deps.reads.boardSchema(laneId, conn, itemBoard, meter);
      if (!schema || !schema.groups.some((g) => g.id === intent.groupId)) return notSaved("group");
      if (placeGroup !== intent.beforeGroupId && placeGroup !== intent.groupId) return result("changed_in_monday", null, "changed_in_monday");
      return { connectionId: conn.id, action: { type: "monday.item.move", ...c, itemId: intent.itemId, groupId: intent.groupId, beforeGroupId: intent.beforeGroupId } };
    }
    case "archive": {
      const schema = await deps.reads.boardSchema(laneId, conn, itemBoard, meter);
      const col = schema?.columns.find((x) => x.id === intent.columnId);
      if (columnVerdict(col, gate.columnAllowlist) !== "ok" || col?.type !== "status") return notSaved("column");
      // the first of the company's archive labels that the board has (it is never created, spec 9.6)
      const labels = statusLabels(col.settings);
      const label = settings.archive_labels.map((name) => labels.find((l) => isArchiveLabel(l.label, [name]))).find((l) => l !== undefined);
      if (!label) return notSaved("no_archive_label");
      const state = (await deps.reads.itemStates(laneId, conn, [intent.itemId], meter)).find((s) => s.id === intent.itemId);
      if (!state || (state.state !== null && state.state !== "active")) return notSaved("item_gone");
      const raw = state.cells.get(intent.columnId)?.value;
      const numeric = typeof raw === "object" && raw !== null && typeof (raw as { index?: unknown }).index === "number" ? (raw as { index: number }).index : null;
      // "empty" is no index AND no text; text without an index is drift against null (T-381 second pass)
      const idx = numeric !== null ? numeric : (state.cells.get(intent.columnId)?.text ?? "").trim() === "" ? null : undefined;
      if (idx !== intent.beforeLabelIndex && idx !== label.index) return result("changed_in_monday", null, "changed_in_monday");
      return { connectionId: conn.id, action: { type: "monday.item.archive", ...c, itemId: intent.itemId, columnId: intent.columnId, labelIndex: label.index, beforeLabelIndex: intent.beforeLabelIndex } };
    }
    case "create_item": {
      const schema = await deps.reads.boardSchema(laneId, conn, intent.boardId, meter);
      if (!schema) return notSaved("board");
      if (!schema.groups.some((g) => g.id === intent.groupId)) return notSaved("group");
      return { connectionId: conn.id, action: { type: "monday.item.create", ...c, groupId: intent.groupId, name: intent.name } };
    }
    case "create_subitem":
      return { connectionId: conn.id, action: { type: "monday.subitem.create", ...c, parentItemId: intent.parentItemId, name: intent.name } };
    case "comment": {
      // the bytes approved are the bytes typed: the server's normalised text must hash as the browser's
      const text = normalizeMondayText(intent.text);
      if (!sameHash(sha256Hex(text), intent.textSha256)) return notSaved("text_mismatch");
      return { connectionId: conn.id, action: { type: "monday.comment.create", ...c, itemId: intent.itemId, text, footer: mondayFooter(input.email) } };
    }
  }
}

/** The state of an action as the job client reads it (`act_action_state`), or null. */
async function stateOf(job: Rpc, laneId: LaneId, actionId: string): Promise<{ status: string; failureCode: string | null } | null> {
  try {
    const { data, error } = await job("act_action_state", { p_lane: laneId, p_id: actionId });
    const row = !error && Array.isArray(data) ? (data[0] as { status?: unknown; failure_code?: unknown } | undefined) : undefined;
    return row && typeof row.status === "string" ? { status: row.status, failureCode: typeof row.failure_code === "string" ? row.failure_code : null } : null;
  } catch {
    return null;
  }
}

/** Where a request for an action that is already past `proposed` finds it (a replay, a double click): the settled state, or "being carried out". */
async function replayOf(job: Rpc, laneId: LaneId, actionId: string): Promise<MondayEditResult> {
  const st = await stateOf(job, laneId, actionId);
  if (!st) return result("unknown", actionId, "unavailable");
  switch (st.status) {
    case "verified":
      return result("saved", actionId, null);
    case "failed":
      return mondayResultOf({ status: "failed", actionId, failureCode: st.failureCode ?? "outcome_unknown" });
    case "executing": {
      const c = await job("act_claim_outcome", { p_lane: laneId, p_id: actionId });
      return result("unknown", actionId, !c.error && c.data === "sent" ? "sent_unverified" : "in_progress");
    }
    case "approved":
    case "proposed":
      return result("unknown", actionId, "in_progress");
    default: // rejected, expired, invalidated: closed without being carried out (the database returns the closed action for the same request id)
      return notSaved("request_closed", actionId);
  }
}

/** C1: closes a proposal that will not be carried out, as the same person (its content is purged by the database). Best effort: a failure leaves it to expire. */
async function closeProposal(deps: MondayEditDeps, input: MondayEditInput, actionId: string): Promise<void> {
  try {
    const { error } = await input.rpc("act_reject", { p_lane: input.laneId, p_id: actionId, p_reason: "The change was not saved" });
    if (!error) await audit(deps, input.laneId, { kind: "user", userId: input.userId }, "action.rejected", actionId, { reason: "not_approved" }).catch(() => undefined);
  } catch {
    // left to expire (one hour)
  }
}

/**
 * The one user step of a Monday edit (spec 9.3). Returns what happened as `{ status, actionId, reason }`; throws nothing a caller must interpret (a refusal is `not_saved` with its fixed reason).
 * `saved` = verified in Monday; `not_saved` = nothing was written (or a definite refusal); `changed_in_monday` = the item changed after the person opened it, nothing was proposed; `unknown` = the change
 * may or may not have reached Monday (never sent twice: the sweep looks it up).
 */
export async function runMondayEdit(deps: MondayEditDeps, input: MondayEditInput): Promise<MondayEditResult> {
  checkLane(input.laneId);
  if (typeof input.userId !== "string" || !UUID.test(input.userId) || typeof input.email !== "string" || input.email.length < 3 || input.email.length > 254 || typeof input.rpc !== "function") return notSaved("invalid");
  const parsed = mondayIntentSchema.safeParse(input.intent);
  if (!parsed.success) return notSaved("invalid");
  const intent = parsed.data;
  const { laneId } = input;
  const actor = { kind: "user" as const, userId: input.userId };

  // 2 not_owner: the database checks it again at propose
  try {
    const role = await input.rpc("has_lane_role", { p_uid: input.userId, p_lane: laneId, p_roles: ["owner"] });
    if (role.error) return notSaved("unavailable");
    if (role.data !== true) return notSaved("not_owner");
  } catch {
    return notSaved("unavailable");
  }

  // 3 - 6: the gates by name, from the company's facts (no Monday call yet)
  let conn: LaneBoundConnection | null;
  let facts: Awaited<ReturnType<MondayEditDeps["readFacts"]>>;
  try {
    conn = await deps.findConnection(laneId);
    facts = await deps.readFacts(laneId, conn?.id ?? NO_CONNECTION);
  } catch {
    return notSaved("unavailable");
  }
  if (!facts.approvalsLive) return notSaved("not_live");
  if (!facts.writeActionsAllowed.includes("monday")) return notSaved("policy");
  if (facts.storeOutboundDrafts !== true) return notSaved("drafts");
  if (conn === null || conn.provider !== "monday") return notSaved("not_connected");

  // 8, 9 and the drift check: the live write guard through the connector's read side
  let built: Built | MondayEditResult;
  try {
    built = await buildAction(deps, input, intent, conn);
  } catch (e) {
    return readFailure(e);
  }
  if ("status" in built) return built;

  const { target, payload } = mondayProposalContent(built.action);
  if (parseMondayAction(built.action.type, target, payload) === null) return notSaved("shape");
  const actionType = MONDAY_ACTION_OF_INTENT[intent.kind];
  const hash = hashOfRow({ laneId, actionType, connectionId: built.connectionId, target, payload, payloadSchemaVersion: MONDAY_PAYLOAD_VERSION });

  // propose (the same client request id is the same action; a replay finds it, in whatever state it is in)
  const job = await deps.jobRpc(laneId).catch(() => null);
  if (job === null) return notSaved("unavailable");
  let actionId: string;
  try {
    const proposed = await job("act_propose", {
      p_lane: laneId,
      p_type: actionType,
      p_connection: built.connectionId,
      p_target: target,
      p_payload: payload,
      p_version: MONDAY_PAYLOAD_VERSION,
      p_hash: hash,
      p_rationale: null,
      p_source_refs: [],
      p_proposer_kind: "user",
      p_proposer_user: input.userId,
      p_derived: false,
    });
    if (proposed.error) return notSaved(mondayReasonOf(proposed.error));
    if (typeof proposed.data !== "string" || !UUID.test(proposed.data)) return notSaved("unavailable");
    actionId = proposed.data;
  } catch {
    // The insert may have committed and its answer been lost: an unknown outcome is never a "nothing proposed". The proposal (if any) expires in an hour or is found by the same request id.
    return result("unknown", null, "unavailable");
  }
  // Ids, type and hash only: never a name, a value or a comment.
  await audit(deps, laneId, actor, "action.proposed", actionId, { action_type: actionType, connection_id: built.connectionId, hash, proposer_kind: "user", derived_from_retrieved: false }).catch(() => undefined);

  // a replay of an action that is already past `proposed` (a double click, a retry): say where it is, never start a second one
  const state = await stateOf(job, laneId, actionId);
  if (state !== null && state.status !== "proposed") return replayOf(job, laneId, actionId);

  // approve the hash just computed, as the same person (the database: AAL2, owner, the Monday step-up window, the gates, proposer-only)
  let approveError: { code?: string | undefined; message?: string | undefined } | null = null;
  try {
    const approved = await input.rpc("act_approve", { p_lane: laneId, p_id: actionId, p_hash_seen: hash });
    approveError = approved.error;
  } catch {
    approveError = { message: "approve unavailable" };
  }
  if (approveError !== null) {
    const reason = mondayReasonOf(approveError);
    // a concurrent request for the same action got there first (a double click): report where it is instead of failing
    if (reason === "in_progress") return replayOf(job, laneId, actionId);
    const now = await stateOf(job, laneId, actionId);
    if (now?.status === "approved") {
      // the approve went through and only its answer was lost: carry on (the single claim keeps it to one write)
    } else if (now?.status === "proposed" || now === null) {
      await audit(deps, laneId, actor, "action.gate_blocked", actionId, { reason }).catch(() => undefined);
      await closeProposal(deps, input, actionId); // C1
      return notSaved(reason === "refused" && now === null ? "unavailable" : reason, actionId);
    } else return replayOf(job, laneId, actionId);
  } else {
    await audit(deps, laneId, actor, "action.approved", actionId, { action_type: actionType, hash }).catch(() => undefined);
  }
  try {
    return await executeApprovedMonday(deps, laneId, actionId);
  } catch (e) {
    // the claim was refused (a gate closed between the approval and the claim, the approver is not the proposer): nothing was written
    const reason = e instanceof MondayClaimRefusal ? e.reason : "unavailable";
    return reason === "in_progress" ? replayOf(job, laneId, actionId) : notSaved(reason, actionId);
  }
}

class MondayClaimRefusal extends Error {
  override readonly name = "MondayClaimRefusal";
  constructor(readonly reason: MondayEditReason) {
    super(reason);
  }
}
class TamperError extends Error {
  override readonly name = "TamperError";
}

/** Connector error kinds from the writer that mean it refused before any request left (nothing was written). */
const DEFINITE_KINDS: ReadonlySet<string> = new Set(["forbidden", "invalid_input", "lane_mismatch", "unsupported_op", "reconnect_required", "connection_unavailable", "rate_limited", "not_found"]);
type FailureOutcome = "mismatch" | "error" | "outcome_unknown";
/** The failure to record for an error of the execute step, or `null` when the outcome is unknown and the action must stay `executing` (never a plain failure, never a second write). */
function writeFailureOf(e: unknown): { code: string; outcome: FailureOutcome } | null {
  if (e instanceof TamperError) return { code: "payload_changed", outcome: "error" };
  const code = mondayFailureCodeOf(e);
  if (code === "outcome_pending" || code === "verification_unavailable") return null;
  if (code === "ambiguous_match") return { code, outcome: "outcome_unknown" };
  if (code === "verification_mismatch") return { code, outcome: "mismatch" };
  if (code !== null && code !== "outcome_unknown") return { code, outcome: "error" };
  if (isConnectorError(e) && DEFINITE_KINDS.has(e.info.kind)) return { code: e.info.kind === "reconnect_required" ? "connection_unhealthy" : e.info.kind === "connection_unavailable" ? "connection_unavailable" : "execution_refused", outcome: "error" };
  return null;
}
function beforeFailureOf(e: unknown): { code: string; outcome: FailureOutcome } {
  if (e instanceof TamperError) return { code: "payload_changed", outcome: "error" };
  if (isConnectorError(e) && e.info.kind === "reconnect_required") return { code: "connection_unhealthy", outcome: "error" };
  if (isConnectorError(e) && e.info.kind === "connection_unavailable") return { code: "connection_unavailable", outcome: "error" };
  return { code: "execution_refused", outcome: "error" };
}

/** The approved action as the writer takes it, from the claimed (locked) row: the hash and the approver are the ones the database recorded. */
export function mondayActionOf(laneId: LaneId, row: MondayActionRow, approvedBy: string): MondayApprovedAction {
  return {
    id: row.id,
    lane_id: laneId as MondayApprovedAction["lane_id"],
    connection_id: row.connectionId,
    action_type: row.actionType,
    target: row.target as MondayApprovedAction["target"],
    payload: row.payload as MondayApprovedAction["payload"],
    payload_schema_version: row.payloadSchemaVersion,
    payload_sha256: row.payloadSha256,
    approved_by: approvedBy,
  };
}

/**
 * approved -> executing (the single claim) -> ONE write -> read back -> verified or failed. Only `runMondayEdit` calls this (a person's own, approved action); a second call finds the claim taken
 * and says so without touching Monday. A claim the database refuses throws a `MondayClaimRefusal` (nothing was written).
 */
export async function executeApprovedMonday(deps: MondayEditDeps, laneId: LaneId, actionId: string): Promise<MondayEditResult> {
  checkLane(laneId);
  checkId(actionId);
  const job = await deps.jobRpc(laneId);
  // "An unaudited action never runs": the start is written before the claim and before any external call.
  await audit(deps, laneId, { kind: "service" }, "action.execute_started", actionId, {});
  const claimed = await job("act_claim_execution", { p_lane: laneId, p_id: actionId });
  if (claimed.error) {
    const reason = mondayReasonOf(claimed.error);
    if (reason === "in_progress") return replayOf(job, laneId, actionId);
    await audit(deps, laneId, { kind: "service" }, "action.gate_blocked", actionId, { reason }).catch(() => undefined);
    throw new MondayClaimRefusal(reason);
  }
  let stage: "before" | "send" | "verify" = "before";
  let verified = false;
  let sentRecorded = false;
  let externalId: string | null = null;
  let outcome: "accepted" | "already_applied" = "accepted";
  try {
    const row = firstMondayRow(claimed.data); // inside the try: a row that cannot be read ends the claimed action as a failure (B7)
    const approvedBy = row.approvedBy;
    // Immediately before the external call: the stored content must still be what was approved, and the approver is the proposer.
    if (row.laneId !== laneId) throw new TamperError();
    if (hashOfRow(row) !== row.payloadSha256 || row.approvedHash !== row.payloadSha256) throw new TamperError();
    if (typeof approvedBy !== "string" || !UUID.test(approvedBy) || row.proposerUserId !== approvedBy) throw new TamperError();
    if (parseMondayAction(row.actionType, row.target, row.payload) === null) throw new TamperError();
    const action = mondayActionOf(laneId, row, approvedBy);
    const conn = await deps.loadWriteConnection(laneId, row.connectionId);
    stage = "send";
    const res = await deps.writer.executeWrite(laneId, conn, action);
    // executeWrite returned: the change exists (made by the write, or found by the lookup). From here nothing is a definite "not written".
    stage = "verify";
    if (res.external_id === null) throw new MondayClaimRefusal("unavailable");
    externalId = res.external_id;
    outcome = res.outcome;
    const sent = await job("act_claim_sent", { p_lane: laneId, p_id: actionId, p_external_id: externalId });
    if (sent.error) throw new MondayClaimRefusal("unavailable");
    sentRecorded = true;
    // the id the write returned is ours by construction (a lookup's id was matched on creator, name and time)
    await deps.writer.verifyWrite(laneId, conn, action, externalId);
    verified = true;
    const done = await job("act_mark_verified", { p_lane: laneId, p_id: actionId, p_external_id: externalId, p_outcome: outcome });
    if (done.error) throw new MondayClaimRefusal("unavailable");
  } catch (e) {
    // An execute that lost a race to the reconciler or the disconnect purge: the row is already finished. Report what the database says.
    const settled = await settledState(job, laneId, actionId);
    if (settled) {
      if (externalId !== null && settled.status === "failed") await audit(deps, laneId, { kind: "service" }, "action.record_failed", actionId, { external_id: externalId, failure: settled.failureCode }).catch(() => undefined);
      return mondayResultOf(settled);
    }
    if (verified) {
      // Written and read back; only recording it failed. Never turn a saved change into "failed": the row stays executing with its claim at "sent" and the sweep finishes it.
      console.error("[approvals] verified Monday change could not be recorded", { laneId, actionId });
      await audit(deps, laneId, { kind: "service" }, "action.record_failed", actionId, { external_id: externalId }).catch(() => undefined);
      return result("saved", actionId, null);
    }
    let f: { code: string; outcome: FailureOutcome } | null;
    if (stage === "before") f = beforeFailureOf(e);
    else if (stage === "verify") {
      // The change was accepted. Different content in Monday is a failure of the read-back; anything else (not there yet, a timeout, a limit, the claim not recorded) leaves the action `executing`
      // for the sweep, which reads it back by id. Never "failed", never a second write.
      if (mondayFailureCodeOf(e) === "verification_mismatch") f = { code: "verification_mismatch", outcome: "mismatch" };
      else {
        await audit(deps, laneId, { kind: "service" }, "action.verification_pending", actionId, { external_id: externalId }).catch(() => undefined);
        return sentRecorded ? result("unknown", actionId, "sent_unverified") : result("unknown", actionId, "outcome_unknown");
      }
    } else {
      f = writeFailureOf(e);
      if (f === null) {
        await audit(deps, laneId, { kind: "service" }, "action.outcome_pending", actionId, {}).catch(() => undefined);
        return result("unknown", actionId, "outcome_unknown");
      }
    }
    let marked: Awaited<ReturnType<Rpc>>;
    try {
      marked = await job("act_mark_failed", { p_lane: laneId, p_id: actionId, p_code: f.code, p_outcome: f.outcome });
    } catch {
      marked = { data: null, error: { message: "mark_failed unavailable" } };
    }
    if (marked.error) {
      const after = await settledState(job, laneId, actionId);
      if (after) return mondayResultOf(after);
      await audit(deps, laneId, { kind: "service" }, "action.failed", actionId, { failure: f.code, outcome: f.outcome }).catch(() => undefined);
      return result("unknown", actionId, "unavailable");
    }
    await audit(deps, laneId, { kind: "service" }, "action.failed", actionId, { failure: f.code, outcome: f.outcome }).catch(() => undefined);
    return mondayResultOf({ status: "failed", actionId, failureCode: f.code });
  }
  await audit(deps, laneId, { kind: "service" }, "action.verified", actionId, { outcome, external_id: externalId }).catch(() => undefined);
  return result("saved", actionId, null);
}

export { MONDAY_EDIT_REASONS };
