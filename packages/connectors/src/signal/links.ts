// Linking a person's Signal account and unlinking it (T-394; spec 9.3). Four steps, each for ONE company and ONE signed-in person:
//   startLink   settings and role are checked by the caller; here: the company's Signal is on, the person is under the company's account limit, a `pending` row is created FIRST, then the relay is asked
//               for a link. The link URI is handed to the caller that draws the QR code and is not kept, logged or put in an error.
//   pollLink    asks the relay; `linked` makes the row `active` with the account id and the two-digit hint; `expired` or `failed` deletes the pending row. A second poll of a finished link answers from the row.
//   cancelLink  deletes the person's own pending row (the page was closed).
//   disconnect  the open send actions of the connection are closed (`core.signal_actions_purge_connection`), the relay forgets the account's keys (`/v1/unlink-local`), then `comms.signal_disconnect` (kept messages deleted, open actions closed, the row disconnected). The phone must still remove
//               the device; the page says so. If the relay cannot be reached nothing is changed.
// Every function takes the company code; a connection of another company or another person is `not_found`.
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import type { ConnectionLoader } from "../contract/lane-bound";
import { SIGNAL_LINK_FAILED_MESSAGE, SIGNAL_LIMIT_MESSAGE, SIGNAL_NOT_ENABLED_MESSAGE, SIGNAL_NOT_SET_UP_MESSAGE, SIGNAL_PROVIDER } from "./constants";
import type { SignalClient } from "./client";
import type { SignalLinkStore } from "./link-store";
import type { SignalSettingsReader } from "./settings";

export type StartedLink = { connectionId: string; attemptId: string; linkUri: string; expiresAt: string };
export type LinkPoll = { state: "waiting" | "linked" | "expired" | "failed"; numberHint?: string };

export type SignalLinksDeps = {
  client: SignalClient;
  store: SignalLinkStore;
  settings: SignalSettingsReader;
  loader: Pick<ConnectionLoader<string>, "loadConnection">;
};

export function createSignalLinks(deps: SignalLinksDeps) {
  async function ownRow(laneId: LaneId, connectionId: string, actorUserId: string) {
    const row = await deps.loader.loadConnection(laneId, connectionId);
    if (row.provider !== SIGNAL_PROVIDER || row.lane_id !== laneId || (row.owner_user_id ?? null) !== actorUserId) throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
    return row;
  }
  return {
    async startLink(laneId: LaneId, actorUserId: string): Promise<StartedLink> {
      const view = await deps.settings.read(laneId);
      if (view.signal === null) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NOT_SET_UP_MESSAGE });
      if (!view.signal.enabled) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NOT_ENABLED_MESSAGE });
      if (!view.signal.features.includes("read")) throw new ConnectorError({ kind: "forbidden", message: "This Signal feature is not enabled for this company" });
      if ((await deps.store.countUsable(laneId, actorUserId)) >= view.signal.max_accounts_per_person) throw new ConnectorError({ kind: "forbidden", message: SIGNAL_LIMIT_MESSAGE });
      const connectionId = await deps.store.createPending(laneId, actorUserId, { read: true, send: view.signal.features.includes("send") });
      try {
        const pending = await deps.loader.loadConnection(laneId, connectionId);
        const started = await deps.client.linkStart(laneId, pending, actorUserId);
        return { connectionId, attemptId: started.attemptId, linkUri: started.linkUri, expiresAt: started.expiresAt };
      } catch (e) {
        // no link, no pending row left behind
        await deps.store.deletePending(laneId, connectionId, actorUserId).catch(() => undefined);
        throw e;
      }
    },

    async pollLink(laneId: LaneId, actorUserId: string, connectionId: string, attemptId: string): Promise<LinkPoll> {
      const row = await ownRow(laneId, connectionId, actorUserId);
      if (row.status === "active" || row.status === "degraded") return { state: "linked" }; // already finished: answer from the row, no bridge call
      if (row.status !== "pending") throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
      const s = await deps.client.linkStatus(laneId, row, actorUserId, attemptId);
      if (s.state === "waiting") return { state: "waiting" };
      if (s.state === "linked") {
        if (!s.aci || !s.numberHint) {
          await deps.store.deletePending(laneId, connectionId, actorUserId).catch(() => undefined);
          throw new ConnectorError({ kind: "provider_error", message: SIGNAL_LINK_FAILED_MESSAGE });
        }
        try {
          await deps.store.activate(laneId, connectionId, actorUserId, s.aci, s.numberHint);
        } catch (e) {
          // D-23 (the account is linked in another company) or the limit: the bridge must not keep the account for this connection either
          await deps.client.unlinkLocal(laneId, row, actorUserId).catch(() => undefined);
          await deps.store.deletePending(laneId, connectionId, actorUserId).catch(() => undefined);
          throw e;
        }
        return { state: "linked", numberHint: s.numberHint };
      }
      await deps.store.deletePending(laneId, connectionId, actorUserId);
      return { state: s.state };
    },

    async cancelLink(laneId: LaneId, actorUserId: string, connectionId: string): Promise<void> {
      await ownRow(laneId, connectionId, actorUserId);
      await deps.store.deletePending(laneId, connectionId, actorUserId);
    },

    async disconnect(laneId: LaneId, actorUserId: string, connectionId: string): Promise<void> {
      const row = await ownRow(laneId, connectionId, actorUserId);
      if (row.status === "disconnected") throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
      if (row.status === "pending") {
        await deps.store.deletePending(laneId, connectionId, actorUserId);
        return;
      }
      // T-397: the open sends of this connection are closed FIRST (their text purged; one that was executing ends failed / unknown outcome), so nothing can be claimed or sent through a connection whose keys are about to be
      // removed. If this fails nothing has changed and the person tries again.
      await deps.store.purgeActions(laneId, connectionId);
      await deps.client.unlinkLocal(laneId, row, actorUserId); // the bridge could not be reached or refused: it throws and nothing is changed
      await deps.store.disconnect(laneId, connectionId);
    },
  };
}
export type SignalLinks = ReturnType<typeof createSignalLinks>;
