// T-394: the loaders of the two Settings cards (docs/specs/signal.md 9.3): who sees what, the person's OWN connections only, health counts for administrators only, failing closed.
import { describe, expect, it } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { forgetBridgeCheck, rememberBridgeCheck, signalBridgeFor, yourSignalFor, type SignalSettingsLite } from "./signal-connection";

const ME = "00000000-0000-4000-8000-0000000000a1";
const SETTINGS: SignalSettingsLite = { enabled: true, linkRoles: ["owner", "viewer"], maxAccounts: 1, bridgeId: "alpha-bridge", bridgeUrl: "https://bridge.example.test", features: ["messages"] };
const READING = { reachable: true, checkedAt: "2026-12-09T15:00:00.000Z", programVersion: "1.0.0", programAgeDays: 10, programState: "ok" as const, programCheckOk: true, instanceOk: true, queuePending: 0, droppedTotal: 0, errorCode: null };

type Rows = { rows?: unknown[]; error?: boolean; health?: unknown[] };
function fakeClient(r: Rows = {}) {
  const seen: { filters: [string, unknown][]; rpc: string[] } = { filters: [], rpc: [] };
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  for (const m of ["select", "not", "order", "limit"]) builder[m] = chain;
  builder.eq = (k: string, v: unknown) => (seen.filters.push([k, v]), builder);
  builder.maybeSingle = async () => ({ data: null });
  builder.then = (ok: (v: unknown) => unknown) => ok({ data: r.error ? null : (r.rows ?? []), error: r.error ? { code: "x" } : null });
  const client = {
    schema: () => ({ from: () => builder, rpc: async (name: string) => (seen.rpc.push(name), { data: r.health ?? [], error: null }) }),
  };
  return { client, seen };
}
function guards(roles: string[], opts: { step?: boolean; member?: boolean; client: unknown }) {
  const ctx = { session: { userId: ME }, client: opts.client };
  return {
    requireLane: async () => {
      if (opts.member === false) throw new AuthError("forbidden");
      return ctx;
    },
    requireRole: async (_l: string, wanted: readonly string[]) => {
      if (opts.member === false || !roles.some((r) => wanted.includes(r))) throw new AuthError("forbidden");
      return ctx;
    },
    requireStepUp: async () => {
      if (opts.step === false) throw new AuthError("step_up_required");
      return ctx.session;
    },
  } as never;
}

describe("signalBridgeFor", () => {
  const status = async () => ({ hasSecrets: true, createdAt: "2026-12-01T10:00:00.000Z", previousValidUntil: null });
  it("is for owner and technical administrator only; a viewer or another company's member gets no card", async () => {
    const { client } = fakeClient();
    for (const [roles, member] of [[["viewer"], true], [["owner"], false]] as const) {
      expect(await signalBridgeFor("AA", { guards: guards([...roles], { client, member }), settings: async () => SETTINGS, status })).toBeNull();
    }
    const v = await signalBridgeFor("AA", { guards: guards(["admin_technical"], { client }), settings: async () => SETTINGS, status });
    expect(v?.phase).toBe("secrets_created");
    expect(v?.variables).toEqual({ to: "SIGNAL_LANE_AA_TO_BRIDGE", from: "SIGNAL_LANE_AA_FROM_BRIDGE", lanes: "SIGNAL_LANES" });
  });
  it("no signal section, or an unreadable one, is no card (fail closed); paused is not_set_up", async () => {
    const { client } = fakeClient();
    const g = guards(["owner"], { client });
    expect(await signalBridgeFor("AA", { guards: g, settings: async () => null, status })).toBeNull();
    expect(await signalBridgeFor("AA", { guards: g, settings: async () => Promise.reject(new Error("db")), status })).toBeNull();
    expect((await signalBridgeFor("AA", { guards: g, settings: async () => ({ ...SETTINGS, enabled: false }), status }))?.phase).toBe("not_set_up");
  });
  it("carries the status, never a value, and the last check for ten minutes", async () => {
    const { client } = fakeClient();
    const g = guards(["owner"], { client });
    let t = Date.parse("2026-12-09T15:00:00Z");
    const deps = { guards: g, settings: async () => SETTINGS, status, now: () => t };
    rememberBridgeCheck("AA", READING, t);
    expect((await signalBridgeFor("AA", deps))?.reading).toEqual(READING);
    t += 11 * 60_000;
    expect((await signalBridgeFor("AA", deps))?.reading).toBeNull();
    rememberBridgeCheck("AA", READING, t);
    forgetBridgeCheck("AA");
    expect((await signalBridgeFor("AA", deps))?.reading).toBeNull();
    expect(JSON.stringify(await signalBridgeFor("AA", deps))).not.toMatch(/secret_value|CANARY/);
  });
  it("a status that cannot be read says unavailable, not 'created'", async () => {
    const { client } = fakeClient();
    const v = await signalBridgeFor("AA", { guards: guards(["owner"], { client, step: false }), settings: async () => SETTINGS, status: async () => Promise.reject(new Error("db")) });
    expect(v).toMatchObject({ phase: "no_secrets", unavailable: true, stepUpFresh: false });
  });
});

