// T-322: the combined summary run, with fake per-company clients and the mock model provider. Synthetic data only ("Alpha Co", "Beta Co", "Gamma Co"; AA, BB, CC; example.test).
// What this proves: who is asked and in which order, that every claim is taken before the one model call and a refusal releases the rest, that the request carries no tool and only the given texts of the
// companies that qualify, that nothing about a refused or absent company reaches the model, a save or a log, and what every failure leaves behind.
import { createMockProvider, jsonResult, textResult } from "@nichols/ai/testing";
import { LLMProviderError } from "@nichols/ai/types";
import type { LLMProvider, LLMRequest } from "@nichols/ai";
import { combinedRequest, type CombinedCompany } from "@nichols/briefing/domain";
import { AuthError } from "@nichols/core/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { combinedDeps } from "./combined-deps";
import { COMBINED_RETRY_ONLY_BEFORE_MS, combinedSummaryPoll, runCombinedSummary, startCombinedSummary, type CombinedRunResult } from "./combined-summary-run";
import { parseCombinedCopy } from "./combined-summary";
import { pickCombined } from "./group-merge";
import type { CombinedLaneRead, LaneResult } from "./group-home";

// T-323: the model setting is what the test says it is (never the environment of the machine).
const cfg = vi.hoisted(() => ({ provider: null as unknown, failure: null as null | { code: string; names: string[] } }));
vi.mock("@nichols/ai/config", () => ({ getLLMProvider: () => (cfg.provider === null ? { configured: false, missing: ["ANTHROPIC_API_KEY"], refused: [] } : { configured: true, provider: cfg.provider }) }));
vi.mock("./briefing-setup", () => ({ aiSetupFailure: () => cfg.failure }));

const USER = "99999999-9999-4999-8999-999999999999";
const SUM = { AA: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", CC: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } as Record<string, string>;
const CLAIM = (lane: string) => `${lane.toLowerCase().repeat(8).slice(0, 8)}-0000-4000-8000-000000000000`;
const COMBO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NAMES: Record<string, string> = { AA: "Alpha Co", BB: "Beta Co", CC: "Gamma Co" };
const members = (...l: string[]) => l.map((laneId) => ({ laneId, name: NAMES[laneId] as string }));
const LINES: Record<string, string[]> = { AA: ["Two invoices are open at Alpha Co. Zebrafish-alpha"], BB: ["Payroll runs Friday for Beta Co. Zebrafish-beta"], CC: ["The audit finishes soon. Zebrafish-gamma"] };
const GOOD_REPLY = { lines: ["Open invoices and payroll are the main items.", "Payroll runs Friday."] };

type Entry = { lane: string; fn: string; args: Record<string, unknown> };
type World = ReturnType<typeof world>;
type Spec = {
  role?: Record<string, "owner" | "viewer" | "none">;
  policy?: Record<string, unknown>;
  summaries?: Record<string, unknown>;
  /** T-323: the company's lane_config row (`{ config: {...} }`) or "error"; default: no config (every module shows). */
  config?: Record<string, unknown>;
  claim?: Record<string, unknown>;
  save?: Record<string, unknown>;
  /** T-323 review: what `combined_summary_latest` answers per company (the rows array, or "error"); default: no stored copy. */
  latest?: Record<string, unknown>;
  userId?: Record<string, string>;
};

/** A world of fake companies: each lane has its OWN client; every call is logged with the lane of the client that made it. */
function world(spec: Spec = {}) {
  const log: Entry[] = [];
  const base = (lane: string) => ({
    id: SUM[lane],
    status: "ready",
    trigger: "manual",
    prepared_at: "2026-11-12T13:00:00Z",
    content: {
      lines: LINES[lane],
      priorities: [{ text: `Priority text ${lane}`, reason: `Reason text ${lane}`, refs: [`REF-SECRET-${lane}`] }],
      attention: [{ ref: "r1", what: `ATTENTION-SECRET-${lane}`, why: "why", next: "next" }],
      deadlines: [{ ref: "r1", text: `DEADLINE-SECRET-${lane}`, due: "2026-11-20" }],
      replies: [{ ref: "r1", status: "ready", context: "c", text: `REPLY-SECRET-${lane}` }],
      moreReplies: [`MORE-SECRET-${lane}`],
      notes: [`NOTE-SECRET-${lane}`],
    },
    source_refs: [{ ref: "r1", connectionId: "c1", messageId: "m1", subject: `SUBJECT-SECRET-${lane}`, fromAddress: "pat@example.test" }],
  });
  const client = (lane: string) => ({
    marker: `client:${lane}`,
    schema: () => ({
      from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => table === "lane_config_current" ? (spec.config?.[lane] === "error" ? { data: null, error: { code: "x" } } : { data: spec.config?.[lane] ?? { config: {} }, error: null }) : ({ data: spec.policy?.[lane] === undefined ? { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["email", "calendar"] } : spec.policy[lane], error: spec.policy?.[lane] === "error" ? { code: "x" } : null }) }) }) }),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        log.push({ lane, fn, args });
        if (fn === "briefing_latest") return { data: spec.summaries?.[lane] === undefined ? [base(lane)] : spec.summaries[lane], error: null };
        if (fn === "combined_summary_latest") {
          const r = spec.latest?.[lane];
          return r === "error" ? { data: null, error: { code: "x" } } : { data: r ?? [], error: null };
        }
        if (fn === "briefing_claim_combined") {
          const r = spec.claim?.[lane];
          if (r === "error") return { data: null, error: { code: "42501" } };
          if (r === "throw") throw new Error("boom");
          return { data: r === "nodata" ? null : (r ?? { id: CLAIM(lane), gate: null }), error: null };
        }
        if (fn === "briefing_claim_combined_release") return { data: true, error: null };
        if (fn === "combined_summary_save_own") {
          const r = spec.save?.[lane];
          const status = (args as { p_status: string }).p_status;
          if (typeof r === "object" && r !== null && "failedOnly" in r && status === "failed") return { data: "saved", error: null };
          if (r === "error" || (typeof r === "object" && r !== null && "failedOnly" in r)) return { data: null, error: { code: "23514" } };
          if (r === "throw") throw new Error("boom");
          return { data: "11111111-1111-4111-8111-111111111111", error: null };
        }
        return { data: null, error: { code: "unknown_fn" } };
      },
    }),
  });
  const g = {
    requireRole: async (lane: string, roles: readonly string[]) => {
      const role = spec.role?.[lane] ?? "owner";
      if (!roles.includes(role)) throw new AuthError("forbidden");
      return { client: client(lane), session: { userId: spec.userId?.[lane] ?? USER }, laneId: lane };
    },
  };
  const by = (fn: string) => log.filter((e) => e.fn === fn);
  const writes = () => log.filter((e) => e.fn !== "briefing_latest" && e.fn !== "combined_summary_latest").map((e) => `${e.lane}:${e.fn}`);
  return { g: g as never, log, by, writes };
}

