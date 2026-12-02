import { ModuleGate } from "@/components/module-gate";
import { EmptyReader } from "@/components/inbox-layout";

// T-349: the pane where no @reader page matches (a hard load of any address under /inbox that is not a mail).
export default function Default(props: { params: Promise<{ laneId: string }> }) {
  return (
    <ModuleGate module="comms" params={props.params}>
      <EmptyReader />
    </ModuleGate>
  );
}
