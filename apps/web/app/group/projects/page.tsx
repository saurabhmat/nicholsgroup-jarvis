// Group Tasks (T-379, spec 12): `/group/projects`. Nothing is taken from the address: the page lists the members that show Tasks (each company's own module list) and the browser asks each member's own
// snapshot route. Access is re-checked here on every request.
import { GroupTasksBody } from "@/components/group-tasks-page";
import { readGroupTasks } from "@/lib/group-home";
import { loadGroup } from "@/lib/group-page";

export default async function Page() {
  const group = await loadGroup();
  const members = await readGroupTasks(group);
  return <GroupTasksBody groupName={group.name} members={members} />;
}
