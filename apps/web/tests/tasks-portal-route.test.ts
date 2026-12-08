// POST /api/lanes/<CODE>/tasks/portal (T-380): the three writes into the portal's own tables. Every refusal, each in the documented order, and the proof that a write reaches the database only through
// the `core.tasks_*` functions with the PERSON's own client, for the company named in the URL, for ids that are on that company's live dashboard. The Monday reads are faked (their rules are tested in
// packages/connectors); the snapshot cache is the real one. Synthetic ids and names only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { AuthError } from "@nichols/core/auth";
import { ConnectorError } from "@nichols/connectors";
import { mondaySchema, type MondayConfig } from "@nichols/core/lane-config";
import type { LaneBoundConnection, MondayReads } from "@nichols/connectors/monday-reader";
import { createTasksRoutes } from "@/lib/tasks-api";
import { createTasksSnapshot } from "@/lib/tasks-snapshot";

afterEach(() => vi.restoreAllMocks());
const ME = "00000000-0000-4000-8000-0000000000aa";
const A1 = "9000000001"; // AAA: no Priority column
const A2 = "9000000002"; // AAA: has a Priority column
const A3 = "9000000003"; // AAA, on the owners-only dashboard
const HIDDEN = "9000000007"; // AAA: hidden board
const B1 = "9100000001"; // BBB

const dash = (id: string, name: string, boards: string[], extra: Record<string, unknown> = {}) => ({
  id,
  name,
  ...extra,
  sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: boards.map((b) => ({ id: b, name: `Board ${b}` })) }] }],
});
const configs = (over: Partial<Record<string, MondayConfig | null>> = {}): Record<string, MondayConfig | null> => ({
  AAA: mondaySchema.parse({ enabled: true, hidden_board_ids: [HIDDEN], dashboards: [dash("main", "Main", [A1, A2]), dash("owners", "Owners", [A3], { owners_only: true })] }),
  BBB: mondaySchema.parse({ enabled: true, dashboards: [dash("main", "Main", [B1])] }),
  ...over,
});
const rawBoard = (id: string) => ({
  id,
  name: `Board ${id}`,
  columns: id === A2 ? [{ id: "priority", title: "Priority", type: "status", settings: { labels: { "0": "High" } } }] : [],
  groups: [{ id: "g", title: "G", color: "#fff" }],
  items: [{ id: `${id}1`, name: "Task", updatedAt: "2026-12-07T10:00:00Z", groupId: "g", values: {}, subitems: [] }],
});
const itemOf = (board: string) => `${board}1`;

