import "server-only";
// Microsoft wiring (T-256): the guard, token manager, Graph client and health check over the real Vault, lane router (through the vault
// module) and connector env. Server-only. Credentials are read from the connector env at call time (`requireConnectorEnv("graph")`
// fails closed naming missing variables, never printing values). Nothing here connects an account (T-066).
import { EnvValidationError, describeEnvError, getGraphNotificationUrl, requireConnectorEnv } from "@nichols/core/env/server";
import { attentionEventId, connAttentionNeeded, sendLaneEvent } from "@nichols/core/inngest";
import { ConnectorError } from "../contract/errors";
import { createApiErrorSink } from "../error-log/sink";
import { createReconnectRecorder } from "../quickbooks/reconnect";
import { actionClaimReader, apiErrorStore, calendarIndexStore, connectionLoader, getToken, laneConfigReader, mailIndexStore, microsoftAppSecretReader, microsoftIdentityReader, microsoftIdentityWriter, microsoftSubscriptionStore, reconnectStore, revokeToken, rotateToken, writePolicyReader } from "../vault/index";
import { SecretValue } from "../vault/secret";
import { createCalendarSync } from "../comms/cal-sync";
import { createMailSync } from "../comms/mail-sync";
import type { LaneId } from "@nichols/core";
import { createGraphApi } from "./api";
import { createAppResolver } from "./app";
import { createMicrosoftConnectInfo } from "./consent";
import { createMicrosoftDisconnect } from "./disconnect";
import { createMicrosoftEmailWriter, type MicrosoftEmailReconciler } from "./email-writer";
import { createGraphWriteClient } from "./write-client";
import { createGraphSubscriptionClient } from "./subscription-client";
import { createMicrosoftSubscriptions } from "./subscriptions";
import type { SubscriptionRenewer } from "../health/types";
import { classifyGraphFailure } from "./errors";
import { createMicrosoftGuard } from "./guard";
import { createMicrosoftHealth, createMicrosoftHealthSkip } from "./health";
import { createMicrosoftCalendarProvider } from "./calendar";
import { createMicrosoftMailProvider } from "./mail";
import { createMicrosoftOAuthProvider, type MicrosoftClientConfig } from "./provider";
import { createMicrosoftTokenManager } from "./token-manager";

/**
 * The mail app of a company (T-403, D-129): its own Entra app (`microsoft.app_client_id`) with ITS secret from the Vault, else the portal's app from `GRAPH_*`. Used by the code exchange, the token
 * refresh and the id_token audience check. A company that names an app and has no secret stored is refused, never given the portal's app (microsoft/app.ts).
 */
const mailApp = createAppResolver({
  kind: "microsoft",
  appClientId: async (laneId) => (await laneConfigReader.microsoftSettings(laneId))?.appClientId,
  secret: (laneId, kind) => microsoftAppSecretReader.read(laneId, kind),
  portal: () => {
    const env = requireConnectorEnv("graph");
    return { clientId: env.GRAPH_CLIENT_ID, clientSecret: new SecretValue(env.GRAPH_CLIENT_SECRET), redirectUri: env.GRAPH_REDIRECT_URI };
  },
});
const client = async (laneId: LaneId) => {
  const { clientId, clientSecret } = await mailApp(laneId);
  return { clientId, clientSecret };
};
const connectClient = (laneId: LaneId): Promise<MicrosoftClientConfig> => mailApp(laneId);

const guard = createMicrosoftGuard({
  connections: { load: (laneId, id) => connectionLoader.loadConnection(laneId, id) },
  laneConfig: laneConfigReader,
  identity: microsoftIdentityReader,
});

/** A refresh token Microsoft refused: the connection is recorded as reconnect_required and the admin is notified (T-195 recorder, same as QuickBooks). */
const onReconnectRequired = createReconnectRecorder({
  store: reconnectStore,
  notify: async ({ laneId, connectionId, provider, errorKind }) => {
    await sendLaneEvent(connAttentionNeeded.create({ laneId, connectionId, provider, reason: "reconnect_required", errorKind }, { id: attentionEventId(laneId, connectionId, "reconnect_required", new Date()) }));
  },
});

const tokens = createMicrosoftTokenManager({ vault: { getToken, rotateToken }, client, onReconnectRequired });
const errors = createApiErrorSink({ store: apiErrorStore, messageFor: (info) => classifyGraphFailure(info).message });

/** The guarded, read-only Graph client. The facade's Microsoft entry uses it for the mail sync, live body and search (T-258, T-259); calendar since T-067. */
export const graphApi = createGraphApi({ guard, tokens, errors });
/**
 * Change-notification subscriptions (T-068, T-264): create, renew and stop through their own client (an exact allow-list of three routes; lint restricts who may name it). Called
 * only by `microsoftSubscriptionRenewer` below (the T-040 renewal job) and by the providers' `watch`/`renew`/`stop` (jobs only). The notification URL is server configuration
 * only: `GRAPH_NOTIFICATION_URL`, validated by the env schema (https, own origin, ending /api/webhooks/microsoft); unset = no subscription is attempted and polling stays.
 */
