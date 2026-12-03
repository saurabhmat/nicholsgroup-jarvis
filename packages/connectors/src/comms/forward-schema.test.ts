// T-352: payload version 2 (`forwardOf`), the version-1 pin and the forward's pure pieces. Synthetic data only.
import { describe, expect, it } from "vitest";
import { computePayloadSha256 } from "../contract/writer";
import { composeForward, easternDate, emailTargetKeysOk, formatAddress, oneLine } from "./forward-compose";
import { EmailComposeSchema, emailPayloadSchemaVersion, EMAIL_PAYLOAD_SCHEMA_VERSION } from "./schemas";

const base = { fromMailbox: "exec@pkg.example.test", to: ["dana@beta.example.test"], subject: "Quarterly update", bodyText: "Thanks Dana." };

describe("version 1 is untouched (hash literals computed on the code before T-352)", () => {
  const row = { lane_id: "PKG", connection_id: "11111111-1111-4111-8111-111111111111", action_type: "email.send", payload_schema_version: 1 };
  it("a stored v1 new-mail row hashes to the same hash, and its payload still parses as version 1", () => {
    const stored = { ...row, target: { mailbox: "exec@pkg.example.test" }, payload: { ...base, cc: [], bcc: [] } };
    expect(computePayloadSha256(stored as never)).toBe("7e84523e4237c4ec4fcd1a592d2430681b37b85fa4299ccec34f968aa6bbe79c");
    const parsed = EmailComposeSchema.parse(stored.payload);
    expect(emailPayloadSchemaVersion(parsed)).toBe(1);
    expect(computePayloadSha256({ ...stored, payload: JSON.parse(JSON.stringify(parsed)) } as never)).toBe("7e84523e4237c4ec4fcd1a592d2430681b37b85fa4299ccec34f968aa6bbe79c");
  });
  it("a stored v1 reply row hashes to the same hash, and its payload still parses as version 1", () => {
    const stored = { ...row, target: { mailbox: "exec@pkg.example.test", thread_id: "thread-1" }, payload: { ...base, cc: ["eve@beta.example.test"], bcc: [], subject: "Re: Quarterly update", inReplyTo: { threadId: "thread-1", messageId: "parent1" } } };
    expect(computePayloadSha256(stored as never)).toBe("aa35bafb4750581945e3885d2e3b7c520bf867b9b1a3124c86bf21fbe75b85de");
    const parsed = EmailComposeSchema.parse(stored.payload);
    expect(emailPayloadSchemaVersion(parsed)).toBe(1);
    expect(computePayloadSha256({ ...stored, payload: JSON.parse(JSON.stringify(parsed)) } as never)).toBe("aa35bafb4750581945e3885d2e3b7c520bf867b9b1a3124c86bf21fbe75b85de");
  });
  it("the version constant of version 1 is still 1", () => {
    expect(EMAIL_PAYLOAD_SCHEMA_VERSION).toBe(1);
  });
});

describe("forwardOf in the payload schema", () => {
  it("is version 2 exactly when forwardOf is present", () => {
    expect(emailPayloadSchemaVersion(EmailComposeSchema.parse({ ...base, forwardOf: { messageId: "AbC_-123=" } }))).toBe(2);
    expect(emailPayloadSchemaVersion(EmailComposeSchema.parse(base))).toBe(1);
  });
  it("is strict: the id only, by the provider id rule", () => {
    expect(EmailComposeSchema.safeParse({ ...base, forwardOf: { messageId: "a", text: "the original" } }).success).toBe(false);
    expect(EmailComposeSchema.safeParse({ ...base, forwardOf: { threadId: "t" } }).success).toBe(false);
    expect(EmailComposeSchema.safeParse({ ...base, forwardOf: {} }).success).toBe(false);
    for (const bad of ["", "a/b", "a b", "..", "a?x=1", "x".repeat(513)]) expect(EmailComposeSchema.safeParse({ ...base, forwardOf: { messageId: bad } }).success, bad).toBe(false);
  });
  it("is never together with inReplyTo", () => {
    expect(EmailComposeSchema.safeParse({ ...base, forwardOf: { messageId: "m1" }, inReplyTo: { threadId: "t1", messageId: "m1" } }).success).toBe(false);
  });
});

describe("the three target key sets", () => {
  it("accepts exactly {mailbox}, {mailbox, thread_id}, {mailbox, forward_of}", () => {
    expect(emailTargetKeysOk({ mailbox: "a@b.test" })).toBe(true);
    expect(emailTargetKeysOk({ mailbox: "a@b.test", thread_id: "t" })).toBe(true);
    expect(emailTargetKeysOk({ mailbox: "a@b.test", forward_of: "m" })).toBe(true);
    for (const bad of [{}, { forward_of: "m" }, { mailbox: "a", thread_id: "t", forward_of: "m" }, { mailbox: "a", other: "x" }, { mailbox: "a", forward_of: "m", other: "x" }, null, "x", []]) expect(emailTargetKeysOk(bad)).toBe(false);
  });
});

