// T-354: Forward through the REAL approvals route and the REAL approvals module (propose, edit, list, get, the payload schema and version), over a compact in-memory twin of the database's act.* and core.* functions (it has the
// database's own rule: a second pending user forward of the same message on the same connection is refused with `act: forward_already_pending`, 23505; an edit is a supersede). Test only; synthetic data only (rule 10).
//   Acceptance 9 (the payload side), 10 and 11 of spec 3.8; cross-lane cases 3 and 4 of 3.6, each with its positive control; the payload read back after every terminal state holds no text of the original and no `bodyText`.
// What is proven where: route -> module -> twin -> "provider boundary" (the fake writer below receives exactly the payload, target and version the real writers accept) is proven HERE. The text the provider finally sends (the person's text, the
// forwarded-message block, the original, no attachment, no In-Reply-To, no thread) is proven by the writers' own fakes: packages/connectors/src/google/email-writer.test.ts ("forward: what is sent", T-352) and
// packages/connectors/src/microsoft/email-writer.test.ts ("forward (T-353)"). The composer is not exported by the connectors, so this file does not compose the mail itself.
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { ApprovalsError, FORWARD_NOT_FORWARDABLE_MESSAGE, FORWARD_SOURCE_GONE_MESSAGE, FORWARD_TOO_LONG_MESSAGE, type ApprovalsPublicDeps, type CapabilityFacts } from "@nichols/approvals/server";
import { AuthError } from "@nichols/core/auth";
import { ConnectorError } from "@nichols/connectors";
import { EmailComposeSchema, emailPayloadSchemaVersion } from "@nichols/connectors/comms";
import { handleApprovals, toCard } from "./approvals";
import { createLimiter } from "./reply";
import { FORWARD_FAILED, forwardFailureText, resultMessage } from "./reply-messages";

const USER = "00000000-0000-4000-8000-0000000000a1";
const CONN: Record<string, string> = { AA: "00000000-0000-4000-8000-000000002901", BB: "00000000-0000-4000-8000-000000002902" };
const MAILBOX: Record<string, string> = { AA: "me@alpha-co.example.test", BB: "me@beta-co.example.test" };
const ORIGINAL_CANARY = "ORIGINAL-MAIL-TEXT-CANARY-5d2e";
const PERSON_TEXT = "FYI, see below.";
const MSG: Record<string, string> = { AA: "m-aa", BB: "m-bb" };

type Row = Record<string, unknown> & { id: string; lane_id: string; status: string; payload: Record<string, unknown>; target: Record<string, unknown>; connection_id: string; payload_sha256: string };

