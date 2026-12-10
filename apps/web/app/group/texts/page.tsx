// Group Messages (T-346, D-103 (b), D-109 (a); T-396, docs/specs/signal.md 9.2): the person's own Signal conversations of every member company with Signal switched on and shown in the group, merged, each row with its company's name
// (a click opens the company's own Messages page); the same placeholder every company shows when no company has Signal. The reads (`readSignal`: database only, one per member company) start now and are awaited inside Suspense.
// Access is re-checked on every request.
import { Suspense } from "react";
import { loadGroup } from "@/lib/group-page";
import { readSignal } from "@/lib/group-home";
import { GroupSignal } from "@/components/group-signal-page";
import { CardSkeleton } from "@/components/page-skeleton";
import { navItem, PageHeader } from "@nichols/ui";

export default async function Page() {
  const group = await loadGroup();
  const item = navItem("texts");
  const results = readSignal(group);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow={group.name} title={item.heading.lead} />
      <Suspense fallback={<CardSkeleton />}>
        <GroupSignal results={results} />
      </Suspense>
    </div>
  );
}