type Opts = { savedRanks?: Record<string, number | null> | null; stateError?: boolean; unreadable?: string[]; discoveryFails?: boolean; connStatus?: string; ownerOf?: string[]; views?: string[]; moduleVisible?: boolean; connected?: boolean; laneError?: unknown; limit?: number; configs?: Record<string, MondayConfig | null>; rpcError?: boolean };
function setup(opts: Opts = {}) {
  const ctl = { clock: Date.parse("2026-12-07T15:00:00Z"), failReads: false };
  const log = { reads: [] as string[], errors: [] as string[], rpc: [] as { fn: string; args: Record<string, unknown> }[], lanes: [] as string[], clients: new Set<unknown>() };
  const cfg = opts.configs ?? configs();
  const reads = {
    me: async () => ({ userId: "1", userName: "U", accountId: "2", slug: "acme" }),
    users: async () => [],
    discover: async () => {
      if (opts.discoveryFails) throw new Error("scan failed");
      return { folders: [], boards: [] };
    },
    boardNames: async (_l: string, _c: unknown, ids: readonly string[]) => ids.map((id) => ({ id, name: id })),
    boards: async (l: string, _c: unknown, ids: readonly string[]) => {
      if (ctl.failReads) throw new ConnectorError({ kind: "transient", message: "fixed" });
      log.reads.push(`${l}:${ids.join(",")}`);
      const bad = new Set(opts.unreadable ?? []);
      return { boards: new Map(ids.filter((id) => !bad.has(id)).map((id) => [id, rawBoard(id)])), problems: new Map(ids.filter((id) => bad.has(id)).map((id) => [id, "unreadable"])), truncated: new Set(), dropped: new Map(), complexity: null };
    },
    subitemColumns: async () => [],
    itemPlaces: async () => [],
    updates: async () => [],
  } as unknown as MondayReads;
  const service = createTasksSnapshot({
    reads,
    settings: async (l) => ({ version: 1, monday: cfg[l] ?? null }),
    connection: async (l) => (opts.connected === false ? null : ({ id: `c-${l}`, lane_id: l, provider: "monday", status: opts.connStatus ?? "active" } as unknown as LaneBoundConnection)),
    calls: { add: async () => 0, today: async () => 0 },
    now: () => ctl.clock,
  });
  const client = {
    schema: () => ({
      rpc: async (fn: string, args: Record<string, unknown>) => {
        log.clients.add(client);
        if (fn === "allowed_lanes") return { data: (opts.views ?? ["projects"]).includes(args.p_view as string) ? ["AAA", "BBB"] : [], error: null };
        if (fn === "has_lane_role") return { data: (opts.ownerOf ?? ["AAA"]).includes(args.p_lane as string), error: null };
        if (fn === "tasks_portal_state") {
          log.rpc.push({ fn, args });
          if (opts.stateError) return { data: null, error: { message: "db down" } };
          return { data: { ranks: opts.savedRanks === undefined ? null : opts.savedRanks, task_priorities: {}, completed: {} }, error: null };
        }
        log.rpc.push({ fn, args });
        return opts.rpcError ? { data: null, error: { message: `boom ${A1} secret text` } } : { data: null, error: null };
      },
    }),
  };
  const routes = createTasksRoutes({
    guards: async () => ({
      requireLane: async (l: string) => {
        log.lanes.push(l);
        if (opts.laneError) throw opts.laneError;
        return { client, session: { userId: ME }, laneId: l } as never;
      },
    }),
    service,
    gate: async () => ({ limited: false, newsShown: true, visible: () => opts.moduleVisible !== false }),
    limiter: { take: () => 0 },
    portalLimiter: opts.limit === undefined ? { take: () => 0 } : { take: () => opts.limit as number },
  });
  const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void log.errors.push(a.join(" ")));
  void spy;
  const writes = () => log.rpc.filter((c) => c.fn !== "tasks_portal_state");
  return { routes, log, writes, ctl };
}

const JSON_SAME = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
const post = (body: unknown, lane = "AAA", headers: Record<string, string> = JSON_SAME, raw?: string) =>
  new Request(`http://localhost:3000/api/lanes/${lane}/tasks/portal`, { method: "POST", headers, body: raw ?? JSON.stringify(body) });
const bodyOf = async (r: Response) => (await r.json()) as Record<string, unknown>;
/** `known` is what the page held when the order was made; by default the boards of the order. */
const ranks = (order: string[], dashboard = "main", known: string[] = order) => ({ action: "set_ranks", dashboard, order, known });
const prio = (boardId: string, itemId: string, priority: string | null = "High") => ({ action: "set_task_priority", dashboard: "main", boardId, itemId, priority });
const done = (boardId: string, completed = true, dashboard = "main") => ({ action: "set_project_completed", dashboard, boardId, completed });

