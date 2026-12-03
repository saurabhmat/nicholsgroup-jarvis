// T-352: a forward through the approvals module: payload version 2 (`forwardOf`), the version-1 pin, the placeholder rule (the person's text only), edits that never change
// the kind of mail (T-351 security review), and the executor's mapping of the two definite refusals. A compact in-memory twin of the act.* functions this path uses
// (the full twin is private to email.test.ts); test only. Synthetic data only (rule 10).
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ConnectorError } from "@nichols/connectors";
import { EmailComposeSchema, emailPayloadSchemaVersion } from "@nichols/connectors/comms";
import { FORWARD_NOT_FORWARDABLE_MESSAGE, FORWARD_SOURCE_GONE_MESSAGE, FORWARD_TOO_LONG_MESSAGE, OUTCOME_UNKNOWN_MESSAGE } from "@nichols/connectors/write";
import { createAudit, type AuditEntry } from "@nichols/core/audit";
import { approveAndExecute, editEmailProposal, isReplyRow, proposeEmailAction } from "./email";
import type { ApprovalsDeps, CapabilityFacts, Rpc } from "./types";

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const CONN = "11111111-1111-4111-8111-111111111111";
const MAILBOX = "exec@pkg.example.test";
const ORIGINAL_TEXT = "ORIGINAL-TEXT-CANARY-9c1d";
type Row = Record<string, unknown> & { id: string; status: string; payload: Record<string, unknown>; target: Record<string, unknown> };

