// POST /api/lanes/<lane>/texts/read (T-396): opening a Signal conversation records the portal's own read marker (`core.signal_mark_read`; nothing is changed in Signal). Logic and checks: lib/signal-texts-api.ts.
import { guards } from "@/lib/guards";
import { createSignalTextsRoutes } from "@/lib/signal-texts-api";

const routes = createSignalTextsRoutes({ guards });

export async function POST(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/read">) {
  return routes.read(request, (await ctx.params).laneId);
}
