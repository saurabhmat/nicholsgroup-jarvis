// The service-side database calls of Signal sending (T-397), through the lane's job client, each one lane-checked by the database function:
//   * `core.signal_actions_purge_connection`: closes a Signal connection's open actions (Disconnect). Proposed and approved actions become invalidated with their text purged; an executing one ends failed
//     / `reconcile_connection_disconnected` (it may have reached Signal). The number closed is returned (never an id or a text).
//   * `core.signal_action_recipient`: the conversation an approved or executing action goes to (kind, peer reference, title). The target never holds a number or a name, and the service role has no grant on the
//     message tables, so the writer reads the recipient here. The peer reference (an account id or a group id) is passed to the relay and nowhere else; the title is not used by the writer.
// Fixed error text only: the database's words are never passed on.
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import type { JobClientFor } from "../vault/tokens";

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LANE_ID = /^[A-Z]{1,8}$/;

export type SignalRecipient = { kind: "direct" | "group"; peerRef: string; title: string };

export interface SignalActionsStore {
  /** Closes the open Signal actions of one connection of the lane; how many. */
  purgeConnection(laneId: LaneId, connectionId: string): Promise<number>;
  /** The recipient of an approved or executing send, or null (unknown, another company, finished). */
  recipient(laneId: LaneId, actionId: string): Promise<SignalRecipient | null>;
}

export function createSignalActionsStore(clientFor: JobClientFor): SignalActionsStore {
  const rpc = async (laneId: LaneId): Promise<Rpc> => {
    const client = await clientFor(laneId);
    const core = client.schema("core");
    return core.rpc.bind(core) as unknown as Rpc;
  };
  return {
    async purgeConnection(laneId, connectionId) {
      try {
        if (typeof laneId !== "string" || !LANE_ID.test(laneId) || typeof connectionId !== "string" || !UUID.test(connectionId)) throw new Error("invalid");
        const { data, error } = await (await rpc(laneId))("signal_actions_purge_connection", { p_lane: laneId, p_connection: connectionId });
        if (error || typeof data !== "number" || !Number.isInteger(data) || data < 0) throw new Error("unavailable");
        return data;
      } catch {
        throw new ConnectorError({ kind: "transient", message: "The open Signal messages could not be closed" });
      }
    },
    async recipient(laneId, actionId) {
      try {
        if (typeof laneId !== "string" || !LANE_ID.test(laneId) || typeof actionId !== "string" || !UUID.test(actionId)) throw new Error("invalid");
        const { data, error } = await (await rpc(laneId))("signal_action_recipient", { p_lane: laneId, p_action: actionId });
        if (error || !Array.isArray(data)) throw new Error("unavailable");
        if (data.length === 0) return null;
        const r = data[0] as { kind?: unknown; peer_ref?: unknown; title?: unknown };
        if ((r.kind !== "direct" && r.kind !== "group") || typeof r.peer_ref !== "string" || r.peer_ref.length === 0) throw new Error("unreadable");
        return { kind: r.kind, peerRef: r.peer_ref, title: typeof r.title === "string" ? r.title : "" };
      } catch {
        throw new ConnectorError({ kind: "transient", message: "The Signal recipient could not be read" });
      }
    },
  };
}