describe("who may write through the portal route", () => {
  it("a cross-site request, a missing JSON content type and a bad lane id are refused before anything is read", async () => {
    const { routes, log, writes } = setup();
    expect((await routes.portal(post(ranks([A1]), "AAA", { ...JSON_SAME, "sec-fetch-site": "cross-site" }), "AAA")).status).toBe(403);
    expect((await routes.portal(post(ranks([A1]), "AAA", { ...JSON_SAME, "sec-fetch-site": "same-site" }), "AAA")).status).toBe(403);
    const form = await routes.portal(post(ranks([A1]), "AAA", { "sec-fetch-site": "same-origin", "content-type": "text/plain" }), "AAA");
    expect(form.status).toBe(415);
    expect((await routes.portal(post(ranks([A1]), "AAA", { "sec-fetch-site": "same-origin" }), "AAA")).status).toBe(415);
    expect((await routes.portal(post(ranks([A1]), "aaa"), "aaa")).status).toBe(404);
    expect((await routes.portal(post(ranks([A1]), "../x"), "../x")).status).toBe(404);
    expect(log.lanes).toEqual([]);
    expect(log.reads).toEqual([]);
    expect(writes()).toEqual([]);
  });

  it("no session answers 401 and an AAL1 session (second factor missing) answers 403 mfa_required", async () => {
    const a = setup({ laneError: new AuthError("no_session") });
    expect((await a.routes.portal(post(ranks([A1])), "AAA")).status).toBe(401);
    const b = setup({ laneError: new AuthError("mfa_required") });
    const r = await b.routes.portal(post(ranks([A1])), "AAA");
    expect(r.status).toBe(403);
    expect(await bodyOf(r)).toEqual({ error: "mfa_required" });
    expect(a.log.reads.concat(b.log.reads)).toEqual([]);
    expect(a.writes().concat(b.writes())).toEqual([]);
  });

  it("a lane the person is not a member of is a plain 404 and writes nothing", async () => {
    const { routes, writes, log } = setup({ laneError: new AuthError("forbidden") });
    const r = await routes.portal(post(ranks([A1]), "BBB"), "BBB");
    expect(r.status).toBe(404);
    expect(await bodyOf(r)).toEqual({ error: "not_found" });
    expect(writes()).toEqual([]);
    expect(log.reads).toEqual([]);
  });

  it("a hidden projects module, a missing projects view and Monday not enabled are each a plain 404", async () => {
    const a = setup({ moduleVisible: false });
    expect((await a.routes.portal(post(ranks([A1])), "AAA")).status).toBe(404);
    const b = setup({ views: [] });
    expect((await b.routes.portal(post(ranks([A1])), "AAA")).status).toBe(404);
    const c = setup({ configs: configs({ AAA: null }) });
    expect((await c.routes.portal(post(ranks([A1])), "AAA")).status).toBe(404);
    const d = setup({ configs: configs({ AAA: mondaySchema.parse({ enabled: false }) }) });
    expect((await d.routes.portal(post(ranks([A1])), "AAA")).status).toBe(404);
    for (const x of [a, b, c, d]) expect(x.writes()).toEqual([]);
  });

  it("a person who is not an owner of the company is refused (403 not_owner) and nothing is read or written; the body cannot make anyone an owner", async () => {
    const { routes, writes, log } = setup({ ownerOf: [] });
    const r = await routes.portal(post({ ...ranks([A1]), isOwner: true, owner: true }), "AAA");
    expect(r.status).toBe(403);
    expect(await bodyOf(r)).toEqual({ error: "not_owner" });
    expect((await routes.portal(post(done(A1)), "AAA")).status).toBe(403);
    expect((await routes.portal(post(prio(A1, itemOf(A1))), "AAA")).status).toBe(403);
    expect(writes()).toEqual([]);
    expect(log.reads).toEqual([]);
  });

  it("an owner of one company cannot write the other company's rows with the other company's own route (not an owner there)", async () => {
    const { routes, writes } = setup({ ownerOf: ["AAA"] });
    for (const body of [ranks([B1]), prio(B1, itemOf(B1)), done(B1)]) expect((await routes.portal(post(body, "BBB"), "BBB")).status).toBe(403);
    expect(writes()).toEqual([]);
  });

  it("rate limited people get 429 with retry-after, before anything is read", async () => {
    const { routes, log } = setup({ limit: 9 });
    const r = await routes.portal(post(ranks([A1])), "AAA");
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("9");
    expect(log.reads).toEqual([]);
  });
});

