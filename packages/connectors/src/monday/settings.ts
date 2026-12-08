// The company's `lane_config.monday` section and its version, read from ONE row of `core.lane_config_current` through the lane's job client (T-378; spec 5, 7.2). The version is part of every cache key
// (a new settings version is a new key). A section that fails the schema fails closed (never "absent"). Nothing else of the config reaches this module.
import type { LaneId } from "@nichols/core";
import { mondaySchema, type MondayConfig } from "@nichols/core/lane-config";
import { z } from "zod";
import { ConnectorError } from "../contract/errors";
import type { JobClientFor } from "../vault/tokens";

export type MondaySettingsView = {
  version: number;
  monday: MondayConfig | null;
  /** `approvals.monday_column_allowlist` (T-381, spec 5.3): when not empty it narrows the editable columns to these ids; it never widens the type list. Absent = none. */
  columnAllowlist?: readonly string[];
};
export interface MondaySettingsReader {
  /** The lane's Monday settings (null = no `monday` section) with the settings version they came from. Throws a ConnectorError when unreadable or malformed (fail closed). */
  read(laneId: LaneId): Promise<MondaySettingsView>;
}

const LANE_ID = /^[A-Z]{1,8}$/;
const view = z.object({ monday: mondaySchema.optional(), approvals: z.looseObject({ monday_column_allowlist: z.array(z.string().max(100)).max(500).optional() }).optional() });

export function createMondaySettingsReader(clientFor: JobClientFor): MondaySettingsReader {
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
      if (!parsed.success) throw new ConnectorError({ kind: "provider_error", message: "The lane's Monday settings are not valid" });
      const version = typeof row?.version === "number" && Number.isInteger(row.version) ? row.version : 0;
      return { version, monday: parsed.data.monday ?? null, columnAllowlist: parsed.data.approvals?.monday_column_allowlist ?? [] };
    },
  };
}
