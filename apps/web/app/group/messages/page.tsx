// Group Messages (T-401): the one list of mail, Teams chats and Signal conversations, `/group/messages?source=&company=` (the open Teams chat or Signal conversation is in the address too, read by the pane). One of the group pages that
// take `searchParams`: the list looks only at `source` and `company` (each looked up in what the reads returned) and the pane at the open item. Access is re-checked here on every request.
import { Suspense } from "react";
import { loadGroup } from "@/lib/group-page";
import { startMessagesReads } from "@/lib/group-messages-reads";
import { GroupMessagesAll } from "@/components/group-messages-all";
import { CardSkeleton } from "@/components/page-skeleton";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await loadGroup();
  const reads = await startMessagesReads(); // the three reads, started now (each never rejects); the list waits for them inside its own boundary
  return (
    <Suspense fallback={<CardSkeleton />}>
      <GroupMessagesAll reads={reads} query={await searchParams} />
    </Suspense>
  );
}