describe("what the body may say", () => {
  it("a body over the size limit is refused unread (413), by its length header and by its real length", async () => {
    const { routes, writes } = setup();
    const huge = JSON.stringify({ ...ranks([A1]), pad: "x".repeat(5000) });
    expect((await routes.portal(post(null, "AAA", { ...JSON_SAME, "content-length": String(huge.length) }, huge), "AAA")).status).toBe(413);
    expect((await routes.portal(post(null, "AAA", JSON_SAME, huge), "AAA")).status).toBe(413);
    expect(writes()).toEqual([]);
  });

  it.each([
    ["not JSON", undefined, "{nope"],
    ["an unknown action", { action: "drop_table", dashboard: "main" }, undefined],
    ["an unknown key", { ...ranks([A1]), extra: 1 }, undefined],
    ["a board id with a leading zero", ranks(["0123"]), undefined],
    ["a board id that is not digits", ranks(["abc"]), undefined],
    ["a board id of more than 20 digits", ranks(["1".repeat(21)]), undefined],
    ["a board id that is a number", ranks([9000000001 as unknown as string]), undefined],
    ["a dashboard id with capitals", ranks([A1], "Main"), undefined],
    ["a dashboard id that is too long", ranks([A1], "a".repeat(41)), undefined],
    ["more than 50 ranked boards", ranks(Array.from({ length: 51 }, (_, i) => String(i + 1))), undefined],
    ["a duplicated board", ranks([A1, A2, A1]), undefined],
    ["a priority word that is not one of the four", prio(A1, itemOf(A1), "Urgent"), undefined],
    ["a completed flag that is not a boolean", { ...done(A1), completed: "yes" }, undefined],
    ["an item id with a leading zero", prio(A1, "0123"), undefined],
  ])("%s is refused with 400 bad_request and nothing is written", async (_name, body, raw) => {
    const { routes, writes } = setup();
    const r = await routes.portal(post(body, "AAA", JSON_SAME, raw), "AAA");
    expect(r.status).toBe(400);
    expect(await bodyOf(r)).toEqual({ error: "bad_request" });
    expect(writes()).toEqual([]);
  });

  it("exactly 50 ranked boards pass the size check (the live-list check then refuses ids that are not on the dashboard)", async () => {
    const { routes, writes } = setup();
    const r = await routes.portal(post(ranks(Array.from({ length: 50 }, (_, i) => String(i + 1)))), "AAA");
    expect(r.status).toBe(404);
    expect(writes()).toEqual([]);
  });
});

describe("the live dashboard decides which boards may be written", () => {
  it("an unknown dashboard is a plain 404", async () => {
    const { routes, writes } = setup();
    const r = await routes.portal(post(ranks([A1], "nope")), "AAA");
    expect(r.status).toBe(404);
    expect(await bodyOf(r)).toEqual({ error: "not_found" });
    expect(writes()).toEqual([]);
  });

  it("a board id that is not on the dashboard, a hidden board and a board of ANOTHER company are all 404 for each of the three writes, and nothing is written", async () => {
    const { routes, writes } = setup();
    for (const id of ["9000000099", HIDDEN, B1, A3 /* on another dashboard of this company */]) {
      for (const body of [ranks([A1, id]), prio(id, itemOf(id)), done(id)]) {
        const r = await routes.portal(post(body), "AAA");
        expect(r.status, `${JSON.stringify(body)}`).toBe(404);
        expect(await bodyOf(r)).toEqual({ error: "not_found" });
      }
    }
    expect(writes()).toEqual([]);
  });

  it("the same ids through the other company's route reach nothing of this one: AAA's boards are not on BBB's dashboard even for a person who owns both", async () => {
    const { routes, writes } = setup({ ownerOf: ["AAA", "BBB"] });
    for (const body of [ranks([A1]), prio(A1, itemOf(A1)), done(A1)]) expect((await routes.portal(post(body, "BBB"), "BBB")).status).toBe(404);
    expect(writes()).toEqual([]);
    // and each company's own board goes only to its own lane
    expect((await routes.portal(post(ranks([B1]), "BBB"), "BBB")).status).toBe(200);
    expect(writes().map((w) => w.args.p_lane)).toEqual(["BBB"]);
  });

  it("an owners-only dashboard: its owner may write it, anyone else is refused before the dashboard is even looked at", async () => {
    const owner = setup();
    expect((await owner.routes.portal(post(ranks([A3], "owners")), "AAA")).status).toBe(200);
    const member = setup({ ownerOf: [] });
    const r = await member.routes.portal(post(ranks([A3], "owners")), "AAA");
    expect(r.status).toBe(403);
    expect(member.writes()).toEqual([]);
    expect(member.log.reads).toEqual([]);
  });

  it("a task priority needs the item on that board in the snapshot, and refuses a board that has a Priority column", async () => {
    const { routes, writes } = setup();
    expect((await routes.portal(post(prio(A2, itemOf(A2))), "AAA")).status).toBe(400); // Priority column: its priority lives in Monday
    expect((await routes.portal(post(prio(A1, itemOf(A2))), "AAA")).status).toBe(404); // an item of another board
    expect((await routes.portal(post(prio(A1, "5555555555")), "AAA")).status).toBe(404); // an item that is nowhere
    expect(writes()).toEqual([]);
    expect((await routes.portal(post(prio(A1, itemOf(A1), "Critical")), "AAA")).status).toBe(200);
    expect(writes()).toEqual([{ fn: "tasks_set_task_priority", args: { p_lane: "AAA", p_board_id: A1, p_item_id: itemOf(A1), p_priority: "Critical" } }]);
  });

  it("Monday not connected (the live list cannot be known) is a fixed 503 with its own word and nothing is written", async () => {
    const { routes, writes } = setup({ connected: false });
    const r = await routes.portal(post(ranks([A1])), "AAA");
    expect(r.status).toBe(503);
    expect(await bodyOf(r)).toEqual({ error: "not_connected" });
    expect(writes()).toEqual([]);
  });
});

