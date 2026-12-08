// T-170 (security suite). editingOf (T-382): the per-person flags the Tasks page draws editors from. Gates in the database's order, then the step-up window; a future time never counts. Synthetic facts only.
import { describe, expect, it } from "vitest";
import type { MondayEditingFacts } from "@nichols/approvals/server";
import { editingOf, editingOff, EDITING_UNREADABLE } from "./tasks-editing";

const OK: MondayEditingFacts = { approvalsLive: true, writeActionsAllowed: ["monday"], storeOutboundDrafts: true, connected: true, stepUpMaxAgeS: 600 };
const NOW = 1_800_000_000_000;
const S = NOW / 1000;

describe("editingOf: the gates, in order", () => {
  it("not an owner is 'not_owner' before anything else", () => {
    const e = editingOf({ ...OK, approvalsLive: false, connected: false }, false, S, NOW);
    expect(e).toEqual({ allowed: false, reason: "not_owner", unlocked: false, unlockedUntil: null });
  });
  it("then not live, policy, drafts, not connected", () => {
    expect(editingOf({ ...OK, approvalsLive: false, writeActionsAllowed: [], storeOutboundDrafts: false, connected: false }, true, S, NOW).reason).toBe("not_live");
    expect(editingOf({ ...OK, writeActionsAllowed: ["teams"], storeOutboundDrafts: false, connected: false }, true, S, NOW).reason).toBe("policy");
    expect(editingOf({ ...OK, storeOutboundDrafts: false, connected: false }, true, S, NOW).reason).toBe("drafts");
    expect(editingOf({ ...OK, connected: false }, true, S, NOW).reason).toBe("not_connected");
  });
  it("a gate that refuses never reports unlocked, however fresh the step-up", () => {
    const e = editingOf({ ...OK, connected: false }, true, S, NOW);
    expect(e.unlocked).toBe(false);
    expect(e.unlockedUntil).toBeNull();
  });
});

describe("editingOf: the step-up window", () => {
  it("fresh: unlocked until the step-up time plus the window", () => {
    const e = editingOf(OK, true, S - 100, NOW);
    expect(e).toEqual({ allowed: true, reason: null, unlocked: true, unlockedUntil: new Date((S - 100 + 600) * 1000).toISOString() });
  });
  it("exactly at the edge is still unlocked; one second later is locked", () => {
    expect(editingOf(OK, true, S - 600, NOW).unlocked).toBe(true);
    const late = editingOf(OK, true, S - 601, NOW);
    expect(late).toEqual({ allowed: true, reason: null, unlocked: false, unlockedUntil: null });
  });
  it("no step-up, or a time that is not a number: locked", () => {
    expect(editingOf(OK, true, null, NOW).unlocked).toBe(false);
    expect(editingOf(OK, true, Number.NaN, NOW).unlocked).toBe(false);
  });
  it("a time more than 30 s in the future does not count; up to 30 s of skew does", () => {
    expect(editingOf(OK, true, S + 31, NOW).unlocked).toBe(false);
    expect(editingOf(OK, true, S + 30, NOW).unlocked).toBe(true);
  });
  it("the window is the company's own number", () => {
    expect(editingOf({ ...OK, stepUpMaxAgeS: 300 }, true, S - 301, NOW).unlocked).toBe(false);
    expect(editingOf({ ...OK, stepUpMaxAgeS: 43_200 }, true, S - 43_200, NOW).unlocked).toBe(true);
  });
});

describe("the fixed values", () => {
  it("editingOff and EDITING_UNREADABLE are off with a reason, never unlocked", () => {
    expect(editingOff(false)).toEqual({ allowed: false, reason: "not_owner", unlocked: false, unlockedUntil: null });
    expect(editingOff(true).reason).toBe("not_live");
    expect(EDITING_UNREADABLE).toEqual({ allowed: false, reason: "unavailable", unlocked: false, unlockedUntil: null });
  });
});