function world(over: { policy?: boolean; provider?: "ok" | "gone" | "too_long" | "not_forwardable"; subject?: string } = {}) {
  const rows = new Map<string, Row>();
  const sent: { lane: string; payload: Record<string, unknown>; target: Record<string, unknown>; version: unknown }[] = [];
  const reads: string[] = [];
  const proposals: unknown[] = [];
  const snapshots: string[] = []; // every stored row, serialised, after each step: never holds the original's text
  const facts = (lane: string): CapabilityFacts => ({ mailbox: MAILBOX[lane] ?? null, composeGranted: true, writeActionsAllowed: ["email_send"], approvalsLive: true, stepUpMaxAgeS: 300 });
  const snap = () => snapshots.push(JSON.stringify([...rows.values()]));
  const purge = (r: Row) => {
    delete r.payload.bodyText;
    r.payload_purged_at = new Date().toISOString();
  };
  const err = (code: string, message: string) => ({ data: null, error: { code, message } });
  const impl = (fn: string, a: Record<string, unknown>): { data: unknown; error: { code?: string; message?: string } | null } => {
    const lane = String(a.p_lane);
    const get = (id: unknown) => [...rows.values()].find((r) => r.id === id && r.lane_id === lane);
    switch (fn) {
      case "inbox_message_ref": {
        // RLS: only this lane's own mailbox's mail
        const ok = a.p_message_id === MSG[lane];
        return {
          data: ok
            ? [{ message_id: a.p_message_id, connection_id: CONN[lane], provider: "google", from_name: "Alice", from_address: "alice@alpha.example.test", to_recipients: [{ name: "", address: MAILBOX[lane] }], cc_recipients: [], subject: over.subject ?? "Quarterly numbers", received_at: "2026-12-01T20:04:00Z", thread_id: null }]
            : [],
          error: null,
        };
      }
      case "act_expire_stale":
        return { data: 0, error: null };
      case "has_lane_role":
        return { data: true, error: null };
      case "act_propose":
      case "act_supersede": {
        const old = fn === "act_supersede" ? get(a.p_old) : undefined;
        const payload = structuredClone(a.p_payload) as Record<string, unknown>;
        const fid = (payload.forwardOf as { messageId?: string } | undefined)?.messageId;
        // act.insert_proposal (T-351): one pending user forward per message and connection; an edit (supersede) is not checked
        if (!old && a.p_proposer_kind === "user" && fid && [...rows.values()].some((r) => r.lane_id === lane && r.connection_id === a.p_connection && r.status === "proposed" && Date.parse(String(r.expires_at)) > Date.now() && (r.payload.forwardOf as { messageId?: string } | undefined)?.messageId === fid)) {
          return err("23505", "act: forward_already_pending");
        }
        const id = randomUUID();
        const now = new Date().toISOString();
        rows.set(id, { id, lane_id: lane, action_type: String(old?.action_type ?? a.p_type), connection_id: String(old?.connection_id ?? a.p_connection), provider: "google", target: structuredClone(a.p_target) as Record<string, unknown>, payload, payload_schema_version: a.p_version, payload_sha256: String(a.p_hash), rationale: null, source_refs: [], proposer_kind: old ? "user" : a.p_proposer_kind, proposer_user_id: a.p_proposer_user ?? null, derived_from_retrieved: a.p_derived, supersedes_id: old?.id ?? null, superseded_by_id: null, status: "proposed", expires_at: new Date(Date.now() + 72 * 3600_000).toISOString(), approved_by: null, approved_at: null, approved_hash: null, executed_at: null, verified_at: null, result: {}, failure_code: null, payload_purged_at: null, created_at: now, updated_at: now });
        if (!old) proposals.push(structuredClone(payload));
        if (old) {
          old.status = "invalidated";
          old.superseded_by_id = id;
          purge(old);
        }
        snap();
        return { data: id, error: null };
      }
      case "act_get":
        return { data: [get(a.p_id)].filter(Boolean), error: null };
      case "act_list":
        return { data: [...rows.values()].filter((r) => r.lane_id === lane).sort((x, y) => Number(y.status === "proposed") - Number(x.status === "proposed")), error: null };
      case "act_reject": {
        const r = get(a.p_id);
        if (!r || r.status !== "proposed") return err("P0001", "act: not_pending");
        r.status = "rejected";
        purge(r);
        snap();
        return { data: null, error: null };
      }
      default:
        return err("P0001", `unknown function ${fn}`);
    }
  };
  const rpc = async (fn: string, args: Record<string, unknown> = {}) => impl(fn, args);
  const client = {
    schema: () => ({
      rpc,
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { llm_allowed_categories: [], store_outbound_drafts: over.policy !== false }, error: null }) }) }) }),
    }),
  };
  const approvals = {
    jobRpc: async () => rpc,
    // the connectors' own rules as `prepareWrite` applies them: the real compose schema, the target keys, the payload version
    async prepareEmailWrite(lane: string, connectionId: string, intent: { compose: unknown }) {
      const parsed = EmailComposeSchema.safeParse(intent.compose);
      if (!parsed.success) throw new ConnectorError({ kind: "invalid_input", message: "Invalid mail write intent" });
      const c = parsed.data;
      return { connection: { id: connectionId } as never, proposed: { target: { mailbox: MAILBOX[lane], ...(c.inReplyTo ? { thread_id: c.inReplyTo.threadId } : {}), ...(c.forwardOf ? { forward_of: c.forwardOf.messageId } : {}) }, payload: JSON.parse(JSON.stringify(c)) as Record<string, unknown>, payload_schema_version: emailPayloadSchemaVersion(c) } } as never;
    },
    laneMailboxes: async (lane: string) => [MAILBOX[lane]],
    mailboxAllowed: async (lane: string, address: string) => address.toLowerCase() === MAILBOX[lane],
    readFacts: async (lane: string) => facts(lane),
    audit: { log: async () => undefined },
  } as unknown as ApprovalsPublicDeps;
  // The route's own `approve` dependency: the twin's act.approve, then a fake provider that takes exactly what the writers take (payload, target, version) and only then marks the action verified (or failed) and purges the text.
  const approve = async (ctx: { laneId: string }, input: { actionId: string; hashSeen: string }) => {
    const r = [...rows.values()].find((x) => x.id === input.actionId && x.lane_id === ctx.laneId);
    if (!r) throw new ApprovalsError("not_found");
    if (r.status !== "proposed") throw new ApprovalsError("not_pending");
    if (r.payload_sha256 !== input.hashSeen) throw new ApprovalsError("hash_mismatch");
    r.status = "executing";
    const refusals: Record<string, string> = { gone: "forward_source_gone", too_long: "forward_too_long", not_forwardable: "forward_not_forwardable" };
    const refusal = refusals[over.provider ?? "ok"] ?? null;
    if (refusal) {
      r.status = "failed";
      r.failure_code = refusal;
      purge(r);
      snap();
      return { status: "failed" as const, actionId: r.id, failureCode: refusal };
    }
    sent.push({ lane: ctx.laneId, payload: structuredClone(r.payload), target: structuredClone(r.target), version: r.payload_schema_version });
    reads.push(String(r.target.forward_of)); // the writer reads the original by this id, live; the twin holds no original
    r.status = "verified";
    purge(r);
    snap();
    return { status: "verified" as const, actionId: r.id };
  };
  const requireRole = async (lane: string) => ({ session: { userId: USER }, laneId: lane, client }) as never;
  const deps = { guards: async () => ({ requireRole, requireStepUp: async () => ({}) as never }), approvals, approve: approve as never, reply: { readBody: async () => ({ text: ORIGINAL_CANARY, truncated: false }), llm: () => ({ configured: false as const }), limiter: createLimiter({ windowMs: 60_000, max: 1 }), now: Date.now } };
  return { rows, sent, reads, proposals, snapshots, deps, client, requireRole };
}

