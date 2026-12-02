import { ModuleGate } from "@/components/module-gate";
import { MessagePage } from "@/components/message-page";

// T-349: the open mail, in the Mail page's right pane. The list's query rides on this address (?filter=, ?mailbox=, ?view=) so "Close" can return to the same list.
export default function Page(props: PageProps<"/[laneId]/inbox/[messageId]">) {
  return (
    <ModuleGate module="comms" params={props.params}>
      <MessagePage params={props.params} searchParams={props.searchParams} />
    </ModuleGate>
  );
}
