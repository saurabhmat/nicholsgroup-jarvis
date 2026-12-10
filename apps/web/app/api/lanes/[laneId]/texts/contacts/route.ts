// GET /api/lanes/<lane>/texts/contacts?connection=<id> (T-398): the person's own contacts and groups for "New message", read live from the bridge (read only; names as untrusted text, no number). Checks: lib/signal-send-api.ts.
import { guards } from "@/lib/guards";
import { createSignalPeersRoutes } from "@/lib/signal-send-api";
import { signalPeersDeps } from "@/lib/signal-peers-real";

const routes = createSignalPeersRoutes(signalPeersDeps(guards));

export async function GET(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/contacts">) {
  return routes.contacts(request, (await ctx.params).laneId);
}
