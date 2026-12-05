import { ModuleGate } from "@/components/module-gate";
import { InboxLayoutShell } from "@/components/inbox-layout";

// T-349: the Mail LAYOUT draws the header and the two panes once. `children` is the list (page.tsx, or default.tsx on a hard load of /inbox/<id>); `reader` is the pane (@reader). A layout is not
// rendered again when only the pane's segment changes, and the `children` slot keeps its page on a soft navigation to /inbox/<id>, so a row click leaves the list mounted and scrolled (as on Teams).
// A layout runs beside its page, not before it, so the module gate is checked HERE too, and again in every slot page. The layout reads no address and starts no read.
// T-360: a limit for the whole route (the steps inside the pane stop far sooner: 8 s, 15 s and 6 s), so a slow step ends in the pane's own message, never the platform's error page.
export const maxDuration = 60;

export default function InboxLayout({ children, reader, params }: LayoutProps<"/[laneId]/inbox">) {
  return (
    <ModuleGate module="comms" params={params}>
      <InboxLayoutShell params={params} list={children} reader={reader} />
    </ModuleGate>
  );
}
