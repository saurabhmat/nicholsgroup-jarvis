// The production dependencies of the Signal Messages page (T-396): the request's guards and the company's Signal settings. Server only. The page, the updates route and the group fan-out call these;
// the logic is lib/signal-texts.ts (database only, never the bridge).
import "server-only";
import { guards } from "./guards";
import { signalSettingsLite } from "./signal-wiring";
import { signalGroupWith, signalPageWith, type GroupSignalRead, type SignalPageView, type SignalTextsDeps } from "./signal-texts";

export const signalTextsDeps: SignalTextsDeps = { guards, settings: signalSettingsLite };

/** The company page's view for the signed-in person (`conv` and `pages` come from the address; both are validated inside). */
export function signalPageFor(laneId: string, query: { conv?: unknown; pages?: unknown }): Promise<SignalPageView> {
  return signalPageWith(laneId, query, signalTextsDeps);
}

/** One company's conversations for the group list (null: silent). */
export function signalGroupFor(laneId: string): Promise<GroupSignalRead | null> {
  return signalGroupWith(laneId, signalTextsDeps);
}