let infos: unknown[][];
let errors: unknown[][];
beforeEach(() => {
  infos = [];
  errors = [];
  vi.spyOn(console, "info").mockImplementation((...a: unknown[]) => void infos.push(a));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void errors.push(a));
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => void errors.push(a));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const run = (w: World, provider: LLMProvider, m = members("AA", "BB"), opts: { regenerate?: boolean; timeoutMs?: number } = {}) => runCombinedSummary(w.g, m, { provider, newId: () => COMBO, ...opts });
/** A model call that never answers by itself but, like the real provider, rejects when its abort signal fires (so the run's single-flight key is freed). */
const hanging = (onCall?: (req: LLMRequest) => void): LLMProvider =>
  ({
    name: "hang",
    modelFor: () => "mock-fast",
    complete: (req: LLMRequest) => {
      onCall?.(req);
      return new Promise((_resolve, reject) => req.signal?.addEventListener("abort", () => reject(new LLMProviderError("aborted"))));
    },
  }) as never;
const mockOk = () => createMockProvider([jsonResult(GOOD_REPLY)]);

describe("eligibility inside the run: fewer than two qualifying companies means no claim and no model call", () => {
  const noWork = async (spec: Spec, m = members("AA", "BB")) => {
    const w = world(spec);
    const p = mockOk();
    expect(await run(w, p, m)).toEqual({ kind: "nothing" });
    expect(w.writes()).toEqual([]);
    expect(p.calls).toHaveLength(0);
  };
  it("a viewer, an admin_technical-like role or no role in one of two companies", async () => {
    await noWork({ role: { BB: "viewer" } });
    await noWork({ role: { BB: "none" } });
  });
  it.each([
    ["policy none", { BB: { cross_lane_summary_allowed: "none", llm_allowed_categories: ["email", "calendar"] } }],
    ["policy status", { BB: { cross_lane_summary_allowed: "status", llm_allowed_categories: ["email", "calendar"] } }],
    ["an unreadable policy", { BB: "error" }],
    ["a missing policy row", { BB: null }],
    ["email narrowed since the summary", { BB: { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["calendar"] } }],
    ["calendar narrowed since the summary", { BB: { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["email"] } }],
  ])("%s in one company", async (_n, policy) => {
    await noWork({ policy });
  });
  it("T-323: a company that hides the Mail module (or whose module list cannot be read) is not in the set: no claim, no model call, never named", async () => {
    const hides = { config: { limit_to_enabled_modules: true, enabled_modules: ["finance"] } };
    await noWork({ config: { BB: hides } });
    await noWork({ config: { BB: "error" } });
    // Three companies, one hides Mail: the other two still run, and the one that hides it is never claimed or named to the model.
    const w = world({ config: { CC: hides } });
    const p = mockOk();
    expect(await run(w, p, members("AA", "BB", "CC"))).toMatchObject({ kind: "ready", laneIds: ["AA", "BB"] });
    expect(w.writes().some((e) => e.startsWith("CC:"))).toBe(false);
    expect(JSON.stringify(p.calls)).not.toContain("Gamma Co");
  });
  it("no summary or a failed summary in one company", async () => {
    await noWork({ summaries: { BB: [] } });
    await noWork({ summaries: { BB: [{ id: null, last_failed_at: "2026-11-12T13:00:00Z" }] } });
  });
  it("one company only, and a duplicate or invalid member code", async () => {
    await noWork({}, members("AA"));
    await noWork({}, [{ laneId: "AA", name: "Alpha Co" }, { laneId: "AA", name: "Alpha Co" }]);
    await noWork({}, [{ laneId: "AA", name: "Alpha Co" }, { laneId: "group", name: "Nope" }]);
    await noWork({}, []);
  });
  it("two companies that answer for two different people: nothing (fail closed)", async () => {
    await noWork({ userId: { AA: USER, BB: "88888888-8888-4888-8888-888888888888" } });
  });
  it("more than eight qualifying companies: nothing (the database takes two to eight)", async () => {
    const codes = ["AA", "BB", "CC", "DD", "EE", "FF", "GG", "HH", "II"];
    codes.forEach((c, i) => {
      SUM[c] ??= `0000000${String(i)}-0000-4000-8000-000000000000`;
      NAMES[c] ??= `${c} Co`;
      LINES[c] ??= [`Line of ${c}.`];
    });
    await noWork({}, members(...codes));
  });
});

