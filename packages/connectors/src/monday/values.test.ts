// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
// The value converter and the read-back comparison of the Monday write side (T-381; spec 9.1, 9.2). Synthetic data (rule 10).
import { describe, expect, it } from "vitest";
import { PEOPLE_ID, cellMatches, cellText, isEditableType, isIsoDate, sameText, toMondayValue, valueFitsType } from "./values";

const status = { type: "status", settings: { labels: { "0": "Working", "1": "Done", "2": "Stuck" } } };
const col = (type: string) => ({ type, settings: null });
const ARCHIVE = ["Done"];
const val = (c: { type: string; settings: unknown }, input: unknown) => toMondayValue(c as never, input, ARCHIVE);

describe("toMondayValue", () => {
  it("builds each editable type's value from a plain input", () => {
    expect(val(col("text"), "hello")).toEqual({ ok: true, value: "hello" });
    expect(val(col("long_text"), "a\nb")).toEqual({ ok: true, value: { text: "a\nb" } });
    expect(val(col("numbers"), "12.5")).toEqual({ ok: true, value: "12.5" });
    expect(val(col("numbers"), "")).toEqual({ ok: true, value: "" });
    expect(val(status, "Stuck")).toEqual({ ok: true, value: { index: 2 } });
    expect(val(col("people"), ["1", "2"])).toEqual({ ok: true, value: { personsAndTeams: [{ id: 1, kind: "person" }, { id: 2, kind: "person" }] } });
    expect(val(col("date"), "2026-12-24")).toEqual({ ok: true, value: { date: "2026-12-24" } });
    expect(val(col("timeline"), { from: "2026-12-01", to: "2026-12-24" })).toEqual({ ok: true, value: { from: "2026-12-01", to: "2026-12-24" } });
    expect(val(col("link"), { url: "https://example.test/a", text: "A" })).toEqual({ ok: true, value: { url: "https://example.test/a", text: "A" } });
    expect(val(col("checkbox"), true)).toEqual({ ok: true, value: { checked: "true" } });
    expect(val(col("email"), "a@b.example")).toMatchObject({ ok: true });
    expect(val(col("phone"), { phone: "+1 555 0100", country: "US" })).toMatchObject({ ok: true });
  });
  it("refuses a type that is not editable (formula, mirror, files, a name column) and an unknown type", () => {
    for (const t of ["formula", "mirror", "file", "board_relation", "name", "unknown_type"]) {
      expect(isEditableType(t), t).toBe(false);
      expect(val(col(t), "x"), t).toMatchObject({ ok: false });
    }
  });
  it("refuses an unknown status label, the company's archive label (archiving is its own action) and a label that is not a string", () => {
    expect(val(status, "Nope")).toMatchObject({ ok: false });
    expect(val(status, "Done")).toMatchObject({ ok: false });
    expect(val(status, 1)).toMatchObject({ ok: false });
    expect(val(status, "  ")).toMatchObject({ ok: false }); // whitespace is not a label; "" is the clear
  });
  it("refuses a malformed value of each type, never a coerced one", () => {
    expect(val(col("numbers"), "12a")).toMatchObject({ ok: false });
    expect(val(col("numbers"), 12)).toMatchObject({ ok: false });
    expect(val(col("date"), "2026-13-40")).toMatchObject({ ok: false });
    expect(val(col("timeline"), { from: "2026-12-24", to: "2026-12-01" })).toMatchObject({ ok: false });
    expect(val(col("link"), { url: "javascript:alert(1)", text: "x" })).toMatchObject({ ok: false });
    expect(val(col("link"), { url: "not a url", text: "x" })).toMatchObject({ ok: false });
    expect(val(col("people"), ["1", "1"])).toMatchObject({ ok: false });
    expect(val(col("text"), "   ")).toMatchObject({ ok: false }); // whitespace only is neither a value nor a clear
    expect(val(col("people"), ["abc"])).toMatchObject({ ok: false });
    expect(val(col("checkbox"), "true")).toMatchObject({ ok: false });
    expect(val(col("email"), "not an address")).toMatchObject({ ok: false });
    expect(val(col("phone"), { phone: "x", country: "us" })).toMatchObject({ ok: false });
    expect(val(col("text"), "x".repeat(2001))).toMatchObject({ ok: false });
    expect(val(col("text"), "bell\u0007")).toMatchObject({ ok: false });
  });
  it("a value is never the browser's raw object: a status given as an index object is refused", () => {
    expect(val(status, { index: 1 })).toMatchObject({ ok: false });
  });
});

