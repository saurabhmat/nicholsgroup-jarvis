// The database side of the purge job (T-042): the only SQL the job runs are these purge functions, each bound to a lane
// and called with the lane's job client (the lane router, wired in vault/index.ts). Nothing here deletes directly.
// Errors carry no detail: a failure is a failure (the cause could hold row data).
import type { LaneId } from "@nichols/core";
import type { JobClientFor } from "../vault/tokens";

export class RetentionStoreError extends Error {
  override readonly name = "RetentionStoreError";
  constructor() {
    super("retention purge unavailable");
  }
}

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string } | null }>;

export interface RetentionStore {
  /** comms.message_index_purge via core.retention_comms_purge: keeps `keepDays`, at most the lane policy. */
  purgeMessageIndex(laneId: LaneId, keepDays: number): Promise<number>;
  /** cal.event_index_purge via core.retention_cal_purge: keeps `keepDays` (30 to 180). */
  purgeEventIndex(laneId: LaneId, keepDays: number): Promise<number>;
  /** core.source_records_purge_bodies: deletes stored raw bodies when the lane policy has store_content_bodies off. */
  purgeSourceRecordBodies(laneId: LaneId): Promise<number>;
  /** core.connector_api_errors_purge (T-196): deletes the lane's connector API errors older than the fixed 90-day window in SQL. */
  purgeConnectorApiErrors(laneId: LaneId): Promise<number>;
  /** core.push_subscriptions_purge (T-068): deletes the lane's removed change-notification subscription rows older than the fixed 30 days in SQL. */
  purgePushSubscriptions(laneId: LaneId): Promise<number>;
  /** core.teams_chat_reads_purge (T-282): deletes the lane's Teams read markers untouched for a fixed 90 days and those of disconnected connections. */
  purgeTeamsChatReads(laneId: LaneId): Promise<number>;
  /** core.teams_activity_purge (T-289): deletes the activity rows of the lane's disconnected Teams connections. */
  purgeTeamsActivity(laneId: LaneId): Promise<number>;
  /** core.signal_purge (T-395): the Signal messages past their timer or retention, of disconnected connections or of a company that stopped keeping text, then empty conversations. Rows deleted (both tables). */
  purgeSignal(laneId: LaneId): Promise<number>;
}

export function createRetentionStore(clientFor: JobClientFor): RetentionStore {
  const call = async (laneId: LaneId, fn: string, args: Record<string, unknown>): Promise<number> => {
    try {
      const client = await clientFor(laneId);
      const core = client.schema("core");
      const { data, error } = await (core.rpc.bind(core) as unknown as Rpc)(fn, { p_lane: laneId, ...args });
      if (error) throw new RetentionStoreError();
      if (typeof data !== "number" || !Number.isInteger(data) || data < 0) throw new RetentionStoreError();
      return data;
    } catch {
      throw new RetentionStoreError();
    }
  };
  const keep = (days: number) => {
    if (!Number.isInteger(days) || days < 1) throw new RetentionStoreError();
    return `${String(days)} days`;
  };
  return {
    purgeMessageIndex: async (laneId, d) => call(laneId, "retention_comms_purge", { p_keep: keep(d) }),
    purgeEventIndex: async (laneId, d) => call(laneId, "retention_cal_purge", { p_keep: keep(d) }),
    purgeSourceRecordBodies: (laneId) => call(laneId, "source_records_purge_bodies", {}),
    purgeConnectorApiErrors: (laneId) => call(laneId, "connector_api_errors_purge", {}),
    purgePushSubscriptions: (laneId) => call(laneId, "push_subscriptions_purge", {}),
    purgeTeamsChatReads: (laneId) => call(laneId, "teams_chat_reads_purge", {}),
    purgeTeamsActivity: (laneId) => call(laneId, "teams_activity_purge", {}),
    async purgeSignal(laneId) {
      try {
        const client = await clientFor(laneId);
        const core = client.schema("core");
        const { data, error } = await (core.rpc.bind(core) as unknown as Rpc)("signal_purge", { p_lane: laneId });
        const d = data as { messages?: unknown; conversations?: unknown } | null;
        if (error || !d || typeof d.messages !== "number" || typeof d.conversations !== "number" || !Number.isInteger(d.messages) || !Number.isInteger(d.conversations) || d.messages < 0 || d.conversations < 0) throw new RetentionStoreError();
        return d.messages + d.conversations;
      } catch {
        throw new RetentionStoreError();
      }
    },
  };
}
