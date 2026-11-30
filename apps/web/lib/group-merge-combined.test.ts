// T-322: `pickCombined` (pure): when the model-written paragraph may be shown. Each company holds its OWN copy, and nothing in SQL ties the copies of one paragraph together, so this is the only place
// that decides. Synthetic data only. Includes the two cross-lane cases of docs/specs/group-view.md 13.2 for the paragraph (a person who lacks one company; a person who lacks the mail view in one).
import { describe, expect, it } from "vitest";
import type { CombinedCopy } from "./combined-summary";
import type { CombinedLaneRead, LaneResult } from "./group-home";
import { pickCombined } from "./group-merge";

const ID = { AA: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", CC: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } as const;
const COMBO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NAMES = { AA: "Alpha Co", BB: "Beta Co", CC: "Gamma Co" } as const;
type L = keyof typeof ID;
const AT = { AA: "2026-11-12T13:00:00Z", BB: "2026-11-12T12:00:00Z", CC: "2026-11-12T14:00:00Z" } as const;

const copy = (over: Partial<CombinedCopy> = {}, lanes: L[] = ["AA", "BB"]): CombinedCopy => ({
  comboId: COMBO,
  lanes,
  sourceIds: lanes.map((l) => ID[l]),
  status: "ready",
  lines: ["Both companies have open items.", "Payroll runs Friday."],
  notes: [],
  preparedAt: "2026-11-12T15:00:00Z",
  ...over,
});
const ok = (laneId: L, c: CombinedCopy | null, over: Partial<Extract<CombinedLaneRead, { qualifies: true }>> = {}): LaneResult<CombinedLaneRead> => ({
  laneId,
  laneName: NAMES[laneId],
  state: "ok",
  value: { qualifies: true, summaryId: ID[laneId], summaryAt: AT[laneId], copy: c, ...over },
});
const no = (laneId: L): LaneResult<CombinedLaneRead> => ({ laneId, laneName: NAMES[laneId], state: "ok", value: { qualifies: false } });
const good = () => [ok("AA", copy()), ok("BB", copy())];

describe("pickCombined: the good case", () => {
  it("two qualifying companies with the same combo, lanes, sources, ready, same lines: shows the lines, the companies' names from the lane records and the EARLIEST summary time", () => {
    expect(pickCombined(good())).toEqual({
      state: "show",
      lines: ["Both companies have open items.", "Payroll runs Friday."],
      companies: [{ laneId: "AA", laneName: "Alpha Co" }, { laneId: "BB", laneName: "Beta Co" }],
      summaryAt: "2026-11-12T12:00:00Z",
    });
  });

  it("three companies, two qualify: the paragraph covers those two; the third (not qualifying) is not named", () => {
    const r = pickCombined([ok("AA", copy({}, ["AA", "CC"])), no("BB"), ok("CC", copy({}, ["AA", "CC"]))]);
    expect(r).toMatchObject({ state: "show", companies: [{ laneId: "AA" }, { laneId: "CC" }] });
    expect(JSON.stringify(r)).not.toContain("Beta Co");
  });

  it("T-323: a company that hides the Mail module (the shared eligibility says it does not qualify) is not in the set and not named; a paragraph stored when it still qualified is hidden (stale)", () => {
    const hidden = pickCombined([ok("AA", copy({}, ["AA", "BB"])), ok("BB", copy({}, ["AA", "BB"])), no("CC")]);
    expect(hidden).toMatchObject({ state: "show", companies: [{ laneId: "AA" }, { laneId: "BB" }] });
    expect(JSON.stringify(hidden)).not.toContain("Gamma Co");
    const c = () => copy({}, ["AA", "BB", "CC"]);
    expect(pickCombined([ok("AA", c()), ok("BB", c()), no("CC")])).toEqual({ state: "stale" });
  });

  it("three companies all qualifying and one paragraph over all three", () => {
    const c = () => copy({}, ["AA", "BB", "CC"]);
    expect(pickCombined([ok("AA", c()), ok("BB", c()), ok("CC", c())])).toMatchObject({ state: "show", summaryAt: "2026-11-12T12:00:00Z" });
  });

  it("the order of the results does not matter (the set is compared sorted)", () => {
    expect(pickCombined([...good()].reverse()).state).toBe("show");
  });

  it("does not change its input", () => {
    const input = good();
    const before = JSON.stringify(input);
    pickCombined(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("pickCombined: nothing, with a state for the card", () => {
  it("one qualifying company: none (a stored copy is not shown for a set that is no longer two companies)", () => {
    expect(pickCombined([ok("AA", copy()), no("BB")])).toEqual({ state: "none" });
    expect(pickCombined([ok("AA", copy())])).toEqual({ state: "none" });
    expect(pickCombined([])).toEqual({ state: "none" });
  });

  it("no copy at all: none", () => {
    expect(pickCombined([ok("AA", null), ok("BB", null)])).toEqual({ state: "none" });
  });

  it("a missing copy in one company: stale", () => {
    expect(pickCombined([ok("AA", copy()), ok("BB", null)])).toEqual({ state: "stale" });
  });

  it("a different combo id: stale", () => {
    expect(pickCombined([ok("AA", copy()), ok("BB", copy({ comboId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }))])).toEqual({ state: "stale" });
  });

  it("different lists of lanes in the copies: stale (compared element by element)", () => {
    expect(pickCombined([ok("AA", copy({}, ["AA", "BB"])), ok("BB", copy({}, ["BB", "CC"]))])).toEqual({ state: "stale" });
    expect(pickCombined([ok("AA", copy()), ok("BB", copy({ lanes: ["AA", "BB", "CC"], sourceIds: [ID.AA, ID.BB, ID.CC] }))])).toEqual({ state: "stale" });
  });

  it("different source ids in the copies: stale", () => {
    expect(pickCombined([ok("AA", copy()), ok("BB", copy({ sourceIds: [ID.AA, ID.CC] }))])).toEqual({ state: "stale" });
    expect(pickCombined([ok("AA", copy()), ok("BB", copy({ sourceIds: [ID.BB, ID.AA] }))])).toEqual({ state: "stale" });
  });

  it("a source id that is no longer the company's latest summary: stale (every copy agrees, so only the current summary says so)", () => {
    expect(pickCombined([ok("AA", copy()), ok("BB", copy(), { summaryId: "ffffffff-ffff-4fff-8fff-ffffffffffff" })])).toEqual({ state: "stale" });
    expect(pickCombined([ok("AA", copy(), { summaryId: "ffffffff-ffff-4fff-8fff-ffffffffffff" }), ok("BB", copy())])).toEqual({ state: "stale" });
  });

  it("the paragraph covers a SMALLER set than qualifies now (a new company qualifies): stale", () => {
    expect(pickCombined([ok("AA", copy()), ok("BB", copy()), ok("CC", null)])).toEqual({ state: "stale" });
    expect(pickCombined([ok("AA", copy()), ok("BB", copy()), ok("CC", copy({}, ["AA", "BB"]))])).toEqual({ state: "stale" }); // CC's own copy is for another set
  });

  it("the paragraph covers a LARGER set than qualifies now (a company stopped qualifying): stale, and that company is not named", () => {
    const c = () => copy({}, ["AA", "BB", "CC"]);
    const r = pickCombined([ok("AA", c()), ok("BB", c()), no("CC")]);
    expect(r).toEqual({ state: "stale" });
    expect(JSON.stringify(r)).not.toContain("Gamma");
  });

  it("copies with different lines: stale", () => {
    expect(pickCombined([ok("AA", copy()), ok("BB", copy({ lines: ["Something else."] }))])).toEqual({ state: "stale" });
  });

  it("a copy with no line is never shown", () => {
    expect(pickCombined([ok("AA", copy({ lines: [] })), ok("BB", copy({ lines: [] }))])).toEqual({ state: "stale" });
  });

  it("a failed copy in a matching set: failed (never a paragraph); a failed copy that does not match: stale", () => {
    const failed = (over: Partial<CombinedCopy> = {}) => copy({ status: "failed", lines: [], notes: ["timeout"], ...over });
    expect(pickCombined([ok("AA", failed()), ok("BB", failed())])).toEqual({ state: "failed" });
    expect(pickCombined([ok("AA", copy()), ok("BB", failed({}))])).toEqual({ state: "failed" }); // one ready copy and one failed copy is a failed set
    expect(pickCombined([ok("AA", failed()), ok("BB", failed({ comboId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }))])).toEqual({ state: "stale" });
    expect(pickCombined([ok("AA", failed()), ok("BB", failed(), { summaryId: "ffffffff-ffff-4fff-8fff-ffffffffffff" })])).toEqual({ state: "stale" });
  });

  it("a partial save (the second company's copy missing) shows nothing", () => {
    expect(pickCombined([ok("AA", copy()), ok("BB", null)]).state).not.toBe("show");
  });

  it("a company whose read failed makes the render unknown: none, never a paragraph over the rest", () => {
    expect(pickCombined([ok("AA", copy()), { laneId: "BB", laneName: "Beta Co", state: "unavailable" }])).toEqual({ state: "none" });
  });

  it("a company that is hidden or refused does not count as qualifying", () => {
    expect(pickCombined([ok("AA", copy()), { laneId: "BB", laneName: "Beta Co", state: "no_access" }])).toEqual({ state: "none" });
    expect(pickCombined([ok("AA", copy()), { laneId: "BB", laneName: "Beta Co", state: "hidden" }])).toEqual({ state: "none" });
  });

  it("the same company twice in the input: none (fail closed)", () => {
    expect(pickCombined([ok("AA", copy()), ok("AA", copy())])).toEqual({ state: "none" });
  });
});

describe("pickCombined: the two cross-lane cases of group-view 13.2", () => {
  it("lacks one company: a person in AA and BB but not CC. CC is in no input; no output, name list or line holds it, and a paragraph written for a set that included CC is not shown", () => {
    const r = pickCombined(good());
    expect(JSON.stringify(r)).not.toMatch(/CC|Gamma/);
    // a copy that names CC (written when the person still had it) does not match the person's two companies now
    const withCC = () => copy({}, ["AA", "BB", "CC"]);
    const stale = pickCombined([ok("AA", withCC()), ok("BB", withCC())]);
    expect(stale).toEqual({ state: "stale" });
    expect(JSON.stringify(stale)).not.toMatch(/CC|Gamma/);
  });

  it("lacks the mail view in one company: that company does not qualify (the reader says only `qualifies: false`); with two others the paragraph covers the two and never names it; with one other there is no paragraph", () => {
    const r = pickCombined([ok("AA", copy({}, ["AA", "CC"])), no("BB"), ok("CC", copy({}, ["AA", "CC"]))]);
    expect(r.state).toBe("show");
    expect(JSON.stringify(r)).not.toMatch(/BB|Beta/);
    expect(pickCombined([ok("AA", copy()), no("BB")])).toEqual({ state: "none" });
  });
});

describe("pickCombined is pure", () => {
  it("reads no clock, no environment and no storage", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(new URL("./group-merge.ts", import.meta.url), "utf8");
    const body = text.slice(text.indexOf("export function pickCombined"));
    expect(body).not.toMatch(/Date\.now|new Date\(\)|process\.env|localStorage|fetch\(/);
  });
});
