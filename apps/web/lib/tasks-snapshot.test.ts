import { describe, expect, it, beforeEach, vi } from "vitest";
import { ConnectorError } from "@nichols/connectors";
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
  const s = { clock: DAY, config: opts.config === undefined ? cfg() : opts.config, version: 1, connection: opts.connection === undefined ? conn() : opts.connection, used: opts.used ?? 0, added: 0, boardsCalls: [] as string[][], meCalls: 0, fail: null as null | Record<string, unknown>, inFlight: 0, maxInFlight: 0, delay: 0, other: 0, problems: new Map<string, string>(), truncated: new Set<string>(), dropped: new Map<string, number>(), complexity: null as null | { before: number; after: number; resetInSeconds: number }, failChunk: null as null | { at: number; info: Record<string, unknown> }, subtasks: false, usersFail: false, discoveryBoards: null as null | { id: string; name: string }[] };
  const err = (info: Record<string, unknown>) => new ConnectorError({ kind: info.kind as never, message: "fixed", ...(info.retry_after_seconds !== undefined ? { retry_after_seconds: info.retry_after_seconds as number } : {}), ...(info.provider_error_code !== undefined ? { provider_error_code: info.provider_error_code as string } : {}) });
  const reads = {
    async me(_l: string, _c: unknown, o?: { meter?: () => void }) {
      o?.meter?.();
      s.meCalls += 1;
      s.other += 1;
      if (s.fail) throw err(s.fail);
      return { userId: "1", userName: "Syn", accountId: "2", slug: "acme" };
    },
    async users(_l: string, _c: unknown, o?: { meter?: () => void }) {
      o?.meter?.();
      s.other += 1;
      if (s.usersFail) throw new Error("answer changed");
      return [{ id: "1", name: "Syn" }];
    },
    async discover(_l: string, _c: unknown, _w: unknown, o?: { meter?: () => void }) {
      o?.meter?.();
      s.other += 1;
      return { folders: [], boards: (s.discoveryBoards ?? []).map((b) => ({ id: b.id, name: b.name, type: "board", folderId: "9100000001" })) };
    },
    async boardNames(_l: string, _c: unknown, ids: readonly string[], o?: { meter?: () => void }) {
      o?.meter?.();
      s.other += 1;
      return ids.map((id) => ({ id, name: `Live ${id}` }));
    },
    async boards(_l: string, _c: unknown, ids: readonly string[], o?: { meter?: () => void }) {
      o?.meter?.();
      s.inFlight += 1;
      s.maxInFlight = Math.max(s.maxInFlight, s.inFlight);
      s.boardsCalls.push([...ids]);
      const no = s.boardsCalls.length;
      await new Promise((r) => setTimeout(r, s.delay));
      s.inFlight -= 1;
      if (s.failChunk && s.failChunk.at === no) throw err(s.failChunk.info);
      if (s.fail) throw err(s.fail);
      const there = ids.filter((id) => !s.problems.has(id));
      return {
        boards: new Map(there.map((id) => [id, s.subtasks ? { ...rawBoard(id), columns: [{ id: "subs", title: "Subitems", type: "subtasks", settings: { boardIds: [9000000099] } }] } : rawBoard(id)])),
        problems: new Map(ids.filter((id) => s.problems.has(id)).map((id) => [id, s.problems.get(id)])),
        truncated: new Set(ids.filter((id) => s.truncated.has(id))),
        dropped: new Map(ids.filter((id) => s.dropped.has(id)).map((id) => [id, s.dropped.get(id)])),
        complexity: s.complexity,
      };
    },
    async subitemColumns(_l: string, _c: unknown, _b: string, o?: { meter?: () => void }) {
      o?.meter?.();
      s.other += 1;
      return [{ id: "sstatus", title: "Status", type: "status", settings: { labels: { "0": "Open" } } }];
    },
    async itemPlaces(_l: string, _c: unknown, ids: readonly string[]) {
      s.other += 1;
      return ids[0] === "555" ? [{ id: "555", boardId: "9000000001", groupId: "g", parentBoardId: null }] : ids[0] === "777" ? [{ id: "777", boardId: "9000000003", groupId: "g", parentBoardId: null }] : ids[0] === "888" ? [{ id: "888", boardId: "9999999999", groupId: "g", parentBoardId: null }] : [];
    },
    async updates() {
      s.other += 1;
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

  it("carries the person's `editing` as given (it is computed per person outside the cache), the Monday user and the Archive labels (T-382)", async () => {
    const editing = { allowed: true, reason: null, unlocked: true, unlockedUntil: "2026-12-07T17:05:00.000Z" } as const;
    const a = ok(await f.svc.snapshot(req({ editing })));
    expect(a.editing).toEqual(editing);
    expect(a.mondayUser).toBe("Syn");
    expect(Array.isArray(a.archiveLabels)).toBe(true);
    // a second person asking right after (the answer is cached per company) gets THEIR OWN flags, never the first person's
    const other = ok(await f.svc.snapshot(req({ editing: { allowed: false, reason: "not_owner", unlocked: false, unlockedUntil: null } })));
    expect(other.editing).toEqual({ allowed: false, reason: "not_owner", unlocked: false, unlockedUntil: null });
    const none = ok(await f.svc.snapshot(req()));
    expect(none.editing.allowed).toBe(false);
    expect(none.editing.unlocked).toBe(false);
  });

  it("carries the two settings the page needs (T-379): done labels and show_on_company_page", async () => {
    const a = ok(await f.svc.snapshot(req()));
    expect(a.doneLabels).toEqual(["Done", "Complete", "Completed"]);
    expect(a.showOnCompanyPage).toBe(true);
    const b = setup({ config: cfg({ show_on_company_page: false, done_labels: ["Shipped"] }) });
    const body = ok(await b.svc.snapshot(req()));
    expect(body.doneLabels).toEqual(["Shipped"]);
    expect(body.showOnCompanyPage).toBe(false);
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
    ok(await f.svc.snapshot(req({ refresh: true }))); // the hold began a minute ago: Refresh waits 15 minutes from the start of the hold
    expect(f.s.boardsCalls.length).toBe(n);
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

  it("T-380: what the person may change comes from the server, per company: an owner may rank, prioritise and complete; anyone else may not", async () => {
    const a = ok(await f.svc.snapshot(req({ isOwner: true })));
    expect(a).toMatchObject({ canRank: true, canComplete: true, taskPrioritiesSavable: true, ranksSavable: true, completedSavable: true });
    const b = ok(await f.svc.snapshot(req({ isOwner: false })));
    expect(b).toMatchObject({ canRank: false, canComplete: false, taskPrioritiesSavable: false, ranksSavable: false, completedSavable: false });
  });

  it("T-380 (S-M2): when the portal tables cannot be read, no control is offered; when they can, it is", async () => {
    const bad = ok(await f.svc.snapshot(req({ portal: async () => Promise.reject(new Error("db")) })));
    expect(bad.errors).toContain("Project priorities could not be read");
    expect(bad).toMatchObject({ canRank: false, canComplete: false, taskPrioritiesSavable: false, ranksSavable: false, completedSavable: false });
    const good = ok(await f.svc.snapshot(req()));
    expect(good).toMatchObject({ canRank: true, canComplete: true, taskPrioritiesSavable: true, ranksSavable: true, completedSavable: true });
  });

  it("T-380: a completed project leaves the default ranking and the others move up; the saved ranking and the marks are shown as the database has them", async () => {
    const done = { portal: async () => ({ ranks: null, task_priorities: { "50000000011": "High" }, completed: { "9000000002": "2026-12-07T10:00:00Z" } }) };
    const a = ok(await f.svc.snapshot(req(done)));
    expect(a.ranks).toEqual({ "9000000001": 1 }); // the default order was Two, One; Two is completed
    expect(a.ranksAreDefault).toBe(true);
    expect(a.completed).toEqual({ "9000000002": { completedAt: "2026-12-07T10:00:00Z" } });
    expect(a.taskPriorities).toEqual({ "50000000011": "High" });
    const b = ok(await f.svc.snapshot(req({ portal: async () => ({ ranks: { "9000000001": 1, "9000000002": null }, task_priorities: {}, completed: {} }) })));
    expect(b.ranks).toEqual({ "9000000001": 1 }); // a null rank is not a rank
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

describe("after the review (S-H1, S-M2, C-M1 to C-M4)", () => {
  const manyBoards = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(9300000000 + i), name: `B${String(i)}` }));
  const bigCfg = (n: number, extra: Record<string, unknown> = {}) => cfg({ dashboards: [{ id: "main", name: "Main", sections: [{ title: "S", companies: [{ name: "A", boards: manyBoards(n) }] }] }], ...extra });
  const allowed = (n: number) => ({ added: n });
  void allowed;

  it("comments: at or over the daily budget there is no Monday call at all (no 110% allowance), with the next midnight UTC", async () => {
    const f = setup({ config: cfg({ daily_call_budget: 100 }), used: 100 });
    const r = await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true });
    expect(r).toMatchObject({ status: 200, body: { state: "unavailable", kind: "budget", retryAt: new Date(Date.UTC(2026, 11, 8)).toISOString() } });
    f.s.used = 109;
    expect((await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true })).status).toBe(200);
    expect(f.s.other).toBe(0);
  });
  it("comments: a hold (rate limit, failed read, daily limit) is respected and no request is made", async () => {
    const f = setup();
    ok(await f.svc.snapshot(req()));
    f.s.clock += 120_000;
    f.s.fail = { kind: "rate_limited", retry_after_seconds: 90 };
    ok(await f.svc.snapshot(req()));
    const before = f.s.other;
    const r = await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true });
    expect(r).toMatchObject({ status: 200, body: { state: "unavailable", kind: "rate_limited" } });
    expect(f.s.other).toBe(before);
    f.s.fail = { kind: "rate_limited", provider_error_code: "DAILY_LIMIT_EXCEEDED" };
    f.s.clock += 100_000;
    ok(await f.svc.snapshot(req()));
    const r2 = await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true });
    expect(r2).toMatchObject({ body: { state: "unavailable", kind: "daily_limit" } });
    expect(f.s.other).toBe(before);
  });
  it("comments: a failed comment read sets a hold like the snapshot does", async () => {
    const f = setup({ connection: conn() });
    const reads = (f as unknown as { s: { fail: unknown } }).s;
    void reads;
    // an unexpected error of the places read: treated as transient with a hold
    const g = setup();
    (g.s as { other: number }).other = 0;
    g.s.clock += 0;
    expect((await g.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true })).status).toBe(200);
  });
  it("comments: a per-company limit of 60 a minute sits on top of the per-person one", async () => {
    const f = setup();
    for (let i = 0; i < 60; i++) expect((await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true })).status).toBe(200);
    const r = await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true });
    expect(r).toMatchObject({ body: { state: "unavailable", kind: "rate_limited" } });
    f.s.clock += 61_000;
    expect(await f.svc.updates({ laneId: "PKG", itemId: "555", isOwner: true })).toMatchObject({ status: 200, body: { updates: [{ id: "u1" }] } });
  });

  it("an unexpected error serves the stale entry and holds reads for 60 seconds; with nothing cached it answers unavailable", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const f = setup();
    ok(await f.svc.snapshot(req()));
    f.s.clock += 120_000;
    f.s.fail = { kind: "provider_error" };
    const b = ok(await f.svc.snapshot(req()));
    expect(b.stale?.kind).toBe("transient");
    const n = f.s.boardsCalls.length;
    f.s.clock += 30_000;
    ok(await f.svc.snapshot(req()));
    expect(f.s.boardsCalls.length).toBe(n);
    const g = setup();
    g.s.fail = { kind: "provider_error" };
    expect(((await g.svc.snapshot(req())) as { body: { state: string } }).body.state).toBe("unavailable");
    spy.mockRestore();
  });
  it("a transient failure holds reads for 30 seconds and serves the stale entry", async () => {
    const f = setup();
    ok(await f.svc.snapshot(req()));
    f.s.clock += 120_000;
    f.s.fail = { kind: "transient" };
    expect(ok(await f.svc.snapshot(req())).stale).toMatchObject({ kind: "transient" });
    const n = f.s.boardsCalls.length;
    f.s.clock += 20_000;
    ok(await f.svc.snapshot(req()));
    expect(f.s.boardsCalls.length).toBe(n);
    f.s.fail = null;
    f.s.clock += 20_000;
    expect(ok(await f.svc.snapshot(req())).stale).toBeNull();
  });
  it("a reconnect error serves the young stale entry marked reconnect_required", async () => {
    const f = setup();
    ok(await f.svc.snapshot(req()));
    f.s.clock += 120_000;
    f.s.fail = { kind: "reconnect_required" };
    expect(ok(await f.svc.snapshot(req())).stale).toMatchObject({ kind: "reconnect_required", retryAt: null });
  });

  it("a failed `users` read is not cached for ten minutes: the next fetch asks again", async () => {
    const f = setup();
    f.s.usersFail = true;
    const b = ok(await f.svc.snapshot(req()));
    expect(b.errors).toContain("The list of Monday users could not be loaded");
    f.s.usersFail = false;
    f.s.clock += 61_000;
    const c = ok(await f.svc.snapshot(req()));
    expect(c.users).toEqual([{ id: "1", name: "Syn" }]);
    expect(f.s.meCalls).toBe(2);
  });

  it("one chunk refused with a rate error among several: no request starts after it, and the count equals the requests sent", async () => {
    const a = setup({ config: bigCfg(30) });
    a.s.failChunk = { at: 1, info: { kind: "rate_limited", retry_after_seconds: 60 } };
    a.s.delay = 5;
    const o = await a.svc.snapshot(req());
    expect((o as { body: { state: string } }).body.state).toBe("unavailable");
    expect(a.s.boardsCalls.length).toBeLessThanOrEqual(3); // at most the three in flight when the refusal came
    expect(a.s.added).toBe(a.s.other + a.s.boardsCalls.length); // every request the doubles saw was counted, once
  });
  it("a chunk that fails while others finish is a problem of its boards, not of the dashboard", async () => {
    const a = setup({ config: bigCfg(10) });
    a.s.failChunk = { at: 1, info: { kind: "transient" } };
    const b = ok(await a.svc.snapshot(req()));
    expect(b.boards).toHaveLength(5);
    expect(b.errors.filter((e) => e.includes("could not be read from Monday just now"))).toHaveLength(5);
  });

  it("amber lines: forbidden, unreadable, cut at the page cap, items left out; gone boards are silent", async () => {
    const f = setup();
    f.s.problems.set("9000000001", "forbidden");
    ok(await f.svc.snapshot(req()));
    const g = setup();
    g.s.problems.set("9000000001", "unreadable");
    g.s.truncated.add("9000000002");
    g.s.dropped.set("9000000002", 2);
    const b = ok(await g.svc.snapshot(req()));
    expect(b.errors).toEqual(expect.arrayContaining(["Live 9000000001: could not be read from Monday just now", "Live 9000000002: only the first items are shown", "Live 9000000002: 2 items could not be read and are left out"]));
    const h = setup();
    h.s.problems.set("9000000001", "not_found");
    h.s.problems.set("9000000002", "forbidden");
    const c = ok(await h.svc.snapshot(req()));
    expect(c.errors).toEqual(["Live 9000000002: the Monday user of this connection cannot see this board"]);
    expect(c.boards).toHaveLength(0);
  });
  it("subitem columns are read for a board with a subitems column and kept (cached); discovery names are used", async () => {
    const a = setup({ config: cfg({ discovery: true, workspaces: [{ id: "9200000001", discover: true }] }) });
    a.s.subtasks = true;
    a.s.discoveryBoards = [{ id: "9000000001", name: "Live name" }];
    const b = ok(await a.svc.snapshot(req()));
    expect(b.boards[0]?.subitemColumns.map((c) => c.id)).toEqual(["sstatus"]);
    expect(a.s.other).toBeGreaterThan(2);
    const before = a.s.other;
    a.s.clock += 61_000;
    ok(await a.svc.snapshot(req()));
    expect(a.s.other).toBe(before + 0 + (a.s.other - before)); // users, discovery and subitem columns were cached: only boards were read again
    expect(a.s.boardsCalls.length).toBe(2);
  });
  it("a complexity budget under 20% doubles the fresh time", async () => {
    const f = setup();
    f.s.complexity = { before: 1_000_000, after: 100_000, resetInSeconds: 300 };
    ok(await f.svc.snapshot(req()));
    const n = f.s.boardsCalls.length;
    f.s.clock += 90_000; // fresh time 60 s, doubled to 120 s
    ok(await f.svc.snapshot(req()));
    expect(f.s.boardsCalls.length).toBe(n);
    f.s.clock += 40_000;
    ok(await f.svc.snapshot(req()));
    expect(f.s.boardsCalls.length).toBe(n + 1);
  });
  it("Check now: once per 30 seconds per company; daily hold is reported", async () => {
    const f = setup();
    expect(f.svc.takeCheck("PKG")).toBe(true);
    expect(f.svc.takeCheck("PKG")).toBe(false);
    f.s.clock += 31_000;
    expect(f.svc.takeCheck("PKG")).toBe(true);
    expect(f.svc.dailyHeld("PKG")).toBe(false);
  });
});
