// T-170 (security suite): listed in scripts/security-suite.json.
/* eslint-disable @typescript-eslint/no-non-null-assertion, @typescript-eslint/no-unused-vars, @typescript-eslint/no-dynamic-delete -- tests index into data they just built; fake signatures name the arguments they ignore */
// T-398 (docs/specs/signal.md 10.3, 10.5, 10.6): the three routes behind the Signal composer, over fakes (a fake session, a fake database and a fake of the approvals entry; nothing is sent anywhere):
//   POST texts/send      order of checks, the body's exactly four keys, the user from the SESSION, the browser's hash, the limits, each gate by name, each outcome, no text anywhere out of the request
//   GET  texts/contacts  the person's own connection only, names cleaned, no number, no contact without an account id, capped
//   POST texts/start     the conversation row is made BEFORE a proposal; a reference that is not in the bridge's live list names nothing; every database refusal is a fixed answer
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { ApprovalsError, signalTextHash, type SignalSendOutcome } from "@nichols/approvals/server";
import { signalFailureSentence } from "@nichols/connectors/signal-write-pure";
import { createSignalPeersRoutes, createSignalSendRoutes, SIGNAL_PEERS_MAX, SIGNAL_SEND_KEYS, type SignalPeersRead } from "@/lib/signal-send-api";
import type { SignalSettingsLite } from "@/lib/signal-connection";
import type { SignalPageState } from "@/lib/signal-texts";

const ME = "11111111-1111-4111-8111-111111111111";
const CONV = "00000000-0000-4000-8000-0000000398a1";
const REQ = "5e11d0c0-0000-4000-8000-0000000398b1";
const CONN = "00000000-0000-4000-8000-0000000398c1";
const OTHER_CONN = "00000000-0000-4000-8000-0000000398c2";
const ACI = "22222222-2222-4222-8222-222222222801";
const ORIGIN = "https://portal.example.test";
const CANARY = "CANARY-TEXT-do-not-leak-7731";
const NOW = Date.parse("2026-12-09T15:00:00Z");

const settingsOn: SignalSettingsLite = { enabled: true, linkRoles: ["owner"], maxAccounts: 1, bridgeId: "bridge-1", bridgeUrl: "https://bridge.example.test", features: ["read", "send"] };
const stateOk: SignalPageState = { keepsText: true, bridge: { reachable: true, checkedAt: null, programReleasedOn: "2026-12-01", droppedTotal: 0 } };

type Over = {
  member?: boolean;
  aal?: "none" | "aal1";
  stepUpFresh?: boolean;
  settings?: SignalSettingsLite | null;
  state?: SignalPageState | null;
  outcome?: SignalSendOutcome;
  runThrows?: Error;
  userId?: string;
  limiter?: "person" | "hour" | "lane";
};
function build(over: Over = {}) {
  const calls: string[] = [];
  const run = vi.fn(async (_ctx: unknown, _input: unknown): Promise<SignalSendOutcome> => {
    calls.push("run");
    if (over.runThrows) throw over.runThrows;
    return over.outcome ?? { status: "sent", actionId: "a1" };
  });
  const client = { schema: () => ({ rpc: () => Promise.resolve({ data: null, error: null }) }) };
  const free = { take: () => 0 };
  const busy = { take: () => 3 };
  const routes = createSignalSendRoutes({
    now: () => NOW,
    guards: async () => ({
      requireLane: async (laneId: string) => {
        calls.push(`lane:${laneId}`);
        if (over.aal === "none") throw new AuthError("no_session");
        if (over.aal === "aal1") throw new AuthError("mfa_required");
        if (over.member === false) throw new AuthError("forbidden");
        return { client, session: { userId: over.userId ?? ME, email: "me@example.test" } } as never;
      },
      requireStepUp: async (seconds: number, opts?: unknown) => {
        calls.push(`stepup:${String(seconds)}:${JSON.stringify(opts)}`);
        if (over.stepUpFresh === false) throw new AuthError("step_up_required");
        return {} as never;
      },
    }),
    window: async () => 900,
    run: run as never,
    hashOf: signalTextHash,
    failureSentence: signalFailureSentence,
    settings: async () => (over.settings === undefined ? settingsOn : over.settings),
    state: async () => (over.state === undefined ? stateOk : over.state),
    limiters: { person: over.limiter === "person" ? busy : free, hour: over.limiter === "hour" ? busy : free, lane: over.limiter === "lane" ? busy : free },
  });
  return { routes, run, calls };
}
const body = (text = "Hello there", extra: Record<string, unknown> = {}, drop: string[] = []) => {
  const b: Record<string, unknown> = { conversationId: CONV, text, textHash: signalTextHash(text), clientRequestId: REQ, ...extra };
  for (const k of drop) delete b[k];
  return b;
};
const post = (b: unknown, headers: Record<string, string> = { origin: ORIGIN }, path = "/api/lanes/AA/texts/send") =>
  new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof b === "string" ? b : JSON.stringify(b) });

