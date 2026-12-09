// T-170 (security suite): listed in scripts/security-suite.json.
// The Signal bridge secrets and the small stores (T-394): what is asked of the database, what is refused, and that a secret is shown once (create) and never read back as a value (status).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isConnectorError } from "../contract/errors";
import { REDACTED } from "../log/index";
import { createSignalHealthStore } from "./health-store";
import { createSignalLinkStore } from "./link-store";
import { createSignalSecretStore, createSignalSecrets, removeSignalSecrets, signalSecretsStatus } from "./secrets";
import { createSignalSettingsReader } from "./settings";
import { programAgeDays, programState, signalVariableNames } from "./pure";

type Call = { fn: string; args: Record<string, unknown> };
function fakeDb(answer: (call: Call) => { data?: unknown; error?: { code?: string } | null }) {
  const calls: Call[] = [];
  const core = { rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); const r = answer({ fn, args }); return Promise.resolve({ data: r.data ?? null, error: r.error ?? null }); } };
  return { calls, db: { schema: () => core } as never };
}
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(isConnectorError(e)).toBe(true);
    return (e as { info: { kind: string; message: string } }).info;
  }
  throw new Error("expected a failure");
};
const A43 = "A".repeat(43);
const B43 = "B".repeat(43);

describe("reading the secrets (the lane's job client, service role)", () => {
  it("asks core.signal_bridge_secrets_read for the company and returns SecretValues that print as redacted", async () => {
    const { calls, db } = fakeDb(() => ({ data: [{ direction: "to", generation: "current", secret: A43 }, { direction: "from", generation: "current", secret: B43 }] }));
    const store = createSignalSecretStore(async () => db);
    const s = await store.read("AA");
    expect(calls).toEqual([{ fn: "signal_bridge_secrets_read", args: { p_lane: "AA" } }]);
    expect(s?.previous).toBeNull();
    expect(String(s?.current.to)).toBe(REDACTED);
    expect(JSON.stringify(s)).not.toContain(A43);
    expect(s?.current.to.reveal()).toBe(A43);
  });
  it("the previous pair comes back while the database gives it", async () => {
    const { db } = fakeDb(() => ({ data: [{ direction: "to", generation: "current", secret: A43 }, { direction: "from", generation: "current", secret: B43 }, { direction: "to", generation: "previous", secret: "C".repeat(43) }, { direction: "from", generation: "previous", secret: "D".repeat(43) }] }));
    const s = await createSignalSecretStore(async () => db).read("AA");
    expect(s?.previous?.to.reveal()).toBe("C".repeat(43));
  });
  it("no rows = no secrets; a half pair or a malformed row is refused; a database error is a fixed text", async () => {
    expect(await createSignalSecretStore(async () => fakeDb(() => ({ data: [] })).db).read("AA")).toBeNull();
    expect(await createSignalSecretStore(async () => fakeDb(() => ({ data: [{ direction: "to", generation: "current", secret: A43 }] })).db).read("AA")).toBeNull();
    expect((await fails(createSignalSecretStore(async () => fakeDb(() => ({ data: [{ direction: "to", generation: "current", secret: "short" }] })).db).read("AA"))).kind).toBe("provider_error");
    const e = await fails(createSignalSecretStore(async () => fakeDb(() => ({ error: { code: "XX000" } })).db).read("AA"));
    expect(e.kind).toBe("transient");
    expect(JSON.stringify(e)).not.toContain("XX000");
  });
  it("a lane that is not a company code is refused before any call", async () => {
    let called = false;
    const store = createSignalSecretStore(async () => {
      called = true;
      return fakeDb(() => ({})).db;
    });
    await fails(store.read("pkg" as never));
    expect(called).toBe(false);
  });
  it("forgetPrevious asks for the company only", async () => {
    const { calls, db } = fakeDb(() => ({ data: 2 }));
    expect(await createSignalSecretStore(async () => db).forgetPrevious("AA")).toBe(2);
    expect(calls).toEqual([{ fn: "signal_bridge_secrets_forget_previous", args: { p_lane: "AA" } }]);
  });
});

describe("create, remove and status (the signed-in person's own client)", () => {
  it("Create makes two different 43-character secrets, stores them with the bridge id and returns them once", async () => {
    const { calls, db } = fakeDb(() => ({}));
    const v = await createSignalSecrets(db, "AA", "bridge-1");
    expect(v.to).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(v.from).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(v.to).not.toBe(v.from);
    expect(calls).toEqual([{ fn: "signal_bridge_secret_store", args: { p_lane: "AA", p_bridge_id: "bridge-1", p_to: v.to, p_from: v.from } }]);
    const again = await createSignalSecrets(db, "AA", "bridge-1");
    expect(again.to).not.toBe(v.to);
  });
  it("a refusal of the database is a fixed kind and carries no secret", async () => {
    const { calls, db } = fakeDb(() => ({ error: { code: "42501" } }));
    const e = await fails(createSignalSecrets(db, "AA", "bridge-1"));
    expect(e.kind).toBe("forbidden");
    expect(JSON.stringify(e)).not.toContain(String((calls[0]?.args as { p_to: string }).p_to));
    expect((await fails(createSignalSecrets(fakeDb(() => ({ error: { code: "22023" } })).db, "AA", "bridge-9"))).kind).toBe("invalid_input");
    expect((await fails(createSignalSecrets(fakeDb(() => ({ error: { code: "XX000" } })).db, "AA", "bridge-1"))).kind).toBe("transient");
  });
  it("Remove returns how many secrets went; status never has a value, only whether and when", async () => {
    expect(await removeSignalSecrets(fakeDb(() => ({ data: 4 })).db, "AA")).toBe(4);
    const { calls, db } = fakeDb(() => ({ data: [{ has_secrets: true, created_at: "2026-12-09T15:00:00Z", previous_valid_until: null, bridge_id: "bridge-1" }] }));
    expect(await signalSecretsStatus(db, "AA")).toEqual({ hasSecrets: true, createdAt: "2026-12-09T15:00:00Z", previousValidUntil: null, bridgeId: "bridge-1" });
    expect(calls[0]).toEqual({ fn: "signal_bridge_secrets_status", args: { p_lane: "AA" } });
    expect((await fails(signalSecretsStatus(fakeDb(() => ({ data: [{ has_secrets: true, secret: A43 }] })).db, "AA"))).kind).toBe("provider_error");
  });
});