describe("the writes", () => {
  it("set_ranks calls core.tasks_save_ranks with this lane, the dashboard, the LIVE board list and the order of the body", async () => {
    const { routes, writes, log } = setup();
    const r = await routes.portal(post(ranks([A2, A1])), "AAA");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await bodyOf(r)).toEqual({ ok: true });
    expect(writes()).toEqual([{ fn: "tasks_save_ranks", args: { p_lane: "AAA", p_dashboard: "main", p_board_ids: [A1, A2], p_order: [A2, A1] } }]);
    expect(log.clients.size).toBe(1); // the person's own lane client from the guard, never another
  });

  it("an empty order clears the ranking; set_project_completed completes and reopens; a null priority clears", async () => {
    const { routes, writes } = setup();
    expect((await routes.portal(post(ranks([])), "AAA")).status).toBe(200);
    expect((await routes.portal(post(done(A1)), "AAA")).status).toBe(200);
    expect((await routes.portal(post(done(A1, false)), "AAA")).status).toBe(200);
    expect((await routes.portal(post(prio(A1, itemOf(A1), null)), "AAA")).status).toBe(200);
    expect(writes()).toEqual([
      { fn: "tasks_save_ranks", args: { p_lane: "AAA", p_dashboard: "main", p_board_ids: [A1, A2], p_order: [] } },
      { fn: "tasks_set_completed", args: { p_lane: "AAA", p_dashboard: "main", p_board_id: A1, p_completed: true } },
      { fn: "tasks_set_completed", args: { p_lane: "AAA", p_dashboard: "main", p_board_id: A1, p_completed: false } },
      { fn: "tasks_set_task_priority", args: { p_lane: "AAA", p_board_id: A1, p_item_id: itemOf(A1), p_priority: null } },
    ]);
  });

  it("a refusal from the database is a fixed 502 not_saved: no database text, no id in the answer", async () => {
    const { routes } = setup({ rpcError: true });
    const r = await routes.portal(post(done(A1)), "AAA");
    expect(r.status).toBe(502);
    const text = await r.text();
    expect(JSON.parse(text)).toEqual({ error: "not_saved" });
    expect(text).not.toMatch(/boom|secret|9000000001/);
  });

  it("makes no Monday call of its own: a cold cache is read once through the snapshot service, the next write and the next snapshot read use the cache, and the portal state is read fresh every time", async () => {
    const { routes, log, writes } = setup();
    expect((await routes.portal(post(ranks([A1])), "AAA")).status).toBe(200);
    expect(log.reads).toHaveLength(1); // one batch of boards for the dashboard
    expect((await routes.portal(post(done(A2)), "AAA")).status).toBe(200);
    expect(log.reads).toHaveLength(1);
    const snap = (qs: string) => routes.snapshot(new Request(`http://localhost:3000/api/lanes/AAA/tasks/snapshot${qs}`, { headers: { "sec-fetch-site": "same-origin" } }), "AAA");
    expect((await snap("?dashboard=main")).status).toBe(200);
    expect((await snap("?dashboard=main")).status).toBe(200);
    expect(log.reads).toHaveLength(1);
    expect(log.rpc.filter((c) => c.fn === "tasks_portal_state")).toHaveLength(3); // one per page read, plus the ranking's own check of the saved ranks before a ranking save: the portal state is never cached
    expect(writes()).toHaveLength(2);
  });

  it("the snapshot tells the page, per company and from the server, what the person may change", async () => {
    const owner = setup();
    const own = await (await owner.routes.snapshot(new Request("http://localhost:3000/api/lanes/AAA/tasks/snapshot?dashboard=main", { headers: { "sec-fetch-site": "same-origin" } }), "AAA")).json();
    expect(own).toMatchObject({ canRank: true, canComplete: true, taskPrioritiesSavable: true, ranksSavable: true, completedSavable: true });
    const viewer = setup({ ownerOf: [] });
    const other = await (await viewer.routes.snapshot(new Request("http://localhost:3000/api/lanes/AAA/tasks/snapshot?dashboard=main", { headers: { "sec-fetch-site": "same-origin" } }), "AAA")).json();
    expect(other).toMatchObject({ canRank: false, canComplete: false, taskPrioritiesSavable: false, ranksSavable: false, completedSavable: false });
  });
});

