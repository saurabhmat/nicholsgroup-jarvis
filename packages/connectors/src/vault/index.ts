// The token vault wired to the lane router's job client (T-033). Server-only (the lane router is). Not exported from
// the package root: connector implementations import from here; everything else asks a connector.
import { getLaneJobClient } from "@nichols/core/lane-router";
import { createMondayCallStore } from "../monday/calls-store";
import { createMondaySettingsReader } from "../monday/settings";
import { createSignalSettingsReader } from "../signal/settings";
import { createSignalSecretStore } from "../signal/secrets";
import { createMicrosoftAppSecretReader } from "../microsoft/app";
import { createSignalLinkStore } from "../signal/link-store";
import { createSignalIngestStore } from "../signal/ingest-store";
import { createSignalActionsStore } from "../signal/actions-store";
import { createSignalHealthStore } from "../signal/health-store";
import { createConnectionStore } from "./connections";
import { createLaneConfigReader } from "./lane-config";
import { createActionClaimReader, createWritePolicyReader } from "./write-policy";
import { createConnectionLoader } from "./loader";
import { createRawRecordStore } from "../raw/store";
import { createWebhookStore } from "../webhooks/store";
import { createRetentionStore } from "../retention/store";
import { getServerEnv } from "@nichols/core/env/server";
import { createTokenVault } from "./tokens";
import { createTokenHealthStore } from "../health/store";

import { createQboFeatureStore } from "../quickbooks/features";
import { createReconnectStore } from "../quickbooks/reconnect";
import { createNormalizeStore } from "../quickbooks/normalize-store";
import { createReportCacheStore } from "../quickbooks/report-store";
import { createCashBookBalanceStore } from "../quickbooks/cash-book-balance-store";
import { createSyncCursorStore, createSyncRunStore } from "../sync/store";
import { createSyncTargetLister } from "../sync/targets";
import { createCalendarIndexStore } from "../comms/cal-store";
import { createMailIndexStore } from "../comms/mail-store";
import { createApiErrorStore } from "../error-log/store";
import { createComposioConnectionStore } from "../composio/store";
import { createMicrosoftIdentityReader, createMicrosoftIdentityWriter } from "../microsoft/identity";
import { createMicrosoftSubscriptionStore } from "../microsoft/subscription-store";
import { createTeamsIdentityReader, createTeamsIdentityWriter } from "../teams/identity";
import { createTeamsChatReadsStore } from "../teams/chat-reads-store";
import { createTeamsActionsStore } from "../teams/actions-purge-store";
import { createMondayActionsStore } from "../monday/actions-purge-store";
import { createTeamsNoticesStore } from "../teams/notices-store";

const vault = createTokenVault(getLaneJobClient);

/** The Monday settings reader and the daily call counter (T-378), built here with the lane's job client like the other stores (the job client itself is not exported). */
export const mondaySettingsReader = createMondaySettingsReader(getLaneJobClient);
export const mondayCallStore = createMondayCallStore(getLaneJobClient);
/** Closes a Monday connection's open write actions (content purged) on disconnect, and lists the ids another action recorded (T-381). */
export const mondayActionsStore = createMondayActionsStore(getLaneJobClient);

/** The Signal settings reader, the bridge secret reader (the ONLY reader of the bridge secrets, T-394), the link rows and the bridge health record, built here with the lane's job client. */
export const signalSettingsReader = createSignalSettingsReader(getLaneJobClient);
export const signalSecretStore = createSignalSecretStore(getLaneJobClient);
/** The ONLY reader of a company's own Microsoft app secrets (T-403): the lane job client and `core.microsoft_app_secret_read`; the secret leaves as a SecretValue and is never cached. */
export const microsoftAppSecretReader = createMicrosoftAppSecretReader(getLaneJobClient);
export const signalLinkStore = createSignalLinkStore(getLaneJobClient);
export const signalHealthStore = createSignalHealthStore(getLaneJobClient);
/** The inbound webhook, the purge and the daily health job's database side (T-395). */
export const signalIngestStore = createSignalIngestStore(getLaneJobClient);
/** Closes a Signal connection's open send actions on Disconnect, and reads the recipient of an approved send for the approvals-only writer (T-397). */
export const signalActionsStore = createSignalActionsStore(getLaneJobClient);

export const { getToken, storeToken, rotateToken, revokeToken } = vault;

/** Loads `core.connections` rows for a lane and mints them lane-bound. */
export const connectionLoader = createConnectionLoader(getLaneJobClient);

/** Creates (or reuses) the connection row an OAuth callback stores its token on (T-035). */
export const connectionStore = createConnectionStore(getLaneJobClient);

/** Composio connection rows (pending, activation without a token row, health) with the lane's job client (T-219). */
export const composioConnectionStore = createComposioConnectionStore(getLaneJobClient);

