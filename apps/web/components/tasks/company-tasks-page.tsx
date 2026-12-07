// The company Tasks page (T-379; spec 5.1, 11.1): the ported Tasks view for one company. A server component: it reads only the company's own settings facts through its module gate (`laneGate`: the
// Monday section's presence, `enabled` and `show_on_company_page`; no Monday call, no connector) and passes the company's code and name to the client. With no `monday` section: the existing placeholder,
// unchanged. With `show_on_company_page: false`: the one line, with the link to the group page when the person has the group view. A person who cannot read the settings (not owner or technical admin)
// gets the client, which asks the company's own route (it answers 404 or "not connected" for a company without Monday, and carries `showOnCompanyPage`).
import { PageHeader, navItem } from "@nichols/ui";
import { ModulePage } from "@/components/module-page";
import { groupLanes } from "@/lib/group-lanes";
import { readGroupSetting } from "@/lib/group-setting";
import { laneGate } from "@/lib/lane-modules";
import { loadLane } from "@/lib/lane-page";
import { ShownElsewhere, TasksApp } from "./tasks-app";

export async function CompanyTasksPage({ params }: { params: Promise<{ laneId: string }> }) {
  const lane = await loadLane((await params).laneId);
  const monday = (await laneGate(lane.laneId)).monday ?? null;
  if (monday !== null && (!monday.present || !monday.enabled)) return <ModulePage module="projects" params={params} />;
  const group = groupLanes(lane.lanes, readGroupSetting());
  if (monday !== null && !monday.showOnCompanyPage) {
    const item = navItem("projects");
    return (
      <div className="flex flex-col gap-6">
        <PageHeader eyebrow={lane.name} title={item.heading.lead} />
        <ShownElsewhere company={lane.name} groupName={group?.name ?? null} />
      </div>
    );
  }
  return <TasksApp members={[{ code: lane.laneId, name: lane.name }]} groupName={null} groupLink={group?.name ?? null} />;
}
