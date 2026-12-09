// The Signal connection rows a link creates and finishes (T-394; spec 9.3, 7.2), through the lane's job client. A link starts with a `pending` row owned by the person (its account id is the placeholder
// `pending:<connection id>`, spec 7.2), becomes `active` with the real account id and the two-digit number hint when the phone scans the code, and is deleted when the code expires or is cancelled.
// The database enforces the rest: one Signal account in one company (the D-23 index, 23505), the per-person limit (D0024), the owner-only and shape checks (23514). Database text is never passed on.
import { randomUUID } from "node:crypto";
import type { LaneId } from "@nichols/core";
import { ACCOUNT_IN_USE_MESSAGE, ConnectorError } from "../contract/errors";
import type { JobClientFor } from "../vault/tokens";
import { SIGNAL_LIMIT_MESSAGE, SIGNAL_PROVIDER } from "./constants";

export interface SignalLinkStore {
  /** Deletes the person's earlier pending rows (an abandoned link), then creates a new pending row. Returns its id. */
  createPending(laneId: LaneId, ownerUserId: string, features: { read: boolean; send: boolean }): Promise<string>;
  /** Number of the person's connections that count against the company limit (everything but `pending` and `disconnected`). */
  countUsable(laneId: LaneId, ownerUserId: string): Promise<number>;
  /** Pending -> active with the account id and the number hint. Refused with the fixed messages when the account is linked in another company (D-23) or the limit is reached. */
  activate(laneId: LaneId, connectionId: string, ownerUserId: string, aci: string, numberHint: string): Promise<void>;
  /** Deletes the person's own pending row (only a `pending` Signal row of that person in that company). */
  deletePending(laneId: LaneId, connectionId: string, ownerUserId: string): Promise<void>;
  /** `core.signal_actions_purge_connection` (T-397): closes the connection's open send actions (proposed and approved ones become invalidated with their text purged; an executing one ends failed, unknown outcome). How many. */
  purgeActions(laneId: LaneId, connectionId: string): Promise<number>;
  /** `comms.signal_disconnect`: deletes what was kept for the connection, closes its open actions, marks it disconnected. */
  disconnect(laneId: LaneId, connectionId: string): Promise<void>;
}

const LANE_ID = /^[A-Z]{1,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;

export function createSignalLinkStore(clientFor: JobClientFor): SignalLinkStore {
  async function client(laneId: LaneId, ownerUserId?: string, connectionId?: string) {
    if (typeof laneId !== "string" || !LANE_ID.test(laneId) || (ownerUserId !== undefined && !UUID.test(ownerUserId)) || (connectionId !== undefined && !UUID.test(connectionId))) {
      throw new ConnectorError({ kind: "invalid_input", message: "A lane, a person and a connection id are required" });
    }
    try {
      return await clientFor(laneId);
    } catch {
      throw new ConnectorError({ kind: "connection_unavailable", message: "Lane is not available for connection access" });
    }
  }
  const unavailable = () => new ConnectorError({ kind: "transient", message: "Connection store unavailable" });
  return {
    async createPending(laneId, ownerUserId, features) {
      const c = await client(laneId, ownerUserId);
      const id = randomUUID();
      try {
        const table = () => c.schema("core").from("connections");
        const cleared = await table().delete().eq("lane_id", laneId).eq("provider", SIGNAL_PROVIDER).eq("owner_user_id", ownerUserId).eq("status", "pending");
        if (cleared.error) throw cleared.error;
        const inserted = await table().insert({
          id,
          lane_id: laneId,
          provider: SIGNAL_PROVIDER,
          external_account_id: `pending:${id}`,
          status: "pending",
          owner_user_id: ownerUserId,
          created_by: ownerUserId,
          features: { signal_read: features.read, signal_send: features.send },
        });
        if (inserted.error) throw inserted.error;
        return id;
      } catch {
        throw unavailable();
      }
    },
    async countUsable(laneId, ownerUserId) {
      const c = await client(laneId, ownerUserId);
      try {
        const { count, error } = await c
          .schema("core")
          .from("connections")
          .select("id", { count: "exact", head: true })
          .eq("lane_id", laneId)
          .eq("provider", SIGNAL_PROVIDER)
          .eq("owner_user_id", ownerUserId)
          .not("status", "in", "(pending,disconnected)");
        if (error || typeof count !== "number") throw new Error("unavailable");
        return count;
      } catch {
        throw unavailable();
      }
    },
    async activate(laneId, connectionId, ownerUserId, aci, numberHint) {
      const c = await client(laneId, ownerUserId, connectionId);
      let failure: { code?: string; message?: string } | null = null;
      let updated = 0;
      try {
        const { data, error } = await c
          .schema("core")
          .from("connections")
          .update({ external_account_id: aci, status: "active", signal_number_hint: numberHint, features_checked_at: new Date().toISOString() })
          .eq("lane_id", laneId)
          .eq("id", connectionId)
          .eq("provider", SIGNAL_PROVIDER)
          .eq("owner_user_id", ownerUserId)
          .eq("status", "pending")
          .select("id");
        failure = error;
        updated = Array.isArray(data) ? data.length : 0;
      } catch {
        throw unavailable();
      }
      if (failure) {
        if (failure.code === "D0024") throw new ConnectorError({ kind: "forbidden", message: SIGNAL_LIMIT_MESSAGE });
        if (failure.code === "23505" && typeof failure.message === "string" && failure.message.includes("connections_one_lane_per_account")) throw new ConnectorError({ kind: "forbidden", message: ACCOUNT_IN_USE_MESSAGE });
        throw unavailable();
      }
      if (updated !== 1) throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
    },
    async deletePending(laneId, connectionId, ownerUserId) {
      const c = await client(laneId, ownerUserId, connectionId);
      try {
        const { error } = await c.schema("core").from("connections").delete().eq("lane_id", laneId).eq("id", connectionId).eq("provider", SIGNAL_PROVIDER).eq("owner_user_id", ownerUserId).eq("status", "pending");
        if (error) throw error;
      } catch {
        throw unavailable();
      }
    },
    async purgeActions(laneId, connectionId) {
      const c = await client(laneId, undefined, connectionId);
      try {
        const core = c.schema("core");
        const { data, error } = await (core.rpc.bind(core) as unknown as Rpc)("signal_actions_purge_connection", { p_lane: laneId, p_connection: connectionId });
        if (error || typeof data !== "number" || !Number.isInteger(data) || data < 0) throw new Error("unavailable");
        return data;
      } catch {
        throw unavailable();
      }
    },
    async disconnect(laneId, connectionId) {
      const c = await client(laneId, undefined, connectionId);
      try {
        const core = c.schema("core");
        const { error } = await (core.rpc.bind(core) as unknown as Rpc)("signal_disconnect", { p_lane: laneId, p_connection: connectionId });
        if (error) throw new Error("unavailable");
      } catch {
        throw unavailable();
      }
    },
  };
}
