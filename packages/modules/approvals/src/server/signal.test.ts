// T-170 (security suite): Signal sending (T-397), rule 5, 6 and 9 proof.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
// The one user step of a Signal message (docs/specs/signal.md 10.3, 10.4, 10.6) over the in-memory twin of the database's act functions and a fake writer: the order of the database calls, one action and one
// send for a double click, every gate refused with its own reason (at propose, at approve and at claim), each row of the writer's table, the recording failures, and "no text anywhere". Synthetic data only.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectorError } from "@nichols/connectors";
import { SIGNAL_SEND_FAILURES } from "@nichols/connectors/signal-write-pure";
import { ApprovalsError } from "./errors";
import { rowsOf } from "./rows";
import { SIGNAL_SEND_GATES, sendSignalMessage, signalGateOf, signalOutcomeOfFailure, signalTextHash, type SignalSendOutcome } from "./signal";
import { CANARY, CONV, OTHER, OTHER_CONV, OWNER, req, world } from "./test-stubs/signal-world";

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const ORDER_SENT = ["act_propose", "act_action_state", "act_approve", "act_claim_execution", "act_claim_sent", "signal_record_sent", "act_mark_verified"];
const lastRow = (w: ReturnType<typeof world>) => [...w.rows.values()][0]!;
const send = (w: ReturnType<typeof world>, over: Record<string, unknown> = {}, who = OWNER) => sendSignalMessage(w.deps, w.ctx(who), w.input(over));

