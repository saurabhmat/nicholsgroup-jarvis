// The in-memory twin of the act.* functions, a fake connector read side and a fake Monday writer for the Monday edit tests (T-381). Test support only (this folder is not production code); synthetic data (rule 10).
import { randomUUID } from "node:crypto";
import { ConnectorError } from "@nichols/connectors";
import { MONDAY_WRITE_FAILURES } from "@nichols/connectors/write";
import type { AuditEntry } from "@nichols/core/audit";
import { createAudit } from "@nichols/core/audit";
import { runMondayEdit, type MondayEditDeps, type MondayEditInput } from "../monday";
import type { CapabilityFacts, Rpc } from "../types";

export const OWNER = "00000000-0000-4000-8000-0000000000a1";
export const OTHER = "00000000-0000-4000-8000-0000000000a2";
export const VIEWER = "00000000-0000-4000-8000-0000000000a3";
export const CONN = "00000000-0000-4000-8000-0000000c4001";
export const EMAIL = "robert@pubk.example.test";
export const BOARD = "1001";
export const SUBBOARD = "1002";
export const ITEM = "2001";
export const SUBITEM = "3001";
export const FOREIGN = "4001";
export const GROUP = "topics";
export const CANARY = "CANARY-monday-text-77";
export const req = (n: number) => `5e11d0c0-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const sha = (s: string) => import("node:crypto").then((c) => c.createHash("sha256").update(s, "utf8").digest("hex"));

export type Row = Record<string, unknown> & { id: string; status: string; payload: Record<string, unknown>; target: Record<string, unknown> };
export type WriterMode = "ok" | "already_applied" | "timeout" | "forbidden" | "target_changed" | "throttled" | "plain_throw" | "no_id";
export type VerifyMode = "ok" | "mismatch" | "not_found" | "timeout";

export const fixed = (code: keyof typeof MONDAY_WRITE_FAILURES, kind: ConstructorParameters<typeof ConnectorError>[0]["kind"]) => new ConnectorError({ kind, message: MONDAY_WRITE_FAILURES[code] });

export const statusSettings = { labels: { "0": "Working", "1": "Done", "2": "Stuck" } };
export const columns = [
  { id: "status", title: "Status", type: "status", settings: statusSettings },
  { id: "text_x", title: "Note", type: "text", settings: null },
  { id: "date_x", title: "Due", type: "date", settings: null },
  { id: "formula_x", title: "Calc", type: "formula", settings: null },
  { id: "name", title: "Name", type: "name", settings: null },
];
export const cells = () =>
  new Map<string, { text: string | null; value: unknown }>([
    ["status", { text: "Working", value: { index: 0 } }],
    ["text_x", { text: "old", value: "old" }],
    ["date_x", { text: "2026-12-01", value: { date: "2026-12-01" } }],
  ]);
export const place = (itemId: string, boardId: string | null, over: Record<string, unknown> = {}) => ({ itemId, boardId, groupId: GROUP, parentItemId: null, parentBoardId: null, ...over });

export type Over = {
  facts?: Partial<CapabilityFacts>;
  role?: boolean;
  noConnection?: boolean;
  guard?: { verdict: string; allowlist?: string[] };
  places?: Record<string, ReturnType<typeof place>>;
  writer?: WriterMode;
  verify?: VerifyMode;
  /** The writer waits for this promise before it answers (a manual gate: no timer). */
  gate?: Promise<void>;
  markVerifiedThrows?: boolean;
  readThrows?: ConnectorError;
  /** `loadWriteConnection` fails with this (the connection went away between the approve and the claim). */
  loadThrows?: ConnectorError;
};

export function world(over: Over = {}) {
  const rows = new Map<string, Row>();
  const claims = new Map<string, { outcome: string | null; external_id: string | null }>();
  const audits: AuditEntry[] = [];
  const calls = { reads: 0, guard: 0, writes: 0, verifies: 0, actions: [] as Record<string, unknown>[], rejects: 0, approvals: 0 };
  const flags = { approve: null as string | null, approveThrows: false, afterApprove: null as ((r: Row) => void) | null, giveUp: false, claimError: null as string | null, mangleClaim: false };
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
        return { data: flags.mangleClaim ? { id: "not-a-uuid" } : structuredClone(r), error: null };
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
      if (over.loadThrows) throw over.loadThrows;
      monday.loads.push(`${laneId}:${connectionId}`);
      return { id: connectionId } as never;
    },
    writer: {
      async executeWrite(_l, _c, action) {
        calls.writes += 1;
        calls.actions.push({ ...action });
        if (over.gate) await over.gate;
        const mode = over.writer ?? "ok";
        const id = action.action_type.includes("create") ? "5001" : ITEM;
        if ((mode === "ok" || mode === "already_applied") && action.action_type === "monday.item.update") {
          // the fake item really changes (B1: a repeat of a saved request reads the NEW value)
          const st = states.get(String((action.target as Record<string, unknown>).item_id));
          const p = action.payload as { values: Record<string, unknown>; name?: string };
          if (st) {
            for (const [col, value] of Object.entries(p.values)) st.cells.set(col, { text: typeof value === "string" ? value : "", value });
            if (p.name !== undefined) st.name = p.name;
          }
        }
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


/** The one user step over these deps, for a test outside this package (the name `runMondayEdit` is restricted by lint to the approvals package and the edit route). */
export const editRunner = (deps: MondayEditDeps) => (input: MondayEditInput) => runMondayEdit(deps, input);
