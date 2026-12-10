// signal.purge (every 5 minutes) and signal.health (daily 07:00 New York, and on request) (T-395): one step per company, a failing company never stops the others, companies only (rule 1), no content in an event.
import { Inngest, NonRetriableError } from "inngest";
import { describe, expect, it, vi } from "vitest";
import { LANE_EVENTS, SIGNAL_ATTENTION_REASONS, newYorkDay, signalAttentionEventId, signalAttentionNeeded, signalHealthRequested } from "./events";
import {
  SIGNAL_HEALTH_CONCURRENCY,
  SIGNAL_HEALTH_CRON,
  SIGNAL_HEALTH_RETRIES,
  SIGNAL_PURGE_CRON,
  SIGNAL_PURGE_RETRIES,
  handleSignalHealth,
  handleSignalPurge,
  signalHealthFunctions,
  signalPurgeFunction,
} from "./signal-jobs";

const step = () => {
  const ids: string[] = [];
  return { ids, api: { run: async <T>(id: string, fn: () => T | Promise<T>) => (ids.push(id), fn()) } };
};
const client = () => new Inngest({ id: "test-app", isDev: true });
const optsOf = (fn: unknown) => JSON.parse(JSON.stringify((fn as { opts: unknown }).opts)) as Record<string, unknown>;
const CONN = "00000000-0000-4000-8000-000000000001";

describe("config", () => {
  it("signal.purge runs every 5 minutes", () => {
    expect(SIGNAL_PURGE_CRON).toBe("*/5 * * * *");
    const o = optsOf(signalPurgeFunction(client(), { purgeLane: async () => ({ messages: 0, conversations: 0 }), enabledLanes: () => ["AA"] }));
    expect(o.id).toBe("signal-purge");
    expect(o.triggers).toEqual([{ cron: SIGNAL_PURGE_CRON }]);
    expect(o.retries).toBe(SIGNAL_PURGE_RETRIES);
  });
  it("signal.health runs daily at 07:00 America/New_York and on the request event, one company at a time", () => {
    expect(SIGNAL_HEALTH_CRON).toBe("TZ=America/New_York 0 7 * * *");
    const [schedule, worker] = signalHealthFunctions(client(), { runLane: async () => ({ skipped: "not_enabled" }), enabledLanes: () => ["AA"] });
    expect(optsOf(schedule).triggers).toEqual([{ cron: SIGNAL_HEALTH_CRON }]);
    const w = optsOf(worker);
    expect(w.id).toBe("signal-health-lane");
    expect((w.triggers as { name?: string }[]).map((t) => t.name)).toEqual(["signal/health.requested"]);
    expect(w.retries).toBe(SIGNAL_HEALTH_RETRIES);
    expect(w.concurrency).toEqual(SIGNAL_HEALTH_CONCURRENCY);
    expect(SIGNAL_HEALTH_CONCURRENCY.key).toBe("event.data.laneId");
  });
});

describe("events (rule 1, rule 9)", () => {
  it("both are lane events: a missing or invalid company is refused", async () => {
    expect(LANE_EVENTS).toContain(signalAttentionNeeded);
    expect(LANE_EVENTS).toContain(signalHealthRequested);
    for (const event of [signalAttentionNeeded, signalHealthRequested]) {
      for (const data of [{}, { laneId: "aa" }, { laneId: "" }]) {
        await expect((event.create as (d: unknown) => { validate(): Promise<unknown> })(data).validate()).rejects.toThrow();
      }
    }
  });
  it("the notice holds a company, an enum and optionally a connection id: no field can carry text, a name or a number", async () => {
    const make = (d: unknown) => (signalAttentionNeeded.create as (d: unknown) => { validate(): Promise<unknown> })(d);
    for (const reason of SIGNAL_ATTENTION_REASONS) await expect(make({ laneId: "AA", reason }).validate()).resolves.toBeUndefined();
    await expect(make({ laneId: "AA", reason: "unlinked", connectionId: CONN }).validate()).resolves.toBeUndefined();
    await expect(make({ laneId: "AA", reason: "a free sentence" }).validate()).rejects.toThrow();
    await expect(make({ laneId: "AA", reason: "unlinked", connectionId: "+15555550100" }).validate()).rejects.toThrow();
    await expect(make({ laneId: "AA", reason: "unlinked", text: "x" }).validate()).rejects.toThrow();
    await expect(make({ laneId: "AA", reason: "unlinked", name: "x" }).validate()).rejects.toThrow();
  });
  it("the notice id is per company, reason, connection and New York day (the same state never notifies twice on one day)", () => {
    const evening = new Date("2026-12-10T03:30:00Z"); // 22:30 on Dec 9 in New York
    const nextMorning = new Date("2026-12-10T13:00:00Z");
    expect(newYorkDay(evening)).toBe("2026-12-09");
    expect(newYorkDay(nextMorning)).toBe("2026-12-10");
    expect(signalAttentionEventId("AA", "unlinked", CONN, evening)).toBe(`signal-attn:AA:unlinked:${CONN}:2026-12-09`);
    expect(signalAttentionEventId("AA", "unlinked", CONN, new Date("2026-12-09T20:00:00Z"))).toBe(signalAttentionEventId("AA", "unlinked", CONN, evening));
    expect(signalAttentionEventId("AA", "unreachable", undefined, evening)).toBe("signal-attn:AA:unreachable:company:2026-12-09");
    expect(signalAttentionEventId("BB", "unreachable", undefined, evening)).not.toBe(signalAttentionEventId("AA", "unreachable", undefined, evening));
    expect(signalAttentionEventId("AA", "unreachable", undefined, nextMorning)).not.toBe(signalAttentionEventId("AA", "unreachable", undefined, evening));
  });
});

