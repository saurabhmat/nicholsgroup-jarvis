// GET /api/lanes/<lane>/tasks/snapshot (T-378): the boards of one dashboard, read live from Monday and cached in memory. Logic and checks: lib/tasks-api.ts.
import { mondayEditingFacts } from "@nichols/approvals/wire";
import { guards } from "@/lib/guards";
import { createTasksRoutes } from "@/lib/tasks-api";
import { tasksService } from "@/lib/tasks-service";

const routes = createTasksRoutes({ guards, service: tasksService, facts: mondayEditingFacts });

export async function GET(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/tasks/snapshot">) {
  return routes.snapshot(request, (await ctx.params).laneId);
}
