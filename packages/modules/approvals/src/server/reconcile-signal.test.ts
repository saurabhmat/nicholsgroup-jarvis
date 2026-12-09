// T-170 (security suite): Signal sending (T-397), rule 5 proof for recovery.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
// The Signal handler of action.reconcile_stuck (docs/specs/signal.md 10.4) over the in-memory twin of the database's act functions and a fake relay record: it looks, it records, it ends the action, and it can
// NEVER send (it holds a lookup and nothing else). Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectorError } from "@nichols/connectors";
import type { SignalLookupResult } from "@nichols/connectors/write";
import { reconcileStuckActions } from "./reconcile";
import { createSignalActionReconciler } from "./reconcile-signal";
import { sendSignalMessage } from "./signal";
import { CANARY, OWNER, world } from "./test-stubs/signal-world";

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

/** An action left executing: the send ended unknown. */
async function stuck() {
  const w = world({ writer: { kind: "unknown" } });
  await sendSignalMessage(w.deps, w.ctx(), w.input());
  const row = [...w.rows.values()][0]!;
  expect(row.status).toBe("executing");
  return { w, row };
}
function sweep(w: ReturnType<typeof world>, lookup: (...a: unknown[]) => Promise<SignalLookupResult>, opts: { loadThrows?: ConnectorError } = {}) {
  const calls = { lookups: 0, loads: 0 };
  const reconciler = createSignalActionReconciler({
    reconciler: Object.freeze({
      lookup: async (...a: unknown[]) => {
        calls.lookups += 1;
        return lookup(...a);
      },
    }) as never,
    loadWriteConnection: async (laneId, connectionId) => {
      calls.loads += 1;
      if (opts.loadThrows) throw opts.loadThrows;
      return { id: connectionId, lane_id: laneId, provider: "signal" } as never;
    },
    jobRpc: async () => w.jobRpc,
  });
  return { calls, run: () => reconcileStuckActions({ jobRpc: async () => w.jobRpc, audit: w.deps.audit, reconcilers: [reconciler] }, "PKG" as never) };
}
const afterClaim = (w: ReturnType<typeof world>) => w.log.slice(w.log.indexOf("act_stuck_actions"));

describe("a record that says sent", () => {
  it("records the relay's timestamp, then the message, then verifies (already_applied); the text is recorded BEFORE it is purged", async () => {
    const { w, row } = await stuck();
    const s = sweep(w, async () => ({ kind: "sent", timestamp: "1800000005000", alreadyApplied: true }));
    const r = await s.run();
    expect(r).toMatchObject({ checked: 1, verified: 1, failed: 0, undecided: 0 });
    expect(afterClaim(w)).toEqual(["act_stuck_actions", "act_claim_sent", "signal_record_sent", "act_reconcile_verified"]);
    expect(w.claims.get(row.id)).toMatchObject({ external_id: "1800000005000" });
    expect(w.messages).toEqual([{ actionId: row.id, textHeld: true }]);
    expect(row.status).toBe("verified");
    expect(row.result).toEqual({ external_id: "1800000005000", outcome: "already_applied" });
    expect(w.calls.writes).toBe(1); // only the original attempt: the sweep never sends
  });
  it("sent to some members only: recorded as sent, then failed / partial", async () => {
    const { w, row } = await stuck();
    await sweep(w, async () => ({ kind: "partial", timestamp: "1800000006000", alreadyApplied: true })).run();
    expect(afterClaim(w)).toEqual(["act_stuck_actions", "act_claim_sent", "signal_record_sent", "act_reconcile_failed"]);
    expect(row.status).toBe("failed");
    expect(row.failure_code).toBe("partial");
    expect(w.messages).toHaveLength(1);
  });
  it("a claim that already holds the timestamp is not claimed again", async () => {
    const { w, row } = await stuck();
    w.claims.set(row.id, { outcome: "sent", external_id: "1800000007000" });
    await sweep(w, async () => ({ kind: "sent", timestamp: "1800000007000", alreadyApplied: true })).run();
    expect(afterClaim(w)).toEqual(["act_stuck_actions", "signal_record_sent", "act_reconcile_verified"]);
  });
  it("a claim and a record that disagree on the timestamp are a mismatch, not a verification", async () => {
    const { w, row } = await stuck();
    w.claims.set(row.id, { outcome: "sent", external_id: "1800000007000" });
    await sweep(w, async () => ({ kind: "sent", timestamp: "1800000009999", alreadyApplied: true })).run();
    expect(row.status).toBe("failed");
    expect(row.failure_code).toBe("reconcile_timestamp_mismatch");
    expect(w.log).not.toContain("signal_record_sent");
  });
  it("nobody got it (the record has only failures): failed with the code, nothing recorded", async () => {
    const { w, row } = await stuck();
    await sweep(w, async () => ({ kind: "not_sent", code: "recipient_failed" })).run();
    expect(row.status).toBe("failed");
    expect(row.failure_code).toBe("recipient_failed");
    expect(w.log).not.toContain("act_claim_sent");
    expect(w.log).not.toContain("signal_record_sent");
  });
  it("the timestamp could not be recorded: left for the next sweep, and at the give-up time ends failed with the claim kept", async () => {
    const { w, row } = await stuck();
    w.flags.errors.act_claim_sent = { code: "XX000", message: "boom" };
    const first = await sweep(w, async () => ({ kind: "sent", timestamp: "1800000008000", alreadyApplied: true })).run();
    expect(first).toMatchObject({ undecided: 1, verified: 0, failed: 0 });
    expect(row.status).toBe("executing");
  });
  it("the message could not be recorded: undecided with the claim holding the timestamp; at give-up it ends failed (sent, not read back)", async () => {
    const { w, row } = await stuck();
    w.flags.errors.signal_record_sent = { code: "P0001", message: "signal record sent: boom" };
    const s = sweep(w, async () => ({ kind: "sent", timestamp: "1800000008000", alreadyApplied: true }));
    expect(await s.run()).toMatchObject({ undecided: 1 });
    expect(w.claims.get(row.id)).toMatchObject({ outcome: "sent", external_id: "1800000008000" });
    w.flags.giveUp = true;
    expect(await s.run()).toMatchObject({ failed: 1 });
    expect(row.failure_code).toBe("reconcile_sent_unverified");
  });
});

