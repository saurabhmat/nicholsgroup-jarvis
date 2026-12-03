import { ModuleGate } from "@/components/module-gate";
import { EmptyReader } from "@/components/inbox-layout";

// T-349: the pane at /inbox (no mail open).
export default function Page(props: PageProps<"/[laneId]/inbox">) {
  return (
    <ModuleGate module="comms" params={props.params}>
      <EmptyReader />
    </ModuleGate>
  );
}
