// T-398: which gate replaces the composer (docs/specs/signal.md 10.3, 10.5): every gate, their order and the one ready case, over plain data.
import { describe, expect, it, vi } from "vitest";
import { bridgeTooOld, signalSendViewOf, signalSendViewsWith, type SignalSendInput } from "./signal-send-gates";
import type { OwnConnection, SignalSendInputs } from "./signal-texts";

const NOW = Date.parse("2026-12-09T15:00:00Z");
const conn = (over: Partial<OwnConnection> = {}): OwnConnection => ({ id: "c1", status: "active", linkedAt: null, sendGranted: true, ...over });
const inputs = (over: Partial<SignalSendInputs> = {}): SignalSendInputs => ({
  connections: [conn()],
  laneSendFeature: true,
  keepsText: true,
  bridge: { reachable: true, checkedAt: null, programReleasedOn: "2026-12-01", droppedTotal: 0 },
  ...over,
});
const ok = { writeActionsAllowed: ["signal_send"], approvalsLive: true, storeOutboundDrafts: true };
const base = (over: Partial<SignalSendInput> = {}): SignalSendInput => ({ inputs: inputs(), connection: conn(), facts: ok, stepUpFresh: true, nowMs: NOW, ...over });

describe("signalSendViewOf", () => {
  it("is ready when every gate is open", () => expect(signalSendViewOf(base())).toEqual({ kind: "ready" }));
  it("draws nothing for a connection that is not the person's own, or that is pending or disconnected", () => {
    expect(signalSendViewOf(base({ connection: undefined }))).toEqual({ kind: "none" });
    expect(signalSendViewOf(base({ connection: conn({ status: "other" }) }))).toEqual({ kind: "none" });
  });
  it.each([
    ["unlinked from the phone", base({ connection: conn({ status: "reconnect_required" }) }), "unlinked"],
    ["facts that cannot be read", base({ facts: null }), "unavailable"],
    ["the company's send feature off", base({ inputs: inputs({ laneSendFeature: false }) }), "not_on"],
    ["the connection's grant off", base({ connection: conn({ sendGranted: false }) }), "not_on"],
    ["the policy class off (not_live and policy)", base({ facts: { ...ok, writeActionsAllowed: [] } }), "not_on"],
    ["approvals_live off", base({ facts: { ...ok, approvalsLive: false } }), "not_on"],
    ["outbound drafts off", base({ facts: { ...ok, storeOutboundDrafts: false } }), "not_kept"],
    ["outbound drafts unknown", base({ facts: { writeActionsAllowed: ["signal_send"], approvalsLive: true } }), "not_kept"],
    ["messenger text not kept", base({ inputs: inputs({ keepsText: false }) }), "not_kept"],
    ["the bridge cannot be reached", base({ inputs: inputs({ bridge: { reachable: false, checkedAt: null, programReleasedOn: "2026-12-01", droppedTotal: 0 } }) }), "unreachable"],
    ["the bridge is over 90 days old", base({ inputs: inputs({ bridge: { reachable: true, checkedAt: null, programReleasedOn: "2026-08-01", droppedTotal: 0 } }) }), "too_old"],
    ["the connection needs attention", base({ connection: conn({ status: "degraded" }) }), "attention"],
    ["the authenticator code is stale", base({ stepUpFresh: false }), "step_up"],
  ] as const)("%s -> %s", (_n, input, reason) => {
    expect(signalSendViewOf(input)).toEqual({ kind: "off", reason });
  });
  it("no stored bridge reading yet is not a gate", () => expect(signalSendViewOf(base({ inputs: inputs({ bridge: null }) }))).toEqual({ kind: "ready" }));
  it("the order: unlinked, not on, not kept, the bridge, attention, the code (the code is last: it is the one gate the person can lift)", () => {
    const everything = base({
      connection: conn({ status: "degraded", sendGranted: false }),
      inputs: inputs({ keepsText: false, bridge: { reachable: false, checkedAt: null, programReleasedOn: "2026-01-01", droppedTotal: 0 } }),
      facts: { writeActionsAllowed: [], approvalsLive: false, storeOutboundDrafts: false },
      stepUpFresh: false,
    });
    expect(signalSendViewOf(everything)).toEqual({ kind: "off", reason: "not_on" });
    expect(signalSendViewOf({ ...everything, connection: conn({ status: "reconnect_required" }) })).toEqual({ kind: "off", reason: "unlinked" });
    expect(signalSendViewOf({ ...everything, connection: conn({ status: "degraded" }), facts: ok })).toEqual({ kind: "off", reason: "not_kept" });
    expect(signalSendViewOf({ ...everything, connection: conn({ status: "degraded" }), facts: ok, inputs: inputs({ bridge: everything.inputs.bridge }) })).toEqual({ kind: "off", reason: "unreachable" });
    expect(signalSendViewOf({ ...everything, connection: conn({ status: "degraded" }), facts: ok, inputs: inputs() })).toEqual({ kind: "off", reason: "attention" });
  });
  it("bridgeTooOld: 90 days is not too old, 91 is", () => {
    expect(bridgeTooOld("2026-09-10", NOW)).toBe(false);
    expect(bridgeTooOld("2026-09-09", NOW)).toBe(true);
    expect(bridgeTooOld(null, NOW)).toBe(false);
    expect(bridgeTooOld("not a date", NOW)).toBe(false);
  });
});

describe("signalSendViewsWith: one view per own connection", () => {
  const two = inputs({ connections: [conn({ id: "c1" }), conn({ id: "c2", sendGranted: false })] });
  it("reads the facts of each connection and asks for the code once, only when every other gate is open", async () => {
    const readFacts = vi.fn(async () => ok);
    const stepUpFresh = vi.fn(async () => true);
    const v = await signalSendViewsWith({ readFacts, stepUpFresh, now: () => NOW }, "AA", two);
    expect(v).toEqual({ c1: { kind: "ready" }, c2: { kind: "off", reason: "not_on" } });
    expect(readFacts.mock.calls.map((c) => c as unknown[])).toEqual([["AA", "c1"], ["AA", "c2"]]);
    expect(stepUpFresh).toHaveBeenCalledTimes(1);
    const off = vi.fn(async () => ({ ...ok, approvalsLive: false }));
    const none = vi.fn(async () => true);
    await signalSendViewsWith({ readFacts: off, stepUpFresh: none, now: () => NOW }, "AA", two);
    expect(none).not.toHaveBeenCalled();
  });
  it("a stale code is the one gate that says 'step_up'; a code check that fails is stale", async () => {
    expect(await signalSendViewsWith({ readFacts: async () => ok, stepUpFresh: async () => false, now: () => NOW }, "AA", inputs())).toEqual({ c1: { kind: "off", reason: "step_up" } });
    expect(await signalSendViewsWith({ readFacts: async () => ok, stepUpFresh: async () => Promise.reject(new Error("x")), now: () => NOW }, "AA", inputs())).toEqual({ c1: { kind: "off", reason: "step_up" } });
  });
  it("facts that cannot be read make THAT connection 'unavailable' and never throw into the page", async () => {
    const readFacts = vi.fn(async (_l: string, id: string) => {
      if (id === "c2") throw new Error("down");
      return ok;
    });
    const v = await signalSendViewsWith({ readFacts, stepUpFresh: async () => true, now: () => NOW }, "AA", inputs({ connections: [conn({ id: "c1" }), conn({ id: "c2" })] }));
    expect(v).toEqual({ c1: { kind: "ready" }, c2: { kind: "off", reason: "unavailable" } });
  });
});
