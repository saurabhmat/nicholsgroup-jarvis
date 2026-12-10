// The database side of the inbound Signal webhook, the purge job and the daily health job (T-395; spec 6.2, 7.4, 12), through the lane's job client (service role). Every call names the company.
// `core.signal_ingest` (the wrapper of comms.signal_ingest) is the ONLY place text is written; this module hands it the events and keeps nothing. Database text is never passed on: an error is a fixed class.
import type { LaneId } from "@nichols/core";
import type { JobClientFor } from "../vault/tokens";

/** A database failure (down, lane unavailable, an answer of the wrong shape). The message is fixed; the cause is dropped. The webhook answers 503 for it (the relay retries). */
export class SignalStoreError extends Error {
  override readonly name = "SignalStoreError";
  constructor() {
    super("signal store unavailable");
  }
}
/** `core.signal_ingest` refused: `inactive` (P0002: the connection is not an active Signal row of this company) or `malformed` (22023: the batch or an event does not fit the database's check). */
export class SignalIngestRefused extends Error {
  override readonly name = "SignalIngestRefused";
  constructor(readonly reason: "inactive" | "malformed") {
    super("signal ingest refused");
  }
}

export type IngestResult = { status: "ok" | "not_kept"; accepted: string[] };
export type PreviousHealth = { droppedTotal: number | null };
export type SignalConnectionRow = { id: string; status: "active" | "degraded" | "reconnect_required" };

export interface SignalIngestStore {
  /** The ids of the company's ACTIVE Signal connections (provider signal, status active, this company only). */
  activeConnectionIds(laneId: LaneId): Promise<string[]>;
  /** `core.signal_ingest`: one connection, 1 to 50 events. Throws SignalIngestRefused or SignalStoreError. */
  ingest(laneId: LaneId, connectionId: string, events: readonly unknown[]): Promise<IngestResult>;
  /** `core.signal_purge`: messages past their timer or retention, of disconnected connections or of a company that stopped keeping text, then empty conversations. How many rows went. */
  purge(laneId: LaneId): Promise<{ messages: number; conversations: number }>;
  /** `core.signal_bridge_health_get`: the previous bridge reading (null when none was recorded). */
  previousHealth(laneId: LaneId): Promise<PreviousHealth | null>;
  /** The company's Signal connections that the health job may change (active, degraded, reconnect_required). */
  listConnections(laneId: LaneId): Promise<SignalConnectionRow[]>;
  /** One conditional status change (only from the listed statuses). True when a row changed. */
  setStatus(laneId: LaneId, connectionId: string, to: "active" | "degraded" | "reconnect_required", from: readonly ("active" | "degraded" | "reconnect_required")[]): Promise<boolean>;
}

const LANE_ID = /^[A-Z]{1,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

export function createSignalIngestStore(clientFor: JobClientFor): SignalIngestStore {
  async function client(laneId: LaneId) {
    if (typeof laneId !== "string" || !LANE_ID.test(laneId)) throw new SignalStoreError();
    try {
      return await clientFor(laneId);
    } catch {
      throw new SignalStoreError();
    }
  }
  async function rpc(laneId: LaneId, fn: string, args: Record<string, unknown>): Promise<{ data: unknown; code: string | null }> {
    const c = await client(laneId);
    try {
      const core = c.schema("core");
      const { data, error } = await (core.rpc.bind(core) as unknown as Rpc)(fn, { p_lane: laneId, ...args });
      return { data, code: error ? (error.code ?? "unknown") : null };
    } catch {
      throw new SignalStoreError();
    }
  }
  return {
    async activeConnectionIds(laneId) {
      const c = await client(laneId);
      try {
        const { data, error } = await c.schema("core").from("connections").select("id").eq("lane_id", laneId).eq("provider", "signal").eq("status", "active").limit(1000);
        if (error || !Array.isArray(data)) throw new SignalStoreError();
        return data.map((r) => (r as { id: unknown }).id).filter((id): id is string => typeof id === "string" && UUID.test(id));
      } catch {
        throw new SignalStoreError();
      }
    },
    async ingest(laneId, connectionId, events) {
      if (!UUID.test(connectionId)) throw new SignalStoreError();
      const { data, code } = await rpc(laneId, "signal_ingest", { p_connection: connectionId, p_events: events });
      if (code === "P0002") throw new SignalIngestRefused("inactive");
      if (code === "22023") throw new SignalIngestRefused("malformed");
      if (code !== null) throw new SignalStoreError();
      const d = data as { status?: unknown; accepted?: unknown } | null;
      if (!d || (d.status !== "ok" && d.status !== "not_kept") || !Array.isArray(d.accepted) || !d.accepted.every((a) => typeof a === "string")) throw new SignalStoreError();
      return { status: d.status, accepted: d.accepted as string[] };
    },
    async purge(laneId) {
      const { data, code } = await rpc(laneId, "signal_purge", {});
      const d = data as { messages?: unknown; conversations?: unknown } | null;
      if (code !== null || !d || !isCount(d.messages) || !isCount(d.conversations)) throw new SignalStoreError();
      return { messages: d.messages, conversations: d.conversations };
    },
    async previousHealth(laneId) {
      const { data, code } = await rpc(laneId, "signal_bridge_health_get", {});
      if (code !== null) throw new SignalStoreError();
      const row = (Array.isArray(data) ? data[0] : data) as { dropped_total?: unknown } | null | undefined;
      if (row === null || row === undefined) return null;
      return { droppedTotal: isCount(row.dropped_total) ? row.dropped_total : null };
    },
    async listConnections(laneId) {
      const c = await client(laneId);
      try {
        const { data, error } = await c.schema("core").from("connections").select("id, status").eq("lane_id", laneId).eq("provider", "signal").in("status", ["active", "degraded", "reconnect_required"]).limit(1000);
        if (error || !Array.isArray(data)) throw new SignalStoreError();
        const out: SignalConnectionRow[] = [];
        for (const r of data as { id: unknown; status: unknown }[]) {
          if (typeof r.id === "string" && UUID.test(r.id) && (r.status === "active" || r.status === "degraded" || r.status === "reconnect_required")) out.push({ id: r.id, status: r.status });
        }
        return out;
      } catch {
        throw new SignalStoreError();
      }
    },
    async setStatus(laneId, connectionId, to, from) {
      if (!UUID.test(connectionId)) throw new SignalStoreError();
      const c = await client(laneId);
      try {
        const { data, error } = await c.schema("core").from("connections").update({ status: to }).eq("lane_id", laneId).eq("id", connectionId).eq("provider", "signal").in("status", [...from]).select("id");
        if (error) throw new SignalStoreError();
        return Array.isArray(data) && data.length > 0;
      } catch {
        throw new SignalStoreError();
      }
    },
  };
}