/** Reads the per-lane provider account settings the connect flow checks against (T-050). */
export const laneConfigReader = createLaneConfigReader(getLaneJobClient);

/** Reads which write actions the lane policy allows (T-232: decides whether the Google connect asks for gmail.compose). */
export const writePolicyReader = createWritePolicyReader(getLaneJobClient);
/** The email writer's database check that an action was approved and claimed (T-232 security H1). */
export const actionClaimReader = createActionClaimReader(getLaneJobClient);

/** Upserts raw provider payloads into raw.source_records with the lane's job client (T-039). */
export const rawRecords = createRawRecordStore(getLaneJobClient);

/** Applies Gmail metadata sync pages and stores their cursors with the lane's job client (T-063). */
export const mailIndexStore = createMailIndexStore(getLaneJobClient);

/** Applies Google Calendar sync pages and stores their cursors with the lane's job client (T-064). */
export const calendarIndexStore = createCalendarIndexStore(getLaneJobClient);

/** Logs conn.sync runs (core.sync_runs) and the connection's last sync with the lane's job client (T-038). */
export const syncRunStore = createSyncRunStore(getLaneJobClient);

/** Lists usable connections and flags health on core.connections with the lane's job client (T-040). */
export const tokenHealthStore = createTokenHealthStore(getLaneJobClient);

/** Inserts scrubbed provider API errors into core.connector_api_errors with the lane's job client (T-196). */
export const apiErrorStore = createApiErrorStore(getLaneJobClient);

/** Lists a lane's usable calendar-capable connections for the scheduled calendar sync (T-130). */
export const syncTargetLister = createSyncTargetLister(getLaneJobClient);

/** The generic sync cursor (core.sync_cursor_get/put) with the lane's job client (T-038). */
export const syncCursorStore = createSyncCursorStore(getLaneJobClient);

/** Records a connection as reconnect_required after invalid_grant, with the lane's job client (T-195). */
export const reconnectStore = createReconnectStore(getLaneJobClient);

/** `tenant_id` and `cloud` of a Microsoft connection row, read by the Microsoft guard on every call (T-256). Read-only. */
export const microsoftIdentityReader = createMicrosoftIdentityReader(getLaneJobClient);
/** Sets `tenant_id` and `cloud` of a Microsoft connection once, at connect time (T-066), with the lane's job client. */
export const microsoftIdentityWriter = createMicrosoftIdentityWriter(getLaneJobClient);

/** Records Microsoft change-notification subscriptions (core.push_subscriptions) and finds a notification's subscription by its id, with the lane's job client (T-068). */
export const microsoftSubscriptionStore = createMicrosoftSubscriptionStore(getLaneJobClient);

/** The Teams identity of a connection (T-279): tenant, cloud and the server-only Entra object id, read on every guarded call; set once at connect time. */
export const teamsIdentityReader = createTeamsIdentityReader(getLaneJobClient);
export const teamsIdentityWriter = createTeamsIdentityWriter(getLaneJobClient);
/** Deletes a Teams connection's read markers on disconnect (T-282). */
export const teamsChatReadsStore = createTeamsChatReadsStore(getLaneJobClient);
/** The new-message notice writer, the activity purge on disconnect and the owner check of the renewal (T-289). */
export const teamsNoticesStore = createTeamsNoticesStore(getLaneJobClient);
/** Closes a Teams connection's open send actions (text purged) on disconnect (T-286). */
export const teamsActionsStore = createTeamsActionsStore(getLaneJobClient);

/** Writes the QuickBooks edition flags onto core.connections with the lane's job client (T-051). */
export const qboFeatureStore = createQboFeatureStore(getLaneJobClient);

/** Writes QuickBooks reports to fin.report_cache with the lane's job client (T-052). */
export const reportCacheStore = createReportCacheStore(getLaneJobClient);

/** Reads the bank account ids and writes the cash-account book balances of past week ends (fin.cash_book_balances) with the lane's job client (T-302). */
export const cashBookBalanceStore = createCashBookBalanceStore(getLaneJobClient);

/** Runs the QuickBooks normalizer (raw.source_records -> fin.*) with the lane's job client (T-056). */
export const normalizeStore = createNormalizeStore(getLaneJobClient);

/** Resolves webhook accounts to lanes, dedupes events and records the hand-off with the lane's job client (T-036). */
export const webhookStore = createWebhookStore(getLaneJobClient, () => getServerEnv().ENABLED_LANES);

/** Calls the SQL retention purge functions with the lane's job client (T-042). */
export const retentionStore = createRetentionStore(getLaneJobClient);

export { SecretValue, isSecretValue } from "./secret";
export type { TokenVault } from "./tokens";
export type { ConnectionStore } from "./connections";
export type { LaneConfigReader } from "./lane-config";
