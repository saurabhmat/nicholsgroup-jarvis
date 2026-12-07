import "server-only";
// The Monday guard, API client, reads, connect, disconnect and call counter over the real Vault, lane router and error log (T-378). Server-only. Reads only: nothing here builds a write client (the write
// side is a later task, behind the approvals module). Imported by `./reader-entry.ts` and `./settings-entry.ts` and by nothing else.
import { attentionEventId, connAttentionNeeded, sendLaneEvent } from "@nichols/core/inngest";
import type { ConnectorErrorInfo } from "../contract/schemas";
import { createApiErrorSink } from "../error-log/sink";
import { createReconnectRecorder } from "../quickbooks/reconnect";
import { apiErrorStore, connectionLoader, connectorJobClient, connectionStore, getToken, reconnectStore, revokeToken, storeToken } from "../vault/index";
import { createMondayApi } from "./api";
import { createMondayCallStore } from "./calls-store";
import { MONDAY_MESSAGES } from "./constants";
import { createMondayConnect } from "./connect";
import { createMondayDisconnect } from "./disconnect";
import { createMondayGuard } from "./guard";
import { createMondayReads } from "./reader";
import { createMondaySettingsReader } from "./settings";

/** The fixed text recorded for an error (never Monday's own). */
const messageFor = (info: ConnectorErrorInfo): string => {
  switch (info.kind) {
    case "reconnect_required":
      return MONDAY_MESSAGES.reconnect_required;
    case "rate_limited":
      return MONDAY_MESSAGES.rate_limited;
    case "transient":
    case "timeout":
      return MONDAY_MESSAGES.transient;
    default:
      return MONDAY_MESSAGES.provider_error;
  }
};

export const settingsReader = createMondaySettingsReader(connectorJobClient);
export const callStore = createMondayCallStore(connectorJobClient);
export const guard = createMondayGuard({ connections: { load: (laneId, id) => connectionLoader.loadConnection(laneId, id) }, settings: settingsReader });
export const errors = createApiErrorSink({ store: apiErrorStore, messageFor });

/** A token Monday refused: the connection is recorded as reconnect_required and the admin is notified (the recorder of QuickBooks, Microsoft and Teams). */
const onReconnectRequired = createReconnectRecorder({
  store: reconnectStore,
  notify: async ({ laneId, connectionId, provider, errorKind }) => {
    await sendLaneEvent(connAttentionNeeded.create({ laneId, connectionId, provider, reason: "reconnect_required", errorKind }, { id: attentionEventId(laneId, connectionId, "reconnect_required", new Date()) }));
  },
});

/** The guarded, read-only Monday client (POST of fixed query texts only). */
export const mondayApi = createMondayApi({ guard, vault: { getToken }, errors, onReconnectRequired });
export const mondayReads = createMondayReads(mondayApi);

export const connectMonday = createMondayConnect({ api: mondayApi, connections: connectionStore, vault: { storeToken }, settings: settingsReader });
export const disconnectMonday = createMondayDisconnect({ loader: connectionLoader, vault: { revokeToken } });
export { connectionStore };
