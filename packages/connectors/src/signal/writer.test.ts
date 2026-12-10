// T-170 (security suite): Signal sending (T-397), rule 5, 6 and 9 proof.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
// The Signal writer and its reconciler read side (docs/specs/signal.md 10.4, 6.4) against the fake bridge: every row of the table, ONE `/v1/send` per action carrying the action id, never a resend after an
// unknown outcome, the checks before any request, the fixed codes, and "no text anywhere". Synthetic data only (CLAUDE.md rule 10).
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { isConnectorError } from "../contract/errors";
import type { LaneBoundConnection } from "../contract/lane-bound";
import { computePayloadSha256 } from "../contract/writer";
import { useMockServer } from "../testing/msw";
import { createFakeBridge, FAKE_LINKED_ACI } from "./fake-bridge";
import { createSignalHarness, PERSON_A, PERSON_B, signalConfig, type SignalHarness } from "./test-harness";
import { SIGNAL_ACTION_TYPE, SIGNAL_PAYLOAD_VERSION, isSignalFailureCode, SIGNAL_SEND_FAILURES } from "./write-pure";
import type { SignalApprovedAction } from "./writer";

const NOW = Date.UTC(2026, 11, 9, 15, 0, 0);
let bridgeNow = NOW;
const bridge = createFakeBridge({ now: () => bridgeNow });
useMockServer(...bridge.handlers);
const CANARY = "CANARY-signal-text-4417";
const CONV = "11111111-2222-4333-8444-555555555555";
const GROUP_ID = "Z3JvdXAtZXhhbXBsZQ==";
const SEND_ON = { features: ["read", "send"] as ("read" | "send")[] };

let h: SignalHarness;
let conn: LaneBoundConnection<"signal">;
beforeEach(() => {
  bridgeNow = NOW;
  bridge.reset();
  h = createSignalHarness({ bridge, now: () => NOW, lanes: { AA: signalConfig(SEND_ON), BB: signalConfig({ ...SEND_ON, bridge: { id: "bridge-2", url: "https://bridge.example.test" } }) } });
  h.storeSecrets("AA");
  conn = h.seed("AA", PERSON_A, { features: { signal_read: true, signal_send: true } });
});

/** An approved action as the executor builds it, with the database's claim, hash and recipient in place. */
function approved(over: { text?: string; id?: string; lane?: string; approvedBy?: string; recipient?: "direct" | "group" | null; open?: boolean; payload?: Record<string, unknown>; target?: Record<string, unknown>; type?: string; connection?: LaneBoundConnection<"signal"> } = {}): SignalApprovedAction {
  const id = over.id ?? randomUUID();
  const c = over.connection ?? conn;
  const base = {
    id,
    lane_id: (over.lane ?? "AA") as never,
    connection_id: c.id,
    action_type: over.type ?? SIGNAL_ACTION_TYPE,
    target: over.target ?? { client_request_id: randomUUID(), conversation_id: CONV },
    payload: over.payload ?? { text: over.text ?? `Hello ${CANARY}` },
    payload_schema_version: SIGNAL_PAYLOAD_VERSION,
    approved_by: over.approvedBy ?? PERSON_A,
  };
  const a = { ...base, payload_sha256: computePayloadSha256(base as never) } as unknown as SignalApprovedAction;
  if (over.recipient !== null) h.recipients.set(id, over.recipient === "group" ? { kind: "group", peerRef: GROUP_ID, title: "Example Group" } : { kind: "direct", peerRef: FAKE_LINKED_ACI, title: "Pat Example" });
  if (over.open !== false) h.openClaims.set(id, { hash: a.payload_sha256, approvedBy: a.approved_by });
  return a;
}
const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(isConnectorError(e)).toBe(true);
    return (e as { info: { kind: string; message: string } }).info;
  }
  throw new Error("expected a failure");
};
const sendCalls = () => bridge.calls.filter((c) => c.path === "/v1/send");