const post = (lane: string, body: unknown) => {
  const text = JSON.stringify(body);
  return new Request(`http://localhost/api/lanes/${lane}/approvals`, { method: "POST", headers: { "content-type": "application/json", "content-length": String(text.length) }, body: text });
};
type W = ReturnType<typeof world>;
const call = async (w: W, lane: string, body: unknown) => {
  const res = await handleApprovals(post(lane, body), lane, w.deps as never);
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
};
const FWD = (over: Record<string, unknown> = {}) => ({ action: "propose_forward", messageId: MSG.AA, to: ["dave@beta.example.test"], cc: [], bodyText: PERSON_TEXT, baseHash: null, ...over });
const only = (w: W) => [...w.rows.values()];

let w: W;
beforeEach(() => {
  w = world();
});

describe("acceptance 9: the payload holds the person's text, the recipients, 'Fwd: {subject}' and forwardOf, and no text of the original", () => {
  it("propose_forward then approve of the returned hash: one stored forward (payload version 2, target {mailbox, forward_of}), one send at the provider boundary, then purged", async () => {
    const p = await call(w, "AA", FWD({ to: ["Dave@Beta.example.test"], cc: ["carol@alpha.example.test"] }));
    expect(p.status).toBe(200);
    const row = only(w)[0] as Row;
    expect(row.payload).toEqual({ fromMailbox: MAILBOX.AA, to: ["dave@beta.example.test"], cc: ["carol@alpha.example.test"], bcc: [], subject: "Fwd: Quarterly numbers", bodyText: PERSON_TEXT, forwardOf: { messageId: "m-aa" } });
    expect(row.target).toEqual({ mailbox: MAILBOX.AA, forward_of: "m-aa" });
    expect(row.payload_schema_version).toBe(2);
    expect(row.derived_from_retrieved).toBe(false);
    expect(row.proposer_kind).toBe("user");
    expect(row.connection_id).toBe(CONN.AA);
    expect(JSON.stringify(row)).not.toContain(ORIGINAL_CANARY);
    const a = await call(w, "AA", { action: "approve", id: p.data.id, hashSeen: p.data.hash });
    expect(a.status).toBe(200);
    expect(a.data).toMatchObject({ status: "verified", outcome: "sent" });
    // the provider boundary got exactly the version-2 payload and the forward_of target, with the person's text and no thread, no reply header, no attachment
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ lane: "AA", version: 2, target: { mailbox: MAILBOX.AA, forward_of: "m-aa" } });
    expect(w.sent[0]?.payload).toMatchObject({ bodyText: PERSON_TEXT, forwardOf: { messageId: "m-aa" } });
    expect(w.sent[0]?.payload).not.toHaveProperty("inReplyTo");
    expect(w.sent[0]?.payload).not.toHaveProperty("attachments");
    expect(w.sent[0]?.target).not.toHaveProperty("thread_id");
    expect(w.reads).toEqual(["m-aa"]);
    // read back after the terminal state: no text of the original, no bodyText; the recipients, subject and forwardOf stay for the history
    const after = only(w)[0] as Row;
    expect(after.status).toBe("verified");
    expect(after.payload).not.toHaveProperty("bodyText");
    expect(after.payload).toMatchObject({ to: ["dave@beta.example.test"], subject: "Fwd: Quarterly numbers", forwardOf: { messageId: "m-aa" } });
    expect(JSON.stringify(w.snapshots)).not.toContain(ORIGINAL_CANARY);
  });

  it("the client cannot name the subject, the mailbox, the connection, a thread, a Bcc, forwardOf or a mode: strict body, 400, nothing proposed", async () => {
    for (const extra of [{ subject: "Fwd: x" }, { fromMailbox: "x@evil.example.test" }, { connectionId: CONN.BB }, { threadId: "t" }, { bcc: ["x@evil.example.test"] }, { forwardOf: { messageId: "m-bb" } }, { mode: "forward" }, { attachments: [] }]) {
      expect((await call(w, "AA", FWD(extra))).status, JSON.stringify(extra)).toBe(400);
    }
    for (const bad of [{ to: [] }, { bodyText: "" }, { baseHash: "x" }, { messageId: "a/b" }, { to: ["not-an-address"] }, { cc: Array.from({ length: 101 }, (_, i) => `p${i}@beta.example.test`) }]) {
      expect((await call(w, "AA", FWD(bad))).status, JSON.stringify(bad).slice(0, 50)).toBe(400);
    }
    expect(w.rows.size).toBe(0);
  });

  it("injection case 8 and the sending mailbox: an address that differs only in case is lower-cased and its duplicate dropped; the sending mailbox as a recipient is 400", async () => {
    expect((await call(w, "AA", FWD({ to: ["DAVE@beta.example.test", "dave@beta.example.test"] }))).status).toBe(200);
    expect((only(w)[0] as Row).payload.to).toEqual(["dave@beta.example.test"]);
    expect((await call(w, "AA", FWD({ to: [MAILBOX.AA?.toUpperCase()], baseHash: (only(w)[0] as Row).payload_sha256 }))).status).toBe(400);
  });

  it("injection case 4: a hostile subject (a line break and a Bcc header line, bidi) cannot reach the proposal as a second line; the schema would refuse a control character anyway", async () => {
    w = world({ subject: "Numbers\r\nBcc: x@evil.example.test \u202egnp" });
    expect((await call(w, "AA", FWD())).status).toBe(200);
    const row = only(w)[0] as Row;
    expect(String(row.payload.subject)).not.toMatch(/[\r\n\u202e]/);
    expect(row.payload.bcc).toEqual([]);
  });
});

