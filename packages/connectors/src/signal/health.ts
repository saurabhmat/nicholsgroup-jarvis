// The Signal health checks (T-394; spec 6.1, 9.1, 12).
//   - `createSignalBridgeCheck`: "Check now" on the Signal bridge card. Asks the relay for its health (one signed GET), reduces the answer to what the card shows (reachable, program version and age, the
//     instance, the queue, a fixed error code) and records it (`core.signal_bridge_health_put`). Nothing of a person or a message is in it. It never throws for a bridge problem: it reports it.
//   - `createSignalHealth`: the conn.token_health checker for a Signal connection (registered in health/index.ts): the relay's health for the connection's company, and what it says about THIS connection's account.
//     `unlinked` is `reconnect_required`; an unreachable bridge, a second instance, a failed program check or a program past 90 days is `degraded`. Read-only. The relay's words are never kept.
import type { LaneId } from "@nichols/core";
import type { HealthAnswer } from "@nichols/signal-wire";
import { toConnectorError } from "../contract/errors";
import type { LaneBoundConnection } from "../contract/lane-bound";
import type { HealthStatus } from "../contract/schemas";
import type { SignalClient } from "./client";
import type { SignalHealthStore } from "./health-store";
import { programAgeDays, programState, type SignalProgramState } from "./pure";

export type BridgeCheckResult = {
  reachable: boolean;
  checkedAt: string;
  programVersion: string | null;
  programReleasedOn: string | null;
  programAgeDays: number | null;
  programState: SignalProgramState | null;
  programCheckOk: boolean | null;
  instanceOk: boolean | null;
  queuePending: number | null;
  droppedTotal: number | null;
  /** A fixed code, null when the bridge answered. */
  errorCode: "unreachable" | "secret_mismatch" | "no_secrets" | "not_set_up" | "refused" | "unexpected_answer" | null;
};

/** The relay's code or the kind of the failure as one of our fixed codes. */
export function bridgeErrorCode(e: unknown): NonNullable<BridgeCheckResult["errorCode"]> {
  const err = toConnectorError(e);
  const code = err.info.provider_error_code;
  if (code === "bad_signature" || code === "stale_timestamp" || code === "unknown_lane" || code === "missing_header" || code === "bad_nonce" || code === "replayed_nonce" || code === "wrong_lane") return "secret_mismatch";
  switch (err.info.kind) {
    case "transient":
    case "timeout":
    case "rate_limited":
      return "unreachable";
    case "connection_unavailable":
      return err.info.message.includes("secrets are not created") ? "no_secrets" : "not_set_up";
    case "provider_error":
      return err.info.http_status === null || err.info.http_status === undefined ? "unexpected_answer" : "refused";
    default:
      return "refused";
  }
}

/** The reading and the relay's own answer (null when the bridge could not be read). The answer carries per-account states: server-side only, never sent to a browser. */
export type BridgeReading = { result: BridgeCheckResult; answer: HealthAnswer | null };

export function createSignalBridgeReading(deps: { client: Pick<SignalClient, "health">; store: SignalHealthStore; now?: () => number }) {
  const now = deps.now ?? Date.now;
  return async function read(laneId: LaneId): Promise<BridgeReading> {
    const at = now();
    let result: BridgeCheckResult;
    let answer: HealthAnswer | null = null;
    try {
      const h: HealthAnswer = await deps.client.health(laneId);
      answer = h;
      const age = programAgeDays(h.program_released_on, at);
      result = {
        reachable: true,
        checkedAt: new Date(at).toISOString(),
        programVersion: h.program_version,
        programReleasedOn: h.program_released_on,
        programAgeDays: age,
        programState: programState(age),
        programCheckOk: h.program_check_ok,
        instanceOk: h.instance_ok,
        queuePending: h.queue.pending,
        droppedTotal: h.queue.dropped_total,
        errorCode: null,
      };
    } catch (e) {
      result = { reachable: false, checkedAt: new Date(at).toISOString(), programVersion: null, programReleasedOn: null, programAgeDays: null, programState: null, programCheckOk: null, instanceOk: null, queuePending: null, droppedTotal: null, errorCode: bridgeErrorCode(e) };
    }
    try {
      await deps.store.put(laneId, { reachable: result.reachable, programVersion: result.programVersion, programReleasedOn: result.programReleasedOn, queuePending: result.queuePending, droppedTotal: result.droppedTotal, errorCode: result.errorCode });
    } catch {
      /* the card still shows this reading; the record is retried by the next check */
    }
    return { result, answer };
  };
}

export function createSignalBridgeCheck(deps: { client: Pick<SignalClient, "health">; store: SignalHealthStore; now?: () => number }) {
  const reading = createSignalBridgeReading(deps);
  return async function check(laneId: LaneId): Promise<BridgeCheckResult> {
    return (await reading(laneId)).result;
  };
}

export function createSignalHealth(deps: { client: Pick<SignalClient, "health">; guard: (laneId: LaneId, conn: unknown) => Promise<unknown>; now?: () => number }) {
  const now = deps.now ?? Date.now;
  return async function health(laneId: LaneId, conn: LaneBoundConnection<string>): Promise<HealthStatus> {
    const checked_at = new Date(now()).toISOString();
    try {
      await deps.guard(laneId, conn); // company, enabled, authoritative row: refused before any bridge call
      const h = await deps.client.health(laneId);
      const mine = h.accounts.find((a) => a.connection_id === conn.id);
      const tooOld = programState(programAgeDays(h.program_released_on, now())) === "too_old";
      if (mine?.state === "unlinked") return { ok: false, status: "reconnect_required", checked_at, provider_tid: null, error: null };
      const fine = h.instance_ok && h.program_check_ok && !tooOld && mine !== undefined && mine.state === "ok";
      return { ok: fine, status: fine ? "active" : "degraded", checked_at, provider_tid: null, error: null };
    } catch (e) {
      const err = toConnectorError(e);
      return { ok: false, status: err.info.kind === "reconnect_required" ? "reconnect_required" : "degraded", checked_at, provider_tid: null, error: err.toJSON() };
    }
  };
}

/** Whether the daily health job should skip a Signal connection: the company has no `signal` section or it is off (a choice, not a fault: nothing changes, nothing is raised). */
export function createSignalHealthSkip(deps: { settings: { read(laneId: LaneId): Promise<{ signal: { enabled: boolean } | null }> } }) {
  return async function skip(laneId: LaneId): Promise<boolean> {
    const view = await deps.settings.read(laneId);
    return view.signal === null || !view.signal.enabled;
  };
}
