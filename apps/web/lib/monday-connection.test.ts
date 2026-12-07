// The Monday row of Settings and its three actions (T-378): who may use them, the step-up, fixed sentences, the token never returned, cache invalidation. The connector is faked here
// (its own tests, with the canary, are in packages/connectors/src/monday).
import { describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { ConnectorError, type ConnectorErrorInfo } from "@nichols/connectors";
import { createMondayActions, forgetMondayWho, MONDAY_ACTION_TEXT, mondaySectionFor, type MondayActionDeps } from "./monday-connection";

const CANARY = "CANARY_MONDAY_TOKEN_" + "x".repeat(24);
const ME = "00000000-0000-4000-8000-0000000000aa";
const CONN = "00000000-0000-4000-8000-0000000000c1";
const info = (kind: ConnectorErrorInfo["kind"], message = "x") => new ConnectorError({ kind, message });

function setup(over: { takeCheck?: () => boolean; dailyHeld?: boolean; role?: boolean; stepUp?: boolean; visible?: boolean; origin?: boolean; connect?: MondayActionDeps["connect"]; rows?: unknown[]; settings?: { enabled: boolean } | null; who?: () => Promise<{ userName: string; accountSlug: string | null }> } = {}) {
  const log = { connects: [] as unknown[], invalidated: [] as string[], disconnected: [] as string[], stepUps: 0, who: 0 };
  const client = {
    schema: () => ({
      from: (table: string) => {
        const q: Record<string, unknown> = {};
        const chain = new Proxy(q, { get: (_t, k) => (k === "then" ? undefined : k === "maybeSingle" ? async () => ({ data: { config: { approvals: { step_up_max_age_s: 120 } } }, error: null }) : k === "limit" ? async () => ({ data: over.rows ?? [], error: null }) : () => chain) });
        void table;
        return { select: () => chain };
      },
    }),
  };
  const guards = async () => ({
    requireRole: async () => {
      if (over.role === false) throw new AuthError("forbidden");
      return { client, session: { userId: ME } } as never;
    },
    requireStepUp: async (n: number) => {
      log.stepUps += 1;
      expect(n).toBe(120);
      if (over.stepUp === false) throw new AuthError("step_up_required");
      return {} as never;
    },
  });
  const deps: MondayActionDeps = {
    guards,
    gate: async () => ({ limited: false, newsShown: true, visible: () => over.visible !== false }),
    connect: over.connect ?? (async (i) => (log.connects.push({ ...i, token: "[seen]" }), { userName: "Synthetic User", accountSlug: "acme" })),
    disconnect: async (_l, id) => (log.disconnected.push(id), true),
    whoAmI: over.who ?? (async () => ((log.who += 1), { userName: "Synthetic User", accountSlug: "acme" })),
    connectionIdOf: async () => CONN,
    invalidate: (l) => void log.invalidated.push(l),
    sameOrigin: async () => over.origin !== false,
    ...(over.takeCheck ? { takeCheck: over.takeCheck } : {}),
    ...(over.dailyHeld ? { dailyHeld: () => true } : {}),
  };
  return { actions: createMondayActions(deps), deps, log, guards, client };
}

describe("the Monday actions", () => {
  it("cross-site requests, a bad lane id, a non-owner role and a hidden module are refused before anything runs", async () => {
    const a = setup({ origin: false });
    expect(await a.actions.connect("PKG", CANARY, false)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await a.actions.connect("pkg", CANARY, false)).toMatchObject({ ok: false, code: "forbidden" });
    const b = setup({ role: false });
    expect(await b.actions.check("PKG")).toMatchObject({ ok: false, code: "forbidden" });
    expect(await b.actions.disconnect("PKG", CONN)).toMatchObject({ ok: false, code: "forbidden" });
    const c = setup({ visible: false });
    expect(await c.actions.connect("PKG", CANARY, false)).toMatchObject({ ok: false, code: "forbidden" });
    expect([a, b, c].flatMap((x) => x.log.connects)).toEqual([]);
  });
  it("a stale authenticator step-up refuses the token before it is looked at or sent anywhere", async () => {
    const a = setup({ stepUp: false });
    const r = await a.actions.connect("PKG", CANARY, false);
    expect(r).toEqual({ ok: false, code: "step_up_required", message: MONDAY_ACTION_TEXT.step_up_required });
    expect(a.log.connects).toEqual([]);
    expect(JSON.stringify(r)).not.toContain(CANARY);
  });
  it("connects with a fresh step-up, drops the snapshot cache, and never returns the token", async () => {
    const a = setup();
    const r = await a.actions.connect("PKG", CANARY, false);
    expect(r).toEqual({ ok: true, code: "connected", message: MONDAY_ACTION_TEXT.connected, userName: "Synthetic User", accountSlug: "acme" });
    expect(JSON.stringify(r)).not.toContain(CANARY);
    expect(a.log.invalidated).toEqual(["PKG"]);
    expect(a.log.stepUps).toBe(1);
    expect(await a.actions.connect("PKG", CANARY, true)).toMatchObject({ ok: true, code: "replaced" });
  });
  it("a failed check answers a fixed sentence, stores nothing and leaves the cache alone; Monday's own text never comes back", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = `quoted ${CANARY}`;
    for (const [e, code] of [
      [info("reconnect_required", secret), "rejected"],
      [info("forbidden", secret), "rejected"],
      [info("transient", secret), "unavailable"],
      [info("rate_limited", secret), "unavailable"],
      [info("provider_error", secret), "unavailable"],
      [info("invalid_input", secret), "invalid"],
      [info("invalid_input", MONDAY_ACTION_TEXT.already_connected), "already_connected"],
      [info("forbidden", "This token belongs to a different Monday user"), "other_user"],
      [new Error(secret), "unavailable"],
    ] as const) {
      const a = setup({ connect: async () => Promise.reject(e) });
      const r = await a.actions.connect("PKG", CANARY, false);
      expect(r).toEqual({ ok: false, code, message: MONDAY_ACTION_TEXT[code] });
      expect(JSON.stringify(r)).not.toContain("CANARY");
      expect(a.log.invalidated).toEqual([]);
    }
    for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain("CANARY");
    spy.mockRestore();
  });
  it("a non-string token is refused as invalid", async () => {
    expect(await setup().actions.connect("PKG", 12345, false)).toMatchObject({ ok: false, code: "invalid" });
  });
  it("Check now runs `me` without asking for a step-up; Disconnect is local, drops the cache and needs a connection id of this company", async () => {
    const a = setup({ stepUp: false });
    expect(await a.actions.check("PKG")).toMatchObject({ ok: true, code: "checked", userName: "Synthetic User" });
    expect(a.log.stepUps).toBe(0);
    expect(await a.actions.disconnect("PKG", "not-a-uuid")).toMatchObject({ ok: false, code: "not_connected" });
    expect(await a.actions.disconnect("PKG", CONN)).toMatchObject({ ok: true, code: "disconnected" });
    expect(a.log.disconnected).toEqual([CONN]);
    expect(a.log.invalidated).toEqual(["PKG"]);
  });
  it("Check now is refused with a fixed sentence when the company checked less than 30 seconds ago, or is on the daily hold; nothing is asked of Monday", async () => {
    const a = setup({ takeCheck: () => false });
    expect(await a.actions.check("PKG")).toMatchObject({ ok: false, code: "too_soon", message: MONDAY_ACTION_TEXT.too_soon });
    const b = setup({ dailyHeld: true, takeCheck: () => true });
    expect(await b.actions.check("PKG")).toMatchObject({ ok: false, code: "daily_limit" });
    expect(a.log.who + b.log.who).toBe(0);
  });
  it("the connect refusals are told apart by kind and the connector's fixed messages, never by Monday's text", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cases: [unknown, string][] = [
      [info("invalid_input", "Monday is already connected for this company"), "already_connected"],
      [info("invalid_input", "The Monday token does not look right"), "invalid"],
      [info("forbidden", "This token belongs to a different Monday user"), "other_user"],
      [info("connection_unavailable", "This company has no Monday settings"), "not_set_up"],
      [info("not_found"), "not_connected"],
      [new Error("This token belongs to a different Monday user"), "unavailable"],
    ];
    for (const [e, code] of cases) expect(await setup({ connect: async () => Promise.reject(e) }).actions.connect("PKG", CANARY, false)).toMatchObject({ ok: false, code });
    spy.mockRestore();
  });
  it("Check now of a token Monday refuses says so in a fixed sentence", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const a = setup({ who: async () => Promise.reject(info("reconnect_required")) });
    expect(await a.actions.check("PKG")).toMatchObject({ ok: false, code: "rejected" });
    spy.mockRestore();
  });
});

