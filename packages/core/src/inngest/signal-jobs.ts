import "server-only";
// signal.purge and signal.health (T-395; docs/specs/signal.md 12). The work itself (the database purge, the bridge health call, the connection status, the notices) is injected: core cannot import connectors;
// apps/web wires @nichols/connectors/signal-jobs. Every function takes a company (rule 1); an event carries the company code only.
//   - signal.purge: every 5 minutes. Step "plan" saves the served companies; each company runs in its own step, so a retry repeats only the companies that failed (the purge is an idempotent delete). One company
//     failing never stops the others; the run fails AFTER every company was tried, with company codes only in the message (no row data).
//   - signal.health: daily at 07:00 America/New_York and on request (`signal/health.requested`, one company). The schedule saves the served companies and sends one event per company (id per company and New York
//     day); the worker runs one company at a time (concurrency key = the company), with retries. A company without `signal.enabled` is skipped by the injected run.
import { NonRetriableError, type Inngest, type InngestFunction } from "inngest";
import { newYorkDay, signalHealthRequested } from "./events";

const LANE = /^[A-Z]{1,8}$/;

// ---------------------------------------------------------------- signal.purge
export type SignalPurgeDeps = {
  /** Deletes what the company's timers, retention or policy no longer allow. Rows deleted (counts only); skips a company with no `signal` section. */
  purgeLane: (laneId: string) => Promise<{ messages: number; conversations: number } | { skipped: "no_signal" }>;
  enabledLanes: () => readonly string[];
};
export const SIGNAL_PURGE_CRON = "*/5 * * * *";
export const SIGNAL_PURGE_RETRIES = 1;

type StepApi = { run: <T>(id: string, fn: () => T | Promise<T>) => Promise<T> };

/** The function body without Inngest, for tests. */
export async function handleSignalPurge(deps: SignalPurgeDeps, step: StepApi) {
  const lanes = await step.run("plan", () => [...new Set(deps.enabledLanes())].filter((l) => LANE.test(l)));
  const purged: Record<string, { messages: number; conversations: number } | { skipped: "no_signal" }> = {};
  const failed: string[] = [];
  for (const laneId of lanes) {
    try {
      purged[laneId] = await step.run(`purge-${laneId}`, () => deps.purgeLane(laneId));
    } catch {
      failed.push(laneId);
    }
  }
  if (failed.length > 0) throw new NonRetriableError(`signal.purge: failed for company(ies) ${failed.join(",")}`);
  return { lanes: lanes.length, purged };
}

export function signalPurgeFunction(inngest: Inngest, deps: SignalPurgeDeps): InngestFunction.Any {
  return inngest.createFunction({ id: "signal-purge", triggers: [{ cron: SIGNAL_PURGE_CRON }], retries: SIGNAL_PURGE_RETRIES }, async ({ step }) => handleSignalPurge(deps, step as unknown as StepApi));
}

// ---------------------------------------------------------------- signal.health
export type SignalHealthDeps = {
  /** One company's health run (the bridge's health, the connection status, the notices). Counts and states only. */
  runLane: (laneId: string) => Promise<{ skipped: "not_enabled" } | { skipped: null; notices: readonly string[]; statusChanges: number }>;
  enabledLanes: () => readonly string[];
  now?: () => Date;
};
/** 07:00 in New York, before the business day. */
export const SIGNAL_HEALTH_CRON = "TZ=America/New_York 0 7 * * *";
export const SIGNAL_HEALTH_RETRIES = 2;
export const SIGNAL_HEALTH_CONCURRENCY = { key: "event.data.laneId", limit: 1 } as const;

/** The per-company body without Inngest, for tests. */
export async function handleSignalHealth(deps: SignalHealthDeps, data: { laneId: string }) {
  // Events can reach Inngest without passing sendLaneEvent: validate again, echo nothing.
  const parsed = await signalHealthRequested.schema["~standard"].validate(data);
  if (parsed.issues) throw new NonRetriableError("signal.health: invalid event data");
  if (!deps.enabledLanes().includes(data.laneId)) return { skipped: "lane_not_served" as const };
  const r = await deps.runLane(data.laneId);
  return r.skipped === null ? { skipped: null, notices: r.notices.length, statusChanges: r.statusChanges } : { skipped: r.skipped };
}

export function signalHealthFunctions(inngest: Inngest, deps: SignalHealthDeps): InngestFunction.Any[] {
  const now = deps.now ?? (() => new Date());
  const schedule = inngest.createFunction({ id: "signal-health-schedule", triggers: [{ cron: SIGNAL_HEALTH_CRON }], retries: 2 }, async ({ step }) => {
    // The lanes and the day are saved in one step, so a retry across midnight reuses the same event ids.
    const plan = await step.run("plan", () => ({ lanes: [...new Set(deps.enabledLanes())].filter((l) => LANE.test(l)), day: newYorkDay(now()) }));
    if (plan.lanes.length === 0) return { lanes: 0 };
    await step.sendEvent(
      "fan-out",
      plan.lanes.map((laneId: string) => signalHealthRequested.create({ laneId }, { id: `signal-health:${laneId}:${plan.day}` })),
    );
    return { lanes: plan.lanes.length };
  });
  const worker = inngest.createFunction(
    { id: "signal-health-lane", triggers: [signalHealthRequested], retries: SIGNAL_HEALTH_RETRIES, concurrency: SIGNAL_HEALTH_CONCURRENCY },
    async ({ event, step }) => step.run("run", () => handleSignalHealth(deps, event.data)),
  );
  return [schedule, worker];
}
