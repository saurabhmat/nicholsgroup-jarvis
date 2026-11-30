// T-322: the one eligibility rule (spec 6.2) and the strict reader of a stored copy. Synthetic data only.
import { AuthError } from "@nichols/core/auth";
import { describe, expect, it, vi } from "vitest";
import { combinedEligible, latestCombined, parseCombinedCopy } from "./combined-summary";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const USER = "99999999-9999-4999-8999-999999999999";

type Policy = { cross_lane_summary_allowed?: unknown; llm_allowed_categories?: unknown } | null;
type Over = { policy?: Policy | "error" | "throw"; config?: unknown | "error" | "throw"; briefing?: unknown | "error"; role?: "owner" | "viewer" | "admin_technical" | "none" };
const summaryRow = (over: Record<string, unknown> = {}, notes: string[] = []) => [
  {
    id: U1,
    status: "ready",
    trigger: "manual",
    prepared_at: "2026-11-12T13:00:00Z",
    content: { lines: ["Two invoices are open."], priorities: [{ text: "Call the bank", reason: "due soon", refs: [] }], notes },
    source_refs: [],
    ...over,
  },
];

/** A guards fake: requireRole refuses (as the real one does) unless the person is in one of the roles asked for. */
function fake(over: Over = {}) {
  const calls: { role: unknown[][]; rpc: string[]; from: string[]; eq: unknown[][] } = { role: [], rpc: [], from: [], eq: [] };
  const policy = over.policy === undefined ? { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["email", "calendar"] } : over.policy;
  const client = {
    schema: () => ({
      from: (t: string) => {
        calls.from.push(t);
        if (t === "lane_config_current") {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => (over.config === "throw" ? Promise.reject(new Error("x")) : over.config === "error" ? { data: null, error: { code: "42501" } } : { data: over.config === undefined ? { config: {} } : over.config, error: null }) }) }) };
        }
        return { select: () => ({ eq: (...a: unknown[]) => (calls.eq.push(a), { maybeSingle: async () => (policy === "throw" ? Promise.reject(new Error("x")) : policy === "error" ? { data: null, error: { code: "42501" } } : { data: policy, error: null }) }) }) };
      },
      rpc: async (fn: string) => {
        calls.rpc.push(fn);
        if (over.briefing === "error") return { data: null, error: { code: "x" } };
        return { data: over.briefing === undefined ? summaryRow() : over.briefing, error: null };
      },
    }),
  };
  const role = over.role ?? "owner";
  const g = {
    requireRole: async (laneId: string, roles: readonly string[]) => {
      calls.role.push([laneId, roles]);
      if (role === "none" || !roles.includes(role)) throw new AuthError("forbidden");
      return { client, session: { userId: USER }, laneId };
    },
  };
  return { g: g as never, calls, client };
}

