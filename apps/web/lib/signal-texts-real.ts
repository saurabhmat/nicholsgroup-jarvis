// The production dependencies of the Signal Messages page (T-396): the request's guards and the company's Signal settings (read through the person's own session, never a connector). Server only. The page, the updates route and the group fan-out call these;
// the logic is lib/signal-texts.ts (database only, never the bridge).
import "server-only";
import { guards } from "./guards";
import { readSignalSettings } from "./signal-settings-read";
import { signalGroupWith, signalPageWith, type GroupSignalRead, type SignalPageView, type SignalTextsDeps } from "./signal-texts";

export const signalTextsDeps: SignalTextsDeps = { guards, settings: readSignalSettings };

/** The company page's view for the signed-in person (`conv` and `pages` come from the address; both are validated inside). */
export function signalPageFor(laneId: string, query: { conv?: unknown; pages?: unknown }, surface: "company" | "group" = "company"): Promise<SignalPageView> {
  return signalPageWith(laneId, query, signalTextsDeps, surface);
}

/** One company's conversations for the group list (null: silent). */
export function signalGroupFor(laneId: string): Promise<GroupSignalRead | null> {
  return signalGroupWith(laneId, signalTextsDeps);
}
