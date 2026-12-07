// POST /api/lanes/<lane>/tasks/portal (T-380): ranks, task priorities and completed projects, the portal's own data (never Monday). Logic and checks: lib/tasks-api.ts.
import { guards } from "@/lib/guards";
import { createTasksRoutes } from "@/lib/tasks-api";
import { tasksService } from "@/lib/tasks-service";

const routes = createTasksRoutes({ guards, service: tasksService });

export async function POST(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/tasks/portal">) {
  return routes.portal(request, (await ctx.params).laneId);
}