describe("acceptance 10: the original was deleted before Send", () => {
  it("nothing is sent; the failure is definite ('failed', never 'unknown') and carries the code; the person's text is purged; the text the person sees is the fixed one", async () => {
    w = world({ provider: "gone" });
    const p = await call(w, "AA", FWD());
    const a = await call(w, "AA", { action: "approve", id: p.data.id, hashSeen: p.data.hash });
    expect(a.data).toMatchObject({ status: "failed", failureCode: "forward_source_gone", outcome: "failed" });
    expect(w.sent).toEqual([]);
    expect(resultMessage("failed", "forward_source_gone")).toBe("The mail you forwarded is no longer in the mailbox, so nothing was sent.");
    expect((only(w)[0] as Row).payload).not.toHaveProperty("bodyText");
    expect(JSON.stringify(w.snapshots)).not.toContain(ORIGINAL_CANARY);
  });
  it("too long and not forwardable are definite as well, with their fixed texts", async () => {
    for (const [provider, code] of [["too_long", "forward_too_long"], ["not_forwardable", "forward_not_forwardable"]] as const) {
      w = world({ provider });
      const p = await call(w, "AA", FWD());
      const a = await call(w, "AA", { action: "approve", id: p.data.id, hashSeen: p.data.hash });
      expect(a.data, code).toMatchObject({ status: "failed", failureCode: code, outcome: "failed" });
      expect(w.sent).toEqual([]);
    }
  });
});

