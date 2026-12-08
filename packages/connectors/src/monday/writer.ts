// The approvals-only Monday writer (T-381; docs/specs/tasks-monday.md 9.1, 9.3 - 9.6, 13.4): the six `monday.*` actions. A `ConnectorWriter` that only the approvals module may execute (rule 5: proposal ->
// the person approves the exact payload -> execute once -> verify -> audit). It is built only in ./writer-entry.ts and exported only through the connectors write subpath; nothing here is reachable from a
// route, page, job or tool.
//
// Before ANY request, in this order (`prepareMondayWrite`): lane and connection brand, provider, the action's lane, connection and type, the approver and action ids, the payload hash (constant time), the
// target and payload schemas (`./action-schema.ts`), then the Monday guard (authoritative row, status, `monday.enabled`: no token read). `executeWrite` adds the approvals database's open execution claim,
// then the live write guard AGAIN with the company's current settings (`./write-guard.ts`): the board (hidden, configured or joined by discovery with the exact folder check, owners-only), the item's place
// (S1: the item or parent must live on the declared board, for EVERY type, because Monday's mutations take only an item id), and the column (exists on the item's own board, editable type, allow-list).
//
// ONE mutation per action. A write is not idempotent at Monday (no dedupe key; a repeat after a timeout can write or create twice), so `executeWrite` sends exactly one request with `retry: false` (the write
// client adds no transport retry), and an action id this process already sent is refused. After a timeout, a network error, a 5xx or an answer that carries no id the outcome is UNKNOWN and the write is
// NEVER sent again; it is read back or looked up (spec 9.4):
//   update, move, archive : read the item back. Equal to the payload = it was written (`already_applied`); still equal to `before` = the action stays `executing` (`outcome_pending`); anything else =
//                           `verification_mismatch`.
//   item, subitem create  : look in the target group (or the parent's subitems) for the connection's Monday user's item with the same name created since the claim minus 2 minutes, never one another action of the
//                           connection recorded as its own. Exactly one = `already_applied`, two or more = `ambiguous_match`, none = stays `executing`.
//   comment               : the item's newest updates, same rule (creator, plain text equal to the approved text and footer).
// Definite refusals (Monday answered 4xx or a GraphQL error without applying it) are fixed codes and never look anything up: nothing was written.
//
// Rule 6: no name, value or comment text is ever logged, put in an error or returned: errors carry the fixed sentences below, logs carry ids and the action type.
import { timingSafeEqual } from "node:crypto";
import type { LaneId } from "@nichols/core";
import { ConnectorError, isConnectorError } from "../contract/errors";
import { assertLaneBound, type LaneBoundConnection } from "../contract/lane-bound";
import type { ExecResult } from "../contract/schemas";
import { computePayloadSha256, type ApprovedActionShape, type ConnectorWriter } from "../contract/writer";
import { connectorLog, type ConnectorLogger } from "../log/index";
import type { ActionClaimReader } from "../vault/write-policy";
import { mondayComparable, mondayCommentBody, MONDAY_ACTION_TYPES, parseMondayAction, type MondayAction } from "./action-schema";
import { MONDAY_PROVIDER, MONDAY_UPDATES_LIMIT } from "./constants";
import { MONDAY_UNREADABLE_CODE } from "./errors";
import { assertMondayConnection, type GuardedMondayConnection, type MondayGuard } from "./guard";
import { statusLabels, isArchiveLabel } from "./pure";
import type { MondayReads } from "./reader";
import { cellMatches, cellText, sameText, valueFitsType } from "./values";
import { columnVerdict, createMondayWriteGuard, itemVerdict } from "./write-guard";
import { createdId, type MondayMutation, type MondayWriteClient } from "./write-client";

export { MONDAY_ACTION_TYPES };

