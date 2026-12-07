// `me` for the stored Monday connection of a company, one counted request (T-378): the Settings row shows the Monday user's name and the account slug, and Check now uses it as the health check.
import "server-only";
import type { LaneId } from "@nichols/core";
import { mondayWhoAmI } from "@nichols/connectors/monday-settings";
import { mondayCallStore } from "@nichols/connectors/monday-reader";

export async function whoAmI(laneId: LaneId, connectionId: string): Promise<{ userName: string; accountSlug: string | null }> {
  let n = 0;
  try {
    return await mondayWhoAmI(laneId, connectionId, { meter: () => void (n += 1) });
  } finally {
    if (n > 0) await mondayCallStore.add(laneId, n).catch(() => undefined);
  }
}
