// The in-memory twin of the act.* functions, of the Signal conversation readers and a fake Signal writer for the Signal send tests (T-397). Test support only (this folder is not production code); synthetic
// data (rule 10). It keeps the database's rules that matter here: one action per (connection, client request id), approve by the proposer only, one claim, the text purged with every terminal state, the
// fixed order of the recording calls.
import { randomUUID } from "node:crypto";
import { ConnectorError } from "@nichols/connectors";
import type { SignalSendResult as WriterResult } from "@nichols/connectors/write";
import type { AuditEntry } from "@nichols/core/audit";
import { createAudit } from "@nichols/core/audit";
import type { SignalSendDeps } from "../signal";
import type { Rpc } from "../types";

export const OWNER = "00000000-0000-4000-8000-0000000000a1";
export const OTHER = "00000000-0000-4000-8000-0000000000a2";
export const CONN = "00000000-0000-4000-8000-0000000d5001";
export const OTHER_CONN = "00000000-0000-4000-8000-0000000d5002";
export const CONV = "11111111-2222-4333-8444-555555555555";
export const OTHER_CONV = "11111111-2222-4333-8444-666666666666";
export const CANARY = "CANARY-signal-text-9921";
export const req = (n: number) => `5e11d0c0-0000-4000-8000-${String(n).padStart(12, "0")}`;

export type Row = Record<string, unknown> & { id: string; status: string; payload: Record<string, unknown>; target: Record<string, unknown> };
type DbError = { code?: string; message?: string };
export type Over = {
  /** what `executeWrite` returns (default: sent at 1800000001000) */
  writer?: WriterResult | "throws_before" | "throws_after";
  /** the writer waits for this promise before it answers (a manual gate: no timer) */
  gate?: Promise<void>;
  loadThrows?: ConnectorError;
};

