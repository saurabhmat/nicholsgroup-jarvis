// The company's `lane_config.signal` section and its version, read from ONE row of `core.lane_config_current` through the lane's job client (T-394; spec 8.1, 13). One read: `signalSettings(laneId)`.
// A section that fails the schema fails closed (never "absent"). Nothing else of the config reaches this module.
import type { LaneId } from "@nichols/core";
import { signalSchema, type SignalConfig } from "@nichols/core/lane-config";
import { z } from "zod";
import { ConnectorError } from "../contract/errors";
import type { JobClientFor } from "../vault/tokens";

export type SignalSettingsView = { version: number; signal: SignalConfig | null };
export interface SignalSettingsReader {
  /** The company's Signal settings (null = no `signal` section) with the settings version. Throws a ConnectorError when unreadable or malformed (fail closed). */
  read(laneId: LaneId): Promise<SignalSettingsView>;
}

const LANE_ID = /^[A-Z]{1,8}$/;
const view = z.object({ signal: signalSchema.optional() });

export function createSignalSettingsReader(clientFor: JobClientFor): SignalSettingsReader {
  return {
    async read(laneId) {
      if (typeof laneId !== "string" || !LANE_ID.test(laneId)) throw new ConnectorError({ kind: "invalid_input", message: "A lane is required" });
      let client: Awaited<ReturnType<JobClientFor>>;
      try {
        client = await clientFor(laneId);
      } catch {
        throw new ConnectorError({ kind: "connection_unavailable", message: "Lane is not available for configuration access" });
      }
      let row: { version?: unknown; config?: unknown } | null;
      try {
        const { data, error } = await client.schema("core").from("lane_config_current").select("version, config").eq("lane_id", laneId).maybeSingle();
        if (error) throw error;
        row = data as { version?: unknown; config?: unknown } | null;
      } catch {
        throw new ConnectorError({ kind: "transient", message: "Lane configuration unavailable" });
      }
      const parsed = view.safeParse(row?.config === undefined || row?.config === null ? {} : row.config);
      if (!parsed.success) throw new ConnectorError({ kind: "provider_error", message: "The lane's Signal settings are not valid" });
      const version = typeof row?.version === "number" && Number.isInteger(row.version) ? row.version : 0;
      return { version, signal: parsed.data.signal ?? null };
    },
  };
}
