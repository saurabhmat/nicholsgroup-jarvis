// T-354: Forward on the server (spec 3.4.2, 3.4.3, 3.7): `fwdSubject`, `loadForwardRef` (no thread needed, a no-reply sender is fine), `forwardContext` (metadata only, no body read), `saveForward` (the server builds everything but the
// person's words and recipients; `baseHash`; the race with a second tab; cross-lane denial with its positive control). The approvals module's functions are faked here (its own tests, and the real chain in forward-flow.test.ts).
// Synthetic data only (rule 10).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalsPublicDeps, CapabilityFacts, UserCtx } from "@nichols/approvals/server";

const mod = vi.hoisted(() => ({ propose: vi.fn(), edit: vi.fn(), list: vi.fn() }));
vi.mock("@nichols/approvals/server", async (orig) => ({ ...(await orig<typeof import("@nichols/approvals/server")>()), proposeEmailAction: mod.propose, editEmailProposal: mod.edit, listApprovals: mod.list }));

import { ApprovalsError } from "@nichols/approvals/server";
import { forwardContext, fwdSubject, loadForwardRef, loadMessageRef, replyContext, saveForward, type ReplyDeps } from "./reply";
import { REPLY_MESSAGES } from "./reply-messages";

const USER = "00000000-0000-4000-8000-0000000000a1";
const CONN = "00000000-0000-4000-8000-000000002901";
const OTHER_CONN = "00000000-0000-4000-8000-000000002902";
const PID = "00000000-0000-4000-8000-0000000000aa";
const HASH = "a".repeat(64);
const PENDING_HASH = "b".repeat(64);
const NOW = Date.parse("2026-11-12T15:00:00Z");
const ME = "me@pkg.example.test";
const ORIGINAL_CANARY = "ORIGINAL-BODY-CANARY-77aa";
const entries = (...a: string[]) => a.map((address) => ({ name: "", address }));

const refRow = (over: Record<string, unknown> = {}) => ({
  message_id: "m1",
  connection_id: CONN,
  provider: "google",
  from_name: "Alice",
  from_address: "alice@alpha.example.test",
  to_recipients: entries(ME, "bob@beta.example.test"),
  cc_recipients: entries("carol@alpha.example.test"),
  subject: "Alpha Co plan",
  received_at: "2026-11-12T10:00:00Z",
  thread_id: "t-100",
  ...over,
});
const ctxWith = (rows: Record<string, unknown>[] = [refRow()], calls: { fn: string; args: Record<string, unknown> }[] = []): UserCtx => ({
  laneId: "PKG",
  userId: USER,
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    calls.push({ fn, args });
    return fn === "inbox_message_ref" ? { data: rows, error: null } : { data: null, error: null };
  },
});
const db = (storesDrafts = true) => ({ schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { llm_allowed_categories: ["email"], store_outbound_drafts: storesDrafts }, error: null }) }) }) }) }) }) as never;
const facts = (over: Partial<CapabilityFacts> = {}): CapabilityFacts => ({ mailbox: ME, composeGranted: true, writeActionsAllowed: ["email_send"], approvalsLive: true, stepUpMaxAgeS: 300, ...over });
const approvals = (f: CapabilityFacts = facts()) => ({ readFacts: async () => f, laneMailboxes: async () => [ME, "colleague@pkg.example.test"], jobRpc: async () => async () => ({ data: 0, error: null }), audit: { log: async () => undefined } }) as unknown as ApprovalsPublicDeps;
const deps = (read: string[] = []): ReplyDeps => ({
  readBody: async (_l, _c, m) => (read.push(m), { text: ORIGINAL_CANARY, truncated: false }),
  llm: () => ({ configured: false }),
  limiter: { wait: () => 0, take: () => true },
  now: () => NOW,
});
const pendingRow = (over: Record<string, unknown> = {}) => ({
  id: PID,
  actionType: "email.send",
  connectionId: CONN,
  status: "proposed",
  expiresAt: "2026-11-15T10:00:00Z",
  payloadPurgedAt: null,
  payloadSha256: PENDING_HASH,
  proposerKind: "user",
  derivedFromRetrieved: false,
  rationale: null,
  payload: { to: ["dave@beta.example.test"], cc: [], bcc: ["boss@pkg.example.test"], subject: "Fwd: Alpha Co plan", bodyText: "FYI", forwardOf: { messageId: "m1" } },
  target: { mailbox: ME, forward_of: "m1" },
  ...over,
});

