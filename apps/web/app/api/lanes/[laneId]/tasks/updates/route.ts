// GET /api/lanes/<lane>/tasks/updates?item=<id> (T-378): the newest comments of one item, as plain text. Logic and checks: lib/tasks-api.ts.
import { guards } from "@/lib/guards";
import { createTasksRoutes } from "@/lib/tasks-api";
import { tasksService } from "@/lib/tasks-service";

const routes = createTasksRoutes({ guards, service: tasksService });

export async function GET(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/tasks/updates">) {
  return routes.updates(request, (await ctx.params).laneId);
}
