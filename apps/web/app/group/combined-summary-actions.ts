"use server";
// The ONE server action file under app/group (T-323, docs/specs/group-summary.md 6.6 - 6.8): the model-written paragraph across the companies a person OWNS. Three functions, each with NO parameter:
//   ensureCombinedSummary()      the automatic start (a client effect, once per page load, only when the page found two or more qualifying companies, the AI set up and no matching paragraph);
//   regenerateCombinedSummary()  the "Regenerate" menu item (the database refuses it for 30 minutes after ANY combined attempt);
//   combinedSummaryState()       the cheap read: is a run open, did the newest one fail or hit a gate, is the AI set up. No claim, no model call, no write.
// Nothing comes from the client: not a lane, not an id, not a flag. The companies are the ones THIS session lists (`guards().listLanes()` then `groupLanes`, the same path as `loadGroup`, and the group
// setting: with the group switched off every function answers "nothing" and does nothing). Each company is then opened by lib/combined-summary-run.ts with that company's own owner check; this file opens
// no company and imports no model module. The run goes into `after()` (handed over as `keepAlive`): the response is never held by the model; a refusal (a pause, the day's cap) comes back within a short
// window. Errors are codes: a person who does not qualify gets the same "nothing" as a person whose companies do not, and no function ever returns a provider message, a summary line or a policy detail.
// Logs: the run logs counts and codes only; this file logs nothing.
import { AuthError } from "@nichols/core/auth";
import { after } from "next/server";
import { groupLanes } from "@/lib/group-lanes";
import { readGroupSetting } from "@/lib/group-setting";
import { guards } from "@/lib/guards";
import { combinedSummaryPoll, startCombinedSummary, type CombinedPoll, type CombinedStart } from "@/lib/combined-summary-run";

const NOTHING: CombinedStart = { kind: "nothing" };
const UNAVAILABLE: CombinedStart = { kind: "unavailable" };
const QUIET: CombinedPoll = { eligible: false, running: false, gate: null, failed: false, configured: true, hint: null };

/** The session's own group: the guards' lane list, narrowed by the group setting. Null for no group, no session, a session that needs MFA or a person who may not (all the same answer); any other error is thrown. */
async function sessionGroup() {
  try {
    const g = await guards();
    const lanes = await g.listLanes();
    const group = groupLanes(lanes, readGroupSetting());
    return group ? { g, members: group.members.map(({ laneId, name }) => ({ laneId, name })) } : null;
  } catch (e) {
    if (e instanceof AuthError) return null;
    throw e;
  }
}

async function start(regenerate: boolean): Promise<CombinedStart> {
  try {
    const s = await sessionGroup();
    if (s === null) return NOTHING;
    return await startCombinedSummary(s.g, s.members, { regenerate, keepAlive: (work) => after(work) });
  } catch {
    return UNAVAILABLE; // a code, never the error
  }
}

/** The automatic start. */
export async function ensureCombinedSummary(): Promise<CombinedStart> {
  return start(false);
}

/** The Regenerate menu item. */
export async function regenerateCombinedSummary(): Promise<CombinedStart> {
  return start(true);
}

/** The read for polling and for the page's own render. */
export async function combinedSummaryState(): Promise<CombinedPoll> {
  try {
    const s = await sessionGroup();
    return s === null ? QUIET : await combinedSummaryPoll(s.g, s.members);
  } catch {
    return QUIET;
  }
}
