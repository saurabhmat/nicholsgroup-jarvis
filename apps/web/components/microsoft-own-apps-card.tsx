// The card "This company's Microsoft apps" (T-403, D-129), inside Settings -> Connections. Drawn only when lib/microsoft-own-apps.ts returns a view: owner or admin_technical at AAL2, for a company whose
// settings name an app of its own. Per app: the Application ID (public), "Secret stored on <date>" or "No secret yet", and the form. Never a secret.
import { Badge } from "@nichols/ui";
import type { OwnAppsView } from "@/lib/microsoft-own-apps";
import { when } from "./connection-rows";
import { MicrosoftAppSecretForm } from "./microsoft-app-secret-form";

export function MicrosoftOwnApps({ view }: { view: OwnAppsView }) {
  return (
    <section aria-labelledby="own-apps-title" data-testid="own-microsoft-apps" className="flex flex-col gap-3 border-t border-border pt-4">
      <div>
        <h3 id="own-apps-title" className="text-body font-medium text-foreground">
          This company&apos;s Microsoft apps
        </h3>
        <p className="text-small text-muted-foreground">This company signs in to Microsoft with its own apps. The client secret of each app is kept encrypted and is never shown again.</p>
      </div>
      <ul className="flex flex-col divide-y divide-border">
        {view.apps.map((a) => (
          <li key={a.kind} data-testid={`own-app-${a.kind}`} className="flex flex-col gap-2 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{a.label}</span>
              <span className="text-small text-muted-foreground">
                Application ID: <span data-testid={`own-app-id-${a.kind}`}>{a.applicationId}</span>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-small" data-testid={`own-app-status-${a.kind}`}>
              {view.unavailable ? (
                <span className="text-muted-foreground">Status unavailable</span>
              ) : a.secretSetAt ? (
                <Badge variant="success">Secret stored on {when(a.secretSetAt)}</Badge>
              ) : (
                <Badge variant="muted">No secret yet</Badge>
              )}
            </div>
            <MicrosoftAppSecretForm laneId={view.laneId} kind={a.kind} label={a.label} replace={a.secretSetAt !== null} stepUpFresh={view.stepUpFresh} />
          </li>
        ))}
      </ul>
    </section>
  );
}
