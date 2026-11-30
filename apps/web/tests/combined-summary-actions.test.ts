// T-323 (docs/specs/group-summary.md 6.6, 6.7, 10 tests 7, 8): the three server actions under app/group, called as a client would (no argument), over a fake session, fake company clients and the mock model
// provider. What this proves: the companies come from the SESSION's own lane list (and the group setting), nothing a caller passes changes anything, a person without two owned companies gets the same
// "nothing" as a group that is switched off, a session error is a code (never a throw), the run goes into after() once, and the state read makes no claim and no model call. Synthetic data only.
import { createMockProvider, jsonResult } from "@nichols/ai/testing";
import { AuthError } from "@nichols/core/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  setting: { name: "Test Group" as string | null, lanes: null as string[] | null },
  lanes: [] as { laneId: string; name: string; dataPlane: "core" | "nl" }[],
  listError: null as unknown,
  roles: {} as Record<string, string>,
  provider: null as unknown,
  afters: [] as Promise<unknown>[],
  log: [] as { lane: string; fn: string; args: Record<string, unknown> }[],
  listed: 0,
  latest: [] as unknown,
}));
vi.mock("@/lib/group-setting", () => ({ readGroupSetting: () => h.setting }));
vi.mock("@nichols/ai/config", () => ({ getLLMProvider: () => (h.provider === null ? { configured: false, missing: ["K"], refused: [] } : { configured: true, provider: h.provider }) }));
vi.mock("@/lib/briefing-setup", () => ({ aiSetupFailure: () => (h.provider === null ? { code: "key_missing", names: [] } : null) }));
vi.mock("next/server", () => ({ after: (p: Promise<unknown>) => void h.afters.push(p) }));
vi.mock("@/lib/guards", () => ({
  guards: async () => ({
    listLanes: async () => {
      h.listed++;
      if (h.listError) throw h.listError;
      return h.lanes;
    },
    requireRole: async (lane: string, roles: readonly string[]) => {
      if (!roles.includes(h.roles[lane] ?? "none")) throw new AuthError("forbidden");
      return { client: client(lane), session: { userId: "99999999-9999-4999-8999-999999999999" }, laneId: lane };
    },
  }),
}));
import { combinedSummaryState, ensureCombinedSummary, regenerateCombinedSummary } from "@/app/group/combined-summary-actions";

const SUM = { AA: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", CC: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } as Record<string, string>;
const client = (lane: string) => ({
  schema: () => ({
    from: (t: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: t === "lane_config_current" ? { config: {} } : { cross_lane_summary_allowed: "summary", llm_allowed_categories: ["email", "calendar"] }, error: null }) }) }) }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.log.push({ lane, fn, args });
      if (fn === "briefing_latest") return { data: [{ id: SUM[lane], status: "ready", trigger: "manual", prepared_at: "2026-11-12T13:00:00Z", content: { lines: [`Open item at ${lane}.`], priorities: [], notes: [] }, source_refs: [] }], error: null };
      if (fn === "combined_summary_latest") return { data: h.latest, error: null };
      if (fn === "briefing_claim_combined") return { data: { id: `${lane.toLowerCase().repeat(8).slice(0, 8)}-0000-4000-8000-000000000000`, gate: null, regenerate: args.p_regenerate }, error: null };
      return { data: "ok", error: null };
    },
  }),
});
const lane = (laneId: string, name: string, dataPlane: "core" | "nl" = "core") => ({ laneId, name, dataPlane });
const claims = () => h.log.filter((e) => e.fn === "briefing_claim_combined").map((e) => e.lane);
const GOOD = () => createMockProvider([jsonResult({ lines: ["Open items remain at both companies."] })]);

