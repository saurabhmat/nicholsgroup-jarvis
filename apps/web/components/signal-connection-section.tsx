// The two Signal rows of Settings -> Connections (T-394; spec 9.3): "Signal bridge" (owner, admin_technical) and "Your Signal" (the company's link roles, plus health for administrators). Which rows appear is
// decided by lib/signal-connection.ts; this only draws.
import type { SignalBridgeView, YourSignalView } from "@/lib/signal-connection";
import { SignalBridgeRow } from "./signal-bridge-row";
import { YourSignalRow } from "./signal-your-row";

export function SignalRows({ laneId, bridge, yours }: { laneId: string; bridge: SignalBridgeView | null; yours: YourSignalView | null }) {
  return (
    <>
      {bridge ? <SignalBridgeRow laneId={laneId} view={bridge} /> : null}
      {yours ? <YourSignalRow laneId={laneId} view={yours} /> : null}
    </>
  );
}

export function SignalNotes() {
  return (
    <p className="text-small text-muted-foreground" data-testid="signal-notes">
      Signal messages are read by the portal&apos;s own Signal bridge from the day you link, and only you can see yours here. The bridge decrypts them, so it is one more service that holds your messages. Disconnect removes the
      link in the portal; the phone must also remove &quot;Nichols Portal&quot; (Signal, Settings, Linked devices).
    </p>
  );
}
