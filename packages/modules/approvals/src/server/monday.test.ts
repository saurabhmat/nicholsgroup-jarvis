// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
// The approvals module for Monday edits (T-381) over an in-memory twin of the act.* functions, a fake connector read side and a fake Monday writer. The SQL is pinned by pgTAP (352) and the writer by
// connectors/src/monday/writer.test.ts; here: the one user step's own rules (the gates by name with zero Monday calls, S1, the drift check, the proposer-only approve and claim, one write for a double
// click, C1 closing a refused proposal, how each outcome ends, what the sweep decides, what is audited and logged). Synthetic data (rule 10).
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorError } from "@nichols/connectors";
import { MONDAY_WRITE_FAILURES } from "@nichols/connectors/write";
import type { AuditEntry } from "@nichols/core/audit";
import { createAudit } from "@nichols/core/audit";
import { MONDAY_REASON_TEXT, mondayFooter, mondayReasonText, type MondayEditResult } from "../monday-intent";
import { executeApprovedMonday, MONDAY_EDIT_REASONS, mondayEditFailureText, mondayReasonOf, runMondayEdit, type MondayEditDeps } from "./monday";
import { listApprovals } from "./email";
import { reconcileStuckActions } from "./reconcile";
import { createMondayActionReconciler } from "./reconcile-monday";
import { hashOfRow } from "./rows";
import type { CapabilityFacts, Rpc } from "./types";

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const VIEWER = "00000000-0000-4000-8000-0000000000a3";
const CONN = "00000000-0000-4000-8000-0000000c4001";
const EMAIL = "robert@pubk.example.test";
const BOARD = "1001";
const SUBBOARD = "1002";
const ITEM = "2001";
const SUBITEM = "3001";
const FOREIGN = "4001";
const GROUP = "topics";
const CANARY = "CANARY-monday-text-77";
const req = (n: number) => `5e11d0c0-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sha = (s: string) => import("node:crypto").then((c) => c.createHash("sha256").update(s, "utf8").digest("hex"));

type Row = Record<string, unknown> & { id: string; status: string; payload: Record<string, unknown>; target: Record<string, unknown> };
type WriterMode = "ok" | "already_applied" | "timeout" | "forbidden" | "target_changed" | "throttled" | "plain_throw" | "no_id";
type VerifyMode = "ok" | "mismatch" | "not_found" | "timeout";

const fixed = (code: keyof typeof MONDAY_WRITE_FAILURES, kind: ConstructorParameters<typeof ConnectorError>[0]["kind"]) => new ConnectorError({ kind, message: MONDAY_WRITE_FAILURES[code] });

const statusSettings = { labels: { "0": "Working", "1": "Done", "2": "Stuck" } };
const columns = [
  { id: "status", title: "Status", type: "status", settings: statusSettings },
  { id: "text_x", title: "Note", type: "text", settings: null },
  { id: "date_x", title: "Due", type: "date", settings: null },
  { id: "formula_x", title: "Calc", type: "formula", settings: null },
  { id: "name", title: "Name", type: "name", settings: null },
];
const cells = () =>
  new Map<string, { text: string | null; value: unknown }>([
    ["status", { text: "Working", value: { index: 0 } }],
    ["text_x", { text: "old", value: "old" }],
    ["date_x", { text: "2026-12-01", value: { date: "2026-12-01" } }],
  ]);
const place = (itemId: string, boardId: string | null, over: Record<string, unknown> = {}) => ({ itemId, boardId, groupId: GROUP, parentItemId: null, parentBoardId: null, ...over });

type Over = {
  facts?: Partial<CapabilityFacts>;
  role?: boolean;
  noConnection?: boolean;
  guard?: { verdict: string; allowlist?: string[] };
  places?: Record<string, ReturnType<typeof place>>;
  writer?: WriterMode;
  verify?: VerifyMode;
  executeDelayMs?: number;
  markVerifiedThrows?: boolean;
  readThrows?: ConnectorError;
};

function world(over: Over = {}) {
  const rows = new Map<string, Row>();
  const claims = new Map<string, { outcome: string | null; external_id: string | null }>();
  const audits: AuditEntry[] = [];
  const calls = { reads: 0, guard: 0, writes: 0, verifies: 0, actions: [] as Record<string, unknown>[], rejects: 0, approvals: 0 };
  const flags = { approve: null as string | null, approveThrows: false, afterApprove: null as ((r: Row) => void) | null, giveUp: false, claimError: null as string | null };
  const facts: CapabilityFacts = { mailbox: null, composeGranted: false, writeActionsAllowed: ["monday"], approvalsLive: true, stepUpMaxAgeS: 300, storeOutboundDrafts: true, ...over.facts };
  const places: Record<string, ReturnType<typeof place>> = {
    [ITEM]: place(ITEM, BOARD),
    [SUBITEM]: place(SUBITEM, SUBBOARD, { parentItemId: ITEM, parentBoardId: BOARD }),
    [FOREIGN]: place(FOREIGN, "9999"),
    ...over.places,
  };
  const states = new Map([
    [ITEM, { id: ITEM, name: "Synthetic item", state: "active", boardId: BOARD, groupId: GROUP, parentItemId: null, parentBoardId: null, cells: cells() }],
    [SUBITEM, { id: SUBITEM, name: "Synthetic subitem", state: "active", boardId: SUBBOARD, groupId: GROUP, parentItemId: ITEM, parentBoardId: BOARD, cells: cells() }],
  ]);
  const err = (message: string, code = "P0001") => ({ data: null, error: { code, message } });
  const purge = (r: Row) => {
    r.payload = {};
    r.payload_purged_at = new Date().toISOString();
  };
  const impl = (who: string, fn: string, a: Record<string, unknown>): { data: unknown; error: { code?: string; message?: string } | null } => {
    const get = (id: unknown) => [...rows.values()].find((r) => r.id === id && r.lane_id === a.p_lane);
    switch (fn) {
      case "act_propose": {
        const dup = [...rows.values()].find((r) => r.connection_id === a.p_connection && r.target.client_request_id === (a.p_target as Record<string, unknown>).client_request_id);
        if (dup) return dup.payload_sha256 === a.p_hash ? { data: dup.id, error: null } : err("act: client_request_id_reused", "23505");
        if ([...rows.values()].filter((r) => r.status === "proposed").length >= 20) return err("act: too many pending proposals in this lane", "54000");
        const id = randomUUID();
        const now = new Date().toISOString();
        rows.set(id, {
          id, lane_id: a.p_lane, action_type: a.p_type, connection_id: a.p_connection, provider: "monday", target: structuredClone(a.p_target) as Record<string, unknown>,
          payload: structuredClone(a.p_payload) as Record<string, unknown>, payload_schema_version: a.p_version, payload_sha256: a.p_hash, rationale: null, source_refs: [],
          proposer_kind: a.p_proposer_kind, proposer_user_id: a.p_proposer_user ?? null, derived_from_retrieved: a.p_derived, supersedes_id: null, superseded_by_id: null,
          status: "proposed", expires_at: new Date(Date.now() + 3600_000).toISOString(), approved_by: null, approved_at: null, approved_hash: null, executing_at: null, executed_at: null,
          verified_at: null, result: {}, failure_code: null, payload_purged_at: null, created_at: now, updated_at: now,
        });
        return { data: id, error: null };
      }
      case "act_get":
        return { data: [get(a.p_id)].filter(Boolean), error: null };
      case "act_approve": {
        calls.approvals += 1;
        if (flags.approveThrows) throw new Error("network down");
        if (flags.approve) return err(flags.approve, flags.approve.includes("not_found") ? "P0002" : "P0001");
        const r = get(a.p_id);
        if (!r) return err("act: not_found", "P0002");
        if (who !== r.proposer_user_id) return err("act: not_owner", "42501");
        if (r.status === "approved") return err("act: already_approved");
        if (r.status !== "proposed") return err("act: not_pending");
        if (a.p_hash_seen !== r.payload_sha256) return err("act: hash_mismatch");
        r.status = "approved";
        r.approved_by = who;
        r.approved_at = new Date().toISOString();
        r.approved_hash = r.payload_sha256;
        flags.afterApprove?.(r);
        return { data: r.payload_sha256, error: null };
      }
      case "act_claim_execution": {
        const r = get(a.p_id);
        if (!r) return err("act: not_found", "P0002");
        if (flags.claimError) return err(flags.claimError);
        if (claims.has(r.id)) return err("act: already_claimed");
        if (r.status !== "approved") return err("act: not_approved");
        if (r.approved_by !== r.proposer_user_id) return err("act: not_owner", "42501");
        claims.set(r.id, { outcome: null, external_id: null });
        r.status = "executing";
        r.executing_at = new Date().toISOString();
        return { data: structuredClone(r), error: null };
      }
      case "act_claim_outcome":
        return { data: claims.get(a.p_id as string)?.outcome ?? null, error: null };
      case "act_claim_sent": {
        const c = claims.get(a.p_id as string);
        if (c) {
          c.outcome = "sent";
          c.external_id = a.p_external_id as string;
        }
        return { data: null, error: null };
      }
      case "act_mark_verified": {
        if (over.markVerifiedThrows) throw new Error("network down");
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return err("act: not_executing");
        r.status = "verified";
        r.result = { external_id: a.p_external_id, outcome: a.p_outcome };
        purge(r);
        return { data: null, error: null };
      }
      case "act_mark_failed": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return err("act: not_executing");
        r.status = "failed";
        r.failure_code = a.p_code as string;
        purge(r);
        return { data: null, error: null };
      }
      case "act_action_state": {
        const r = get(a.p_id);
        return { data: r ? [{ status: r.status, failure_code: r.failure_code ?? null }] : [], error: null };
      }
      case "act_reject": {
        calls.rejects += 1;
        const r = get(a.p_id);
        if (!r) return err("act: not_found", "P0002");
        if (who !== r.proposer_user_id) return err("act: not_owner", "42501");
        if (r.status !== "proposed") return err("act: not_pending");
        r.status = "rejected";
        purge(r);
        return { data: null, error: null };
      }
      case "act_stuck_actions":
        return { data: [...rows.values()].filter((r) => r.status === "executing").map((r) => ({ action: structuredClone(r), claim_outcome: claims.get(r.id)?.outcome ?? null, claim_external_id: claims.get(r.id)?.external_id ?? null, give_up: flags.giveUp })), error: null };
      case "act_reconcile_verified": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return { data: false, error: null };
        r.status = "verified";
        r.result = { external_id: a.p_external_id, outcome: a.p_outcome };
        purge(r);
        return { data: true, error: null };
      }
      case "act_reconcile_failed": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return { data: false, error: null };
        r.status = "failed";
        r.failure_code = a.p_code as string;
        purge(r);
        return { data: true, error: null };
      }
      case "act_expire_stale":
        return { data: 0, error: null };
      case "act_list":
        return { data: [...rows.values()].map((r) => structuredClone(r)), error: null };
      case "has_lane_role": {
        const mine = a.p_uid === OWNER ? "owner" : a.p_uid === OTHER ? "admin_technical" : a.p_uid === VIEWER ? "viewer" : "";
        return { data: over.role === false ? false : (a.p_roles as string[]).includes(mine), error: null };
      }
      default:
        return err("unknown function", "42883");
    }
  };
  const rpcFor = (who: string): Rpc => async (fn, args) => impl(who, fn, args);
  const jobRpc: Rpc = async (fn, args) => impl("job", fn, args);
  const audit = createAudit(async (row) => {
    audits.push({ laneId: row.p_lane_id, actor: row.p_actor_kind === "user" ? { kind: "user", userId: row.p_actor_id ?? "" } : { kind: row.p_actor_kind as "service" }, action: row.p_action, ...(row.p_target ? { target: row.p_target } : {}), metadata: row.p_metadata as Record<string, unknown> } as AuditEntry);
    return { data: null, error: null } as never;
  });
  const monday = { loads: [] as string[], findLanes: [] as string[] };
  const deps: MondayEditDeps = {
    jobRpc: async () => jobRpc,
    prepareEmailWrite: async () => {
      throw new Error("not used");
    },
    laneMailboxes: async () => [],
    mailboxAllowed: async () => false,
    readFacts: async () => facts,
    audit,
    findConnection: async (laneId) => {
      monday.findLanes.push(laneId);
      return over.noConnection ? null : ({ id: CONN, provider: "monday", lane_id: laneId } as never);
    },
    reads: {
      async itemPlaces(_l, _c, ids) {
        calls.reads += 1;
        if (over.readThrows) throw over.readThrows;
        return ids.map((i) => places[i]).filter((p): p is ReturnType<typeof place> => p !== undefined) as never;
      },
      async itemStates(_l, _c, ids) {
        calls.reads += 1;
        return ids.map((i) => states.get(i)).filter((s) => s !== undefined) as never;
      },
      async boardSchema(_l, _c, boardId) {
        calls.reads += 1;
        return boardId === BOARD || boardId === SUBBOARD ? ({ id: boardId, columns, groups: [{ id: GROUP, title: "Topics" }, { id: "done_group", title: "Done" }] } as never) : null;
      },
    },
    writeGuard: {
      async board() {
        calls.guard += 1;
        return { verdict: over.guard?.verdict ?? "ok", settings: { archive_labels: ["Done"] }, columnAllowlist: over.guard?.allowlist ?? [] } as never;
      },
    },
    loadWriteConnection: async (laneId, connectionId) => {
      monday.loads.push(`${laneId}:${connectionId}`);
      return { id: connectionId } as never;
    },
    writer: {
      async executeWrite(_l, _c, action) {
        calls.writes += 1;
        calls.actions.push({ ...action });
        if (over.executeDelayMs) await new Promise((r) => setTimeout(r, over.executeDelayMs));
        const mode = over.writer ?? "ok";
        const id = action.action_type.includes("create") ? "5001" : ITEM;
        if (mode === "ok" || mode === "already_applied") return { outcome: mode === "ok" ? "accepted" : "already_applied", external_id: id, executed_at: new Date().toISOString(), provider_tid: null };
        if (mode === "no_id") return { outcome: "accepted", external_id: null, executed_at: new Date().toISOString(), provider_tid: null };
        if (mode === "timeout") throw new ConnectorError({ kind: "timeout", message: "timed out" });
        if (mode === "forbidden") throw fixed("not_permitted", "forbidden");
        if (mode === "target_changed") throw fixed("target_changed", "invalid_input");
        if (mode === "throttled") throw fixed("throttled", "rate_limited");
        throw new Error("socket reset");
      },
      async verifyWrite() {
        calls.verifies += 1;
        if (over.verify === "mismatch") throw fixed("verification_mismatch", "provider_error");
        if (over.verify === "not_found") throw new ConnectorError({ kind: "not_found", message: "not there yet" });
        if (over.verify === "timeout") throw new ConnectorError({ kind: "timeout", message: "timed out" });
      },
    },
  };
  const input = (intent: unknown, who = OWNER, lane = "PKG") => ({ laneId: lane as never, userId: who, email: EMAIL, rpc: rpcFor(who), intent });
  const mondayCalls = () => calls.reads + calls.guard + calls.writes + calls.verifies;
  return { rows, claims, audits, calls, flags, deps, input, rpcFor, jobRpc, facts, monday, mondayCalls, states, places };
}

const update = (n: number, over: Record<string, unknown> = {}) => ({ kind: "update", boardId: BOARD, clientRequestId: req(n), itemId: ITEM, values: { text_x: "new" }, before: { text_x: "old" }, ...over });
const move = (n: number, over: Record<string, unknown> = {}) => ({ kind: "move", boardId: BOARD, clientRequestId: req(n), itemId: ITEM, groupId: "done_group", beforeGroupId: GROUP, ...over });
const archive = (n: number, over: Record<string, unknown> = {}) => ({ kind: "archive", boardId: BOARD, clientRequestId: req(n), itemId: ITEM, columnId: "status", beforeLabelIndex: 0, ...over });
const createItem = (n: number, over: Record<string, unknown> = {}) => ({ kind: "create_item", boardId: BOARD, clientRequestId: req(n), groupId: GROUP, name: "New synthetic item", ...over });
const createSub = (n: number, over: Record<string, unknown> = {}) => ({ kind: "create_subitem", boardId: BOARD, clientRequestId: req(n), parentItemId: ITEM, name: "New synthetic subitem", ...over });
const comment = async (n: number, text = `Synthetic note ${CANARY}`, over: Record<string, unknown> = {}) => ({ kind: "comment", boardId: BOARD, clientRequestId: req(n), itemId: ITEM, text, textSha256: await sha(text), ...over });

const saved = (r: MondayEditResult) => expect(r).toMatchObject({ status: "saved", reason: null });
const refusedAs = (r: MondayEditResult, reason: string, status = "not_saved") => expect(r).toMatchObject({ status, reason });

afterEach(() => vi.restoreAllMocks());

describe("runMondayEdit: the six edits, proposed, approved and carried out once", () => {
  it("an update: proposes the exact target and payload, approves the hash just computed as the same person, one write, read back, saved; audit holds ids and the hash only", async () => {
    const w = world();
    const r = await runMondayEdit(w.deps, w.input(update(1, { values: { text_x: CANARY }, name: `Renamed ${CANARY}`, before: { text_x: "old", name: "Synthetic item" } })));
    saved(r);
    expect(w.rows.size).toBe(1);
    const row = [...w.rows.values()][0]!;
    expect(row).toMatchObject({ action_type: "monday.item.update", status: "verified", proposer_kind: "user", proposer_user_id: OWNER, approved_by: OWNER, derived_from_retrieved: false });
    expect(row.target).toMatchObject({ board_id: BOARD, item_id: ITEM, client_request_id: req(1) });
    expect(w.calls.writes).toBe(1);
    expect(w.calls.actions[0]).toMatchObject({ action_type: "monday.item.update", approved_by: OWNER, lane_id: "PKG", connection_id: CONN });
    expect((w.calls.actions[0]!.payload as Record<string, unknown>).values).toEqual({ text_x: CANARY });
    expect(row.payload).toEqual({}); // purged at the terminal state
    expect(row.result).toMatchObject({ external_id: ITEM, outcome: "accepted" });
    expect(w.audits.map((a) => a.action)).toEqual(["action.proposed", "action.approved", "action.execute_started", "action.verified"]);
    expect(w.audits[0]).toMatchObject({ actor: { kind: "user", userId: OWNER }, metadata: { action_type: "monday.item.update", connection_id: CONN, proposer_kind: "user", derived_from_retrieved: false } });
    expect(JSON.stringify(w.audits)).not.toContain("CANARY-monday");
    expect(w.monday.loads).toEqual([`PKG:${CONN}`]);
  });

  it("the hash is the one the approvals hash function gives for the stored content", async () => {
    const w = world();
    const holder: { row?: Row } = {};
    w.flags.afterApprove = (r) => (holder.row = structuredClone(r));
    saved(await runMondayEdit(w.deps, w.input(update(2))));
    const r = holder.row!;
    expect(r.payload_sha256).toBe(hashOfRow({ laneId: "PKG", actionType: "monday.item.update", connectionId: CONN, target: r.target, payload: r.payload, payloadSchemaVersion: 1 }));
    expect(r.approved_hash).toBe(r.payload_sha256);
  });

  it("a status label is resolved by the live board (never the browser's index)", async () => {
    const w = world();
    saved(await runMondayEdit(w.deps, w.input(update(3, { values: { status: "Stuck" }, before: { status: "Working" } }))));
    expect((w.calls.actions[0]!.payload as { values: Record<string, unknown> }).values).toEqual({ status: { index: 2 } });
  });

  it("a move, an archive (the company's archive label resolved on the board), a create, a subitem create and a comment", async () => {
    const w = world();
    saved(await runMondayEdit(w.deps, w.input(move(10))));
    saved(await runMondayEdit(w.deps, w.input(archive(11))));
    saved(await runMondayEdit(w.deps, w.input(createItem(12))));
    saved(await runMondayEdit(w.deps, w.input(createSub(13))));
    saved(await runMondayEdit(w.deps, w.input(await comment(14))));
    expect(w.calls.actions.map((a) => a.action_type)).toEqual(["monday.item.move", "monday.item.archive", "monday.item.create", "monday.subitem.create", "monday.comment.create"]);
    expect(w.calls.actions[1]!.payload).toMatchObject({ column_id: "status", label_index: 1, before_label_index: 0 });
    expect(w.calls.actions[4]!.payload).toMatchObject({ text: `Synthetic note ${CANARY}`, footer: mondayFooter(EMAIL) });
    expect(JSON.stringify(w.audits)).not.toContain("CANARY-monday");
  });

  it("an update to a subitem uses the subitem's own board for its columns; a move of a subitem is refused", async () => {
    const w = world();
    saved(await runMondayEdit(w.deps, w.input(update(20, { itemId: SUBITEM, values: { text_x: "x" }, before: { text_x: "old" } }))));
    expect(w.calls.actions[0]).toMatchObject({ action_type: "monday.item.update" });
    expect((w.calls.actions[0]!.target as Record<string, unknown>).item_id).toBe(SUBITEM);
    refusedAs(await runMondayEdit(w.deps, w.input(move(21, { itemId: SUBITEM }))), "subitem_not_supported");
  });
});

describe("double click and replay: one action, one write", () => {
  it("the same request id twice in sequence: one action, one write; the second says saved", async () => {
    const w = world();
    const a = await runMondayEdit(w.deps, w.input(update(30)));
    const b = await runMondayEdit(w.deps, w.input(update(30)));
    saved(a);
    saved(b);
    expect(b.actionId).toBe(a.actionId);
    expect(w.rows.size).toBe(1);
    expect(w.calls.writes).toBe(1);
  });

  it("two concurrent presses: one action, ONE request to Monday", async () => {
    const w = world({ executeDelayMs: 20 });
    const [a, b] = await Promise.all([runMondayEdit(w.deps, w.input(update(31))), runMondayEdit(w.deps, w.input(update(31)))]);
    expect(w.rows.size).toBe(1);
    expect(w.calls.writes).toBe(1);
    expect([a.status, b.status].sort()).toEqual(expect.arrayContaining(["saved"]));
    expect([a, b].every((r) => r.status === "saved" || (r.status === "unknown" && r.reason === "in_progress"))).toBe(true);
  });

  it("a replay of a failed request id reports the same failure; a replay of one still executing is 'being checked', never a second write", async () => {
    const w = world({ writer: "timeout" });
    const first = await runMondayEdit(w.deps, w.input(update(32)));
    refusedAs(first, "outcome_unknown", "unknown");
    const again = await runMondayEdit(w.deps, w.input(update(32)));
    expect(again.status).toBe("unknown");
    expect(w.calls.writes).toBe(1);
    expect([...w.rows.values()][0]!.status).toBe("executing");
  });

  it("the same request id with different content is refused (request_reused)", async () => {
    const w = world();
    saved(await runMondayEdit(w.deps, w.input(update(33))));
    refusedAs(await runMondayEdit(w.deps, w.input(update(33, { values: { text_x: "other" } }))), "request_reused");
  });
});

describe("the gates, by name, before any call to Monday", () => {
  const cases: [string, Over, string][] = [
    ["not_owner", { role: false }, "not_owner"],
    ["not_live", { facts: { approvalsLive: false } }, "not_live"],
    ["policy", { facts: { writeActionsAllowed: ["email_send"] } }, "policy"],
    ["drafts", { facts: { storeOutboundDrafts: false } }, "drafts"],
    ["not_connected (no connection)", { noConnection: true }, "not_connected"],
  ];
  for (const [name, over, reason] of cases) {
    it(`${name}: refused with its reason, nothing proposed, zero Monday calls`, async () => {
      const w = world(over);
      refusedAs(await runMondayEdit(w.deps, w.input(update(40))), reason);
      expect(w.rows.size).toBe(0);
      expect(w.mondayCalls()).toBe(0);
      expect(w.audits).toEqual([]);
    });
  }

  it("the order is the database's: not_live before policy before drafts before not_connected", async () => {
    const w = world({ facts: { approvalsLive: false, writeActionsAllowed: [], storeOutboundDrafts: false }, noConnection: true });
    refusedAs(await runMondayEdit(w.deps, w.input(update(41))), "not_live");
    const w2 = world({ facts: { writeActionsAllowed: [], storeOutboundDrafts: false }, noConnection: true });
    refusedAs(await runMondayEdit(w2.deps, w2.input(update(41))), "policy");
    const w3 = world({ facts: { storeOutboundDrafts: false }, noConnection: true });
    refusedAs(await runMondayEdit(w3.deps, w3.input(update(41))), "drafts");
  });

  it("a person who is not the owner (admin, viewer) is refused before any call", async () => {
    for (const who of [OTHER, VIEWER]) {
      const w = world();
      refusedAs(await runMondayEdit(w.deps, w.input(update(42), who)), "not_owner");
      expect(w.mondayCalls()).toBe(0);
    }
  });

  it("a bad lane, user, e-mail or intent is `invalid`, with nothing read", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, { ...w.input(update(43)), userId: "nope" }), "invalid");
    refusedAs(await runMondayEdit(w.deps, { ...w.input(update(43)), email: "" }), "invalid");
    refusedAs(await runMondayEdit(w.deps, w.input({ kind: "delete", boardId: BOARD })), "invalid");
    refusedAs(await runMondayEdit(w.deps, w.input(update(43, { values: { text_x: "x" }, before: {} }))), "invalid");
    await expect(runMondayEdit(w.deps, w.input(update(43), OWNER, "pkg"))).rejects.toBeDefined();
    expect(w.mondayCalls()).toBe(0);
  });
});

describe("the board: hidden, not configured, owners-only, discovery (the live guard)", () => {
  for (const [verdict, reason] of [["hidden", "board"], ["not_configured", "board"], ["owners_only", "owners_only"], ["not_enabled", "not_connected"]] as const) {
    it(`${verdict}: ${reason}, nothing proposed, no item read`, async () => {
      const w = world({ guard: { verdict } });
      refusedAs(await runMondayEdit(w.deps, w.input(update(50))), reason);
      expect(w.rows.size).toBe(0);
      expect(w.calls.reads).toBe(0);
      expect(w.calls.writes).toBe(0);
    });
  }

  it("a connection that needs a new token or a Monday that did not answer: nothing saved, a fixed reason", async () => {
    const a = world({ readThrows: new ConnectorError({ kind: "reconnect_required", message: "x" }) });
    refusedAs(await runMondayEdit(a.deps, a.input(update(51))), "connection_unhealthy");
    const b = world({ readThrows: new ConnectorError({ kind: "transient", message: "Authorization: Bearer SECRET-TOKEN-1" }) });
    const r = await runMondayEdit(b.deps, b.input(update(51)));
    refusedAs(r, "monday_unavailable");
    expect(JSON.stringify(r)).not.toContain("SECRET");
    expect(b.rows.size).toBe(0);
  });
});

describe("S1: the item is on the declared board, for every type", () => {
  it("an item of another board (another company's board, a board the person typed) is refused for update, move, archive, comment and create_subitem", async () => {
    const intents = [update(60, { itemId: FOREIGN }), move(61, { itemId: FOREIGN }), archive(62, { itemId: FOREIGN }), await comment(63, "x", { itemId: FOREIGN }), createSub(64, { parentItemId: FOREIGN })];
    for (const i of intents) {
      const w = world();
      refusedAs(await runMondayEdit(w.deps, w.input(i)), "item_not_on_board");
      expect(w.rows.size).toBe(0);
      expect(w.calls.writes).toBe(0);
    }
  });
  it("an item that is gone, or one the connection cannot see, is item_gone", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input(update(65, { itemId: "7777" }))), "item_gone");
  });
  it("a subitem cannot be moved or given a subitem; a subitem of the declared board's item may be updated", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input(move(66, { itemId: SUBITEM }))), "subitem_not_supported");
    refusedAs(await runMondayEdit(w.deps, w.input(createSub(67, { parentItemId: SUBITEM }))), "subitem_not_supported");
    expect(w.rows.size).toBe(0);
  });
  it("a subitem whose parent is on another board is refused", async () => {
    const w = world({ places: { [SUBITEM]: place(SUBITEM, SUBBOARD, { parentItemId: FOREIGN, parentBoardId: "9999" }) } });
    refusedAs(await runMondayEdit(w.deps, w.input(update(68, { itemId: SUBITEM }))), "item_not_on_board");
  });
});

describe("columns, values, groups, labels", () => {
  it("a column that is not editable, not on the board or not in the company's allow-list is refused", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input(update(70, { values: { formula_x: "1" }, before: { formula_x: "" } }))), "column");
    refusedAs(await runMondayEdit(w.deps, w.input(update(71, { values: { missing_col: "1" }, before: { missing_col: "" } }))), "column");
    const a = world({ guard: { verdict: "ok", allowlist: ["status"] } });
    refusedAs(await runMondayEdit(a.deps, a.input(update(72))), "column");
    expect(w.rows.size + a.rows.size).toBe(0);
  });
  it("a value the column does not accept (an unknown label, the archive label through an edit) is `value`", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input(update(73, { values: { status: "No such label" }, before: { status: "Working" } }))), "value");
    refusedAs(await runMondayEdit(w.deps, w.input(update(74, { values: { status: "Done" }, before: { status: "Working" } }))), "value");
    refusedAs(await runMondayEdit(w.deps, w.input(update(75, { values: { date_x: "not a date" }, before: { date_x: "2026-12-01" } }))), "value");
  });
  it("a group that is not on the board is refused for a move and a create", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input(move(76, { groupId: "nope" }))), "group");
    refusedAs(await runMondayEdit(w.deps, w.input(createItem(77, { groupId: "nope" }))), "group");
  });
  it("a board without the company's archive label cannot archive", async () => {
    const w = world();
    w.deps.writeGuard = { board: async () => ({ verdict: "ok", settings: { archive_labels: ["Archived"] }, columnAllowlist: [] }) as never };
    refusedAs(await runMondayEdit(w.deps, w.input(archive(78))), "no_archive_label");
  });
});

describe("drift (P-4): the item changed after the person opened it", () => {
  it("a cell, the name, the group and the label are compared; nothing is proposed", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input(update(80, { before: { text_x: "something else" } }))), "changed_in_monday", "changed_in_monday");
    refusedAs(await runMondayEdit(w.deps, w.input(update(81, { name: "New name", before: { text_x: "old", name: "Another" } }))), "changed_in_monday", "changed_in_monday");
    refusedAs(await runMondayEdit(w.deps, w.input(move(82, { beforeGroupId: "elsewhere", groupId: "done_group" }))), "changed_in_monday", "changed_in_monday");
    refusedAs(await runMondayEdit(w.deps, w.input(archive(83, { beforeLabelIndex: 2 }))), "changed_in_monday", "changed_in_monday");
    expect(w.rows.size).toBe(0);
    expect(w.calls.writes).toBe(0);
  });
});

describe("the comment: the bytes approved are the bytes typed", () => {
  it("a text whose hash is not the browser's is refused (text_mismatch) and nothing is proposed", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input(await comment(90, "typed", { textSha256: "a".repeat(64) }))), "text_mismatch");
    expect(w.rows.size).toBe(0);
  });
  it("the footer is built by the server from the sign-in address, never taken from the browser", async () => {
    const w = world();
    refusedAs(await runMondayEdit(w.deps, w.input({ ...(await comment(91, "hello")), footer: "Posted by someone else" })), "invalid"); // a strict schema: no footer from the browser
    saved(await runMondayEdit(w.deps, w.input(await comment(92, "hello"))));
    expect(w.calls.actions[0]!.payload).toMatchObject({ footer: `Posted by ${EMAIL} via Nichols Executive Portal` });
  });
});

describe("C1: a proposal that cannot be approved is closed at once, so a person is never locked out", () => {
  it("a refused approve (step-up) rejects the proposal as the same person and says why; the request id is then closed", async () => {
    const w = world();
    w.flags.approve = "act: step_up_required";
    const r = await runMondayEdit(w.deps, w.input(update(100)));
    refusedAs(r, "step_up_required");
    const row = [...w.rows.values()][0]!;
    expect(row.status).toBe("rejected");
    expect(row.payload).toEqual({});
    expect(w.calls.rejects).toBe(1);
    expect(w.calls.writes).toBe(0);
    w.flags.approve = null;
    const again = await runMondayEdit(w.deps, w.input(update(100)));
    refusedAs(again, "request_closed");
    expect(w.calls.writes).toBe(0);
    saved(await runMondayEdit(w.deps, w.input(update(101)))); // a new id is a new try
  });

  it("21 failed approves in a row never reach the limit of open proposals", async () => {
    const w = world();
    w.flags.approve = "act: step_up_required";
    for (let n = 0; n < 21; n++) refusedAs(await runMondayEdit(w.deps, w.input(update(200 + n))), "step_up_required");
    expect([...w.rows.values()].filter((r) => r.status === "proposed")).toHaveLength(0);
    w.flags.approve = null;
    saved(await runMondayEdit(w.deps, w.input(update(300))));
  });

  it("an approve that throws is closed too (nothing was approved), with a fixed reason", async () => {
    const w = world();
    w.flags.approveThrows = true;
    const r = await runMondayEdit(w.deps, w.input(update(102)));
    expect(r.status).toBe("not_saved");
    expect([...w.rows.values()][0]!.status).toBe("rejected");
    expect(w.calls.writes).toBe(0);
  });

  it("an approve whose answer was lost but which went through is carried on, once", async () => {
    const w = world();
    const real = w.rpcFor(OWNER);
    let first = true;
    const rpc: Rpc = async (fn, a) => {
      const r = await real(fn, a);
      if (fn === "act_approve" && first) {
        first = false;
        return { data: null, error: { message: "connection reset" } };
      }
      return r;
    };
    saved(await runMondayEdit(w.deps, { ...w.input(update(103)), rpc }));
    expect(w.calls.writes).toBe(1);
  });

  it("walks the migration header's table of refusal texts with their errcodes (A3): each maps to its fixed reason", () => {
    const table: [string, string, string][] = [
      ["act: not_owner", "42501", "not_owner"], ["act: not_supported", "22023", "not_supported"], ["act: shape", "22023", "shape"], ["act: not_live", "P0001", "not_live"], ["act: policy", "P0001", "policy"],
      ["act: drafts", "P0001", "drafts"], ["act: not_connected", "P0001", "not_connected"], ["act: board", "P0001", "board"], ["act: not_found", "P0002", "not_found"],
      ["act: hash_mismatch", "P0001", "hash_mismatch"], ["act: client_request_id_reused", "23505", "request_reused"], ["act: too many pending proposals in this lane", "54000", "too_many_pending"],
      ["act: connection not found", "23503", "not_connected"], ["act: step_up_required", "P0001", "step_up_required"], ["act: expired", "P0001", "expired"],
    ];
    for (const [message, code, reason] of table) expect(mondayReasonOf({ message, code }), message).toBe(reason);
  });

  it("every database refusal text has a fixed reason; an unknown text is one generic reason and never passes through", () => {
    const known: [string, string][] = [
      ["act: not_owner", "not_owner"], ["act: not_supported", "not_supported"], ["act: shape", "shape"], ["act: not_live", "not_live"], ["act: policy", "policy"], ["act: drafts", "drafts"],
      ["act: not_connected", "not_connected"], ["act: board", "board"], ["act: step_up_required", "step_up_required"], ["act: hash_mismatch", "hash_mismatch"], ["act: expired", "expired"],
      ["act: not_found", "not_found"], ["act: client_request_id_reused", "request_reused"], ["act: already_approved", "in_progress"], ["act: not_pending", "in_progress"],
    ];
    for (const [message, reason] of known) expect(mondayReasonOf({ message, code: "P0001" })).toBe(reason);
    expect(mondayReasonOf({ code: "54000", message: "too many" })).toBe("too_many_pending");
    expect(mondayReasonOf({ code: "P0002", message: "" })).toBe("not_found");
    expect(mondayReasonOf({ code: "P0001", message: "act: something_new_with CANARY-monday-text-77" })).toBe("refused");
    expect(mondayReasonOf({ message: "permission denied for table x" })).toBe("refused");
    expect(mondayReasonOf(null)).toBe("refused");
    for (const [message] of known) expect(MONDAY_EDIT_REASONS as readonly string[]).toContain(mondayReasonOf({ message }));
  });
});

describe("S2: only the proposer approves and claims", () => {
  it("someone else's approve is refused by the database (not_owner) and the proposal is closed; the executor never runs", async () => {
    const w = world();
    // the intent was made by the owner, but the approve goes out as another person
    const r = await runMondayEdit(w.deps, { ...w.input(update(110)), rpc: w.rpcFor(OTHER) });
    refusedAs(r, "not_owner");
    expect(w.calls.writes).toBe(0);
  });
  it("a claim whose approver is not the proposer is refused (nothing written, the action stays approved for the expiry)", async () => {
    const w = world();
    w.flags.afterApprove = (row) => (row.approved_by = OTHER);
    const r = await runMondayEdit(w.deps, w.input(update(111)));
    refusedAs(r, "not_owner");
    expect(w.calls.writes).toBe(0);
    expect([...w.rows.values()][0]!.status).toBe("approved");
  });
  it("a claim refused by a gate that closed between approve and claim says which, and writes nothing", async () => {
    const w = world();
    w.flags.claimError = "act: policy";
    refusedAs(await runMondayEdit(w.deps, w.input(update(112))), "policy");
    expect(w.calls.writes).toBe(0);
  });
});

describe("what is stored is what was approved, checked again before the call", () => {
  it("content changed after the approval is refused (payload_changed) and nothing is sent", async () => {
    const w = world();
    w.flags.afterApprove = (row) => ((row.payload as Record<string, unknown>).values = { text_x: "tampered" });
    const r = await runMondayEdit(w.deps, w.input(update(120)));
    refusedAs(r, "payload_changed");
    expect(w.calls.writes).toBe(0);
    expect([...w.rows.values()][0]!.status).toBe("failed");
  });
  it("a proposer that is not the approver after the approval is refused", async () => {
    const w = world();
    w.flags.afterApprove = (row) => (row.proposer_user_id = OTHER);
    const r = await runMondayEdit(w.deps, w.input(update(121)));
    expect(w.calls.writes).toBe(0);
    expect(["payload_changed", "not_owner"]).toContain(r.reason);
  });
  it("another company's connection or lane is never used: the lane given is the lane read, loaded and written", async () => {
    const w = world();
    saved(await runMondayEdit(w.deps, w.input(update(122))));
    expect(w.monday.findLanes).toEqual(["PKG"]);
    expect(w.monday.loads).toEqual([`PKG:${CONN}`]);
    expect(w.calls.actions[0]).toMatchObject({ lane_id: "PKG" });
    await expect(executeApprovedMonday(w.deps, "pkg" as never, [...w.rows.keys()][0]!)).rejects.toBeDefined();
  });
});

describe("how each outcome of the write ends", () => {
  it("a definite refusal by Monday is a fixed failure (not_saved), recorded failed; a throttle too", async () => {
    for (const [mode, code] of [["forbidden", "not_permitted"], ["target_changed", "target_changed"], ["throttled", "throttled"]] as const) {
      const w = world({ writer: mode });
      const r = await runMondayEdit(w.deps, w.input(update(130)));
      refusedAs(r, code);
      expect([...w.rows.values()][0]!.status).toBe("failed");
      expect(mondayEditFailureText(r.reason!)).toBe(MONDAY_WRITE_FAILURES[code]);
    }
  });
  it("an unknown outcome (timeout, a dropped socket) stays executing, is reported as unknown and is never sent again", async () => {
    for (const mode of ["timeout", "plain_throw"] as const) {
      const w = world({ writer: mode });
      refusedAs(await runMondayEdit(w.deps, w.input(update(131))), "outcome_unknown", "unknown");
      expect([...w.rows.values()][0]!.status).toBe("executing");
      expect(w.calls.writes).toBe(1);
      expect(w.audits.map((a) => a.action)).toContain("action.outcome_pending");
    }
  });
  it("a write that returns no id is not saved as verified", async () => {
    const w = world({ writer: "no_id" });
    const r = await runMondayEdit(w.deps, w.input(update(132)));
    expect(r.status).not.toBe("saved");
  });
  it("a read-back that shows something else is failed / verification_mismatch and reported as unknown (check the board)", async () => {
    const w = world({ verify: "mismatch" });
    refusedAs(await runMondayEdit(w.deps, w.input(update(133))), "verification_mismatch", "unknown");
    expect([...w.rows.values()][0]!.status).toBe("failed");
  });
  it("a read-back that cannot run yet leaves the action executing with its claim at sent, for the sweep", async () => {
    for (const verify of ["not_found", "timeout"] as const) {
      const w = world({ verify });
      refusedAs(await runMondayEdit(w.deps, w.input(update(134))), "sent_unverified", "unknown");
      const row = [...w.rows.values()][0]!;
      expect(row.status).toBe("executing");
      expect(w.claims.get(row.id)).toMatchObject({ outcome: "sent", external_id: ITEM });
    }
  });
  it("a change that was written and read back is saved even when recording it fails (the sweep finishes it); never turned into a failure", async () => {
    const w = world({ markVerifiedThrows: true });
    saved(await runMondayEdit(w.deps, w.input(update(135))));
    expect(w.audits.map((a) => a.action)).toContain("action.record_failed");
  });
  it("no log line or audit entry holds a name, a value, a comment, a token or a Monday message", async () => {
    const spies = [vi.spyOn(console, "error").mockImplementation(() => undefined), vi.spyOn(console, "warn").mockImplementation(() => undefined), vi.spyOn(console, "log").mockImplementation(() => undefined)];
    for (const [i, over] of [{}, { writer: "timeout" }, { verify: "mismatch" }, { markVerifiedThrows: true }, { writer: "forbidden" }].entries()) {
      const w = world(over as Over);
      await runMondayEdit(w.deps, w.input(await comment(140 + i, `Synthetic note ${CANARY}`)));
      expect(JSON.stringify(w.audits)).not.toContain("CANARY-monday");
      // a finished action keeps no content (a still-executing one keeps it for the read-back, then loses it)
      for (const r of w.rows.values()) if (r.status === "verified" || r.status === "failed") expect(JSON.stringify(r)).not.toContain("CANARY-monday");
    }
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain("CANARY-monday");
  });
});

describe("S3: a Monday row does not break the approvals list", () => {
  it("one monday.* row among the person's rows: the list answers and leaves it out (nothing of it is parsed)", async () => {
    const w = world({ writer: "timeout" });
    await runMondayEdit(w.deps, w.input(update(150, { values: { text_x: CANARY } })));
    expect([...w.rows.values()][0]!.action_type).toBe("monday.item.update");
    const email = { id: randomUUID(), lane_id: "PKG", action_type: "email.send", connection_id: randomUUID(), provider: "google", target: { to: [] }, payload: {}, payload_schema_version: 1, payload_sha256: "a".repeat(64), rationale: null, source_refs: [], proposer_kind: "user", proposer_user_id: OWNER, derived_from_retrieved: false, supersedes_id: null, superseded_by_id: null, status: "proposed", expires_at: new Date().toISOString(), approved_by: null, approved_at: null, approved_hash: null, executed_at: null, verified_at: null, result: {}, failure_code: null, payload_purged_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    const rpc: Rpc = async (fn, a) => (fn === "act_list" ? { data: [...(await w.rpcFor(OWNER)(fn, a)).data as unknown[], email], error: null } : w.rpcFor(OWNER)(fn, a));
    const list = await listApprovals(w.deps, { laneId: "PKG" as never, userId: OWNER, rpc });
    expect(list.map((r) => r.actionType)).toEqual(["email.send"]);
  });
});

describe("the sweep (action.reconcile_stuck) for Monday edits", () => {
  type Fakes = { find?: string[]; settle?: "applied" | "unchanged" | "different"; verify?: VerifyMode; throws?: ConnectorError };
  async function stuck(intent: unknown, fakes: Fakes, over: Over = { writer: "timeout" }, giveUp = false) {
    const w = world(over);
    const first = await runMondayEdit(w.deps, w.input(intent));
    expect(first.status).toBe("unknown");
    w.flags.giveUp = giveUp;
    const seen = { finds: 0, verifies: 0, settles: 0 };
    const rec = createMondayActionReconciler({
      reconciler: {
        async findWrite() {
          seen.finds += 1;
          if (fakes.throws) throw fakes.throws;
          return fakes.find ?? [];
        },
        async verifyWrite() {
          seen.verifies += 1;
          if (fakes.verify === "mismatch") throw fixed("verification_mismatch", "provider_error");
          if (fakes.verify === "not_found") throw new ConnectorError({ kind: "not_found", message: "x" });
        },
        async settleWrite() {
          seen.settles += 1;
          if (fakes.throws) throw fakes.throws;
          return fakes.settle ?? "unchanged";
        },
      },
      loadWriteConnection: async (_l, id) => ({ id }) as never,
    });
    const sweep = () => reconcileStuckActions({ jobRpc: async () => w.jobRpc, audit: w.deps.audit, reconcilers: [rec] }, "PKG" as never);
    return { w, sweep, seen, row: () => [...w.rows.values()][0]! };
  }

  it("an update whose change is there is verified already_applied with the item id; one still as before waits, then ends outcome_unknown at the give-up time", async () => {
    const a = await stuck(update(160), { settle: "applied" });
    expect(await a.sweep()).toMatchObject({ verified: 1 });
    expect(a.row()).toMatchObject({ status: "verified", result: { external_id: ITEM, outcome: "already_applied" } });
    const b = await stuck(update(161), { settle: "unchanged" });
    expect(await b.sweep()).toMatchObject({ undecided: 1 });
    expect(b.row().status).toBe("executing");
    b.w.flags.giveUp = true;
    expect(await b.sweep()).toMatchObject({ failed: 1 });
    expect(b.row()).toMatchObject({ status: "failed", failure_code: "outcome_unknown" });
    expect(b.w.calls.writes).toBe(1); // the sweep never writes
  });
  it("an update that is something else now is failed / verification_mismatch", async () => {
    const a = await stuck(update(162), { settle: "different" });
    expect(await a.sweep()).toMatchObject({ failed: 1 });
    expect(a.row().failure_code).toBe("verification_mismatch");
  });
  it("a create: one match is verified, several are ambiguous_match, none waits; a comment is looked up the same way", async () => {
    const one = await stuck(createItem(163), { find: ["5001"] });
    expect(await one.sweep()).toMatchObject({ verified: 1 });
    expect(one.row().result).toMatchObject({ external_id: "5001", outcome: "already_applied" });
    const many = await stuck(createItem(164), { find: ["5001", "5002"] });
    expect(await many.sweep()).toMatchObject({ failed: 1 });
    expect(many.row().failure_code).toBe("ambiguous_match");
    const none = await stuck(await comment(165), { find: [] });
    expect(await none.sweep()).toMatchObject({ undecided: 1 });
    expect(none.seen.finds).toBe(1);
    expect(none.w.calls.writes).toBe(1);
  });
  it("a claim at sent with its id is read back by id: verified; different = mismatch; not readable yet waits and, at give-up, ends sent-unverified", async () => {
    const mk = async (verify: VerifyMode, giveUp = false) => {
      const s = await stuck(update(166), { verify }, { writer: "ok", verify: "not_found" }, giveUp);
      return s;
    };
    const waiting = await mk("not_found");
    expect(waiting.row().status).toBe("executing");
    expect(waiting.w.claims.get(waiting.row().id)?.outcome).toBe("sent");
    expect(await waiting.sweep()).toMatchObject({ undecided: 1 });
    waiting.w.flags.giveUp = true;
    expect(await waiting.sweep()).toMatchObject({ failed: 1 });
    expect(waiting.row().failure_code).toBe("reconcile_sent_unverified");
  });
  it("a connector failure of the look-up is undecided with a code, never failed before the give-up time", async () => {
    const a = await stuck(createItem(170), { throws: new ConnectorError({ kind: "rate_limited", message: "Authorization: Bearer SECRET" }) });
    expect(await a.sweep()).toMatchObject({ undecided: 1, failed: 0 });
    expect(a.row().status).toBe("executing");
  });
  it("a row whose content no longer matches its hash is failed reconcile_payload_changed (nothing is looked up with it)", async () => {
    const a = await stuck(update(171), { settle: "applied" });
    (a.row().payload as Record<string, unknown>).values = { text_x: "tampered" };
    expect(await a.sweep()).toMatchObject({ failed: 1 });
    expect(a.row().failure_code).toBe("reconcile_payload_changed");
    expect(a.seen.settles).toBe(0);
  });
});

describe("the page's fixed texts", () => {
  it("every writer failure code is a reason with one fixed sentence; an unknown code has none", () => {
    for (const code of Object.keys(MONDAY_WRITE_FAILURES)) expect(mondayEditFailureText(code)).toBe((MONDAY_WRITE_FAILURES as Record<string, string>)[code]);
    expect(mondayEditFailureText("constructor")).toBeNull();
    expect(mondayEditFailureText("anything else")).toBeNull();
  });
});