describe("claims: every qualifying company must grant, in sorted order, before the one model call", () => {
  it("the happy path: eligibility, then claim AA, claim BB, one model call, save AA, save BB (nothing else is written)", async () => {
    const w = world();
    const p = mockOk();
    const r = await run(w, p, members("BB", "AA")); // given out of order
    expect(r).toEqual({ kind: "ready", comboId: COMBO, laneIds: ["AA", "BB"] });
    expect(w.writes()).toEqual(["AA:briefing_claim_combined", "BB:briefing_claim_combined", "AA:combined_summary_save_own", "BB:combined_summary_save_own"]);
    expect(p.calls).toHaveLength(1);
    expect(w.by("briefing_claim_combined").map((e) => e.args)).toEqual([{ p_lane: "AA", p_regenerate: false }, { p_lane: "BB", p_regenerate: false }]);
  });

  it("Regenerate passes the flag to every claim", async () => {
    const w = world();
    await run(w, mockOk(), members("AA", "BB"), { regenerate: true });
    expect(w.by("briefing_claim_combined").map((e) => e.args.p_regenerate)).toEqual([true, true]);
  });

  it.each(["running", "cap_reached", "rate_limited", "cooldown"] as const)("the second company refuses with %s: the first claim is released, no model call, nothing saved, the gate is returned", async (gate) => {
    const w = world({ claim: { BB: { id: null, gate } } });
    const p = mockOk();
    expect(await run(w, p)).toEqual({ kind: "refused", gate });
    expect(w.writes()).toEqual(["AA:briefing_claim_combined", "BB:briefing_claim_combined", "AA:briefing_claim_combined_release"]);
    expect(w.by("briefing_claim_combined_release")[0]?.args).toEqual({ p_lane: "AA", p_claim: CLAIM("AA") });
    expect(p.calls).toHaveLength(0);
  });

  it("the first company refuses: nothing was taken, so nothing is released and the second company is never asked", async () => {
    const w = world({ claim: { AA: { id: null, gate: "cap_reached" } } });
    expect(await run(w, mockOk())).toEqual({ kind: "refused", gate: "cap_reached" });
    expect(w.writes()).toEqual(["AA:briefing_claim_combined"]);
  });

  it("an error from the claim (a database error, a throw, an answer of no shape, an unknown gate) is a refusal: `unavailable`, the others released, no call", async () => {
    for (const claim of ["error", "throw", { id: "not-a-uuid", gate: null }, { gate: "mystery" }, "nodata"] as const) {
      const w = world({ claim: { BB: claim } });
      const p = mockOk();
      expect(await run(w, p), String(JSON.stringify(claim))).toEqual({ kind: "refused", gate: "unavailable" });
      expect(w.by("briefing_claim_combined_release").map((e) => e.lane)).toEqual(["AA"]);
      expect(p.calls).toHaveLength(0);
    }
  });

  it("a refusing company is never dropped to carry on with the rest: with three qualifying companies and the third refusing, both taken claims are released and the model is not called", async () => {
    const w = world({ claim: { CC: { id: null, gate: "cooldown" } } });
    const p = mockOk();
    expect(await run(w, p, members("AA", "BB", "CC"))).toEqual({ kind: "refused", gate: "cooldown" });
    expect(w.by("briefing_claim_combined_release").map((e) => e.lane).sort()).toEqual(["AA", "BB"]);
    expect(w.by("combined_summary_save_own")).toHaveLength(0);
    expect(p.calls).toHaveLength(0);
  });
});

describe("the model call", () => {
  it("is exactly combinedRequest(companies, combinedDeps) (plus the abort signal): no tools, no serverTools, laneId and alsoLaneIds are the sorted set, tier fast, 1,500 tokens, low effort, an output schema, no brain", async () => {
    const w = world();
    const p = mockOk();
    await run(w, p, members("BB", "AA"));
    const sent = p.calls[0] as LLMRequest;
    expect("tools" in sent).toBe(false);
    expect("serverTools" in sent).toBe(false);
    expect(sent).toMatchObject({ laneId: "AA", alsoLaneIds: ["BB"], tier: "fast", maxTokens: 1500, effort: "low" });
    expect(sent.outputSchema?.name).toBe("combined_summary");
    const companies: CombinedCompany[] = [
      { laneId: "AA", name: "Alpha Co", summaryAt: "2026-11-12T13:00:00Z", lines: LINES.AA as string[], priorities: [{ text: "Priority text AA", reason: "Reason text AA" }] },
      { laneId: "BB", name: "Beta Co", summaryAt: "2026-11-12T13:00:00Z", lines: LINES.BB as string[], priorities: [{ text: "Priority text BB", reason: "Reason text BB" }] },
    ];
    const rest: Record<string, unknown> = { ...sent };
    delete rest.signal;
    expect(rest).toEqual(combinedRequest(companies, combinedDeps)); // every key, nothing added
    expect(Object.keys(sent).sort()).toEqual([...Object.keys(combinedRequest(companies, combinedDeps)), "signal"].sort());
  });

  it("the message holds the lines and priorities (text and reason) of the companies that qualify, with their names from the lane records, and nothing else of the summaries", async () => {
    const w = world();
    const p = mockOk();
    await run(w, p);
    const msg = (p.calls[0] as LLMRequest).messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
    for (const t of ["Alpha Co", "Beta Co", "Zebrafish-alpha", "Zebrafish-beta", "Priority text AA", "Reason text BB"]) expect(msg).toContain(t);
    // refs, notes, deadlines, replies, attention, subjects, addresses: none of that text
    expect(msg).not.toMatch(/SECRET|example\.test|pat@/);
    const system = JSON.stringify((p.calls[0] as LLMRequest).system);
    expect(system).not.toMatch(/SECRET|Zebrafish/);
  });

  it("a company that does not qualify (viewer) or that the person lacks has no text, name or code anywhere in the request, the claims or the saves; the other two are combined", async () => {
    const w = world({ role: { BB: "viewer" } });
    const p = mockOk();
    const r = await run(w, p, members("AA", "BB", "CC"));
    expect(r).toEqual({ kind: "ready", comboId: COMBO, laneIds: ["AA", "CC"] });
    const sent = p.calls[0] as LLMRequest;
    expect(sent.alsoLaneIds).toEqual(["CC"]);
    const all = JSON.stringify([sent, w.log.filter((e) => e.fn !== "briefing_latest")]);
    expect(all).not.toMatch(/Beta Co|Zebrafish-beta|\bBB\b/);
    expect(w.by("combined_summary_save_own").map((e) => e.args.p_lanes)).toEqual([["AA", "CC"], ["AA", "CC"]]);
    // a person who lacks BB altogether: its code is in no list, so it is in nothing
    const w2 = world();
    const p2 = mockOk();
    await run(w2, p2, members("AA", "CC"));
    expect(JSON.stringify([p2.calls, w2.log])).not.toMatch(/Beta Co|Zebrafish-beta|\bBB\b/);
    expect(w2.log.some((e) => e.lane === "BB")).toBe(false);
  });

  it("uses the shared combinedDeps object: its wrapper wraps every text the model is given and its tag check runs on every output sentence (a run that built its own deps would not call these)", async () => {
    const wrap = vi.spyOn(combinedDeps, "wrapUntrusted");
    const tag = vi.spyOn(combinedDeps, "containsUntrustedTag");
    const w = world();
    await run(w, mockOk());
    expect(wrap).toHaveBeenCalled();
    expect(wrap.mock.calls.length).toBeGreaterThanOrEqual(6); // 2 lines + 2 priorities + 2 reasons
    expect(wrap.mock.calls.every((c) => (c[1] as { source: string }).source === "company-summary")).toBe(true);
    expect(tag).toHaveBeenCalled();
  });

  it("a no-op wrapper (the injected one does not wrap) fails the run with a fixed code, the model is not called, and the claims are closed with failed copies", async () => {
    vi.spyOn(combinedDeps, "wrapUntrusted").mockImplementation((t: string) => t);
    const w = world();
    const p = mockOk();
    expect(await run(w, p)).toEqual({ kind: "failed", code: "wrapper_not_applied" });
    expect(p.calls).toHaveLength(0);
    expect(w.by("combined_summary_save_own").map((e) => [e.args.p_status, e.args.p_content])).toEqual([["failed", { lines: [], notes: ["wrapper_not_applied"] }], ["failed", { lines: [], notes: ["wrapper_not_applied"] }]]);
  });
});