beforeEach(() => {
  mod.propose.mockReset().mockResolvedValue({ id: PID, hash: HASH });
  mod.edit.mockReset().mockResolvedValue({ id: PID, hash: "c".repeat(64), unchanged: false });
  mod.list.mockReset().mockResolvedValue([]);
});

describe("fwdSubject: fixed, one line, from metadata", () => {
  it("'Fwd: ' and the subject; no second prefix; an empty subject is 'Fwd:'", () => {
    expect(fwdSubject("Alpha Co plan")).toBe("Fwd: Alpha Co plan");
    expect(fwdSubject("Fwd: Alpha Co plan")).toBe("Fwd: Alpha Co plan");
    expect(fwdSubject("FW: Alpha Co plan")).toBe("FW: Alpha Co plan");
    expect(fwdSubject(null)).toBe("Fwd:");
    expect(fwdSubject("")).toBe("Fwd:");
  });
  it("injection case 4: a line break, a Bcc header line, bidi and control characters never survive: one line", () => {
    const s = fwdSubject("Plan\r\nBcc: x@evil.example.test\n\u202egnp.exe more\t\u0000end\u2028x");
    expect(s).not.toMatch(/[\r\n\t\u0000\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
    expect(s.startsWith("Fwd: Plan Bcc: x@evil.example.test")).toBe(true);
  });
  it("at most 990 characters (the proposal's own limit leaves room)", () => {
    expect(fwdSubject("x".repeat(3000)).length).toBe(990);
  });
});

describe("loadForwardRef (spec 3.7): no thread needed, a no-reply sender is fine", () => {
  it("a mail without a thread, a `m:` thread and a no-reply sender can be forwarded; none of them can be replied to (control)", async () => {
    for (const over of [{ thread_id: null }, { thread_id: "m:abc" }, { from_address: "no-reply@system.example.test" }]) {
      const ref = await loadForwardRef(ctxWith([refRow(over)]), "m1");
      expect(ref).toMatchObject({ messageId: "m1", connectionId: CONN, provider: "google" });
      await expect(loadMessageRef(ctxWith([refRow(over)]), "m1"), JSON.stringify(over)).rejects.toBeTruthy();
    }
  });
  it("the proof is `inbox_message_ref` of THIS lane under the person's own client; a malformed id never reaches the database; no row is not_found", async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    await loadForwardRef(ctxWith([refRow()], calls), "m1");
    expect(calls).toEqual([{ fn: "inbox_message_ref", args: { p_lane: "PKG", p_message_id: "m1" } }]);
    const none: { fn: string; args: Record<string, unknown> }[] = [];
    await expect(loadForwardRef(ctxWith([], none), "m1")).rejects.toMatchObject({ code: "not_found" });
    await expect(loadForwardRef(ctxWith([refRow()], none), "a/b")).rejects.toMatchObject({ code: "not_found" });
    expect(none.map((c) => c.args.p_message_id)).toEqual(["m1"]);
  });
});

describe("forwardContext: metadata only, nothing filled in", () => {
  it("empty To and Cc, the fixed subject, the sending mailbox, the sender and the date; no body is read and none is returned; no AI; not blocked", async () => {
    const read: string[] = [];
    const c = await replyContext(ctxWith(), db(), approvals(), deps(read), "m1", "forward", { preview: false });
    expect(c).toMatchObject({ mode: "forward", defaults: { to: [], cc: [] }, replyDefaults: { to: [], cc: [] }, subject: "Fwd: Alpha Co plan", mailbox: ME, replyingTo: "Alice <alice@alpha.example.test>", receivedAt: "2026-11-12T10:00:00Z", aiAllowed: false, blocked: false, alreadySent: null, preview: null, proposal: null, otherDraft: false, replyAll: { offered: false } });
    expect(c.internalDomains).toEqual(["pkg.example.test"]);
    expect(read).toEqual([]);
    expect(JSON.stringify(c)).not.toContain(ORIGINAL_CANARY);
    // even when the caller asks for a preview: Forward never reads the body
    const again = await replyContext(ctxWith(), db(), approvals(), deps(read), "m1", "forward");
    expect(again.preview).toBeNull();
    expect(read).toEqual([]);
  });
  it("a mail without a thread and a no-reply sender have a Forward context (and Reply says it cannot)", async () => {
    for (const over of [{ thread_id: null }, { from_address: "no-reply@system.example.test" }]) {
      const c = await forwardContext(ctxWith([refRow(over)]), db(), approvals(), deps(), "m1");
      expect(c.mode).toBe("forward");
      await expect(replyContext(ctxWith([refRow(over)]), db(), approvals(), deps(), "m1", "reply"), JSON.stringify(over)).rejects.toBeTruthy();
    }
  });
  it("a pending forward of THIS mail on THIS connection is loaded with its Bcc; the hash is the base; other mails, other connections, expired, purged and sent ones are not", async () => {
    mod.list.mockResolvedValue([
      pendingRow({ id: "x1", payload: { ...pendingRow().payload, forwardOf: { messageId: "m2" } } }),
      pendingRow({ id: "x2", connectionId: OTHER_CONN }),
      pendingRow({ id: "x3", expiresAt: "2026-11-12T14:00:00Z" }),
      pendingRow({ id: "x4", payloadPurgedAt: "2026-11-12T12:00:00Z" }),
      pendingRow({ id: "x5", status: "verified" }),
      pendingRow(),
    ]);
    const c = await forwardContext(ctxWith(), db(), approvals(), deps(), "m1");
    expect(c.proposal).toMatchObject({ id: PID, hash: PENDING_HASH, to: ["dave@beta.example.test"], cc: [], bcc: ["boss@pkg.example.test"], bodyText: "FYI", origin: "owner" });
    mod.list.mockResolvedValue([pendingRow({ id: "x1", payload: { ...pendingRow().payload, forwardOf: { messageId: "m2" } } }), pendingRow({ id: "x2", connectionId: OTHER_CONN })]);
    expect((await forwardContext(ctxWith(), db(), approvals(), deps(), "m1")).proposal).toBeNull();
  });
  it("a pending row that is not an email.send is never loaded as the forward: otherDraft, so the composer cannot send it", async () => {
    mod.list.mockResolvedValue([pendingRow({ actionType: "email.save_draft" })]);
    const c = await forwardContext(ctxWith(), db(), approvals(), deps(), "m1");
    expect(c).toMatchObject({ proposal: null, otherDraft: true });
  });
  it("a Microsoft mailbox without the write grant and a lane policy that allows no email write is not_found (as Reply); with the grant it answers", async () => {
    const ms = refRow({ provider: "microsoft" });
    await expect(forwardContext(ctxWith([ms]), db(), approvals(facts({ provider: "microsoft", composeGranted: false })), deps(), "m1")).rejects.toMatchObject({ code: "not_found" });
    await expect(forwardContext(ctxWith([ms]), db(), approvals(facts({ provider: "microsoft", writeActionsAllowed: [] })), deps(), "m1")).rejects.toMatchObject({ code: "not_found" });
    expect((await forwardContext(ctxWith([ms]), db(), approvals(facts({ provider: "microsoft" })), deps(), "m1")).mode).toBe("forward");
  });
  it("cross-lane: a message of another lane (the proof returns nothing under RLS) is not_found and nothing else is read", async () => {
    await expect(forwardContext(ctxWith([]), db(), approvals(), deps(), "bb-msg")).rejects.toMatchObject({ code: "not_found" });
    expect(mod.list).not.toHaveBeenCalled();
  });
});

describe("saveForward: the server builds everything but the person's words and recipients", () => {
  const input = { messageId: "m1", to: ["Dave@Beta.example.test", "dave@beta.example.test"], cc: ["carol@alpha.example.test"], bodyText: "FYI" };

  it("acceptance 9 (server side): one proposal with exactly the person's text, the recipients (lower-cased, no duplicates), 'Fwd: {subject}' and forwardOf; no inReplyTo, no Bcc, not derived from the mail; the mailbox is the mail's connection", async () => {
    const r = await saveForward(ctxWith(), db(), approvals(), deps(), input);
    expect(r).toEqual({ id: PID, hash: HASH, unchanged: false });
    expect(mod.propose).toHaveBeenCalledTimes(1);
    expect(mod.propose.mock.calls[0]?.[1]).toBe("PKG");
    expect(mod.propose.mock.calls[0]?.[2]).toEqual({
      actionType: "email.send",
      connectionId: CONN,
      compose: { to: ["dave@beta.example.test"], cc: ["carol@alpha.example.test"], bcc: [], subject: "Fwd: Alpha Co plan", bodyText: "FYI", forwardOf: { messageId: "m1" } },
      sourceRefs: [{ kind: "message", id: "m1" }],
      proposerKind: "user",
      proposerUserId: USER,
      derivedFromRetrieved: false,
    });
    expect(JSON.stringify(mod.propose.mock.calls)).not.toContain(ORIGINAL_CANARY);
    expect(mod.edit).not.toHaveBeenCalled();
  });
  it("the subject, the mailbox, the thread and forwardOf come from the proven mail even when the mail's subject is hostile", async () => {
    await saveForward(ctxWith([refRow({ subject: "Plan\r\nBcc: x@evil.example.test" })]), db(), approvals(), deps(), input);
    const compose = (mod.propose.mock.calls[0]?.[2] as { compose: { subject: string } }).compose;
    expect(compose.subject).not.toMatch(/[\r\n]/);
    expect(compose).not.toHaveProperty("inReplyTo");
    expect(compose).not.toHaveProperty("fromMailbox");
  });
  it("re-validates the recipients: the sending mailbox, no one in To, a bad address, more than 100 are `invalid`; nothing is proposed", async () => {
    for (const bad of [{ to: [ME] }, { to: [] }, { to: ["not-an-address"] }, { to: ["dave@beta.example.test"], cc: [ME] }, { to: Array.from({ length: 101 }, (_, i) => `p${i}@beta.example.test`) }, { to: ["dave@beta.example.test."] }]) {
      await expect(saveForward(ctxWith(), db(), approvals(), deps(), { ...input, ...bad }), JSON.stringify(bad).slice(0, 60)).rejects.toMatchObject({ code: "invalid" });
    }
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("a company that stores no outbound drafts: drafts_not_allowed, nothing proposed", async () => {
    await expect(saveForward(ctxWith(), db(false), approvals(), deps(), input)).rejects.toMatchObject({ code: "drafts_not_allowed" });
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("works for a mail without a thread and for a no-reply sender", async () => {
    for (const over of [{ thread_id: null }, { from_address: "no-reply@system.example.test" }]) {
      mod.propose.mockClear();
      await saveForward(ctxWith([refRow(over)]), db(), approvals(), deps(), input);
      expect(mod.propose).toHaveBeenCalledTimes(1);
    }
  });
  it("a Microsoft mailbox without the write grant: not_found, nothing proposed", async () => {
    await expect(saveForward(ctxWith([refRow({ provider: "microsoft" })]), db(), approvals(facts({ provider: "microsoft", composeGranted: false })), deps(), input)).rejects.toMatchObject({ code: "not_found" });
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("cross-lane case 3 at this level: a message of another lane is not_found and no proposal is made; the same call for the lane's own message proposes (positive control)", async () => {
    await expect(saveForward(ctxWith([]), db(), approvals(), deps(), { ...input, messageId: "bb-msg" })).rejects.toMatchObject({ code: "not_found" });
    expect(mod.propose).not.toHaveBeenCalled();
    expect(mod.list).not.toHaveBeenCalled();
    await saveForward(ctxWith(), db(), approvals(), deps(), input);
    expect(mod.propose).toHaveBeenCalledTimes(1);
  });
});

describe("saveForward: baseHash (Send approves only the version the composer showed) and the pending forward", () => {
  const input = { messageId: "m1", to: ["dave@beta.example.test"], cc: [], bodyText: "FYI again" };

  it("the pending forward the composer loaded is EDITED (supersede), never a second one; only to, cc and the text go in (the subject, forwardOf and Bcc stay as stored)", async () => {
    mod.list.mockResolvedValue([pendingRow()]);
    const r = await saveForward(ctxWith(), db(), approvals(), deps(), { ...input, baseHash: PENDING_HASH });
    expect(r).toMatchObject({ id: PID, unchanged: false });
    expect(mod.edit).toHaveBeenCalledTimes(1);
    expect(mod.edit.mock.calls[0]?.[2]).toBe(PID);
    expect(mod.edit.mock.calls[0]?.[3]).toEqual({ to: ["dave@beta.example.test"], cc: [], bodyText: "FYI again" });
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("a pending forward the composer did not load (it loaded none, or another version) is `changed`: nothing is edited or proposed", async () => {
    mod.list.mockResolvedValue([pendingRow()]);
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), { ...input, baseHash: null })).rejects.toMatchObject({ code: "changed" });
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), { ...input, baseHash: "d".repeat(64) })).rejects.toMatchObject({ code: "changed" });
    expect(mod.edit).not.toHaveBeenCalled();
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("the loaded forward went away meanwhile (sent, rejected, expired): `changed`, never a proposal the person did not see", async () => {
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), { ...input, baseHash: PENDING_HASH })).rejects.toMatchObject({ code: "changed" });
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("without baseHash (a caller that does not send it) a pending forward is edited", async () => {
    mod.list.mockResolvedValue([pendingRow()]);
    await saveForward(ctxWith(), db(), approvals(), deps(), input);
    expect(mod.edit).toHaveBeenCalledTimes(1);
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("a pending proposal of another action type for this mail is never edited or sent by Forward's Send: save_draft_pending", async () => {
    mod.list.mockResolvedValue([pendingRow({ actionType: "email.save_draft" })]);
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), { ...input, baseHash: PENDING_HASH })).rejects.toMatchObject({ code: "save_draft_pending" });
    expect(mod.edit).not.toHaveBeenCalled();
    expect(mod.propose).not.toHaveBeenCalled();
  });
  it("forward_already_pending (a second tab or a double click won the race): the pending forward is found again; with a baseHash the composer never showed it (`changed`), without one it is edited", async () => {
    mod.propose.mockRejectedValue(new ApprovalsError("forward_already_pending"));
    mod.list.mockResolvedValueOnce([]).mockResolvedValue([pendingRow()]);
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), { ...input, baseHash: null })).rejects.toMatchObject({ code: "changed" });
    expect(mod.edit).not.toHaveBeenCalled();
    mod.list.mockReset().mockResolvedValueOnce([]).mockResolvedValue([pendingRow()]);
    await saveForward(ctxWith(), db(), approvals(), deps(), input);
    expect(mod.edit).toHaveBeenCalledTimes(1);
    expect(mod.edit.mock.calls[0]?.[2]).toBe(PID);
  });
  it("the code arrives but the pending forward is not in the list (expired rows can fill the first 100): the refusal is forward_already_pending (409 on the route, fixed text), never an outage", async () => {
    mod.propose.mockRejectedValue(new ApprovalsError("forward_already_pending"));
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), input)).rejects.toMatchObject({ code: "forward_already_pending", message: "A forward of this mail is already waiting on the Approvals page." });
    expect(mod.edit).not.toHaveBeenCalled();
  });
  it("a real outage (`unavailable`) is reported as an outage: no lookup, no edit, never `changed`", async () => {
    mod.propose.mockRejectedValue(new ApprovalsError("unavailable"));
    mod.list.mockReset().mockResolvedValueOnce([]).mockResolvedValue([pendingRow()]);
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), { ...input, baseHash: null })).rejects.toMatchObject({ code: "unavailable" });
    expect(mod.list).toHaveBeenCalledTimes(1); // only the first lookup, before the proposal
    expect(mod.edit).not.toHaveBeenCalled();
    mod.list.mockReset().mockResolvedValue([]);
    mod.propose.mockRejectedValue(new ApprovalsError("sender_mismatch"));
    await expect(saveForward(ctxWith(), db(), approvals(), deps(), input)).rejects.toMatchObject({ code: "sender_mismatch" });
  });
});

describe("texts", () => {
  it("the forward's 'changed' line names a forward; Reply's stays", async () => {
    const { FORWARD_CHANGED } = await import("./reply-messages");
    expect(FORWARD_CHANGED).toContain("forward");
    expect(REPLY_MESSAGES.changed).toContain("reply");
  });
});
