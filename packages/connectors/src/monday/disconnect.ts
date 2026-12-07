// Local Disconnect of the Monday token (T-378; spec 6.4; the pattern of teams/disconnect.ts). Monday personal tokens cannot be revoked by API, so Disconnect is LOCAL: the stored token is deleted from the
// Vault and the row becomes `disconnected`, in one database call (`core.connection_token_revoke`, which also writes the audit row `connection.disconnected` with the user as actor). NOTHING is sent to Monday:
// this module imports no HTTP client, no API and no guard, reads no token and makes no request. The web action checks role (owner or admin_technical) and AAL2.
//   - the row is loaded by (lane, id): another lane's id is `not_found`; a row of another provider is `not_found`;
//   - T-381: `purgers` close what the portal holds for the connection: its open `monday.*` actions become `invalidated` (an executing one ends failed / `reconcile_connection_disconnected`), content purged.
//     A purger that fails is logged by class only and never blocks the disconnect (the token is already gone; an open action cannot be claimed without a usable connection).
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import type { ConnectionLoader } from "../contract/lane-bound";
import { connectorLog, type ConnectorLogger } from "../log/index";
import type { TokenVault } from "../vault/tokens";
import { MONDAY_PROVIDER } from "./constants";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MondayPurger = { name: string; purge(laneId: LaneId, connectionId: string): Promise<unknown> };
export type MondayDisconnectDeps = {
  loader: Pick<ConnectionLoader<string>, "loadConnection">;
  vault: Pick<TokenVault, "revokeToken">;
  purgers?: readonly MondayPurger[];
  logger?: ConnectorLogger;
};

export function createMondayDisconnect(deps: MondayDisconnectDeps) {
  /** Resolves true when a stored token was deleted (false: none was stored, the row is now `disconnected` all the same). */
  return async function disconnect(laneId: LaneId, connectionId: string, actorUserId: string): Promise<boolean> {
    if (typeof actorUserId !== "string" || !UUID.test(actorUserId)) throw new ConnectorError({ kind: "invalid_input", message: "A signed-in user is required" });
    const conn = await deps.loader.loadConnection(laneId, connectionId);
    if (conn.provider !== MONDAY_PROVIDER) throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
    const deleted = await deps.vault.revokeToken(laneId, conn, actorUserId);
    const log = deps.logger ?? connectorLog;
    for (const purger of deps.purgers ?? []) {
      try {
        await purger.purge(laneId, conn.id);
      } catch {
        // Ids and an enum only: the message could name a lane or a row.
        log.warn("monday.disconnect.purge_unconfirmed", { laneId, connectionId: conn.id, provider: MONDAY_PROVIDER, purger: purger.name });
      }
    }
    return deleted;
  };
}
