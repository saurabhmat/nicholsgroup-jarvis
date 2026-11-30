// Combined summary, Part B: the per-company READ and the ONE eligibility rule (T-322, docs/specs/group-summary.md 6.2, 6.3).
// Two functions, both for ONE company and both through that company's own client: `combinedEligible` (does this company take part in a combined paragraph for this person, and
// from which saved summary) and `latestCombined` (this company's own stored copy of the newest paragraph). The run (lib/combined-summary-run.ts) and the group reader (lib/group-home.ts
// `readCombined`) both call `combinedEligible`, so the two can never disagree about who qualifies. Server-only: it reads with the signed-in person's own client.
// Reads only. Nothing here writes, calls a model or reaches an external system.
import "server-only";
import type { LaneId } from "@nichols/core";
import type { Guards } from "@nichols/core/auth";
import type { LaneClient } from "@nichols/core/lane-router";
import { latestBriefing } from "./briefing";
import { loadLaneGateStrict } from "./lane-modules";

const LANE_RE = /^[A-Z]{1,8}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTE_RE = /^[a-z_]{1,64}$/;
/** The limits the database enforces on a stored copy (brief.combined_content_ok); a row outside them is not shown. */
export const COMBINED_LINES_MAX = 4;
export const COMBINED_LINE_CHARS = 400;

/** What the combined run takes from a company's saved summary: exactly the fields the composer may see, plus the id and time. Nothing else of the briefing is kept. */
export type CombinedSource = {
  id: string;
  /** ISO instant the summary was prepared. */
  preparedAt: string;
  lines: string[];
  priorities: { text: string; reason: string }[];
};

/** One company that takes part. `client` is that company's own lane client (for the run's claim and save); `userId` the verified person. The reader keeps only `source.id` and `source.preparedAt`. */
export type CombinedEligible = { userId: string; client: LaneClient; source: CombinedSource };

/**
 * Spec 6.2, for ONE company, through that company's own `requireRole(laneId, ["owner"])` and client. Null (never an error, never a reason) unless ALL hold:
 *  1. the person is `owner` there;
 *  2. its lane policy is `cross_lane_summary_allowed = 'summary'` (read through the same query form the briefing start uses);
 *  3. the CURRENT `llm_allowed_categories` still hold every category the saved summary was written from (`email` unless its notes say `email_not_allowed`; `calendar` unless `calendar_not_allowed`);
 *  4. the person's own latest summary exists and is not `failed`;
 *  5. (added here, fail closed) that summary has something to combine: at least one line or priority;
 *  6. (T-323) the company shows the Mail module to this person (`comms`, the module list the group card's Part A uses to leave a company out). Read through the owner's own client, so an unreadable
 *     list EXCLUDES the company (the page-level `laneGate` answers "shown" on an error, which is right for drawing and wrong here), and it needs no request cookies (it runs inside `after()`).
 * Any error, a missing row or any other value excludes the company.
 */
export async function combinedEligible(g: Pick<Guards, "requireRole">, laneId: string): Promise<CombinedEligible | null> {
  if (typeof laneId !== "string" || !LANE_RE.test(laneId)) return null;
  try {
    const { client, session } = await g.requireRole(laneId as LaneId, ["owner"]);
    if (typeof session.userId !== "string" || session.userId === "") return null;
    const [pol, saved, gate] = await Promise.all([
      client.schema("core").from("lane_policies").select("cross_lane_summary_allowed, llm_allowed_categories").eq("lane_id", laneId).maybeSingle(),
      latestBriefing(client, laneId),
      loadLaneGateStrict(client, laneId),
    ]);
    if (gate === null || !gate.visible("comms")) return null;
    if (pol.error || !pol.data) return null;
    if (pol.data.cross_lane_summary_allowed !== "summary") return null;
    // `latestBriefing` answers null for an unreadable read: the same as "no summary".
    if (!saved || saved.status === "failed" || !UUID_RE.test(saved.id)) return null;
    const cats: unknown[] = Array.isArray(pol.data.llm_allowed_categories) ? pol.data.llm_allowed_categories : [];
    const notes = saved.content.notes;
    if (!notes.includes("email_not_allowed") && !cats.includes("email")) return null;
    if (!notes.includes("calendar_not_allowed") && !cats.includes("calendar")) return null;
    const lines = saved.content.lines.filter((l) => l.trim() !== "");
    const priorities = saved.content.priorities.map((p) => ({ text: p.text, reason: p.reason })).filter((p) => p.text.trim() !== "");
    if (lines.length === 0 && priorities.length === 0) return null;
    return { userId: session.userId, client, source: { id: saved.id, preparedAt: saved.preparedAt, lines, priorities } };
  } catch {
    return null;
  }
}

