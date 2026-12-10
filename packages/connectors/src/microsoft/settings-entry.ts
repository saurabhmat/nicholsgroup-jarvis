import "server-only";
// `@nichols/connectors/microsoft-settings` (T-257): the narrow surface Settings needs for Microsoft, and nothing else. apps/web does not import
// the Microsoft package as a whole (it holds the guarded Graph client and the health check). Server-only.
//   - `mailProvidersOf`: which providers a lane has enabled, decided from ONE read of the lane config (fails closed with a ConnectorError).
//   - `microsoftConnectInfo`: the tenant admin consent link, or null (public values only, no state stored).
//   - `disconnectMicrosoft`: local Disconnect (no request to Microsoft).
//   - T-403: a company's own apps for Settings: `ownMicrosoftApps` (the public Application IDs named in its settings), and the signed-in administrator's store and status calls for the apps' client secrets
//     (the database checks owner or admin_technical at AAL2). Nothing here reads a secret value.
import type { LaneId } from "@nichols/core";
import { providerEnabledIn } from "../facade/gate";
import { laneConfigReader } from "../vault/index";

export { disconnectMicrosoft, microsoftConnectInfo } from "./index";
export { isAppSecretShape, microsoftAppSecretsStatus, OWN_APP_NO_SECRET_MESSAGE, storeMicrosoftAppSecret, type MicrosoftAppKind, type MicrosoftAppSecretStatus } from "./app";

/** What Settings draws from: Google enabled, and Microsoft enabled (in `mail.providers` AND a valid `microsoft` block) with the two settings the consent link needs. */
export type MailProvidersOfLane = { google: boolean; microsoft: { cloud: string; tenantIds: string[]; appClientId?: string } | null };

export async function mailProvidersOf(laneId: LaneId): Promise<MailProvidersOfLane> {
  const settings = await laneConfigReader.mailProviderSettings(laneId); // the one read: both decisions come from it
  return {
    google: providerEnabledIn(settings, "google"),
    microsoft: settings.microsoft && providerEnabledIn(settings, "microsoft") ? { cloud: settings.microsoft.cloud, tenantIds: [...settings.microsoft.tenantIds], ...(settings.microsoft.appClientId ? { appClientId: settings.microsoft.appClientId } : {}) } : null,
  };
}

/** The public Application IDs a company's settings name for its own mail and Teams apps (T-403, D-129); null = the company uses the portal's app. Throws (a ConnectorError) when a section cannot be read: callers fail closed. */
export async function ownMicrosoftApps(laneId: LaneId): Promise<{ microsoft: string | null; teams: string | null }> {
  const [mail, teams] = await Promise.all([laneConfigReader.microsoftSettings(laneId), laneConfigReader.teamsSettings(laneId)]);
  return { microsoft: mail?.appClientId ?? null, teams: teams?.appClientId ?? null };
}