describe("composeForward (the exact text of the spec's step 3)", () => {
  it("builds the block, with Cc only when present", () => {
    const text = composeForward("FYI", { from: formatAddress("Alice", "alice@alpha.example.test"), date: "2026-12-01T20:04:00Z", subject: "Numbers", to: ["bob@beta.example.test"], cc: [], text: "Line 1\r\nLine 2" });
    expect(text).toBe("FYI\n\n---------- Forwarded message ----------\nFrom: Alice <alice@alpha.example.test>\nDate: Tue, 1 Dec 2026 15:04 EST\nSubject: Numbers\nTo: bob@beta.example.test\n\nLine 1\nLine 2");
    expect(composeForward("FYI", { from: null, date: null, subject: null, to: [], cc: ["c@x.test"], text: "t" })).toBe("FYI\n\n---------- Forwarded message ----------\nFrom: unknown\nDate: unknown\nSubject:\nTo:\nCc: c@x.test\n\nt");
  });
  it("one line per header value: line breaks, tabs, bidi and control characters never start a line", () => {
    expect(oneLine("a\r\nBcc: x@evil.test Cc: y\t z\u202e\u0000")).toBe("a Bcc: x@evil.test Cc: y z");
    const text = composeForward("hi", { from: "m\r\nBcc: x", date: null, subject: "s\nTo: z", to: ["a\nb"], cc: [], text: "o" });
    expect(text.split("\n").filter((l) => /^(From|Date|Subject|To|Cc|Bcc):/.test(l))).toHaveLength(4);
  });
  it("Eastern time: EST in winter, EDT in summer, midnight as 00", () => {
    expect(easternDate("2026-01-15T05:00:00Z")).toBe("Thu, 15 Jan 2026 00:00 EST");
    expect(easternDate("2026-07-04T04:00:00Z")).toBe("Sat, 4 Jul 2026 00:00 EDT");
    expect(easternDate("nonsense")).toBe("unknown");
    expect(easternDate(null)).toBe("unknown");
  });
});

describe("header lines of the composed text (T-352 review)", () => {
  const orig = { from: "a@x.test", date: "2026-12-01T20:04:00Z", subject: "S", to: ["b@x.test"], cc: [], text: "o" };
  it("a display name can never look like an address; an empty name or the address itself prints the address alone", () => {
    expect(formatAddress("Boss <boss@alpha.example.test>", "attacker@evil.example.test")).toBe("attacker@evil.example.test");
    expect(formatAddress('"<boss@alpha.example.test>"', "attacker@evil.example.test")).toBe("attacker@evil.example.test");
    expect(formatAddress("Boss", "attacker@evil.example.test")).toBe("Boss <attacker@evil.example.test>");
    expect(formatAddress("<>", "a@b.test")).toBe("a@b.test");
    expect(formatAddress("A@B.test", "a@b.test")).toBe("a@b.test");
    expect(formatAddress(null, "a@b.test")).toBe("a@b.test");
  });
  it("removes every default-ignorable and direction character", () => {
    for (const ch of ["\u061c", "\u200b", "\u200c", "\u200d", "\u2060", "\ufeff", "\u180e", "\u200e", "\u200f", "\u202e", "\u2066"]) expect(oneLine(`a${ch}b`), ch.charCodeAt(0).toString(16)).toBe("ab");
  });
  it("no trailing space on an empty value: a missing From reads 'unknown', an empty To 'To:'", () => {
    const t = composeForward("hi", { ...orig, from: null, to: [] });
    expect(t).toBe("hi\n\n---------- Forwarded message ----------\nFrom: unknown\nDate: Tue, 1 Dec 2026 15:04 EST\nSubject: S\nTo:\n\no");
    expect(t.split("\n").some((l) => / $/.test(l))).toBe(false);
  });
  it("the two DST change days of 2026, the minute before and the minute of each change", () => {
    expect(easternDate("2026-03-08T06:59:00Z")).toBe("Sun, 8 Mar 2026 01:59 EST");
    expect(easternDate("2026-03-08T07:00:00Z")).toBe("Sun, 8 Mar 2026 03:00 EDT");
    expect(easternDate("2026-11-01T05:59:00Z")).toBe("Sun, 1 Nov 2026 01:59 EDT");
    expect(easternDate("2026-11-01T06:00:00Z")).toBe("Sun, 1 Nov 2026 01:00 EST");
  });
  it("a non-ASCII name and subject, a missing subject, many recipients and a very long original line", () => {
    const many = Array.from({ length: 60 }, (_v, i) => `user${String(i)}@beta.example.test`);
    const long = "w".repeat(50_000);
    const t = composeForward("hi", { ...orig, from: formatAddress("Zoë Müller 山田", "zoe@alpha.example.test"), subject: "Résumé café ✓", to: many, text: long });
    const lines = t.split("\n");
    expect(lines[3]).toBe("From: Zoë Müller 山田 <zoe@alpha.example.test>");
    expect(lines[5]).toBe("Subject: Résumé café ✓");
    expect(lines[6]).toBe(`To: ${many.join(", ")}`);
    expect(lines[8]).toBe(long);
    expect(composeForward("hi", { ...orig, subject: null }).split("\n")[5]).toBe("Subject:");
  });
});
