// T-170 (security suite): listed in scripts/security-suite.json.
// T-394 (docs/specs/signal.md 4.3, 9.3): `POST /api/lanes/<lane>/texts/bridge`. The secrets are made by a fake here; what the ROUTE owns is pinned: the order of the checks, that the two values
// appear in exactly ONE answer (no-store) and in no other, that a later status says only whether secrets exist, role, step-up and origin refusals, and cross-company denial.
import { describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { createSignalBridgeRoute, type BridgeCheck, type SignalBridgeDeps } from "@/lib/signal-bridge-api";

const ME = "00000000-0000-4000-8000-0000000000a1";
const TO = "CANARY-to-secret-value-0001";
const FROM = "CANARY-from-secret-value-0002";
const ORIGIN = "https://portal.example.test";
const READING: BridgeCheck = { reachable: true, checkedAt: "2026-12-09T15:00:00.000Z", programVersion: "1.0.0", programAgeDays: 10, programState: "ok", programCheckOk: true, instanceOk: true, queuePending: 0, droppedTotal: 0, errorCode: null };

type Over = { member?: string[]; roles?: Record<string, string[]>; settings?: Record<string, { enabled: boolean; bridgeId: string } | null>; stepUpFails?: boolean; aal?: "aal1" | "none"; hasSecrets?: boolean };
function build(over: Over = {}) {
  const calls: string[] = [];
  const member = over.member ?? ["AA"];
  const roles = over.roles ?? { AA: ["owner"] };
  const settings = over.settings ?? { AA: { enabled: true, bridgeId: "bridge-a" }, BB: { enabled: true, bridgeId: "bridge-b" } };
  const session = { userId: ME };
  let has = over.hasSecrets ?? false;
  const deps: SignalBridgeDeps = {
    guards: async () => ({
      requireLane: async (laneId) => {
        calls.push(`lane:${laneId}`);
        if (over.aal === "none") throw new AuthError("no_session");
        if (over.aal === "aal1") throw new AuthError("mfa_required");
        if (!member.includes(laneId)) throw new AuthError("forbidden");
        return { session, laneId, client: {} } as never;
      },
      requireRole: async (laneId, wanted) => {
        calls.push(`role:${laneId}`);
        if (!member.includes(laneId) || !(roles[laneId] ?? []).some((r) => (wanted as readonly string[]).includes(r))) throw new AuthError("forbidden");
        return { session, laneId, client: {} } as never;
      },
      requireStepUp: async () => {
        calls.push("stepup");
        if (over.stepUpFails) throw new AuthError("step_up_required");
        return session as never;
      },
    }),
    settings: async (laneId) => settings[laneId] ?? null,
    status: vi.fn(async () => ({ hasSecrets: has })),
    create: vi.fn(async () => {
      has = true;
      return { to: TO, from: FROM };
    }),
    remove: vi.fn(async () => {
      has = false;
      return 2;
    }),
    check: vi.fn(async () => READING),
    remember: vi.fn(),
    forget: vi.fn(),
  };
  return { deps, calls, route: createSignalBridgeRoute(deps) };
}
const post = (body: unknown, lane = "AA", headers: Record<string, string> = {}) => new Request(`${ORIGIN}/api/lanes/${lane}/texts/bridge`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const untouched = (deps: SignalBridgeDeps) => {
  expect(deps.create).not.toHaveBeenCalled();
  expect(deps.remove).not.toHaveBeenCalled();
  expect(deps.check).not.toHaveBeenCalled();
};

describe("create and replace", () => {
  it("the two values appear in exactly one answer, which is no-store; the next call refuses and shows no value", async () => {
    const { route } = build();
    const first = await route(post({ action: "create" }), "AA");
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toContain("no-store");
    const body = (await first.json()) as { state: string; to: string; from: string };
    expect(body).toEqual({ state: "created", to: TO, from: FROM });
    const second = await route(post({ action: "create" }), "AA");
    expect(second.status).toBe(409);
    const text = await second.text();
    expect(text).not.toContain("CANARY");
    expect(second.headers.get("cache-control")).toContain("no-store");
    const check = await (await route(post({ action: "check" }), "AA")).text();
    expect(check).not.toContain("CANARY");
  });
  it("replace needs secrets that exist, and answers the new values once", async () => {
    const none = build();
    expect((await none.route(post({ action: "replace" }), "AA")).status).toBe(409);
    const some = build({ hasSecrets: true });
    const r = await some.route(post({ action: "replace" }), "AA");
    expect(await r.json()).toEqual({ state: "replaced", to: TO, from: FROM });
    expect(some.deps.forget).toHaveBeenCalledWith("AA");
  });
  it("passes the company's bridge id from its settings to the maker, never from the request", async () => {
    const { route, deps } = build();
    await route(post({ action: "create", bridge_id: "evil" }), "AA");
    expect(deps.create).toHaveBeenCalledWith(expect.anything(), "AA", "bridge-a");
  });
  it("a refusal or a failure carries no value and logs the class only", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { route, deps } = build();
    (deps.create as ReturnType<typeof vi.fn>).mockRejectedValue(new Error(`boom ${TO} ${FROM}`));
    const r = await route(post({ action: "create" }), "AA");
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("CANARY");
    expect(JSON.stringify(spy.mock.calls)).not.toContain("CANARY");
    spy.mockRestore();
  });
});

describe("refusals", () => {
  it("401 without a session and AAL1 (the second factor missing) before anything else", async () => {
    for (const aal of ["none", "aal1"] as const) {
      const { route, deps } = build({ aal });
      const r = await route(post({ action: "create" }), "AA");
      expect(r.status).toBe(aal === "none" ? 401 : 403);
      untouched(deps);
    }
  });
  it("a cross-site POST or a forged Origin is 403 and nothing is read", async () => {
    const { route, deps, calls } = build();
    expect((await route(post({ action: "create" }, "AA", { origin: "https://evil.example.test" }), "AA")).status).toBe(403);
    expect((await route(post({ action: "create" }, "AA", { "sec-fetch-site": "cross-site" }), "AA")).status).toBe(403);
    untouched(deps);
    expect(calls).toEqual([]);
  });
  it("a viewer (or any role but owner and technical administrator) is 403", async () => {
    for (const role of ["viewer", "admin_finance"]) {
      const { route, deps } = build({ roles: { AA: [role] } });
      expect((await route(post({ action: "create" }), "AA")).status).toBe(403);
      untouched(deps);
    }
    const ok = build({ roles: { AA: ["admin_technical"] } });
    expect((await ok.route(post({ action: "create" }), "AA")).status).toBe(200);
  });
  it("another lane: a person who is not a member of the company gets 403, a malformed lane 404, and the company's secrets are never touched", async () => {
    const { route, deps } = build({ member: ["AA"] });
    expect((await route(post({ action: "create" }, "BB"), "BB")).status).toBe(403);
    expect((await route(post({ action: "remove" }, "BB"), "BB")).status).toBe(403);
    expect((await route(post({ action: "create" }, "aa"), "aa")).status).toBe(404);
    untouched(deps);
    expect(deps.status).not.toHaveBeenCalled();
  });
  it("create, replace and remove need a fresh step-up (step_up_required); check does not", async () => {
    const { route, deps } = build({ stepUpFails: true, hasSecrets: true });
    for (const action of ["create", "replace", "remove"]) {
      const r = await route(post({ action }), "AA");
      expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([403, "step_up_required"]);
    }
    untouched(deps);
    expect((await route(post({ action: "check" }), "AA")).status).toBe(200);
  });
  it("not set up (no section, or paused) is 409; a paused company can still remove its secrets", async () => {
    const none = build({ settings: { AA: null } });
    expect((await none.route(post({ action: "create" }), "AA")).status).toBe(409);
    const paused = build({ settings: { AA: { enabled: false, bridgeId: "bridge-a" } }, hasSecrets: true });
    expect((await paused.route(post({ action: "create" }), "AA")).status).toBe(409);
    expect((await paused.route(post({ action: "remove" }), "AA")).status).toBe(200);
  });
  it("an unknown action, a missing body or a body over 1 KB is 400", async () => {
    const { route, deps } = build();
    expect((await route(post({ action: "send" }), "AA")).status).toBe(400);
    expect((await route(new Request(`${ORIGIN}/api/lanes/AA/texts/bridge`, { method: "POST", headers: { origin: ORIGIN } }), "AA")).status).toBe(400);
    expect((await route(post({ action: "create", pad: "x".repeat(2000) }), "AA")).status).toBe(400);
    untouched(deps);
  });
});

describe("remove and check", () => {
  it("remove deletes both pairs, forgets the remembered reading and answers no value", async () => {
    const { route, deps } = build({ hasSecrets: true });
    const r = await route(post({ action: "remove" }), "AA");
    expect(await r.json()).toEqual({ state: "removed" });
    expect(deps.remove).toHaveBeenCalledTimes(1);
    expect(deps.forget).toHaveBeenCalledWith("AA");
  });
  it("check answers and remembers the reading, and is limited to one every 5 seconds per company", async () => {
    let t = 1_000_000;
    const { route, deps } = build();
    const r2 = createSignalBridgeRoute({ ...deps, now: () => t });
    const first = await r2(post({ action: "check" }), "AA");
    expect(await first.json()).toEqual({ state: "checked", reading: READING });
    expect(deps.remember).toHaveBeenCalledWith("AA", READING);
    expect((await r2(post({ action: "check" }), "AA")).status).toBe(429);
    t += 6_000;
    expect((await r2(post({ action: "check" }), "AA")).status).toBe(200);
    void route;
  });
});
