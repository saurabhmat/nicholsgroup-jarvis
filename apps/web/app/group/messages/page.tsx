// Group Messages (T-315, spec 11.4): the merged chat list; a row opens the chat in its own company's Messages page. Reads no address. Access is re-checked here on every request.
import { Suspense } from "react";
import { loadGroup } from "@/lib/group-page";
import { readMessages } from "@/lib/group-home";
import { GroupMessages } from "@/components/group-messages-page";
import { CardSkeleton } from "@/components/page-skeleton";
import { PageHeader } from "@nichols/ui";

export default async function Page() {
  const group = await loadGroup();
  // One chat-list read per member company, started now (each never rejects); the list waits for them inside its own boundary.
  const results = readMessages(group);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader eyebrow={group.name} title="Messages" />
      <Suspense fallback={<CardSkeleton />}>
        <GroupMessages results={results} />
      </Suspense>
    </div>
  );
}
