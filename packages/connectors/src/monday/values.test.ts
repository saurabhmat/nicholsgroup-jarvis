// The value converter and the read-back comparison of the Monday write side (T-381; spec 9.1, 9.2). Synthetic data (rule 10).
import { describe, expect, it } from "vitest";
import { cellMatches, cellText, isEditableType, isIsoDate, sameText, toMondayValue } from "./values";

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
    expect(val(status, "")).toMatchObject({ ok: false });
    expect(val(status, 1)).toMatchObject({ ok: false });
  });
  it("refuses a malformed value of each type, never a coerced one", () => {
    expect(val(col("numbers"), "12a")).toMatchObject({ ok: false });
    expect(val(col("numbers"), 12)).toMatchObject({ ok: false });
    expect(val(col("date"), "2026-13-40")).toMatchObject({ ok: false });
    expect(val(col("date"), "")).toMatchObject({ ok: false });
    expect(val(col("timeline"), { from: "2026-12-24", to: "2026-12-01" })).toMatchObject({ ok: false });
    expect(val(col("link"), { url: "javascript:alert(1)", text: "x" })).toMatchObject({ ok: false });
    expect(val(col("link"), { url: "not a url", text: "x" })).toMatchObject({ ok: false });
    expect(val(col("people"), ["1", "1"])).toMatchObject({ ok: false });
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
