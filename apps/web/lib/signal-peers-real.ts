// The production dependencies of the "New message" routes (T-398): the request's guards, the company's Signal settings (through the person's own session) and the connector's read of the person's own contacts and
// groups. Server only. Reads only: nothing here sends.
import "server-only";
import { listSignalPeers } from "@nichols/connectors/signal-settings";
import type { Guards } from "@nichols/core/auth";
import type { SignalPeersRouteDeps } from "./signal-send-api";
import { readSignalSettings } from "./signal-settings-read";

export const signalPeersDeps = (guards: () => Promise<Pick<Guards, "requireLane">>): SignalPeersRouteDeps => ({
  guards,
  settings: readSignalSettings,
  peers: (laneId, connectionId, userId) => listSignalPeers(laneId, connectionId, userId),
});
