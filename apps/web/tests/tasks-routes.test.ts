// The two read routes of the Tasks page (T-378): same site, lane, AAL2, the `projects` module and view, the company's own settings, owners-only dashboards, a board that is not in the company's
// settings, another company's data, the rate limit and fixed answers. The Monday reads are faked (their rules are tested in packages/connectors); the cache is the real one.
import { describe, expect, it } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { mondaySchema, type MondayConfig } from "@nichols/core/lane-config";
import type { LaneBoundConnection, MondayReads } from "@nichols/connectors/monday-reader";
import { createTasksRoutes, TASKS_LIMIT_MAX } from "@/lib/tasks-api";
import { createTasksSnapshot } from "@/lib/tasks-snapshot";

const ME = "00000000-0000-4000-8000-0000000000aa";
const settingsFor = (boards: string[], extra: Record<string, unknown> = {}): MondayConfig =>
  mondaySchema.parse({
    enabled: true,
    dashboards: [
      { id: "main", name: "Main", sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: boards.map((id) => ({ id, name: `Board ${id}` })) }] }] },
      { id: "owners", name: "Owners", owners_only: true, sections: [{ title: "S", companies: [{ name: "Beta", boards: [{ id: "9000000009", name: "Secret" }] }] }] },
    ],
    ...extra,
  });
const rawBoard = (id: string) => ({ id, name: `Board ${id}`, columns: [], groups: [{ id: "g", title: "G", color: "#fff" }], items: [{ id: `${id}1`, name: "Task", updatedAt: "2026-12-07T10:00:00Z", groupId: "g", values: {}, subitems: [] }] });

