// The group Tasks page (T-379; spec 12): the ported Tasks view over the member companies. A group file: it reads nothing and calls nothing itself. The member list comes from `readGroupTasks` (the
// fan-out file: each member's own module list and Monday facts), the page draws the client app, and the browser then asks each member's OWN snapshot route (never one company's boards through
// another company's route). With no member left: the one line of spec 12.
import { TasksApp } from "@/components/tasks/tasks-app";
import type { TasksMember } from "@/lib/group-home";

export function GroupTasksBody({ groupName, members }: { groupName: string; members: readonly TasksMember[] }) {
  if (members.length === 0) return <div className="rounded-xl border border-border bg-card p-6 text-body">No Monday boards are connected in {groupName}.</div>;
  return <TasksApp members={members.map((m) => ({ code: m.code, name: m.name }))} groupName={groupName} />;
}
