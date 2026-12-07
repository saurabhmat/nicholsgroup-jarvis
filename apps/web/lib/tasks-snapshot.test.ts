import { describe, expect, it, beforeEach } from "vitest";
import { mondaySchema, type MondayConfig } from "@nichols/core/lane-config";
import type { LaneBoundConnection, MondayReads } from "@nichols/connectors/monday-reader";
import { createTasksSnapshot, MAX_IN_FLIGHT, type PortalState, type SnapshotRequest } from "./tasks-snapshot";
import type { TasksSnapshot } from "./tasks-types";

const DAY = Date.UTC(2026, 11, 7, 12, 0, 0);
const conn = (status = "active", id = "c1"): LaneBoundConnection => ({ id, lane_id: "PKG", provider: "monday", status }) as unknown as LaneBoundConnection;
const cfg = (over: Record<string, unknown> = {}): MondayConfig =>
  mondaySchema.parse({
    enabled: true,
    dashboards: [
      { id: "main", name: "Main", sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: [{ id: "9000000001", name: "One" }, { id: "9000000002", name: "Two" }] }] }], default_ranks: ["9000000002", "9000000001"] },
      { id: "owners", name: "Owners", owners_only: true, sections: [{ title: "S", companies: [{ name: "Beta", boards: [{ id: "9000000003", name: "Three" }] }] }] },
    ],
    ...over,
  });
const rawBoard = (id: string) => ({ id, name: `Board ${id}`, columns: [{ id: "status", title: "Status", type: "status", settings: { labels: { "0": "Done" } } }], groups: [{ id: "g", title: "Group", color: "#fff" }], items: [{ id: `${id}1`, name: "Task", updatedAt: "2026-12-07T10:00:00Z", groupId: "g", values: {}, subitems: [] }] });
const portalOk = async (): Promise<PortalState> => ({ ranks: null, task_priorities: {}, completed: {} });

type Fake = ReturnType<typeof setup>;
function setup(opts: { config?: MondayConfig | null; connection?: LaneBoundConnection | null; used?: number } = {}) {
  const s = { clock: DAY, config: opts.config === undefined ? cfg() : opts.config, version: 1, connection: opts.connection === undefined ? conn() : opts.connection, used: opts.used ?? 0, added: 0, boardsCalls: [] as string[][], meCalls: 0, fail: null as null | Record<string, unknown>, inFlight: 0, maxInFlight: 0, delay: 0 };
  const err = (info: Record<string, unknown>) => Object.assign(new Error("fixed"), { info });
  const reads = {
    async me(_l: string, _c: unknown, o?: { meter?: () => void }) {
      o?.meter?.();
      s.meCalls += 1;
      if (s.fail) throw err(s.fail);
      return { userId: "1", userName: "Syn", accountId: "2", slug: "acme" };
    },
    async users(_l: string, _c: unknown, o?: { meter?: () => void }) {
      o?.meter?.();
      return [{ id: "1", name: "Syn" }];
    },
    async discover() {
      return { folders: [], boards: [] };
    },
    async boardNames(_l: string, _c: unknown, ids: readonly string[], o?: { meter?: () => void }) {
      o?.meter?.();
      return ids.map((id) => ({ id, name: `Live ${id}` }));
    },
    async boards(_l: string, _c: unknown, ids: readonly string[], o?: { meter?: () => void }) {
      o?.meter?.();
      s.inFlight += 1;
      s.maxInFlight = Math.max(s.maxInFlight, s.inFlight);
      s.boardsCalls.push([...ids]);
      await new Promise((r) => setTimeout(r, s.delay));
      s.inFlight -= 1;
      if (s.fail) throw err(s.fail);
      return { boards: new Map(ids.map((id) => [id, rawBoard(id)])), problems: new Map(), truncated: new Set(), complexity: null };
    },
    async subitemColumns() {
      return [];
    },
    async itemPlaces(_l: string, _c: unknown, ids: readonly string[]) {
      return ids[0] === "555" ? [{ id: "555", boardId: "9000000001", groupId: "g", parentBoardId: null }] : ids[0] === "777" ? [{ id: "777", boardId: "9000000003", groupId: "g", parentBoardId: null }] : ids[0] === "888" ? [{ id: "888", boardId: "9999999999", groupId: "g", parentBoardId: null }] : [];
    },
    async updates() {
      return [{ id: "u1", text: "Hello", createdAt: "2026-12-07T10:00:00Z", creator: null }];
    },
  } as unknown as MondayReads;
  const svc = createTasksSnapshot({
    reads,
    settings: async () => ({ version: s.version, monday: s.config }),
    connection: async () => s.connection,
    calls: { add: async (_l, n) => ((s.added += n), (s.used += n), s.used), today: async () => s.used },
    now: () => s.clock,
  });
  return { s, svc };
}
const req = (over: Partial<SnapshotRequest> = {}): SnapshotRequest => ({ laneId: "PKG", dashboardId: null, refresh: false, isOwner: true, portal: portalOk, ...over });
const ok = (o: { status: number; body?: unknown }): TasksSnapshot => {
  expect(o.status).toBe(200);
  const b = (o as { body: TasksSnapshot }).body;
  expect(b.state).toBe("ok");
  return b;
};

