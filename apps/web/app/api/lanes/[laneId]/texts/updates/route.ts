// GET /api/lanes/<lane>/texts/updates (T-396): has anything changed in the person's OWN Signal conversations since the page was drawn? Database only, never the bridge; 12 a minute per person. Logic and checks: lib/signal-texts-api.ts.
import { guards } from "@/lib/guards";
import { createSignalTextsRoutes } from "@/lib/signal-texts-api";

const routes = createSignalTextsRoutes({ guards });

export async function GET(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/updates">) {
  return routes.updates(request, (await ctx.params).laneId);
}