type Opts = { owner?: boolean; views?: string[]; moduleVisible?: boolean; connected?: boolean; laneError?: unknown; limit?: number; places?: Record<string, string> };
function setup(opts: Opts = {}) {
  const log = { reads: [] as string[], rpc: [] as string[], lanes: [] as string[] };
  const configs: Record<string, MondayConfig> = { PKG: settingsFor(["9000000001", "9000000002"]), OTH: settingsFor(["9100000001"]) };
  const reads = {
    me: async () => ({ userId: "1", userName: "U", accountId: "2", slug: "acme" }),
    users: async () => [],
    discover: async () => ({ folders: [], boards: [] }),
    boardNames: async (_l: string, _c: unknown, ids: readonly string[]) => ids.map((id) => ({ id, name: id })),
    boards: async (l: string, _c: unknown, ids: readonly string[]) => (log.reads.push(`${l}:${ids.join(",")}`), { boards: new Map(ids.map((id) => [id, rawBoard(id)])), problems: new Map(), truncated: new Set(), dropped: new Map(), complexity: null }),
    subitemColumns: async () => [],
    itemPlaces: async (_l: string, _c: unknown, ids: readonly string[]) => (opts.places?.[ids[0] as string] ? [{ id: ids[0], boardId: opts.places[ids[0] as string], groupId: "g", parentBoardId: null }] : []),
    updates: async () => [{ id: "u1", text: "Plain <b>text</b>", createdAt: "2026-12-07T10:00:00Z", creator: null }],
  } as unknown as MondayReads;
  const service = createTasksSnapshot({
    reads,
    settings: async (l) => ({ version: 1, monday: configs[l] ?? null }),
    connection: async (l) => (opts.connected === false ? null : ({ id: `c-${l}`, lane_id: l, provider: "monday", status: "active" } as unknown as LaneBoundConnection)),
    calls: { add: async () => 0, today: async () => 0 },
  });
  const client = {
    schema: () => ({
      rpc: async (fn: string, args: Record<string, unknown>) => {
        log.rpc.push(fn);
        if (fn === "allowed_lanes") return { data: (opts.views ?? ["projects"]).includes(args.p_view as string) ? ["PKG", "OTH"] : [], error: null };
        if (fn === "has_lane_role") return { data: opts.owner !== false, error: null };
        if (fn === "tasks_portal_state") return { data: { ranks: null, task_priorities: {}, completed: {} }, error: null };
        return { data: null, error: null };
      },
    }),
  };
  const routes = createTasksRoutes({
    guards: async () => ({
      requireLane: async (l: string) => {
        log.lanes.push(l);
        if (opts.laneError) throw opts.laneError;
        if (l === "OTH") throw new AuthError("forbidden"); // the person is a member of PKG only
        return { client, session: { userId: ME }, laneId: l } as never;
      },
    }),
    service,
    gate: async () => ({ limited: false, newsShown: true, visible: () => opts.moduleVisible !== false }),
    limiter: opts.limit === undefined ? { take: () => 0 } : { take: () => opts.limit as number },
  });
  return { routes, log };
}
const SAME = { "sec-fetch-site": "same-origin" };
const snap = (qs = "", headers: Record<string, string> = SAME) => new Request(`http://localhost:3000/api/lanes/PKG/tasks/snapshot${qs}`, { headers });
const upd = (qs: string, headers: Record<string, string> = SAME) => new Request(`http://localhost:3000/api/lanes/PKG/tasks/updates${qs}`, { headers });
const bodyOf = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe("who may call the tasks routes", () => {
  it("cross-site and a bad lane id are refused before anything is read", async () => {
    const { routes, log } = setup();
    expect((await routes.snapshot(snap("", { "sec-fetch-site": "cross-site" }), "PKG")).status).toBe(403);
    expect((await routes.updates(upd("?item=555", { "sec-fetch-site": "same-site" }), "PKG")).status).toBe(403);
    expect((await routes.snapshot(snap(), "pkg")).status).toBe(404);
    expect((await routes.snapshot(snap(), "../x")).status).toBe(404);
    expect(log.lanes).toEqual([]);
    expect(log.reads).toEqual([]);
  });
  it("no session answers 401 and an AAL1 session (second factor missing) answers 403 mfa_required", async () => {
    const a = setup({ laneError: new AuthError("no_session") });
    const r1 = await a.routes.snapshot(snap(), "PKG");
    expect(r1.status).toBe(401);
    const b = setup({ laneError: new AuthError("mfa_required") });
    const r2 = await b.routes.updates(upd("?item=555"), "PKG");
    expect(r2.status).toBe(403);
    expect(await bodyOf(r2)).toEqual({ error: "mfa_required" });
    expect(a.log.reads).toEqual([]);
  });
  it("a lane the person is not a member of (cross-lane, another company) is a plain 404 and reads nothing", async () => {
    const { routes, log } = setup();
    const r = await routes.snapshot(new Request("http://localhost:3000/api/lanes/OTH/tasks/snapshot", { headers: SAME }), "OTH");
    expect(r.status).toBe(404);
    expect(await bodyOf(r)).toEqual({ error: "not_found" });
    expect(log.reads).toEqual([]);
  });
  it("a hidden projects module and a missing projects view are both a plain 404", async () => {
    const a = setup({ moduleVisible: false });
    expect((await a.routes.snapshot(snap(), "PKG")).status).toBe(404);
    const b = setup({ views: [] });
    expect((await b.routes.snapshot(snap(), "PKG")).status).toBe(404);
    expect((await b.routes.updates(upd("?item=555"), "PKG")).status).toBe(404);
    expect(a.log.reads.concat(b.log.reads)).toEqual([]);
  });
  it("rate limited people get 429 with retry-after; the shared limit is 20 a minute", async () => {
    expect(TASKS_LIMIT_MAX).toBe(20);
    const { routes, log } = setup({ limit: 7 });
    const r = await routes.snapshot(snap(), "PKG");
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("7");
    expect(log.reads).toEqual([]);
  });
});

