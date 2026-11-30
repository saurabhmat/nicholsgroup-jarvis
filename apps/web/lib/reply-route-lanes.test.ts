// T-316 (tamper test at the route level): the group Home's Reply sends the EXISTING company route `/api/lanes/{laneId}/approvals` the row's own lane in the path and `{ action, messageId, ... }` in the body.
// The server side is unchanged and decides everything from the path's lane: the role check and the message lookup both use that lane, a message that is not in that lane is `not_found`, and a body that names
// a connection (or another lane) is refused by the strict schema. So a request mixing company A's path with company B's message or connection creates nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalsPublicDeps } from "@nichols/approvals/server";

const mod = vi.hoisted(() => ({ propose: vi.fn(), edit: vi.fn(), list: vi.fn(), get: vi.fn() }));
vi.mock("@nichols/approvals/server", async (orig) => ({ ...(await orig<typeof import("@nichols/approvals/server")>()), proposeEmailAction: mod.propose, editEmailProposal: mod.edit, listApprovals: mod.list, getApproval: mod.get }));

import { handleApprovals } from "./approvals";
import { createLimiter } from "./reply";

const USER = "00000000-0000-4000-8000-0000000000a1";
const CONN_B = "00000000-0000-4000-8000-0000000000b2";
const MSG_A = "00000000-0000-4000-8000-0000000000a9";
const MSG_B = "00000000-0000-4000-8000-0000000000b9";
const facts = { mailbox: "exec@alpha.example.test", composeGranted: true, writeActionsAllowed: ["email_send"], approvalsLive: true, stepUpMaxAgeS: 300 };

/** One database holding both companies' mail; `inbox_message_ref(p_lane, p_message_id)` answers only for a message of THAT lane (as the RLS-bound function does). */
function setup() {
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const rows: Record<string, { lane: string; connection: string }> = { [MSG_A]: { lane: "AA", connection: "conn-a" }, [MSG_B]: { lane: "BB", connection: CONN_B } };
  const rpc = async (fn: string, args: Record<string, unknown> = {}) => {
    rpcCalls.push({ fn, args });
    if (fn === "inbox_message_ref") {
      const r = rows[String(args.p_message_id)];
      return { data: r && r.lane === args.p_lane ? [{ message_id: args.p_message_id, connection_id: r.connection, provider: "google", from_name: "Dana", from_address: "dana@sender.example.test", subject: "Review", received_at: "2026-11-12T10:00:00Z", thread_id: "t1" }] : [], error: null };
    }
    if (fn === "act_reply_state") return { data: [{ pending_id: null, blocked: false, already_sent_at: null }], error: null };
    return { data: null, error: null };
  };
  const client = { schema: () => ({ rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { llm_allowed_categories: ["email"], store_outbound_drafts: true }, error: null }) }) }) }) }) };
  const roleLanes: string[] = [];
  const requireRole = vi.fn(async (lane: string) => {
    roleLanes.push(lane);
    return { session: { userId: USER }, laneId: lane, client } as never;
  });
  const approvals = { jobRpc: async () => async () => ({ data: 0, error: null }), readFacts: async () => facts, laneMailboxes: async () => ["exec@alpha.example.test"], audit: { log: async () => undefined } } as unknown as ApprovalsPublicDeps;
  const deps = { guards: async () => ({ requireRole, requireStepUp: async () => ({}) as never }), approvals, approve: vi.fn() as never, reply: { readBody: vi.fn(async () => ({ text: "Hi", truncated: false })), llm: () => ({ configured: false as const }), limiter: createLimiter({ windowMs: 60_000, max: 1 }), now: Date.now } };
  return { rpcCalls, roleLanes, deps };
}
const post = (lane: string, body: unknown) => {
  const text = JSON.stringify(body);
  return new Request(`http://localhost/api/lanes/${lane}/approvals`, { method: "POST", headers: { "content-type": "application/json", "content-length": String(text.length) }, body: text });
};
const save = (messageId: string, extra: Record<string, unknown> = {}) => ({ action: "propose_reply", messageId, to: ["dana@sender.example.test"], cc: [], bodyText: "Hello", ...extra });

beforeEach(() => {
  mod.propose.mockReset().mockResolvedValue({ id: "00000000-0000-4000-8000-0000000000aa", hash: "c".repeat(64) });
  mod.list.mockReset().mockResolvedValue([]);
});

describe("a reply request is decided by the lane in its path (T-316)", () => {
  it("company A's row: the path lane A, the role and the message lookup both ask lane A, and the proposal is prepared in lane A with A's own connection", async () => {
    const s = setup();
    const res = await handleApprovals(post("AA", save(MSG_A)), "AA", s.deps as never);
    expect(res.status).toBe(200);
    expect(s.roleLanes).toEqual(["AA"]);
    expect(s.rpcCalls.filter((c) => c.fn === "inbox_message_ref").map((c) => c.args.p_lane)).toEqual(["AA"]);
    expect(mod.propose).toHaveBeenCalledTimes(1);
    const input = JSON.stringify(mod.propose.mock.calls[0]);
    expect(input).toContain("conn-a");
    expect(input).not.toContain(CONN_B);
    expect(mod.propose.mock.calls[0]?.[1]).toBe("AA"); // the lane the proposal is made in is the path's lane
    expect(input).not.toContain('"BB"');
  });

  it("company A's path with company B's message id: not found, nothing proposed, nothing of B read", async () => {
    const s = setup();
    for (const action of [{ action: "reply_context", messageId: MSG_B }, { action: "draft_reply", messageId: MSG_B }, save(MSG_B)]) {
      const res = await handleApprovals(post("AA", action), "AA", s.deps as never);
      expect(res.status, JSON.stringify(action)).toBe(404);
    }
    expect(mod.propose).not.toHaveBeenCalled();
    expect(s.roleLanes.every((l) => l === "AA")).toBe(true);
    expect(s.rpcCalls.every((c) => c.args.p_lane === undefined || c.args.p_lane === "AA")).toBe(true);
    expect(s.deps.reply.readBody).not.toHaveBeenCalled();
  });

  it("company A's path with company B's connection id (or lane) in the body: refused by the strict schema before any check; nothing proposed", async () => {
    const s = setup();
    for (const extra of [{ connectionId: CONN_B }, { laneId: "BB" }, { lane: "BB" }, { fromConnection: CONN_B }]) {
      for (const body of [save(MSG_A, extra), { action: "reply_context", messageId: MSG_A, ...extra }, { action: "draft_reply", messageId: MSG_A, ...extra }]) {
        expect((await handleApprovals(post("AA", body), "AA", s.deps as never)).status, JSON.stringify(body)).toBe(400);
      }
    }
    expect(s.roleLanes).toEqual([]);
    expect(mod.propose).not.toHaveBeenCalled();
  });

  it("the same message id sent on company B's path is B's alone: a message of A is not found there", async () => {
    const s = setup();
    expect((await handleApprovals(post("BB", save(MSG_A)), "BB", s.deps as never)).status).toBe(404);
    expect(mod.propose).not.toHaveBeenCalled();
    expect((await handleApprovals(post("BB", save(MSG_B)), "BB", s.deps as never)).status).toBe(200);
    expect(JSON.stringify(mod.propose.mock.calls[0])).toContain(CONN_B);
  });
});
