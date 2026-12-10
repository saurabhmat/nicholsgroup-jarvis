// Reading act.proposed_actions rows from the core.act_* functions (T-232): snake_case JSON in, a typed row out. Anything
// that is not what the database promises is `unavailable` (never a guess), and the hash is recomputed by callers.
import { computePayloadSha256 } from "@nichols/connectors/writer";
import { z } from "zod";
import { ApprovalsError } from "./errors";
import type { ActionRow } from "./types";

const json = z.record(z.string(), z.unknown());
const BaseRowSchema = z.object({
  id: z.uuid(),
  lane_id: z.string().regex(/^[A-Z]{1,8}$/),
  connection_id: z.uuid(),
  provider: z.string(),
  target: json,
  payload: json,
  payload_schema_version: z.number().int().positive(),
  payload_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  rationale: z.string().nullable(),
  source_refs: z.array(z.unknown()),
  proposer_kind: z.enum(["user", "assistant", "job"]),
  proposer_user_id: z.string().nullable(),
  derived_from_retrieved: z.boolean(),
  supersedes_id: z.string().nullable(),
  superseded_by_id: z.string().nullable(),
  status: z.enum(["proposed", "approved", "executing", "verified", "failed", "rejected", "expired", "invalidated"]),
  expires_at: z.string(),
  approved_by: z.string().nullable(),
  approved_at: z.string().nullable(),
  approved_hash: z.string().nullable(),
  executed_at: z.string().nullable(),
  verified_at: z.string().nullable(),
  result: json,
  failure_code: z.string().nullable(),
  payload_purged_at: z.string().nullable(),
  executing_at: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
const RowSchema = BaseRowSchema.extend({ action_type: z.enum(["email.send", "email.save_draft", "qbo.disconnect", "teams.chat.send", "teams.channel.post", "teams.channel.reply"]) });

/** T-381 (security review S3): a `monday.*` row. Monday edits are the proposer's own one-step action (proposed, approved and carried out inside `runMondayEdit`) and are NOT shown, approved or executed by the generic approvals list. */
export const isMondayRaw = (raw: unknown): boolean => typeof raw === "object" && raw !== null && typeof (raw as { action_type?: unknown }).action_type === "string" && (raw as { action_type: string }).action_type.startsWith("monday.");

/** T-397: a `signal.*` row. A Signal send is the person's own one-step action (proposed, approved and carried out inside `sendSignalMessage`) and is NOT shown, approved or executed by the generic approvals list. */
export const isSignalRaw = (raw: unknown): boolean => typeof raw === "object" && raw !== null && typeof (raw as { action_type?: unknown }).action_type === "string" && (raw as { action_type: string }).action_type.startsWith("signal.");

/** The fields every action row has, as the app names them (the action type is added by the caller: the generic types and the Monday types are read by different parsers). */
function fieldsOf(r: z.infer<typeof BaseRowSchema>): Omit<ActionRow, "actionType"> {
  return {
    id: r.id,
    laneId: r.lane_id,
    connectionId: r.connection_id,
    provider: r.provider,
    target: r.target,
    payload: r.payload,
    payloadSchemaVersion: r.payload_schema_version,
    payloadSha256: r.payload_sha256,
    rationale: r.rationale,
    sourceRefs: r.source_refs,
    proposerKind: r.proposer_kind,
    proposerUserId: r.proposer_user_id,
    derivedFromRetrieved: r.derived_from_retrieved,
    supersedesId: r.supersedes_id,
    supersededById: r.superseded_by_id,
    status: r.status,
    expiresAt: r.expires_at,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    approvedHash: r.approved_hash,
    executedAt: r.executed_at,
    verifiedAt: r.verified_at,
    result: r.result,
    failureCode: r.failure_code,
    payloadPurgedAt: r.payload_purged_at,
    executingAt: r.executing_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toRow(raw: unknown): ActionRow {
  const parsed = RowSchema.safeParse(raw);
  if (!parsed.success) throw new ApprovalsError("unavailable");
  return { ...fieldsOf(parsed.data), actionType: parsed.data.action_type };
}

/** One row from a function result that is a composite (object) or a set (array of one). */
export function firstRow(data: unknown): ActionRow {
  const item = Array.isArray(data) ? data[0] : data;
  return toRow(item);
}

/**
 * The rows of a list. A `monday.*` row is left out (T-381 security review S3, decided: filtered on the server, not shown read-only): the list readers (`listApprovals`, so the owners' approvals page and the
 * email reply state) must keep answering when one Monday row is among the newest 50, and a Monday row has nothing to approve there. The row is skipped before it is parsed, so nothing of its content is read.
 */
export function rowsOf(data: unknown): ActionRow[] {
  if (!Array.isArray(data)) throw new ApprovalsError("unavailable");
  return data.filter((r) => !isMondayRaw(r) && !isSignalRaw(r)).map(toRow);
}

const MondayRowSchema = BaseRowSchema.extend({ action_type: z.enum(["monday.item.update", "monday.item.move", "monday.item.archive", "monday.item.create", "monday.subitem.create", "monday.comment.create"]) });
/** A `monday.*` action row as `runMondayEdit` and the Monday reconciler read it (and nothing else reads one). */
export type MondayActionRow = Omit<ActionRow, "actionType"> & { actionType: (typeof MondayRowSchema)["shape"]["action_type"]["options"][number] };
export function toMondayRow(raw: unknown): MondayActionRow {
  const parsed = MondayRowSchema.safeParse(raw);
  if (!parsed.success) throw new ApprovalsError("unavailable");
  return { ...fieldsOf(parsed.data), actionType: parsed.data.action_type };
}
export function firstMondayRow(data: unknown): MondayActionRow {
  return toMondayRow(Array.isArray(data) ? data[0] : data);
}

const SignalRowSchema = BaseRowSchema.extend({ action_type: z.literal("signal.message.send") });
/** A `signal.message.send` action row as `sendSignalMessage` and the Signal reconciler read it (and nothing else reads one). */
export type SignalActionRow = Omit<ActionRow, "actionType"> & { actionType: "signal.message.send" };
export function toSignalRow(raw: unknown): SignalActionRow {
  const parsed = SignalRowSchema.safeParse(raw);
  if (!parsed.success) throw new ApprovalsError("unavailable");
  return { ...fieldsOf(parsed.data), actionType: parsed.data.action_type };
}
export function firstSignalRow(data: unknown): SignalActionRow {
  return toSignalRow(Array.isArray(data) ? data[0] : data);
}

/** The JCS hash of a stored row's content, as defined in docs/specs/approvals.md §4 (the connector computes it the same way). */
export function hashOfRow(row: Pick<ActionRow, "laneId" | "connectionId" | "target" | "payload" | "payloadSchemaVersion"> & { actionType: string }): string {
  return computePayloadSha256({
    lane_id: row.laneId,
    action_type: row.actionType,
    connection_id: row.connectionId,
    target: row.target as never,
    payload: row.payload as never,
    payload_schema_version: row.payloadSchemaVersion,
  });
}
