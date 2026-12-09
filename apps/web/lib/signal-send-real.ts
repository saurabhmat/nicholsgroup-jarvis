// The production wiring of the Signal composer's gates (T-398): the approvals facts of the company and whether the person's authenticator code is fresh, for each of the person's own Signal connections.
// Server only. READ ONLY: no send, no bridge call. The page calls `signalSendViewsFor` once after `signalPageFor`; the logic is lib/signal-send-gates.ts.
import "server-only";
import { approvalsDeps, signalStepUpWindow } from "@nichols/approvals/wire";
import type { LaneId } from "@nichols/core";
import { guards } from "./guards";
import { signalSendViewsWith, type SignalSendDeps, type SignalSendFacts, type SignalSendView } from "./signal-send-gates";
import type { SignalSendInputs } from "./signal-texts";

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