/** The failure codes of a Monday write (`act.proposed_actions.failure_code`) and the one fixed sentence of each. The page shows these; none contains a Monday value, name or comment. */
export const MONDAY_WRITE_FAILURES = Object.freeze({
  target_changed: "This changed in Monday after you opened it, so nothing was saved. Reload and try again",
  target_gone: "This item, group or board is no longer in Monday, so nothing was saved",
  board_mismatch: "This item is not on the board it was opened from, so nothing was saved",
  not_allowed: "This board or column cannot be changed from the portal, so nothing was saved",
  column_refused: "This column cannot be changed from the portal, so nothing was saved",
  group_not_found: "This group is not on the board, so nothing was saved",
  no_archive_label: "This board's Status has no Archive label. Add it in Monday to archive here",
  write_rejected: "Monday did not accept this change, so nothing was saved",
  not_permitted: "Your Monday user may not make this change, so nothing was saved",
  throttled: "Monday is limiting requests or its daily limit is reached, so nothing was saved. Try again later",
  monday_unavailable: "Monday did not answer, so nothing was saved. Try again",
  connection_unhealthy: "The Monday token needs to be replaced, so nothing was saved. Replace it in Settings",
  execution_refused: "This change could not be saved, so nothing was saved",
  verification_mismatch: "Saved, but Monday shows something different; check the board",
  ambiguous_match: "More than one matching entry was found in Monday; check the board",
  outcome_unknown: "Not sure it reached Monday: check the board before doing it again",
  /** The disconnect purge of an executing action (a code every layer treats as an unknown outcome: `reconcile_` prefix). */
  reconcile_connection_disconnected: "The Monday connection was removed while this was being saved; it may have reached Monday. Check the board before doing it again",
  connection_disconnected: "The Monday connection was removed before this was saved, so nothing was saved",
  connection_unavailable: "Monday is not available for this company right now, so nothing was saved",
  expired: "This change expired before it was saved, so nothing was saved. Try again",
  /** Not a final state: nothing found yet, so the action stays `executing` and the sweep looks again. */
  outcome_pending: "The change may not have reached Monday yet; it is being checked",
  /** The read-back could not run (the change was accepted): stays `executing` for the sweep. */
  verification_unavailable: "The change was sent, but Monday could not be asked about it yet",
} as const);
export type MondayWriteFailureCode = keyof typeof MONDAY_WRITE_FAILURES;
const MESSAGE_TO_CODE: ReadonlyMap<string, MondayWriteFailureCode> = new Map((Object.entries(MONDAY_WRITE_FAILURES) as [MondayWriteFailureCode, string][]).map(([c, m]) => [m, c]));
/** The failure code of an error this writer threw (by its fixed message), or null for any other error. */
export function mondayFailureCodeOf(e: unknown): MondayWriteFailureCode | null {
  return isConnectorError(e) ? (MESSAGE_TO_CODE.get(e.info.message) ?? null) : null;
}
type Kind = "invalid_input" | "forbidden" | "not_found" | "rate_limited" | "reconnect_required" | "provider_error" | "timeout" | "connection_unavailable" | "transient";
const KIND_OF_CODE: Record<MondayWriteFailureCode, Kind> = {
  target_changed: "invalid_input",
  target_gone: "not_found",
  board_mismatch: "forbidden",
  not_allowed: "forbidden",
  column_refused: "forbidden",
  group_not_found: "not_found",
  no_archive_label: "invalid_input",
  write_rejected: "invalid_input",
  not_permitted: "forbidden",
  throttled: "rate_limited",
  monday_unavailable: "transient",
  connection_unhealthy: "reconnect_required",
  execution_refused: "forbidden",
  verification_mismatch: "provider_error",
  ambiguous_match: "provider_error",
  outcome_unknown: "provider_error",
  reconcile_connection_disconnected: "provider_error",
  connection_disconnected: "connection_unavailable",
  connection_unavailable: "connection_unavailable",
  expired: "invalid_input",
  outcome_pending: "timeout",
  verification_unavailable: "timeout",
};
const fail = (code: MondayWriteFailureCode) => new ConnectorError({ kind: KIND_OF_CODE[code], message: MONDAY_WRITE_FAILURES[code] });
const refused = (message: string) => new ConnectorError({ kind: "invalid_input", message });

/** The approver is carried explicitly, as for email and Teams. */
export type MondayApprovedAction = ApprovedActionShape & { readonly approved_by: string };
/** Where to look: items and updates created at or after `since` (an ISO instant: the claim time minus the allowance). Absent: the last 24 hours. */
export type MondayLookupWindow = { since?: string | undefined };