// ---------------------------------------------------------------- review fixes (S-M1, S-M2, S-L1, S-L5, C-M2, C-M4)

describe("a ranking save can never wipe the saved rank of a board Monday did not return (S-M1)", () => {
  it("one board is unreadable this minute and has a saved rank that the order leaves out: 503 unavailable and no write", async () => {
    const { routes, writes } = setup({ unreadable: [A2], savedRanks: { [A1]: 1, [A2]: 2 } });
    const r = await routes.portal(post(ranks([A1])), "AAA"); // the editor could not know A2's rank, so it is not in the order
    expect(r.status).toBe(503);
    expect(await bodyOf(r)).toEqual({ error: "unavailable" });
    expect(writes()).toEqual([]);
  });
  it("the same unreadable board with its rank kept in the order is saved; an unreadable board with no saved rank does not block", async () => {
    const a = setup({ unreadable: [A2], savedRanks: { [A1]: 1, [A2]: 2 } });
    expect((await a.routes.portal(post(ranks([A1, A2])), "AAA")).status).toBe(200);
    const b = setup({ unreadable: [A2], savedRanks: { [A1]: 1, [A2]: null } });
    expect((await b.routes.portal(post(ranks([A1])), "AAA")).status).toBe(200);
    const c = setup({ unreadable: [A2], savedRanks: null });
    expect((await c.routes.portal(post(ranks([A1])), "AAA")).status).toBe(200);
  });
  it("a failed check for new boards (the list may be incomplete): 503 and no write", async () => {
    const configsWithDiscovery = configs({ AAA: mondaySchema.parse({ enabled: true, discovery: true, workspaces: [{ id: "9200000001", discover: true }], dashboards: [dash("main", "Main", [A1, A2])] }) });
    const { routes, writes } = setup({ discoveryFails: true, configs: configsWithDiscovery, savedRanks: { [A1]: 1 } });
    const r = await routes.portal(post(ranks([A1])), "AAA");
    expect(r.status).toBe(503);
    expect(writes()).toEqual([]);
  });
  it("positive control: everything readable, the ranks with a saved rank left out of the order (removed on purpose) are saved", async () => {
    const { routes, writes } = setup({ savedRanks: { [A1]: 1, [A2]: 2 } });
    expect((await routes.portal(post(ranks([A2], "main", [A1, A2])), "AAA")).status).toBe(200);
    expect(writes()).toHaveLength(1);
  });
  it("(R-M1) a board that was unreadable on the page is readable at the route now: it has a saved rank, is in neither order nor known: 503, no write", async () => {
    const { routes, writes } = setup({ savedRanks: { [A1]: 1, [A2]: 2 } }); // the route's own snapshot holds A2, the page did not
    const r = await routes.portal(post(ranks([A1], "main", [A1])), "AAA");
    expect(r.status).toBe(503);
    expect(await bodyOf(r)).toEqual({ error: "unavailable" });
    expect(writes()).toEqual([]);
  });
  it("(R-M1) a board in known and left out of the order is removed on purpose (saved); known never reaches the database; ids of known that are not on the list are ignored", async () => {
    const { routes, writes } = setup({ savedRanks: { [A1]: 1, [A2]: 2 } });
    expect((await routes.portal(post(ranks([A1], "main", [A1, A2, "9999999999"])), "AAA")).status).toBe(200);
    expect(writes()).toEqual([{ fn: "tasks_save_ranks", args: { p_lane: "AAA", p_dashboard: "main", p_board_ids: [A1, A2], p_order: [A1] } }]);
    expect(JSON.stringify(writes())).not.toContain("known");
  });
  it("(R-M1) known is required, at most 500 ids, each a Monday id, without duplicates", async () => {
    const { routes, writes } = setup();
    const missing = { action: "set_ranks", dashboard: "main", order: [A1] };
    expect((await routes.portal(post(missing), "AAA")).status).toBe(400);
    const many = Array.from({ length: 501 }, (_, i) => String(i + 1));
    expect((await routes.portal(post(ranks([A1], "main", many)), "AAA")).status).toBe(400);
    expect((await routes.portal(post(ranks([A1], "main", Array.from({ length: 500 }, (_, i) => String(i + 1)))), "AAA")).status).not.toBe(400);
    expect((await routes.portal(post(ranks([A1], "main", ["0012"])), "AAA")).status).toBe(400);
    expect((await routes.portal(post(ranks([A1], "main", [A1, A1])), "AAA")).status).toBe(400);
    expect((await routes.portal(post({ ...ranks([A1]), known: "x" }), "AAA")).status).toBe(400);
    expect(writes().length).toBeLessThanOrEqual(1);
  });
  it("(S-M2) a portal state that cannot be read refuses every ranking save with 503, and nothing is written", async () => {
    const { routes, writes } = setup({ stateError: true });
    const r = await routes.portal(post(ranks([A1])), "AAA");
    expect(r.status).toBe(503);
    expect(await bodyOf(r)).toEqual({ error: "unavailable" });
    expect(writes()).toEqual([]);
  });
  it("completing a project needs no such check: the database closes the gap from the stored ranks, so an unreadable board is renumbered correctly", async () => {
    const { routes, writes } = setup({ unreadable: [A2], savedRanks: { [A1]: 1, [A2]: 2 } });
    expect((await routes.portal(post(done(A1)), "AAA")).status).toBe(200);
    expect(writes()).toEqual([{ fn: "tasks_set_completed", args: { p_lane: "AAA", p_dashboard: "main", p_board_id: A1, p_completed: true } }]);
  });
});

