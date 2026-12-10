// T-401: the `children` slot on a hard load of /group/messages/<CODE>/<id>, where page.tsx does not match: the list as page.tsx draws it.
import { Suspense } from "react";
import { loadGroup } from "@/lib/group-page";
import { startMessagesReads } from "@/lib/group-messages-reads";
import { GroupMessagesAll } from "@/components/group-messages-all";
import { CardSkeleton } from "@/components/page-skeleton";

export default async function Default({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await loadGroup();
  const reads = await startMessagesReads();
  return (
    <Suspense fallback={<CardSkeleton />}>
      <GroupMessagesAll reads={reads} query={(await searchParams) ?? {}} />
    </Suspense>
  );
}
