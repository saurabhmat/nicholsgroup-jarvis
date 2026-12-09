// T-170 (security suite): listed in scripts/security-suite.json.
// The daily Signal health run (T-395; spec 12) over the fake bridge: the reading, each threshold (program 76 and 91 days, `instance_ok` false, unreachable, `dropped_total` grown, an unlinked account), the connection
// status, and that a notice is an enum and ids only. Companies AA and BB, example.test, made-up ids. The database is an in-memory twin of the connection rows and the health row.
import { beforeEach, describe, expect, it } from "vitest";
import { useMockServer } from "../testing/msw";
import { createFakeBridge } from "./fake-bridge";
import { createSignalBridgeReading } from "./health";
import { createSignalHealthRun, type SignalNotice } from "./health-run";
import type { SignalConnectionRow } from "./ingest-store";
import { createSignalHarness, PERSON_A, PERSON_B, signalConfig, type SignalHarness } from "./test-harness";

const NOW = Date.UTC(2026, 11, 9, 15, 0, 0);
const bridge = createFakeBridge({ now: () => NOW });
const bridgeTwo = createFakeBridge({ now: () => NOW, baseUrl: "https://bridge-two.example.test" });
useMockServer(...bridge.handlers, ...bridgeTwo.handlers);

let h: SignalHarness;
let notices: SignalNotice[];
let notifyFails = false;
let run: ReturnType<typeof createSignalHealthRun>;

function build() {
  const store = {
    async previousHealth(laneId: string) {
      const r = h.healthRecords.get(laneId);
      return r ? { droppedTotal: r.droppedTotal } : null;
    },
    async listConnections(laneId: string): Promise<SignalConnectionRow[]> {
      return [...h.rows.values()].filter((r) => r.lane_id === laneId && (r.status === "active" || r.status === "degraded" || r.status === "reconnect_required")).map((r) => ({ id: r.id, status: r.status as SignalConnectionRow["status"] }));
    },
    async setStatus(laneId: string, id: string, to: string, from: readonly string[]) {
      const r = h.rows.get(id);
      if (!r || r.lane_id !== laneId || !from.includes(r.status)) return false;
      r.status = to as never;
      return true;
    },
  };
  return createSignalHealthRun({
    settings: { read: async (laneId) => ({ signal: h.settings.get(laneId) ?? null }) },
    reading: createSignalBridgeReading({ client: h.client, store: { put: async (laneId, r) => void h.healthRecords.set(laneId, r) }, now: () => NOW }),
    store: store as never,
    notify: async (n) => {
      if (notifyFails) throw new Error("queue down with a secret text");
      notices.push(n);
    },
    log: h.logger,
  });
}

beforeEach(() => {
  bridge.reset();
  bridgeTwo.reset();
  h = createSignalHarness({ bridge, bridges: { BB: bridgeTwo }, now: () => NOW });
  h.storeSecrets("AA");
  h.storeSecrets("BB");
  notices = [];
  notifyFails = false;
  run = build();
});

const ok = async (laneId: "AA" | "BB" = "AA") => {
  const r = await run(laneId);
  if (r.skipped !== null) throw new Error("skipped");
  return r;
};
const reasons = () => notices.map((n) => n.reason);

describe("a healthy bridge", () => {
  it("records the reading, changes nothing and raises nothing", async () => {
    const c = h.seed("AA", PERSON_A);
    bridge.switches.pending = 3;
    const r = await ok();
    expect(r.result).toMatchObject({ reachable: true, programState: "ok", instanceOk: true, queuePending: 3, droppedTotal: 0, errorCode: null });
    expect(h.healthRecords.get("AA")).toMatchObject({ reachable: true, queuePending: 3 });
    expect(r.notices).toEqual([]);
    expect(r.statusChanges).toBe(0);
    expect(h.rows.get(c.id)?.status).toBe("active");
    expect(bridge.calls.map((x) => [x.method, x.path])).toEqual([["GET", "/v1/health"]]);
  });
  it("a company without `signal.enabled` (or without a section) is skipped: no bridge call, no row", async () => {
    h.settings.set("AA", { ...signalConfig(), enabled: false });
    expect(await run("AA")).toEqual({ skipped: "not_enabled" });
    h.settings.set("BB", null);
    expect(await run("BB")).toEqual({ skipped: "not_enabled" });
    expect(bridge.calls).toHaveLength(0);
    expect(bridgeTwo.calls).toHaveLength(0);
    expect(h.healthRecords.size).toBe(0);
  });
});

describe("the program's age (spec 12: 75 and 90 days)", () => {
  it("74 days: nothing; 76 days: `program_old`, still active; 91 days: `program_too_old` and the connection is degraded", async () => {
    const c = h.seed("AA", PERSON_A);
    bridge.switches.programDays = 74;
    await ok();
    expect(reasons()).toEqual([]);
    bridge.switches.programDays = 76;
    await ok();
    expect(reasons()).toEqual(["program_old"]);
    expect(h.rows.get(c.id)?.status).toBe("active");
    notices.length = 0;
    bridge.switches.programDays = 91;
    const r = await ok();
    expect(reasons()).toEqual(["program_too_old"]);
    expect(r.result.programState).toBe("too_old");
    expect(h.rows.get(c.id)?.status).toBe("degraded");
  });
});

