// T-306 (spec 6.3, 13.2 tests 4 and 5, 16 tests 1 - 3): which companies make up the group. Synthetic lanes only.
import { describe, expect, it } from "vitest";
import type { LaneSummary } from "@nichols/core/lanes";
import { groupLanes } from "@/lib/group-lanes";

const AA: LaneSummary = { laneId: "AA", name: "Alpha Co", dataPlane: "core" };
const BB: LaneSummary = { laneId: "BB", name: "Beta Co", dataPlane: "core" };
const CC: LaneSummary = { laneId: "CC", name: "Gamma Co", dataPlane: "core" };
const NL_LIKE: LaneSummary = { laneId: "NL", name: "Separate Plane Co", dataPlane: "nl" };
const ON = { name: "Sample Group", lanes: null };

describe("groupLanes", () => {
  it("name unset: no group, whatever the person can open", () => {
    expect(groupLanes([AA, BB], { name: null, lanes: null })).toBeNull();
    expect(groupLanes([AA, BB], { name: "   ", lanes: null })).toBeNull();
  });

  it("one company: no group (a person with one company never sees the option)", () => {
    expect(groupLanes([BB], ON)).toBeNull();
    expect(groupLanes([], ON)).toBeNull();
  });

  it("two companies: the group, in the order of the list", () => {
    expect(groupLanes([AA, BB], ON)).toEqual({ name: "Sample Group", members: [AA, BB] });
    expect(groupLanes([AA, BB, CC], ON)?.members.map((m) => m.laneId)).toEqual(["AA", "BB", "CC"]);
  });

  it("an entry on the separate data plane is dropped, by plane and not by code", () => {
    expect(groupLanes([AA, BB, NL_LIKE], ON)?.members).toEqual([AA, BB]);
    expect(groupLanes([AA, NL_LIKE], ON)).toBeNull(); // only one core company left
    // the same code on the core plane would be a normal member: the exclusion is the plane
    expect(groupLanes([AA, { ...NL_LIKE, dataPlane: "core" }], ON)?.members).toHaveLength(2);
  });

  it("GROUP_VIEW_LANES=NL,BB gives no NL (it is not on the core plane) and, with one left, no group", () => {
    expect(groupLanes([AA, BB, NL_LIKE], { name: "Sample Group", lanes: ["NL", "BB"] })).toBeNull();
    expect(groupLanes([AA, BB, NL_LIKE], { name: "Sample Group", lanes: ["NL", "BB", "AA"] })?.members).toEqual([AA, BB]);
  });

  it("the list narrows: a listed company that is not configured is left out", () => {
    expect(groupLanes([AA, BB, CC], { name: "Sample Group", lanes: ["AA", "CC"] })?.members).toEqual([AA, CC]);
    expect(groupLanes([AA, BB, CC], { name: "Sample Group", lanes: ["CC"] })).toBeNull();
  });

  it("the list never widens: a configured code the person cannot open adds nothing", () => {
    expect(groupLanes([AA, BB], { name: "Sample Group", lanes: ["AA", "BB", "CC", "ZZ"] })?.members).toEqual([AA, BB]);
    expect(groupLanes([AA], { name: "Sample Group", lanes: ["AA", "CC"] })).toBeNull();
  });

  it("does not change its input", () => {
    const listed = [AA, BB, NL_LIKE];
    groupLanes(listed, ON);
    expect(listed).toEqual([AA, BB, NL_LIKE]);
  });
});