describe("the fixed failure texts are the module's own", () => {
  it("the client-safe copies equal the connectors' texts the approvals module exports", () => {
    expect(FORWARD_FAILED).toEqual({ forward_source_gone: FORWARD_SOURCE_GONE_MESSAGE, forward_too_long: FORWARD_TOO_LONG_MESSAGE, forward_not_forwardable: FORWARD_NOT_FORWARDABLE_MESSAGE });
    expect(forwardFailureText("forward_too_long")).toBe("This mail is too long to forward from the portal. Forward it in Gmail or Outlook.");
    expect(forwardFailureText("execution_error")).toBeNull();
    expect(forwardFailureText("constructor")).toBeNull();
    expect(forwardFailureText(null)).toBeNull();
    // the three are definite: none of them offers "check Sent first"
    for (const code of Object.keys(FORWARD_FAILED)) expect(resultMessage("failed", code)).toBe(FORWARD_FAILED[code]);
  });
});

describe("acceptance 11: a double click and two tabs make ONE action and ONE send", () => {
  it("two simultaneous propose_forward (both loaded nothing): the database refuses the second; exactly one pending forward exists; the loser is `changed` (409) and nothing is approved; one approve, one send; a second approve of the same hash is refused", async () => {
    const [r1, r2] = await Promise.all([call(w, "AA", FWD()), call(w, "AA", FWD())]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    const winner = r1.status === 200 ? r1 : r2;
    expect(loser.data.error).toBe("changed");
    expect(only(w).filter((r) => r.status === "proposed")).toHaveLength(1);
    const a1 = await call(w, "AA", { action: "approve", id: winner.data.id, hashSeen: winner.data.hash });
    const a2 = await call(w, "AA", { action: "approve", id: winner.data.id, hashSeen: winner.data.hash });
    expect(a1.data).toMatchObject({ outcome: "sent" });
    expect(a2.status).toBe(409);
    expect(w.sent).toHaveLength(1);
    expect(w.proposals).toHaveLength(1);
  });
  it("a second tab that loaded the pending forward edits it (supersede): still one pending forward, the old version is gone, one send of the new text", async () => {
    const first = await call(w, "AA", FWD());
    const second = await call(w, "AA", FWD({ bodyText: "Edited in the second tab", baseHash: first.data.hash }));
    expect(second.status).toBe(200);
    expect(second.data.id).not.toBe(first.data.id);
    expect(only(w).filter((r) => r.status === "proposed")).toHaveLength(1);
    expect(only(w).find((r) => r.id === first.data.id)?.status).toBe("invalidated");
    expect((only(w).find((r) => r.id === first.data.id) as Row).payload).not.toHaveProperty("bodyText");
    expect((await call(w, "AA", { action: "approve", id: second.data.id, hashSeen: second.data.hash })).data).toMatchObject({ outcome: "sent" });
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]?.payload.bodyText).toBe("Edited in the second tab");
    // the stale version cannot be approved any more
    expect((await call(w, "AA", { action: "approve", id: first.data.id, hashSeen: first.data.hash })).status).toBe(409);
    expect(w.sent).toHaveLength(1);
  });
  it("a second request WITHOUT baseHash that loses the race edits the winner through the real module and the twin: two answers 200, one pending forward remains, the other version invalidated", async () => {
    const noBase = () => {
      const { baseHash: _b, ...rest } = FWD({ bodyText: "Same text" });
      void _b;
      return rest;
    };
    const [r1, r2] = await Promise.all([call(w, "AA", noBase()), call(w, "AA", noBase())]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(only(w).filter((r) => r.status === "proposed")).toHaveLength(1);
    expect(w.proposals).toHaveLength(1); // one proposal; the other request edited it (or found it unchanged)
  });
  it("the database ignores an EXPIRED pending forward (still marked proposed): it does not hold the slot", async () => {
    const first = await call(w, "AA", FWD());
    (only(w).find((r) => r.id === first.data.id) as Row).expires_at = new Date(Date.now() - 1000).toISOString();
    const again = await call(w, "AA", FWD({ bodyText: "Fresh" }));
    // the app's own lookup also ignores the expired row, so a new forward is proposed
    expect(again.status).toBe(200);
    expect(w.proposals).toHaveLength(2);
  });
  it("Send approves only the version the composer showed: a forward that changed meanwhile (another hash) is `changed`; nothing is edited", async () => {
    const first = await call(w, "AA", FWD());
    const r = await call(w, "AA", FWD({ bodyText: "other", baseHash: "e".repeat(64) }));
    expect(r.status).toBe(409);
    expect(r.data.error).toBe("changed");
    expect(only(w).filter((x) => x.status === "proposed")).toHaveLength(1);
    expect(only(w).find((x) => x.status === "proposed")?.id).toBe(first.data.id);
  });
});