describe("one /v1/send per action, with the action id", () => {
  it("sends once, names the action id, the conversation's recipient and the text, and returns the relay's timestamp", async () => {
    const a = approved();
    const r = await h.writer.executeWrite("AA", conn, a);
    expect(r).toEqual({ kind: "sent", timestamp: "1800000001000", alreadyApplied: false });
    expect(sendCalls()).toHaveLength(1);
    expect(bridge.sends).toHaveLength(1);
    expect(bridge.sends[0]).toEqual({ connection_id: conn.id, action_id: a.id, to: { kind: "direct", aci: FAKE_LINKED_ACI }, text: `Hello ${CANARY}` });
  });
  it("a group conversation goes to its group id", async () => {
    const a = approved({ recipient: "group" });
    expect((await h.writer.executeWrite("AA", conn, a)).kind).toBe("sent");
    expect(bridge.sends[0]!.to).toEqual({ kind: "group", group_id: GROUP_ID });
  });
  it("the request is signed with the company's secret and names the company", async () => {
    await h.writer.executeWrite("AA", conn, approved());
    expect(sendCalls().map((c) => [c.lane, c.ok, c.connectionId])).toEqual([["AA", true, conn.id]]);
  });
  it("after a Replace the previous secret is tried once when the relay refuses the signature, and still one send", async () => {
    h.storeSecrets("AA", { bridgeAccepts: "previous" });
    const r = await h.writer.executeWrite("AA", conn, approved());
    expect(r.kind).toBe("sent");
    expect(sendCalls().map((c) => c.ok)).toEqual([false, true]);
    expect(bridge.sends).toHaveLength(1);
  });
  it("the same action again is answered from the relay's record (already_sent) and nothing is sent twice", async () => {
    const a = approved();
    const first = await h.writer.executeWrite("AA", conn, a);
    const second = await h.writer.executeWrite("AA", conn, a);
    expect(first).toMatchObject({ kind: "sent", alreadyApplied: false });
    expect(second).toEqual({ kind: "sent", timestamp: (first as { timestamp: string }).timestamp, alreadyApplied: true });
    expect(bridge.sends).toHaveLength(1);
  });
});