describe("output: one retry for an unusable reply, none otherwise; a rejected set is a failed copy", () => {
  it("an unusable first reply (not JSON) and a good second: one retry, ready", async () => {
    const w = world();
    const p = createMockProvider([textResult("sorry, I cannot do that"), jsonResult(GOOD_REPLY)]);
    expect(await run(w, p)).toMatchObject({ kind: "ready" });
    expect(p.calls).toHaveLength(2);
    expect(p.calls[1]).toEqual(p.calls[0]); // the same request again
  });

  it("two unusable replies: failed `output_invalid` after exactly two calls, and a failed copy in every company", async () => {
    const w = world();
    const p = createMockProvider([textResult("nope"), textResult("still nope")]);
    expect(await run(w, p)).toEqual({ kind: "failed", code: "output_invalid" });
    expect(p.calls).toHaveLength(2);
    expect(w.by("combined_summary_save_own").map((e) => [e.lane, e.args.p_status, e.args.p_content])).toEqual([["AA", "failed", { lines: [], notes: ["output_invalid"] }], ["BB", "failed", { lines: [], notes: ["output_invalid"] }]]);
  });

  it("a reply that is not completed (cut off or refused) counts as unusable", async () => {
    const w = world();
    const p = createMockProvider([textResult("{", { status: "max_tokens", stopReason: "max_tokens" } as never), jsonResult(GOOD_REPLY)]);
    expect(await run(w, p)).toMatchObject({ kind: "ready" });
    expect(p.calls).toHaveLength(2);
  });

  it("no retry once the time left could not hold one (the retry only runs inside the bound)", async () => {
    vi.useFakeTimers();
    const w = world();
    const calls: number[] = [];
    const provider: LLMProvider = {
      name: "slow",
      modelFor: () => "mock-fast",
      complete: async () => {
        calls.push(1);
        vi.setSystemTime(Date.now() + COMBINED_RETRY_ONLY_BEFORE_MS + 1000);
        return textResult("not json");
      },
    } as never;
    expect(await run(w, provider)).toEqual({ kind: "failed", code: "output_invalid" });
    expect(calls).toHaveLength(1);
  });

  it("a reply whose every sentence is rejected (an invented figure, a link) is `lines_ungrounded`: no retry, a failed copy in every company, nothing else written", async () => {
    const w = world();
    const p = createMockProvider([jsonResult({ lines: ["Beta Co owes $9,999 today.", "See https://evil.example.test/x for details."] })]);
    expect(await run(w, p)).toEqual({ kind: "failed", code: "lines_ungrounded" });
    expect(p.calls).toHaveLength(1);
    expect(w.by("combined_summary_save_own").map((e) => [e.args.p_status, e.args.p_content])).toEqual([["failed", { lines: [], notes: ["lines_ungrounded"] }], ["failed", { lines: [], notes: ["lines_ungrounded"] }]]);
    expect(w.writes().filter((x) => !/claim_combined$|save_own$/.test(x))).toEqual([]);
  });

  it("a sentence naming a company outside the set is dropped, the clean ones are kept (the person's third company is a member but not in the set)", async () => {
    const w = world({ role: { CC: "viewer" } });
    const p = createMockProvider([jsonResult({ lines: ["Gamma Co is fine.", "Payroll runs Friday."] })]);
    expect(await run(w, p, members("AA", "BB", "CC"))).toMatchObject({ kind: "ready" });
    expect(w.by("combined_summary_save_own")[0]?.args.p_content).toEqual({ lines: ["Payroll runs Friday."], notes: [] });
  });

  it("a provider error is a fixed code (never its message) and a PASSING problem: nothing is stored, every open claim is released (no failed copy, so a later page load retries)", async () => {
    const w = world();
    const p = createMockProvider([new LLMProviderError("unknown")]);
    expect(await run(w, p)).toEqual({ kind: "failed", code: "provider_error" });
    expect(w.by("combined_summary_save_own")).toHaveLength(0);
    expect(w.by("briefing_claim_combined_release").map((e) => [e.lane, e.args.p_claim])).toEqual([["AA", CLAIM("AA")], ["BB", CLAIM("BB")]]);
    expect(w.writes()).toEqual(["AA:briefing_claim_combined", "BB:briefing_claim_combined", "AA:briefing_claim_combined_release", "BB:briefing_claim_combined_release"]);
    expect(JSON.stringify(errors)).not.toMatch(/Alpha Co|Zebrafish/);
  });

  it("which failures store a failed copy and which release, every claim closed either way: content failures save, provider problems release", async () => {
    const closed = (w: World) => w.by("combined_summary_save_own").length + w.by("briefing_claim_combined_release").length;
    const cases: [string, LLMProvider, string, "saved" | "released"][] = [
      ["output_invalid after the retry", createMockProvider([textResult("no"), textResult("no")]), "output_invalid", "saved"],
      ["lines_ungrounded", createMockProvider([jsonResult({ lines: ["Beta Co owes $9,999 today."] })]), "lines_ungrounded", "saved"],
      ["a provider error", createMockProvider([new LLMProviderError("unknown")]), "provider_error", "released"],
    ];
    for (const [name, provider, code, how] of cases) {
      const w = world();
      expect(await run(w, provider), name).toEqual({ kind: "failed", code });
      expect(w.by("combined_summary_save_own").every((e) => e.args.p_status === "failed"), name).toBe(true);
      expect(w.by("combined_summary_save_own").length, name).toBe(how === "saved" ? 2 : 0);
      expect(w.by("briefing_claim_combined_release").length, name).toBe(how === "released" ? 2 : 0);
      expect(closed(w), name).toBe(2); // no claim is left open
    }
    vi.spyOn(combinedDeps, "wrapUntrusted").mockImplementation((t: string) => t);
    const w = world();
    expect(await run(w, mockOk())).toEqual({ kind: "failed", code: "wrapper_not_applied" });
    expect(closed(w)).toBe(2);
    expect(w.by("combined_summary_save_own")).toHaveLength(2);
  });
});

