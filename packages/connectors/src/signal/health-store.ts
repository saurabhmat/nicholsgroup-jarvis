// Records the company's last bridge health reading (T-394; spec 7.3): `core.signal_bridge_health_put` through the lane's job client. Numbers, a version, a date and a fixed error code only.
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import type { JobClientFor } from "../vault/tokens";

export type BridgeHealthRecord = { reachable: boolean; programVersion: string | null; programReleasedOn: string | null; queuePending: number | null; droppedTotal: number | null; errorCode: string | null };
export interface SignalHealthStore {
  put(laneId: LaneId, record: BridgeHealthRecord): Promise<void>;
}
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;

export function createSignalHealthStore(clientFor: JobClientFor): SignalHealthStore {
  return {
    async put(laneId, r) {
      if (typeof laneId !== "string" || !/^[A-Z]{1,8}$/.test(laneId)) throw new ConnectorError({ kind: "invalid_input", message: "A lane is required" });
      try {
        const client = await clientFor(laneId);
        const core = client.schema("core");
        const { error } = await (core.rpc.bind(core) as unknown as Rpc)("signal_bridge_health_put", {
          p_lane: laneId,
          p_reachable: r.reachable,
          p_program_version: r.programVersion,
          p_program_released_on: r.programReleasedOn,
          p_queue_pending: r.queuePending,
          p_dropped_total: r.droppedTotal,
          p_last_error_code: r.errorCode,
        });
        if (error) throw new Error("unavailable");
      } catch {
        throw new ConnectorError({ kind: "transient", message: "The Signal bridge health could not be recorded" });
      }
    },
  };
}
