// The production dependencies of the Signal cards and routes (T-394): the guards of the request, the company's Signal settings, and the connector's narrow surface. Server only.
import "server-only";
import {
  cancelSignalLink,
  checkSignalBridge,
  createSignalSecrets,
  disconnectSignal,
  pollSignalLink,
  removeSignalSecrets,
  signalSecretsStatus,
  signalSettings,
  startSignalLink,
} from "@nichols/connectors/signal-settings";
import type { Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import { forgetBridgeCheck, rememberBridgeCheck, type SignalBridgeDeps as CardDeps, type SignalSettingsLite, type YourSignalDeps } from "./signal-connection";
import type { SignalBridgeDeps as RouteDeps } from "./signal-bridge-api";
import type { SignalLinkDeps } from "./signal-link-api";

/** The company's Signal settings reduced to what a page or a route needs (the address is shown, never a secret). Throws when unreadable (the callers fail closed). */
export async function signalSettingsLite(laneId: LaneId): Promise<SignalSettingsLite | null> {
  const view = await signalSettings(laneId);
  const s = view.signal;
  if (s === null) return null;
  return { enabled: s.enabled, linkRoles: s.link_roles, maxAccounts: s.max_accounts_per_person, bridgeId: s.bridge.id, bridgeUrl: s.bridge.url, features: s.features, showInGroup: s.show_in_group, showInCompany: s.show_in_company };
}

export const signalBridgeCardDeps = (g: Pick<Guards, "requireRole" | "requireStepUp">): CardDeps => ({ guards: g, settings: signalSettingsLite, status: (client, laneId) => signalSecretsStatus(client as never, laneId) });
export const yourSignalDeps = (g: Pick<Guards, "requireLane" | "requireRole" | "requireStepUp">): YourSignalDeps => ({ guards: g, settings: signalSettingsLite });

export const signalBridgeRouteDeps = (guards: RouteDeps["guards"]): RouteDeps => ({
  guards,
  settings: async (laneId) => {
    const s = await signalSettingsLite(laneId);
    return s === null ? null : { enabled: s.enabled, bridgeId: s.bridgeId };
  },
  status: (client, laneId) => signalSecretsStatus(client as never, laneId),
  create: (client, laneId, bridgeId) => createSignalSecrets(client as never, laneId, bridgeId),
  remove: (client, laneId) => removeSignalSecrets(client as never, laneId),
  check: (laneId) => checkSignalBridge(laneId),
  remember: (laneId, reading) => rememberBridgeCheck(laneId, reading),
  forget: (laneId) => forgetBridgeCheck(laneId),
});

export const signalLinkRouteDeps = (guards: SignalLinkDeps["guards"]): SignalLinkDeps => ({
  guards,
  settings: async (laneId) => {
    const s = await signalSettingsLite(laneId);
    return s === null ? null : { enabled: s.enabled, linkRoles: s.linkRoles };
  },
  start: (laneId, userId) => startSignalLink(laneId, userId),
  poll: (laneId, userId, connectionId, attemptId) => pollSignalLink(laneId, userId, connectionId, attemptId),
  cancel: (laneId, userId, connectionId) => cancelSignalLink(laneId, userId, connectionId),
  disconnect: (laneId, userId, connectionId) => disconnectSignal(laneId, userId, connectionId),
});