describe("the snapshot the route relies on (S-L5)", () => {
  const minutes = (n: number) => n * 60_000;
  it("a stale snapshot within 15 minutes is accepted; older than 15 minutes with Monday failing is a 503", async () => {
    const { routes, ctl, writes } = setup();
    expect((await routes.portal(post(ranks([A1])), "AAA")).status).toBe(200); // warms the cache
    ctl.failReads = true;
    ctl.clock += minutes(5); // not fresh any more, Monday fails: the stale entry is used
    expect((await routes.portal(post(ranks([A1])), "AAA")).status).toBe(200);
    ctl.clock += minutes(20);
    const r = await routes.portal(post(ranks([A1])), "AAA");
    expect(r.status).toBe(503);
    expect(await bodyOf(r)).toEqual({ error: "unavailable" });
    expect(writes()).toHaveLength(2);
  });
  it("a connection that needs a new token is refused with its own word", async () => {
    const { routes, writes } = setup({ connStatus: "reconnect_required" });
    const r = await routes.portal(post(ranks([A1])), "AAA");
    expect(r.status).toBe(503);
    expect(await bodyOf(r)).toEqual({ error: "reconnect_required" });
    expect(writes()).toEqual([]);
  });
});

describe("the request checks (S-L1, S-L5)", () => {
  it("an Origin header must be this request's own origin; none at all is accepted", async () => {
    const { routes } = setup();
    expect((await routes.portal(post(ranks([A1]), "AAA", { ...JSON_SAME, origin: "https://evil.test" }), "AAA")).status).toBe(403);
    expect((await routes.portal(post(ranks([A1]), "AAA", { ...JSON_SAME, origin: "http://localhost:3000.evil.test" }), "AAA")).status).toBe(403);
    expect((await routes.portal(post(ranks([A1]), "AAA", { ...JSON_SAME, origin: "http://localhost:3000" }), "AAA")).status).toBe(200);
    expect((await routes.portal(post(ranks([A1]), "AAA", JSON_SAME), "AAA")).status).toBe(200);
  });
  it("a request without Sec-Fetch-Site is accepted, as on the read routes: a browser always sends the header, so only a non-browser caller omits it, and the JSON content type still has to be right", async () => {
    const { routes } = setup();
    expect((await routes.portal(post(ranks([A1]), "AAA", { "content-type": "application/json" }), "AAA")).status).toBe(200);
  });
  it("an empty body and a body that is not JSON are 400", async () => {
    const { routes, writes } = setup();
    expect((await routes.portal(post(null, "AAA", JSON_SAME, ""), "AAA")).status).toBe(400);
    expect((await routes.portal(post(null, "AAA", JSON_SAME, "<html>"), "AAA")).status).toBe(400);
    expect(writes()).toEqual([]);
  });
  it("the log line of a refused database write holds the action word only: no id, no database text", async () => {
    const { routes, log } = setup({ rpcError: true });
    expect((await routes.portal(post(done(A1)), "AAA")).status).toBe(502);
    expect(log.errors).toEqual(["[api/tasks] portal write refused: set_project_completed"]);
  });
});

