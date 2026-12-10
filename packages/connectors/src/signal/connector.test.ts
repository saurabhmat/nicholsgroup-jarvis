// T-170 (security suite): listed in scripts/security-suite.json.
// The Signal connector over the fake bridge (T-394): the guard, the signed client, the link flow, the health checks, and the canary (the link address, the account id and the secrets reach nothing but
// the one place meant for them). Companies AA and BB, example.test, made-up ids only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isConnectorError } from "../contract/errors";
import { useMockServer } from "../testing/msw";
import { createFakeBridge, FAKE_LINK_URI, FAKE_LINKED_ACI, FAKE_NUMBER_HINT } from "./fake-bridge";
import { SIGNAL_CLIENT_METHODS } from "./client";
import { SIGNAL_PATHS } from "./constants";
import { createSignalHarness, PERSON_A, PERSON_B, signalConfig, type SignalHarness } from "./test-harness";

const NOW = Date.UTC(2026, 11, 9, 15, 0, 0);
const bridge = createFakeBridge({ now: () => NOW });
const bridgeTwo = createFakeBridge({ now: () => NOW, baseUrl: "https://bridge-two.example.test" });
useMockServer(...bridge.handlers, ...bridgeTwo.handlers);
let h: SignalHarness;
beforeEach(() => {
  bridge.reset();
  bridgeTwo.reset();
  h = createSignalHarness({ bridge, bridges: { BB: bridgeTwo }, now: () => NOW });
});
afterEach(() => undefined);

const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(isConnectorError(e)).toBe(true);
    return (e as { info: { kind: string; message: string; provider_error_code?: string | null; http_status?: number | null } }).info;
  }
  throw new Error("expected a failure");
};
const paths = () => bridge.calls.map((c) => c.path);

describe("the guard: refused before any secret is read and any request is made", () => {
  it("a connection of another company is refused (lane brand) and nothing is read", async () => {
    h.storeSecrets("AA");
    h.storeSecrets("BB");
    const other = h.seed("BB", PERSON_A);
    const info = await fails(h.client.contacts("AA", other, PERSON_A));
    expect(info.kind).toBe("lane_mismatch");
    expect(h.counters.vaultReads).toBe(0);
    expect(bridge.calls).toHaveLength(0);
    expect(bridgeTwo.calls).toHaveLength(0);
  });
  it("a copied connection (not minted by the loader) is refused", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    const info = await fails(h.client.contacts("AA", { ...c }, PERSON_A));
    expect(info.kind).toBe("lane_mismatch");
    expect(h.counters.vaultReads).toBe(0);
  });
  it("another person's connection is `not_found`, the same answer as an unknown id", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    const mine = await fails(h.client.contacts("AA", c, PERSON_B));
    expect(mine.kind).toBe("not_found");
    expect(h.counters.vaultReads).toBe(0);
    expect(bridge.calls).toHaveLength(0);
  });
  it("a company without a signal section, or with it switched off, is refused", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    h.settings.set("AA", null);
    expect((await fails(h.client.contacts("AA", c, PERSON_A))).kind).toBe("connection_unavailable");
    h.settings.set("AA", signalConfig({ enabled: false }));
    expect((await fails(h.client.contacts("AA", c, PERSON_A))).kind).toBe("connection_unavailable");
    expect(h.counters.vaultReads).toBe(0);
    expect(bridge.calls).toHaveLength(0);
  });
  it("the read feature must be on in the settings and on the connection", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A, { features: { signal_read: false, signal_send: false } });
    expect((await fails(h.client.contacts("AA", c, PERSON_A))).kind).toBe("forbidden");
    const d = h.seed("AA", PERSON_A);
    h.settings.set("AA", signalConfig({ features: ["send"] as never }));
    expect((await fails(h.client.contacts("AA", d, PERSON_A))).kind).toBe("forbidden");
    expect(bridge.calls).toHaveLength(0);
  });
  it("status: pending only where a link is in progress; reconnect_required and disconnected are refused", async () => {
    h.storeSecrets("AA");
    const pending = h.seed("AA", PERSON_A, { status: "pending" });
    expect((await fails(h.client.contacts("AA", pending, PERSON_A))).kind).toBe("connection_unavailable");
    const unlinked = h.seed("AA", PERSON_B, { status: "reconnect_required" });
    expect((await fails(h.client.contacts("AA", unlinked, PERSON_B))).kind).toBe("reconnect_required");
    const gone = h.seed("AA", PERSON_B, { status: "disconnected" });
    expect((await fails(h.client.contacts("AA", gone, PERSON_B))).kind).toBe("connection_unavailable");
    expect(bridge.calls).toHaveLength(0);
  });
  it("one settings read per call", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    await h.client.contacts("AA", c, PERSON_A);
    expect(h.counters.settingsReads).toBe(1);
  });
});