function world(over: { writerError?: ConnectorError; resultLeak?: boolean } = {}) {
  const rows = new Map<string, Row>();
  const audits: AuditEntry[] = [];
  const calls = { writes: 0, verifies: 0, sent: [] as { payload: unknown; target: unknown; version: unknown }[], failed: [] as { code: unknown; outcome: unknown }[] };
  const facts: CapabilityFacts = { mailbox: MAILBOX, composeGranted: true, writeActionsAllowed: ["email_send"], approvalsLive: true, stepUpMaxAgeS: 300 };
  const err = (message: string) => ({ data: null, error: { code: "P0001", message } });
  const purge = (r: Row) => {
    delete r.payload.bodyText;
    r.payload_purged_at = new Date().toISOString();
  };
  const impl = (fn: string, a: Record<string, unknown>): { data: unknown; error: { code?: string; message?: string } | null } => {
    const get = (id: unknown) => [...rows.values()].find((r) => r.id === id && r.lane_id === a.p_lane);
    switch (fn) {
      case "act_propose":
      case "act_supersede": {
        const old = fn === "act_supersede" ? get(a.p_old) : undefined;
        const id = randomUUID();
        const now = new Date().toISOString();
        rows.set(id, { id, lane_id: a.p_lane, action_type: old?.action_type ?? a.p_type, connection_id: old?.connection_id ?? a.p_connection, provider: "google", target: structuredClone(a.p_target) as Record<string, unknown>, payload: structuredClone(a.p_payload) as Record<string, unknown>, payload_schema_version: a.p_version, payload_sha256: a.p_hash, rationale: null, source_refs: [], proposer_kind: old ? "user" : a.p_proposer_kind, proposer_user_id: a.p_proposer_user ?? null, derived_from_retrieved: a.p_derived, supersedes_id: old?.id ?? null, superseded_by_id: null, status: "proposed", expires_at: new Date(Date.now() + 72 * 3600_000).toISOString(), approved_by: null, approved_at: null, approved_hash: null, executed_at: null, verified_at: null, result: {}, failure_code: null, payload_purged_at: null, created_at: now, updated_at: now });
        if (old) {
          old.status = "invalidated";
          old.superseded_by_id = id;
          purge(old);
        }
        return { data: id, error: null };
      }
      case "act_get":
        return { data: [get(a.p_id)].filter(Boolean), error: null };
      case "act_approve": {
        const r = get(a.p_id);
        if (!r) return err("act: not_found");
        if (r.status !== "proposed") return err("act: not_pending");
        if (a.p_hash_seen !== r.payload_sha256) return err("act: hash_mismatch");
        Object.assign(r, { status: "approved", approved_by: OWNER, approved_at: new Date().toISOString(), approved_hash: r.payload_sha256 });
        return { data: r.payload_sha256, error: null };
      }
      case "act_claim_execution": {
        const r = get(a.p_id);
        if (!r || r.status !== "approved") return err("act: not_approved");
        r.status = "executing";
        return { data: structuredClone(r), error: null };
      }
      case "act_claim_sent":
        return { data: null, error: null };
      case "act_mark_verified": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return err("act: not_executing");
        r.status = "verified";
        purge(r);
        return { data: null, error: null };
      }
      case "act_mark_failed": {
        const r = get(a.p_id);
        if (!r || r.status !== "executing") return err("act: not_executing");
        r.status = "failed";
        r.failure_code = a.p_code;
        calls.failed.push({ code: a.p_code, outcome: a.p_outcome });
        purge(r);
        return { data: null, error: null };
      }
      case "act_action_state": {
        const r = get(a.p_id);
        return { data: r ? [{ status: r.status, failure_code: r.failure_code ?? null }] : [], error: null };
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
    async executeWrite(_l: unknown, _c: unknown, action: { payload: unknown; target: unknown; payload_schema_version: unknown }) {
      calls.writes += 1;
      calls.sent.push({ payload: structuredClone(action.payload), target: structuredClone(action.target), version: action.payload_schema_version });
      if (over.writerError) throw over.writerError;
      return { outcome: "accepted" as const, external_id: "gmail-msg-1", executed_at: new Date().toISOString(), provider_tid: null, ...(over.resultLeak ? { leaked: ORIGINAL_TEXT, nested: { text: ORIGINAL_TEXT } } : {}) };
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
    // The connectors' own rules, as `prepareWrite` applies them: the real compose schema, the target keys, the payload version.
    async prepareEmailWrite(_l, connectionId, intent) {
      const parsed = EmailComposeSchema.safeParse(intent.compose);
      if (!parsed.success) throw new ConnectorError({ kind: "invalid_input", message: "Invalid mail write intent" });
      const c = parsed.data;
      return {
        connection: { id: connectionId } as never,
        proposed: {
          target: { mailbox: MAILBOX, ...(c.inReplyTo ? { thread_id: c.inReplyTo.threadId } : {}), ...(c.forwardOf ? { forward_of: c.forwardOf.messageId } : {}) },
          payload: JSON.parse(JSON.stringify(c)) as Record<string, unknown>,
          payload_schema_version: emailPayloadSchemaVersion(c),
        },
      } as never;
    },
    laneMailboxes: async () => [MAILBOX],
    mailboxAllowed: async (_l, address) => address.toLowerCase() === MAILBOX,
    readFacts: async () => facts,
    loadWriteConnection: async () => ({ id: CONN }) as never,
    writer: writer as never,
    audit,
  };
  return { rows, audits, calls, deps, ctx: { laneId: "PKG", userId: OWNER, rpc } };
}

const propose = (deps: ApprovalsDeps, compose: Record<string, unknown>, type: "email.send" | "email.save_draft" = "email.send") =>
  proposeEmailAction(deps, "PKG", { actionType: type, connectionId: CONN, compose: { to: ["dave@beta.example.test"], subject: "x", bodyText: "FYI", ...compose } as never, proposerKind: "user", proposerUserId: OWNER, derivedFromRetrieved: false });
const FWD = { subject: "Fwd: Quarterly numbers", bodyText: "FYI, see below.", forwardOf: { messageId: "orig1" } };
const REPLY = { to: ["dana@beta.example.test"], cc: ["eve@beta.example.test"], subject: "Re: Quarterly update", bodyText: "Thanks Dana.", inReplyTo: { threadId: "thread-1", messageId: "parent1" } };

describe("version 1 is unchanged through buildProposal (literal hashes computed on the code before T-352)", () => {
  it("a new mail and a reply keep version 1 and their old hashes", async () => {
    const w = world();
    const n = await propose(w.deps, { to: ["dana@beta.example.test"], subject: "Quarterly update", bodyText: "Thanks Dana." });
    expect(n.hash).toBe("7e84523e4237c4ec4fcd1a592d2430681b37b85fa4299ccec34f968aa6bbe79c");
    const r = await propose(w.deps, REPLY);
    expect(r.hash).toBe("aa35bafb4750581945e3885d2e3b7c520bf867b9b1a3124c86bf21fbe75b85de");
    expect(w.rows.get(n.id)).toMatchObject({ payload_schema_version: 1, target: { mailbox: MAILBOX } });
    expect(w.rows.get(r.id)).toMatchObject({ payload_schema_version: 1, target: { mailbox: MAILBOX, thread_id: "thread-1" } });
    expect(Object.keys(w.rows.get(n.id)?.payload ?? {})).not.toContain("forwardOf");
  });
});

describe("a forward proposal (buildProposal)", () => {
  it("is payload version 2 with target {mailbox, forward_of}, the id only, no text of the original; the sending mailbox rule is unchanged", async () => {
    const w = world();
    const { id } = await propose(w.deps, FWD);
    const row = w.rows.get(id);
    expect(row).toMatchObject({ payload_schema_version: 2, target: { mailbox: MAILBOX, forward_of: "orig1" } });
    expect(Object.keys(row?.target ?? {}).sort()).toEqual(["forward_of", "mailbox"]);
    expect(row?.payload).toMatchObject({ forwardOf: { messageId: "orig1" }, subject: "Fwd: Quarterly numbers", bodyText: "FYI, see below." });
    expect(JSON.stringify(row)).not.toContain(ORIGINAL_TEXT);
    await expect(propose(w.deps, { ...FWD, fromMailbox: "someone@else.example.test" })).rejects.toMatchObject({ code: "sender_mismatch" });
  });
  it("refuses a mail that is also a reply, and a forward saved as a draft; nothing is stored", async () => {
    const w = world();
    await expect(propose(w.deps, { ...FWD, inReplyTo: { threadId: "t", messageId: "m" } })).rejects.toMatchObject({ code: "invalid" });
    await expect(propose(w.deps, FWD, "email.save_draft")).rejects.toMatchObject({ code: "invalid" });
    expect(w.rows.size).toBe(0);
  });
});

describe("isReplyRow and the placeholder rule", () => {
  it("is true for a reply target and a forward target, false for a new mail", () => {
    expect(isReplyRow({ target: { mailbox: MAILBOX, thread_id: "t" } })).toBe(true);
    expect(isReplyRow({ target: { mailbox: MAILBOX, forward_of: "m" } })).toBe(true);
    expect(isReplyRow({ target: { mailbox: MAILBOX } })).toBe(false);
  });
  it("a forward whose FIXED subject holds '[amount]' is approved and sent; a placeholder in the person's own text blocks it before any send", async () => {
    const w = world();
    const ok = await propose(w.deps, { ...FWD, subject: "Fwd: Invoice [amount] due {{name}}" });
    await expect(approveAndExecute(w.deps, w.ctx, { actionId: ok.id, hashSeen: ok.hash })).resolves.toMatchObject({ status: "verified" });
    expect(w.calls.writes).toBe(1);
    const bad = await propose(w.deps, { ...FWD, bodyText: "Please see [amount] below" });
    await expect(approveAndExecute(w.deps, w.ctx, { actionId: bad.id, hashSeen: bad.hash })).rejects.toMatchObject({ code: "placeholder_in_body" });
    expect(w.calls.writes).toBe(1);
  });
  it("the writer receives version 2 and the forward_of target, and a double approve makes one write", async () => {
    const w = world();
    const p = await propose(w.deps, FWD);
    await approveAndExecute(w.deps, w.ctx, { actionId: p.id, hashSeen: p.hash });
    await expect(approveAndExecute(w.deps, w.ctx, { actionId: p.id, hashSeen: p.hash })).rejects.toMatchObject({ code: "not_pending" });
    expect(w.calls.writes).toBe(1);
    expect(w.calls.sent[0]).toMatchObject({ version: 2, target: { mailbox: MAILBOX, forward_of: "orig1" }, payload: { forwardOf: { messageId: "orig1" } } });
  });
});

describe("the executor maps a forward's refusals", () => {
  const run = async (e: ConnectorError) => {
    const w = world({ writerError: e });
    const p = await propose(w.deps, FWD);
    const res = await approveAndExecute(w.deps, w.ctx, { actionId: p.id, hashSeen: p.hash });
    return { w, res, p };
  };
  it("forward_source_gone is a definite failure", async () => {
    const { w, res } = await run(new ConnectorError({ kind: "not_found", message: FORWARD_SOURCE_GONE_MESSAGE }));
    expect(res).toMatchObject({ status: "failed", failureCode: "forward_source_gone" });
    expect(w.calls.failed).toEqual([{ code: "forward_source_gone", outcome: "error" }]);
  });
  it("forward_too_long is a definite failure", async () => {
    const { w, res } = await run(new ConnectorError({ kind: "invalid_input", message: FORWARD_TOO_LONG_MESSAGE }));
    expect(res).toMatchObject({ status: "failed", failureCode: "forward_too_long" });
    expect(w.calls.failed).toEqual([{ code: "forward_too_long", outcome: "error" }]);
  });
  it("a draft as the original is a definite failure (forward_not_forwardable)", async () => {
    const { w, res } = await run(new ConnectorError({ kind: "invalid_input", message: FORWARD_NOT_FORWARDABLE_MESSAGE }));
    expect(res).toMatchObject({ status: "failed", failureCode: "forward_not_forwardable" });
    expect(w.calls.failed).toEqual([{ code: "forward_not_forwardable", outcome: "error" }]);
  });
  it("an ambiguous failure during the send stays outcome_unknown (never a resend), and an unread original is a plain definite failure", async () => {
    const a = await run(new ConnectorError({ kind: "provider_error", message: OUTCOME_UNKNOWN_MESSAGE }));
    expect(a.res).toMatchObject({ status: "failed", failureCode: "outcome_unknown" });
    expect(a.w.calls.failed).toEqual([{ code: "outcome_unknown", outcome: "outcome_unknown" }]);
    expect(a.w.calls.writes).toBe(1);
    const b = await run(new ConnectorError({ kind: "rate_limited", message: "could not be read" }));
    expect(b.w.calls.failed).toEqual([{ code: "execution_error", outcome: "error" }]);
  });
  it("the audit, the stored rows and what the executor returns never hold the original's text, even when the writer's error and result carry it", async () => {
    // A ConnectorError is not extensible: a derived object carries the extra field and the cause chain (instanceof and `info` still hold).
    const base = new ConnectorError({ kind: "not_found", message: FORWARD_SOURCE_GONE_MESSAGE });
    const e = Object.create(base, { extra: { value: ORIGINAL_TEXT, enumerable: true }, cause: { value: new Error(`original: ${ORIGINAL_TEXT}`), enumerable: true } }) as ConnectorError;
    const failed = await run(e);
    const ok = world({ resultLeak: true });
    const p = await propose(ok.deps, FWD);
    const res = await approveAndExecute(ok.deps, ok.ctx, { actionId: p.id, hashSeen: p.hash });
    expect(res).toEqual({ status: "verified", actionId: p.id });
    expect(JSON.stringify([failed.w.audits, [...failed.w.rows.values()], failed.res, failed.w.calls.failed, ok.audits, [...ok.rows.values()], res])).not.toContain(ORIGINAL_TEXT);
    expect(JSON.stringify(ok.calls.sent)).not.toContain(ORIGINAL_TEXT);
  });
});

describe("editEmailProposal: an edit never changes what kind of mail it is (9b)", () => {
  const edited = (w: ReturnType<typeof world>, id: string, changes: Record<string, unknown>) => editEmailProposal(w.deps, w.ctx, id, changes as never);

  it("a forward keeps forwardOf, its target and version 2 when the text or recipients change", async () => {
    const w = world();
    const { id } = await propose(w.deps, FWD);
    const r = await edited(w, id, { bodyText: "New words.", to: ["erin@beta.example.test"] });
    expect(r.unchanged).toBe(false);
    expect(w.rows.get(r.id)).toMatchObject({ payload_schema_version: 2, target: { mailbox: MAILBOX, forward_of: "orig1" }, payload: { forwardOf: { messageId: "orig1" }, bodyText: "New words.", subject: "Fwd: Quarterly numbers" } });
    expect(w.rows.get(id)?.status).toBe("invalidated");
  });
  it("refuses a subject change for a forward (like a reply); the same subject is fine", async () => {
    const w = world();
    const { id } = await propose(w.deps, FWD);
    await expect(edited(w, id, { subject: "Fwd: something else" })).rejects.toMatchObject({ code: "reply_subject_fixed" });
    await expect(edited(w, id, { subject: "Fwd: Quarterly numbers" })).resolves.toMatchObject({ unchanged: true });
  });
  const attempts: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["reply -> forward", REPLY, { forwardOf: { messageId: "orig1" } }],
    ["reply -> forward (and the reply removed)", REPLY, { forwardOf: { messageId: "orig1" }, inReplyTo: undefined }],
    ["forward -> reply", FWD, { inReplyTo: { threadId: "t", messageId: "m" } }],
    ["forward -> reply (and the forward removed)", FWD, { inReplyTo: { threadId: "t", messageId: "m" }, forwardOf: undefined }],
    ["forward of A -> forward of B", FWD, { forwardOf: { messageId: "orig2" } }],
    ["new mail -> forward", { subject: "New", bodyText: "Hello" }, { forwardOf: { messageId: "orig1" } }],
    ["new mail -> reply", { subject: "New", bodyText: "Hello" }, { inReplyTo: { threadId: "t", messageId: "m" } }],
    ["forward -> new mail (forwardOf null)", FWD, { forwardOf: null }],
    ["reply -> new mail (inReplyTo null)", REPLY, { inReplyTo: null }],
    ["reply in thread A -> reply in thread B", REPLY, { inReplyTo: { threadId: "other", messageId: "parent1" } }],
    ["reply to message A -> reply to message B", REPLY, { inReplyTo: { threadId: "thread-1", messageId: "other" } }],
  ];
  it.each(attempts)("refuses %s: not_editable, no new row, the old one untouched", async (_n, start, change) => {
    const w = world();
    const { id } = await propose(w.deps, start);
    const before = structuredClone([...w.rows.values()]);
    await expect(edited(w, id, { bodyText: "other words", ...change })).rejects.toMatchObject({ code: "not_editable" });
    expect([...w.rows.values()]).toEqual(before);
  });
  it("a key that is present but undefined (a spread) is 'not given': a reply and a forward edit normally", async () => {
    const w = world();
    const r = await propose(w.deps, REPLY);
    await expect(edited(w, r.id, { inReplyTo: undefined, forwardOf: undefined, bodyText: "Changed." })).resolves.toMatchObject({ unchanged: false });
    const f = await propose(w.deps, FWD);
    const res = await edited(w, f.id, { forwardOf: undefined, inReplyTo: undefined, bodyText: "Changed." });
    expect(w.rows.get(res.id)).toMatchObject({ payload_schema_version: 2, target: { forward_of: "orig1" } });
  });
  it("the same inReplyTo with its keys in another order is a no-op, not a change", async () => {
    const w = world();
    const r = await propose(w.deps, REPLY);
    await expect(edited(w, r.id, { inReplyTo: { messageId: "parent1", threadId: "thread-1" }, bodyText: "Changed." })).resolves.toMatchObject({ unchanged: false });
  });
  it("a value equal to the current one is a no-op (the form may send the whole row back)", async () => {
    const w = world();
    const f = await propose(w.deps, FWD);
    await expect(edited(w, f.id, { forwardOf: { messageId: "orig1" }, bodyText: "Changed." })).resolves.toMatchObject({ unchanged: false });
    const r = await propose(w.deps, REPLY);
    await expect(edited(w, r.id, { inReplyTo: REPLY.inReplyTo, bodyText: "Changed." })).resolves.toMatchObject({ unchanged: false });
  });
  it("refuses a stored row whose target disagrees with its payload (an edit never silently corrects it)", async () => {
    const w = world();
    const { id } = await propose(w.deps, FWD);
    (w.rows.get(id) as Row).target = { mailbox: MAILBOX, forward_of: "orig2" };
    await expect(edited(w, id, { bodyText: "x" })).rejects.toMatchObject({ code: "not_editable" });
    const r = await propose(w.deps, REPLY);
    (w.rows.get(r.id) as Row).target = { mailbox: MAILBOX };
    await expect(edited(w, r.id, { bodyText: "x" })).rejects.toMatchObject({ code: "not_editable" });
  });
});