/** Created items are looked for from this long before the claim (spec 9.4: Monday's clock and ours may differ; a slow request). */
export const MONDAY_LOOKUP_SKEW_MS = 2 * 60_000;
/** The lookup and read-back window of an action claimed at `executingAt` (an ISO instant). Empty when the time is unknown. One definition for the executor and the sweep. */
export function mondayLookupWindow(executingAt: string | null | undefined): MondayLookupWindow {
  const ms = executingAt ? Date.parse(executingAt) : Number.NaN;
  return Number.isNaN(ms) ? {} : { since: new Date(ms - MONDAY_LOOKUP_SKEW_MS).toISOString() };
}
const LOOKUP_DEFAULT_MS = 24 * 3600_000;
const MAX_FOUND = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTERNAL_ID = /^[1-9][0-9]{0,19}$/;

export type ReadbackDeps = {
  /** The Monday guard (authoritative row, status, `monday.enabled`): reads no token. */
  guard: MondayGuard;
  /** The guarded read client of Monday (reads only). */
  reads: MondayReads;
  /** Counts one request against the company's daily call allowance (best effort). */
  meter?: (laneId: LaneId) => void;
  /** Which of these ids another action of the connection already recorded as its own (ids only): a lookup never takes an earlier create as this one. */
  claimed?: { claimedExternalIds(laneId: LaneId, connectionId: string, exceptActionId: string, ids: readonly string[]): Promise<string[]> };
  logger?: ConnectorLogger;
  now?: () => number;
};
export type MondayWriterDeps = ReadbackDeps & {
  /** The allow-listed mutation client. */
  write: MondayWriteClient;
  /** The approvals database's check that this action is executing with an open claim. */
  claims: Pick<ActionClaimReader, "claimOpen">;
  sleep?: (ms: number) => Promise<void>;
  /** Pause before the lookup that follows an unknown outcome (Monday may need a moment to show a new item). Default 1000. */
  lookupPauseMs?: number;
};