export const microsoftSubscriptions = createMicrosoftSubscriptions({
  client: createGraphSubscriptionClient({ guard, tokens, errors }),
  store: microsoftSubscriptionStore,
  laneConfig: laneConfigReader,
  notificationUrl: () => {
    try {
      return getGraphNotificationUrl();
    } catch (e) {
      // The text is the variable's NAME and a fixed rule (describeEnvError), never a value: safe for the log line `ensure` writes.
      throw new ConnectorError({ kind: "connection_unavailable", message: e instanceof EnvValidationError ? describeEnvError(e) : "The notification URL could not be read" });
    }
  },
});
/** Registered in the T-040 `conn.subscriptions_renew` registry (health/index.ts): ensures the connection's subscriptions (create when missing, renew within 24 hours of expiry, recreate when gone). */
export const microsoftSubscriptionRenewer: SubscriptionRenewer = async (laneId, conn, input) => {
  const outcome = await microsoftSubscriptions.ensure(laneId, conn, input);
  return { renewed: outcome.created + outcome.renewed > 0, expires_at: outcome.expiresAt ? outcome.expiresAt.toISOString() : null };
};

/** Microsoft mail (T-258 delta sync; T-259 live body, search and header flags with the default bounds). `prepareWrite` builds the proposal payload (T-262). */
export const microsoftMailProvider = createMicrosoftMailProvider({ api: graphApi, guard, laneConfig: laneConfigReader, subscriptions: microsoftSubscriptions });
/**
 * Time budget of one mail run: the first load of a large folder takes many pages, so a run stops after this long and the next one continues from the cursor
 * (spec §8.5). It is checked BETWEEN pages only. A normal page takes about a second, but the worst case of ONE request is four attempts of 30 s each plus
 * three backoff or Retry-After waits of up to 30 s (about 210 s), and a discovery makes up to three lookups first; against a 300 s job limit the budget
 * therefore bounds a healthy run, not a failing one, and is kept low (150 s) for that reason.
 */
export const MICROSOFT_MAIL_RUN_BUDGET_MS = 150_000;
/** Runs one connection's mail metadata sync into comms.message_index. Reached only through the facade (provider gate and owner checks first). */
export const microsoftMailSync = createMailSync({ mail: microsoftMailProvider, store: mailIndexStore, maxRunMs: MICROSOFT_MAIL_RUN_BUDGET_MS });
/** Microsoft calendar (T-067, D-59: the default calendar only, `GET /me/calendarView/delta`). Live event body; `prepareWrite` answers `unsupported_op` (phase 4). */
export const microsoftCalendarProvider = createMicrosoftCalendarProvider({ api: graphApi, guard, laneConfig: laneConfigReader, subscriptions: microsoftSubscriptions });
/** Time budget of one calendar run: the same 150 s as the mail run, for the same reasons (checked between pages only; against a 300 s job limit). */
export const MICROSOFT_CALENDAR_RUN_BUDGET_MS = 150_000;
/** Runs one connection's calendar metadata sync into cal.event_index. Reached only through the facade (provider gate and owner checks first). */
export const microsoftCalendarSync = createCalendarSync({ calendar: microsoftCalendarProvider, store: calendarIndexStore, maxRunMs: MICROSOFT_CALENDAR_RUN_BUDGET_MS });
/** `GET /me`: registered with conn.token_health (health/index.ts). */
export const microsoftHealth = createMicrosoftHealth({ api: graphApi });
/** Tells the daily health job to skip a connection whose provider is switched off for the lane (registered in health/index.ts). */
export const microsoftHealthSkip = createMicrosoftHealthSkip({ laneConfig: laneConfigReader });

/** The connect flow's Microsoft provider (T-066), registered in oauth/registry.ts. Same email-write switch as Google's compose scope (T-232). */
export const microsoftOAuthProvider = createMicrosoftOAuthProvider({
  client: connectClient,
  laneConfig: laneConfigReader,
  identity: microsoftIdentityReader,
  identityWriter: microsoftIdentityWriter,
  writesAllowed: (laneId) => writePolicyReader.emailWritesAllowed(laneId),
});

/** The admin consent link of a lane (T-257: public values only, client id and redirect URI, the lane's connect scopes; none when it cannot be built) and whether the connect asks for write scopes (same scope list). Not a connect, stores nothing. */
export const microsoftConnectInfo = createMicrosoftConnectInfo({
  // Public values only: the company's own Application ID when its settings name one (no secret needed for the link), else the portal's app.
  client: (settings) => {
    const env = requireConnectorEnv("graph");
    return { clientId: settings.appClientId ?? env.GRAPH_CLIENT_ID, redirectUri: env.GRAPH_REDIRECT_URI };
  },
  scopesFor: (laneId) => microsoftOAuthProvider.scopesFor?.(laneId) ?? Promise.resolve(microsoftOAuthProvider.scopes),
});

/** Local Disconnect (T-257, D-55): deletes the Vault tokens and marks the row `disconnected`. No request to Microsoft. */
export const disconnectMicrosoft = createMicrosoftDisconnect({ loader: connectionLoader, vault: { revokeToken }, subscriptions: microsoftSubscriptionStore });

/**
 * Send or save-as-draft an approved email through Graph (T-262, T-263; approvals only, via the write subpath). The write client's allow-list is four method + path
 * templates; nothing else can be sent. Never called by a route, job or tool.
 */
export const microsoftEmailWriter = createMicrosoftEmailWriter({
  guard,
  api: graphApi,
  write: createGraphWriteClient({ guard, tokens, errors }),
  laneConfig: laneConfigReader,
  claims: actionClaimReader,
});
/** Recovery (T-192): the writer's read side only (marker lookup and read-back). It has no `executeWrite`, so a reconciler cannot send. */
export const microsoftEmailReconciler: MicrosoftEmailReconciler = Object.freeze({ findWrite: microsoftEmailWriter.findWrite, verifyWrite: microsoftEmailWriter.verifyWrite });
