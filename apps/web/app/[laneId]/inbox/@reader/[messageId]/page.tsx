import { ModuleGate } from "@/components/module-gate";
import { MessagePage } from "@/components/message-page";
import { MailSettled } from "@/components/inbox-settled";

// T-349: the open mail, in the Mail page's right pane. The list's query rides on this address (?filter=, ?mailbox=, ?view=) so "Close" can return to the same list.
// T-360: a limit for the whole route (the steps inside the pane stop far sooner: 8 s, 15 s and 6 s), so a slow step ends in the pane's own message, never the platform's error page.
export const maxDuration = 60;

export default function Page(props: PageProps<"/[laneId]/inbox/[messageId]">) {
  return (
    <ModuleGate module="comms" params={props.params}>
      <MessagePage params={props.params} searchParams={props.searchParams} />
      {/* T-365: arrives with the pane: the placeholder drawn at the row click has done its work. */}
      <MailSettled />
    </ModuleGate>
  );
}