describe("the happy path", () => {
  it("proposes, approves with the hash, claims, sends once, records the timestamp and the message, then verifies, in this order", async () => {
    const w = world();
    const r = await send(w);
    expect(r).toEqual({ status: "sent", actionId: lastRow(w).id });
    expect(w.log.filter((f) => !f.startsWith("signal_connection") && !f.startsWith("signal_conversation"))).toEqual(ORDER_SENT);
    expect(w.calls.writes).toBe(1);
    expect(w.calls.actions[0]).toMatchObject({ id: lastRow(w).id, action_type: "signal.message.send", approved_by: OWNER, payload: { text: `Hello ${CANARY}` }, target: { conversation_id: CONV, client_request_id: req(1) } });
    expect(w.messages).toEqual([{ actionId: lastRow(w).id, textHeld: true }]); // the message is recorded BEFORE the terminal state purges the text
    expect(lastRow(w).status).toBe("verified");
    expect(lastRow(w).payload).toEqual({}); // purged
    expect(w.claims.get(lastRow(w).id)).toEqual({ outcome: "verified", external_id: "1800000001000" });
    expect(lastRow(w).result).toEqual({ external_id: "1800000001000", outcome: "accepted" });
  });
  it("the proposer is the signed-in person of the session object, and the action is the person's own", async () => {
    const w = world();
    await send(w);
    expect(lastRow(w).proposer_user_id).toBe(OWNER);
    expect(lastRow(w).proposer_kind).toBe("user");
    expect(lastRow(w).derived_from_retrieved).toBe(false);
    expect(lastRow(w).approved_by).toBe(OWNER);
  });
  it("an already_sent answer is verified as already_applied", async () => {
    const w = world({ writer: { kind: "sent", timestamp: "1800000002000", alreadyApplied: true } });
    expect((await send(w)).status).toBe("sent");
    expect(lastRow(w).result).toEqual({ external_id: "1800000002000", outcome: "already_applied" });
  });
  it("CRLF becomes LF, the text is NFC and trimmed, and the hash is over exactly what is proposed", async () => {
    const w = world();
    const raw = "  café\r\nline two\rthree \n ";
    await send(w, { text: raw });
    expect(w.calls.actions[0]!.payload).toEqual({ text: "café\nline two\nthree" });
    expect(signalTextHash(raw)).toBe(createHash("sha256").update("café\nline two\nthree", "utf8").digest("hex"));
    expect(lastRow(w).payload_sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("a double click is one action and one bridge call", () => {
  it("the same client request id after the first finished finds the settled action and sends nothing", async () => {
    const w = world();
    const a = await send(w);
    const b = await send(w);
    expect(a).toEqual(b);
    expect(w.rows.size).toBe(1);
    expect(w.calls.writes).toBe(1);
    expect(w.log.filter((f) => f === "act_claim_execution")).toHaveLength(1);
  });
  it("the same request while the first is still being sent is the same action, reported as in progress, with one send", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const w = world({ gate });
    const first = send(w);
    await vi.waitFor(() => expect(w.calls.writes).toBe(1));
    const second = await send(w);
    expect(second).toMatchObject({ status: "unknown", reason: "in_progress" });
    release();
    expect((await first).status).toBe("sent");
    expect(w.rows.size).toBe(1);
    expect(w.calls.writes).toBe(1);
  });
  it("the same request id with another text is refused (request_reused) and nothing is sent", async () => {
    const w = world();
    await send(w);
    const r = await send(w, { text: "Something else" });
    expect(r).toEqual({ status: "refused", actionId: null, gate: "request_reused" });
    expect(w.calls.writes).toBe(1);
  });
  it("a failed action replays as its failure (never a second send)", async () => {
    const w = world({ writer: { kind: "not_sent", code: "rate_limited" } });
    const a = await send(w);
    const b = await send(w);
    expect(a).toEqual({ status: "not_sent", actionId: lastRow(w).id, reason: "rate_limited" });
    expect(b).toEqual(a);
    expect(w.calls.writes).toBe(1);
  });
  it("a rejected proposal's request id is closed: the next press needs a new id", async () => {
    const w = world();
    w.flags.errors.act_approve = { code: "42501", message: "act: step_up_required" };
    const a = await send(w);
    expect(a).toMatchObject({ status: "refused", gate: "step_up_required" });
    w.flags.errors.act_approve = undefined;
    expect(await send(w)).toMatchObject({ status: "refused", gate: "request_closed" });
    expect(await send(w, { clientRequestId: req(2) })).toMatchObject({ status: "sent" });
  });
});

describe("the input: three keys and nothing else, refused before the database", () => {
  const refusedBeforeDb = async (input: unknown) => {
    const w = world();
    await expect(sendSignalMessage(w.deps, w.ctx(), input)).rejects.toBeInstanceOf(ApprovalsError);
    expect(w.log).toEqual([]);
  };
  it.each([
    ["a recipient", { to: "someone" }],
    ["two recipients", { recipients: ["a", "b"] }],
    ["an attachment", { attachments: ["file"] }],
    ["a mention", { mentions: [{ start: 0 }] }],
    ["a quote", { quote: { id: 1 } }],
    ["an edit", { editTimestamp: 1 }],
    ["a user id", { userId: OTHER }],
    ["a connection id", { connectionId: "00000000-0000-4000-8000-0000000d5001" }],
    ["a text hash", { textSha256: "0".repeat(64) }],
  ])("%s", async (_n, extra) => refusedBeforeDb({ ...world().input(), ...extra }));
  it("a missing key, a wrong type, an upper-case or malformed id, a non-object", async () => {
    await refusedBeforeDb({ conversationId: CONV, text: "x" });
    await refusedBeforeDb({ conversationId: CONV, clientRequestId: req(1) });
    await refusedBeforeDb({ ...world().input(), text: 5 });
    await refusedBeforeDb({ ...world().input(), conversationId: "AAAAAAAA-2222-4333-8444-555555555555" });
    await refusedBeforeDb({ ...world().input(), clientRequestId: "nope" });
    await refusedBeforeDb(null);
    await refusedBeforeDb("text");
  });
  it("a context that is not a signed-in person or lane is refused", async () => {
    const w = world();
    await expect(sendSignalMessage(w.deps, { ...w.ctx(), userId: "not-a-uuid" }, w.input())).rejects.toBeInstanceOf(ApprovalsError);
    await expect(sendSignalMessage(w.deps, { ...w.ctx(), laneId: "pkg" as never }, w.input())).rejects.toBeInstanceOf(ApprovalsError);
    expect(w.log).toEqual([]);
  });
});

describe("the text rules, before the database", () => {
  it.each([
    ["", "text_empty"],
    [" \n\t ", "text_empty"],
    ["x".repeat(2001), "text_too_long"],
    ["😀".repeat(1001), "text_too_long"], // 1001 characters, 2002 UTF-16 units: the wire schema counts units
    ["a\u0007b", "text_invalid"],
    ["a\u0000b", "text_invalid"],
    ["a\u0085b", "text_invalid"],
    ["lone \ud800 surrogate", "text_invalid"],
  ])("%j is refused as %s with nothing proposed", async (text, gate) => {
    const w = world();
    expect(await send(w, { text })).toEqual({ status: "refused", actionId: null, gate });
    expect(w.log).toEqual([]);
  });
  it("2,000 characters, newlines and tabs are fine", async () => {
    const w = world();
    expect((await send(w, { text: `a\tb\n${"x".repeat(1996)}` })).status).toBe("sent");
  });
});

describe("the person's own connection and conversation", () => {
  it("a person with no Signal connection is refused (not_connected) before anything is proposed", async () => {
    const w = world();
    expect(await send(w, {}, OTHER)).toEqual({ status: "refused", actionId: null, gate: "not_connected" });
    expect(w.log).not.toContain("act_propose");
  });
  it("a conversation of another connection (or one that does not exist) is refused (conversation)", async () => {
    const w = world();
    expect(await send(w, { conversationId: OTHER_CONV })).toEqual({ status: "refused", actionId: null, gate: "conversation" });
    expect(await send(w, { conversationId: "99999999-2222-4333-8444-555555555555" })).toEqual({ status: "refused", actionId: null, gate: "conversation" });
    expect(w.log).not.toContain("act_propose");
  });
  it("a conversation list that cannot be read is refused as unavailable, nothing proposed", async () => {
    const w = world();
    w.flags.errors.signal_conversation_list = { code: "57014", message: "boom" };
    expect(await send(w)).toEqual({ status: "refused", actionId: null, gate: "unavailable" });
    expect(w.log).not.toContain("act_propose");
  });
});

describe("every gate of the database is its own reason", () => {
  const GATES: [string, string, string][] = [
    ["not_owner", "42501", "not_owner"],
    ["shape", "22023", "shape"],
    ["conversation", "P0002", "conversation"],
    ["not_live", "P0001", "not_live"],
    ["policy", "P0001", "policy"],
    ["drafts", "P0001", "drafts"],
    ["messenger_text", "P0001", "messenger_text"],
    ["not_connected", "P0001", "not_connected"],
    ["client_request_id_reused", "23505", "request_reused"],
  ];
  it.each(GATES)("at propose: act: %s -> %s, nothing stored, nothing sent", async (token, code, gate) => {
    const w = world();
    w.flags.errors.act_propose = { code, message: `act: ${token}` };
    expect(await send(w)).toEqual({ status: "refused", actionId: null, gate });
    expect(w.calls.writes).toBe(0);
    expect(w.rows.size).toBe(0);
  });
  it("at propose: the limit of open proposals and an unknown connection", async () => {
    let w = world();
    w.flags.errors.act_propose = { code: "54000", message: "act: too many pending proposals in this lane" };
    expect(await send(w)).toMatchObject({ gate: "too_many_pending" });
    w = world();
    w.flags.errors.act_propose = { code: "23503", message: "act: the connection does not belong to this lane or is disconnected" };
    expect(await send(w)).toMatchObject({ gate: "not_connected" });
  });
  it.each([...GATES.filter(([t]) => t !== "client_request_id_reused" && t !== "shape" && t !== "conversation"), ["step_up_required", "42501", "step_up_required"], ["hash_mismatch", "P0001", "hash_mismatch"], ["expired", "P0001", "expired"]] as [string, string, string][])(
    "at approve: act: %s -> %s, and the proposal is rejected on the spot (its text purged)",
    async (token, code, gate) => {
      const w = world();
      w.flags.errors.act_approve = { code, message: `act: ${token}` };
      expect(await send(w)).toEqual({ status: "refused", actionId: lastRow(w).id, gate });
      expect(w.calls.rejects).toBe(1);
      expect(lastRow(w).status).toBe("rejected");
      expect(lastRow(w).payload).toEqual({});
      expect(w.calls.writes).toBe(0);
      expect(w.audits.map((a) => a.action)).toContain("action.gate_blocked");
    },
  );
  it.each([...GATES.filter(([t]) => ["not_live", "policy", "drafts", "messenger_text", "not_connected"].includes(t)), ["approver_revoked", "P0001", "not_owner"], ["hash_mismatch", "P0001", "hash_mismatch"], ["expired", "P0001", "expired"]] as [string, string, string][])(
    "at claim: act: %s -> %s, nothing is sent",
    async (token, code, gate) => {
      const w = world();
      w.flags.errors.act_claim_execution = { code, message: `act: ${token}` };
      expect(await send(w)).toEqual({ status: "refused", actionId: lastRow(w).id, gate });
      expect(w.calls.writes).toBe(0);
      expect(lastRow(w).status).toBe("approved");
    },
  );
  it("an unknown database text is one generic reason, never passed on", async () => {
    const w = world();
    w.flags.errors.act_propose = { code: "XX000", message: `act: surprise ${CANARY} +15550100` };
    const r = await send(w);
    expect(r).toEqual({ status: "refused", actionId: null, gate: "refused" });
    expect(JSON.stringify(r)).not.toContain(CANARY);
  });
  it("every gate the module can say is in the exported list", () => {
    for (const g of ["not_owner", "shape", "conversation", "not_live", "policy", "drafts", "messenger_text", "not_connected", "step_up_required", "request_reused"]) expect(SIGNAL_SEND_GATES).toContain(g);
    expect(signalGateOf({ code: "P0001", message: "act: messenger_text" })).toBe("messenger_text");
    expect(signalGateOf({ code: "42501", message: "act: step_up_required" })).toBe("step_up_required");
    expect(signalGateOf(null)).toBe("refused");
  });
});

describe("each row of the writer's table", () => {
  it("not sent (recipient_failed, not_delivered, rate_limited, unlinked, bad_recipient, too_long, bridge_unavailable, bridge_refused): failed with the code, no claim_sent, no record", async () => {
    for (const code of ["recipient_failed", "not_delivered", "rate_limited", "unlinked", "bad_recipient", "too_long", "bridge_unavailable", "bridge_refused", "connection_unavailable"] as const) {
      const w = world({ writer: { kind: "not_sent", code } });
      const r = await send(w);
      expect(r).toEqual({ status: "not_sent", actionId: lastRow(w).id, reason: code });
      expect(lastRow(w).status).toBe("failed");
      expect(lastRow(w).failure_code).toBe(code);
      expect(w.log).not.toContain("act_claim_sent");
      expect(w.log).not.toContain("signal_record_sent");
      expect(w.messages).toEqual([]);
      expect(lastRow(w).payload).toEqual({});
      expect(Object.hasOwn(SIGNAL_SEND_FAILURES, code)).toBe(true);
    }
  });
  it("a group where only some got it: recorded as sent, the action ends failed with code partial", async () => {
    const w = world({ writer: { kind: "partial", timestamp: "1800000003000", alreadyApplied: false } });
    expect(await send(w)).toEqual({ status: "partial", actionId: lastRow(w).id });
    expect(w.log.slice(w.log.indexOf("act_claim_execution"))).toEqual(["act_claim_execution", "act_claim_sent", "signal_record_sent", "act_mark_failed"]);
    expect(w.messages).toEqual([{ actionId: lastRow(w).id, textHeld: true }]);
    expect(lastRow(w).failure_code).toBe("partial");
    expect(w.claims.get(lastRow(w).id)?.external_id).toBe("1800000003000");
  });
  it("an unknown outcome: the action stays executing, nothing is marked, nothing is sent again", async () => {
    const w = world({ writer: { kind: "unknown" } });
    expect(await send(w)).toEqual({ status: "unknown", actionId: lastRow(w).id, reason: "outcome_unknown" });
    expect(lastRow(w).status).toBe("executing");
    expect(lastRow(w).payload).toEqual({ text: `Hello ${CANARY}` }); // still held for the sweep
    expect(w.log).not.toContain("act_mark_failed");
    expect(w.log).not.toContain("act_claim_sent");
    expect(await send(w)).toMatchObject({ status: "unknown", reason: "in_progress" });
    expect(w.calls.writes).toBe(1);
    expect(w.audits.map((a) => a.action)).toContain("action.outcome_pending");
  });
  it("a writer that refuses before any request (the approval is not open): failed / execution_refused", async () => {
    const w = world({ writer: "throws_before" });
    expect(await send(w)).toEqual({ status: "not_sent", actionId: lastRow(w).id, reason: "execution_refused" });
    expect(lastRow(w).status).toBe("failed");
  });
  it("a connection that went away between the approval and the claim: failed with its own code", async () => {
    let w = world({ loadThrows: new ConnectorError({ kind: "reconnect_required", message: "x" }) });
    expect(await send(w)).toMatchObject({ status: "not_sent", reason: "connection_unhealthy" });
    w = world({ loadThrows: new ConnectorError({ kind: "connection_unavailable", message: "x" }) });
    expect(await send(w)).toMatchObject({ status: "not_sent", reason: "connection_unavailable" });
    expect(w.calls.writes).toBe(0);
  });
  it("a writer that throws after the request may have left is an unknown outcome, never a failure", async () => {
    const w = world({ writer: "throws_after" });
    expect(await send(w)).toMatchObject({ status: "unknown", reason: "outcome_unknown" });
    expect(lastRow(w).status).toBe("executing");
  });
  it("stored content that is not what was approved is never sent: failed / payload_changed", async () => {
    const w = world();
    w.flags.afterApprove = (r) => {
      r.payload = { text: "Changed after approval" };
    };
    expect(await send(w)).toMatchObject({ status: "not_sent", reason: "payload_changed" });
    expect(w.calls.writes).toBe(0);
  });
  it("a claim row that cannot be read ends the claimed action as a failure, not a send", async () => {
    const w = world();
    w.flags.mangleClaim = true;
    expect((await send(w)).status).toBe("not_sent");
    expect(w.calls.writes).toBe(0);
  });
});

describe("the recording steps after the bridge accepted the message", () => {
  it("the claim could not record the timestamp: sent but not confirmed; the action stays executing for the sweep", async () => {
    const w = world();
    w.flags.errors.act_claim_sent = { code: "XX000", message: "boom" };
    expect(await send(w)).toMatchObject({ status: "unknown", reason: "sent_unverified" });
    expect(lastRow(w).status).toBe("executing");
    expect(w.log).not.toContain("act_mark_failed");
  });
  it("the message could not be recorded: not turned into failed; stays executing; the text is still held", async () => {
    const w = world();
    w.flags.errors.signal_record_sent = { code: "P0001", message: "signal record sent: the text is no longer held" };
    expect(await send(w)).toMatchObject({ status: "unknown", reason: "sent_unverified" });
    expect(lastRow(w).status).toBe("executing");
    expect(w.log).not.toContain("act_mark_verified");
    expect(w.audits.map((a) => a.action)).toContain("action.record_failed");
  });
  it("the verification could not be recorded: stays executing, never failed", async () => {
    const w = world();
    w.flags.errors.act_mark_verified = { code: "XX000", message: "boom" };
    expect(await send(w)).toMatchObject({ status: "unknown", reason: "sent_unverified" });
    expect(lastRow(w).status).toBe("executing");
  });
  it("an execute that lost a race to the reconciler or the disconnect purge reports what the database says", async () => {
    const w = world();
    w.flags.errors.act_claim_sent = { code: "XX000", message: "boom" };
    w.flags.hooks.act_claim_sent = () => {
      const row = lastRow(w);
      row.status = "failed";
      row.failure_code = "reconcile_connection_disconnected";
    };
    expect(await send(w)).toEqual({ status: "unknown", actionId: lastRow(w).id, reason: "outcome_unknown" });
  });
  it("a database that cannot be reached at the mark step leaves it for the sweep", async () => {
    const w = world({ writer: { kind: "not_sent", code: "rate_limited" } });
    w.flags.errors.act_mark_failed = { code: "XX000", message: "boom" };
    expect(await send(w)).toMatchObject({ status: "unknown", reason: "unavailable" });
  });
});

describe("the answer for a failure code", () => {
  it("partial, the unknown family, a known code, and a code the module does not know", () => {
    expect(signalOutcomeOfFailure("a", "partial")).toEqual({ status: "partial", actionId: "a" });
    expect(signalOutcomeOfFailure("a", "outcome_unknown")).toMatchObject({ status: "unknown", reason: "outcome_unknown" });
    expect(signalOutcomeOfFailure("a", "reconcile_connection_disconnected")).toMatchObject({ status: "unknown" });
    expect(signalOutcomeOfFailure("a", "reconcile_sent_unverified")).toMatchObject({ status: "unknown" });
    expect(signalOutcomeOfFailure("a", "rate_limited")).toEqual({ status: "not_sent", actionId: "a", reason: "rate_limited" });
    expect(signalOutcomeOfFailure("a", "something_else")).toEqual({ status: "not_sent", actionId: "a", reason: "execution_refused" });
  });
});

describe("rule 6: the text is nowhere but the proposal and the one request", () => {
  it("not in an audit row, a console line, an outcome, a database call after the proposal, or the purged action", async () => {
    const results: SignalSendOutcome[] = [];
    const worlds: ReturnType<typeof world>[] = [];
    for (const writer of [undefined, { kind: "partial", timestamp: "1800000003000", alreadyApplied: false }, { kind: "not_sent", code: "rate_limited" }, { kind: "unknown" }, "throws_after", "throws_before"] as const) {
      const w = world(writer === undefined ? {} : { writer });
      worlds.push(w);
      results.push(await send(w));
    }
    const w = world();
    w.flags.errors.act_approve = { code: "42501", message: `act: step_up_required ${CANARY}` };
    worlds.push(w);
    results.push(await send(w));
    const w2 = world();
    w2.flags.errors.act_claim_sent = { code: "XX000", message: `boom ${CANARY}` };
    worlds.push(w2);
    results.push(await send(w2));
    expect(JSON.stringify(results)).not.toContain(CANARY);
    for (const x of worlds) {
      expect(JSON.stringify(x.audits)).not.toContain(CANARY);
      expect(JSON.stringify(x.args)).not.toContain(CANARY);
    }
    expect(JSON.stringify(errors.mock.calls)).not.toContain(CANARY);
    // the terminal states purged it (the unknown ones keep it for the sweep, by design)
    for (const x of worlds.filter((y) => ["verified", "failed", "rejected"].includes(lastRow(y).status))) expect(JSON.stringify(lastRow(x))).not.toContain(CANARY);
  });
  it("the audit holds ids, the type and the hash", async () => {
    const w = world();
    await send(w);
    expect(w.audits.map((a) => a.action)).toEqual(["action.proposed", "action.approved", "action.execute_started", "action.verified"]);
    expect(w.audits[0]!.metadata).toMatchObject({ action_type: "signal.message.send", proposer_kind: "user", derived_from_retrieved: false });
    expect(Object.keys(w.audits[0]!.metadata ?? {}).sort()).toEqual(["action_type", "connection_id", "derived_from_retrieved", "hash", "proposer_kind"]);
  });
});

describe("the generic approvals list never shows a Signal send", () => {
  it("rowsOf skips a signal.* row before parsing it", () => {
    const w = world();
    void w;
    const raw = { action_type: "signal.message.send", payload: { text: CANARY } };
    expect(rowsOf([raw])).toEqual([]);
  });
});

describe("the Signal step-up window (the route's requireStepUp)", () => {
  it("is the database's rule: 1 to 5 digits, clamped 300..43,200, anything else 300", async () => {
    const { signalStepUpFromConfig } = await import("./capability");
    expect([signalStepUpFromConfig(28800), signalStepUpFromConfig("28800"), signalStepUpFromConfig(10), signalStepUpFromConfig(100000), signalStepUpFromConfig(-5), signalStepUpFromConfig(undefined), signalStepUpFromConfig(43201)]).toEqual([28800, 28800, 300, 300, 300, 300, 43200]);
  });
});
