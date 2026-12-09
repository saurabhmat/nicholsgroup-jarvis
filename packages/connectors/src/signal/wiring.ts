import "server-only";
// The Signal guard, client, links and health checks over the real Vault, lane router and settings (T-394). Server-only. Imported by the settings entry and the health registration, and by nothing else.
import { connectionLoader, signalHealthStore, signalLinkStore, signalSecretStore, signalSettingsReader } from "../vault/index";
import { createSignalClient } from "./client";
import { createSignalGuard, createSignalLaneGuard } from "./guard";
import { createSignalBridgeCheck, createSignalHealth, createSignalHealthSkip } from "./health";
import { createSignalLinks } from "./links";

export const settingsReader = signalSettingsReader;
export const guard = createSignalGuard({ connections: { load: (laneId, id) => connectionLoader.loadConnection(laneId, id) }, settings: settingsReader });
export const laneGuard = createSignalLaneGuard({ settings: settingsReader });
/** The signed read-and-local-state client (no send). */
export const signalClient = createSignalClient({ guard, laneGuard, secrets: signalSecretStore });
export const signalLinks = createSignalLinks({ client: signalClient, store: signalLinkStore, settings: settingsReader, loader: connectionLoader });
export const checkSignalBridge = createSignalBridgeCheck({ client: signalClient, store: signalHealthStore });
export const signalHealth = createSignalHealth({ client: signalClient, guard: (laneId, conn) => guard(laneId, conn) });
export const signalHealthSkip = createSignalHealthSkip({ settings: settingsReader });
