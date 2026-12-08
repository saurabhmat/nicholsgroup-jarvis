// T-170 (security suite). T-382 (C1, S5, S6): the snapshot route's guarded `after=<instant>` (an answer fetched no earlier than the person's last save), the per-company drop of cached answers, `mondayUser` only for a person who may edit,
// and the editing facts (never read for a non-owner; a read that throws is the "unavailable" state). The real snapshot service and cache, the Monday reads faked. Synthetic data only.
import { describe, expect, it } from "vitest";
import { mondaySchema, type MondayConfig } from "@nichols/core/lane-config";
import type { LaneBoundConnection, MondayReads } from "@nichols/connectors/monday-reader";
import type { MondayEditingFacts } from "@nichols/approvals/server";
import { createTasksRoutes } from "@/lib/tasks-api";
import { createTasksSnapshot } from "@/lib/tasks-snapshot";

const ME = "00000000-0000-4000-8000-0000000000aa";
const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);
const FACTS: MondayEditingFacts = { approvalsLive: true, writeActionsAllowed: ["monday"], storeOutboundDrafts: true, connected: true, stepUpMaxAgeS: 300 };
const config = (): MondayConfig =>
  mondaySchema.parse({ enabled: true, dashboards: [{ id: "main", name: "Main", sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: [{ id: "9000000001", name: "One" }] }] }] }] });
const rawBoard = (id: string) => ({ id, name: `Board ${id}`, columns: [], groups: [{ id: "g", title: "G", color: "#fff" }], items: [{ id: `${id}1`, name: "Task", updatedAt: "2026-12-07T10:00:00Z", groupId: "g", values: {}, subitems: [] }] });

