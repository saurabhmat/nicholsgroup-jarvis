// T-170 (security suite). T-382: the facts behind "can this person edit Monday here" (spec 6.3, 9.5): the gate order of the database, and the lane-level read of the facts (the company's own rows, nothing proposed).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MONDAY_EDITING_GATES, mondayEditingGate, mondayStepUpFromConfig, type MondayEditingFacts } from "./capability";

const m = vi.hoisted(() => ({
  policy: { write_actions_allowed: ["monday"], store_outbound_drafts: true } as Record<string, unknown> | null,
  config: { approvals: { approvals_live: true }, monday: { enabled: true } } as Record<string, unknown>,
  conns: [{ id: "c1" }] as unknown[],
  error: false,
  seen: [] as string[],
}));
vi.mock("@nichols/connectors/facade", () => ({ prepareEmailWrite: vi.fn(), laneMailboxes: vi.fn(), mailboxAllowed: vi.fn(), providerGate: { enabled: vi.fn() } }));
vi.mock("@nichols/connectors/write", () => ({
  GRAPH_MAIL_WRITE_FEATURE: "graph_mail_write", emailWriteGate: {}, googleEmailReconciler: {}, googleEmailWriter: { actionTypes: [] }, microsoftEmailReconciler: {}, microsoftEmailWriter: { actionTypes: [], sentCopyMayLag: true }, loadEmailWriteConnection: vi.fn(), loadQuickbooksWriteConnection: vi.fn(), quickbooksDisconnectVerifier: {}, quickbooksWriter: {},
  loadTeamsWriteConnection: vi.fn(), teamsMessageReconciler: { findWrite: vi.fn(), verifyWrite: vi.fn() }, teamsMessageWriter: { executeWrite: vi.fn() },
  loadMondayWriteConnection: vi.fn(), mondayReconciler: { findWrite: vi.fn(), verifyWrite: vi.fn(), settleWrite: vi.fn() }, mondayWriter: { executeWrite: vi.fn(), verifyWrite: vi.fn() },
  MONDAY_WRITE_FAILURES: {}, mondayFailureCodeOf: () => null, mondayLookupWindow: () => ({}),
}));
vi.mock("@nichols/connectors/monday-reader", () => ({ findMondayConnection: vi.fn(), mondayCallStore: { add: vi.fn() }, mondayReads: {}, mondayWriteGuard: { board: vi.fn() } }));
vi.mock("@nichols/core/lane-router", () => {
  const rows = (table: string) => (table === "lane_policies" ? m.policy : table === "lane_config_current" ? { config: m.config } : null);
  return {
    getAudit: () => ({ log: vi.fn() }),
    getLaneJobClient: async () => ({
      schema: () => ({
        from: (table: string) => ({
          select: () => ({
            eq: (col: string, v: string) => {
              m.seen.push(`${table}:${col}=${v}`);
              const q = {
                maybeSingle: async () => ({ data: rows(table), error: m.error ? { code: "x" } : null }),
                eq: (c2: string, v2: string) => {
                  m.seen.push(`${table}:${c2}=${v2}`);
                  return { in: () => ({ limit: async () => ({ data: m.conns, error: m.error ? { code: "x" } : null }) }) };
                },
              };
              return q;
            },
          }),
        }),
      }),
    }),
  };
});
const { mondayEditingFacts } = await import("./wire");

const open: MondayEditingFacts = { approvalsLive: true, writeActionsAllowed: ["monday", "email_send"], storeOutboundDrafts: true, connected: true, stepUpMaxAgeS: 300 };

describe("mondayEditingGate: the database's order", () => {
  it("all gates open: null", () => expect(mondayEditingGate(open, true)).toBeNull());
  it("not an owner comes first, whatever else is off", () => {
    expect(mondayEditingGate({ ...open, approvalsLive: false, connected: false }, false)).toBe("not_owner");
  });
  it("each gate off gives its own reason, in the order not_live, policy, drafts, not_connected", () => {
    expect(mondayEditingGate({ ...open, approvalsLive: false, writeActionsAllowed: [], storeOutboundDrafts: false, connected: false }, true)).toBe("not_live");
    expect(mondayEditingGate({ ...open, writeActionsAllowed: ["email_send"], storeOutboundDrafts: false, connected: false }, true)).toBe("policy");
    expect(mondayEditingGate({ ...open, storeOutboundDrafts: false, connected: false }, true)).toBe("drafts");
    expect(mondayEditingGate({ ...open, connected: false }, true)).toBe("not_connected");
    expect(MONDAY_EDITING_GATES).toEqual(["not_owner", "not_live", "policy", "drafts", "not_connected"]);
  });
});

describe("mondayStepUpFromConfig: act.approve's rule (1 to 5 digits, 300..43,200, else 300)", () => {
  it.each([
    [undefined, 300],
    [10, 300],
    [300, 300],
    [3600, 3600],
    [43200, 43200],
    [43201, 43200],
    [99999, 43200],
    [100000, 300],
    [-5, 300],
    ["7200", 7200],
    ["abc", 300],
    [3600.5, 300],
    [null, 300],
  ])("%s -> %s", (v, out) => expect(mondayStepUpFromConfig(v)).toBe(out));
});

describe("mondayEditingFacts", () => {
  beforeEach(() => {
    m.policy = { write_actions_allowed: ["monday"], store_outbound_drafts: true };
    m.config = { approvals: { approvals_live: true, monday_step_up_max_age_s: 3600 }, monday: { enabled: true } };
    m.conns = [{ id: "c1" }];
    m.error = false;
    m.seen = [];
  });
  it("reads the company's own rows (by lane id) and nothing else", async () => {
    expect(await mondayEditingFacts("PKG" as never)).toEqual({ approvalsLive: true, writeActionsAllowed: ["monday"], storeOutboundDrafts: true, connected: true, stepUpMaxAgeS: 3600 });
    expect(m.seen.every((s) => s.endsWith("=PKG") || s.endsWith("=monday"))).toBe(true);
    expect(m.seen).toContain("connections:provider=monday");
  });
  it("only the JSON boolean true counts: a string 'true' is off", async () => {
    m.config = { approvals: { approvals_live: "true" }, monday: { enabled: "true" } };
    m.policy = { write_actions_allowed: ["monday"], store_outbound_drafts: "true" };
    expect(await mondayEditingFacts("PKG" as never)).toMatchObject({ approvalsLive: false, storeOutboundDrafts: false, connected: false, stepUpMaxAgeS: 300 });
  });
  it("no usable connection: not connected", async () => {
    m.conns = [];
    expect((await mondayEditingFacts("PKG" as never)).connected).toBe(false);
  });
  it("an unreadable row throws (the caller fails closed)", async () => {
    m.error = true;
    await expect(mondayEditingFacts("PKG" as never)).rejects.toThrow("monday editing facts unavailable");
  });
});
