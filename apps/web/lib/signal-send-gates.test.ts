// T-398: which gate replaces the composer (docs/specs/signal.md 10.3, 10.5): every gate, their order and the one ready case, over plain data.
import { describe, expect, it } from "vitest";
import { bridgeTooOld, signalSendViewOf, type SignalSendInput } from "./signal-send-gates";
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
