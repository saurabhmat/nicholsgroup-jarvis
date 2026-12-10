import { loadGroup } from "@/lib/group-page";
import { startMessagesReads } from "@/lib/group-messages-reads";
import { itemAsked } from "@/lib/group-messages-address";
import { GroupMessagesPane } from "@/components/group-messages-pane";

// T-401: the pane at /group/messages: a Teams chat or a Signal conversation when the address names one (looked up in the reads' rows by the pane), else the empty pane. With no item asked for, nothing is read here.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await loadGroup();
  const query = await searchParams;
  if (!itemAsked(query)) {
    return (
      <div data-testid="inbox-reader-empty" className="flex h-full min-h-48 items-center justify-center p-6 text-body text-muted-foreground">
        Select a message to read it.
      </div>
    );
  }
  const reads = await startMessagesReads();
  return <GroupMessagesPane teams={reads.teams} signal={reads.signal} query={query} />;
}
