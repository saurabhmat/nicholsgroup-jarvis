// "Monday.com" row of Settings -> Connections (T-378; spec 6.4). Shown only to owner or admin_technical at AAL2 for a company whose Monday settings are on (see lib/monday-connection.ts); the actions check
// the role, AAL2 and the authenticator step-up again on the server. The row shows the state, "Connected as <Monday user> · account <slug>" and the time of the last check; never the token or any Monday id.
import { Badge } from "@nichols/ui";
import type { MondayRowState, MondaySectionView } from "@/lib/monday-connection";
import { ConnectionRow, when } from "./connection-rows";
import { MondayConnectionActions } from "./monday-connection-actions";

const LABEL: Record<MondayRowState, { text: string; variant: "success" | "alert" | "muted" }> = {
  not_connected: { text: "Not connected", variant: "muted" },
  connected: { text: "Connected", variant: "success" },
  degraded: { text: "Connected, with problems", variant: "alert" },
  reconnect_required: { text: "Reconnect needed", variant: "alert" },
};

export function MondayRows({ laneId, view }: { laneId: string; view: MondaySectionView }) {
  const label = LABEL[view.state];
  const account =
    view.state === "not_connected" ? (
      <span className="text-muted-foreground">Not connected</span>
    ) : view.userName ? (
      <span>
        Connected as {view.userName}
        {view.accountSlug ? ` · account ${view.accountSlug}` : ""}
      </span>
    ) : (
      <span>Connected</span>
    );
  return (
    <ConnectionRow
      testId="monday-connection"
      provider="Monday.com"
      sub="Tasks, read-only"
      account={account}
      status={<Badge variant={label.variant}>{label.text}</Badge>}
      lastSync={view.lastCheckAt ? `Checked ${when(view.lastCheckAt)}` : "Not checked yet"}
      actions={view.unavailable ? <span className="text-small text-muted-foreground">Status unavailable</span> : <MondayConnectionActions laneId={laneId} connectionId={view.connectionId} stepUpFresh={view.stepUpFresh} />}
      note={view.state === "reconnect_required" ? "Monday needs a new token: replace it here." : null}
    />
  );
}

export function MondayNotes() {
  return (
    <p className="text-small text-muted-foreground" data-testid="monday-notes">
      Monday is read-only for now: the portal shows boards and comments and changes nothing in Monday. The token is stored encrypted and is never shown again. Disconnect deletes it from the portal only; to end the token itself,
      regenerate it in Monday (Developers, My access tokens).
    </p>
  );
}
