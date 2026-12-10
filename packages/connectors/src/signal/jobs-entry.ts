import "server-only";
// `@nichols/connectors/signal-jobs` (T-395): the two Signal jobs of the Inngest route, and nothing else (the route is the only caller). Both take the company (rule 1).
//   - `purgeSignalLane`: `core.signal_purge` for a company that has a `signal` section (enabled or not: turning Signal off must not leave kept text behind). The database function deletes rows past their timer or
//     retention, every row of a disconnected connection, and every row when the company's policy no longer keeps text.
//   - `runSignalHealth`: the daily health run (bridge health, connection status, notices). A company without `signal.enabled` is skipped.
import type { LaneId } from "@nichols/core";
import { signalIngestStore } from "../vault/index";
import { settingsReader, signalHealthRun } from "./wiring";

export async function purgeSignalLane(laneId: LaneId): Promise<{ messages: number; conversations: number } | { skipped: "no_signal" }> {
  const view = await settingsReader.read(laneId);
  if (view.signal === null) return { skipped: "no_signal" };
  return signalIngestStore.purge(laneId);
}

export async function runSignalHealth(laneId: LaneId) {
  const r = await signalHealthRun(laneId);
  return r.skipped !== null ? { skipped: r.skipped } : { skipped: null, notices: r.notices, statusChanges: r.statusChanges };
}