describe("each row of the table in spec 10.4", () => {
  const run = async (results: ("SUCCESS" | "NETWORK_FAILURE" | "UNREGISTERED_FAILURE" | "IDENTITY_FAILURE" | "RATE_LIMIT_FAILURE" | "INVALID_PRE_KEY_FAILURE")[], recipient: "direct" | "group" = "direct") => {
    bridge.switches.sendResults = results;
    return h.writer.executeWrite("AA", conn, approved({ recipient }));
  };
  it("a group with all SUCCESS is sent", async () => expect((await run(["SUCCESS", "SUCCESS", "SUCCESS"], "group")).kind).toBe("sent"));
  it("a group with some SUCCESS and some failures is partial (the text reached the conversation)", async () => {
    expect(await run(["SUCCESS", "UNREGISTERED_FAILURE", "NETWORK_FAILURE"], "group")).toEqual({ kind: "partial", timestamp: "1800000001000", alreadyApplied: false });
  });
  it.each(["UNREGISTERED_FAILURE", "IDENTITY_FAILURE", "INVALID_PRE_KEY_FAILURE"] as const)("a direct message whose result is %s is recipient_failed", async (t) => {
    expect(await run([t])).toEqual({ kind: "not_sent", code: "recipient_failed" });
  });
  it("a direct message with NETWORK_FAILURE is not_delivered", async () => expect(await run(["NETWORK_FAILURE"])).toEqual({ kind: "not_sent", code: "not_delivered" }));
  it("a direct message with RATE_LIMIT_FAILURE is rate_limited", async () => expect(await run(["RATE_LIMIT_FAILURE"])).toEqual({ kind: "not_sent", code: "rate_limited" }));
  it("a group where nobody got it is not sent, with the recipient code first", async () => expect(await run(["NETWORK_FAILURE", "IDENTITY_FAILURE"], "group")).toEqual({ kind: "not_sent", code: "recipient_failed" }));
  it("an answer with no result at all cannot be read as sent or not sent: unknown", async () => expect(await run([])).toEqual({ kind: "unknown" }));
  it.each([
    ["rate_limited", "rate_limited"],
    ["unlinked", "unlinked"],
    ["bad_recipient", "bad_recipient"],
    ["too_long", "too_long"],
    ["unavailable", "bridge_unavailable"],
  ] as const)("the relay refuses with %s: not sent, %s", async (refusal, code) => {
    bridge.switches.sendRefusal = refusal;
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "not_sent", code });
    expect(bridge.sends).toHaveLength(0);
  });
  it("the relay's gates before the send: a connection of another company is refused (wrong company), nothing is sent", async () => {
    bridge.connections.set(conn.id, "BB");
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "not_sent", code: "bridge_refused" });
    expect(bridge.sends).toHaveLength(0);
  });
  it("the relay's gates before the send: a request too old (clock) is refused, nothing is sent", async () => {
    bridgeNow = NOW + 3_600_000;
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "not_sent", code: "bridge_refused" });
    expect(bridge.sends).toHaveLength(0);
  });
  it("a secret the bridge does not know is refused, nothing is sent", async () => {
    h.storeSecrets("AA", { bridgeAccepts: "none" });
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "not_sent", code: "bridge_refused" });
  });
  it("the relay's own rate limit (HTTP 429) is rate_limited, nothing was done", async () => {
    bridge.switches.rateLimited = true;
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "not_sent", code: "rate_limited" });
  });
  it("no secrets stored for the company: not sent (nothing could be signed)", async () => {
    h.secrets.delete("AA");
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "not_sent", code: "connection_unavailable" });
    expect(bridge.calls).toHaveLength(0);
  });
  it("a relay that cannot be reached is an unknown outcome (the request may have left)", async () => {
    bridge.switches.unreachable = true;
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "unknown" });
  });
  it("a timeout is unknown", async () => {
    bridge.switches.sendBehavior = "timeout";
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "unknown" });
  });
  it("a 5xx is unknown", async () => {
    bridge.switches.sendBehavior = "server_error";
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "unknown" });
  });
  it("an answer that is not the contract is unknown", async () => {
    bridge.switches.sendBehavior = "bad_answer";
    expect(await h.writer.executeWrite("AA", conn, approved())).toEqual({ kind: "unknown" });
  });
  it("a 409 busy (the relay's first attempt for this action ended unknown) is unknown and nothing is sent", async () => {
    const a = approved();
    bridge.switches.sendBehavior = "server_error";
    expect(await h.writer.executeWrite("AA", conn, a)).toEqual({ kind: "unknown" });
    bridge.switches.sendBehavior = "normal";
    expect(await h.writer.executeWrite("AA", conn, a)).toEqual({ kind: "unknown" });
    expect(bridge.sends).toHaveLength(1); // only the first reached the relay's "send"
  });
  it("every code the writer can return is one of the fixed failure codes with a sentence", async () => {
    for (const code of ["recipient_failed", "not_delivered", "rate_limited", "partial", "unlinked", "bad_recipient", "too_long", "bridge_unavailable", "bridge_refused", "connection_unavailable", "not_sent", "outcome_unknown"]) {
      expect(isSignalFailureCode(code), code).toBe(true);
      expect(SIGNAL_SEND_FAILURES[code as keyof typeof SIGNAL_SEND_FAILURES].length).toBeGreaterThan(10);
    }
  });
});