function setup(opts: { owner?: boolean; facts?: () => Promise<MondayEditingFacts>; mfaAgeS?: number } = {}) {
  const clock = { t: T0 };
  const log = { reads: 0, facts: 0, discovers: 0, readStarts: [] as number[] };
  /** `used`: the calls counted today. `hold`: the next board read waits for it (a read still in flight). */
  const world = { used: 0, hold: null as Promise<void> | null };
  const reads = {
    me: async () => ({ userId: "1", userName: "Robot User", accountId: "2", slug: "acme" }),
    users: async () => [],
    discover: async () => (log.discovers++, { folders: [], boards: [] }),
    boardNames: async (_l: string, _c: unknown, ids: readonly string[]) => ids.map((id) => ({ id, name: id })),
    boards: async (_l: string, _c: unknown, ids: readonly string[]) => {
      log.reads++;
      log.readStarts.push(clock.t);
      const wait = world.hold;
      world.hold = null;
      if (wait) await wait;
      return { boards: new Map(ids.map((id) => [id, rawBoard(id)])), problems: new Map(), truncated: new Set(), dropped: new Map(), complexity: null };
    },
    subitemColumns: async () => [],
    itemPlaces: async () => [],
    updates: async () => [],
  } as unknown as MondayReads;
  const service = createTasksSnapshot({
    reads,
    settings: async () => ({ version: 1, monday: config() }),
    connection: async (l) => ({ id: `c-${l}`, lane_id: l, provider: "monday", status: "active" }) as unknown as LaneBoundConnection,
    calls: { add: async () => 0, today: async () => world.used },
    now: () => clock.t,
  });
  const client = {
    schema: () => ({
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === "allowed_lanes") return { data: args.p_view === "projects" ? ["PKG"] : [], error: null };
        if (fn === "has_lane_role") return { data: opts.owner !== false, error: null };
        if (fn === "tasks_portal_state") return { data: { ranks: null, task_priorities: {}, completed: {} }, error: null };
        return { data: null, error: null };
      },
    }),
  };
  const routes = createTasksRoutes({
    guards: async () => ({ requireLane: async (l: string) => ({ client, session: { userId: ME, mfaVerifiedAt: Math.floor(clock.t / 1000) - (opts.mfaAgeS ?? 10) }, laneId: l }) as never }),
    service,
    gate: async () => ({ limited: false, newsShown: true, visible: () => true }),
    limiter: { take: () => 0 },
    facts: async () => {
      log.facts += 1;
      return opts.facts ? opts.facts() : FACTS;
    },
    now: () => clock.t,
  });
  const get = (qs = "") => routes.snapshot(new Request(`http://localhost:3000/api/lanes/PKG/tasks/snapshot${qs}`, { headers: { "sec-fetch-site": "same-origin" } }), "PKG");
  const iso = (ms: number) => new Date(ms).toISOString();
  return { clock, log, get, iso, service, world, budget: config().daily_call_budget };
}
const body = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe("after=<instant>: an answer fetched no earlier than the person's last save", () => {
  it("a cached answer from before the instant is read again (once); an answer from after it is not", async () => {
    const s = setup();
    await s.get();
    expect(s.log.reads).toBe(1);
    s.clock.t = T0 + 30_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 10_000))}`);
    expect(s.log.reads).toBe(2);
    s.clock.t = T0 + 31_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 10_000))}`);
    expect(s.log.reads).toBe(2); // the entry now was fetched after the instant
    expect((await body(await s.get(`?after=${encodeURIComponent(s.iso(T0 + 10_000))}`))).fetchedAt).toBe(s.iso(T0 + 30_000));
  });
  it("an entry younger than 15 seconds is never read again because of it (a floor against a loop); at 15 seconds it is", async () => {
    const s = setup();
    await s.get();
    s.clock.t = T0 + 14_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 13_000))}`);
    expect(s.log.reads).toBe(1);
    s.clock.t = T0 + 15_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 14_000))}`);
    expect(s.log.reads).toBe(2);
    // Worst case of forced reads: one per 15 s per dashboard = 4 a minute, however often the page asks.
    for (let t = 15_000; t < 75_000; t += 1000) {
      s.clock.t = T0 + t;
      await s.get(`?after=${encodeURIComponent(s.iso(s.clock.t))}`);
    }
    expect(s.log.reads).toBeLessThanOrEqual(2 + 4);
  });
  it("refresh=1 with after inside the 30 s Refresh window reads nothing (after is not a way around the Refresh limit)", async () => {
    const s = setup();
    await s.get("?refresh=1");
    expect(s.log.reads).toBe(1);
    s.clock.t = T0 + 20_000;
    for (let i = 0; i < 3; i += 1) await s.get(`?refresh=1&after=${encodeURIComponent(s.iso(T0 + 19_000))}`);
    expect(s.log.reads).toBe(1);
  });
  it("in the reduced state (80% of the budget) after forces nothing; with the budget used up it forces nothing", async () => {
    const s = setup();
    await s.get();
    s.world.used = Math.floor(s.budget * 0.85);
    s.clock.t = T0 + 30_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 20_000))}`);
    expect(s.log.reads).toBe(1);
    s.world.used = s.budget + 5;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 20_000))}`);
    expect(s.log.reads).toBe(1);
  });
  it("an owner whose editing is locked (the step-up window is over) forces nothing", async () => {
    const s = setup({ mfaAgeS: 3600 });
    await s.get();
    s.clock.t = T0 + 30_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 20_000))}`);
    expect(s.log.reads).toBe(1);
  });
  it("a read forced by after is not a Refresh: the discovery cache is not re-run and the Refresh clock is not touched", async () => {
    const s = setup();
    await s.get();
    const discovered = s.log.discovers;
    s.clock.t = T0 + 20_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 10_000))}`);
    expect(s.log.reads).toBe(2);
    expect(s.log.discovers).toBe(discovered);
    const r = await body(await s.get("?refresh=1")); // a real Refresh right after is not "just refreshed": the forced read did not use the window
    expect(r.justRefreshed).not.toBe(true);
    expect(s.log.reads).toBe(3);
  });
  it("a person who may not edit sends it on every call: zero extra Monday reads", async () => {
    const s = setup({ owner: false });
    await s.get();
    for (let i = 1; i <= 5; i += 1) {
      s.clock.t = T0 + i * 6000;
      expect((await s.get(`?after=${encodeURIComponent(s.iso(s.clock.t - 1000))}`)).status).toBe(200);
    }
    expect(s.log.reads).toBe(1);
  });
  it("a company where editing is switched off ignores it too", async () => {
    const s = setup({ facts: async () => ({ ...FACTS, approvalsLive: false }) });
    await s.get();
    s.clock.t = T0 + 30_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 10_000))}`);
    expect(s.log.reads).toBe(1);
  });
  it("a value that is not an instant is a 400; one older than 10 minutes is ignored; one in the future is clamped to now", async () => {
    const s = setup();
    await s.get();
    expect((await s.get("?after=yesterday")).status).toBe(400);
    expect((await s.get("?after=1&after=2")).status).toBe(400);
    s.clock.t = T0 + 30_000;
    await s.get(`?after=${encodeURIComponent(s.iso(T0 - 11 * 60_000))}`); // too old: ignored
    expect(s.log.reads).toBe(1);
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 3_600_000))}`); // future: now
    expect(s.log.reads).toBe(2);
    await s.get(`?after=${encodeURIComponent(s.iso(T0 + 3_600_000))}`); // the entry is as new as "now"
    expect(s.log.reads).toBe(2);
  });
  it("a save with the budget used up keeps the last snapshot for the next viewer, marked stale (the entry is marked, not deleted)", async () => {
    const s = setup();
    await s.get();
    s.world.used = s.budget + 1;
    s.service.invalidateAnswers("PKG" as never);
    s.clock.t = T0 + 5000;
    const r = await body(await s.get());
    expect(r.state).toBe("ok");
    expect(r.stale).toMatchObject({ kind: "budget" });
    expect(r.fetchedAt).toBe(s.iso(T0));
    expect(s.log.reads).toBe(1);
  });
  it("the answer's time is when its read STARTED; a read that was in flight when the save ended is answered but never cached", async () => {
    const s = setup();
    let release: () => void = () => undefined;
    s.world.hold = new Promise<void>((r) => (release = r));
    const first = s.get();
    await new Promise((r) => setTimeout(r, 30));
    s.clock.t = T0 + 5000;
    s.service.invalidateAnswers("PKG" as never); // the save ended while the read was out
    release();
    const a = await body(await first);
    expect(a.fetchedAt).toBe(s.iso(T0)); // the start, not the end
    await s.get(); // nothing was cached: this reads again
    expect(s.log.reads).toBe(2);
    await s.get(); // this one was stored
    expect(s.log.reads).toBe(2);
  });
  it("an after request that joined a read started before `after` reads once more and gets data read after it", async () => {
    const s = setup();
    let release: () => void = () => undefined;
    s.world.hold = new Promise<void>((r) => (release = r));
    const first = s.get();
    await new Promise((r) => setTimeout(r, 30));
    s.clock.t = T0 + 5000;
    const second = s.get(`?after=${encodeURIComponent(s.iso(T0 + 4000))}`);
    await new Promise((r) => setTimeout(r, 30));
    release();
    await first;
    const b = await body(await second);
    expect(s.log.reads).toBe(2);
    expect(Date.parse(b.fetchedAt as string)).toBeGreaterThanOrEqual(T0 + 4000);
    expect(s.log.readStarts).toEqual([T0, T0 + 5000]);
  });
  it("when the cache of the company is marked (after a save) the next read goes to Monday, and only for that company", async () => {
    const s = setup();
    await s.get();
    s.service.invalidateAnswers("PKG" as never);
    await s.get();
    expect(s.log.reads).toBe(2);
    s.service.invalidateAnswers("OTH" as never);
    await s.get();
    expect(s.log.reads).toBe(2);
  });
});

describe("what a person who may not edit is told (S5, S6)", () => {
  it("`mondayUser` only for a person who may edit; the editing facts are never read for a non-owner", async () => {
    const owner = setup();
    expect((await body(await owner.get())).mondayUser).toBe("Robot User");
    const viewer = setup({ owner: false });
    const b = await body(await viewer.get());
    expect(b.mondayUser).toBeUndefined();
    expect(viewer.log.facts).toBe(0);
    expect(b.editing).toMatchObject({ allowed: false, reason: "not_owner" });
  });
  it("facts that cannot be read are the 'unavailable' state, not 'switched off', and no mondayUser", async () => {
    const s = setup({ facts: async () => { throw new Error("down"); } });
    const b = await body(await s.get());
    expect(b.editing).toMatchObject({ allowed: false, reason: "unavailable" });
    expect(b.mondayUser).toBeUndefined();
  });
});
