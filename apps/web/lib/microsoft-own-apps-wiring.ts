// The production dependencies of the card "This company's Microsoft apps" (T-403): the guards of the request, the company's own Application IDs and the connector's narrow surface. Server only.
import "server-only";
import { isAppSecretShape, microsoftAppSecretsStatus, ownMicrosoftApps, storeMicrosoftAppSecret } from "@nichols/connectors/microsoft-settings";
import type { Guards } from "@nichols/core/auth";
import type { OwnAppActionDeps, OwnAppsDeps } from "./microsoft-own-apps";

export const ownAppsDeps = (g: Pick<Guards, "requireRole" | "requireStepUp">): OwnAppsDeps => ({
  guards: g,
  apps: ownMicrosoftApps,
  status: (client, laneId) => microsoftAppSecretsStatus(client as never, laneId),
});

export const ownAppActionDeps = (guards: OwnAppActionDeps["guards"], sameOrigin: OwnAppActionDeps["sameOrigin"]): OwnAppActionDeps => ({
  guards,
  apps: ownMicrosoftApps,
  isShape: isAppSecretShape,
  store: (client, laneId, kind, secret) => storeMicrosoftAppSecret(client as never, laneId, kind, secret),
  sameOrigin,
});