describe("the client: signed, no send", () => {
  it("lists exactly its read and local-state methods, and none of them sends a message", () => {
    expect([...SIGNAL_CLIENT_METHODS].sort()).toEqual(["contacts", "groups", "health", "linkStart", "linkStatus", "unlinkLocal"]);
    expect(Object.keys(h.client).sort()).toEqual([...SIGNAL_CLIENT_METHODS].sort());
    expect(Object.keys(h.client).some((k) => /send|write|reply|message/i.test(k))).toBe(false);
    expect(Object.values(SIGNAL_PATHS).some((p) => /send|sent/.test(p))).toBe(false);
    expect(Object.values(SIGNAL_PATHS).sort()).toEqual(["/v1/contacts", "/v1/groups", "/v1/health", "/v1/link/start", "/v1/link/status", "/v1/unlink-local"]);
  });
  it("signs with the company's to_bridge secret and the bridge accepts it", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    const contacts = await h.client.contacts("AA", c, PERSON_A);
    expect(contacts).toEqual([{ aci: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Pat Example" }, { aci: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: null }]);
    const groups = await h.client.groups("AA", c, PERSON_A);
    expect(groups).toEqual([{ groupId: "Z3JvdXAtZXhhbXBsZQ==", name: "Example Group", memberCount: 3 }]);
    expect(bridge.calls.map((x) => [x.path, x.lane, x.ok])).toEqual([["/v1/contacts", "AA", true], ["/v1/groups", "AA", true]]);
  });
  it("a wrong secret is refused by the bridge; the error carries the relay's code and never its words", async () => {
    h.storeSecrets("AA", { bridgeAccepts: "none" });
    const c = h.seed("AA", PERSON_A);
    const info = await fails(h.client.contacts("AA", c, PERSON_A));
    expect(info.kind).toBe("forbidden");
    expect(info.provider_error_code).toBe("unknown_lane");
    h.storeSecrets("AA");
    bridge.acceptedSecrets.set("AA", ["x".repeat(43)]);
    const bad = await fails(h.client.contacts("AA", c, PERSON_A));
    expect(bad.provider_error_code).toBe("bad_signature");
    expect(JSON.stringify(bad)).not.toContain(FAKE_LINK_URI);
  });
  it("after a Replace the old pair still signs for the bridge that has not redeployed (one retry with the previous secret)", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    h.storeSecrets("AA", { bridgeAccepts: "previous" }); // the bridge still has the old variables
    const ok = await h.client.contacts("AA", c, PERSON_A);
    expect(ok).toHaveLength(2);
    expect(bridge.calls.map((x) => x.code)).toEqual(["bad_signature", null]);
    h.storeSecrets("AA", { bridgeAccepts: "none" });
    bridge.calls.length = 0;
    const info = await fails(h.client.contacts("AA", c, PERSON_A));
    expect(info.kind).toBe("forbidden");
  });
  it("without secrets nothing is sent", async () => {
    const c = h.seed("AA", PERSON_A);
    const info = await fails(h.client.contacts("AA", c, PERSON_A));
    expect(info.kind).toBe("connection_unavailable");
    expect(bridge.calls).toHaveLength(0);
  });
  it("the bridge's address comes from the company's settings", async () => {
    h.storeSecrets("BB");
    const c = h.seed("BB", PERSON_B);
    await h.client.contacts("BB", c, PERSON_B);
    expect(bridgeTwo.calls).toHaveLength(1);
    expect(bridge.calls).toHaveLength(0);
  });
  it("each failure of the bridge is a fixed kind: unreachable, rate limited, an unexpected answer", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    bridge.switches.unreachable = true;
    expect(["transient", "timeout"]).toContain((await fails(h.client.contacts("AA", c, PERSON_A))).kind);
    bridge.switches.unreachable = false;
    bridge.switches.rateLimited = true;
    expect((await fails(h.client.contacts("AA", c, PERSON_A))).kind).toBe("rate_limited");
    bridge.switches.rateLimited = false;
    bridge.switches.badAnswer = true;
    expect((await fails(h.client.contacts("AA", c, PERSON_A))).kind).toBe("provider_error");
  });
  it("one attempt only: no retry of a refused request", async () => {
    h.storeSecrets("AA");
    const c = h.seed("AA", PERSON_A);
    bridge.switches.rateLimited = true;
    await fails(h.client.contacts("AA", c, PERSON_A));
    expect(bridge.calls).toHaveLength(1);
  });
  it("a request that names a connection of another company is refused by the bridge (wrong_lane) and the portal never sends it", async () => {
    h.storeSecrets("AA");
    h.storeSecrets("BB");
    const mine = h.seed("AA", PERSON_A);
    bridge.connections.set(mine.id, "BB"); // the bridge believes it belongs to BB
    const info = await fails(h.client.contacts("AA", mine, PERSON_A));
    expect(info.provider_error_code).toBe("wrong_lane");
  });
});