describe("never a resend: recovery only looks", () => {
  it("after a timeout the reconciler asks /v1/sent/lookup (unknown), never /v1/send", async () => {
    const a = approved();
    bridge.switches.sendBehavior = "timeout";
    await h.writer.executeWrite("AA", conn, a);
    bridge.calls.length = 0;
    expect(await h.reconciler.lookup("AA", conn, a)).toEqual({ kind: "unknown" });
    expect(bridge.calls.map((c) => c.path)).toEqual(["/v1/sent/lookup"]);
  });
  it("a record that says sent is read as the rows above (sent, partial, not delivered)", async () => {
    const a = approved();
    bridge.sendRecords.set(a.id, { state: "sent", timestamp: 1_800_000_009_000, results: ["SUCCESS"] });
    expect(await h.reconciler.lookup("AA", conn, a)).toEqual({ kind: "sent", timestamp: "1800000009000", alreadyApplied: true });
    const b = approved();
    bridge.sendRecords.set(b.id, { state: "sent", timestamp: 1_800_000_010_000, results: ["SUCCESS", "NETWORK_FAILURE"] });
    expect(await h.reconciler.lookup("AA", conn, b)).toEqual({ kind: "partial", timestamp: "1800000010000", alreadyApplied: true });
    const c = approved();
    bridge.sendRecords.set(c.id, { state: "sent", timestamp: 1_800_000_011_000, results: ["UNREGISTERED_FAILURE"] });
    expect(await h.reconciler.lookup("AA", conn, c)).toEqual({ kind: "not_sent", code: "recipient_failed" });
    expect(bridge.sends).toHaveLength(0);
  });
  it("no record at all is `none` (nothing was ever sent for this action id)", async () => {
    expect(await h.reconciler.lookup("AA", conn, approved())).toEqual({ kind: "none" });
  });
  it("a relay that cannot be reached throws (the sweep leaves the action for its next run)", async () => {
    bridge.switches.unreachable = true;
    const info = await failure(h.reconciler.lookup("AA", conn, approved()));
    expect(["transient", "timeout"]).toContain(info.kind);
  });
  it("the reconciler holds a lookup and nothing else: no executeWrite, no send", () => {
    expect(Object.keys(h.reconciler)).toEqual(["lookup"]);
    expect(Object.isFrozen(h.reconciler)).toBe(true);
    expect(Object.keys(h.writer).sort()).toEqual(["actionTypes", "executeWrite", "provider"]);
  });
  it("a lookup of another person's connection or action is refused before any request", async () => {
    const a = approved({ approvedBy: PERSON_B });
    const info = await failure(h.reconciler.lookup("AA", conn, a));
    expect(info.kind).toBe("not_found");
    expect(bridge.calls).toHaveLength(0);
  });
});