describe("cross-lane case 3: propose_forward on the AA route with a BB message id", () => {
  it("is 404 not_found and no proposal row exists; the same call with AA's own message works (positive control)", async () => {
    const denied = await call(w, "AA", FWD({ messageId: MSG.BB }));
    expect(denied.status).toBe(404);
    expect(denied.data.error).toBe("not_found");
    expect(w.rows.size).toBe(0);
    expect(w.proposals).toEqual([]);
    expect((await call(w, "AA", FWD())).status).toBe(200);
    expect(w.rows.size).toBe(1);
  });
  it("reply_context in forward mode for a BB message on the AA route is 404 (no metadata of it is returned); AA's own is answered", async () => {
    const denied = await call(w, "AA", { action: "reply_context", messageId: MSG.BB, mode: "forward", preview: false });
    expect(denied.status).toBe(404);
    expect(JSON.stringify(denied.data)).not.toContain("alice@alpha.example.test");
    const ok = await call(w, "AA", { action: "reply_context", messageId: MSG.AA, mode: "forward", preview: false });
    expect(ok.status).toBe(200);
    expect((ok.data.context as { mode: string; subject: string; defaults: unknown }).mode).toBe("forward");
    expect(ok.data.context).toMatchObject({ subject: "Fwd: Quarterly numbers", defaults: { to: [], cc: [] }, preview: null });
    expect(JSON.stringify(ok.data)).not.toContain(ORIGINAL_CANARY);
  });
});

describe("cross-lane case 4: a forward of lane BB approved through lane AA's route", () => {
  it("is 404 not_found, nothing is approved or sent; approving it through BB's own route works (positive control)", async () => {
    const bb = await call(w, "BB", FWD({ messageId: MSG.BB }));
    expect(bb.status).toBe(200);
    const denied = await call(w, "AA", { action: "approve", id: bb.data.id, hashSeen: bb.data.hash });
    expect(denied.status).toBe(404);
    expect(w.sent).toEqual([]);
    expect(only(w)[0]?.status).toBe("proposed");
    const ok = await call(w, "BB", { action: "approve", id: bb.data.id, hashSeen: bb.data.hash });
    expect(ok.data).toMatchObject({ outcome: "sent" });
    expect(w.sent.map((s) => s.lane)).toEqual(["BB"]);
  });
});

describe("gates", () => {
  it("a role that cannot send (a viewer) reaches nothing: 403 before any read, no proposal", async () => {
    const deps = { ...w.deps, guards: async () => ({ requireRole: async () => { throw new AuthError("forbidden"); }, requireStepUp: async () => ({}) as never }) };
    const res = await handleApprovals(post("AA", FWD()), "AA", deps as never);
    expect(res.status).toBe(403);
    expect(w.rows.size).toBe(0);
  });
  it("a company that stores no outbound drafts: 409 drafts_not_allowed, nothing stored", async () => {
    w = world({ policy: false });
    const r = await call(w, "AA", FWD());
    expect(r.status).toBe(409);
    expect(r.data.error).toBe("drafts_not_allowed");
    expect(w.rows.size).toBe(0);
  });
  it("a pending proposal of another action type for this mail is never sent by Send", async () => {
    const first = await call(w, "AA", FWD());
    (only(w)[0] as Row).action_type = "email.save_draft";
    const r = await call(w, "AA", FWD({ baseHash: first.data.hash }));
    expect(r.status).toBe(409);
    expect(r.data.error).toBe("save_draft_pending");
    expect(w.sent).toEqual([]);
  });
});

