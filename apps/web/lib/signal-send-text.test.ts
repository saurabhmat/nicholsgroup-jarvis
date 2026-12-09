// T-398: the browser's copy of the Signal text rules, the gate wording and the reading of the route's answer. The copy of the normalisation must never disagree with the server's (`@nichols/connectors/signal-write-pure`).
import { describe, expect, it } from "vitest";
import { SIGNAL_SEND_GATES } from "@nichols/approvals/server";
import { normalizeSignalText, signalTextProblem, SIGNAL_SEND_FAILURES } from "@nichols/connectors/signal-write-pure";
import {
  classifySignalAnswer,
  newSignalRequestId,
  normalizeSignalSendText,
  SIGNAL_COMPOSER_TEXT,
  SIGNAL_GATE_CODES,
  SIGNAL_GATE_TEXT,
  SIGNAL_OFF_TEXT,
  SIGNAL_SEND_MAX,
  SIGNAL_UNKNOWN_TEXT,
  signalSendCount,
  signalSendHash,
  signalSendProblem,
} from "./signal-send-text";

const CORPUS = [
  "",
  " ",
  "Hello",
  "  padded \t\n",
  "line1\r\nline2\rline3\nline4",
  "é (combining) and é (precomposed)",
  "bell\u0007here",
  "nul\u0000",
  "c1\u0085control",
  "del\u007f",
  "tab\tkept\nnewline kept",
  "lone \ud800 surrogate",
  "lone \udc00 low",
  "emoji 😀 pair",
  "x".repeat(SIGNAL_SEND_MAX),
  "x".repeat(SIGNAL_SEND_MAX + 1),
  "😀".repeat(1500),
  "‮ bidi ⁦",
  "\n\n\n",
  "a b c",
];

describe("the browser's text rules are the server's", () => {
  it.each(CORPUS.map((c, i) => [i, c] as const))("corpus %i: the same canonical text and the same problem", (_i, raw) => {
    expect(normalizeSignalSendText(raw)).toBe(normalizeSignalText(raw));
    const server = signalTextProblem(normalizeSignalText(raw));
    expect(signalSendProblem(raw)).toBe(server);
  });
  it("counts code points of the canonical text", () => {
    expect(signalSendCount("  😀a  ")).toBe(2);
  });
  it("hashes the canonical text with SHA-256 in lower-case hex (the server's `signalTextHash` is the same function)", async () => {
    const h = await signalSendHash("abc");
    expect(h).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("makes lower-case version-4 ids", () => {
    const a = newSignalRequestId();
    const b = newSignalRequestId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});

describe("the wording", () => {
  it("has a fixed sentence for every gate the module can refuse at (except the step-up, handled apart) and for the route's own two bridge gates", () => {
    const expected: string[] = [...SIGNAL_SEND_GATES].filter((g) => g !== "step_up_required");
    expected.push("bridge_unreachable", "bridge_too_old");
    expect([...SIGNAL_GATE_CODES].sort()).toEqual(expected.sort());
    for (const g of SIGNAL_GATE_CODES) expect(SIGNAL_GATE_TEXT[g]).toMatch(/\S/);
  });
  it("has one line per gate that replaces the composer", () => {
    expect(Object.keys(SIGNAL_OFF_TEXT).sort()).toEqual(["attention", "not_kept", "not_on", "relink", "step_up", "too_old", "unavailable", "unlinked", "unreachable"].sort());
  });
  it("says the spec's lines", () => {
    expect(SIGNAL_COMPOSER_TEXT.line).toBe("Send posts this exact text to Signal as you (logged).");
    expect(SIGNAL_OFF_TEXT.not_on).toBe("Sending is not switched on for Signal in this company.");
    expect(SIGNAL_OFF_TEXT.step_up).toBe("Unlock sending with your authenticator code");
    expect(SIGNAL_UNKNOWN_TEXT.outcome_unknown).toBe(SIGNAL_SEND_FAILURES.outcome_unknown);
  });
});

describe("classifySignalAnswer", () => {
  it("reads each fixed outcome", () => {
    expect(classifySignalAnswer(200, { ok: true, state: "sent" })).toEqual({ kind: "sent" });
    expect(classifySignalAnswer(200, { ok: true, state: "partial" }).kind).toBe("partial");
    expect(classifySignalAnswer(200, { ok: true, state: "not_sent", code: "rate_limited", message: SIGNAL_SEND_FAILURES.rate_limited })).toEqual({ kind: "not_sent", reason: SIGNAL_SEND_FAILURES.rate_limited });
    expect(classifySignalAnswer(200, { ok: true, state: "refused", gate: "not_live" })).toMatchObject({ kind: "refused", gate: "not_live", reason: SIGNAL_GATE_TEXT.not_live });
    expect(classifySignalAnswer(200, { ok: true, state: "refused", gate: "step_up_required" })).toEqual({ kind: "stepup" });
    expect(classifySignalAnswer(403, { error: "step_up_required" })).toEqual({ kind: "stepup" });
    expect(classifySignalAnswer(429, { error: "rate_limited", seconds: 2 })).toEqual({ kind: "too_soon" });
    expect(classifySignalAnswer(401, { error: "unauthenticated" })).toEqual({ kind: "signin" });
    expect(classifySignalAnswer(400, { error: "text_mismatch" })).toMatchObject({ kind: "route_refused", code: "text_mismatch" });
    expect(classifySignalAnswer(503, { error: "unavailable" })).toMatchObject({ kind: "route_refused", code: "unavailable" });
  });
  it("an unknown outcome says the unknown sentence by reason", () => {
    expect(classifySignalAnswer(200, { ok: true, state: "unknown", reason: "in_progress" })).toEqual({ kind: "unknown", reason: SIGNAL_UNKNOWN_TEXT.in_progress });
    expect(classifySignalAnswer(200, { ok: true, state: "unknown", reason: "made up" })).toEqual({ kind: "unknown", reason: SIGNAL_UNKNOWN_TEXT.outcome_unknown });
  });
  it("anything not the route's own known JSON is UNKNOWN, never 'not sent'", () => {
    for (const [status, body] of [
      [502, { error: "unknown_outcome" }],
      [500, { error: "boom" }],
      [504, null],
      [200, "text"],
      [200, { ok: true, state: "surprise" }],
      [500, { error: "unavailable" }],
      [404, { error: "something_new" }],
    ] as const) {
      expect(classifySignalAnswer(status, body).kind, `${status} ${JSON.stringify(body)}`).toBe("unknown");
    }
  });
  it("never shows a sentence of an unknown gate or of the server's own words", () => {
    const a = classifySignalAnswer(200, { ok: true, state: "refused", gate: "<script>alert(1)</script>" });
    expect(a).toMatchObject({ kind: "refused", reason: SIGNAL_GATE_TEXT.refused });
    const b = classifySignalAnswer(200, { ok: true, state: "not_sent", code: "x", message: "y".repeat(400) });
    expect(b).toMatchObject({ kind: "not_sent", reason: SIGNAL_GATE_TEXT.refused });
  });
});
