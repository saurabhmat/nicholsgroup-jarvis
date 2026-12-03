// Group Messages (T-346, D-103 (b), D-109 (a)): the same placeholder every company shows, like Contacts (app/group/contacts/page.tsx). Not a module, so always listed. Access is re-checked on every request.
import { loadGroup } from "@/lib/group-page";
import { EmptyState, navItem, PageHeader } from "@nichols/ui";

export default async function Page() {
  const group = await loadGroup();
  const item = navItem("texts");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow={group.name} title={item.heading.lead} />
      <EmptyState title={item.placeholder.title} description={item.placeholder.description} />
    </div>
  );
}