describe("yourSignalFor", () => {
  const row = { id: "c1", status: "active", signal_number_hint: "42", created_at: "2026-12-05T10:00:00.000Z" };
  it("reads the person's own connections of this company only (filters on company and owner), and shows the two-digit hint", async () => {
    const { client, seen } = fakeClient({ rows: [row, { ...row, id: "c2", status: "reconnect_required", signal_number_hint: "123456" }] });
    const v = await yourSignalFor("AA", { guards: guards(["viewer"], { client }), settings: async () => SETTINGS });
    expect(seen.filters).toContainEqual(["lane_id", "AA"]);
    expect(seen.filters).toContainEqual(["owner_user_id", ME]);
    expect(v?.mine.map((m) => [m.state, m.numberHint])).toEqual([["linked", "42"], ["unlinked_from_phone", null]]);
    expect(v?.atLimit).toBe(true);
    expect(v?.health).toBeNull();
    expect(seen.rpc).toEqual([]);
  });
  it("an administrator who may not link sees health counts only, no row, no hint", async () => {
    const { client, seen } = fakeClient({ rows: [], health: [{ status: "active" }, { status: "degraded" }, { status: "pending" }, { status: "disconnected" }] });
    const v = await yourSignalFor("AA", { guards: guards(["admin_technical"], { client }), settings: async () => SETTINGS });
    expect(v).toMatchObject({ mayLink: false, mine: [], health: { total: 2, needAttention: 1 } });
    expect(seen.rpc).toEqual(["signal_connections_health"]);
  });
  it("a role that may not link and is no administrator gets no card; a non-member gets none", async () => {
    const { client } = fakeClient();
    expect(await yourSignalFor("AA", { guards: guards(["admin_finance"], { client }), settings: async () => SETTINGS })).toBeNull();
    expect(await yourSignalFor("AA", { guards: guards(["owner"], { client, member: false }), settings: async () => SETTINGS })).toBeNull();
  });
  it("a read that fails says unavailable and offers no linking; paused is carried", async () => {
    const bad = fakeClient({ error: true });
    expect((await yourSignalFor("AA", { guards: guards(["owner"], { client: bad.client }), settings: async () => SETTINGS }))?.unavailable).toBe(true);
    const ok = fakeClient();
    expect((await yourSignalFor("AA", { guards: guards(["owner"], { client: ok.client }), settings: async () => ({ ...SETTINGS, enabled: false }) }))?.paused).toBe(true);
  });
  it("step-up freshness is carried for people who may link", async () => {
    const { client } = fakeClient();
    expect((await yourSignalFor("AA", { guards: guards(["owner"], { client, step: false }), settings: async () => SETTINGS }))?.stepUpFresh).toBe(false);
    expect((await yourSignalFor("AA", { guards: guards(["owner"], { client }), settings: async () => SETTINGS }))?.stepUpFresh).toBe(true);
  });
});