describe("combinedEligible (spec 6.2): one company, through its own owner check and client", () => {
  it("an owner with policy summary, categories that still allow, and a saved summary qualifies; it gives the summary's id, time, lines and priorities only", async () => {
    const f = fake();
    const e = await combinedEligible(f.g, "AA");
    expect(e).toMatchObject({ userId: USER, client: f.client, source: { id: U1, preparedAt: "2026-11-12T13:00:00Z", lines: ["Two invoices are open."], priorities: [{ text: "Call the bank", reason: "due soon" }] } });
    expect(Object.keys((e as NonNullable<typeof e>).source).sort()).toEqual(["id", "lines", "preparedAt", "priorities"]);
    expect(f.calls.role).toEqual([["AA", ["owner"]]]);
    expect(f.calls.from).toEqual(["lane_policies", "lane_config_current"]);
    expect(f.calls.eq).toEqual([["lane_id", "AA"]]); // the policy read only: the config read is recorded in `from`
    expect(f.calls.rpc).toEqual(["briefing_latest"]);
  });

  it.each([["viewer"], ["admin_technical"], ["none"]] as const)("a %s is not eligible (only the owner role is asked for)", async (role) => {
    const f = fake({ role });
    expect(await combinedEligible(f.g, "AA")).toBeNull();
    expect(f.calls.role).toEqual([["AA", ["owner"]]]);
    expect(f.calls.rpc).toEqual([]); // nothing was read for a company the person does not own
  });

  it.each([
    ["policy none", { cross_lane_summary_allowed: "none", llm_allowed_categories: ["email", "calendar"] }],
    ["policy status", { cross_lane_summary_allowed: "status", llm_allowed_categories: ["email", "calendar"] }],
    ["an unknown policy value", { cross_lane_summary_allowed: "all", llm_allowed_categories: ["email", "calendar"] }],
    ["no policy value", { llm_allowed_categories: ["email", "calendar"] }],
    ["a missing policy row", null],
    ["an unreadable policy (error)", "error"],
    ["an unreadable policy (throws)", "throw"],
  ] as const)("%s excludes the company", async (_n, policy) => {
    expect(await combinedEligible(fake({ policy: policy as Over["policy"] }).g, "AA")).toBeNull();
  });

  it("categories narrowed since the summary was written exclude the company: email removed, calendar removed", async () => {
    expect(await combinedEligible(fake({ policy: { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["calendar"] } }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ policy: { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["email"] } }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ policy: { cross_lane_summary_allowed: "summary", llm_allowed_categories: [] } }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ policy: { cross_lane_summary_allowed: "summary", llm_allowed_categories: "email" } }).g, "AA")).toBeNull();
  });

  it("a category the summary was NOT written from is not needed: its notes say so", async () => {
    const noCal = fake({ policy: { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["email"] }, briefing: summaryRow({}, ["calendar_not_allowed"]) });
    expect(await combinedEligible(noCal.g, "AA")).not.toBeNull();
    const noEmail = fake({ policy: { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["calendar"] }, briefing: summaryRow({}, ["email_not_allowed"]) });
    expect(await combinedEligible(noEmail.g, "AA")).not.toBeNull();
    // the note does not excuse the OTHER category
    const wrong = fake({ policy: { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["calendar"] }, briefing: summaryRow({}, ["calendar_not_allowed"]) });
    expect(await combinedEligible(wrong.g, "AA")).toBeNull();
  });

  it("no summary, a failed summary, an unreadable summary and a summary with nothing to combine exclude the company", async () => {
    expect(await combinedEligible(fake({ briefing: [] }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ briefing: summaryRow({ status: "failed" }) }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ briefing: [{ id: null, last_failed_at: "2026-11-12T13:00:00Z" }] }).g, "AA")).toBeNull(); // every attempt failed
    expect(await combinedEligible(fake({ briefing: "error" }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ briefing: summaryRow({ id: "not-a-uuid" }) }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ briefing: summaryRow({ content: { lines: [], priorities: [], notes: ["model_not_allowed"] } }) }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ briefing: summaryRow({ status: "partial" }) }).g, "AA")).not.toBeNull(); // partial is a usable summary
  });

  it("T-323: a company that hides the Mail module does not qualify; one that shows it, or lists no modules, does; an unreadable module list excludes (fails closed)", async () => {
    const limited = (modules: string[]) => ({ config: { limit_to_enabled_modules: true, enabled_modules: modules } });
    expect(await combinedEligible(fake({ config: limited(["finance", "calendar"]) }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ config: limited(["comms", "calendar"]) }).g, "AA")).not.toBeNull();
    expect(await combinedEligible(fake({ config: { config: { limit_to_enabled_modules: false, enabled_modules: ["finance"] } } }).g, "AA")).not.toBeNull(); // not limited: everything shows
    expect(await combinedEligible(fake({ config: { config: {} } }).g, "AA")).not.toBeNull();
    expect(await combinedEligible(fake({ config: "error" }).g, "AA")).toBeNull();
    expect(await combinedEligible(fake({ config: "throw" }).g, "AA")).toBeNull();
  });

  it("a lane code that is not a plain code is never read", async () => {
    const f = fake();
    for (const bad of ["aa", "group", "A A", "", "AAAAAAAAA"]) expect(await combinedEligible(f.g, bad)).toBeNull();
    expect(f.calls.role).toEqual([]);
  });
});

