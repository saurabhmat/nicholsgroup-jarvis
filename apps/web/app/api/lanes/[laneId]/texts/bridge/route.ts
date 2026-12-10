// POST /api/lanes/<lane>/texts/bridge (T-394): the Signal bridge card's actions (create or replace the secrets, remove them, check now). Logic and checks: lib/signal-bridge-api.ts.
import { guards } from "@/lib/guards";
import { createSignalBridgeRoute } from "@/lib/signal-bridge-api";
import { signalBridgeRouteDeps } from "@/lib/signal-wiring";

const route = createSignalBridgeRoute(signalBridgeRouteDeps(guards));

export async function POST(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/bridge">) {
  return route(request, (await ctx.params).laneId);
}
