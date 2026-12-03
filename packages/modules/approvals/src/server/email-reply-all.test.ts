// T-350 review fix (acceptance 7 for the Reply all shape): a reply with TWO To addresses and a Cc, with `inReplyTo`, goes propose -> approve -> execute once (a second execute is a no-op) -> verify -> audit -> the body is purged.
// A compact in-memory twin of the act.* functions this path uses (the full twin is private to email.test.ts); test only. Synthetic data (rule 10).
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAudit, type AuditEntry } from "@nichols/core/audit";
import { approveAndExecute, executeApproved, proposeEmailAction } from "./email";
import type { ApprovalsDeps, CapabilityFacts, Rpc } from "./types";

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const CONN = "00000000-0000-4000-8000-000000002901";
const MAILBOX = "me@pkg.example.test";
const CANARY = "REPLY-ALL-BODY-CANARY-1b2c";
type Row = Record<string, unknown> & { id: string; status: string; payload: Record<string, unknown> };

function world() {
  const rows = new Map<string, Row>();
  const audits: AuditEntry[] = [];
  const calls = { writes: 0, verifies: 0, claims: 0, sentPayloads: [] as unknown[] };
  const facts: CapabilityFacts = { mailbox: MAILBOX, composeGranted: true, writeActionsAllowed: ["email_send"], approvalsLive: true, stepUpMaxAgeS: 300 };
  const err = (message: string) => ({ data: null, error: { code: "P0001", message } });
  const impl = (fn: string, a: Record<string, unknown>): { data: unknown; error: { code?: string; message?: string } | null } => {
    const get = (id: unknown) => [...rows.values()].find((r) => r.id === id && r.lane_id === a.p_lane);
    switch (fn) {
      case "act_propose": {
        const id = randomUUID();
        const now = new Date().toISOString();
        rows.set(id, { id, lane_id: a.p_lane, action_type: a.p_type, connection_id: a.p_connection, provider: "google", target: structuredClone(a.p_target), payload: structuredClone(a.p_payload) as Record<string, unknown>, payload_schema_version: a.p_version, payload_sha256: a.p_hash, rationale: null, source_refs: [], proposer_kind: a.p_proposer_kind, proposer_user_id: a.p_proposer_user ?? null, derived_from_retrieved: a.p_derived, supersedes_id: null, superseded_by_id: null, status: "proposed", expires_at: new Date(Date.now() + 72 * 3600_000).toISOString(), approved_by: null, approved_at: null, approved_hash: null, executed_at: null, verified_at: null, result: {}, failure_code: null, payload_purged_at: null, created_at: now, updated_at: now });
        return { data: id, error: null };
      }
      case "act_get":
        return { data: [get(a.p_id)].filter(Boolean), error: null };
      case "act_approve": {
        const r = get(a.p_id);
        if (!r) return err("act: not_found");
        if (r.status !== "proposed") return err("act: not_pending");
        if (a.p_hash_seen !== r.payload_sha256) return err("act: hash_mismatch");
        r.status = "approved";
        r.approved_by = OWNER;
        r.approved_at = new Date().toISOString();
        r.approved_hash = r.payload_sha256;
        return { data: r.payload_sha256, error: null };
      }
      case "act_claim_execution": {
        const r = get(a.p_id);
        if (!r || r.status !== "approved") return err("act: not_approved");
        calls.claims += 1;
        r.status = "executing";
        return { data: structuredClone(r), error: null };
      }
      case "act_claim_sent":
        return { data: null, error: null };
      case "act_mark_verified": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return err("act: not_executing");
        r.status = "verified";
        delete r.payload.bodyText; // the D-19 purge, as act.mark_verified does
        r.payload_purged_at = new Date().toISOString();
        return { data: null, error: null };
      }
      case "act_action_state": {
        const r = get(a.p_id);
        return { data: r ? [{ status: r.status, failure_code: null }] : [], error: null };
      }
      case "has_lane_role":
        return { data: a.p_uid === OWNER, error: null };
      default:
        return err("unknown function");
    }
  };
  const rpc: Rpc = async (fn, args) => impl(fn, args);
  const writer = {
    provider: "google" as const,
    actionTypes: ["email.send"],
    async executeWrite(_l: unknown, _c: unknown, action: { payload: unknown }) {
      calls.writes += 1;
      calls.sentPayloads.push(structuredClone(action.payload));
      return { outcome: "accepted" as const, external_id: "gmail-msg-1", executed_at: new Date().toISOString(), provider_tid: null };
    },
    async verifyWrite() {
      calls.verifies += 1;
    },
  };
  const audit = createAudit(async (row) => {
    audits.push({ laneId: row.p_lane_id, actor: row.p_actor_kind === "user" ? { kind: "user", userId: row.p_actor_id ?? "" } : { kind: row.p_actor_kind as "service" }, action: row.p_action, ...(row.p_target ? { target: row.p_target } : {}), metadata: row.p_metadata });
  });
  const deps: ApprovalsDeps = {
    jobRpc: async () => rpc,
    async prepareEmailWrite(_l, connectionId, intent) {
      const compose = intent.compose as Record<string, unknown>;
      return { connection: { id: connectionId } as never, proposed: { target: { mailbox: MAILBOX, thread_id: (compose.inReplyTo as { threadId: string }).threadId }, payload: compose, payload_schema_version: 1 } };
    },
    laneMailboxes: async () => [MAILBOX],
    mailboxAllowed: async (_l, address) => address.toLowerCase() === MAILBOX,
    readFacts: async () => facts,
    loadWriteConnection: async () => ({ id: CONN }) as never,
    writer: writer as never,
    audit,
  };
  return { rows, audits, calls, deps, ctx: { laneId: "PKG", userId: OWNER, rpc }, rpc };
}