describe("everything is checked before any request leaves (nothing is read, nothing is sent)", () => {
  const untouched = () => {
    expect(bridge.calls).toHaveLength(0);
    expect(h.counters.vaultReads).toBe(0);
  };
  it("a hash that is not the approved content", async () => {
    const a = approved();
    const info = await failure(h.writer.executeWrite("AA", conn, { ...a, payload_sha256: "0".repeat(64) }));
    expect(info.kind).toBe("invalid_input");
    untouched();
  });
  it("a text changed after the hash was made", async () => {
    const a = approved();
    const info = await failure(h.writer.executeWrite("AA", conn, { ...a, payload: { text: "Changed" } }));
    expect(info.kind).toBe("invalid_input");
    untouched();
  });
  it("a payload with an extra key (a second recipient, an attachment) is refused even with a matching hash", async () => {
    for (const extra of [{ to: "somebody" }, { attachments: ["x"] }, { quote: "q" }, { mentions: [1] }]) {
      const a = approved({ payload: { text: "hi", ...extra } });
      expect((await failure(h.writer.executeWrite("AA", conn, a))).kind).toBe("invalid_input");
    }
    expect(bridge.calls).toHaveLength(0);
  });
  it("a target with an extra key or a recipient is refused", async () => {
    const a = approved({ target: { client_request_id: randomUUID(), conversation_id: CONV, recipient: "x" } });
    expect((await failure(h.writer.executeWrite("AA", conn, a))).kind).toBe("invalid_input");
    untouched();
  });
  it("a text with a carriage return or one that is not trimmed is refused", async () => {
    for (const text of ["a\r\nb", " padded", "x".repeat(2001), "a\u0007b"]) expect((await failure(h.writer.executeWrite("AA", conn, approved({ text })))).kind).toBe("invalid_input");
    untouched();
  });
  it("another type", async () => {
    expect((await failure(h.writer.executeWrite("AA", conn, approved({ type: "monday.comment.create" })))).kind).toBe("unsupported_op");
    untouched();
  });
  it("an action of another company", async () => {
    expect((await failure(h.writer.executeWrite("AA", conn, approved({ lane: "BB" })))).kind).toBe("lane_mismatch");
    untouched();
  });
  it("a connection of another company (the lane brand)", async () => {
    h.storeSecrets("BB");
    const other = h.seed("BB", PERSON_A, { features: { signal_read: true, signal_send: true } });
    const a = approved({ connection: other });
    expect(["lane_mismatch", "forbidden"]).toContain((await failure(h.writer.executeWrite("AA", other, a))).kind);
    expect(bridge.sends).toHaveLength(0);
  });
  it("an approver who does not own the connection", async () => {
    const info = await failure(h.writer.executeWrite("AA", conn, approved({ approvedBy: PERSON_B })));
    expect(info.kind).toBe("not_found");
    untouched();
  });
  it("the connection's own send feature off", async () => {
    const off = h.seed("AA", PERSON_A, { features: { signal_read: true, signal_send: false } });
    expect((await failure(h.writer.executeWrite("AA", off, approved({ connection: off })))).kind).toBe("forbidden");
    untouched();
  });
  it("the company's send feature off", async () => {
    h.settings.set("AA", signalConfig({ features: ["read"] }));
    expect((await failure(h.writer.executeWrite("AA", conn, approved()))).kind).toBe("forbidden");
    untouched();
  });
  it("a paused company (signal.enabled false)", async () => {
    h.settings.set("AA", signalConfig({ ...SEND_ON, enabled: false }));
    expect((await failure(h.writer.executeWrite("AA", conn, approved()))).kind).toBe("connection_unavailable");
    untouched();
  });
  it("a disconnected or reconnect-required connection", async () => {
    h.rows.get(conn.id)!.status = "reconnect_required";
    expect((await failure(h.writer.executeWrite("AA", conn, approved()))).kind).toBe("reconnect_required");
    h.rows.get(conn.id)!.status = "disconnected";
    expect((await failure(h.writer.executeWrite("AA", conn, approved()))).kind).toBe("connection_unavailable");
    untouched();
  });
  it("an action without an open execution claim (a second caller, another hash)", async () => {
    const a = approved({ open: false });
    expect((await failure(h.writer.executeWrite("AA", conn, a))).kind).toBe("forbidden");
    expect(bridge.calls).toHaveLength(0);
  });
  it("no recipient (the conversation is gone or not this connection's)", async () => {
    const a = approved({ recipient: null });
    expect((await failure(h.writer.executeWrite("AA", conn, a))).kind).toBe("not_found");
    expect(bridge.calls).toHaveLength(0);
  });
  it("a recipient the relay's schema does not accept (not an account id) is refused before the request", async () => {
    const a = approved();
    h.recipients.set(a.id, { kind: "direct", peerRef: "+15550100", title: "x" });
    expect((await failure(h.writer.executeWrite("AA", conn, a))).kind).toBe("invalid_input");
    expect(bridge.calls).toHaveLength(0);
  });
});

describe("rule 6: the text is never logged, put in an error or returned", () => {
  it("not in the logs, the results or the errors of any outcome", async () => {
    const seen: string[] = [];
    for (const behavior of ["normal", "timeout", "server_error", "bad_answer", "unavailable"] as const) {
      bridge.reset();
      h.storeSecrets("AA");
      bridge.switches.sendBehavior = behavior;
      const a = approved();
      seen.push(JSON.stringify(await h.writer.executeWrite("AA", conn, a)));
    }
    for (const t of ["a\r\nb", `bad ${CANARY}\u0007`]) {
      try {
        await h.writer.executeWrite("AA", conn, approved({ text: t }));
      } catch (e) {
        seen.push(JSON.stringify((e as { info: unknown }).info));
      }
    }
    expect(seen.join("\n")).not.toContain(CANARY);
    expect(JSON.stringify(h.logs)).not.toContain(CANARY);
    expect(JSON.stringify(h.logs)).not.toContain(FAKE_LINKED_ACI);
  });
});
