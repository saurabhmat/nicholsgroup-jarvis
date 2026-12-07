import "server-only";
// The Monday guard, API client, reads, connect, disconnect and call counter over the real Vault, lane router and error log (T-378). Server-only. Reads only: nothing here builds a write client (the write
// client and the writer are built in `./writer-entry.ts`, behind the approvals module, T-381). Imported by `./reader-entry.ts`, `./settings-entry.ts` and `./writer-entry.ts` and by nothing else.
import { attentionEventId, connAttentionNeeded, sendLaneEvent } from "@nichols/core/inngest";
import type { ConnectorErrorInfo } from "../contract/schemas";
import { createApiErrorSink } from "../error-log/sink";
import { createReconnectRecorder } from "../quickbooks/reconnect";
import { apiErrorStore, connectionLoader, mondayActionsStore, mondayCallStore, mondaySettingsReader, connectionStore, getToken, reconnectStore, revokeToken, storeToken } from "../vault/index";
import { createMondayApi } from "./api";
import { MONDAY_MESSAGES } from "./constants";
import { createMondayConnect } from "./connect";
import { createMondayDisconnect } from "./disconnect";
import { createMondayGuard } from "./guard";
import { createMondayReads } from "./reader";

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

export const settingsReader = mondaySettingsReader;
export const callStore = mondayCallStore;
export const guard = createMondayGuard({ connections: { load: (laneId, id) => connectionLoader.loadConnection(laneId, id) }, settings: settingsReader });
export const errors = createApiErrorSink({ store: apiErrorStore, messageFor });

/** A token Monday refused: the connection is recorded as reconnect_required and the admin is notified (the recorder of QuickBooks, Microsoft and Teams). */
export const onReconnectRequired = createReconnectRecorder({
  store: reconnectStore,
  notify: async ({ laneId, connectionId, provider, errorKind }) => {
    await sendLaneEvent(connAttentionNeeded.create({ laneId, connectionId, provider, reason: "reconnect_required", errorKind }, { id: attentionEventId(laneId, connectionId, "reconnect_required", new Date()) }));
  },
});

/** The guarded, read-only Monday client (POST of fixed query texts only). */
export const mondayApi = createMondayApi({ guard, vault: { getToken }, errors, onReconnectRequired });
export const mondayReads = createMondayReads(mondayApi);

export const connectMonday = createMondayConnect({ api: mondayApi, connections: connectionStore, vault: { storeToken }, settings: settingsReader });
// T-381: a disconnect also closes the connection's open `monday.*` actions (content purged; an executing one ends failed / reconcile_connection_disconnected).
export const disconnectMonday = createMondayDisconnect({ loader: connectionLoader, vault: { revokeToken }, purgers: [{ name: "monday_actions", purge: (laneId, connectionId) => mondayActionsStore.purgeConnection(laneId, connectionId) }] });
export { connectionStore, getToken };
