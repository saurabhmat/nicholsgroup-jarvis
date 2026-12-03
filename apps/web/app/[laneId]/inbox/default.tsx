import { ModuleGate } from "@/components/module-gate";
import { InboxPage, startInbox } from "@/components/inbox-page";

// T-349: the `children` slot on a hard load of /inbox/<id>, where page.tsx does not match: the list, first page of "All" unless Next passes the address's query (then that query is used).
type DefaultProps = { params: Promise<{ laneId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default function Default(props: DefaultProps) {
  const searchParams = props.searchParams ?? Promise.resolve({});
  startInbox(props.params, searchParams);
  return (
    <ModuleGate module="comms" params={props.params}>
      <InboxPage params={props.params} searchParams={searchParams} />
    </ModuleGate>
  );
}
