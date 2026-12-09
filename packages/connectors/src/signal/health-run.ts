// The daily Signal health run (T-395; docs/specs/signal.md 6.1, 12), for ONE company: ask the bridge for its health (one signed GET), record the reading (`core.signal_bridge_health_put`), set each of the company's
// Signal connections `active`, `degraded` or `reconnect_required`, and raise content-free notices when something needs a person. It is also what "Check now" on the Signal bridge card runs, so the card and the job
// agree. The notice is an enum and ids only (no text, no name, no number, no account id): `unreachable`, `second_instance` (the bridge's instance lock is not held), `program_old` (75 days), `program_too_old`
// (90 days), `unlinked` (a connection's device was removed on the phone), `dropped_grew` (the bridge dropped events it could not deliver). The notice event's id is per company, reason, connection and day, so the same
// state never notifies twice on one day (spec 12). The run never starts an AI call, sends a message or changes a permission (rules 5 and 9); it reads the bridge and writes connection status and one health row.
import type { LaneId } from "@nichols/core";
import { connectorLog, type ConnectorLogger } from "../log/index";
import type { BridgeCheckResult, BridgeReading } from "./health";
import type { SignalIngestStore } from "./ingest-store";

export const SIGNAL_NOTICE_REASONS = ["unreachable", "second_instance", "program_old", "program_too_old", "unlinked", "dropped_grew"] as const;
export type SignalNoticeReason = (typeof SIGNAL_NOTICE_REASONS)[number];
export type SignalNotice = { laneId: LaneId; reason: SignalNoticeReason; connectionId?: string };

export type SignalHealthRunResult =
  | { skipped: "not_enabled" }
  | { skipped: null; result: BridgeCheckResult; notices: SignalNoticeReason[]; statusChanges: number };

export type SignalHealthRunDeps = {
  settings: { read(laneId: LaneId): Promise<{ signal: { enabled: boolean } | null }> };
  reading: (laneId: LaneId) => Promise<BridgeReading>;
  store: Pick<SignalIngestStore, "previousHealth" | "listConnections" | "setStatus">;
  /** Raises one notice (wired to an Inngest event with an id per company, reason, connection and day). A failure is logged and does not stop the run. */
  notify: (notice: SignalNotice) => Promise<void>;
  log?: ConnectorLogger;
};

export function createSignalHealthRun(deps: SignalHealthRunDeps) {
  const log = (deps.log ?? connectorLog).child({ provider: "signal" });
  return async function run(laneId: LaneId): Promise<SignalHealthRunResult> {
    const view = await deps.settings.read(laneId); // unreadable: the run fails and is retried
    if (view.signal === null || !view.signal.enabled) return { skipped: "not_enabled" };
    const clog = log.child({ laneId });

    let previousDropped: number | null = null;
    try {
      previousDropped = (await deps.store.previousHealth(laneId))?.droppedTotal ?? null;
    } catch {
      clog.warn("signal.health.previous_unreadable", {}); // no comparison this time
    }
    const { result, answer } = await deps.reading(laneId);
    const connections = await deps.store.listConnections(laneId);
    const mine = new Set(connections.map((c) => c.id));

    // ---- notices (the bridge's own words are never used: states and numbers only)
    const notices: SignalNotice[] = [];
    const tooOld = result.programState === "too_old";
    if (!result.reachable) notices.push({ laneId, reason: "unreachable" });
    else {
      if (result.instanceOk === false) notices.push({ laneId, reason: "second_instance" });
      if (result.programState === "warn") notices.push({ laneId, reason: "program_old" });
      if (tooOld) notices.push({ laneId, reason: "program_too_old" });
      if (previousDropped !== null && result.droppedTotal !== null && result.droppedTotal > previousDropped) notices.push({ laneId, reason: "dropped_grew" });
      for (const a of answer?.accounts ?? []) if (a.state === "unlinked" && mine.has(a.connection_id)) notices.push({ laneId, reason: "unlinked", connectionId: a.connection_id });
    }
    for (const n of notices) {
      try {
        await deps.notify(n);
      } catch {
        clog.error("signal.health.notice_failed", { reason: n.reason }); // the next run raises it again; nothing of the bridge's answer is logged
      }
    }

    // ---- connection status
    const impaired = !result.reachable || result.instanceOk === false || result.programCheckOk === false || tooOld;
    let statusChanges = 0;
    for (const c of connections) {
      const account = answer?.accounts.find((a) => a.connection_id === c.id);
      let change: { to: "active" | "degraded" | "reconnect_required"; from: ("active" | "degraded" | "reconnect_required")[] } | null = null;
      if (account?.state === "unlinked") change = { to: "reconnect_required", from: ["active", "degraded"] };
      else if (impaired) change = { to: "degraded", from: ["active"] };
      else if (account?.state === "ok") change = { to: "active", from: ["degraded"] };
      if (change && change.from.includes(c.status) && (await deps.store.setStatus(laneId, c.id, change.to, change.from))) statusChanges += 1;
    }
    clog.info("signal.health.done", { reachable: result.reachable, notices: notices.length, connections: connections.length, status_changes: statusChanges, error_code: result.errorCode });
    return { skipped: null, result, notices: notices.map((n) => n.reason), statusChanges };
  };
}
