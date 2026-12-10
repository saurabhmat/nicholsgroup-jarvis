import "server-only";
// The Signal guard, client, links and health checks over the real Vault, lane router and settings (T-394). Server-only. Imported by the settings entry and the health registration, and by nothing else.
import { sendLaneEvent, signalAttentionEventId, signalAttentionNeeded } from "@nichols/core/inngest";
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import { connectionLoader, signalHealthStore, signalIngestStore, signalLinkStore, signalSecretStore, signalSettingsReader } from "../vault/index";
import { createSignalClient } from "./client";
import { createSignalGuard, createSignalLaneGuard } from "./guard";
import { createSignalBridgeReading, createSignalHealth, createSignalHealthSkip, type BridgeCheckResult } from "./health";
import { createSignalHealthRun } from "./health-run";
import { SIGNAL_NOT_ENABLED_MESSAGE } from "./constants";
import { createSignalLinks } from "./links";

export const settingsReader = signalSettingsReader;
export const guard = createSignalGuard({ connections: { load: (laneId, id) => connectionLoader.loadConnection(laneId, id) }, settings: settingsReader });
export const laneGuard = createSignalLaneGuard({ settings: settingsReader });
/** The signed read-and-local-state client (no send). */
export const signalClient = createSignalClient({ guard, laneGuard, secrets: signalSecretStore });
export const signalLinks = createSignalLinks({ client: signalClient, store: signalLinkStore, settings: settingsReader, loader: connectionLoader });
/**
 * The company's Signal health run (T-395): the daily job and "Check now" are the same function. The notices are Inngest events holding a company, an enum and a connection id: never text, a name, a number or an
 * account id (rule 9); their id is per company, reason, connection and New York day.
 */
export const signalHealthRun = createSignalHealthRun({
  settings: settingsReader,
  reading: createSignalBridgeReading({ client: signalClient, store: signalHealthStore }),
  store: signalIngestStore,
  notify: async (n) => {
    await sendLaneEvent(signalAttentionNeeded.create({ laneId: n.laneId, reason: n.reason, ...(n.connectionId ? { connectionId: n.connectionId } : {}) }, { id: signalAttentionEventId(n.laneId, n.reason, n.connectionId, new Date()) }));
  },
});
/** "Check now" on the Signal bridge card: the reading the card shows, after the same run as the daily job. */
export async function checkSignalBridge(laneId: LaneId): Promise<BridgeCheckResult> {
  const r = await signalHealthRun(laneId);
  if (r.skipped !== null) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NOT_ENABLED_MESSAGE });
  return r.result;
}
export const signalHealth = createSignalHealth({ client: signalClient, guard: (laneId, conn) => guard(laneId, conn) });
export const signalHealthSkip = createSignalHealthSkip({ settings: settingsReader });

/**
 * The contacts and groups of the person's OWN Signal connection, read live from the bridge for "New message" (T-398). READ ONLY: the client has no send. The guard runs first inside each client call (lane brand,
 * provider, the authoritative row, the company's `signal.enabled` and the `read` feature, and the row's owner = `actorUserId`), so another person's or another company's connection id is refused before any request.
 */
export async function listSignalPeers(laneId: LaneId, connectionId: string, actorUserId: string): Promise<{ contacts: Awaited<ReturnType<typeof signalClient.contacts>>; groups: Awaited<ReturnType<typeof signalClient.groups>> }> {
  const conn = await connectionLoader.loadConnection(laneId, connectionId);
  const contacts = await signalClient.contacts(laneId, conn, actorUserId);
  const groups = await signalClient.groups(laneId, conn, actorUserId);
  return { contacts, groups };
}