describe("the RPC argument names are the migration's own (C-M4)", () => {
  const sql = readFileSync(new URL("../../../supabase/core/supabase/migrations/20261216100000_tasks_monday.sql", import.meta.url), "utf8");
  const paramsOf = (fn: string): string[] => {
    const m = new RegExp(`create function core\\.${fn}\\(([^)]*)\\)`).exec(sql);
    expect(m, fn).not.toBeNull();
    return (m?.[1] ?? "").split(",").map((x) => x.trim().split(/\s+/)[0] ?? "");
  };
  it("each call of the handler names exactly the parameters of its function", async () => {
    const { routes, log } = setup();
    await routes.portal(post(ranks([A1])), "AAA");
    await routes.portal(post(prio(A1, itemOf(A1))), "AAA");
    await routes.portal(post(done(A1)), "AAA");
    await routes.snapshot(new Request("http://localhost:3000/api/lanes/AAA/tasks/snapshot?dashboard=main", { headers: { "sec-fetch-site": "same-origin" } }), "AAA");
    const used = (fn: string) => Object.keys(log.rpc.find((c) => c.fn === fn)?.args ?? {});
    for (const fn of ["tasks_save_ranks", "tasks_set_task_priority", "tasks_set_completed", "tasks_portal_state"]) expect(used(fn).sort(), fn).toEqual(paramsOf(fn).sort());
  });
});

describe("the fixed words of a refusal (C-M2)", () => {
  it("a non-owner, an ended session and a missing second factor each have their own word", async () => {
    const a = await setup({ ownerOf: [] }).routes.portal(post(ranks([A1])), "AAA");
    expect([a.status, await bodyOf(a)]).toEqual([403, { error: "not_owner" }]);
    const b = await setup({ laneError: new AuthError("no_session") }).routes.portal(post(ranks([A1])), "AAA");
    expect(b.status).toBe(401);
    const c = await setup({ laneError: new AuthError("mfa_required") }).routes.portal(post(ranks([A1])), "AAA");
    expect([c.status, await bodyOf(c)]).toEqual([403, { error: "mfa_required" }]);
  });
});