export function world(over: Over = {}) {
  const rows = new Map<string, Row>();
  const claims = new Map<string, { outcome: string | null; external_id: string | null }>();
  const audits: AuditEntry[] = [];
  /** the order of every database function the world answered (the recording order is part of the contract) */
  const log: string[] = [];
  /** the arguments of every call except the proposal (which legitimately carries the text), for the "no text anywhere" tests */
  const args: { fn: string; a: Record<string, unknown> }[] = [];
  const messages: { actionId: string; textHeld: boolean }[] = [];
  const calls = { writes: 0, actions: [] as Record<string, unknown>[], rejects: 0, approvals: 0, loads: 0 };
  const flags = {
    /** a database error at one function: { code?, message } */
    errors: {} as Record<string, DbError | undefined>,
    throws: {} as Record<string, boolean | undefined>,
    /** runs at the start of a database function (to simulate another caller finishing the action meanwhile) */
    hooks: {} as Record<string, (() => void) | undefined>,
    afterApprove: null as ((r: Row) => void) | null,
    mangleClaim: false,
    giveUp: false,
    /** the person owns these connections (signal_connection_ids) and these conversations (signal_conversation_list: id -> connection) */
    connections: [CONN] as string[],
    conversations: { [CONV]: CONN, [OTHER_CONV]: OTHER_CONN } as Record<string, string>,
  };
  const err = (message: string, code = "P0001") => ({ data: null, error: { code, message } });
  const purge = (r: Row) => {
    r.payload = {};
    r.payload_purged_at = new Date().toISOString();
  };
  const impl = (who: string, fn: string, a: Record<string, unknown>): { data: unknown; error: DbError | null } => {
    log.push(fn);
    if (fn !== "act_propose") args.push({ fn, a });
    flags.hooks[fn]?.();
    if (flags.throws[fn]) throw new Error("network down");
    const forced = flags.errors[fn];
    if (forced) return { data: null, error: forced };
    const get = (id: unknown) => [...rows.values()].find((r) => r.id === id && r.lane_id === a.p_lane);
    switch (fn) {
      case "signal_connection_ids":
        return { data: who === OWNER && a.p_uid === OWNER ? flags.connections : [], error: null };
      case "signal_conversation_list":
        return { data: who === OWNER ? Object.entries(flags.conversations).filter(([, c]) => flags.connections.includes(c)).map(([id, connection_id]) => ({ id, connection_id, kind: "direct", title: "Pat Example" })) : [], error: null };
      case "act_propose": {
        const dup = [...rows.values()].find((r) => r.connection_id === a.p_connection && r.target.client_request_id === (a.p_target as Record<string, unknown>).client_request_id);
        if (dup) return dup.payload_sha256 === a.p_hash && JSON.stringify(dup.target) === JSON.stringify(a.p_target) ? { data: dup.id, error: null } : err("act: client_request_id_reused", "23505");
        if ([...rows.values()].filter((r) => r.status === "proposed").length >= 20) return err("act: too many pending proposals in this lane", "54000");
        const id = randomUUID();
        const now = new Date().toISOString();
        rows.set(id, {
          id, lane_id: a.p_lane, action_type: a.p_type, connection_id: a.p_connection, provider: "signal", target: structuredClone(a.p_target) as Record<string, unknown>,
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
        const r = get(a.p_id);
        if (!r) return err("act: not_found", "P0002");
        if (who !== r.proposer_user_id) return err("act: not_found", "P0002");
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
        if (claims.has(r.id)) return err("act: already_claimed");
        if (r.status !== "approved") return err("act: not_approved");
        if (r.approved_by !== r.proposer_user_id) return err("act: not_found", "P0002");
        claims.set(r.id, { outcome: null, external_id: null });
        r.status = "executing";
        r.executing_at = new Date().toISOString();
        return { data: flags.mangleClaim ? { id: "not-a-uuid" } : structuredClone(r), error: null };
      }
      case "act_claim_outcome":
        return { data: claims.get(a.p_id as string)?.outcome ?? null, error: null };
      case "act_claim_sent": {
        const c = claims.get(a.p_id as string);
        if (!c || c.outcome !== null) return err("act: no open claim");
        c.outcome = "sent";
        c.external_id = a.p_external_id as string;
        return { data: null, error: null };
      }
      case "signal_record_sent": {
        const r = get(a.p_action);
        if (!r || claims.get(r.id)?.outcome !== "sent") return err("signal record sent: no timestamp recorded");
        messages.push({ actionId: r.id, textHeld: typeof r.payload.text === "string" });
        return { data: null, error: null };
      }
      case "act_mark_verified": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return err("act: not_executing");
        r.status = "verified";
        r.result = { external_id: a.p_external_id, outcome: a.p_outcome };
        const c = claims.get(r.id);
        if (c) c.outcome = "verified";
        purge(r);
        return { data: null, error: null };
      }
      case "act_mark_failed": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return err("act: not_executing");
        r.status = "failed";
        r.failure_code = a.p_code as string;
        const c = claims.get(r.id);
        if (c) c.outcome = a.p_outcome as string;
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
        if (who !== r.proposer_user_id) return err("act: not_found", "P0002");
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
        if (a.p_outcome === "sent" && claims.get(r.id)?.outcome !== "sent") return err("act: invalid outcome", "22023");
        r.status = "failed";
        r.failure_code = a.p_code as string;
        purge(r);
        return { data: true, error: null };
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
  const deps: SignalSendDeps = {
    jobRpc: async () => jobRpc,
    prepareEmailWrite: async () => {
      throw new Error("not used");
    },
    laneMailboxes: async () => [],
    mailboxAllowed: async () => false,
    readFacts: async () => {
      throw new Error("not used");
    },
    audit,
    loadWriteConnection: async (laneId, connectionId) => {
      calls.loads += 1;
      if (over.loadThrows) throw over.loadThrows;
      return { id: connectionId, lane_id: laneId, provider: "signal" } as never;
    },
    writer: {
      async executeWrite(_l, _c, action) {
        calls.writes += 1;
        calls.actions.push({ ...action });
        if (over.gate) await over.gate;
        const w = over.writer ?? { kind: "sent", timestamp: "1800000001000", alreadyApplied: false };
        if (w === "throws_before") throw new ConnectorError({ kind: "forbidden", message: "The approval is not open for execution" });
        if (w === "throws_after") throw new Error("socket reset");
        return w;
      },
    },
  };
  const ctx = (who = OWNER, lane = "PKG") => ({ laneId: lane as never, userId: who, rpc: rpcFor(who) });
  const input = (over2: Record<string, unknown> = {}) => ({ conversationId: CONV, text: `Hello ${CANARY}`, clientRequestId: req(1), ...over2 });
  return { rows, claims, audits, log, args, messages, calls, flags, deps, ctx, input, rpcFor, jobRpc };
}
