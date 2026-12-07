// The Monday guard (T-378; spec 6.1 `guard.ts`, 6.4). Every Monday call for a connection runs it FIRST, before any Vault token read and before any request: lane-bound connection, provider `monday`,
// the authoritative row (same id, same lane, usable status), and `lane_config.monday.enabled` from ONE settings read. It returns a `GuardedMondayConnection`, the only thing the API client accepts, so a
// token is never read for a call that was not checked.
import type { LaneId } from "@nichols/core";
import type { MondayConfig } from "@nichols/core/lane-config";
import { ConnectorError } from "../contract/errors";
import { assertStatusUsable } from "../contract/guards";
import { assertLaneBound, type LaneBoundConnection } from "../contract/lane-bound";
import { MONDAY_PROVIDER } from "./constants";
import type { MondaySettingsReader } from "./settings";

export type MondayConnection = LaneBoundConnection<typeof MONDAY_PROVIDER>;
export const MONDAY_NOT_ENABLED_MESSAGE = "Monday is not enabled for this company";

export function assertMondayConnection(conn: { readonly provider: string }): asserts conn is MondayConnection {
  if (conn.provider !== MONDAY_PROVIDER) throw new ConnectorError({ kind: "forbidden", message: "Connection belongs to another provider" });
}

declare const guardedBrand: unique symbol;
export type GuardedMondayConnection = {
  readonly conn: MondayConnection;
  readonly settings: MondayConfig;
  readonly settingsVersion: number;
  /** `approvals.monday_column_allowlist` of the same settings read (empty = no narrowing). */
  readonly columnAllowlist: readonly string[];
  readonly [guardedBrand]: true;
};
const approved = new WeakSet<object>();

export type MondayGuardDeps = {
  /** The authoritative connection row, read on every call. */
  connections: { load(laneId: LaneId, connectionId: string): Promise<LaneBoundConnection<string>> };
  settings: MondaySettingsReader;
};
export type MondayGuard = (laneId: LaneId, conn: unknown) => Promise<GuardedMondayConnection>;

export function createMondayGuard(deps: MondayGuardDeps): MondayGuard {
  return async function guard(laneId, conn) {
    assertLaneBound(laneId, conn);
    assertMondayConnection(conn);
    const row = await deps.connections.load(laneId, conn.id);
    assertMondayConnection(row);
    if (row.id !== conn.id || row.lane_id !== laneId) throw new ConnectorError({ kind: "lane_mismatch", message: "Connection row does not match" });
    assertStatusUsable(row.status);
    const view = await deps.settings.read(laneId);
    if (view.monday === null || !view.monday.enabled) throw new ConnectorError({ kind: "connection_unavailable", message: MONDAY_NOT_ENABLED_MESSAGE });
    const guarded = Object.freeze({ conn: row, settings: view.monday, settingsVersion: view.version, columnAllowlist: view.columnAllowlist ?? [] }) as unknown as GuardedMondayConnection;
    approved.add(guarded);
    return guarded;
  };
}
