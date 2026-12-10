import "server-only";
// `@nichols/connectors/signal-settings` (T-394): the narrow server-only surface Settings and the link routes need for Signal, and nothing else. apps/web does not import the Signal package as a whole
// (it holds the guarded client and the secret reader). No function here sends a message. `listSignalPeers` (T-398) reads the person's own contacts and groups for "New message".
//   - `signalSettings(laneId)`: the company's Signal settings and version from ONE read (fails closed with a ConnectorError).
//   - the link flow (start, poll, cancel, disconnect), the bridge secrets (create/replace, remove, status: through the signed-in person's own client) and Check now.
import type { LaneId } from "@nichols/core";
import { createSignalSecrets, removeSignalSecrets, signalSecretsStatus } from "./secrets";
import { checkSignalBridge, listSignalPeers, settingsReader, signalLinks } from "./wiring";

export const signalSettings = (laneId: LaneId) => settingsReader.read(laneId);
export const startSignalLink = signalLinks.startLink;
export const pollSignalLink = signalLinks.pollLink;
export const cancelSignalLink = signalLinks.cancelLink;
export const disconnectSignal = signalLinks.disconnect;
export { checkSignalBridge, createSignalSecrets, listSignalPeers, removeSignalSecrets, signalSecretsStatus };

export type { SignalSettingsView } from "./settings";
export type { BridgeCheckResult } from "./health";
export type { StartedLink, LinkPoll } from "./links";
export type { SignalSecretsStatus } from "./secrets";
export {
  SIGNAL_LIMIT_MESSAGE,
  SIGNAL_NOT_ENABLED_MESSAGE,
  SIGNAL_NOT_SET_UP_MESSAGE,
  SIGNAL_NO_SECRETS_MESSAGE,
  SIGNAL_FEATURE_OFF_MESSAGE,
  SIGNAL_LINK_FAILED_MESSAGE,
  SIGNAL_PREVIOUS_PAIR_MINUTES,
} from "./constants";
export { ACCOUNT_IN_USE_MESSAGE } from "../contract/errors";
