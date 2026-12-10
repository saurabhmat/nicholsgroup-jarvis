// The Signal guard (T-394; spec 13). Every bridge call for a connection runs it FIRST, before any Vault read and before any request, in this order:
//   lane brand -> provider `signal` -> the authoritative row (same id, same lane, status) -> `signal.enabled` from ONE settings read -> the feature the call needs (on in the company's settings AND
//   on the connection) -> for a request made for a person, the row's OWNER is that person (`not_found`, the same answer as an unknown id, so another person's row is never revealed).
// The bridge's id and address come from the same settings read. It returns a `GuardedSignalConnection`, the only thing the client accepts, so no secret is read for a call that was not checked.
// `laneGuard` is the same for a call that is about the company's bridge and no connection (health).
import type { LaneId } from "@nichols/core";
import type { SignalConfig } from "@nichols/core/lane-config";
import { ConnectorError } from "../contract/errors";
import { assertLaneBound, type LaneBoundConnection } from "../contract/lane-bound";
import { LaneIdSchema, type ConnectionStatus } from "../contract/schemas";
import { SIGNAL_FEATURE_OFF_MESSAGE, SIGNAL_NOT_ENABLED_MESSAGE, SIGNAL_NOT_SET_UP_MESSAGE, SIGNAL_PROVIDER } from "./constants";
import type { SignalSettingsReader } from "./settings";

export type SignalConnection = LaneBoundConnection<typeof SIGNAL_PROVIDER>;
export type SignalBridge = { readonly id: string; readonly url: string };

export function assertSignalConnection(conn: { readonly provider: string }): asserts conn is SignalConnection {
  if (conn.provider !== SIGNAL_PROVIDER) throw new ConnectorError({ kind: "forbidden", message: "Connection belongs to another provider" });
}

declare const guardedBrand: unique symbol;
export type GuardedSignalConnection = {
  readonly laneId: LaneId;
  readonly conn: SignalConnection;
  readonly settings: SignalConfig;
  readonly settingsVersion: number;
  readonly bridge: SignalBridge;
  readonly [guardedBrand]: true;
};
export type GuardedSignalLane = {
  readonly laneId: LaneId;
  readonly settings: SignalConfig;
  readonly settingsVersion: number;
  readonly bridge: SignalBridge;
  readonly [guardedBrand]: true;
};
const approved = new WeakSet<object>();
export const isGuardedSignal = (v: unknown): boolean => typeof v === "object" && v !== null && approved.has(v);

/** What a call needs beyond "a Signal connection of this company". */
export type SignalRequirement = {
  /** The company feature the call needs: on in `signal.features` AND recorded on the connection (`signal_read`, `signal_send`). */
  feature?: "read" | "send" | null;
  /** The signed-in person a request is made for: the row's owner must be this user. Omitted only for jobs and health checks. */
  actorUserId?: string;
  /** A link in progress: the row is `pending`. */
  allowPending?: boolean;
  /** Disconnect: the row may be in any status but `disconnected` and the company may have paused Signal (a paused connection can still be unlinked). */
  forDisconnect?: boolean;
};

export type SignalGuardDeps = {
  /** The authoritative connection row (status, lane, provider, owner, features), read on every call. */
  connections: { load(laneId: LaneId, connectionId: string): Promise<LaneBoundConnection<string>> };
  settings: SignalSettingsReader;
};
export type SignalGuard = (laneId: LaneId, conn: unknown, requirement?: SignalRequirement) => Promise<GuardedSignalConnection>;
export type SignalLaneGuard = (laneId: LaneId) => Promise<GuardedSignalLane>;

const USABLE: ReadonlySet<ConnectionStatus> = new Set(["active", "degraded"]);

export function createSignalGuard(deps: SignalGuardDeps): SignalGuard {
  return async function guard(laneId, conn, requirement) {
    assertLaneBound(laneId, conn);
    assertSignalConnection(conn);
    const row = await deps.connections.load(laneId, conn.id);
    assertSignalConnection(row);
    if (row.id !== conn.id || row.lane_id !== laneId) throw new ConnectorError({ kind: "lane_mismatch", message: "Connection row does not match" });
    // a request made for a person reads only that person's own connection: checked before anything else about the row is said
    if (requirement?.actorUserId !== undefined && (row.owner_user_id ?? null) !== requirement.actorUserId) throw new ConnectorError({ kind: "not_found", message: "Connection not found" });

    const status = row.status;
    if (requirement?.forDisconnect) {
      if (status === "disconnected") throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
    } else if (!(USABLE.has(status) || (requirement?.allowPending === true && status === "pending"))) {
      if (status === "reconnect_required") throw new ConnectorError({ kind: "reconnect_required", message: "Connection needs to be reconnected" });
      throw new ConnectorError({ kind: "connection_unavailable", message: `Connection is ${status}` });
    }

    // ONE read of the company's Signal settings decides everything below
    const view = await deps.settings.read(laneId);
    if (view.signal === null) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NOT_SET_UP_MESSAGE });
    if (!view.signal.enabled && requirement?.forDisconnect !== true) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NOT_ENABLED_MESSAGE });
    const feature = requirement?.feature ?? null;
    if (feature !== null) {
      if (!view.signal.features.includes(feature)) throw new ConnectorError({ kind: "forbidden", message: SIGNAL_FEATURE_OFF_MESSAGE });
      if (row.features[`signal_${feature}`] !== true) throw new ConnectorError({ kind: "forbidden", message: SIGNAL_FEATURE_OFF_MESSAGE });
    }
    const guarded = Object.freeze({ laneId, conn: row, settings: view.signal, settingsVersion: view.version, bridge: Object.freeze({ id: view.signal.bridge.id, url: view.signal.bridge.url }) }) as unknown as GuardedSignalConnection;
    approved.add(guarded);
    return guarded;
  };
}

/** The same checks for a call about the company's bridge (no connection): the company brand, a `signal` section, `enabled`, and the bridge from settings. */
export function createSignalLaneGuard(deps: Pick<SignalGuardDeps, "settings"> & { allowPaused?: boolean }): SignalLaneGuard {
  return async function laneGuard(laneId) {
    if (!LaneIdSchema.safeParse(laneId).success) throw new ConnectorError({ kind: "invalid_input", message: "laneId is required" });
    const view = await deps.settings.read(laneId);
    if (view.signal === null) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NOT_SET_UP_MESSAGE });
    if (!view.signal.enabled && deps.allowPaused !== true) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NOT_ENABLED_MESSAGE });
    const guarded = Object.freeze({ laneId, settings: view.signal, settingsVersion: view.version, bridge: Object.freeze({ id: view.signal.bridge.id, url: view.signal.bridge.url }) }) as unknown as GuardedSignalLane;
    approved.add(guarded);
    return guarded;
  };
}
