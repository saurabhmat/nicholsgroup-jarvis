// POST /api/lanes/<lane>/texts/start (T-398): "New message" finds or creates the person's conversation row for a contact or group of the bridge's live list BEFORE any proposal; it sends nothing. Checks: lib/signal-send-api.ts.
import { guards } from "@/lib/guards";
import { createSignalPeersRoutes } from "@/lib/signal-send-api";
import { signalPeersDeps } from "@/lib/signal-peers-real";

const routes = createSignalPeersRoutes(signalPeersDeps(guards));

export async function POST(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/start">) {
  return routes.start(request, (await ctx.params).laneId);
}
