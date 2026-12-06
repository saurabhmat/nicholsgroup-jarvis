// Group Messages (T-315, spec 11.4): the merged chat list; T-375: a row opens the chat on the right of this page, in the company's own conversation pane. Reads `company`, `account` (T-372), `conn` and `chat` (T-375) only, each looked up in what the reads returned before use. Access is re-checked here on every request.
import { Suspense } from "react";
import { loadGroup } from "@/lib/group-page";
import { readMessages } from "@/lib/group-home";
import { GroupMessages } from "@/components/group-messages-page";
import { CardSkeleton } from "@/components/page-skeleton";
import { PageHeader } from "@nichols/ui";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const group = await loadGroup();
  // One chat-list read per member company, started now (each never rejects); the list waits for them inside its own boundary.
  const results = readMessages(group);
  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[44rem]" data-testid="group-messages-page">
      <PageHeader eyebrow={group.name} title="Teams" />
      <Suspense fallback={<CardSkeleton />}>
        <GroupMessages results={results} query={await searchParams} />
      </Suspense>
    </div>
  );
}
