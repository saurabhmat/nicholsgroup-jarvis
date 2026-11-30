// Group Inbox (T-313, spec 11.2): `/group/inbox?filter=&view=&c.<CODE>=`. One of the two group pages that take `searchParams` (with Calendar and Finance). It passes the address to the reader, which looks at
// `filter`, `view` and, for each MEMBER company, that company's cursor key (`c.<CODE>`, the code coming from the access check, never from the address). Access is re-checked here on every request.
import { loadGroup } from "@/lib/group-page";
import { readInbox } from "@/lib/group-home";
import { GroupInbox } from "@/components/group-inbox-page";
import { PageHeader } from "@nichols/ui";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const group = await loadGroup();
  // One read per member company, started now (each never rejects); the list waits for them inside its own boundary, behind the heading.
  const read = readInbox(group, await searchParams);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader eyebrow={group.name} title="Inbox" />
      <GroupInbox read={read} />
    </div>
  );
}