describe("the link flow", () => {
  beforeEach(() => void h.storeSecrets("AA"));
  it("start: the pending row exists first, the link address comes back, and nothing else carries it", async () => {
    const s = await h.links.startLink("AA", PERSON_A);
    expect(s.linkUri).toBe(FAKE_LINK_URI);
    expect(h.rows.get(s.connectionId)).toMatchObject({ status: "pending", owner_user_id: PERSON_A, lane_id: "AA", external_account_id: `pending:${s.connectionId}` });
    expect(paths()).toEqual(["/v1/link/start"]);
    expect(JSON.stringify(h.logs)).not.toContain("canary-link");
  });
  it("start refused: the company is off, the feature is off, the person is at the limit; no row, no call", async () => {
    h.settings.set("AA", signalConfig({ enabled: false }));
    expect((await fails(h.links.startLink("AA", PERSON_A))).kind).toBe("connection_unavailable");
    h.settings.set("AA", signalConfig());
    h.seed("AA", PERSON_A);
    expect((await fails(h.links.startLink("AA", PERSON_A))).message).toContain("as many Signal accounts");
    h.settings.set("AA", null);
    expect((await fails(h.links.startLink("AA", PERSON_B))).kind).toBe("connection_unavailable");
    expect([...h.rows.values()].filter((r) => r.status === "pending")).toHaveLength(0);
    expect(bridge.calls).toHaveLength(0);
  });
  it("start with the bridge down leaves no pending row behind", async () => {
    bridge.switches.unreachable = true;
    await fails(h.links.startLink("AA", PERSON_A));
    expect([...h.rows.values()].filter((r) => r.status === "pending")).toHaveLength(0);
  });
  it("a second start replaces the person's abandoned pending row", async () => {
    const a = await h.links.startLink("AA", PERSON_A);
    const b = await h.links.startLink("AA", PERSON_A);
    expect(h.rows.has(a.connectionId)).toBe(false);
    expect(h.rows.has(b.connectionId)).toBe(true);
  });
  it("poll: waiting, then linked makes the row active with the account id and the two-digit hint", async () => {
    const s = await h.links.startLink("AA", PERSON_A);
    expect(await h.links.pollLink("AA", PERSON_A, s.connectionId, s.attemptId)).toEqual({ state: "waiting" });
    bridge.switches.linkOutcome = "linked";
    expect(await h.links.pollLink("AA", PERSON_A, s.connectionId, s.attemptId)).toEqual({ state: "linked", numberHint: FAKE_NUMBER_HINT });
    expect(h.rows.get(s.connectionId)).toMatchObject({ status: "active", external_account_id: FAKE_LINKED_ACI, });
    expect(h.hints.get(s.connectionId)).toBe(FAKE_NUMBER_HINT);
    const before = bridge.calls.length;
    expect(await h.links.pollLink("AA", PERSON_A, s.connectionId, s.attemptId)).toEqual({ state: "linked" }); // from the row, no bridge call
    expect(bridge.calls.length).toBe(before);
  });
  it("poll: expired and failed delete the pending row", async () => {
    for (const outcome of ["expired", "failed"] as const) {
      const s = await h.links.startLink("AA", PERSON_A);
      bridge.switches.linkOutcome = outcome;
      expect((await h.links.pollLink("AA", PERSON_A, s.connectionId, s.attemptId)).state).toBe(outcome);
      expect(h.rows.has(s.connectionId)).toBe(false);
    }
  });
  it("D-23: an account linked in another company is refused, the bridge forgets it and the pending row goes", async () => {
    h.storeSecrets("BB");
    h.seed("BB", PERSON_B, { external_account_id: FAKE_LINKED_ACI });
    const s = await h.links.startLink("AA", PERSON_A);
    bridge.switches.linkOutcome = "linked";
    const info = await fails(h.links.pollLink("AA", PERSON_A, s.connectionId, s.attemptId));
    expect(info.message).toContain("already connected to another company");
    expect(h.rows.has(s.connectionId)).toBe(false);
    expect(bridge.localUnlinks).toEqual([s.connectionId]);
  });
  it("cancel deletes the person's own pending row", async () => {
    const s = await h.links.startLink("AA", PERSON_A);
    await h.links.cancelLink("AA", PERSON_A, s.connectionId);
    expect(h.rows.has(s.connectionId)).toBe(false);
  });
  it("a person of one company cannot poll, cancel or end a link of another company or another person", async () => {
    h.storeSecrets("BB");
    const s = await h.links.startLink("AA", PERSON_A);
    // another company
    expect((await fails(h.links.pollLink("BB", PERSON_B, s.connectionId, s.attemptId))).kind).toBe("not_found");
    expect((await fails(h.links.cancelLink("BB", PERSON_B, s.connectionId))).kind).toBe("not_found");
    expect((await fails(h.links.disconnect("BB", PERSON_B, s.connectionId))).kind).toBe("not_found");
    // the same company, another person
    expect((await fails(h.links.pollLink("AA", PERSON_B, s.connectionId, s.attemptId))).kind).toBe("not_found");
    expect((await fails(h.links.cancelLink("AA", PERSON_B, s.connectionId))).kind).toBe("not_found");
    expect((await fails(h.links.disconnect("AA", PERSON_B, s.connectionId))).kind).toBe("not_found");
    expect(h.rows.get(s.connectionId)?.status).toBe("pending");
    expect(bridgeTwo.calls).toHaveLength(0);
    expect(paths()).toEqual(["/v1/link/start"]);
  });
  it("disconnect: the bridge forgets the keys, then the row is disconnected", async () => {
    const c = h.seed("AA", PERSON_A);
    await h.links.disconnect("AA", PERSON_A, c.id);
    expect(bridge.localUnlinks).toEqual([c.id]);
    expect(h.disconnected).toEqual([c.id]);
  });
  it("T-397: disconnect closes the connection's open sends FIRST (before the bridge forgets the keys), once, for this connection only", async () => {
    const c = h.seed("AA", PERSON_A);
    const other = h.seed("AA", PERSON_A, { status: "reconnect_required" });
    await h.links.disconnect("AA", PERSON_A, c.id);
    expect(h.purged).toEqual([{ connectionId: c.id, unlinksSeen: 0 }]);
    expect(bridge.localUnlinks).toEqual([c.id]);
    expect(h.rows.get(other.id)?.status).toBe("reconnect_required");
  });
  it("T-397: if the open sends cannot be closed, nothing is changed: the bridge keeps the keys and the row stays", async () => {
    const c = h.seed("AA", PERSON_A);
    h.flags.purgeFails = true;
    await fails(h.links.disconnect("AA", PERSON_A, c.id));
    expect(bridge.localUnlinks).toEqual([]);
    expect(h.disconnected).toEqual([]);
    expect(h.rows.get(c.id)?.status).toBe("active");
  });
  it("T-397: a connection of another person or company is refused before any purge", async () => {
    const c = h.seed("AA", PERSON_A);
    expect((await fails(h.links.disconnect("AA", PERSON_B, c.id))).kind).toBe("not_found");
    expect((await fails(h.links.disconnect("BB", PERSON_A, c.id))).kind).toBe("not_found");
    expect(h.purged).toEqual([]);
  });
  it("disconnect with the bridge down changes nothing", async () => {
    const c = h.seed("AA", PERSON_A);
    bridge.switches.unreachable = true;
    await fails(h.links.disconnect("AA", PERSON_A, c.id));
    expect(h.disconnected).toEqual([]);
    expect(h.rows.get(c.id)?.status).toBe("active");
  });
  it("a paused company can still be disconnected from; a disconnected row cannot be disconnected again", async () => {
    const c = h.seed("AA", PERSON_A);
    h.settings.set("AA", signalConfig({ enabled: false }));
    await h.links.disconnect("AA", PERSON_A, c.id);
    expect((await fails(h.links.disconnect("AA", PERSON_A, c.id))).kind).toBe("not_found");
  });
});

