// The combined summary run, Part B (T-322, docs/specs/group-summary.md 6.2 - 6.9). ONE model call across the companies a person OWNS, written only from those companies' already-saved
// summaries, then one stored copy per company. This is the first code that puts two companies' text into one model call, so every step keeps a company's text, access and writes apart:
//   - every read and write goes through THAT company's own client, got through `g.requireRole(laneId, ["owner"])` (rule 1); no service-role client; no SQL takes several lanes
//     except the save's `p_lanes` (data, checked by the database against the caller's own lanes);
//   - the model gets only what `combinedRequest` (T-321) builds from each summary's lines and priorities, wrapped as untrusted data, with NO tools and NO server tools; its reply passes
//     `checkCombined` before anything is stored; the output is stored only in `brief.combined_summaries`, never anywhere else, never given to another model (rules 7, 9);
//   - nothing here reaches mail, calendar, a connector, the approvals module or a finance table: `tests/combined-summary-structure.test.ts` walks this file's imports and fails if it could.
// Server-only: `server-only` below makes a client bundle that imports this file fail to build. Logs are `[combined-summary]` lines with lane ids, counts, durations, token counts and codes.
import "server-only";
import { randomUUID } from "node:crypto";
import type { LLMProvider, LLMResult } from "@nichols/ai";
import { checkCombined, classifyFailure, combinedRequest, type CombinedCompany, type CombinedMember, type CombinedRequest } from "@nichols/briefing/domain";
import { getLLMProvider } from "@nichols/ai/config";
import { adminHint } from "@nichols/briefing/hints";
import { AuthError, type Guards } from "@nichols/core/auth";
import { aiSetupFailure } from "./briefing-setup";
import { combinedDeps } from "./combined-deps";
import { combinedEligible, latestCombined, type CombinedEligible } from "./combined-summary";
import { pickCombined } from "./group-merge";
import type { CombinedLaneRead, LaneResult } from "./group-home";

/** The gates the database answers a claim with, plus `unavailable` for a claim that errored (an error is a refusal). */
export type CombinedGate = "running" | "cap_reached" | "rate_limited" | "cooldown" | "unavailable";
const GATES: readonly string[] = ["running", "cap_reached", "rate_limited", "cooldown"];

/** What a run answered. Codes only; never a company, a summary or a provider message. */
export type CombinedRunResult =
  /** Fewer than two companies qualify: no claim, no model call, nothing stored. */
  | { kind: "nothing" }
  /** Another run for the same person and set is in progress in this process (the briefing run's `busy`): joined by returning, the model is not called again. */
  | { kind: "running" }
  /** A company refused its claim (or the claim errored): every claim already taken was released, no model call. */
  | { kind: "refused"; gate: CombinedGate }
  /** One copy per company was stored (same `comboId`, `lanes` and sources). */
  | { kind: "ready"; comboId: string; laneIds: string[] }
  /** Only with `onlyIfNeeded`: the stored copies already match the current summaries (`failed`: they are a matching FAILED set). No claim, no model call, nothing written. */
  | { kind: "current"; failed: boolean }
  /**
   * The run failed after the claims. `code` is a fixed code. A failure of the CONTENT (the reply or the request could not be used, or a save was refused) stored a `failed` copy where the database allowed
   * (so the card can say it could not be prepared), the rest released; a provider error or the time bound stored NOTHING (every open claim was released), so a later page load tries again.
   */
  | { kind: "failed"; code: string };

export type CombinedRunOpts = {
  /** The model provider (the caller builds it and checks it is configured). */
  provider: LLMProvider;
  /** True only for the Regenerate button: the database also applies its 30-minute rule. */
  regenerate?: boolean;
  /**
   * The automatic start: after eligibility the stored copies are read (each through its own company's client) and judged by `pickCombined`; a matching set (shown or failed) answers `current` with no claim and no
   * model call. Ignored when `regenerate` is true. Default false (the run alone does not read the stored copies).
   */
  onlyIfNeeded?: boolean;
  /** The whole run's bound; default 45 s. */
  timeoutMs?: number;
  /** Clock for tidyModelText and the retry budget (tests). */
  now?: () => Date;
  /** A new combo id (tests); default a random uuid. */
  newId?: () => string;
};

