import { ModuleGate } from "@/components/module-gate";
import { CompanyTasksPage } from "@/components/tasks/company-tasks-page";

export default function Page(props: PageProps<"/[laneId]/projects">) {
  return (
    <ModuleGate module="projects" params={props.params}>
      <CompanyTasksPage params={props.params} />
    </ModuleGate>
  );
}