describe("tasks snapshot", () => {
  let f: Fake;
  beforeEach(() => void (f = setup()));

  it("answers not_connected and refuses a disabled company", async () => {
    const a = setup({ connection: null });
    expect(await a.svc.snapshot(req())).toEqual({ status: 200, body: { state: "not_connected" } });
    const b = setup({ config: cfg({ enabled: false }) });
    expect(await b.svc.snapshot(req())).toEqual({ status: 404, reason: "not_enabled" });
    const c = setup({ config: null });
    expect(await c.svc.snapshot(req())).toEqual({ status: 404, reason: "not_enabled" });
  });

  it("builds a snapshot, counts the calls and uses the default ranks when none are saved", async () => {
    const b = ok(await f.svc.snapshot(req()));
    expect(b.boards.map((x) => x.id).sort()).toEqual(["9000000001", "9000000002"]);
    expect(b.ranks).toEqual({ "9000000002": 1, "9000000001": 2 });
    expect(b.ranksAreDefault).toBe(true);
    expect(f.s.added).toBeGreaterThan(0);
    expect(b.budget.used).toBe(0);
    expect(b.editing.allowed).toBe(false);
  });

  it("single flight: ten parallel requests make one fetch", async () => {
    f.s.delay = 5;
    await Promise.all(Array.from({ length: 10 }, () => f.svc.snapshot(req())));
    expect(f.s.boardsCalls.length).toBe(1);
  });

  it("serves a fresh entry without asking Monday, and asks again after refresh_seconds", async () => {
    await f.svc.snapshot(req());
    const n = f.s.boardsCalls.length;
    f.s.clock += 30_000;
    await f.svc.snapshot(req());
    expect(f.s.boardsCalls.length).toBe(n);
    f.s.clock += 40_000;
    await f.svc.snapshot(req());
    expect(f.s.boardsCalls.length).toBe(n + 1);
  });

  it("Refresh within 30 seconds answers the cached one as just refreshed", async () => {
    await f.svc.snapshot(req({ refresh: true }));
    const n = f.s.boardsCalls.length;
    f.s.clock += 10_000;
    const b = ok(await f.svc.snapshot(req({ refresh: true })));
    expect(b.justRefreshed).toBe(true);
    expect(f.s.boardsCalls.length).toBe(n);
    f.s.clock += 25_000;
    ok(await f.svc.snapshot(req({ refresh: true })));
    expect(f.s.boardsCalls.length).toBe(n + 1);
  });

  it("a new settings version is a new key; invalidate drops the company", async () => {
    await f.svc.snapshot(req());
    f.s.version = 2;
    await f.svc.snapshot(req());
    expect(f.s.boardsCalls.length).toBe(2);
    expect(f.svc._keys().every((k) => k.startsWith("PKG:c1:"))).toBe(true);
    f.svc.invalidate("PKG");
    expect(f.svc._sizes()).toEqual({ users: 0, discovery: 0, subcols: 0, snapshots: 0 });
  });

  it("serves the stale snapshot while Monday rate-limits, then recovers", async () => {
    await f.svc.snapshot(req());
    f.s.clock += 120_000;
    f.s.fail = { kind: "rate_limited", retry_after_seconds: 90 };
    const b = ok(await f.svc.snapshot(req()));
    expect(b.stale?.kind).toBe("rate_limited");
    const n = f.s.boardsCalls.length;
    f.s.clock += 10_000;
    expect(ok(await f.svc.snapshot(req())).stale?.kind).toBe("rate_limited");
    expect(f.s.boardsCalls.length).toBe(n); // held: no new read
    f.s.fail = null;
    f.s.clock += 100_000;
    expect(ok(await f.svc.snapshot(req())).stale).toBeNull();
  });

  it("answers unavailable when nothing is cached and Monday fails", async () => {
    f.s.fail = { kind: "transient" };
    const o = await f.svc.snapshot(req());
    expect(o.status).toBe(200);
    expect((o as { body: { state: string } }).body.state).toBe("unavailable");
  });

  it("an auth failure with nothing cached answers reconnect_required", async () => {
    f.s.fail = { kind: "reconnect_required" };
    const o = await f.svc.snapshot(req());
    expect((o as { body: { state: string } }).body.state).toBe("reconnect_required");
    const b = setup({ connection: conn("reconnect_required") });
    expect(((await b.svc.snapshot(req())) as { body: { state: string } }).body.state).toBe("reconnect_required");
  });

  it("the daily limit holds reads until midnight UTC; Refresh once per 15 minutes", async () => {
    await f.svc.snapshot(req());
    f.s.clock += 120_000;
    f.s.fail = { kind: "rate_limited", provider_error_code: "DAILY_LIMIT_EXCEEDED" };
    const b = ok(await f.svc.snapshot(req()));
    expect(b.stale?.kind).toBe("daily_limit");
    expect(b.stale?.retryAt).toBe(new Date(Date.UTC(2026, 11, 8)).toISOString());
    const n = f.s.boardsCalls.length;
    f.s.clock += 60_000;
    ok(await f.svc.snapshot(req()));
    expect(f.s.boardsCalls.length).toBe(n);
    ok(await f.svc.snapshot(req({ refresh: true }))); // the first Refresh of the hold may read (and is refused again by Monday)
    f.s.clock += 60_000;
    const r = ok(await f.svc.snapshot(req({ refresh: true })));
    expect(r.budget.refreshAllowedAt).not.toBeNull();
  });

  it("budget: 80% slows to 300 s, 100% stops automatic reads, Refresh once per 5 minutes up to 110%", async () => {
    const a = setup({ config: cfg({ daily_call_budget: 100 }), used: 85 });
    const b1 = ok(await a.svc.snapshot(req()));
    expect(b1.budget.notice).toBe("reduced");
    expect(b1.budget.refreshSeconds).toBe(300);
    const n = a.s.boardsCalls.length;
    a.s.clock += 200_000;
    ok(await a.svc.snapshot(req()));
    expect(a.s.boardsCalls.length).toBe(n);
    a.s.used = 100;
    a.s.clock += 400_000;
    const b2 = ok(await a.svc.snapshot(req()));
    expect(b2.budget.notice).toBe("exhausted");
    expect(b2.stale?.kind).toBe("budget");
    expect(a.s.boardsCalls.length).toBe(n);
    ok(await a.svc.snapshot(req({ refresh: true })));
    expect(a.s.boardsCalls.length).toBe(n + 1);
    a.s.clock += 40_000;
    a.s.used = 100;
    ok(await a.svc.snapshot(req({ refresh: true })));
    expect(a.s.boardsCalls.length).toBe(n + 1);
    a.s.clock += 400_000;
    a.s.used = 110;
    ok(await a.svc.snapshot(req({ refresh: true })));
    expect(a.s.boardsCalls.length).toBe(n + 1);
  });

  it("owners-only dashboards are not found for non-owners; a dashboard not in the settings is not found", async () => {
    expect(await f.svc.snapshot(req({ dashboardId: "owners", isOwner: false }))).toEqual({ status: 404, reason: "dashboard_not_found" });
    expect(await f.svc.snapshot(req({ dashboardId: "nope" }))).toEqual({ status: 404, reason: "dashboard_not_found" });
    const b = ok(await f.svc.snapshot(req({ isOwner: false })));
    expect(b.dashboards.map((d) => d.id)).toEqual(["main"]);
    ok(await f.svc.snapshot(req({ dashboardId: "owners" })));
  });

  it("a portal read failure shows a fixed line and keeps the boards", async () => {
    const b = ok(await f.svc.snapshot(req({ portal: async () => Promise.reject(new Error("db")) })));
    expect(b.errors).toContain("Project priorities could not be read");
    expect(b.boards.length).toBe(2);
  });

  it("saved ranks win over the default order and unknown boards are dropped", async () => {
    const b = ok(await f.svc.snapshot(req({ portal: async () => ({ ranks: { "9000000001": 1, "123": 2 }, task_priorities: {}, completed: {} }) })));
    expect(b.ranks).toEqual({ "9000000001": 1 });
    expect(b.ranksAreDefault).toBe(false);
  });

  it("limits the Monday requests in flight to three per company", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => ({ id: String(9100000000 + i), name: `B${i}` }));
    const a = setup({ config: cfg({ dashboards: [{ id: "main", name: "Main", sections: [{ title: "S", companies: [{ name: "A", boards: ids }] }] }] }) });
    a.s.delay = 5;
    ok(await a.svc.snapshot(req()));
    expect(a.s.boardsCalls.length).toBe(6);
    expect(a.s.maxInFlight).toBeLessThanOrEqual(MAX_IN_FLIGHT);
  });

  it("keeps at most 50 snapshot entries", async () => {
    const dashboards = Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, name: `D${i}`, sections: [{ title: "S", companies: [{ name: "A", boards: [{ id: String(9200000000 + i), name: "B" }] }] }] }));
    const a = setup({ config: cfg({ dashboards }) });
    for (const version of [1, 2]) {
      a.s.version = version;
      for (let i = 0; i < 30; i++) {
        a.s.clock += 1;
        ok(await a.svc.snapshot(req({ dashboardId: `d${i}` })));
      }
    }
    expect(a.svc._sizes().snapshots).toBeLessThanOrEqual(50);
  });

  it("two companies never share an entry", async () => {
    await f.svc.snapshot(req());
    expect(f.svc._keys().filter((k) => !k.startsWith("PKG:"))).toEqual([]);
    const before = f.s.boardsCalls.length;
    f.svc.invalidate("OTH");
    await f.svc.snapshot(req());
    expect(f.s.boardsCalls.length).toBe(before);
  });
});

describe("tasks updates", () => {
  it("shows comments of an item on a visible board only", async () => {
    const f = setup();
    expect(await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true })).toMatchObject({ status: 200, body: { updates: [{ id: "u1" }] } });
    expect(await f.svc.updates({ laneId: "PKG", itemId: "888", isOwner: true })).toEqual({ status: 404, reason: "item_not_found" }); // a board not in the settings
    expect(await f.svc.updates({ laneId: "PKG", itemId: "999", isOwner: true })).toEqual({ status: 404, reason: "item_not_found" });
    expect(await f.svc.updates({ laneId: "PKG", itemId: "777", isOwner: false })).toEqual({ status: 404, reason: "item_not_found" }); // owners-only dashboard
    expect(await f.svc.updates({ laneId: "PKG", itemId: "777", isOwner: true })).toMatchObject({ status: 200 });
  });
  it("not connected and not enabled", async () => {
    expect(await setup({ connection: null }).svc.updates({ laneId: "PKG", itemId: "555", isOwner: true })).toEqual({ status: 200, body: { state: "not_connected" } });
    expect(await setup({ config: null }).svc.updates({ laneId: "PKG", itemId: "555", isOwner: true })).toEqual({ status: 404, reason: "not_enabled" });
  });
});
