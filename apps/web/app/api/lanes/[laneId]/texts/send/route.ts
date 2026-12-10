// POST /api/lanes/<lane>/texts/send (T-398): "Send = your approval" for a Signal message. THE one file outside the approvals package that may name `sendSignalMessage` (rule 5; the lint restriction and the boundary test say so):
// every other check (same site, AAL2, the Signal step-up window, the company, the browser's text hash, the limits, the gates) is in lib/signal-send-api.ts and in the approvals module.
import { sendSignalMessage, signalStepUpWindow } from "@nichols/approvals/wire";
import { signalTextHash } from "@nichols/approvals/server";
import { signalFailureSentence } from "@nichols/connectors/signal-write-pure";
import { guards } from "@/lib/guards";
import { readSignalSettings } from "@/lib/signal-settings-read";
import { createSignalSendRoutes } from "@/lib/signal-send-api";

const routes = createSignalSendRoutes({ guards, window: signalStepUpWindow, run: sendSignalMessage, hashOf: signalTextHash, failureSentence: signalFailureSentence, settings: readSignalSettings });

export async function POST(request: Request, ctx: RouteContext<"/api/lanes/[laneId]/texts/send">) {
  return routes.send(request, (await ctx.params).laneId);
}
