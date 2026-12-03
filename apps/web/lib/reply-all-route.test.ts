// T-350: the approvals route with Reply all. The modes (`forward` is a context mode only since T-354), the Microsoft-style message id, the roles, `reply_all_not_offered`, cross-lane case 2 with its positive control, and the
// Send sequence of acceptance 7 at the route: ONE proposal with exactly the submitted lists, then ONE approve of the hash it returned, after a fresh authenticator code (or `step_up_required` and nothing approved).
// The approvals module's own functions are faked here; its executor, purge and audit are proven in packages/modules/approvals. Synthetic data only (rule 10).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import type { ApprovalsPublicDeps } from "@nichols/approvals/server";

const mod = vi.hoisted(() => ({ propose: vi.fn(), edit: vi.fn(), list: vi.fn(), get: vi.fn() }));
vi.mock("@nichols/approvals/server", async (orig) => ({ ...(await orig<typeof import("@nichols/approvals/server")>()), proposeEmailAction: mod.propose, editEmailProposal: mod.edit, listApprovals: mod.list, getApproval: mod.get }));

import { handleApprovals } from "./approvals";
import { createLimiter } from "./reply";

const USER = "00000000-0000-4000-8000-0000000000a1";
const ID = "00000000-0000-4000-8000-0000000000aa";
const HASH = "c".repeat(64);
const ME = "me@pkg.example.test";
const MSG_A = "m-aa";
const MSG_B = "m-bb";
const MS_ID = `AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A${"x".repeat(60)}AAAB5sOXEAAA=`;
const facts = { mailbox: ME, composeGranted: true, writeActionsAllowed: ["email_send"], approvalsLive: true, stepUpMaxAgeS: 300 };
const recipients = (...a: string[]) => a.map((address) => ({ name: "", address }));

