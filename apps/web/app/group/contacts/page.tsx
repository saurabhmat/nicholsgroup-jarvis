// Group Contacts (T-307, spec 11.5): the same placeholder every company shows. Not a module, so always listed. Access is re-checked on every request.
import { loadGroup } from "@/lib/group-page";
import { EmptyState, navItem, PageHeader } from "@nichols/ui";

export default async function Page() {
  const group = await loadGroup();
  const item = navItem("contacts");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow={group.name} title={item.heading.lead} />
      <EmptyState title={item.placeholder.title} description={item.placeholder.description} />
    </div>
  );
}