/** The whole run is bounded at 45 seconds (spec 6.6), claims and saves included. */
export const COMBINED_TIMEOUT_MS = 45_000;
/** No retry of an unusable reply once this much of the run has elapsed: it could not finish inside the bound. */
export const COMBINED_RETRY_ONLY_BEFORE_MS = 25_000;

class CombinedTimeout extends Error {
  constructor() {
    super("combined summary timed out");
    this.name = "CombinedTimeout";
  }
}

const LANE_RE = /^[A-Z]{1,8}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Lane codes are upper-case ASCII, so code-unit order is byte order (the database sorts `collate "C"`). */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type Part = { laneId: string; elig: CombinedEligible };
/** A claim that is still open at the database. */
type Open = { laneId: string; elig: CombinedEligible; claim: string };

const inFlight = new Map<string, symbol>();

/** The failure of the model step: `code` is what is stored. */
class StepFailed extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "StepFailed";
  }
}

/**
 * Runs one combined summary for the person `g` belongs to. `members` are the person's member companies from the SERVER's own lane list (never from a client): `{ laneId, name }` with the name
 * from the lane record. Order of calls (every call through that company's own client):
 *  1. eligibility per member, in parallel, reads only (`combinedEligible`: owner, policy `summary`, categories still allow, own latest summary not failed). Any error excludes the company;
 *  2. fewer than two qualify: return `nothing` (no claim, no call);
 *  3. single flight on `combined:{userId}:{sorted lanes}`: a second call while one runs returns `running` (as the briefing run returns `busy`);
 *  4. a `combined` claim in EVERY qualifying company, in sorted order. The set was decided in step 1; a refusing company is NEVER dropped to carry on with the rest (a smaller set would be a
 *     different paragraph, written from different summaries than the person was told). Any refusal or error releases every claim already taken and returns the gate. A released claim still
 *     counts toward the day's 4 and starts the 10-minute pause (database rule);
 *  5. ONE model call (`combinedRequest` exactly as returned; one retry only for an unusable reply, only inside the bound), then `checkCombined`;
 *  6. one save per company with ONE new combo id, the same sorted lanes and the same source ids; `ready` with `{ lines, notes: [] }`.
 * Failure after the claims has two paths (T-323 review):
 *  - A PASSING problem (a provider error: rate limit, overload, network; or the time bound): nothing is stored and every open claim is RELEASED. The released claims still count toward the day's 4 and
 *    start the database's 10-minute pause, so a later page load retries by itself and the cost stays bounded; the card keeps whatever it showed.
 *  - A failure of the CONTENT (`output_invalid` after the retry, `lines_ungrounded`, `wrapper_not_applied`, `request_invalid`) or a refused save: for every company whose claim is still open a `failed` copy
 *    `{ lines: [], notes: [code] }` is saved (it closes the claim and lets the card say "could not be prepared"); a company where that save is refused too gets its claim released. The same summaries
 *    would fail the same way, so that state stays until a summary changes, the copy expires or Regenerate is pressed. The reader shows nothing for a set that has a failed or a missing copy.
 * In neither path is a claim left open.
 */