function assertPayloadHash(action: MondayApprovedAction): void {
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

export type PreparedMondayWrite = {
  /** What the guard approved for this call (authoritative row, the company's current settings). */
  readonly g: GuardedMondayConnection;
  readonly action: MondayAction;
  readonly approvedBy: string;
};

/** Every check that must pass before Monday is asked anything or told anything. Throws a ConnectorError and sends nothing. Reads no token. */
export async function prepareMondayWrite(deps: Pick<ReadbackDeps, "guard">, laneId: LaneId, conn: LaneBoundConnection<typeof MONDAY_PROVIDER>, action: MondayApprovedAction): Promise<PreparedMondayWrite> {
  assertLaneBound(laneId, conn);
  assertMondayConnection(conn);
  if (typeof action !== "object" || action === null) throw refused("The approved action is not valid");
  if (action.lane_id !== laneId || action.connection_id !== conn.id) throw new ConnectorError({ kind: "lane_mismatch", message: "The approved action is for another lane or connection" });
  if (!(MONDAY_ACTION_TYPES as readonly string[]).includes(action.action_type)) throw new ConnectorError({ kind: "unsupported_op", message: "Unsupported Monday action" });
  if (typeof action.approved_by !== "string" || !UUID.test(action.approved_by)) throw refused("The approving user is required");
  if (typeof action.id !== "string" || !UUID.test(action.id)) throw refused("The action id is not valid");
  assertPayloadHash(action);
  const parsed = parseMondayAction(action.action_type, action.target, action.payload);
  if (parsed === null) throw refused("The approved change is not valid");
  const g = await deps.guard(laneId, conn);
  if (g.conn.id !== conn.id) throw new ConnectorError({ kind: "lane_mismatch", message: "Connection row does not match" });
  return { g, action: parsed, approvedBy: action.approved_by.toLowerCase() };
}

/** What a write is compared with after an unknown outcome: it is there, it is still as before, or it is something else. */
export type ReadBack = "applied" | "unchanged" | "different";

/** The read-only half of the writer (read-back, lookups): what the reconciler holds. It has no `executeWrite` and no write client. */
export interface MondayReadback {
  /** Reads the result back by its id and compares it with the approved payload. Throws `verification_mismatch` on a difference, a `not_found` ConnectorError when it is not (yet) there, and whatever the read raised otherwise. */
  verifyWrite(laneId: LaneId, conn: LaneBoundConnection<typeof MONDAY_PROVIDER>, action: MondayApprovedAction, externalId: string): Promise<void>;
  /** Creates and comments only: the ids of the connection's Monday user's matching entries since `window.since` (at most 5), minus any another action recorded. Writes nothing. */
  findWrite(laneId: LaneId, conn: LaneBoundConnection<typeof MONDAY_PROVIDER>, action: MondayApprovedAction, window?: MondayLookupWindow): Promise<string[]>;
  /** Update, move and archive only: is the change there, still as before, or something else. Writes nothing. */
  settleWrite(laneId: LaneId, conn: LaneBoundConnection<typeof MONDAY_PROVIDER>, action: MondayApprovedAction): Promise<ReadBack>;
}

export interface MondayWriter extends ConnectorWriter<MondayApprovedAction, typeof MONDAY_PROVIDER>, MondayReadback {}
/** What the reconciler may hold: look up and read back, never `executeWrite`. */
export type MondayReconciler = MondayReadback;

/** The Monday user id of a connection (`<account id>:<user id>`, set at connect time), or null. */
const mondayUserOf = (conn: { external_account_id: string }): string | null => {
  const m = /^[0-9]{1,20}:([0-9]{1,20})$/.exec(conn.external_account_id);
  return m ? (m[1] as string) : null;
};

export function createMondayReadback(deps: ReadbackDeps) {
  const nowMs = () => (deps.now ?? Date.now)();
  const meter = (laneId: LaneId) => ({ meter: () => deps.meter?.(laneId) });

  const itemOf = async (laneId: LaneId, conn: unknown, id: string) => (await deps.reads.itemStates(laneId, conn, [id], meter(laneId))).find((s) => s.id === id);
  const placeOf = async (laneId: LaneId, conn: unknown, id: string) => (await deps.reads.itemPlaces(laneId, conn, [id], meter(laneId))).find((p) => p.itemId === id);
  const sinceOf = (window: MondayLookupWindow | undefined): number => {
    const ms = window?.since !== undefined ? Date.parse(window.since) : Number.NaN;
    return Number.isNaN(ms) ? nowMs() - LOOKUP_DEFAULT_MS : ms;
  };
  const notFound = () => new ConnectorError({ kind: "not_found", message: "The change was not found in Monday" });

  /** The type of each column of the item's own board, by id. */
  async function typesOf(laneId: LaneId, conn: unknown, boardId: string): Promise<Map<string, { id: string; type: string; settings: unknown }>> {
    const schema = await deps.reads.boardSchema(laneId, conn, boardId, meter(laneId));
    if (!schema) throw notFound();
    return new Map(schema.columns.map((c) => [c.id, c]));
  }

  async function settle(laneId: LaneId, conn: LaneBoundConnection<typeof MONDAY_PROVIDER>, p: PreparedMondayWrite): Promise<ReadBack> {
    const a = p.action;
    if (a.type === "monday.item.move") {
      const place = await placeOf(laneId, conn, a.itemId);
      if (!place) throw notFound();
      return place.groupId === a.groupId ? "applied" : place.groupId === a.beforeGroupId ? "unchanged" : "different";
    }
    if (a.type === "monday.item.archive") {
      const it = await itemOf(laneId, conn, a.itemId);
      if (!it) throw notFound();
      const idx = statusOf(it.cells.get(a.columnId));
      return idx === a.labelIndex ? "applied" : idx === a.beforeLabelIndex ? "unchanged" : "different";
    }
    if (a.type === "monday.item.update") {
      const it = await itemOf(laneId, conn, a.itemId);
      if (!it) throw notFound();
      const board = it.boardId;
      if (board === null) throw notFound();
      const columns = await typesOf(laneId, conn, board);
      let allApplied = true;
      let allBefore = true;
      for (const [col, expected] of Object.entries(a.values)) {
        const type = columns.get(col)?.type ?? "";
        if (!cellMatches(type, expected, it.cells.get(col), { before: a.before[col] })) allApplied = false;
        if (!sameText(cellText(it.cells.get(col)), a.before[col] ?? "")) allBefore = false;
      }
      if (a.name !== undefined) {
        if (!sameText(it.name, a.name)) allApplied = false;
        if (!sameText(it.name, a.before.name ?? "")) allBefore = false;
      }
      return allApplied ? "applied" : allBefore ? "unchanged" : "different";
    }
    throw refused("This change has no read-back by state");
  }

  /** Creates and comments: the matching entries since `sinceMs`. */
  async function lookup(laneId: LaneId, conn: LaneBoundConnection<typeof MONDAY_PROVIDER>, p: PreparedMondayWrite, actionId: string, sinceMs: number): Promise<string[]> {
    let complete = true;
    const a = p.action;
    const me = mondayUserOf(conn);
    if (me === null) throw refused("The Monday user of this connection is not known");
    const ids: string[] = [];
    const take = (id: string, createdAt: string | null, creatorId: string | null, state: string | null) => {
      const created = createdAt === null ? Number.NaN : Date.parse(createdAt);
      if (Number.isNaN(created) || created < sinceMs || creatorId !== me || (state !== null && state !== "active")) return;
      if (ids.length < MAX_FOUND) ids.push(id);
    };
    if (a.type === "monday.item.create") {
      // No order is assumed (Monday's `items_page` order is not confirmed), so the whole group is read, up to the page cap; `complete` says whether it was.
      const page = await deps.reads.groupItems(laneId, conn, a.boardId, a.groupId, meter(laneId));
      complete = page.complete;
      for (const i of page.items) if (sameText(i.name, a.name)) take(i.id, i.createdAt, i.creatorId, i.state);
    } else if (a.type === "monday.subitem.create") {
      const subs = await deps.reads.subitemsOf(laneId, conn, a.parentItemId, meter(laneId));
      if (!subs.found) throw notFound();
      for (const i of subs.items) if (sameText(i.name, a.name)) take(i.id, i.createdAt, i.creatorId, i.state);
    } else if (a.type === "monday.comment.create") {
      const want = mondayComparable(`${a.text} ${a.footer}`);
      const updates = await deps.reads.updates(laneId, conn, a.itemId, meter(laneId));
      // Monday's `updates(limit)` order is not confirmed (newest first assumed): a full page may have cut the one we look for
      if (updates.length >= MONDAY_UPDATES_LIMIT) complete = false;
      for (const u of updates) {
        if (mondayComparable(u.text) === want) take(u.id, u.createdAt || null, u.creator?.id ?? null, null);
      }
    } else throw refused("This change has no lookup");
    let found = ids;
    if (ids.length > 0 && deps.claimed !== undefined) {
      const taken = new Set(await deps.claimed.claimedExternalIds(laneId, conn.id, actionId, ids));
      found = ids.filter((id) => !taken.has(id));
    }
    // A6: when the pages were cut, ONE match proves nothing (a second one may be on a page not read): undecided, never `already_applied`. Two or more are ambiguous whatever the cut.
    if (!complete && found.length === 1) throw fail("outcome_pending");
    return found;
  }

  const readback: MondayReadback = {
    async settleWrite(laneId, conn, action) {
      const p = await prepareMondayWrite(deps, laneId, conn, action);
      return settle(laneId, conn, p);
    },
    async findWrite(laneId, conn, action, window) {
      const p = await prepareMondayWrite(deps, laneId, conn, action);
      return lookup(laneId, conn, p, action.id, sinceOf(window));
    },
    async verifyWrite(laneId, conn, action, externalId) {
      const p = await prepareMondayWrite(deps, laneId, conn, action);
      if (typeof externalId !== "string" || !EXTERNAL_ID.test(externalId)) throw refused("The Monday id is not valid");
      const a = p.action;
      const mismatch = () => fail("verification_mismatch");
      const log = (deps.logger ?? connectorLog).child({ laneId, provider: MONDAY_PROVIDER, connectionId: conn.id });
      log.info("monday.write.read_back", { laneId, actionType: a.type });
      if (a.type === "monday.item.update" || a.type === "monday.item.move" || a.type === "monday.item.archive") {
        if (externalId !== a.itemId) throw mismatch();
        if ((await settle(laneId, conn, p)) !== "applied") throw mismatch();
        return;
      }
      if (a.type === "monday.comment.create") {
        const me = mondayUserOf(conn);
        const u = (await deps.reads.updates(laneId, conn, a.itemId, meter(laneId))).find((x) => x.id === externalId);
        if (!u) throw notFound();
        if (me === null || u.creator?.id !== me) throw mismatch();
        if (mondayComparable(u.text) !== mondayComparable(`${a.text} ${a.footer}`)) throw mismatch();
        return;
      }
      // item and subitem create: the new item by its id
      const it = await itemOf(laneId, conn, externalId);
      if (!it) throw notFound();
      if (it.state !== null && it.state !== "active") throw mismatch();
      if (!sameText(it.name, a.name)) throw mismatch();
      if (a.type === "monday.item.create") {
        if (it.boardId !== a.boardId || it.groupId !== a.groupId || it.parentItemId !== null) throw mismatch();
      } else if (it.parentItemId !== a.parentItemId) throw mismatch();
      // No clock comparison here: an id FOUND by the lookup was already filtered by creator and time there; the id a mutation just returned is ours by construction.
    },
  };
  return { readback, itemOf, placeOf, typesOf, meter };
}

/** The status a cell holds, for the archive compare: its index; null when EMPTY (no index AND no text); undefined when it has text but no index (not empty, not a known label: always drift). */
const statusOf = (cell: { value?: unknown; text?: string | null } | undefined): number | null | undefined => {
  const i = indexOf(cell?.value);
  if (i !== null) return i;
  return (cell?.text ?? "").trim() === "" ? null : undefined;
};
const indexOf = (v: unknown): number | null => (typeof v === "object" && v !== null && typeof (v as { index?: unknown }).index === "number" ? (v as { index: number }).index : null);

export function createMondayWriter(deps: MondayWriterDeps): MondayWriter {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nowMs = () => (deps.now ?? Date.now)();
  const baseLog = deps.logger ?? connectorLog;
  const { readback, itemOf, placeOf, typesOf, meter } = createMondayReadback(deps);
  const guard = createMondayWriteGuard({ guard: deps.guard, reads: deps.reads });
  /** Action ids this process has already sent to Monday (at most one mutation per action here, whatever else is true). Bounded. */
  const attempted = new Set<string>();

  /** The failure code when the mutation certainly did not apply, else null (the outcome is unknown). Decided by the error's kind and HTTP status, never by a text. */
  function definiteCode(e: unknown): MondayWriteFailureCode | null {
    if (!isConnectorError(e)) return null;
    const i = e.info;
    switch (i.kind) {
      case "reconnect_required":
        return "connection_unhealthy";
      case "connection_unavailable":
        return "connection_unavailable";
      case "rate_limited":
        return "throttled";
      case "forbidden":
        return "not_permitted";
      case "not_found":
        return "target_gone";
      case "invalid_input":
      case "lane_mismatch":
      case "unsupported_op":
        return "execution_refused";
      case "provider_error": {
        // Definite only when Monday NAMED an error and applied nothing: a real 4xx status, or a parsed GraphQL error item (a code) inside a 2xx answer. A 2xx whose body could not be read, an answer with
        // no status, a 5xx or an error with no code is an unknown outcome (T-381 A1, B8).
        const st = i.http_status;
        if (typeof st !== "number") return null;
        if (st >= 400 && st < 500) return "write_rejected";
        if (st >= 200 && st < 300 && typeof i.provider_error_code === "string" && i.provider_error_code !== MONDAY_UNREADABLE_CODE) return "write_rejected";
        return null;
      }
      default:
        return null; // timeout, transient, anything else: it may have been processed
    }
  }

  /** A failure BEFORE the mutation: nothing was sent. A refusal keeps its meaning; an infrastructure failure (a read of Monday) is "Monday did not answer". */
  function beforeFailure(e: unknown): ConnectorError {
    if (isConnectorError(e)) {
      const own = mondayFailureCodeOf(e);
      if (own !== null) return e;
      if (e.info.kind === "forbidden") return fail("execution_refused"); // a brand or guard refusal of ours, not Monday's answer to a write
      const code = definiteCode(e);
      if (code !== null && code !== "write_rejected") return fail(code);
      if (e.info.kind === "transient" || e.info.kind === "timeout") return fail("monday_unavailable");
    }
    return fail("execution_refused");
  }

  const executeWrite: MondayWriter["executeWrite"] = async (laneId, conn, action) => {
    let step: { op: MondayMutation; variables: Record<string, unknown>; target: string; skip?: ExecResult } | undefined;
    let p: PreparedMondayWrite;
    try {
      p = await prepareMondayWrite(deps, laneId, conn, action);
    } catch (e) {
      throw beforeFailure(e);
    }
    // Defence in depth: whoever holds this writer, nothing is sent unless the approvals database has this exact action approved (same hash, same approver) and claimed with nothing sent yet.
    if (!(await deps.claims.claimOpen(laneId, action.id, action.payload_sha256, action.approved_by))) {
      throw new ConnectorError({ kind: "forbidden", message: "This action is not approved and claimed for execution" });
    }

    const started = nowMs();
    const executedAt = () => new Date(nowMs()).toISOString();
    const a = p.action;
    try {
      // ---- the live write guard, with the company's CURRENT settings (9.5 items 8 and 9)
      // The database lets only an owner approve and claim a monday.* action (act.write_roles, re-checked at the claim) and the claim's approver must be the proposer, so the person is an owner here.
      const gate = await guard.board(laneId, conn, a.boardId, { isOwner: true, ...meter(laneId) });
      if (gate.verdict !== "ok") throw fail("not_allowed");
      const settings = gate.settings;
      if (settings === null) throw fail("not_allowed");
      const applied = (itemId: string): ExecResult => ({ outcome: "already_applied", external_id: itemId, executed_at: executedAt(), provider_tid: null });

      if (a.type === "monday.item.create") {
        const schema = await deps.reads.boardSchema(laneId, conn, a.boardId, meter(laneId));
        if (!schema) throw fail("target_gone");
        if (!schema.groups.some((g) => g.id === a.groupId)) throw fail("group_not_found");
        step = { op: "createItem", variables: { board: a.boardId, group: a.groupId, name: a.name }, target: "" };
      } else {
        const subjectId = a.type === "monday.subitem.create" ? a.parentItemId : a.itemId;
        // S1: the item (or parent) must live on the declared board, for EVERY type, before anything is sent.
        const place = await placeOf(laneId, conn, subjectId);
        const v = itemVerdict(place, a.boardId, { allowSubitem: a.type === "monday.item.update" || a.type === "monday.item.archive" || a.type === "monday.comment.create" });
        if (v === "item_gone") throw fail("target_gone");
        if (v === "not_on_board") throw fail("board_mismatch");
        if (v === "subitem_not_supported") throw fail("not_allowed");
        const itemBoard = (place as { boardId: string | null }).boardId;
        if (itemBoard === null || !/^[1-9][0-9]{0,19}$/.test(itemBoard)) throw fail("target_gone");

        if (a.type === "monday.comment.create") {
          step = { op: "createUpdate", variables: { item: a.itemId, body: mondayCommentBody(a.text, a.footer) }, target: "" };
        } else if (a.type === "monday.subitem.create") {
          step = { op: "createSubitem", variables: { parent: a.parentItemId, name: a.name }, target: "" };
        } else if (a.type === "monday.item.move") {
          const schema = await deps.reads.boardSchema(laneId, conn, itemBoard, meter(laneId));
          if (!schema || !schema.groups.some((g) => g.id === a.groupId)) throw fail("group_not_found");
          const place2 = place as { groupId: string | null };
          if (place2.groupId === a.groupId) step = { op: "moveToGroup", variables: {}, target: a.itemId, skip: applied(a.itemId) };
          else if (place2.groupId !== a.beforeGroupId) throw fail("target_changed");
          else step = { op: "moveToGroup", variables: { item: a.itemId, group: a.groupId }, target: a.itemId };
        } else if (a.type === "monday.item.archive") {
          const columns = await typesOf(laneId, conn, itemBoard);
          const col = columns.get(a.columnId);
          const cv = columnVerdict(col, gate.columnAllowlist);
          if (cv !== "ok" || col?.type !== "status") throw fail("column_refused");
          const label = statusLabels(col.settings).find((l) => l.index === a.labelIndex);
          // The Archive label must exist on this board and be one of the company's archive labels: it is never created (spec 9.6).
          if (!label || !isArchiveLabel(label.label, settings.archive_labels)) throw fail("no_archive_label");
          const it = await itemOf(laneId, conn, a.itemId);
          if (!it) throw fail("target_gone");
          const idx = statusOf(it.cells.get(a.columnId));
          if (idx === a.labelIndex) step = { op: "changeSimple", variables: {}, target: a.itemId, skip: applied(a.itemId) };
          else if (idx !== a.beforeLabelIndex) throw fail("target_changed");
          else step = { op: "changeSimple", variables: { board: itemBoard, item: a.itemId, column: a.columnId, value: label.label }, target: a.itemId };
        } else {
          // update: the columns exist on the item's own board and are editable; the item still holds what the person saw
          const columns = await typesOf(laneId, conn, itemBoard);
          for (const col of Object.keys(a.values)) if (columnVerdict(columns.get(col), gate.columnAllowlist) !== "ok") throw fail("column_refused");
          // A4: the stored value must fit the column's LIVE type (it may have changed since the proposal), and a status value is never the Archive label (archiving is its own action).
          for (const [col, value] of Object.entries(a.values)) {
            const c = columns.get(col);
            if (!c || !valueFitsType(c.type, value)) throw fail("column_refused");
            if (c.type === "status" && Object.keys(value as object).length > 0) {
              const label = statusLabels(c.settings).find((l) => l.index === (value as { index: number }).index);
              if (!label || isArchiveLabel(label.label, settings.archive_labels)) throw fail("target_changed");
            }
          }
          const it = await itemOf(laneId, conn, a.itemId);
          if (!it || (it.state !== null && it.state !== "active")) throw fail("target_gone");
          for (const col of Object.keys(a.values)) if (!sameText(cellText(it.cells.get(col)), a.before[col] ?? "")) throw fail("target_changed");
          if (a.name !== undefined && !sameText(it.name, a.before.name ?? "")) throw fail("target_changed");
          const values = { ...a.values, ...(a.name === undefined ? {} : { name: a.name }) };
          step = { op: "changeValues", variables: { board: itemBoard, item: a.itemId, values: JSON.stringify(values) }, target: a.itemId };
        }
      }
    } catch (e) {
      throw beforeFailure(e);
    }
    if (step.skip) return step.skip;
    // At most one mutation per action in this process (whether the earlier attempt applied is not known here: an unknown-outcome answer, never "nothing was sent"). Recorded only now that a mutation is
    // about to be sent, so a refusal before it never blocks a later honest attempt (B7).
    if (attempted.has(action.id)) throw fail("outcome_pending");
    attempted.add(action.id);
    if (attempted.size > 5000) attempted.delete(attempted.values().next().value as string);

    baseLog.child({ laneId, provider: MONDAY_PROVIDER, connectionId: conn.id }).info("monday.write.send", { laneId, actionType: a.type });
    const unknownOutcome = async (): Promise<ExecResult> => {
      // The write may or may not have been applied: look (never send again).
      await sleep(deps.lookupPauseMs ?? 1000);
      try {
        if (a.type === "monday.item.update" || a.type === "monday.item.move" || a.type === "monday.item.archive") {
          const s = await readback.settleWrite(laneId, conn, action);
          if (s === "applied") return { outcome: "already_applied", external_id: a.itemId, executed_at: executedAt(), provider_tid: null };
          if (s === "different") throw fail("verification_mismatch");
          throw fail("outcome_pending");
        }
        const ids = await readback.findWrite(laneId, conn, action, { since: new Date(started - MONDAY_LOOKUP_SKEW_MS).toISOString() });
        if (ids.length === 1) return { outcome: "already_applied", external_id: ids[0] as string, executed_at: executedAt(), provider_tid: null };
        if (ids.length > 1) throw fail("ambiguous_match");
        throw fail("outcome_pending");
      } catch (e) {
        if (mondayFailureCodeOf(e) !== null) throw e;
        throw fail("outcome_pending"); // the read itself failed: the action stays executing and the sweep looks again
      }
    };

    let answer: Awaited<ReturnType<MondayWriteClient["mutate"]>>;
    try {
      answer = await deps.write.mutate(laneId, conn, step.op, step.variables, meter(laneId));
    } catch (e) {
      const code = definiteCode(e);
      if (code !== null) throw fail(code);
      return unknownOutcome();
    }
    const id = createdId(step.op, answer);
    if (id === null) return unknownOutcome(); // accepted in some way we cannot read: look, never send again
    return { outcome: "accepted", external_id: step.target === "" ? id : step.target, executed_at: executedAt(), provider_tid: null };
  };

  return {
    provider: MONDAY_PROVIDER,
    actionTypes: MONDAY_ACTION_TYPES,
    executeWrite,
    verifyWrite: readback.verifyWrite,
    findWrite: readback.findWrite,
    settleWrite: readback.settleWrite,
  };
}
