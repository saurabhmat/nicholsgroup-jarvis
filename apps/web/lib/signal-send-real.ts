// The production wiring of the Signal composer's gates (T-398): the approvals facts of the company and whether the person's authenticator code is fresh, for each of the person's own Signal connections.
// Server only. READ ONLY: no send, no bridge call. The page calls `signalSendViewsFor` once after `signalPageFor`; the logic is lib/signal-send-gates.ts.
import "server-only";
import { approvalsDeps, signalStepUpWindow } from "@nichols/approvals/wire";
import type { LaneId } from "@nichols/core";
import { guards } from "./guards";
import { signalSendViewOf, type SignalSendFacts, type SignalSendView } from "./signal-send-gates";
import type { SignalSendInputs } from "./signal-texts";

export type SignalSendDeps = {
  readFacts: (laneId: string, connectionId: string) => Promise<SignalSendFacts>;
  stepUpFresh: (laneId: string) => Promise<boolean>;
  now?: () => number;
};

/** One view per own connection id. A fact that cannot be read makes THAT connection "unavailable" (the composer says so); it never throws into the page. */
export async function signalSendViewsWith(deps: SignalSendDeps, laneId: string, inputs: SignalSendInputs): Promise<Record<string, SignalSendView>> {
  const nowMs = (deps.now ?? Date.now)();
  let fresh: boolean | null = null;
  const out: Record<string, SignalSendView> = {};
  for (const connection of inputs.connections) {
    let facts: SignalSendFacts | null = null;
    try {
      facts = await deps.readFacts(laneId, connection.id);
    } catch {
      facts = null; // the class is not even logged: nothing here is content, and the page's own read already reports an outage
    }
    // the code is asked only when every other gate is open: it is the last gate and the only one the person can lift here
    let view = signalSendViewOf({ inputs, connection, facts, stepUpFresh: true, nowMs });
    if (view.kind === "ready") {
      fresh ??= await deps.stepUpFresh(laneId).catch(() => false);
      view = signalSendViewOf({ inputs, connection, facts, stepUpFresh: fresh, nowMs });
    }
    out[connection.id] = view;
  }
  return out;
}

export const signalSendDeps: SignalSendDeps = {
  readFacts: async (laneId, connectionId) => {
    const f = await approvalsDeps.readFacts(laneId as LaneId, connectionId);
    return { writeActionsAllowed: f.writeActionsAllowed, approvalsLive: f.approvalsLive, storeOutboundDrafts: f.storeOutboundDrafts };
  },
  // The Signal window has the Teams bounds (300 - 43,200; the guard's option is named for Teams, which introduced it) and is read on the server from the company's settings, never from a request.
  stepUpFresh: async (laneId) => {
    const g = await guards();
    try {
      await g.requireStepUp(await signalStepUpWindow(laneId as LaneId), { window: "teams" });
      return true;
    } catch {
      return false;
    }
  },
};

export const signalSendViewsFor = (laneId: string, inputs: SignalSendInputs): Promise<Record<string, SignalSendView>> => signalSendViewsWith(signalSendDeps, laneId, inputs);