afterEach(() => vi.restoreAllMocks());

describe("POST send: order of checks", () => {
  it("a cross-site request (another site, another origin, no origin) is refused before anything else", async () => {
    const t = build();
    for (const headers of [{ "sec-fetch-site": "cross-site", origin: ORIGIN }, { origin: "https://evil.example.test" }, {}] as Record<string, string>[]) {
      const res = await t.routes.send(post(body(), headers), "AA");
      expect(res.status).toBe(403);
    }
    expect(t.calls).toEqual([]);
  });
  it("a company code of the wrong shape is a 404 before the session", async () => {
    const t = build();
    expect((await t.routes.send(post(body()), "../x")).status).toBe(404);
    expect(t.calls).toEqual([]);
  });
  it("no session is 401, the second factor missing is 403 mfa_required, and a company the person is not a member of is 404 (the same as unknown)", async () => {
    expect((await build({ aal: "none" }).routes.send(post(body()), "AA")).status).toBe(401);
    expect((await build({ aal: "aal1" }).routes.send(post(body()), "AA")).status).toBe(403);
    const res = await build({ member: false }).routes.send(post(body()), "AA");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
  it("a stale authenticator code is 403 step_up_required BEFORE the body is read, with the company's own window and no run", async () => {
    const t = build({ stepUpFresh: false });
    const res = await t.routes.send(post("this is not even json"), "AA");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "step_up_required" });
    expect(t.calls.find((c) => c.startsWith("stepup:"))).toBe('stepup:900:{"window":"teams"}');
    expect(t.run).not.toHaveBeenCalled();
  });
  it("the window is the company's, never the request's", async () => {
    const t = build();
    await t.routes.send(post(body("Hi", { window: 30, maxAge: 30 }), { origin: ORIGIN }), "AA");
    expect(t.calls.filter((c) => c.startsWith("stepup:"))).toEqual(['stepup:900:{"window":"teams"}']);
  });
});

describe("POST send: the body", () => {
  it.each([
    ["not JSON", "{nope"],
    ["an array", "[]"],
    ["empty", ""],
    ["a missing key", body("Hi", {}, ["textHash"])],
    ["an extra key: a user id", body("Hi", { userId: "u-other" })],
    ["an extra key: an email", body("Hi", { email: "other@example.test" })],
    ["an extra key: a connection id", body("Hi", { connectionId: OTHER_CONN })],
    ["an extra key: a recipient", body("Hi", { recipient: "+15555550100" })],
    ["a conversation id that is not a lower-case uuid", body("Hi", { conversationId: CONV.toUpperCase() })],
    ["a request id that is not a uuid", body("Hi", { clientRequestId: "abc" })],
    ["a text that is not a string", body("Hi", { text: 5 })],
    ["a hash that is not a string", body("Hi", { textHash: 5 })],
  ] as const)("%s is 400 invalid and nothing is proposed", async (_n, b) => {
    const t = build();
    const res = await t.routes.send(post(b), "AA");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid" });
    expect(t.run).not.toHaveBeenCalled();
  });
  it("the body is exactly the four keys", () => expect([...SIGNAL_SEND_KEYS].sort()).toEqual(["clientRequestId", "conversationId", "text", "textHash"]));
  it("a body over the cap is refused", async () => {
    const t = build();
    const res = await t.routes.send(post({ ...body(), pad: "x".repeat(50_000) }), "AA");
    expect(res.status).toBe(400);
    expect(t.run).not.toHaveBeenCalled();
  });
  it("the browser's hash must be the server's hash of the normalised text: another hash is 400 text_mismatch", async () => {
    const t = build();
    const res = await t.routes.send(post(body("Hello", { textHash: signalTextHash("Hellp") })), "AA");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "text_mismatch" });
    expect(t.run).not.toHaveBeenCalled();
  });
  it("the hash is over the normalised text: CRLF, padding and a decomposed accent give the same hash", async () => {
    const t = build();
    const res = await t.routes.send(post({ conversationId: CONV, text: "  café\r\nok  ", textHash: signalTextHash("café\nok"), clientRequestId: REQ }), "AA");
    expect(res.status).toBe(200);
    expect(t.run).toHaveBeenCalledTimes(1);
  });
});

