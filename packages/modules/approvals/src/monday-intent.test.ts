// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
// The Monday edit intent (T-381; spec 9.3, security review S4): the strict schema both the browser and the server import. Synthetic data (rule 10).
import { describe, expect, it } from "vitest";
import { mondayFooter, mondayIntentSchema, normalizeMondayName, normalizeMondayText, MONDAY_PRODUCT_NAME } from "./monday-intent";

const REQ = "5e11d0c0-0000-4000-8000-000000000001";
const base = { boardId: "1001", clientRequestId: REQ };
const create = (name: string) => ({ kind: "create_item", ...base, groupId: "topics", name });
const ok = (i: unknown) => mondayIntentSchema.safeParse(i).success;

describe("the six intents", () => {
  it("accepts each kind with exactly its fields", () => {
    expect(ok({ kind: "update", ...base, itemId: "2001", values: { text_x: "a" }, before: { text_x: "" } })).toBe(true);
    expect(ok({ kind: "update", ...base, itemId: "2001", values: {}, name: "New", before: { name: "Old" } })).toBe(true);
    expect(ok({ kind: "move", ...base, itemId: "2001", groupId: "g2", beforeGroupId: "g1" })).toBe(true);
    expect(ok({ kind: "archive", ...base, itemId: "2001", columnId: "status", beforeLabelIndex: 0 })).toBe(true);
    expect(ok(create("Name"))).toBe(true);
    expect(ok({ kind: "create_subitem", ...base, parentItemId: "2001", name: "Sub" })).toBe(true);
    expect(ok({ kind: "comment", ...base, itemId: "2001", text: "hi", textSha256: "a".repeat(64) })).toBe(true);
  });
  it("is strict: an extra key (a footer, a value, a column type, a query) is refused", () => {
    expect(ok({ ...create("x"), footer: "y" })).toBe(false);
    expect(ok({ ...create("x"), query: "mutation {}" })).toBe(false);
    expect(ok({ kind: "update", ...base, itemId: "2001", values: { text_x: "a" }, before: { text_x: "" }, columnType: "text" })).toBe(false);
  });
  it("refuses ids that are not Monday ids or lower-case uuids, an empty update and a `before` that does not match the changes", () => {
    expect(ok({ ...create("x"), boardId: "0" })).toBe(false);
    expect(ok({ ...create("x"), boardId: "12a" })).toBe(false);
    expect(ok({ ...create("x"), clientRequestId: REQ.toUpperCase() })).toBe(false);
    expect(ok({ kind: "update", ...base, itemId: "2001", values: {}, before: {} })).toBe(false);
    expect(ok({ kind: "update", ...base, itemId: "2001", values: { text_x: "a" }, before: {} })).toBe(false);
    expect(ok({ kind: "update", ...base, itemId: "2001", values: { name: "a" }, before: { name: "" } })).toBe(false);
    expect(ok({ kind: "update", ...base, itemId: "2001", values: { "Bad Id": "a" }, before: { "Bad Id": "" } })).toBe(false);
  });
  it("refuses more than 20 cells", () => {
    const values = Object.fromEntries(Array.from({ length: 21 }, (_, n) => [`c${n}`, "x"]));
    expect(ok({ kind: "update", ...base, itemId: "2001", values, before: Object.fromEntries(Object.keys(values).map((k) => [k, ""])) })).toBe(false);
  });
});