describe("the snapshot route", () => {
  it("answers the boards with no-store, and not_connected as a normal 200", async () => {
    const a = setup();
    const r = await a.routes.snapshot(snap(), "PKG");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const b = (await bodyOf(r)) as { state: string; boards: { id: string }[] };
    expect(b.state).toBe("ok");
    expect(b.boards.map((x) => x.id).sort()).toEqual(["9000000001", "9000000002"]);
    const c = setup({ connected: false });
    const n = await c.routes.snapshot(snap(), "PKG");
    expect(n.status).toBe(200);
    expect(await bodyOf(n)).toEqual({ state: "not_connected" });
  });
  it("an owners-only dashboard is a 404 for a non-owner and shown to an owner", async () => {
    const a = setup({ owner: false });
    expect((await a.routes.snapshot(snap("?dashboard=owners"), "PKG")).status).toBe(404);
    const b = setup({ owner: true });
    expect((await b.routes.snapshot(snap("?dashboard=owners"), "PKG")).status).toBe(200);
  });
  it("a dashboard that is not in the company's settings is a 404 and Monday is not asked", async () => {
    const { routes, log } = setup();
    expect((await routes.snapshot(snap("?dashboard=other-company"), "PKG")).status).toBe(404);
    expect(log.reads).toEqual([]);
  });
  it("refuses unknown, repeated and malformed query parameters with a fixed 400", async () => {
    const { routes } = setup();
    for (const qs of ["?x=1", "?dashboard=a&dashboard=b", "?dashboard=A_B", "?refresh=yes", "?refresh=1&refresh=1", "?dashboard=" + "a".repeat(41)]) {
      const r = await routes.snapshot(snap(qs), "PKG");
      expect(r.status, qs).toBe(400);
      expect(await bodyOf(r)).toEqual({ error: "bad_request" });
    }
  });
  it("reads only the boards of the company's own settings (cross-company cache keys never mix)", async () => {
    const { routes, log } = setup();
    await routes.snapshot(snap(), "PKG");
    expect(log.reads.every((x) => x.startsWith("PKG:"))).toBe(true);
    expect(log.reads.join(" ")).not.toContain("9100000001");
  });
});

describe("the updates route", () => {
  it("shows comments of an item on a board of the company's settings, as text", async () => {
    const { routes } = setup({ places: { "555": "9000000001" } });
    const r = await routes.updates(upd("?item=555"), "PKG");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await bodyOf(r)).toEqual({ updates: [{ id: "u1", text: "Plain <b>text</b>", createdAt: "2026-12-07T10:00:00Z", creator: null }] });
  });
  it("an item on a board that is not in the company's settings, on another company's board, or unknown is a 404", async () => {
    const { routes } = setup({ places: { "555": "9999999999", "556": "9100000001" } });
    expect((await routes.updates(upd("?item=555"), "PKG")).status).toBe(404); // a board of nobody's settings
    expect((await routes.updates(upd("?item=556"), "PKG")).status).toBe(404); // another company's board
    expect((await routes.updates(upd("?item=557"), "PKG")).status).toBe(404); // unknown
  });
  it("an item of an owners-only dashboard is a 404 for a non-owner", async () => {
    const a = setup({ owner: false, places: { "700": "9000000009" } });
    expect((await a.routes.updates(upd("?item=700"), "PKG")).status).toBe(404);
    const b = setup({ owner: true, places: { "700": "9000000009" } });
    expect((await b.routes.updates(upd("?item=700"), "PKG")).status).toBe(200);
  });
  it("needs exactly one valid item id", async () => {
    const { routes } = setup();
    for (const qs of ["", "?item=", "?item=abc", "?item=0123", "?item=1&item=2", "?item=1&x=2"]) expect((await routes.updates(upd(qs), "PKG")).status, qs).toBe(400);
  });
  it("not connected is a normal answer", async () => {
    const { routes } = setup({ connected: false });
    const r = await routes.updates(upd("?item=555"), "PKG");
    expect(await bodyOf(r)).toEqual({ state: "not_connected" });
  });
});

describe("no framework cache on Monday data (C-M6)", () => {
  it("the tasks libraries and the two routes carry no use cache, unstable_cache or revalidate", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const lib = join(__dirname, "..", "lib");
    const files = readdirSync(lib).filter((f) => /^tasks-.*\.ts$/.test(f) && !f.endsWith(".test.ts")).map((f) => join(lib, f));
    files.push(join(__dirname, "..", "app", "api", "lanes", "[laneId]", "tasks", "snapshot", "route.ts"), join(__dirname, "..", "app", "api", "lanes", "[laneId]", "tasks", "updates", "route.ts"));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/use cache|unstable_cache|revalidate/);
  });
});