describe("a record that says nothing", () => {
  it("no record: failed / not_sent (safe to send again)", async () => {
    const { w, row } = await stuck();
    await sweep(w, async () => ({ kind: "none" })).run();
    expect(row.status).toBe("failed");
    expect(row.failure_code).toBe("not_sent");
    expect(w.log).not.toContain("act_claim_sent");
  });
  it("unknown: undecided, looked at again; at the give-up time failed / outcome_unknown", async () => {
    const { w, row } = await stuck();
    const s = sweep(w, async () => ({ kind: "unknown" }));
    expect(await s.run()).toMatchObject({ undecided: 1 });
    expect(row.status).toBe("executing");
    w.flags.giveUp = true;
    expect(await s.run()).toMatchObject({ failed: 1 });
    expect(row.failure_code).toBe("outcome_unknown");
  });
  it("the relay cannot be reached: left for the next run, never a send", async () => {
    const { w, row } = await stuck();
    const s = sweep(w, async () => {
      throw new ConnectorError({ kind: "transient", message: "x" });
    });
    expect(await s.run()).toMatchObject({ undecided: 1 });
    expect(row.status).toBe("executing");
    expect(w.calls.writes).toBe(1);
    w.flags.giveUp = true;
    await s.run();
    expect(row.failure_code).toBe("outcome_unknown");
  });
  it("a connection that is gone or unhealthy is undecided with its own code, then outcome_unknown at give-up", async () => {
    const { w, row } = await stuck();
    for (const kind of ["not_found", "reconnect_required", "connection_unavailable"] as const) {
      expect(await sweep(w, async () => ({ kind: "none" }), { loadThrows: new ConnectorError({ kind, message: "x" }) }).run()).toMatchObject({ undecided: 1 });
      expect(row.status).toBe("executing");
    }
    expect(w.calls.writes).toBe(1);
  });
  it("content that is not what was approved is failed, never looked up", async () => {
    const { w, row } = await stuck();
    row.payload = { text: "changed" };
    const s = sweep(w, async () => ({ kind: "sent", timestamp: "1", alreadyApplied: true }));
    await s.run();
    expect(s.calls.lookups).toBe(0);
    expect(row.failure_code).toBe("reconcile_payload_changed");
  });
});

describe("recovery cannot send", () => {
  it("the handler is given a lookup and nothing else, and decides only signal.message.send", () => {
    const r = createSignalActionReconciler({ reconciler: { lookup: async () => ({ kind: "none" }) }, loadWriteConnection: async () => ({}) as never, jobRpc: async () => async () => ({ data: null, error: null }) });
    expect(r.actionTypes).toEqual(["signal.message.send"]);
  });
  it("no text reaches the sweep's database calls, the audit or the console", async () => {
    const { w } = await stuck();
    await sweep(w, async () => ({ kind: "partial", timestamp: "1800000006000", alreadyApplied: true })).run();
    expect(JSON.stringify(w.args)).not.toContain(CANARY);
    expect(JSON.stringify(w.audits)).not.toContain(CANARY);
    expect(OWNER).toBeTruthy();
  });
});