describe("S4: names and comments", () => {
  const hidden = ["\u202e", "\u202a", "\u2066", "\u2069", "\u200e", "\u200f", "\u061c", "\u2028", "\u2029", "\ufeff", "\u200b"];
  it("refuse direction controls, line and paragraph separators, a BOM and a zero-width space, in a name and in a comment", () => {
    for (const c of hidden) {
      expect(ok(create(`a${c}b`)), JSON.stringify(c)).toBe(false);
      expect(ok({ kind: "comment", ...base, itemId: "2001", text: `a${c}b`, textSha256: "a".repeat(64) }), JSON.stringify(c)).toBe(false);
    }
  });
  it("keep the joiners that emoji and some scripts need", () => {
    expect(ok(create("family \u{1F468}\u200d\u{1F469}\u200d\u{1F467}"))).toBe(true);
    expect(ok(create("\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"))).toBe(true);
  });
  it("trim a non-breaking space at the ends of a name before the length check and refuse a name that is only spaces", () => {
    const parsed = mondayIntentSchema.parse(create("\u00a0 Name \u00a0"));
    expect((parsed as { name: string }).name).toBe("Name");
    expect(ok(create("\u00a0\u00a0 "))).toBe(false);
    expect(ok(create(""))).toBe(false);
    expect(ok(create("x".repeat(256)))).toBe(false);
    expect(ok(create("x".repeat(255)))).toBe(true);
  });
  it("normalise: NFC, CRLF to LF, trimmed; the browser and the server hash the same text", () => {
    expect(normalizeMondayText("  a\r\nb\rc  ")).toBe("a\nb\nc");
    expect(normalizeMondayText("e\u0301")).toBe("\u00e9");
    expect(normalizeMondayName("\u00a0e\u0301 ")).toBe("\u00e9");
  });
  it("refuse a control character in a name (a tab is not a name) but allow tabs and line breaks in a comment", () => {
    expect(ok(create("a\tb"))).toBe(false);
    expect(ok(create("a\nb"))).toBe(false);
    expect(ok({ kind: "comment", ...base, itemId: "2001", text: "a\tb\nc", textSha256: "a".repeat(64) })).toBe(true);
    expect(ok({ kind: "comment", ...base, itemId: "2001", text: "a\u0007b", textSha256: "a".repeat(64) })).toBe(false);
    expect(ok({ kind: "comment", ...base, itemId: "2001", text: " \n\t ", textSha256: "a".repeat(64) })).toBe(false);
  });
});

describe("the footer", () => {
  it("is 'Posted by <address> via <product>'", () => {
    expect(mondayFooter("robert@pubk.example.test")).toBe(`Posted by robert@pubk.example.test via ${MONDAY_PRODUCT_NAME}`);
  });
});

describe("review fixes (A5, B3, B4, B5)", () => {
  const upd = (v: unknown) => ({ kind: "update", ...base, itemId: "2001", values: { c: v }, before: { c: "" } });
  it("A5: hidden characters are refused in every string a cell carries (text, link url and text, e-mail-like text, phone)", () => {
    const bad = "a‮b";
    expect(ok(upd(bad))).toBe(false);
    expect(ok(upd({ url: `https://example.test/${bad}`, text: "x" }))).toBe(false);
    expect(ok(upd({ url: "https://example.test/", text: bad }))).toBe(false);
    expect(ok(upd({ phone: bad, country: "US" }))).toBe(false);
    expect(ok(upd({ from: bad, to: "2026-12-01" }))).toBe(false);
    expect(ok(upd("plain"))).toBe(true);
  });
  it("B3: people ids are at most 15 digits (15 pass, 16 and 17 are refused)", () => {
    expect(ok(upd(["123456789012345"]))).toBe(true);
    expect(ok(upd(["1234567890123456"]))).toBe(false);
    expect(ok(upd(["12345678901234567"]))).toBe(false);
  });
  it("B4: null, an empty string and an empty list are accepted as clears; a one-ended timeline and a link without url too", () => {
    for (const v of [null, "", [], { from: "2026-12-01", to: "" }, { url: "", text: "" }]) expect(ok(upd(v)), JSON.stringify(v)).toBe(true);
  });
  it("B5: text in a cell is NFC with \\n line breaks, not trimmed", () => {
    const p = mondayIntentSchema.parse(upd("e\u0301\r\nx ")) as unknown as { values: { c: string } };
    expect(p.values.c).toBe("\u00e9\nx ");
  });
});