/** One company's stored copy of a combined paragraph, as the database returned it, parsed strictly. */
export type CombinedCopy = {
  comboId: string;
  /** Sorted, distinct lane codes the paragraph covers (2 to 8, includes this company). */
  lanes: string[];
  /** One briefing id per lane, in `lanes` order. */
  sourceIds: string[];
  status: "ready" | "failed";
  /** `ready`: 1 to 4 lines of at most 400 characters; `failed`: empty. */
  lines: string[];
  /** Codes only. */
  notes: string[];
  preparedAt: string;
};

const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Parses `core.combined_summary_latest`'s first row. Anything unexpected (an error, no row, a wrong shape, a lane list that is unsorted, has a repeat or does not hold this company,
 * source ids that are not one uuid per lane, lines over the limits, a failed copy with lines) is "none" (null): the stored text is parsed again defensively, never trusted.
 */
export function parseCombinedCopy(data: unknown, laneId: string): CombinedCopy | null {
  const row = Array.isArray(data) ? (data[0] as unknown) : null;
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  if (typeof r.combo_id !== "string" || !UUID_RE.test(r.combo_id)) return null;
  const lanes = r.lanes;
  if (!isStrArr(lanes) || lanes.length < 2 || lanes.length > 8 || !lanes.every((l) => LANE_RE.test(l)) || !lanes.includes(laneId)) return null;
  for (let i = 1; i < lanes.length; i++) if (!((lanes[i - 1] as string) < (lanes[i] as string))) return null; // byte order, no repeat
  const ids = r.source_briefing_ids;
  if (!isStrArr(ids) || ids.length !== lanes.length || !ids.every((x) => UUID_RE.test(x))) return null;
  if (r.status !== "ready" && r.status !== "failed") return null;
  if (typeof r.prepared_at !== "string" || Number.isNaN(Date.parse(r.prepared_at))) return null;
  const c = r.content;
  if (typeof c !== "object" || c === null || Array.isArray(c)) return null;
  const { lines, notes } = c as { lines?: unknown; notes?: unknown };
  if (!isStrArr(lines) || lines.length > COMBINED_LINES_MAX || lines.some((l) => l.length > COMBINED_LINE_CHARS || l.trim() === "")) return null;
  const noteList = notes === undefined ? [] : notes;
  if (!isStrArr(noteList) || noteList.length > 8 || !noteList.every((n) => NOTE_RE.test(n))) return null;
  if (r.status === "ready" && lines.length === 0) return null;
  if (r.status === "failed" && lines.length > 0) return null;
  return { comboId: r.combo_id, lanes: [...lanes], sourceIds: [...ids], status: r.status, lines: [...lines], notes: [...noteList], preparedAt: r.prepared_at };
}

/** The person's newest unexpired copy in THIS company (RLS decides: own row, mail view and owner role and policy `summary` in every listed lane). Null for none or any error. */
export async function latestCombined(client: Pick<LaneClient, "schema">, laneId: string): Promise<CombinedCopy | null> {
  try {
    const { data, error } = await client.schema("core").rpc("combined_summary_latest", { p_lane: laneId });
    if (error) return null;
    return parseCombinedCopy(data, laneId);
  } catch {
    return null;
  }
}