describe("the Approvals page card (8 and 8b)", () => {
  const facts: CapabilityFacts = { mailbox: MAILBOX.AA ?? null, composeGranted: true, writeActionsAllowed: ["email_send"], approvalsLive: true, stepUpMaxAgeS: 300 };
  const rowOf = (over: Record<string, unknown> = {}) => ({
    id: PIDX(),
    laneId: "AA",
    actionType: "email.send" as const,
    connectionId: CONN.AA as string,
    provider: "google",
    target: { mailbox: MAILBOX.AA, forward_of: "m-aa" } as Record<string, unknown>,
    payload: { fromMailbox: MAILBOX.AA, to: ["dave@beta.example.test"], cc: [], bcc: [], subject: "Fwd: Quarterly numbers [Client name]", bodyText: PERSON_TEXT, forwardOf: { messageId: "m-aa" } } as Record<string, unknown>,
    payloadSchemaVersion: 2,
    payloadSha256: "f".repeat(64),
    rationale: null,
    sourceRefs: [],
    proposerKind: "user" as const,
    proposerUserId: USER,
    derivedFromRetrieved: false,
    supersedesId: null,
    supersededById: null,
    status: "proposed" as const,
    expiresAt: "2026-12-10T12:00:00Z",
    ...over,
  });
  function PIDX() {
    return "00000000-0000-4000-8000-0000000000bb";
  }
  it("a forward's card carries the id of the original from the target (no extra read) and no reply flag", () => {
    const card = toCard(rowOf() as never, facts, "AA");
    expect(card.forwardOf).toBe("m-aa");
    expect(card.replyThread).toBe(false);
    expect(toCard(rowOf({ target: { mailbox: MAILBOX.AA, thread_id: "t1" } }) as never, facts, "AA").forwardOf).toBeNull();
    expect(toCard(rowOf({ target: { mailbox: MAILBOX.AA } }) as never, facts, "AA").forwardOf).toBeNull();
  });
  it("8b: the fixed 'Fwd: ... [Client name]' subject raises no placeholder warning; the person's own '[amount]' still does; a NEW mail with a placeholder subject still does", () => {
    expect(toCard(rowOf() as never, facts, "AA").placeholder).toBeNull();
    expect(toCard(rowOf({ payload: { ...rowOf().payload, bodyText: "Pay [amount]" } }) as never, facts, "AA").placeholder).not.toBeNull();
    expect(toCard(rowOf({ target: { mailbox: MAILBOX.AA }, payload: { ...rowOf().payload, forwardOf: undefined } }) as never, facts, "AA").placeholder).not.toBeNull();
    // a reply keeps its behaviour
    expect(toCard(rowOf({ target: { mailbox: MAILBOX.AA, thread_id: "t1" }, payload: { ...rowOf().payload, forwardOf: undefined, subject: "Re: x [Client name]" } }) as never, facts, "AA").placeholder).toBeNull();
  });
  it("editing a forward on the Approvals page keeps forwardOf and cannot change the subject (the module refuses with reply_subject_fixed)", async () => {
    const first = await call(w, "AA", FWD({ bodyText: "One" }));
    const ok = await call(w, "AA", { action: "save", id: first.data.id, to: ["dave@beta.example.test"], cc: [], bcc: [], subject: "Fwd: Quarterly numbers", bodyText: "Two" });
    expect(ok.status).toBe(200);
    const current = only(w).find((r) => r.id === ok.data.id) as Row;
    expect(current.payload.forwardOf).toEqual({ messageId: "m-aa" });
    expect(current.target).toEqual({ mailbox: MAILBOX.AA, forward_of: "m-aa" });
    const bad = await call(w, "AA", { action: "save", id: ok.data.id, to: ["dave@beta.example.test"], cc: [], bcc: [], subject: "Fwd: Something else", bodyText: "Three" });
    expect(bad.status).toBe(400);
    expect(bad.data.error).toBe("reply_subject_fixed");
    expect(only(w).filter((r) => r.status === "proposed")).toHaveLength(1);
  });
});
