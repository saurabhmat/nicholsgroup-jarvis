// Connect (and replace) the Monday token (T-378; spec 6.4, 13.2). There is no OAuth for this connection: an owner or admin_technical pastes the token in Settings after a fresh authenticator step-up
// (the web action checks role, AAL2, step-up and origin). Order here, each refusal a fixed ConnectorError and NOTHING stored until the check has passed:
//   1. the lane has a `monday` section; the value is 20 to 4,096 printable ASCII characters without spaces;
//   2. `me` is called with the value (never logged: the HTTP client and the redactor cover the header);
//   3. the connection row (`monday`, `<account id>:<user id>`, no owner) is created or reused and `core.connection_token_store` puts the value in the Vault (the audit holds `connection.token_stored` and ids only).
// Replace: the connection must already exist, and the new token must belong to the SAME Monday user in the same account (another user: disconnect first, so the user of the connection never changes silently).
// The connection stays one per company: a second connect while one exists is refused.
import type { LaneId } from "@nichols/core";
import { ConnectorError } from "../contract/errors";
import type { ConnectionStore } from "../vault/connections";
import { SecretValue } from "../vault/secret";
import type { TokenVault } from "../vault/tokens";
import { MONDAY_PROVIDER, MONDAY_TOKEN_PATTERN } from "./constants";
import type { MondayApi } from "./api";
import { parseMe, type MeAnswer } from "./shapes";
import type { MondaySettingsReader } from "./settings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MONDAY_TOKEN_SHAPE_MESSAGE = "The Monday token does not look right";
export const MONDAY_ALREADY_CONNECTED_MESSAGE = "Monday is already connected for this company";
export const MONDAY_NOT_CONNECTED_MESSAGE = "Monday is not connected for this company";
export const MONDAY_OTHER_USER_MESSAGE = "This token belongs to a different Monday user";
export const MONDAY_NOT_SET_UP_MESSAGE = "This company has no Monday settings";

export type MondayConnectDeps = {
  api: Pick<MondayApi, "checkToken">;
  connections: Pick<ConnectionStore, "ensureConnection" | "findConnection">;
  vault: Pick<TokenVault, "storeToken">;
  settings: MondaySettingsReader;
};
export type MondayConnected = { connectionId: string; userName: string; accountSlug: string | null };

export function createMondayConnect(deps: MondayConnectDeps) {
  return async function connect(input: { laneId: LaneId; token: string; actorUserId: string; replace: boolean; signal?: AbortSignal; meter?: () => void }): Promise<MondayConnected> {
    const { laneId, actorUserId } = input;
    if (typeof actorUserId !== "string" || !UUID.test(actorUserId)) throw new ConnectorError({ kind: "invalid_input", message: "A signed-in user is required" });
    if (typeof input.token !== "string" || !MONDAY_TOKEN_PATTERN.test(input.token)) throw new ConnectorError({ kind: "invalid_input", message: MONDAY_TOKEN_SHAPE_MESSAGE });
    const view = await deps.settings.read(laneId);
    if (view.monday === null) throw new ConnectorError({ kind: "connection_unavailable", message: MONDAY_NOT_SET_UP_MESSAGE });
    // A row still `pending` (an earlier attempt that did not finish) does not count as a connection: Connect completes it (the same account id is upserted, the token is stored).
    const found = await deps.connections.findConnection(laneId, MONDAY_PROVIDER);
    const existing = found && (found as { status?: string }).status !== "pending" ? found : null;
    if (existing && !input.replace) throw new ConnectorError({ kind: "invalid_input", message: MONDAY_ALREADY_CONNECTED_MESSAGE });
    if (!existing && input.replace) throw new ConnectorError({ kind: "not_found", message: MONDAY_NOT_CONNECTED_MESSAGE });

    const secret = new SecretValue(input.token);
    // The check: one request with the pasted value. A failure leaves as a fixed error and stores nothing.
    const answer = await deps.api.checkToken(laneId, secret, { ...(input.signal ? { signal: input.signal } : {}), ...(input.meter ? { meter: input.meter } : {}) });
    let me: MeAnswer;
    try {
      me = parseMe(answer.data);
    } catch {
      throw new ConnectorError({ kind: "provider_error", message: "Monday could not complete the request" });
    }
    const externalId = `${me.accountId}:${me.userId}`;
    if (existing && existing.external_account_id !== externalId) throw new ConnectorError({ kind: "forbidden", message: MONDAY_OTHER_USER_MESSAGE });
    const conn = await deps.connections.ensureConnection(laneId, MONDAY_PROVIDER, externalId, actorUserId);
    await deps.vault.storeToken(laneId, conn, secret, null, actorUserId);
    return { connectionId: conn.id, userName: me.userName, accountSlug: me.slug };
  };
}
