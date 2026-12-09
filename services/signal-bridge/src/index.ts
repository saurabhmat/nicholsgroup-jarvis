// The Signal bridge relay (docs/specs/signal.md 4.2, 6). T-390: signed requests, link, send once, contacts and groups,
// health, unlinked detection, the supervisor of signal-cli and the instance lock. T-391 adds the event stream, the queue and
// delivery to the portal through the seams of `RelaySeams` and `CliClient.openEvents`.
export const RELAY_PACKAGE = "@nichols/signal-bridge";
export { startRelay, readReleasedOn, type AppOptions, type RelayApp } from "./app";
export { ConfigError, loadConfig, type Config } from "./config";
export { ALLOWED_METHODS, CliClient, CliError } from "./cli-client";
export { Relay, RelayError, RELAY_VERSION, type RelaySeams } from "./relay";
export { createLogger, eventTag, peerTag, scrubSignalCliLine } from "./log";