describe("a second instance, an unreachable bridge, a failed program check", () => {
  it("`instance_ok` false: `second_instance`, degraded", async () => {
    const c = h.seed("AA", PERSON_A);
    bridge.switches.instanceOk = false;
    await ok();
    expect(reasons()).toEqual(["second_instance"]);
    expect(h.rows.get(c.id)?.status).toBe("degraded");
  });
  it("unreachable: `unreachable`, the reading says so, the connection is degraded; it recovers to active when the bridge answers again", async () => {
    const c = h.seed("AA", PERSON_A);
    bridge.switches.unreachable = true;
    const r = await ok();
    expect(reasons()).toEqual(["unreachable"]);
    expect(r.result).toMatchObject({ reachable: false, errorCode: "unreachable" });
    expect(h.healthRecords.get("AA")).toMatchObject({ reachable: false, errorCode: "unreachable" });
    expect(h.rows.get(c.id)?.status).toBe("degraded");
    bridge.switches.unreachable = false;
    await ok();
    expect(h.rows.get(c.id)?.status).toBe("active");
  });
  it("a failed program check degrades without a notice of its own", async () => {
    const c = h.seed("AA", PERSON_A);
    bridge.switches.programCheckOk = false;
    await ok();
    expect(reasons()).toEqual([]);
    expect(h.rows.get(c.id)?.status).toBe("degraded");
  });
});

describe("`dropped_total` grew", () => {
  it("only growth against the previous reading raises it (not the first reading, not the same number)", async () => {
    h.seed("AA", PERSON_A);
    bridge.switches.dropped = 5;
    await ok(); // first reading: nothing to compare with
    expect(reasons()).toEqual([]);
    await ok(); // same number
    expect(reasons()).toEqual([]);
    bridge.switches.dropped = 6;
    await ok();
    expect(reasons()).toEqual(["dropped_grew"]);
    notices.length = 0;
    bridge.switches.dropped = 2; // the bridge restarted its counter: not growth
    await ok();
    expect(reasons()).toEqual([]);
  });
});

describe("an unlinked account", () => {
  it("raises `unlinked` for that connection only, and sets it reconnect_required; another company's connection and a disconnected one are untouched", async () => {
    const mine = h.seed("AA", PERSON_A);
    const other = h.seed("BB", PERSON_B);
    const gone = h.seed("AA", PERSON_B, { status: "disconnected" });
    bridge.switches.unlinked = true;
    const r = await ok();
    expect(notices).toEqual([{ laneId: "AA", reason: "unlinked", connectionId: mine.id }]);
    expect(h.rows.get(mine.id)?.status).toBe("reconnect_required");
    expect(h.rows.get(other.id)?.status).toBe("active");
    expect(h.rows.get(gone.id)?.status).toBe("disconnected");
    expect(r.statusChanges).toBe(1);
    expect(bridgeTwo.calls).toHaveLength(0);
  });
  it("the health run never turns a reconnect_required connection back to active (a person must link again)", async () => {
    const c = h.seed("AA", PERSON_A, { status: "reconnect_required" });
    await ok();
    expect(h.rows.get(c.id)?.status).toBe("reconnect_required");
  });
  it("a degraded connection whose account is ok again goes back to active", async () => {
    const c = h.seed("AA", PERSON_A, { status: "degraded" });
    await ok();
    expect(h.rows.get(c.id)?.status).toBe("active");
  });
});

describe("rule 9: what a notice holds", () => {
  it("a notice is the company, an enum and at most a connection id; a failing notifier does not stop the run and its error is not logged", async () => {
    const c = h.seed("AA", PERSON_A);
    bridge.switches.unlinked = true;
    bridge.switches.programDays = 91;
    bridge.switches.instanceOk = false;
    notifyFails = true;
    const r = await ok();
    expect(h.rows.get(c.id)?.status).toBe("reconnect_required"); // the status is still set
    expect(r.result.reachable).toBe(true);
    expect(JSON.stringify(h.logs)).not.toContain("secret text");
    notifyFails = false;
    const row = h.rows.get(c.id);
    if (row) row.status = "active";
    await ok();
    for (const n of notices) {
      expect(Object.keys(n).every((k) => k === "laneId" || k === "reason" || k === "connectionId")).toBe(true);
      expect(n.laneId).toBe("AA");
    }
    expect(JSON.stringify(notices)).not.toMatch(/\+\d|sgnl:/);
  });
  it("the run asks the bridge for health only: no send, no link, no contacts", async () => {
    h.seed("AA", PERSON_A);
    await ok();
    expect(bridge.calls.every((x) => x.method === "GET" && x.path === "/v1/health")).toBe(true);
  });
});