describe("handleSignalPurge", () => {
  it("purges each served company once, in its own step, and reports counts", async () => {
    const purgeLane = vi.fn(async (l: string) => (l === "AA" ? { messages: 3, conversations: 1 } : { skipped: "no_signal" as const }));
    const s = step();
    await expect(handleSignalPurge({ purgeLane, enabledLanes: () => ["AA", "AA", "BB"] }, s.api)).resolves.toEqual({ lanes: 2, purged: { AA: { messages: 3, conversations: 1 }, BB: { skipped: "no_signal" } } });
    expect(s.ids).toEqual(["plan", "purge-AA", "purge-BB"]);
    expect(purgeLane.mock.calls.map((c) => c[0])).toEqual(["AA", "BB"]);
  });
  it("skips values that are not company codes", async () => {
    const seen: string[] = [];
    await handleSignalPurge({ purgeLane: async (l) => (seen.push(l), { messages: 0, conversations: 0 }), enabledLanes: () => ["AA", "aa; drop", ""] }, step().api);
    expect(seen).toEqual(["AA"]);
  });
  it("tries every company, then fails with company codes only", async () => {
    const purgeLane = vi.fn(async (l: string) => {
      if (l === "AA") throw new Error("row text that must not leak");
      return { messages: 1, conversations: 0 };
    });
    const e = (await handleSignalPurge({ purgeLane, enabledLanes: () => ["AA", "BB"] }, step().api).catch((x: unknown) => x)) as Error;
    expect(e).toBeInstanceOf(NonRetriableError);
    expect(e.message).toBe("signal.purge: failed for company(ies) AA");
    expect(e.message).not.toContain("leak");
    expect(purgeLane).toHaveBeenCalledTimes(2);
  });
});

describe("handleSignalHealth", () => {
  it("runs a served company and reports counts only", async () => {
    const runLane = vi.fn(async () => ({ skipped: null, notices: ["unreachable", "dropped_grew"], statusChanges: 2 }));
    await expect(handleSignalHealth({ runLane, enabledLanes: () => ["AA"] }, { laneId: "AA" })).resolves.toEqual({ skipped: null, notices: 2, statusChanges: 2 });
    expect(runLane).toHaveBeenCalledWith("AA");
  });
  it("a company that is not served is skipped without a call; a company without signal.enabled is reported as skipped", async () => {
    const runLane = vi.fn(async () => ({ skipped: "not_enabled" as const }));
    await expect(handleSignalHealth({ runLane, enabledLanes: () => ["AA"] }, { laneId: "BB" })).resolves.toEqual({ skipped: "lane_not_served" });
    expect(runLane).not.toHaveBeenCalled();
    await expect(handleSignalHealth({ runLane, enabledLanes: () => ["AA"] }, { laneId: "AA" })).resolves.toEqual({ skipped: "not_enabled" });
  });
  it("an event without a valid company is refused for good", async () => {
    const runLane = vi.fn();
    await expect(handleSignalHealth({ runLane, enabledLanes: () => ["AA"] }, { laneId: "aa" })).rejects.toBeInstanceOf(NonRetriableError);
    await expect(handleSignalHealth({ runLane, enabledLanes: () => ["AA"] }, {} as { laneId: string })).rejects.toBeInstanceOf(NonRetriableError);
    expect(runLane).not.toHaveBeenCalled();
  });
});