function setup(opts: { role?: "ok" | "forbidden"; stepUp?: "ok" | "required"; to?: unknown[]; approve?: () => Promise<unknown> } = {}) {
  const rpcCalls: { fn: string; lane: unknown; id: unknown }[] = [];
  const rows: Record<string, { lane: string; to: unknown[] }> = {
    [MSG_A]: { lane: "AA", to: opts.to ?? recipients(ME, "bob@beta.example.test") },
    [MSG_B]: { lane: "BB", to: recipients("zed@beta.example.test") },
    [MS_ID]: { lane: "AA", to: recipients(ME, "bob@beta.example.test") },
  };
  const rpc = async (fn: string, args: Record<string, unknown> = {}) => {
    rpcCalls.push({ fn, lane: args.p_lane, id: args.p_message_id });
    if (fn === "inbox_message_ref") {
      const r = rows[String(args.p_message_id)];
      return { data: r && r.lane === args.p_lane ? [{ message_id: args.p_message_id, connection_id: "conn-a", provider: "google", from_name: "Alice", from_address: "alice@alpha.example.test", to_recipients: r.to, cc_recipients: recipients("carol@alpha.example.test"), subject: "Alpha Co plan", received_at: "2026-11-12T10:00:00Z", thread_id: "t1" }] : [], error: null };
    }
    if (fn === "act_reply_state") return { data: [{ pending_id: null, blocked: false, already_sent_at: null }], error: null };
    if (fn === "act_get") return { data: [{ connection_id: "conn-a", action_type: "email.send" }], error: null };
    return { data: null, error: null };
  };
  const client = { schema: () => ({ rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { llm_allowed_categories: ["email"], store_outbound_drafts: true }, error: null }) }) }) }) }) };
  const requireRole = vi.fn(async (lane: string) => {
    if (opts.role === "forbidden") throw new AuthError("forbidden");
    return { session: { userId: USER }, laneId: lane, client } as never;
  });
  const requireStepUp = vi.fn(async () => {
    if (opts.stepUp === "required") throw new AuthError("step_up_required");
    return {} as never;
  });
  const approve = vi.fn<(ctx: unknown, input: unknown) => Promise<unknown>>(opts.approve ?? (async () => ({ status: "verified" as const, actionId: ID })));
  const readBody = vi.fn(async () => ({ text: "Hi", truncated: false }));
  const approvals = { jobRpc: async () => async () => ({ data: 0, error: null }), readFacts: async () => facts, laneMailboxes: async () => [ME], audit: { log: async () => undefined } } as unknown as ApprovalsPublicDeps;
  const deps = { guards: async () => ({ requireRole, requireStepUp }), approvals, approve: approve as never, reply: { readBody, llm: () => ({ configured: false as const }), limiter: createLimiter({ windowMs: 60_000, max: 1 }), now: Date.now } };
  return { rpcCalls, requireRole, requireStepUp, approve, readBody, deps };
}
const post = (lane: string, body: unknown) => {
  const text = JSON.stringify(body);
  return new Request(`http://localhost/api/lanes/${lane}/approvals`, { method: "POST", headers: { "content-type": "application/json", "content-length": String(text.length) }, body: text });
};
const SEND = { action: "propose_reply", messageId: MSG_A, mode: "reply_all", to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"], bodyText: "Noted." };

beforeEach(() => {
  mod.propose.mockReset().mockResolvedValue({ id: ID, hash: HASH });
  mod.edit.mockReset().mockResolvedValue({ id: ID, hash: HASH, unchanged: false });
  mod.list.mockReset().mockResolvedValue([]);
  mod.get.mockReset();
});

describe("modes and the message id", () => {
  it("reply_context answers the mode's defaults (acceptance 6); the mode defaults to reply; `propose_reply` refuses `forward` (T-354)", async () => {
    const s = setup();
    const all = (await (await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A, mode: "reply_all" }), "AA", s.deps as never)).json()) as { context: { mode: string; defaults: unknown; replyAll: unknown } };
    expect(all.context).toMatchObject({ mode: "reply_all", defaults: { to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"] }, replyAll: { offered: true } });
    const one = (await (await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A }), "AA", s.deps as never)).json()) as { context: { mode: string; defaults: unknown } };
    expect(one.context).toMatchObject({ mode: "reply", defaults: { to: ["alice@alpha.example.test"], cc: [] } });
    // T-354: the context answers `forward` too; `propose_reply` never takes it (a forward has its own action).
    for (const mode of ["REPLY", "", 1, null]) {
      expect((await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A, mode }), "AA", s.deps as never)).status, String(mode)).toBe(400);
      expect((await handleApprovals(post("AA", { ...SEND, mode }), "AA", s.deps as never)).status, String(mode)).toBe(400);
    }
    expect((await handleApprovals(post("AA", { ...SEND, mode: "forward" }), "AA", s.deps as never)).status).toBe(400);
    expect((await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A, mode: "forward" }), "AA", s.deps as never)).status).toBe(200);
    expect(mod.propose).not.toHaveBeenCalled();
  });

  it("acceptance point 3: a Microsoft-style message id (long, with `=`) is accepted by every reply action; a path-breaking id is refused", async () => {
    const s = setup();
    expect((await handleApprovals(post("AA", { action: "reply_context", messageId: MS_ID, mode: "reply_all" }), "AA", s.deps as never)).status).toBe(200);
    expect((await handleApprovals(post("AA", { ...SEND, messageId: MS_ID }), "AA", s.deps as never)).status).toBe(200);
    expect((await handleApprovals(post("AA", { action: "draft_reply", messageId: MS_ID }), "AA", s.deps as never)).status).toBe(503); // ai_not_configured here: the id passed the schema and the proof, and it got as far as the AI check
    for (const bad of ["a/b", "a b", "a%2Fb", "..", "x".repeat(513)]) expect((await handleApprovals(post("AA", { action: "reply_context", messageId: bad }), "AA", s.deps as never)).status, bad).toBe(400);
  });

  it("client-supplied thread, subject, mailbox, connection or bcc stay refused with a mode", async () => {
    const s = setup();
    for (const extra of [{ threadId: "t" }, { subject: "Re: x" }, { fromMailbox: "x@evil.example.test" }, { connectionId: "c" }, { bcc: ["x@evil.example.test"] }]) {
      expect((await handleApprovals(post("AA", { ...SEND, ...extra }), "AA", s.deps as never)).status).toBe(400);
    }
    expect(s.requireRole).not.toHaveBeenCalled();
  });
});

describe("roles and gates", () => {
  it("a role that cannot send (a viewer) reaches nothing: reply_context and propose_reply are 403 before any read", async () => {
    const s = setup({ role: "forbidden" });
    for (const body of [{ action: "reply_context", messageId: MSG_A, mode: "reply_all" }, SEND]) expect((await handleApprovals(post("AA", body), "AA", s.deps as never)).status).toBe(403);
    expect(s.rpcCalls).toEqual([]);
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("acceptance 8: a mail sent to 60 people: the context says Reply all is not offered; propose_reply with that mode is 409 reply_all_not_offered", async () => {
    const sixty = recipients(...Array.from({ length: 60 }, (_, i) => `p${i}@beta.example.test`));
    const s = setup({ to: sixty });
    const ctx = (await (await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A, mode: "reply_all" }), "AA", s.deps as never)).json()) as { context: { replyAll: { offered: boolean; reason: string } } };
    expect(ctx.context.replyAll).toEqual({ offered: false, reason: "This mail went to more than 50 people. Use Reply and add people yourself." });
    const res = await handleApprovals(post("AA", SEND), "AA", s.deps as never);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("reply_all_not_offered");
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("the sending mailbox as a recipient is a 400 invalid; nothing is proposed", async () => {
    const s = setup();
    expect((await handleApprovals(post("AA", { ...SEND, cc: [ME] }), "AA", s.deps as never)).status).toBe(400);
    expect(mod.propose).not.toHaveBeenCalled();
  });
});

describe("review fixes at the route: baseHash and preview", () => {
  it("baseHash is strict (64 hex or null; anything else is 400); preview must be a boolean; with it the route passes the base on and the composer's context reads no body", async () => {
    const s = setup();
    for (const baseHash of ["x", "A".repeat(64), 5, ""]) expect((await handleApprovals(post("AA", { ...SEND, baseHash }), "AA", s.deps as never)).status, String(baseHash)).toBe(400);
    expect((await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A, preview: "no" }), "AA", s.deps as never)).status).toBe(400);
    expect((await handleApprovals(post("AA", { ...SEND, baseHash: null }), "AA", s.deps as never)).status).toBe(200);
    expect((await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A, mode: "reply_all", preview: false }), "AA", s.deps as never)).status).toBe(200);
    expect(s.readBody).not.toHaveBeenCalled();
  });
});