describe("only this folder reads the bridge secrets", () => {
  const root = join(__dirname, "..", "..", "..", "..");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      if (n === "node_modules" || n === ".next" || n === ".next-canary" || n === "dist") return [];
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mjs)$/.test(n) ? [p] : [];
    });
  it("`signal_bridge_secrets_read` is named in no file outside packages/connectors/src/signal (tests and SQL aside)", () => {
    const hits = [...walk(join(root, "packages")), ...walk(join(root, "apps")), ...walk(join(root, "services"))].filter((f) => !f.endsWith(".test.ts") && !f.endsWith(".test.tsx") && readFileSync(f, "utf8").includes("signal_bridge_secrets_read") && !f.includes("types.ts"));
    expect(hits.map((f) => f.replace(root, ""))).toEqual(["/packages/connectors/src/signal/secrets.ts"]);
  });
  it("`.reveal()` of a bridge secret appears only in the signed call (to_bridge, signing: the read client and the T-397 writer both sign through it) and the inbound webhook (from_bridge, checking; T-395)", () => {
    const hits = walk(join(root, "packages", "connectors", "src", "signal")).filter((f) => !f.endsWith(".test.ts") && readFileSync(f, "utf8").includes(".reveal()"));
    expect(hits.map((f) => f.split("/").pop()).sort()).toEqual(["signed-call.ts", "webhook.ts"]);
  });
});

describe("the small stores", () => {
  it("settings: one read, the signal section parsed by the strict schema; a malformed section fails closed; a lane without one is null", async () => {
    const reader = (config: unknown) => createSignalSettingsReader(async () => ({ schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: config === undefined ? null : { version: 3, config }, error: null }) }) }) }) }) }) as never);
    expect(await reader({}).read("AA")).toEqual({ version: 3, signal: null });
    expect((await reader({ signal: { enabled: true, bridge: { id: "bridge-1", url: "https://bridge.example.test" } } }).read("AA")).signal).toMatchObject({ enabled: true, features: ["read"], max_accounts_per_person: 1, link_roles: ["owner"] });
    expect((await fails(reader({ signal: { enabled: true, bridge: { id: "bridge-1", url: "http://bridge.example.test/x" } } }).read("AA"))).kind).toBe("provider_error");
    expect((await fails(reader({ signal: { enabled: true, bridge: { id: "bridge-1", url: "https://bridge.example.test" }, extra: 1 } }).read("AA"))).kind).toBe("provider_error");
    expect((await fails(reader({}).read("aa" as never))).kind).toBe("invalid_input");
  });
  it("health record: the fixed arguments of core.signal_bridge_health_put: numbers and a code only", async () => {
    const { calls, db } = fakeDb(() => ({}));
    await createSignalHealthStore(async () => db).put("AA", { reachable: true, programVersion: "1.2.3", programReleasedOn: "2026-11-01", queuePending: 2, droppedTotal: 0, errorCode: null });
    expect(calls).toEqual([{ fn: "signal_bridge_health_put", args: { p_lane: "AA", p_reachable: true, p_program_version: "1.2.3", p_program_released_on: "2026-11-01", p_queue_pending: 2, p_dropped_total: 0, p_last_error_code: null } }]);
  });
  it("link store: an id that is not a uuid or a lane that is not a code is refused before the database", async () => {
    let called = false;
    const store = createSignalLinkStore(async () => {
      called = true;
      return fakeDb(() => ({})).db;
    });
    await fails(store.deletePending("AA", "not-a-uuid", "00000000-0000-4000-8000-0000000000a1"));
    await fails(store.countUsable("aa" as never, "00000000-0000-4000-8000-0000000000a1"));
    expect(called).toBe(false);
  });
});

describe("pure helpers", () => {
  it("the variable names are built from the company code, nothing else", () => {
    expect(signalVariableNames("AA")).toEqual({ to: "SIGNAL_LANE_AA_TO_BRIDGE", from: "SIGNAL_LANE_AA_FROM_BRIDGE", lanes: "SIGNAL_LANES" });
    expect(() => signalVariableNames("a b")).toThrow();
    expect(() => signalVariableNames("")).toThrow();
  });
  it("the program age: days from the release date, thresholds 75 and 90, a malformed date is too old", () => {
    const now = Date.UTC(2026, 11, 9, 12);
    expect(programAgeDays("2026-12-09", now)).toBe(0);
    expect(programAgeDays("2026-09-25", now)).toBe(75);
    expect([74, 75, 90, 91].map((d) => programState(d))).toEqual(["ok", "warn", "warn", "too_old"]);
    expect(programState(programAgeDays("garbage", now))).toBe("too_old");
  });
});
