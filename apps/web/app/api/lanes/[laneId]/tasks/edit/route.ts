// POST /api/lanes/<lane>/tasks/edit (T-382): "the person's click is the approval" for a Monday edit. THE one file outside the approvals package that may name `runMondayEdit` (rule 5; the lint restriction and
// the boundary test say so). Every guard of the request is in lib/tasks-api.ts (`edit`); every gate of spec 9.5 is enforced by `runMondayEdit`, the database and the writer. No Monday call is made here.
import { runMondayEdit } from "@nichols/approvals/wire";
import { guards } from "@/lib/guards";
import { createTasksRoutes } from "@/lib/tasks-api";
import { tasksService } from "@/lib/tasks-service";

// Each action reads Monday a few times, writes once and reads back; an archive request holds ten of them one after the other (the page sends chunks of ten) and stops starting new ones after 90 s
// (EDIT_BUDGET_MS), so 120 s covers the last one that began. The same literal as EDIT_MAX_DURATION_S (a route's segment config must be a literal; a test pins them together).
export const maxDuration = 120;

const routes = createTasksRoutes({ guards, service: tasksService, runEdit: runMondayEdit });

export async function POST(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/tasks/edit">) {
  return routes.edit(request, (await ctx.params).laneId);
}