describe("clearing a value (B4: the forms of the source application, not confirmed against Monday's reference page)", () => {
  const clears: [string, { type: string; settings: unknown }, unknown][] = [
    ["text", col("text"), ""], ["numbers", col("numbers"), ""], ["long_text", col("long_text"), {}], ["status", status, {}], ["people", col("people"), {}], ["date", col("date"), {}],
    ["timeline", col("timeline"), {}], ["link", col("link"), {}], ["email", col("email"), {}], ["phone", col("phone"), {}], ["checkbox", col("checkbox"), {}],
  ];
  it("null, an empty string and an empty list clear with each type's form; an unchecked checkbox is {}, a checked one {checked:'true'}", () => {
    for (const [name, c, form] of clears) {
      for (const input of [null, "", []]) {
        if (name === "checkbox" && input !== null) continue;
        expect(val(c, input), `${name} ${JSON.stringify(input)}`).toEqual({ ok: true, value: form });
      }
    }
    expect(val(col("checkbox"), false)).toEqual({ ok: true, value: {} });
    expect(val(col("checkbox"), true)).toEqual({ ok: true, value: { checked: "true" } });
  });
  it("a timeline with one end and a link without a url are a clear", () => {
    expect(val(col("timeline"), { from: "2026-12-01", to: "" })).toEqual({ ok: true, value: {} });
    expect(val(col("timeline"), { from: "", to: "2026-12-01" })).toEqual({ ok: true, value: {} });
    expect(val(col("link"), { url: "", text: "x" })).toEqual({ ok: true, value: {} });
  });
  it("a status clear never touches the archive rule: clearing is allowed, picking the archive label is not", () => {
    expect(val(status, "")).toEqual({ ok: true, value: {} });
    expect(val(status, "Done")).toMatchObject({ ok: false });
  });
  it("an empty cell read back is the proof of a clear, for each type; a cell that still holds a value is not", () => {
    const empty = { text: "", value: null };
    for (const [name, , form] of clears) expect(cellMatches(name, form, empty), name).toBe(true);
    expect(cellMatches("text", "", { text: "x", value: "x" })).toBe(false);
    expect(cellMatches("status", {}, { text: "Working", value: { index: 0 } })).toBe(false);
    expect(cellMatches("people", {}, { text: "A", value: { personsAndTeams: [{ id: 1, kind: "person" }] } })).toBe(false);
    expect(cellMatches("date", {}, { text: "2026-12-01", value: { date: "2026-12-01" } })).toBe(false);
    expect(cellMatches("checkbox", {}, { text: "v", value: { checked: true } })).toBe(false);
    expect(cellMatches("phone", {}, { text: "1", value: { phone: "15550100" } })).toBe(false);
  });
});

describe("people ids never lose digits (B3)", () => {
  it("15 digits pass; 16 and 17 are refused, and so are leading zeros and non-digits", () => {
    expect(val(col("people"), ["123456789012345"])).toMatchObject({ ok: true });
    expect(val(col("people"), ["1234567890123456"])).toMatchObject({ ok: false });
    expect(val(col("people"), ["12345678901234567"])).toMatchObject({ ok: false });
    expect(val(col("people"), ["0123"])).toMatchObject({ ok: false });
    expect(PEOPLE_ID.test("999999999999999")).toBe(true);
    expect(Number("999999999999999")).toBe(999999999999999); // exact below 2^53
  });
});

describe("edge values (B10)", () => {
  it("-0 is a number and equals 0 on read-back; a timeline with one end is a clear; a date cell that already holds a time still matches its date", () => {
    expect(val(col("numbers"), "-0")).toEqual({ ok: true, value: "-0" });
    expect(cellMatches("numbers", "-0", { text: "0", value: "0" })).toBe(true);
    expect(cellMatches("date", { date: "2026-12-01" }, { text: "2026-12-01 09:30", value: { date: "2026-12-01", time: "09:30:00" } })).toBe(true);
    expect(cellMatches("date", { date: "2026-12-02" }, { text: "2026-12-01 09:30", value: { date: "2026-12-01", time: "09:30:00" } })).toBe(false);
  });
  it("whitespace-only text and long text are refused", () => {
    expect(val(col("long_text"), " \n ")).toMatchObject({ ok: false });
    expect(val(col("text"), "\t")).toMatchObject({ ok: false });
  });
  it("a phone read back with a country prefix matches when one digit string ends with the other (7 digits at least); a short tail does not (B5)", () => {
    expect(cellMatches("phone", { phone: "555 0100", countryShortName: "US" }, { text: "", value: { phone: "+1 555 0100" } })).toBe(true);
    expect(cellMatches("phone", { phone: "0100", countryShortName: "US" }, { text: "", value: { phone: "+1 555 0100" } })).toBe(false);
    expect(cellMatches("phone", { phone: "+1 555 0100", countryShortName: "US" }, { text: "", value: { phone: "+1 555 0199" } })).toBe(false);
  });
  it("valueFitsType: each type takes its own shape and the clear form, and nothing else", () => {
    expect(valueFitsType("status", { index: 2 })).toBe(true);
    expect(valueFitsType("status", {})).toBe(true);
    expect(valueFitsType("status", "x")).toBe(false);
    expect(valueFitsType("text", { index: 1 })).toBe(false);
    expect(valueFitsType("text", "")).toBe(true);
    expect(valueFitsType("people", { personsAndTeams: [] })).toBe(true);
    expect(valueFitsType("date", { index: 1 })).toBe(false);
    expect(valueFitsType("formula", "x")).toBe(false);
  });
});