const copyRow = (over: Record<string, unknown> = {}) => ({ combo_id: U3, lanes: ["AA", "BB"], source_briefing_ids: [U1, U2], status: "ready", content: { lines: ["One.", "Two."], notes: [] }, model: "m", prepared_at: "2026-11-12T13:05:00Z", ...over });

describe("parseCombinedCopy / latestCombined: a strict reader of the stored copy", () => {
  it("parses a good row (also with notes only on a failed copy)", () => {
    expect(parseCombinedCopy([copyRow()], "AA")).toEqual({ comboId: U3, lanes: ["AA", "BB"], sourceIds: [U1, U2], status: "ready", lines: ["One.", "Two."], notes: [], preparedAt: "2026-11-12T13:05:00Z" });
    expect(parseCombinedCopy([copyRow({ status: "failed", content: { lines: [], notes: ["timeout"] } })], "BB")).toMatchObject({ status: "failed", lines: [], notes: ["timeout"] });
  });

  it.each([
    ["no row", []],
    ["not an array", { combo_id: U3 }],
    ["a bad combo id", [copyRow({ combo_id: "x" })]],
    ["one lane", [copyRow({ lanes: ["AA"], source_briefing_ids: [U1] })]],
    ["nine lanes", [copyRow({ lanes: "ABCDEFGHI".split(""), source_briefing_ids: "ABCDEFGHI".split("").map(() => U1) })]],
    ["lanes not sorted", [copyRow({ lanes: ["BB", "AA"] })]],
    ["a repeated lane", [copyRow({ lanes: ["AA", "AA"] })]],
    ["a lane code in lower case", [copyRow({ lanes: ["AA", "bb"] })]],
    ["this company not in the list", [copyRow({ lanes: ["BB", "CC"] })]],
    ["source ids of another length", [copyRow({ source_briefing_ids: [U1] })]],
    ["a source id that is not a uuid", [copyRow({ source_briefing_ids: [U1, "x"] })]],
    ["an unknown status", [copyRow({ status: "partial" })]],
    ["no time", [copyRow({ prepared_at: null })]],
    ["content that is not an object", [copyRow({ content: ["a"] })]],
    ["five lines", [copyRow({ content: { lines: ["1", "2", "3", "4", "5"], notes: [] } })]],
    ["a line over 400 characters", [copyRow({ content: { lines: ["x".repeat(401)], notes: [] } })]],
    ["a line that is not text", [copyRow({ content: { lines: [1], notes: [] } })]],
    ["a ready copy with no line", [copyRow({ content: { lines: [], notes: [] } })]],
    ["a failed copy with lines", [copyRow({ status: "failed", content: { lines: ["x"], notes: [] } })]],
    ["a note that is not a code", [copyRow({ content: { lines: ["x"], notes: ["Not A Code"] } })]],
  ])("%s is none", (_n, data) => {
    expect(parseCombinedCopy(data, "AA")).toBeNull();
  });

  it("latestCombined calls core.combined_summary_latest with the lane and nothing else, through the client it is given; an error or a throw is none", async () => {
    const rpc = vi.fn(async () => ({ data: [copyRow()], error: null }));
    const schema = vi.fn(() => ({ rpc }));
    expect(await latestCombined({ schema } as never, "AA")).toMatchObject({ comboId: U3 });
    expect(schema).toHaveBeenCalledWith("core");
    expect(rpc).toHaveBeenCalledWith("combined_summary_latest", { p_lane: "AA" });
    expect(await latestCombined({ schema: () => ({ rpc: async () => ({ data: null, error: { code: "42501" } }) }) } as never, "AA")).toBeNull();
    expect(await latestCombined({ schema: () => ({ rpc: async () => Promise.reject(new Error("x")) }) } as never, "AA")).toBeNull();
  });
});
