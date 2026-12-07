// The daily call counter (T-378; spec 7.5): `core.monday_calls_add` and `core.monday_calls_today` through the lane's job client (service role). Counts only: no task, board or person. Called by the app
// server AFTER the route has checked the person's session, membership and view (the functions are executable by service_role only). A failure is a fixed ConnectorError; the caller treats the counter as
// best effort (a read that cannot be counted is still served, and the next fetch counts again).
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import type { JobClientFor } from "../vault/tokens";

export interface MondayCallStore {
  /** Adds `calls` (0..1000) to today's (UTC) count of the company; resolves the new total. */
  add(laneId: LaneId, calls: number): Promise<number>;
  /** Today's (UTC) count of the company. */
  today(laneId: LaneId): Promise<number>;
}

const LANE_ID = /^[A-Z]{1,8}$/;

export function createMondayCallStore(clientFor: JobClientFor): MondayCallStore {
  type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  async function rpc(laneId: LaneId, fn: string, args: Record<string, unknown>): Promise<number> {
    if (typeof laneId !== "string" || !LANE_ID.test(laneId)) throw new ConnectorError({ kind: "invalid_input", message: "A lane is required" });
    try {
      const client = await clientFor(laneId);
      const schema = client.schema("core");
      const { data, error } = await (schema.rpc.bind(schema) as unknown as Rpc)(fn, args);
      if (error || typeof data !== "number" || !Number.isInteger(data)) throw new Error("bad answer");
      return data;
    } catch {
      throw new ConnectorError({ kind: "transient", message: "The Monday call counter is unavailable" });
    }
  }
  return {
    async add(laneId, calls) {
      if (!Number.isInteger(calls) || calls < 0 || calls > 1000) throw new ConnectorError({ kind: "invalid_input", message: "The call count is not valid" });
      return rpc(laneId, "monday_calls_add", { p_lane: laneId, p_calls: calls });
    },
    async today(laneId) {
      return rpc(laneId, "monday_calls_today", { p_lane: laneId });
    },
  };
}