describe("the bound", () => {
  it("at the time bound the model call is aborted, every claim is RELEASED (nothing stored: a passing problem), and the run answers failed `timeout`; a late reply writes nothing", async () => {
    vi.useFakeTimers();
    const w = world();
    let signal: AbortSignal | undefined;
    let finish: (v: unknown) => void = () => undefined;
    const provider: LLMProvider = {
      name: "hang",
      modelFor: () => "mock-fast",
      complete: (req: LLMRequest) => {
        signal = req.signal;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    } as never;
    const result = run(w, provider, members("AA", "BB"), { timeoutMs: 45_000 });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(w.by("combined_summary_save_own")).toHaveLength(0);
    let out: CombinedRunResult | undefined;
    void result.then((r) => (out = r));
    await vi.advanceTimersByTimeAsync(2);
    expect(out).toEqual({ kind: "failed", code: "timeout" });
    expect(signal?.aborted).toBe(true);
    expect(w.by("combined_summary_save_own")).toHaveLength(0);
    expect(w.by("briefing_claim_combined_release").map((e) => [e.lane, e.args.p_claim])).toEqual([["AA", CLAIM("AA")], ["BB", CLAIM("BB")]]);
    // the model answers after the bound: nothing more is written
    const before = w.log.length;
    finish(jsonResult(GOOD_REPLY));
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.log.length).toBe(before);
  });

  it("the default bound is 45 seconds", async () => {
    vi.useFakeTimers();
    const w = world();
    const provider = hanging();
    let out: CombinedRunResult | undefined;
    void runCombinedSummary(w.g, members("AA", "BB"), { provider, newId: () => COMBO }).then((r) => (out = r));
    await vi.advanceTimersByTimeAsync(44_900);
    expect(out).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(out).toEqual({ kind: "failed", code: "timeout" });
  });
});

describe("the save: one copy per company, the same combo id, lanes and sources, each through its own client", () => {
  it("every save carries the same combo id, the same sorted lanes and the same source ids (in lane order), ready content {lines, notes: []} and the model", async () => {
    const w = world();
    await run(w, mockOk(), members("BB", "AA"));
    const saves = w.by("combined_summary_save_own");
    expect(saves.map((e) => e.lane)).toEqual(["AA", "BB"]);
    expect(saves.map((e) => e.args.p_lane)).toEqual(["AA", "BB"]); // each save names the lane of the client that made it
    for (const e of saves) {
      expect(e.args).toEqual({ p_lane: e.lane, p_combo: COMBO, p_lanes: ["AA", "BB"], p_sources: [SUM.AA, SUM.BB], p_status: "ready", p_content: { lines: GOOD_REPLY.lines, notes: [] }, p_model: "mock-fast" });
    }
    expect(Object.keys(saves[0]?.args.p_content as object).sort()).toEqual(["lines", "notes"]);
  });

  it("a random combo id (a uuid) when none is injected, new for each run", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const w = world();
      const r = await runCombinedSummary(w.g, members("AA", "BB"), { provider: mockOk() });
      expect(r.kind).toBe("ready");
      ids.push((w.by("combined_summary_save_own")[0]?.args.p_combo as string));
    }
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("a save that fails for the second company (a policy changed since the claim: 23514): the run is `failed` (save_failed), that company's claim is released, and the reader shows no paragraph", async () => {
    const w = world({ save: { BB: "error" } });
    const r = await run(w, mockOk());
    expect(r).toEqual({ kind: "failed", code: "save_failed" });
    expect(w.writes()).toEqual([
      "AA:briefing_claim_combined",
      "BB:briefing_claim_combined",
      "AA:combined_summary_save_own",
      "BB:combined_summary_save_own", // refused
      "BB:combined_summary_save_own", // a failed copy, to close the claim: refused too
      "BB:briefing_claim_combined_release",
    ]);
    expect(errors.some((e) => JSON.stringify(e).includes("23514"))).toBe(true); // logged by code
    // what the reader would now see: AA holds its ready copy, BB holds none
    const saved = w.by("combined_summary_save_own").filter((e) => e.lane === "AA");
    const copyOf = (lane: string) => {
      const e = saved.find((x) => x.lane === lane);
      return e ? parseCombinedCopy([{ combo_id: e.args.p_combo, lanes: e.args.p_lanes, source_briefing_ids: e.args.p_sources, status: e.args.p_status, content: e.args.p_content, model: "m", prepared_at: "2026-11-12T15:00:00Z" }], lane) : null;
    };
    const asRead = (lane: string): LaneResult<CombinedLaneRead> => ({ laneId: lane, laneName: NAMES[lane] as string, state: "ok", value: { qualifies: true, summaryId: SUM[lane] as string, summaryAt: "2026-11-12T13:00:00Z", copy: copyOf(lane) } });
    expect(copyOf("AA")?.status).toBe("ready");
    expect(pickCombined([asRead("AA"), asRead("BB")])).toEqual({ state: "stale" });
  });

  it("a save that fails for the FIRST company: the second is closed with a failed copy; the run is failed; the failed set is a failed state for the reader", async () => {
    const w = world({ save: { AA: { failedOnly: true } } }); // AA refuses a ready copy but accepts a failed one
    expect(await run(w, mockOk())).toEqual({ kind: "failed", code: "save_failed" });
    const saves = w.by("combined_summary_save_own");
    expect(saves.map((e) => [e.lane, e.args.p_status])).toEqual([["AA", "ready"], ["AA", "failed"], ["BB", "failed"]]);
    expect(w.by("briefing_claim_combined_release")).toHaveLength(0);
    const copy = (lane: string, e: Entry) => parseCombinedCopy([{ combo_id: e.args.p_combo, lanes: e.args.p_lanes, source_briefing_ids: e.args.p_sources, status: e.args.p_status, content: e.args.p_content, model: "none", prepared_at: "2026-11-12T15:00:00Z" }], lane);
    const asRead = (lane: string, c: ReturnType<typeof copy>): LaneResult<CombinedLaneRead> => ({ laneId: lane, laneName: NAMES[lane] as string, state: "ok", value: { qualifies: true, summaryId: SUM[lane] as string, summaryAt: "2026-11-12T13:00:00Z", copy: c } });
    expect(pickCombined([asRead("AA", copy("AA", saves[1] as Entry)), asRead("BB", copy("BB", saves[2] as Entry))])).toEqual({ state: "failed" });
  });

  it("a save that throws is the same as one that errors; a failed release never throws out of the run", async () => {
    const w = world({ save: { BB: "throw" } });
    expect(await run(w, mockOk())).toEqual({ kind: "failed", code: "save_failed" });
  });
});