describe("POST send: who the person is", () => {
  it("the user id comes from the session only; the email never reaches the entry; the input is exactly three keys", async () => {
    const t = build({ userId: ME });
    await t.routes.send(post(body("Hi", { userId: "u-other", email: "x@example.test" })), "AA"); // refused (extra keys)
    expect(t.run).not.toHaveBeenCalled();
    const ok = await t.routes.send(post(body("Hi")), "AA");
    expect(ok.status).toBe(200);
    const [ctx, input] = t.run.mock.calls[0] as [{ laneId: string; userId: string; rpc: unknown }, Record<string, unknown>];
    expect(ctx.userId).toBe(ME);
    expect(ctx.laneId).toBe("AA");
    expect(Object.keys(ctx).sort()).toEqual(["laneId", "rpc", "userId"]);
    expect(Object.keys(input).sort()).toEqual(["clientRequestId", "conversationId", "text"]);
    expect(JSON.stringify([ctx.userId, input])).not.toContain("example.test");
  });
});

describe("POST send: the limits", () => {
  it.each(["person", "hour", "lane"] as const)("the %s limit is 429 with Retry-After and nothing is proposed", async (which) => {
    const t = build({ limiter: which });
    const res = await t.routes.send(post(body()), "AA");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("3");
    expect(t.run).not.toHaveBeenCalled();
  });
  it("the real limiter: a second send within two seconds is 429, a different person is not", async () => {
    const mk = (userId: string) =>
      createSignalSendRoutes({
        now: () => NOW,
        guards: async () => ({ requireLane: async () => ({ client: { schema: () => ({ rpc: () => Promise.resolve({ data: null, error: null }) }) }, session: { userId } }) as never, requireStepUp: async () => ({}) as never }),
        window: async () => 300,
        run: (async () => ({ status: "sent", actionId: "a" })) as never,
        hashOf: signalTextHash,
        failureSentence: signalFailureSentence,
        settings: async () => settingsOn,
        state: async () => stateOk,
      });
    const a = mk(ME);
    // the limiters are this module's own and use the real clock: two quick sends of one person
    expect((await a.send(post(body("one")), "ZZ")).status).toBe(200);
    expect((await a.send(post(body("two")), "ZZ")).status).toBe(429);
    expect((await mk("33333333-3333-4333-8333-333333333333").send(post(body("three")), "ZZ")).status).toBe(200);
  });
});

describe("POST send: the gates of the company, each by name, nothing proposed", () => {
  it.each([
    ["no row for the person (not a member at AAL2)", { state: null }, "not_owner"],
    ["no signal section", { settings: null }, "not_live"],
    ["signal not enabled", { settings: { ...settingsOn, enabled: false } }, "not_live"],
    ["the company's send feature off", { settings: { ...settingsOn, features: ["read"] } }, "not_live"],
    ["messenger text not kept", { state: { ...stateOk, keepsText: false } }, "messenger_text"],
    ["the bridge cannot be reached", { state: { ...stateOk, bridge: { ...stateOk.bridge!, reachable: false } } }, "bridge_unreachable"],
    ["the bridge is too old", { state: { ...stateOk, bridge: { ...stateOk.bridge!, programReleasedOn: "2026-08-01" } } }, "bridge_too_old"],
  ] as const)("%s -> %s", async (_n, over, gate) => {
    const t = build(over as Over);
    const res = await t.routes.send(post(body()), "AA");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, state: "refused", gate });
    expect(t.run).not.toHaveBeenCalled();
  });
  it("no stored bridge reading is not a gate", async () => {
    const t = build({ state: { keepsText: true, bridge: null } });
    expect((await t.routes.send(post(body()), "AA")).status).toBe(200);
    expect(t.run).toHaveBeenCalledTimes(1);
  });
});