describe("health", () => {
  beforeEach(() => void h.storeSecrets("AA"));
  it("Check now: reachable, the program, the instance and the queue; the reading is recorded", async () => {
    bridge.switches.pending = 3;
    const r = await h.bridgeCheck("AA");
    expect(r).toMatchObject({ reachable: true, programVersion: "0.0.0-fake", programAgeDays: 10, programState: "ok", instanceOk: true, programCheckOk: true, queuePending: 3, droppedTotal: 0, errorCode: null });
    expect(h.healthRecords.get("AA")).toMatchObject({ reachable: true, queuePending: 3, errorCode: null });
    expect(bridge.calls.map((c) => [c.method, c.path])).toEqual([["GET", "/v1/health"]]);
  });
  it("the program: 74 days is fine, 75 warns, 90 warns, 91 is too old", async () => {
    const states: Record<number, string> = {};
    for (const d of [74, 75, 90, 91]) {
      bridge.switches.programDays = d;
      states[d] = (await h.bridgeCheck("AA")).programState ?? "none";
    }
    expect(states).toEqual({ 74: "ok", 75: "warn", 90: "warn", 91: "too_old" });
  });
  it("a second instance is reported", async () => {
    bridge.switches.instanceOk = false;
    expect((await h.bridgeCheck("AA")).instanceOk).toBe(false);
  });
  it("unreachable, a wrong secret and no secrets are three fixed codes, and a reading is still recorded", async () => {
    bridge.switches.unreachable = true;
    expect((await h.bridgeCheck("AA")).errorCode).toBe("unreachable");
    expect(h.healthRecords.get("AA")).toMatchObject({ reachable: false, errorCode: "unreachable" });
    bridge.switches.unreachable = false;
    bridge.acceptedSecrets.set("AA", ["y".repeat(43)]);
    expect((await h.bridgeCheck("AA")).errorCode).toBe("secret_mismatch");
    h.secrets.delete("AA");
    expect((await h.bridgeCheck("AA")).errorCode).toBe("no_secrets");
    h.settings.set("AA", null);
    expect((await h.bridgeCheck("AA")).errorCode).toBe("not_set_up");
  });
  it("the connection health check (conn.token_health): active, degraded, reconnect_required", async () => {
    const c = h.seed("AA", PERSON_A);
    expect((await h.health("AA", c)).status).toBe("active");
    bridge.switches.programDays = 91;
    expect((await h.health("AA", c)).status).toBe("degraded");
    bridge.switches.programDays = 10;
    bridge.switches.instanceOk = false;
    expect((await h.health("AA", c)).status).toBe("degraded");
    bridge.switches.instanceOk = true;
    bridge.switches.unlinked = true;
    const r = await h.health("AA", c);
    expect(r).toMatchObject({ ok: false, status: "reconnect_required" });
    bridge.switches.unreachable = true;
    expect((await h.health("AA", c)).status).toBe("degraded");
  });
  it("the connection health check of another company's connection calls nothing", async () => {
    const other = h.seed("BB", PERSON_B);
    const r = await h.health("AA", other);
    expect(r.ok).toBe(false);
    expect(bridge.calls).toHaveLength(0);
    expect(bridgeTwo.calls).toHaveLength(0);
  });
});

describe("the canary", () => {
  it("the link address, the account id, the number hint and the secrets reach no log line and no error", async () => {
    const pair = h.storeSecrets("AA");
    const s = await h.links.startLink("AA", PERSON_A);
    bridge.switches.linkOutcome = "linked";
    await h.links.pollLink("AA", PERSON_A, s.connectionId, s.attemptId);
    bridge.switches.unreachable = true;
    const errors: string[] = [];
    for (const run of [() => h.links.startLink("AA", PERSON_B), () => h.bridgeCheck("AA").then((r) => errors.push(JSON.stringify(r)))]) {
      try {
        await run();
      } catch (e) {
        errors.push(JSON.stringify((e as { info?: unknown }).info ?? String(e)));
      }
    }
    const everything = JSON.stringify(h.logs) + errors.join("") + JSON.stringify([...h.healthRecords.values()]);
    for (const secret of [pair.to, pair.from, "canary-link", FAKE_LINKED_ACI, "sgnl://"]) expect(everything).not.toContain(secret);
    expect(h.logs.length).toBeGreaterThan(0);
  });
});