const replyAll = {
  actionType: "email.send" as const,
  connectionId: CONN,
  compose: { to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"], bcc: [], subject: "Re: Alpha Co plan", bodyText: `Noted. ${CANARY}`, inReplyTo: { threadId: "t-100", messageId: "m-100" } },
  proposerKind: "user" as const,
  proposerUserId: OWNER,
  derivedFromRetrieved: true,
};

describe("a Reply all shaped send (two To, one Cc, inReplyTo)", () => {
  it("propose, approve the returned hash, execute once, verify, audit, and purge the body", async () => {
    const w = world();
    const { id, hash } = await proposeEmailAction(w.deps, "PKG", replyAll);
    expect(w.rows.get(id)?.payload).toMatchObject({ to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"], inReplyTo: { threadId: "t-100", messageId: "m-100" } });
    expect(await approveAndExecute(w.deps, w.ctx, { actionId: id, hashSeen: hash })).toEqual({ status: "verified", actionId: id });
    expect(w.calls).toMatchObject({ writes: 1, verifies: 1, claims: 1 });
    expect(w.calls.sentPayloads[0]).toMatchObject({ to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"] });
    expect(w.rows.get(id)).toMatchObject({ status: "verified" });
    expect(w.rows.get(id)?.payload.bodyText).toBeUndefined(); // purged
    expect(w.rows.get(id)?.payload.to).toEqual(["alice@alpha.example.test", "bob@beta.example.test"]); // the recipients stay for the history
    expect(w.audits.map((a) => a.action)).toEqual(["action.proposed", "action.approved", "action.execute_started", "action.verified"]);
    expect(JSON.stringify(w.audits)).not.toContain(CANARY);
  });

  it("a second execute is a no-op: still one write", async () => {
    const w = world();
    const { id, hash } = await proposeEmailAction(w.deps, "PKG", replyAll);
    await approveAndExecute(w.deps, w.ctx, { actionId: id, hashSeen: hash });
    await executeApproved(w.deps, "PKG", id).catch(() => undefined);
    await expect(approveAndExecute(w.deps, w.ctx, { actionId: id, hashSeen: hash })).rejects.toMatchObject({ code: "not_pending" });
    expect(w.calls.writes).toBe(1);
  });
});