describe("POST send: each outcome of the entry is a fixed answer", () => {
  const cases: [string, SignalSendOutcome, Record<string, unknown>][] = [
    ["sent", { status: "sent", actionId: "a" }, { ok: true, state: "sent" }],
    ["partial", { status: "partial", actionId: "a" }, { ok: true, state: "partial" }],
    ["not sent", { status: "not_sent", actionId: "a", reason: "rate_limited" }, { ok: true, state: "not_sent", code: "rate_limited", message: signalFailureSentence("rate_limited") }],
    ["unknown", { status: "unknown", actionId: "a", reason: "in_progress" }, { ok: true, state: "unknown", reason: "in_progress" }],
    ["refused at a gate of the database", { status: "refused", actionId: null, gate: "policy" }, { ok: true, state: "refused", gate: "policy" }],
    ["refused: the request id is closed", { status: "refused", actionId: "a", gate: "request_closed" }, { ok: true, state: "refused", gate: "request_closed" }],
    ["refused: the code is stale (the database's own check)", { status: "refused", actionId: null, gate: "step_up_required" }, { ok: true, state: "refused", gate: "step_up_required" }],
  ];
  it.each(cases)("%s", async (_n, outcome, expected) => {
    const res = await build({ outcome }).routes.send(post(body()), "AA");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(expected);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("the entry's invalid is 400; anything else it throws is an UNKNOWN outcome (502), never 'not sent'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bad = await build({ runThrows: new ApprovalsError("invalid") }).routes.send(post(body()), "AA");
    expect(bad.status).toBe(400);
    const boom = await build({ runThrows: new Error(`explosion with ${CANARY}`) }).routes.send(post(body()), "AA");
    expect(boom.status).toBe(502);
    expect(await boom.json()).toEqual({ error: "unknown_outcome" });
  });
});

describe("the text is never out of the request (canary)", () => {
  it("not in any answer, log line or error of any outcome", async () => {
    const logs: string[] = [];
    for (const m of ["error", "warn", "log", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
    const outcomes: Over[] = [
      { outcome: { status: "sent", actionId: "a" } },
      { outcome: { status: "partial", actionId: "a" } },
      { outcome: { status: "not_sent", actionId: "a", reason: "bridge_refused" } },
      { outcome: { status: "unknown", actionId: "a", reason: "outcome_unknown" } },
      { outcome: { status: "refused", actionId: null, gate: "hash_mismatch" } },
      { runThrows: new Error(`failed: ${CANARY}`) },
      { stepUpFresh: false },
      { limiter: "person" },
      { state: null },
      { settings: null },
    ];
    for (const o of outcomes) {
      const res = await build(o).routes.send(post(body(CANARY)), "AA");
      expect(await res.text()).not.toContain(CANARY);
      for (const [k, v] of res.headers) expect(`${k}:${v}`).not.toContain(CANARY);
    }
    // a refused request (a mismatch) does not echo it either
    const mismatch = await build().routes.send(post(body(CANARY, { textHash: "0".repeat(64) })), "AA");
    expect(await mismatch.text()).not.toContain(CANARY);
    expect(logs.join("\n")).not.toContain(CANARY);
  });
});

// ---------------------------------------------------------------- New message
const peersRead: SignalPeersRead = {
  contacts: [
    { aci: ACI, name: "Zed Contact" },
    { aci: "22222222-2222-4222-8222-222222222802", name: "‮Ann\u0007 Contact" },
    { aci: "22222222-2222-4222-8222-222222222803", name: null },
    { aci: "not-an-account-id", name: "Broken" },
  ],
  groups: [{ groupId: "Z3JvdXAtb25l", name: "Team Chat" }, { groupId: "bad group id", name: "Bad" }],
};
type PeerOver = { member?: boolean; aal?: "none" | "aal1"; settings?: SignalSettingsLite | null; own?: { id: string; status: string }[]; read?: SignalPeersRead; peersThrows?: boolean; ensure?: { data?: unknown; error?: { code: string } | null }; limited?: boolean };
function buildPeers(over: PeerOver = {}) {
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const peers = vi.fn(async (_lane: string, _conn: string, _user: string): Promise<SignalPeersRead> => {
    if (over.peersThrows) throw new Error(`bridge says ${CANARY}`);
    return over.read ?? peersRead;
  });
  const client = {
    schema: () => ({
      rpc: (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        return Promise.resolve(over.ensure ?? { data: CONV, error: null });
      },
    }),
  };
  const routes = createSignalPeersRoutes({
    guards: async () => ({
      requireLane: async () => {
        if (over.aal === "none") throw new AuthError("no_session");
        if (over.aal === "aal1") throw new AuthError("mfa_required");
        if (over.member === false) throw new AuthError("forbidden");
        return { client, session: { userId: ME } } as never;
      },
    }),
    settings: async () => (over.settings === undefined ? settingsOn : over.settings),
    peers,
    ownConnections: async () => over.own ?? [{ id: CONN, status: "active" }],
    limiters: { peers: { take: () => (over.limited ? 4 : 0) }, start: { take: () => (over.limited ? 4 : 0) } },
  });
  return { routes, peers, rpcCalls };
}
const getC = (q = `connection=${CONN}`, headers: Record<string, string> = {}) => new Request(`${ORIGIN}/api/lanes/AA/texts/contacts?${q}`, { headers });
const startBody = (b: Record<string, unknown> = {}) => ({ connection: CONN, kind: "contact", ref: ACI, ...b });
const postS = (b: unknown, headers: Record<string, string> = { origin: ORIGIN }) => post(b, headers, "/api/lanes/AA/texts/start");

describe("GET contacts", () => {
  it("lists groups then contacts by name, cleaned, with no number and no account id drawn, and not a contact without an account id", async () => {
    const t = buildPeers();
    const res = await t.routes.contacts(getC(), "AA");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const b = (await res.json()) as { items: { kind: string; ref: string; name: string }[]; capped: boolean };
    expect(b.items.map((i) => `${i.kind}:${i.name}`)).toEqual(["group:Team Chat", "contact:", "contact:Ann Contact", "contact:Zed Contact"]);
    expect(b.items.some((i) => i.ref === "not-an-account-id" || i.name === "Broken" || i.name === "Bad")).toBe(false);
    expect(JSON.stringify(b)).not.toMatch(/\+\d{6,}/);
    expect(b.capped).toBe(false);
    expect(t.peers).toHaveBeenCalledWith("AA", CONN, ME);
  });
  it("caps the list and says so", async () => {
    const many: SignalPeersRead = { contacts: Array.from({ length: SIGNAL_PEERS_MAX + 5 }, (_v, i) => ({ aci: `33333333-3333-4333-8333-${String(i).padStart(12, "0")}`, name: `Name ${String(i).padStart(4, "0")}` })), groups: [] };
    const b = (await (await buildPeers({ read: many }).routes.contacts(getC(), "AA")).json()) as { items: unknown[]; capped: boolean };
    expect(b.items).toHaveLength(SIGNAL_PEERS_MAX);
    expect(b.capped).toBe(true);
  });
  it("no session is 401 and the second factor missing is 403 mfa_required; the bridge is not asked", async () => {
    for (const [aal, status] of [["none", 401], ["aal1", 403]] as const) {
      const t = buildPeers({ aal });
      expect((await t.routes.contacts(getC(), "AA")).status).toBe(status);
      expect((await t.routes.start(postS(startBody()), "AA")).status).toBe(status);
      expect(t.peers).not.toHaveBeenCalled();
    }
  });
  it("a cross-site request is 403, a bad company code and a company the person is not a member of are 404; the limit is 429", async () => {
    expect((await buildPeers().routes.contacts(getC(undefined, { "sec-fetch-site": "cross-site" }), "AA")).status).toBe(403);
    expect((await buildPeers().routes.contacts(getC(), "a/b")).status).toBe(404);
    expect((await buildPeers({ member: false }).routes.contacts(getC(), "AA")).status).toBe(404);
    const t = buildPeers({ limited: true });
    expect((await t.routes.contacts(getC(), "AA")).status).toBe(429);
    expect(t.peers).not.toHaveBeenCalled();
  });
  it("sending off for the company: 409 not_on and the bridge is not asked", async () => {
    const t = buildPeers({ settings: { ...settingsOn, features: ["read"] } });
    const res = await t.routes.contacts(getC(), "AA");
    expect(res.status).toBe(409);
    expect(t.peers).not.toHaveBeenCalled();
  });
  it("a connection that is not the person's own (another person's, another company's, unknown) is the same 404, and the bridge is not asked", async () => {
    const t = buildPeers();
    for (const id of [OTHER_CONN, "00000000-0000-4000-8000-000000000000"]) {
      const res = await t.routes.contacts(getC(`connection=${id}`), "AA");
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect((await t.routes.contacts(getC("connection=nope"), "AA")).status).toBe(400);
    expect((await t.routes.contacts(getC(""), "AA")).status).toBe(400);
    expect(t.peers).not.toHaveBeenCalled();
  });
  it("a connection that needs linking again is 409", async () => {
    const res = await buildPeers({ own: [{ id: CONN, status: "reconnect_required" }] }).routes.contacts(getC(), "AA");
    expect(res.status).toBe(409);
  });
  it("a bridge failure is a fixed 503 that carries none of the bridge's words", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await buildPeers({ peersThrows: true }).routes.contacts(getC(), "AA");
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain(CANARY);
  });
});

describe("POST start", () => {
  it("makes the conversation through the person's own session, BEFORE any proposal, for a contact in the live list; the title is the cleaned name", async () => {
    const t = buildPeers();
    const res = await t.routes.start(postS(startBody()), "AA");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, conversationId: CONV });
    expect(t.rpcCalls).toEqual([{ fn: "signal_conversation_ensure", args: { p_lane: "AA", p_connection: CONN, p_kind: "direct", p_peer: ACI, p_title: "Zed Contact" } }]);
  });
  it("a group is made as kind group; a contact with no name has a null title", async () => {
    const t = buildPeers();
    await t.routes.start(postS(startBody({ kind: "group", ref: "Z3JvdXAtb25l" })), "AA");
    await t.routes.start(postS(startBody({ ref: "22222222-2222-4222-8222-222222222803" })), "AA");
    expect(t.rpcCalls.map((c) => [c.args.p_kind, c.args.p_title])).toEqual([["group", "Team Chat"], ["direct", null]]);
  });
  it("a reference that is not in the bridge's live list for this connection names nothing: 404, no database call", async () => {
    const t = buildPeers();
    for (const b of [startBody({ ref: "22222222-2222-4222-8222-2222222228ff" }), startBody({ kind: "group", ref: ACI.slice(0, 20) }), startBody({ kind: "contact", ref: "Z3JvdXAtb25l" })]) {
      const res = await t.routes.start(postS(b), "AA");
      expect([400, 404]).toContain(res.status);
    }
    expect(t.rpcCalls).toEqual([]);
  });
  it("exactly three keys; kind and ref in shape; nothing else", async () => {
    const t = buildPeers();
    for (const b of [startBody({ extra: 1 }), { connection: CONN, kind: "contact" }, startBody({ kind: "channel" }), startBody({ ref: 5 }), startBody({ connection: 7 }), "[]", ""]) {
      const res = await t.routes.start(postS(b), "AA");
      expect(res.status, JSON.stringify(b)).toBe(400);
    }
    expect(t.peers).not.toHaveBeenCalled();
    expect(t.rpcCalls).toEqual([]);
  });
  it("a cross-site request 403; the limit 429; a company the person is not a member of 404; sending off 409; another person's connection 404 with no bridge call", async () => {
    expect((await buildPeers().routes.start(postS(startBody(), {}), "AA")).status).toBe(403);
    expect((await buildPeers({ limited: true }).routes.start(postS(startBody()), "AA")).status).toBe(429);
    expect((await buildPeers({ member: false }).routes.start(postS(startBody()), "AA")).status).toBe(404);
    expect((await buildPeers({ settings: null }).routes.start(postS(startBody()), "AA")).status).toBe(409);
    const t = buildPeers();
    expect((await t.routes.start(postS(startBody({ connection: OTHER_CONN })), "AA")).status).toBe(404);
    expect(t.peers).not.toHaveBeenCalled();
  });
  it.each([
    ["P0002", 404, "not_found"],
    ["23503", 409, "not_connected"],
    ["55000", 409, "not_kept"],
    ["54000", 409, "too_many"],
    ["22023", 400, "invalid"],
    ["XX000", 503, "unavailable"],
  ])("the database's %s is the fixed answer %i %s", async (code, status, error) => {
    const res = await buildPeers({ ensure: { data: null, error: { code } } }).routes.start(postS(startBody()), "AA");
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
  });
  it("an answer that is not an id is a 503", async () => {
    expect((await buildPeers({ ensure: { data: "x", error: null } }).routes.start(postS(startBody()), "AA")).status).toBe(503);
  });
  it("a bridge failure is a fixed 503 and no row is made", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = buildPeers({ peersThrows: true });
    const res = await t.routes.start(postS(startBody()), "AA");
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain(CANARY);
    expect(t.rpcCalls).toEqual([]);
  });
});
