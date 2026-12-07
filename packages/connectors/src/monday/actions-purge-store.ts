// The service-side closing of a Monday connection's open write actions (T-381): `core.monday_actions_purge_connection` through the lane's job client. Used by the Monday disconnect (the pattern of
// teams/actions-purge-store.ts): a proposed or approved `monday.*` action of the connection becomes invalidated with its content purged, and an executing one ends failed / reconcile_connection_disconnected
// (it may have reached Monday). Also: which created ids another action of the connection already recorded on its claim (ids only; `core.act_claimed_external_ids` is connection-scoped, not provider-specific).
// Fixed error text only; the number closed is returned (never an id or a value).
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import type { JobClientFor } from "../vault/tokens";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string } | null }>;

export interface MondayActionsStore {
  /** Closes the open Monday write actions of one connection of the lane; how many. */
  purgeConnection(laneId: LaneId, connectionId: string): Promise<number>;
  /** Of these Monday ids, the ones another action of the connection recorded on its claim. */
  claimedExternalIds(laneId: LaneId, connectionId: string, exceptActionId: string, ids: readonly string[]): Promise<string[]>;
}

export function createMondayActionsStore(clientFor: JobClientFor): MondayActionsStore {
  return {
    async purgeConnection(laneId, connectionId) {
      try {
        const client = await clientFor(laneId);
        const core = client.schema("core");
        const { data, error } = await (core.rpc.bind(core) as unknown as Rpc)("monday_actions_purge_connection", { p_lane: laneId, p_connection: connectionId });
        if (error || typeof data !== "number" || !Number.isInteger(data) || data < 0) throw new Error("unavailable");
        return data;
      } catch {
        throw new ConnectorError({ kind: "transient", message: "The open Monday changes could not be closed" });
      }
    },
    async claimedExternalIds(laneId, connectionId, exceptActionId, ids) {
      try {
        const client = await clientFor(laneId);
        const core = client.schema("core");
        const { data, error } = await (core.rpc.bind(core) as unknown as Rpc)("act_claimed_external_ids", { p_lane: laneId, p_connection: connectionId, p_except: exceptActionId, p_ids: [...ids] });
        if (error || !Array.isArray(data) || !data.every((x) => typeof x === "string")) throw new Error("unavailable");
        return data as string[];
      } catch {
        throw new ConnectorError({ kind: "transient", message: "The earlier Monday changes could not be checked" });
      }
    },
  };
}