describe("cross-lane case 2 (with its positive control)", () => {
  it("reply_context with mode reply_all and propose_reply for a message of lane BB on lane AA's route: 404, no body read, nothing proposed; the same call for AA's own message works", async () => {
    const s = setup();
    for (const body of [{ action: "reply_context", messageId: MSG_B, mode: "reply_all" }, { ...SEND, messageId: MSG_B }]) {
      expect((await handleApprovals(post("AA", body), "AA", s.deps as never)).status, JSON.stringify(body)).toBe(404);
    }
    expect(s.readBody).not.toHaveBeenCalled();
    expect(mod.propose).not.toHaveBeenCalled();
    expect(s.rpcCalls.filter((c) => c.fn === "inbox_message_ref").every((c) => c.lane === "AA")).toBe(true);
    // positive control
    expect((await handleApprovals(post("AA", { action: "reply_context", messageId: MSG_A, mode: "reply_all" }), "AA", s.deps as never)).status).toBe(200);
    expect(s.readBody).toHaveBeenCalledTimes(1);
    expect((await handleApprovals(post("AA", SEND), "AA", s.deps as never)).status).toBe(200);
    expect(mod.propose).toHaveBeenCalledTimes(1);
  });
});

describe("acceptance 7 at the route: Send = one proposal, then one approve of the returned hash", () => {
  it("proposes exactly the submitted lists and text (server-derived subject, thread, mailbox), then approves that hash once after a fresh code", async () => {
    const s = setup();
    const p = await handleApprovals(post("AA", SEND), "AA", s.deps as never);
    expect(await p.json()).toEqual({ ok: true, id: ID, hash: HASH, unchanged: false });
    const input = (mod.propose.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect(input).toMatchObject({ actionType: "email.send", proposerKind: "user", derivedFromRetrieved: true, compose: { to: SEND.to, cc: SEND.cc, bcc: [], subject: "Re: Alpha Co plan", bodyText: "Noted.", inReplyTo: { threadId: "t1", messageId: MSG_A } } });
    const a = await handleApprovals(post("AA", { action: "approve", id: ID, hashSeen: HASH }), "AA", s.deps as never);
    expect(await a.json()).toMatchObject({ ok: true, status: "verified", outcome: "sent" });
    expect(s.requireStepUp).toHaveBeenCalledWith(300);
    expect(s.approve).toHaveBeenCalledTimes(1);
    expect(s.approve.mock.calls[0]?.[1]).toEqual({ actionId: ID, hashSeen: HASH });
  });
  it("acceptance 13 (server side): a code older than the window is step_up_required (403) and nothing is approved", async () => {
    const s = setup({ stepUp: "required" });
    const a = await handleApprovals(post("AA", { action: "approve", id: ID, hashSeen: HASH }), "AA", s.deps as never);
    expect(a.status).toBe(403);
    expect(((await a.json()) as { error: string }).error).toBe("step_up_required");
    expect(s.approve).not.toHaveBeenCalled();
  });
  it("the answer after a send the mailbox accepted but could not show yet is status sent_unverified with outcome unknown (the composer says 'Sent, checking'); a failure is 'failed'", async () => {
    const s = setup({ approve: async () => ({ status: "sent_unverified", actionId: ID }) });
    expect(await (await handleApprovals(post("AA", { action: "approve", id: ID, hashSeen: HASH }), "AA", s.deps as never)).json()).toMatchObject({ status: "sent_unverified", outcome: "unknown" });
    const f = setup({ approve: async () => ({ status: "failed", actionId: ID, failureCode: "execution_refused" }) });
    expect(await (await handleApprovals(post("AA", { action: "approve", id: ID, hashSeen: HASH }), "AA", f.deps as never)).json()).toMatchObject({ outcome: "failed" });
  });
});