describe("single flight", () => {
  it("a second call for the same person and set while one runs returns `running`, joins nothing, and calls neither the model nor a claim; after the first settles a new call runs", async () => {
    const w = world();
    let release: (v: unknown) => void = () => undefined;
    let calls = 0;
    const provider: LLMProvider = {
      name: "slow",
      modelFor: () => "mock-fast",
      complete: () => {
        calls++;
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    } as never;
    const first = run(w, provider);
    await vi.waitFor(() => expect(calls).toBe(1));
    const claimsBefore = w.by("briefing_claim_combined").length;
    const w2 = world();
    expect(await run(w2, provider)).toEqual({ kind: "running" });
    expect(w2.by("briefing_claim_combined")).toHaveLength(0);
    expect(w.by("briefing_claim_combined")).toHaveLength(claimsBefore);
    expect(calls).toBe(1);
    release({ ...(jsonResult(GOOD_REPLY) as object), model: "mock-fast" });
    expect(await first).toMatchObject({ kind: "ready" });
    const w3 = world();
    expect(await run(w3, mockOk())).toMatchObject({ kind: "ready" });
  });

  it("a different set (another company in it) is a different key", async () => {
    const w = world();
    let release: (v: unknown) => void = () => undefined;
    let calls = 0;
    const provider: LLMProvider = { name: "s", modelFor: () => "m", complete: () => (calls++, new Promise((r) => (release = r))) } as never;
    const first = run(w, provider, members("AA", "BB"));
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(await run(world(), mockOk(), members("AA", "CC"))).toMatchObject({ kind: "ready" });
    release(jsonResult(GOOD_REPLY));
    await first;
  });
});

describe("logs: codes, counts and lane ids only", () => {
  it("no summary text, model reply, company name, person id, claim id or the word `group` is in any log call, on success and on failure", async () => {
    const MARK = "Zebrafish";
    const w = world();
    await run(w, createMockProvider([jsonResult({ lines: [`${MARK} reply sentence.`, "Payroll runs Friday."] })]));
    const w2 = world({ save: { BB: "error" } });
    await run(w2, createMockProvider([jsonResult({ lines: [`${MARK} reply sentence.`] })]));
    const w3 = world({ claim: { BB: { id: null, gate: "cooldown" } } });
    await run(w3, mockOk());
    const w4 = world();
    await run(w4, createMockProvider([textResult(`${MARK} garbage`), textResult(`${MARK} garbage`)]));
    const all = JSON.stringify([infos, errors]);
    expect(infos.length + errors.length).toBeGreaterThan(0);
    expect(all).not.toMatch(new RegExp(`${MARK}|Alpha Co|Beta Co|Payroll|Priority text|SECRET|${USER}|${CLAIM("AA")}|example\\.test`, "i"));
    expect(all).not.toMatch(/group/i);
    for (const call of [...infos, ...errors]) expect(String(call[0])).toMatch(/^\[combined-summary\] /);
    // token counts are logged
    expect(infos.some((c) => JSON.stringify(c).includes("inputTokens"))).toBe(true);
  });
});


// ---------------------------------------------------------------------------------------------------------------- T-323: what the server action calls
describe("startCombinedSummary / combinedSummaryPoll (T-323): the start the action makes, and the poll", () => {
  const keep = () => {
    const kept: Promise<unknown>[] = [];
    return { kept, keepAlive: (p: Promise<unknown>) => void kept.push(p) };
  };
  /** A provider that answers when `release()` is called (a model call that is still going when the start answers). */
  const slow = () => {
    let release: () => void = () => undefined;
    const inner = mockOk();
    const gate = new Promise<void>((resolve) => (release = resolve));
    return { release, provider: { name: "slow", modelFor: () => "mock-fast", complete: async (req: LLMRequest) => (await gate, inner.complete(req)) } as unknown as LLMProvider, inner };
  };
  beforeEach(() => {
    cfg.provider = null;
    cfg.failure = null;
  });

  it("fewer than two owned companies (a viewer, no role, one company): nothing, no claim, no model call, nothing kept alive; the person is told nothing about why", async () => {
    for (const [spec, m] of [[{ role: { BB: "viewer" } }, members("AA", "BB")], [{ role: { AA: "none", BB: "none" } }, members("AA", "BB")], [{}, members("AA")]] as const) {
      const w = world(spec as Spec);
      const k = keep();
      const p = mockOk();
      expect(await startCombinedSummary(w.g, m, { regenerate: false, provider: p, ...k })).toEqual({ kind: "nothing" });
      expect(w.log).toEqual([]);
      expect(p.calls).toHaveLength(0);
      expect(k.kept).toHaveLength(0);
    }
    expect(await combinedSummaryPoll(world({ role: { BB: "viewer" } }).g, members("AA", "BB"))).toEqual({ eligible: false, running: false, gate: null, configured: true, hint: null });
  });

  it("the model is not set up: not_configured, after the owner check (a non-owner still gets nothing), with no claim and no model call", async () => {
    const w = world();
    const k = keep();
    expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, ...k })).toEqual({ kind: "not_configured" });
    expect(w.by("briefing_claim_combined")).toEqual([]);
    expect(k.kept).toHaveLength(0);
    expect(await startCombinedSummary(world({ role: { BB: "viewer" } }).g, members("AA", "BB"), { regenerate: false, ...k })).toEqual({ kind: "nothing" });
  });

  it("the configured provider is used when none is passed (the action never passes one)", async () => {
    const p = mockOk();
    cfg.provider = p;
    const w = world();
    const k = keep();
    expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, newId: () => COMBO, ...k })).toEqual({ kind: "ready" });
    expect(p.calls).toHaveLength(1);
  });

  it("a run that finishes inside the window answers ready; the run is handed to keepAlive once; the Regenerate flag reaches the claims only when asked", async () => {
    for (const regenerate of [false, true]) {
      const w = world();
      const k = keep();
      expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate, provider: mockOk(), newId: () => COMBO, ...k })).toEqual({ kind: "ready" });
      expect(k.kept).toHaveLength(1);
      expect(w.by("briefing_claim_combined").map((e) => e.args.p_regenerate)).toEqual([regenerate, regenerate]);
    }
  });

  it("a gate refusal comes back at once as a gate, with no model call, and the poll then says so; a later start is not blocked by it", async () => {
    for (const gate of ["cap_reached", "rate_limited", "cooldown", "running"] as const) {
      const w = world({ claim: { BB: { id: null, gate } } });
      const p = mockOk();
      expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: true, provider: p, ...keep() })).toEqual({ kind: "refused", gate });
      expect(p.calls).toHaveLength(0);
      expect(await combinedSummaryPoll(w.g, members("AA", "BB"))).toMatchObject({ eligible: true, running: false, gate });
    }
    const ok = world();
    expect(await startCombinedSummary(ok.g, members("AA", "BB"), { regenerate: false, provider: mockOk(), newId: () => COMBO, ...keep() })).toEqual({ kind: "ready" });
    expect(await combinedSummaryPoll(ok.g, members("AA", "BB"))).toMatchObject({ running: false, gate: null });
  });

  it("a failed run answers failed with no code, and the poll says it is no longer running (the poll has no `failed` field)", async () => {
    const w = world();
    const bad = createMockProvider([jsonResult({ lines: [] })]);
    const r = await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, provider: bad, ...keep() });
    expect(r).toEqual({ kind: "failed" });
    const poll = await combinedSummaryPoll(w.g, members("AA", "BB"));
    expect(poll).toMatchObject({ running: false });
    expect("failed" in poll).toBe(false);
  });

  it("every company is opened BEFORE the answer: once the request is over (no cookies), the run still works from what was resolved and a company that was not resolved is refused, never looked up late", async () => {
    const w = world({ role: { CC: "viewer" } });
    let over = false;
    let late = 0;
    const g = {
      requireRole: async (lane: string, roles: readonly string[]) => {
        if (over) {
          late++;
          throw new AuthError("forbidden"); // what the real guard does inside after(): no cookies
        }
        return (w.g as unknown as { requireRole: (l: string, r: readonly string[]) => Promise<unknown> }).requireRole(lane, roles);
      },
    };
    const s = slow();
    const k = keep();
    const r = await startCombinedSummary(g as never, members("AA", "BB", "CC"), { regenerate: false, provider: s.provider, newId: () => COMBO, windowMs: 20, ...k });
    expect(r).toEqual({ kind: "started" });
    over = true; // the request is over: from here the real guard answers nothing
    late = 0;
    s.release();
    expect(await k.kept[0]).toMatchObject({ kind: "ready", laneIds: ["AA", "BB"] });
    expect(late).toBe(0); // the run asked the real guard for nothing after the answer
    expect(w.writes().filter((x) => x.startsWith("CC:"))).toEqual([]);
  });

  it("the pinned guard refuses any company that was not owned at the start, and any role but owner (checked through the run's eligibility: only the resolved two are claimed)", async () => {
    const w = world({ role: { CC: "viewer" } });
    const k = keep();
    await startCombinedSummary(w.g, members("AA", "BB", "CC"), { regenerate: false, provider: mockOk(), newId: () => COMBO, ...k });
    expect(w.by("briefing_claim_combined").map((e) => e.lane)).toEqual(["AA", "BB"]);
  });

  it("while a run is open the poll says running (and the same start answers running); when it ends the poll says done", async () => {
    const w = world();
    const s = slow();
    const k = keep();
    expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, provider: s.provider, newId: () => COMBO, windowMs: 20, ...k })).toEqual({ kind: "started" });
    expect(await combinedSummaryPoll(w.g, members("AA", "BB"))).toMatchObject({ eligible: true, running: true });
    expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, provider: mockOk(), ...keep() })).toEqual({ kind: "running" });
    s.release();
    await k.kept[0];
    expect(await combinedSummaryPoll(w.g, members("AA", "BB"))).toMatchObject({ running: false });
  });

  it("the poll makes no claim, no model call and no write; the hint is given to an owner of two companies only, names only", async () => {
    cfg.failure = { code: "key_missing", names: [] };
    const w = world();
    const p = await combinedSummaryPoll(w.g, members("AA", "BB"));
    expect(p).toMatchObject({ eligible: true, configured: false });
    expect(typeof p.hint).toBe("string");
    expect(w.log).toEqual([]);
    const viewer = await combinedSummaryPoll(world({ role: { BB: "viewer" } }).g, members("AA", "BB"));
    expect(viewer).toEqual({ eligible: false, running: false, gate: null, configured: true, hint: null });
  });

  // ------------------------------------------------------------------------------------------------------------ T-323 review: the server decides whether an automatic run is needed
  /** What `combined_summary_latest` returns for a company: one stored copy of the paragraph for the set AA + BB. */
  const stored = (over: { status?: "ready" | "failed"; sources?: string[]; lanes?: string[]; lines?: string[] } = {}) => {
    const [sa, sb] = [SUM.AA as string, SUM.BB as string];
    const status = over.status ?? "ready";
    return [{ combo_id: COMBO, lanes: over.lanes ?? ["AA", "BB"], source_briefing_ids: over.sources ?? [sa, sb], status, content: { lines: status === "ready" ? (over.lines ?? ["Open items remain."]) : [], notes: status === "ready" ? [] : ["output_invalid"] }, model: "m", prepared_at: "2026-11-12T15:00:00Z" }];
  };
  const both = (rows: unknown) => ({ AA: rows, BB: rows });

  it("ensure with a matching stored paragraph: ready, NO claim, NO model call, nothing written; the copies were read through each company's own client", async () => {
    const w = world({ latest: both(stored()) });
    const p = mockOk();
    const k = keep();
    expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, provider: p, ...k })).toEqual({ kind: "ready" });
    expect(w.by("briefing_claim_combined")).toHaveLength(0);
    expect(w.writes()).toEqual([]);
    expect(p.calls).toHaveLength(0);
    expect(w.by("combined_summary_latest").map((e) => [e.lane, e.args])).toEqual([["AA", { p_lane: "AA" }], ["BB", { p_lane: "BB" }]]);
  });

  it("ensure with a matching FAILED set: failed, no claim, no model call (the automatic start never retries a failed set)", async () => {
    const w = world({ latest: both(stored({ status: "failed" })) });
    const p = mockOk();
    expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, provider: p, ...keep() })).toEqual({ kind: "failed" });
    expect(w.by("briefing_claim_combined")).toHaveLength(0);
    expect(p.calls).toHaveLength(0);
  });

  it("ensure with a stale set (a summary changed since), a partial set, an unreadable copy or no copy: a run (claims, one model call, saves)", async () => {
    const OLD = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    for (const latest of [both(stored({ sources: [SUM.AA as string, OLD] })), { AA: stored(), BB: [] }, { AA: stored(), BB: "error" }, both([]), both(stored({ lanes: ["AA", "BB", "CC"], sources: [SUM.AA as string, SUM.BB as string, SUM.CC as string] }))]) {
      const w = world({ latest });
      const p = mockOk();
      expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, provider: p, newId: () => COMBO, ...keep() }), JSON.stringify(latest)).toEqual({ kind: "ready" });
      expect(w.by("briefing_claim_combined")).toHaveLength(2);
      expect(p.calls).toHaveLength(1);
    }
  });

  it("Regenerate with a matching set still runs (the database's 30-minute rule decides, not this read): claims with the flag, one model call, and no read of the stored copies", async () => {
    const w = world({ latest: both(stored()) });
    const p = mockOk();
    expect(await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: true, provider: p, newId: () => COMBO, ...keep() })).toEqual({ kind: "ready" });
    expect(w.by("briefing_claim_combined").map((e) => e.args.p_regenerate)).toEqual([true, true]);
    expect(p.calls).toHaveLength(1);
    expect(w.by("combined_summary_latest")).toHaveLength(0);
  });

  it("a `current` answer leaves what the process knew of the person's attempts as it was (it was not an attempt)", async () => {
    const refused = world({ claim: { BB: { id: null, gate: "cooldown" } } });
    expect(await startCombinedSummary(refused.g, members("AA", "BB"), { regenerate: true, provider: mockOk(), ...keep() })).toEqual({ kind: "refused", gate: "cooldown" });
    expect(await startCombinedSummary(world({ latest: both(stored()) }).g, members("AA", "BB"), { regenerate: false, provider: mockOk(), ...keep() })).toEqual({ kind: "ready" });
    expect(await combinedSummaryPoll(refused.g, members("AA", "BB"))).toMatchObject({ running: false, gate: "cooldown" });
  });

  // ------------------------------------------------------------------------------------------------------------ T-323 review: smaller items
  it("a keepAlive that throws: nothing starts (no claim, no model call, no read of the stored copies) and the answer is `unavailable`", async () => {
    const w = world();
    const p = mockOk();
    const r = await startCombinedSummary(w.g, members("AA", "BB"), {
      regenerate: false,
      provider: p,
      keepAlive: () => {
        throw new Error("after is not available here");
      },
    });
    expect(r).toEqual({ kind: "unavailable" });
    expect(w.log.filter((e) => e.fn !== "briefing_latest")).toEqual([]);
    expect(p.calls).toHaveLength(0);
    expect(await combinedSummaryPoll(w.g, members("AA", "BB"))).toMatchObject({ running: false }); // no run is open
  });

  it("the run is registered with keepAlive BEFORE the first claim", async () => {
    const w = world();
    let claimsWhenKept = -1;
    await startCombinedSummary(w.g, members("AA", "BB"), { regenerate: false, provider: mockOk(), newId: () => COMBO, keepAlive: () => void (claimsWhenKept = w.by("briefing_claim_combined").length) });
    expect(claimsWhenKept).toBe(0);
  });

  it("the attempt state is keyed by person AND the set of companies: a gate learned for AA + BB does not show for AA + CC; the bounds still hold", async () => {
    const refused = world({ claim: { BB: { id: null, gate: "cap_reached" } } });
    expect(await startCombinedSummary(refused.g, members("AA", "BB"), { regenerate: true, provider: mockOk(), ...keep() })).toEqual({ kind: "refused", gate: "cap_reached" });
    expect(await combinedSummaryPoll(refused.g, members("AA", "BB"))).toMatchObject({ gate: "cap_reached" });
    expect(await combinedSummaryPoll(world().g, members("AA", "CC"))).toMatchObject({ eligible: true, gate: null, running: false });
    expect(await combinedSummaryPoll(world().g, members("AA", "BB"))).toMatchObject({ gate: "cap_reached" });
    // older than 30 minutes: forgotten
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(await combinedSummaryPoll(world().g, members("AA", "BB"))).toMatchObject({ gate: null });
  });
});
