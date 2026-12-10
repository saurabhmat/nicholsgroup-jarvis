// POST and GET /api/lanes/<lane>/texts/link (T-394): link, poll, cancel and disconnect the signed-in person's OWN Signal connection. Logic and checks: lib/signal-link-api.ts.
import { guards } from "@/lib/guards";
import { createSignalLinkRoutes } from "@/lib/signal-link-api";
import { signalLinkRouteDeps } from "@/lib/signal-wiring";

const routes = createSignalLinkRoutes(signalLinkRouteDeps(guards));

export async function POST(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/link">) {
  return routes.POST(request, (await ctx.params).laneId);
}
export async function GET(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/link">) {
  return routes.GET(request, (await ctx.params).laneId);
}