describe("the Monday row", () => {
  const rowOf = (status: string) => [{ id: CONN, status, last_sync_at: null }];
  const view = (over: NonNullable<Parameters<typeof setup>[0]>, now?: () => number) => {
    const s = setup(over);
    return { s, run: () => mondaySectionFor("PKG", { guards: { requireRole: async () => (over.role === false ? Promise.reject(new AuthError("forbidden")) : ({ client: s.client, session: { userId: ME } }) as never), requireStepUp: async (n) => (over.stepUp === false ? Promise.reject(new AuthError("step_up_required")) : (expect(n).toBe(120), {} as never)) }, gate: async () => ({ limited: false, newsShown: true, visible: () => over.visible !== false }), settings: async () => (over.settings === undefined ? { enabled: true } : over.settings), whoAmI: s.deps.whoAmI, ...(now ? { now } : {}) }) };
  };
  it("is not drawn for a role that cannot manage it, a hidden module, a company with no Monday settings or settings switched off", async () => {
    expect(await view({ role: false }, undefined).run()).toBeNull();
    expect(await view({ visible: false }).run()).toBeNull();
    expect(await view({ settings: null }).run()).toBeNull();
    expect(await view({ settings: { enabled: false } }).run()).toBeNull();
  });
  it("shows not connected, with the step-up state", async () => {
    forgetMondayWho("PKG");
    expect(await view({ rows: [], stepUp: false }).run()).toMatchObject({ state: "not_connected", connectionId: null, stepUpFresh: false });
    expect(await view({ rows: [] }).run()).toMatchObject({ state: "not_connected", stepUpFresh: true });
  });
  it("shows the Monday user and the account slug for a connected row, and asks Monday once per ten minutes", async () => {
    forgetMondayWho("PKG");
    let t = 1_000_000;
    const v = view({ rows: rowOf("active") }, () => t);
    expect(await v.run()).toMatchObject({ state: "connected", userName: "Synthetic User", accountSlug: "acme", connectionId: CONN });
    t += 60_000;
    await v.run();
    expect(v.s.log.who).toBe(1);
    t += 11 * 60_000;
    await v.run();
    expect(v.s.log.who).toBe(2);
  });
  it("a row that needs a new token is shown without asking Monday", async () => {
    forgetMondayWho("PKG");
    const v = view({ rows: rowOf("reconnect_required") });
    expect(await v.run()).toMatchObject({ state: "reconnect_required", userName: null });
    expect(v.s.log.who).toBe(0);
  });
  it("a failed `me` is not asked again for a minute (S-L2)", async () => {
    forgetMondayWho("PKG");
    let t = 1_000_000;
    const v = view({ rows: rowOf("active"), who: async () => Promise.reject(new Error("x")) }, () => t);
    await v.run();
    t += 30_000;
    await v.run();
    expect(v.s.log.who).toBe(0);
    let n = 0;
    const w = view({ rows: rowOf("active"), who: async () => (n += 1, Promise.reject(new Error("x"))) }, () => t);
    forgetMondayWho("PKG");
    await w.run();
    t += 30_000;
    await w.run();
    expect(n).toBe(1);
    t += 40_000;
    await w.run();
    expect(n).toBe(2);
  });
  it("a name that cannot be read still shows the row as connected", async () => {
    forgetMondayWho("PKG");
    const v = view({ rows: rowOf("active"), who: async () => Promise.reject(new Error("x")) });
    expect(await v.run()).toMatchObject({ state: "connected", userName: null });
  });
});
