// T-170 (security suite): listed in scripts/security-suite.json.
// T-394 (docs/specs/signal.md 9.3): `POST` and `GET /api/lanes/<lane>/texts/link`. The connector is a fake here (its own tests pin the link flow against the fake bridge); what the ROUTE owns is pinned:
// the order of the checks, that each refusal happens before the connector is called, the company's link roles and step-up window (from the server, never the request), cross-company and cross-person
// denials, the fixed codes, and where the link address may appear (the `start` answer only).
import { describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { ConnectorError } from "@nichols/connectors";
import { createSignalLinkRoutes, type SignalLinkDeps } from "@/lib/signal-link-api";

const ME = "00000000-0000-4000-8000-0000000000a1";
const CONN = "00000000-0000-4000-8000-0000000000c1";
const ATT = "00000000-0000-4000-8000-0000000000d1";
const URI = "sgnl://linkdevice?uuid=CANARY-link-uuid&pub_key=CANARY-link-key";
const ORIGIN = "https://portal.example.test";

type Over = { member?: string[]; roles?: Record<string, string[]>; settings?: Record<string, { enabled: boolean; linkRoles: ("owner" | "admin_technical" | "viewer")[] } | null>; stepUpFails?: boolean; aal?: "aal1" | "aal2" | "none"; settingsThrows?: boolean };
function build(over: Over = {}) {
  const calls: string[] = [];
  const member = over.member ?? ["AA"];
  const roles = over.roles ?? { AA: ["owner"] };
  const settings = over.settings ?? { AA: { enabled: true, linkRoles: ["owner"] }, BB: { enabled: true, linkRoles: ["owner"] } };
  const session = { userId: ME };
  const guards: SignalLinkDeps["guards"] = async () => ({
    requireLane: async (laneId) => {
      calls.push(`lane:${laneId}`);
      if (over.aal === "none") throw new AuthError("no_session");
      if (over.aal === "aal1") throw new AuthError("mfa_required");
      if (!member.includes(laneId)) throw new AuthError("forbidden");
      return { session, laneId, client: {} } as never;
    },
    requireRole: async (laneId, wanted) => {
      calls.push(`role:${laneId}:${wanted.join("+")}`);
      if (!member.includes(laneId) || !(roles[laneId] ?? []).some((r) => (wanted as readonly string[]).includes(r))) throw new AuthError("forbidden");
      return { session, laneId, client: {} } as never;
    },
    requireStepUp: async () => {
      calls.push("stepup");
      if (over.stepUpFails) throw new AuthError("step_up_required");
      return session as never;
    },
  });
  const deps: SignalLinkDeps = {
    guards,
    settings: async (laneId) => {
      calls.push(`settings:${laneId}`);
      if (over.settingsThrows) throw new Error("db");
      return settings[laneId] ?? null;
    },
    start: vi.fn(async () => ({ connectionId: CONN, attemptId: ATT, linkUri: URI, expiresAt: "2026-12-09T15:03:00.000Z" })),
    poll: vi.fn(async () => ({ state: "waiting" as const })),
    cancel: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
  };
  // a stand-in for the step-up window read: the route asks the lane's own client; the fake client answers nothing, so the default window applies
  return { deps, calls, routes: createSignalLinkRoutes(deps) };
}
const post = (body: unknown, headers: Record<string, string> = {}) => new Request(`${ORIGIN}/api/lanes/AA/texts/link`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const get = (q: string, headers: Record<string, string> = {}) => new Request(`${ORIGIN}/api/lanes/AA/texts/link?${q}`, { headers });
const none = (deps: SignalLinkDeps) => {
  expect(deps.start).not.toHaveBeenCalled();
  expect(deps.poll).not.toHaveBeenCalled();
  expect(deps.cancel).not.toHaveBeenCalled();
  expect(deps.disconnect).not.toHaveBeenCalled();
};
const codeOf = async (r: Response) => ((await r.json()) as { error?: string; state?: string }).error ?? "ok";

describe("POST start", () => {
  it("answers the link address once, no-store, and creates nothing for the next caller", async () => {
    const { routes, deps } = build();
    const r = await routes.POST(post({ action: "start" }), "AA");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(await r.json()).toEqual({ state: "started", connection_id: CONN, attempt_id: ATT, link_uri: URI, expires_at: "2026-12-09T15:03:00.000Z" });
    expect(deps.start).toHaveBeenCalledWith("AA", ME);
  });
  it("401 without a session and AAL1 (the second factor missing) is refused before anything is read", async () => {
    for (const aal of ["none", "aal1"] as const) {
      const { routes, deps, calls } = build({ aal });
      const r = await routes.POST(post({ action: "start" }), "AA");
      expect(r.status).toBe(aal === "none" ? 401 : 403);
      none(deps);
      expect(calls.some((c) => c.startsWith("settings"))).toBe(false);
    }
  });
  it("a cross-site POST or a forged Origin is 403 before anything else", async () => {
    const { routes, deps, calls } = build();
    expect((await routes.POST(post({ action: "start" }, { origin: "https://evil.example.test" }), "AA")).status).toBe(403);
    expect((await routes.POST(post({ action: "start" }, { "sec-fetch-site": "cross-site" }), "AA")).status).toBe(403);
    expect((await routes.POST(new Request(`${ORIGIN}/api/lanes/AA/texts/link`, { method: "POST", body: JSON.stringify({ action: "start" }) }), "AA")).status).toBe(403);
    none(deps);
    expect(calls).toEqual([]);
  });
  it("a lane that is not a company code is 404; another lane the person is not a member of is 404, the same answer", async () => {
    const { routes, deps } = build();
    expect((await routes.POST(post({ action: "start" }), "aa")).status).toBe(404);
    expect((await routes.POST(post({ action: "start" }), "BB")).status).toBe(404);
    expect((await routes.POST(post({ action: "start" }), "ZZ")).status).toBe(404);
    none(deps);
  });
  it("a role outside the company's link roles (a viewer, an administrator) is 403 and nothing starts", async () => {
    const { routes, deps } = build({ roles: { AA: ["viewer"] } });
    const r = await routes.POST(post({ action: "start" }), "AA");
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("forbidden");
    none(deps);
    const b = build({ roles: { AA: ["viewer"] }, settings: { AA: { enabled: true, linkRoles: ["owner", "viewer"] } } });
    expect((await b.routes.POST(post({ action: "start" }), "AA")).status).toBe(200);
  });
  it("start needs a fresh authenticator step-up, from the server's own window: without one it is 403 step_up_required", async () => {
    const { routes, deps } = build({ stepUpFails: true });
    const r = await routes.POST(post({ action: "start" }), "AA");
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe("step_up_required");
    none(deps);
  });
  it("a company without a signal section, or paused, is 409 not_set_up; an unreadable section is 503", async () => {
    for (const settings of [{ AA: null }, { AA: { enabled: false, linkRoles: ["owner" as const] } }]) {
      const { routes, deps } = build({ settings });
      const r = await routes.POST(post({ action: "start" }), "AA");
      expect([r.status, await codeOf(r)]).toEqual([409, "not_set_up"]);
      none(deps);
    }
    const t = build({ settingsThrows: true });
    expect((await t.routes.POST(post({ action: "start" }), "AA")).status).toBe(503);
    none(t.deps);
  });
  it("the connector's refusals are fixed codes: the limit, an account linked elsewhere (D-23), no secrets, the bridge down, anything else", async () => {
    const cases: [ConnectorError, number, string][] = [
      [new ConnectorError({ kind: "forbidden", message: "You have linked as many Signal accounts in this company as it allows. Disconnect one to link another." }), 409, "limit"],
      [new ConnectorError({ kind: "forbidden", message: "This provider account is already connected to another company" }), 409, "account_in_use"],
      [new ConnectorError({ kind: "connection_unavailable", message: "The Signal bridge secrets are not created for this company" }), 409, "no_secrets"],
      [new ConnectorError({ kind: "transient", message: "x" }), 503, "bridge_unreachable"],
      [new ConnectorError({ kind: "provider_error", message: URI }), 503, "unavailable"],
    ];
    for (const [err, status, code] of cases) {
      const { routes, deps } = build();
      (deps.start as ReturnType<typeof vi.fn>).mockRejectedValue(err);
      const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const r = await routes.POST(post({ action: "start" }), "AA");
      expect([r.status, await codeOf(r)]).toEqual([status, code]);
      expect(JSON.stringify(spy.mock.calls)).not.toContain("sgnl://");
      spy.mockRestore();
    }
  });
  it("an unknown action or a body that is not JSON is 400", async () => {
    const { routes, deps } = build();
    expect((await routes.POST(post({ action: "send" }), "AA")).status).toBe(400);
    expect((await routes.POST(new Request(`${ORIGIN}/api/lanes/AA/texts/link`, { method: "POST", headers: { origin: ORIGIN }, body: "{not json" }), "AA")).status).toBe(400);
    none(deps);
  });
});

describe("POST cancel and disconnect (one's OWN connection only)", () => {
  it("cancel and disconnect pass the signed-in person and the company to the connector, never an id from the body as the person", async () => {
    const { routes, deps } = build();
    expect((await routes.POST(post({ action: "cancel", connection_id: CONN, user_id: "00000000-0000-4000-8000-0000000000ee" }), "AA")).status).toBe(200);
    expect(deps.cancel).toHaveBeenCalledWith("AA", ME, CONN);
    const r = await routes.POST(post({ action: "disconnect", connection_id: CONN }), "AA");
    expect(await r.json()).toEqual({ state: "disconnected" });
    expect(deps.disconnect).toHaveBeenCalledWith("AA", ME, CONN);
  });
  it("another lane: a person of one company cannot end a link of another company (404, the connector is never called)", async () => {
    const { routes, deps } = build({ member: ["AA"] });
    const r = await routes.POST(new Request(`${ORIGIN}/api/lanes/BB/texts/link`, { method: "POST", headers: { origin: ORIGIN }, body: JSON.stringify({ action: "disconnect", connection_id: CONN }) }), "BB");
    expect(r.status).toBe(404);
    none(deps);
  });
  it("the connector's not_found (another person's or another company's connection) is 404", async () => {
    const { routes, deps } = build();
    (deps.disconnect as ReturnType<typeof vi.fn>).mockRejectedValue(new ConnectorError({ kind: "not_found", message: "Connection not found" }));
    expect((await routes.POST(post({ action: "disconnect", connection_id: CONN }), "AA")).status).toBe(404);
  });
  it("an id that is not a uuid is 404; a paused company can still be left; no step-up is asked for", async () => {
    const { routes, deps, calls } = build({ settings: { AA: { enabled: false, linkRoles: ["owner"] } } });
    expect((await routes.POST(post({ action: "disconnect", connection_id: "nope" }), "AA")).status).toBe(404);
    expect((await routes.POST(post({ action: "disconnect", connection_id: CONN }), "AA")).status).toBe(200);
    expect(calls).not.toContain("stepup");
    expect(deps.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("GET poll", () => {
  it("answers the state, and the two-digit hint when linked, never an account id", async () => {
    const { routes, deps } = build();
    (deps.poll as ReturnType<typeof vi.fn>).mockResolvedValue({ state: "linked", numberHint: "42" });
    const r = await routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "AA");
    expect(await r.json()).toEqual({ state: "linked", number_hint: "42" });
    expect(deps.poll).toHaveBeenCalledWith("AA", ME, CONN, ATT);
  });
  it("401 without a session, AAL1, another lane, a viewer role and a cross-site request are all refused before the connector", async () => {
    const a = build({ aal: "none" });
    expect((await a.routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "AA")).status).toBe(401);
    const b = build({ aal: "aal1" });
    expect((await b.routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "AA")).status).toBe(403);
    const c = build({ member: ["AA"] });
    expect((await c.routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "BB")).status).toBe(404);
    const d = build({ roles: { AA: ["viewer"] } });
    expect((await d.routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "AA")).status).toBe(403);
    const e = build();
    expect((await e.routes.GET(get(`connection=${CONN}&attempt=${ATT}`, { "sec-fetch-site": "cross-site" }), "AA")).status).toBe(403);
    for (const x of [a, b, c, d, e]) none(x.deps);
  });
  it("a missing or malformed connection or attempt is 404 and a person of another company gets the connector's not_found", async () => {
    const { routes, deps } = build();
    expect((await routes.GET(get("connection=x&attempt=y"), "AA")).status).toBe(404);
    expect((await routes.GET(get(`connection=${CONN}`), "AA")).status).toBe(404);
    none(deps);
    (deps.poll as ReturnType<typeof vi.fn>).mockRejectedValue(new ConnectorError({ kind: "not_found", message: "Connection not found" }));
    expect((await routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "AA")).status).toBe(404);
  });
  it("is limited to 60 polls a minute for a person (the page asks every 2 seconds for 3 minutes)", async () => {
    const { routes } = build();
    let last = 200;
    for (let i = 0; i < 61; i += 1) last = (await routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "AA")).status;
    expect(last).toBe(429);
  });
});

describe("the link address", () => {
  it("is in the start answer and in no refusal, no poll answer, no log line", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { routes, deps } = build();
    const texts: string[] = [];
    const take = async (r: Response) => void texts.push(await r.text());
    await take(await routes.POST(post({ action: "cancel", connection_id: CONN }), "AA"));
    await take(await routes.POST(post({ action: "nope" }), "AA"));
    await take(await routes.GET(get(`connection=${CONN}&attempt=${ATT}`), "AA"));
    (deps.start as ReturnType<typeof vi.fn>).mockRejectedValue(new ConnectorError({ kind: "provider_error", message: URI }));
    await take(await routes.POST(post({ action: "start" }), "AA"));
    expect(texts.join("")).not.toContain("sgnl");
    expect(JSON.stringify(spy.mock.calls)).not.toContain("CANARY");
    spy.mockRestore();
  });
});