beforeEach(() => {
  h.setting = { name: "Test Group", lanes: null };
  h.lanes = [lane("AA", "Alpha Co"), lane("BB", "Beta Co")];
  h.listError = null;
  h.roles = { AA: "owner", BB: "owner", CC: "owner" };
  h.provider = GOOD();
  h.afters.length = 0;
  h.log.length = 0;
  h.listed = 0;
  h.latest = [];
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("the three actions: no parameter, nothing from the client", () => {
  it("each function declares no parameter, and an argument passed anyway changes nothing (the companies are the session's)", async () => {
    for (const f of [ensureCombinedSummary, regenerateCombinedSummary, combinedSummaryState]) expect(f.length).toBe(0);
    h.lanes = [lane("AA", "Alpha Co"), lane("BB", "Beta Co")];
    const evil = ensureCombinedSummary as unknown as (...a: unknown[]) => Promise<unknown>;
    expect(await evil("CC", { laneId: "CC", lanes: ["CC"], regenerate: true })).toMatchObject({ kind: "ready" });
    expect(claims()).toEqual(["AA", "BB"]); // CC was named by the "client"; the session does not list it
    expect(h.log.some((e) => e.lane === "CC")).toBe(false);
  });
});

describe("ensureCombinedSummary / regenerateCombinedSummary", () => {
  it("test 7: both companies owned and summarised: the companies come from the session's lane list, one run, one model call, one claim and one save per company, handed to after() once", async () => {
    const p = GOOD();
    h.provider = p;
    expect(await ensureCombinedSummary()).toEqual({ kind: "ready" });
    expect(h.listed).toBe(1);
    expect(h.afters).toHaveLength(1);
    expect(p.calls).toHaveLength(1);
    expect(claims()).toEqual(["AA", "BB"]);
    expect(h.log.filter((e) => e.fn === "combined_summary_save_own").map((e) => e.lane)).toEqual(["AA", "BB"]);
  });

  it("regenerate takes the same path with the Regenerate flag", async () => {
    expect(await ensureCombinedSummary()).toEqual({ kind: "ready" });
    expect(h.log.filter((e) => e.fn === "briefing_claim_combined").map((e) => e.args.p_regenerate)).toEqual([false, false]);
    h.log.length = 0;
    h.provider = GOOD();
    expect(await regenerateCombinedSummary()).toEqual({ kind: "ready" });
    expect(h.log.filter((e) => e.fn === "briefing_claim_combined").map((e) => e.args.p_regenerate)).toEqual([true, true]);
    expect(h.afters).toHaveLength(2);
  });

  it("only the companies the setting leaves in: GROUP_VIEW_LANES narrows, a separate-plane company is never a member", async () => {
    h.lanes = [lane("AA", "Alpha Co"), lane("BB", "Beta Co"), lane("CC", "Gamma Co"), lane("NL", "Law Co", "nl")];
    h.roles.NL = "owner";
    h.setting = { name: "Test Group", lanes: ["AA", "BB", "NL"] };
    expect(await ensureCombinedSummary()).toEqual({ kind: "ready" });
    expect(claims()).toEqual(["AA", "BB"]);
  });

  it("the group switched off (no name), or fewer than two companies: nothing, no company opened, no claim, no model call, nothing in after()", async () => {
    const p = GOOD();
    h.provider = p;
    h.setting = { name: null, lanes: null };
    expect(await ensureCombinedSummary()).toEqual({ kind: "nothing" });
    h.setting = { name: "Test Group", lanes: null };
    h.lanes = [lane("AA", "Alpha Co")];
    expect(await regenerateCombinedSummary()).toEqual({ kind: "nothing" });
    expect(h.log).toEqual([]);
    expect(p.calls).toHaveLength(0);
    expect(h.afters).toHaveLength(0);
  });

  it("a person who owns only one of two companies gets the same nothing as a person whose group is off", async () => {
    h.roles.BB = "viewer";
    expect(await ensureCombinedSummary()).toEqual({ kind: "nothing" });
    expect(h.log).toEqual([]);
    expect(h.afters).toHaveLength(0);
  });

  it("a session error (AuthError, such as no session or MFA needed): nothing, never a throw to the client", async () => {
    for (const reason of ["no_session", "mfa_required", "forbidden"] as const) {
      h.listError = new AuthError(reason);
      await expect(ensureCombinedSummary()).resolves.toEqual({ kind: "nothing" });
      await expect(regenerateCombinedSummary()).resolves.toEqual({ kind: "nothing" });
      await expect(combinedSummaryState()).resolves.toMatchObject({ eligible: false });
    }
    expect(h.log).toEqual([]);
  });

  it("any other error is a code ('unavailable'), not the error, and the state read is quiet", async () => {
    h.listError = new Error("database host db.internal.example.test refused");
    const r = await ensureCombinedSummary();
    expect(r).toEqual({ kind: "unavailable" });
    expect(JSON.stringify(r)).not.toContain("internal");
    expect(await combinedSummaryState()).toMatchObject({ eligible: false, running: false });
  });

  it("the model is not set up: not_configured, no claim", async () => {
    h.provider = null;
    expect(await ensureCombinedSummary()).toEqual({ kind: "not_configured" });
    expect(claims()).toEqual([]);
    expect(h.afters).toHaveLength(0);
  });
});

describe("T-323 review: the server decides whether an automatic run is needed", () => {
  it("a direct call of ensureCombinedSummary with a matching stored paragraph starts nothing (no claim, no model call, nothing in after()); Regenerate still runs", async () => {
    const row = [{ combo_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", lanes: ["AA", "BB"], source_briefing_ids: [SUM.AA, SUM.BB], status: "ready", content: { lines: ["Open items remain."], notes: [] }, model: "m", prepared_at: "2026-11-12T15:00:00Z" }];
    h.latest = row;
    const p = GOOD();
    h.provider = p;
    expect(await ensureCombinedSummary()).toEqual({ kind: "ready" });
    expect(claims()).toEqual([]);
    expect(p.calls).toHaveLength(0);
    expect(await regenerateCombinedSummary()).toEqual({ kind: "ready" });
    expect(claims()).toEqual(["AA", "BB"]);
    expect(p.calls).toHaveLength(1);
  });
});

describe("combinedSummaryState", () => {
  it("is a read: no claim, no save, no model call; it says whether the person is eligible and the AI set up", async () => {
    const p = GOOD();
    h.provider = p;
    const s = await combinedSummaryState();
    expect(s).toMatchObject({ eligible: true, configured: true, hint: null, running: false });
    expect(h.log.filter((e) => e.fn !== "briefing_latest")).toEqual([]);
    expect(p.calls).toHaveLength(0);
  });

  it("for a person who is not an owner of two companies it is the quiet answer, with no hint even when the AI is not set up", async () => {
    h.provider = null;
    h.roles.AA = "viewer";
    expect(await combinedSummaryState()).toEqual({ eligible: false, running: false, gate: null, configured: true, hint: null });
  });

  it("for an owner with the AI not set up it carries the hint (names only)", async () => {
    h.provider = null;
    const s = await combinedSummaryState();
    expect(s).toMatchObject({ eligible: true, configured: false });
    expect(typeof s.hint).toBe("string");
  });
});