export async function runCombinedSummary(g: Pick<Guards, "requireRole">, members: readonly CombinedMember[], opts: CombinedRunOpts): Promise<CombinedRunResult> {
  const timeoutMs = opts.timeoutMs ?? COMBINED_TIMEOUT_MS;
  const now = opts.now ?? (() => new Date());
  const startedMs = Date.now();

  // 1. Eligibility. A member whose code is not a plain lane code, or that repeats, is never read.
  const seen = new Set<string>();
  const checked = await Promise.all(
    members.map(async (m): Promise<Part | null> => {
      if (typeof m.laneId !== "string" || !LANE_RE.test(m.laneId) || seen.has(m.laneId)) return null;
      seen.add(m.laneId);
      const elig = await combinedEligible(g, m.laneId);
      return elig ? { laneId: m.laneId, elig } : null;
    }),
  );
  const parts = checked.filter((p): p is Part => p !== null).sort((a, b) => byCode(a.laneId, b.laneId));
  // 2. Fewer than two (or more than the database takes, or two different people): nothing to do.
  if (parts.length < 2 || parts.length > 8 || new Set(parts.map((p) => p.elig.userId)).size !== 1) return { kind: "nothing" };
  const laneIds = parts.map((p) => p.laneId);
  const userId = (parts[0] as Part).elig.userId;

  // 2b. The automatic start only runs when no stored set matches (the server decides this, not the page that called): the stored copies are read through each company's OWN client (the one eligibility
  // returned) and judged by the same pure rule the card uses. A matching shown set or a matching failed set answers `current`: no claim, no model call. Regenerate skips this (the database's own rule decides).
  if (opts.onlyIfNeeded === true && opts.regenerate !== true) {
    const reads = await Promise.all(
      parts.map(async (p): Promise<LaneResult<CombinedLaneRead>> => ({
        laneId: p.laneId,
        laneName: (members.find((m) => m.laneId === p.laneId) as CombinedMember).name,
        state: "ok",
        value: { qualifies: true, summaryId: p.elig.source.id, summaryAt: p.elig.source.preparedAt, copy: await latestCombined(p.elig.client, p.laneId) },
      })),
    );
    const pick = pickCombined(reads);
    if (pick.state === "show") return { kind: "current", failed: false };
    if (pick.state === "failed") return { kind: "current", failed: true };
  }

  // 3. Single flight.
  const key = `combined:${userId}:${laneIds.join(",")}`;
  if (inFlight.has(key)) return { kind: "running" };
  const token = Symbol(key);
  inFlight.set(key, token);
  const release = () => {
    if (inFlight.get(key) === token) inFlight.delete(key); // never frees a newer run's key
  };

  const controller = new AbortController();
  const live = () => {
    if (controller.signal.aborted) throw new CombinedTimeout();
  };
  // Claims still open at the database. A claim leaves this map the moment its save or release is started.
  const open = new Map<string, Open>();

  const releaseClaim = async (o: Open): Promise<void> => {
    try {
      const r = await o.elig.client.schema("core").rpc("briefing_claim_combined_release", { p_lane: o.laneId, p_claim: o.claim });
      if (r.error) console.error("[combined-summary] release refused", { laneId: o.laneId, code: r.error.code ?? "unknown" });
    } catch {
      console.error("[combined-summary] release failed", { laneId: o.laneId });
    }
  };

  /** Releases every still-open claim and stores nothing (a passing problem). Never throws. */
  const releaseAll = async (): Promise<void> => {
    const all = [...open.values()].sort((a, b) => byCode(a.laneId, b.laneId));
    open.clear();
    await Promise.all(all.map(releaseClaim));
  };

  const saveCopy = (o: Open, comboId: string, sources: string[], status: "ready" | "failed", content: { lines: string[]; notes: string[] }, model: string | null) =>
    o.elig.client.schema("core").rpc("combined_summary_save_own", {
      p_lane: o.laneId,
      p_combo: comboId,
      p_lanes: laneIds,
      p_sources: sources,
      p_status: status,
      p_content: content,
      p_model: model ?? "none",
    });

  const sources = parts.map((p) => p.elig.source.id);
  let comboId = "";
  /** Every still-open claim gets a `failed` copy (closes it); a refused failed save releases the claim instead. Never throws. */
  const closeAllFailed = async (code: string, model: string | null): Promise<void> => {
    const all = [...open.values()].sort((a, b) => byCode(a.laneId, b.laneId));
    open.clear();
    await Promise.all(
      all.map(async (o) => {
        try {
          const r = await saveCopy(o, comboId, sources, "failed", { lines: [], notes: [code] }, model);
          if (r.error) throw new Error(r.error.code ?? "save");
        } catch (e) {
          console.error("[combined-summary] failed copy not saved", { laneId: o.laneId, code: errCode(e) });
          await releaseClaim(o);
        }
      }),
    );
  };

  let model: string | null = null;
  const work = (async (): Promise<CombinedRunResult> => {
    // 4. Claims: every qualifying company, in sorted order, all or nothing.
    for (const p of parts) {
      live();
      let id: string | null = null;
      let gate: CombinedGate | null = null;
      try {
        const r = await p.elig.client.schema("core").rpc("briefing_claim_combined", { p_lane: p.laneId, p_regenerate: opts.regenerate === true });
        const d = r.data as { id?: unknown; gate?: unknown } | null;
        if (r.error || typeof d !== "object" || d === null) gate = "unavailable";
        else if (typeof d.gate === "string") gate = GATES.includes(d.gate) ? (d.gate as CombinedGate) : "unavailable";
        else if (typeof d.id === "string" && UUID_RE.test(d.id)) id = d.id;
        else gate = "unavailable";
        if (r.error) console.error("[combined-summary] claim refused", { laneId: p.laneId, code: r.error.code ?? "unknown" });
      } catch {
        gate = "unavailable";
      }
      if (id === null) {
        // One refusal ends the run: the claims already taken are released (they still count), no model call.
        const held = [...open.values()];
        open.clear();
        await Promise.all(held.map(releaseClaim));
        console.info("[combined-summary] refused", { laneIds, laneId: p.laneId, gate: gate ?? "unavailable" });
        return { kind: "refused", gate: gate ?? "unavailable" };
      }
      const taken: Open = { laneId: p.laneId, elig: p.elig, claim: id };
      if (controller.signal.aborted) {
        // The bound passed while this claim was being taken: the timeout path has already closed the others; this one is released here.
        await releaseClaim(taken);
        throw new CombinedTimeout();
      }
      open.set(p.laneId, taken);
    }
    comboId = (opts.newId ?? randomUUID)();

    // 5. The model call.
    const companies: CombinedCompany[] = parts.map((p) => ({
      laneId: p.laneId,
      name: (members.find((m) => m.laneId === p.laneId) as CombinedMember).name, // the lane record's name, never summary text
      summaryAt: p.elig.source.preparedAt,
      lines: p.elig.source.lines,
      priorities: p.elig.source.priorities,
    }));
    let lines: string[];
    try {
      lines = await modelStep(opts.provider, companies, members, controller.signal, laneIds, startedMs, now, (m) => {
        model = m;
      });
    } catch (e) {
      if (controller.signal.aborted) throw e instanceof CombinedTimeout ? e : new CombinedTimeout();
      const code = e instanceof StepFailed ? e.code : classifyFailure(e);
      console.error("[combined-summary] model step failed", { laneIds, code, error: e instanceof Error ? e.name : typeof e });
      // A failure of the content stays (a failed copy per open claim); a provider problem is passing: release, store nothing.
      if (e instanceof StepFailed) await closeAllFailed(code, model);
      else await releaseAll();
      return { kind: "failed", code };
    }

    // 6. One save per company, sorted order, one combo id.
    for (const p of parts) {
      live();
      const o = open.get(p.laneId) as Open;
      open.delete(p.laneId);
      try {
        const r = await saveCopy(o, comboId, sources, "ready", { lines, notes: [] }, model);
        if (r.error) throw Object.assign(new Error("save refused"), { code: r.error.code });
      } catch (e) {
        // A refused save (for example a policy changed since the claim: 23514) leaves a partial set: the rest get a failed copy, this claim is released or closed. The reader shows nothing for it.
        console.error("[combined-summary] save failed", { laneIds, laneId: p.laneId, code: errCode(e) });
        open.set(p.laneId, o);
        await closeAllFailed("save_failed", model);
        return { kind: "failed", code: "save_failed" };
      }
    }
    console.info("[combined-summary] saved", { laneIds, lines: lines.length, ms: Date.now() - startedMs });
    return { kind: "ready", comboId, laneIds };
  })();

  const settled = work.then(
    () => undefined,
    () => undefined,
  );
  const ceiling = setTimeout(release, 2 * timeoutMs);
  ceiling.unref?.();
  void settled.finally(() => {
    clearTimeout(ceiling);
    release();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const limit = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const first = await Promise.race([work.catch((e: unknown) => (e instanceof CombinedTimeout ? ("timeout" as const) : Promise.reject(e))), limit]);
    if (first !== "timeout") return first;
    // The bound: stop the model call, every later write of the run refuses (`live`), and every claim still open is released (a passing problem: nothing is stored).
    controller.abort();
    console.error("[combined-summary] run timed out", { laneIds, code: "timeout" });
    await releaseAll();
    return { kind: "failed", code: "timeout" };
  } catch (e) {
    // Nothing is expected to reach here (the work handles its own failures); release what is open and report a fixed code.
    controller.abort();
    console.error("[combined-summary] run error", { laneIds, error: e instanceof Error ? e.name : typeof e });
    await releaseAll();
    return { kind: "failed", code: "provider_error" };
  } finally {
    clearTimeout(timer);
  }
}

const errCode = (e: unknown): string => (typeof (e as { code?: unknown } | null)?.code === "string" ? (e as { code: string }).code : e instanceof Error ? e.name : "unknown");

/** The text of a completed reply, or null for anything else (refused, cut off, no text). */
const replyText = (res: LLMResult): string | null => (res.status === "completed" ? res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("") : null);

/**
 * The model call and the output checks. The request is `combinedRequest(companies, combinedDeps)` as returned (no tools, no server tools, no brain profile, tier fast, 1,500 tokens, low
 * effort); only the abort signal is added. ONE retry, only for an unusable reply (`output_invalid`), only before COMBINED_RETRY_ONLY_BEFORE_MS. Throws `StepFailed(code)` for a reply the checks
 * reject (`lines_ungrounded`, `output_invalid`) and lets a provider error through (classified by the caller). Logs counts and codes only.
 */
async function modelStep(
  provider: LLMProvider,
  companies: readonly CombinedCompany[],
  members: readonly CombinedMember[],
  signal: AbortSignal,
  laneIds: readonly string[],
  startedMs: number,
  now: () => Date,
  setModel: (m: string) => void,
): Promise<string[]> {
  let request: CombinedRequest;
  try {
    request = combinedRequest(companies, combinedDeps); // throws a fixed code when the wrapper is a no-op
  } catch (e) {
    throw new StepFailed(e instanceof Error && e.message === "wrapper_not_applied" ? "wrapper_not_applied" : "request_invalid");
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const t0 = Date.now();
    const res = await provider.complete({ ...request, signal });
    if (signal.aborted) throw new CombinedTimeout();
    setModel(res.model);
    console.info("[combined-summary] model_call", { laneIds, attempt, status: res.status, inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, ms: Date.now() - t0 });
    const text = replyText(res);
    const out = text === null ? ({ status: "failed", code: "output_invalid" } as const) : checkCombined(text, companies, members, { containsUntrustedTag: combinedDeps.containsUntrustedTag, now: now() });
    if (out.status === "ok") return out.lines;
    if (out.code === "output_invalid" && attempt === 1 && Date.now() - startedMs < COMBINED_RETRY_ONLY_BEFORE_MS) {
      console.error("[combined-summary] retry", { laneIds, code: out.code });
      continue;
    }
    throw new StepFailed(out.code);
  }
  throw new StepFailed("output_invalid");
}

// ---------------------------------------------------------------------------------------------------------------- What the server action calls (T-323)
// `app/group/combined-summary-actions.ts` may import ONLY this file's two functions below (the guard pins it: tests/group-structure.test.ts). They exist so the action needs no provider source, no company
// opener and no model module of its own: the action says which companies the SESSION lists and whether this is the automatic start or Regenerate; everything else is here.

/** The model options of a combined run: bounded by the run's own 45 s, no SDK retry (the run retries once itself, only for an unusable reply, only inside the bound). */
const PROVIDER_OPTS = { timeoutMs: COMBINED_TIMEOUT_MS, maxRetries: 0 } as const;

/** What a start answered. Codes only; never a company, a summary or a provider message. `nothing` is also the answer for a person who does not qualify: no line about why (spec 6.8). */
export type CombinedStart =
  | { kind: "nothing" }
  | { kind: "not_configured" }
  /** The session could not be read (an outage); the action answers it, this file never does. */
  | { kind: "unavailable" }
  /** The run is going on in the background (`after`); poll `combinedSummaryState`. */
  | { kind: "started" }
  | { kind: "running" }
  | { kind: "refused"; gate: CombinedGate }
  | { kind: "ready" }
  | { kind: "failed" };

/** What a poll answers. For a person who is not owner in two or more of the companies every field is at its quiet value (`eligible` false). */
export type CombinedPoll = {
  /** Owner in two or more of the companies the server lists for this person. */
  eligible: boolean;
  /** A run for this person is open (in this server process). */
  running: boolean;
  /** The gate the newest start of this person was refused with (a pause or the day's cap), or null. */
  gate: CombinedGate | null;
  /** The AI is set up for this deployment. */
  configured: boolean;
  /** The admin hint for a deployment that is not set up (variable NAMES only); null when set up. Only ever given to an eligible person (an owner). */
  hint: string | null;
};
/** The one quiet answer: not an owner of two or more companies, no session, or the read failed. */
const QUIET: CombinedPoll = { eligible: false, running: false, gate: null, configured: true, hint: null };

/**
 * The newest start of each person AND set of companies in THIS process (best effort: another server instance knows nothing of it; the database decides every gate, and a stored paragraph is what the
 * page shows). The key holds the sorted set, so a gate learned for an old set never pre-disables Regenerate for a new one.
 */
type Attempt = { at: number; running: boolean; gate: CombinedGate | null };
const attempts = new Map<string, Attempt>();
const ATTEMPT_KEEP_MS = 30 * 60_000;
const ATTEMPT_MAX = 500;
const RUNNING_STALE_MS = 2 * COMBINED_TIMEOUT_MS;

const attemptKey = (userId: string, lanes: readonly string[]): string => `${userId}|${lanes.join(",")}`;
function attemptOf(key: string, nowMs: number): Attempt | null {
  const a = attempts.get(key);
  if (!a) return null;
  if (nowMs - a.at > ATTEMPT_KEEP_MS) {
    attempts.delete(key);
    return null;
  }
  return a.running && nowMs - a.at > RUNNING_STALE_MS ? { ...a, running: false } : a;
}
function setAttempt(key: string, a: Attempt): void {
  attempts.delete(key);
  attempts.set(key, a);
  for (const k of attempts.keys()) {
    if (attempts.size <= ATTEMPT_MAX) break;
    attempts.delete(k); // the oldest first (insertion order)
  }
}

type RoleAnswer = Awaited<ReturnType<Guards["requireRole"]>>;
/**
 * The member companies this person OWNS, resolved NOW (request cookies are readable only before `after()`), and a `requireRole` that answers only from what was resolved: any other company, and any
 * role but owner, is refused here and never looked up late. Null when fewer than two are owned or the answers name two different people.
 */
async function ownedNow(g: Pick<Guards, "requireRole">, members: readonly CombinedMember[]): Promise<{ userId: string; key: string; pinned: Pick<Guards, "requireRole"> } | null> {
  const got = new Map<string, RoleAnswer>();
  await Promise.all(
    members.map(async (m) => {
      if (typeof m.laneId !== "string" || !LANE_RE.test(m.laneId) || got.has(m.laneId)) return;
      try {
        got.set(m.laneId, await g.requireRole(m.laneId as Parameters<Guards["requireRole"]>[0], ["owner"]));
      } catch {
        /* not an owner there (or no session): not resolved */
      }
    }),
  );
  const users = new Set([...got.values()].map((r) => r.session.userId));
  if (got.size < 2 || users.size !== 1) return null;
  const pinned: Pick<Guards, "requireRole"> = {
    requireRole: async (laneId, roles) => {
      const hit = got.get(laneId);
      if (!hit || roles.length === 0 || !roles.every((r) => r === "owner")) throw new AuthError("forbidden");
      return hit;
    },
  };
  const userId = [...users][0] as string;
  return { userId, key: attemptKey(userId, [...got.keys()].sort(byCode)), pinned };
}

/** The configured model provider, or null (any error is "not configured"). */
function configuredProvider(): LLMProvider | null {
  try {
    const p = getLLMProvider(PROVIDER_OPTS);
    return p.configured ? p.provider : null;
  } catch {
    return null;
  }
}

export type CombinedStartOpts = {
  /** True only for the Regenerate menu item (the database also applies its 30-minute rule). */
  regenerate: boolean;
  /** Keeps the run alive after the response (Next's `after`, handed in by the action). */
  keepAlive: (work: Promise<unknown>) => void;
  /** How long the start waits for the run's FIRST answer (a refusal comes within it) before it answers `started`. Default 2.5 s. */
  windowMs?: number;
  /** Tests only: a provider (the action never passes one) and the run's own options. */
  provider?: LLMProvider;
  timeoutMs?: number;
  newId?: () => string;
  now?: () => Date;
};

/**
 * The start of a combined summary for the person `g` belongs to, over `members` (the companies the SERVER lists for this session; never from a client). Order: who owns what, resolved now (fewer than two
 * owned: `nothing`, no line about why) -> the model is configured (`not_configured`) -> the run starts at once, with a `requireRole` that answers only from step one, and is handed to `keepAlive` so it
 * outlives the response -> the answer waits up to `windowMs` for the run's first result (a gate refusal, `nothing`, `running` come back in it; a run that is still working answers `started`). The run
 * takes and releases its own claims and stores its own failures (above); nothing here repeats that. Never throws for a run's failure; logs nothing but codes.
 */
export async function startCombinedSummary(g: Pick<Guards, "requireRole">, members: readonly CombinedMember[], o: CombinedStartOpts): Promise<CombinedStart> {
  const owned = await ownedNow(g, members);
  if (owned === null) return { kind: "nothing" };
  const provider = o.provider ?? configuredProvider();
  if (provider === null) return { kind: "not_configured" };
  const { key } = owned;
  // The run is registered with `keepAlive` BEFORE anything starts: if `after` refuses, nothing has begun and the start answers `unavailable`. The registered promise settles with the run's result.
  let settle: (r: CombinedRunResult | PromiseLike<CombinedRunResult>) => void = () => undefined;
  const kept = new Promise<CombinedRunResult>((resolve) => (settle = resolve));
  try {
    o.keepAlive(kept);
  } catch {
    return { kind: "unavailable" };
  }
  const before = attempts.get(key);
  setAttempt(key, { at: Date.now(), running: true, gate: null });
  const work: Promise<CombinedRunResult> = runCombinedSummary(owned.pinned, members, { provider, regenerate: o.regenerate, onlyIfNeeded: !o.regenerate, timeoutMs: o.timeoutMs, newId: o.newId, now: o.now }).then(
    (r) => {
      // A `running` answer means another start of this person is in progress: that one owns the record.
      if (r.kind === "running") return r;
      // `current` made no attempt (nothing was claimed): what was known before stays.
      if (r.kind === "current") {
        if (before) setAttempt(key, before);
        else attempts.delete(key);
        return r;
      }
      setAttempt(key, { at: Date.now(), running: false, gate: r.kind === "refused" ? r.gate : null });
      return r;
    },
    (): CombinedRunResult => {
      setAttempt(key, { at: Date.now(), running: false, gate: null });
      return { kind: "failed", code: "provider_error" };
    },
  );
  settle(work);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const first = await Promise.race([work, new Promise<"waiting">((resolve) => (timer = setTimeout(() => resolve("waiting"), o.windowMs ?? 2500)))]);
  clearTimeout(timer);
  if (first === "waiting") return { kind: "started" };
  switch (first.kind) {
    case "nothing":
      return { kind: "nothing" };
    case "running":
      return { kind: "running" };
    case "refused":
      return { kind: "refused", gate: first.gate };
    case "ready":
      return { kind: "ready" };
    case "current":
      return first.failed ? { kind: "failed" } : { kind: "ready" };
    default:
      return { kind: "failed" };
  }
}

/**
 * The poll (`g` null: no session, the quiet answer): no claim, no model call, no write. Who owns what (reads the person's own roles), whether the AI is set up (names only), and what this process knows of the person's newest start. A person who
 * does not own two or more of the companies gets the quiet answer, with no hint.
 */
export async function combinedSummaryPoll(g: Pick<Guards, "requireRole"> | null, members: readonly CombinedMember[]): Promise<CombinedPoll> {
  if (g === null) return QUIET; // no session (or the session could not be read): the action asks with null
  const owned = await ownedNow(g, members);
  if (owned === null) return QUIET;
  const setup = aiSetupFailure();
  const a = attemptOf(owned.key, Date.now());
  return {
    eligible: true,
    running: a?.running === true,
    gate: a?.gate ?? null,
    configured: setup === null,
    hint: setup === null ? null : adminHint(setup.code, setup.names),
  };
}
