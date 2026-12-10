// The company's `signal` settings for the Messages pages (T-396), read through the PERSON's own session: the same `core.lane_config_current` row the module gate reads on every page (one read per request,
// shared through lib/lane-reads), parsed with the settings schema (`signalSchema`, strict). No connector, no job client, no secret: the Messages pages never need the bridge's secrets and read nothing from the bridge.
// Fails closed: an unreadable row or a `signal` section that fails the schema throws (the page says "could not be loaded"); no row and no section are "not set up".
import { signalSchema } from "@nichols/core/lane-config";
import type { LaneClient } from "@nichols/core/lane-router";
import { laneConfigRow } from "./lane-reads";
import type { SignalSettingsLite } from "./signal-connection";

type Db = Pick<LaneClient, "schema">;

export async function readSignalSettings(client: Db, laneId: string): Promise<SignalSettingsLite | null> {
  const { data, error } = await laneConfigRow(client, laneId);
  if (error) throw new Error("lane settings unavailable");
  const config = (data as { config?: unknown } | null)?.config;
  if (typeof config !== "object" || config === null || !("signal" in config) || (config as { signal?: unknown }).signal === undefined) return null;
  const parsed = signalSchema.safeParse((config as { signal: unknown }).signal);
  if (!parsed.success) throw new Error("signal settings not valid");
  const s = parsed.data;
  return { enabled: s.enabled, linkRoles: s.link_roles, maxAccounts: s.max_accounts_per_person, bridgeId: s.bridge.id, bridgeUrl: s.bridge.url, features: s.features, showInGroup: s.show_in_group, showInCompany: s.show_in_company };
}