describe("cellMatches (the read-back)", () => {
  const cell = (value: unknown, text: string | null = null) => ({ text, value });
  it("compares by the column's type and tolerates the extra keys Monday stores", () => {
    expect(cellMatches("text", "hi", cell("hi"))).toBe(true);
    expect(cellMatches("text", "hi", cell(null, "hi"))).toBe(true);
    expect(cellMatches("text", "hi", cell("other"))).toBe(false);
    expect(cellMatches("status", { index: 2 }, cell({ index: 2, post_id: null }))).toBe(true);
    expect(cellMatches("status", { index: 2 }, cell({ index: 1 }))).toBe(false);
    expect(cellMatches("date", { date: "2026-12-24" }, cell({ date: "2026-12-24", changed_at: "x" }))).toBe(true);
    expect(cellMatches("numbers", "12.50", cell("12.5"))).toBe(true);
    expect(cellMatches("numbers", "", cell(null, ""))).toBe(true);
    expect(cellMatches("people", { personsAndTeams: [{ id: 2, kind: "person" }, { id: 1, kind: "person" }] }, cell({ personsAndTeams: [{ id: 1, kind: "person" }, { id: 2, kind: "person" }] }))).toBe(true);
    expect(cellMatches("people", { personsAndTeams: [{ id: 1, kind: "person" }] }, cell({ personsAndTeams: [] }))).toBe(false);
    expect(cellMatches("checkbox", { checked: "true" }, cell({ checked: true }))).toBe(true);
    expect(cellMatches("link", { url: "https://a.example.test", text: "A" }, cell({ url: "https://a.example.test", text: "B" }))).toBe(true);
    expect(cellMatches("phone", { phone: "+1 555 0100", countryShortName: "US" }, cell({ phone: "15550100" }))).toBe(true);
  });
  it("a missing cell or an unknown type never matches", () => {
    expect(cellMatches("status", { index: 0 }, undefined)).toBe(false);
    expect(cellMatches("formula", "x", cell("x"))).toBe(false);
  });
});

describe("text helpers", () => {
  it("compare NFC, line breaks and trimmed text; an empty or missing cell is ''", () => {
    expect(sameText(" a\r\nb ", "a\nb")).toBe(true);
    expect(sameText("é", "é")).toBe(true);
    expect(sameText("a", "b")).toBe(false);
    expect(cellText(undefined)).toBe("");
    expect(cellText({ text: null, value: null })).toBe("");
    expect(cellText({ text: " x ", value: null })).toBe("x");
  });
  it("isIsoDate accepts real calendar dates only", () => {
    expect(isIsoDate("2026-02-28")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("26-02-28")).toBe(false);
    expect(isIsoDate(20260228)).toBe(false);
  });
});

describe("second pass: phone and email", () => {
  const ph = (phone: string) => ({ phone, countryShortName: "US" });
  const cellOf = (phone: string) => ({ text: "", value: { phone } });
  it("a phone needs at least 5 digits: the punctuation-only value is refused", () => {
    expect(val(col("phone"), { phone: "((( )", country: "US" })).toMatchObject({ ok: false });
    expect(val(col("phone"), { phone: "(1) 2-3", country: "US" })).toMatchObject({ ok: false });
    expect(val(col("phone"), { phone: "12345", country: "US" })).toMatchObject({ ok: true });
  });
  it("the read-back bridges a country prefix of at most 3 digits, no more", () => {
    expect(cellMatches("phone", ph("5550100"), cellOf("+1 555 0100"))).toBe(true);
    expect(cellMatches("phone", ph("5550100"), cellOf("+123 555 0100"))).toBe(true);
    expect(cellMatches("phone", ph("5550100"), cellOf("+1234 555 0100"))).toBe(false);
    expect(cellMatches("phone", ph("12345678901234"), cellOf("5678901234"))).toBe(false); // 4 extra digits
  });
  it("when the BEFORE value is also the same number under the tolerant compare, only exact digits prove the write", () => {
    const expected = ph("555 0100");
    expect(cellMatches("phone", expected, cellOf("+1 555 0100"), { before: "+1 555 0100" })).toBe(false); // unchanged: not saved
    expect(cellMatches("phone", expected, cellOf("555 0100"), { before: "+1 555 0100" })).toBe(true);
    expect(cellMatches("phone", expected, cellOf("+1 555 0100"), { before: "555 0199" })).toBe(true); // a different before: tolerant
  });
  it("an e-mail with a control character is refused", () => {
    expect(val(col("email"), "a\u0007b@example.com")).toMatchObject({ ok: false });
    expect(val(col("email"), "ab@example.com")).toMatchObject({ ok: true });
  });
});
