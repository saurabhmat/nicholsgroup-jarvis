// The fake-loader test (docs/specs/group-view.md 13.3, T-308 step 0): every per-company read of the group view goes through `perLane`, which takes the group's MEMBERS, calls the
// loader once per member with exactly that member's lane id, and never with a lane the person can open but that is not a member, "group", an array or undefined.
// tests/group-structure.test.ts fails when lib/group-home*.ts exists without this file. Later sections add their own loaders to the section table at the bottom.
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { LANE_CODE, hiddenLane, noAccessLane, okLane, perLane, settled, type GroupMember } from "./group-home";

const members: GroupMember[] = [
  { laneId: "AA", name: "First Co" },
  { laneId: "BB", name: "Second Co" },
];
// What loadGroup() returns: members are the group; `lanes` is everything the person can open (a third company that is NOT in the group).
const group = { name: "Sample Group", members, lanes: [...members, { laneId: "CC", name: "Third Co", dataPlane: "core" as const }] };

afterEach(() => vi.restoreAllMocks());

describe("perLane", () => {
  it("calls the loader once per member with exactly that member's lane id, never a lane outside the members, never 'group', an array or undefined", async () => {
    const loader = vi.fn(async (laneId: string) => okLane(`value:${laneId}`));
    const out = await settled(perLane(group, "t", loader));
    expect(loader.mock.calls).toEqual([["AA"], ["BB"]]);
    expect(out.map((r) => r.laneId)).toEqual(["AA", "BB"]);
    for (const [arg, ...rest] of loader.mock.calls) {
      expect(typeof arg).toBe("string");
      expect(rest).toEqual([]);
      expect(arg).not.toBe("group");
      expect(arg).not.toBe("CC");
    }
  });

  it("each result carries its own company (code and name from the member record)", async () => {
    const out = await settled(perLane(group, "t", async (id) => okLane(id.toLowerCase())));
    expect(out).toEqual([
      { laneId: "AA", laneName: "First Co", state: "ok", value: "aa" },
      { laneId: "BB", laneName: "Second Co", state: "ok", value: "bb" },
    ]);
  });

  it("a member whose code is not a plain lane code is never read", async () => {
    const loader = vi.fn(async () => okLane(1));
    const bad = { members: [{ laneId: "group", name: "x" }, { laneId: undefined as unknown as string, name: "y" }, { laneId: ["AA"] as unknown as string, name: "z" }, { laneId: "AA ", name: "w" }, { laneId: "aa", name: "v" }] };
    const out = await settled(perLane(bad, "t", loader));
    expect(loader).not.toHaveBeenCalled();
    expect(out.map((r) => r.state)).toEqual(["unavailable", "unavailable", "unavailable", "unavailable", "unavailable"]);
  });

  it("the lane-code rule is the router's (upper-case letters, 1 to 8)", () => {
    for (const ok of ["A", "NC", "PKG", "ABCDEFGH"]) expect(LANE_CODE.test(ok), ok).toBe(true);
    for (const no of ["group", "Group", "", "ABCDEFGHI", "A1", "A B", "A,B"]) expect(LANE_CODE.test(no), no).toBe(false);
  });

  it("one company failing never hides or delays another; the failing one is unavailable and logged with the lane id, the section and an error kind only", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const out = await settled(
      perLane(group, "attention", async (id) => {
        if (id === "AA") throw new Error("secret subject line and 12,345.67");
        return okLane(id);
      }),
    );
    expect(out[0]).toEqual({ laneId: "AA", laneName: "First Co", state: "unavailable" });
    expect(out[1]).toEqual({ laneId: "BB", laneName: "Second Co", state: "ok", value: "BB" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual(["[group] section unavailable", { laneId: "AA", section: "attention", error: "Error" }]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|12,345|Sample Group|First Co/);
  });

  it("a refused lane check (AuthError) is that company's no_access, the other company is complete", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const out = await settled(
      perLane(group, "t", async (id) => {
        if (id === "BB") throw new AuthError("forbidden");
        return okLane(id);
      }),
    );
    expect(out.map((r) => r.state)).toEqual(["ok", "no_access"]);
  });

  it("hidden and no_access outcomes pass through as that company's state", async () => {
    const out = await settled(perLane(group, "t", async (id) => (id === "AA" ? hiddenLane : noAccessLane)));
    expect(out.map((r) => r.state)).toEqual(["hidden", "no_access"]);
  });

  it("a slow company does not delay a fast one (each member is its own promise)", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const results = perLane(group, "t", async (id) => {
      if (id === "AA") await gate;
      return okLane(id);
    });
    expect((await results[1])?.state).toBe("ok"); // BB answered while AA is still waiting
    release();
    expect((await results[0])?.state).toBe("ok");
  });

  it("a group with no members reads nothing", async () => {
    const loader = vi.fn(async () => okLane(1));
    expect(await settled(perLane({ members: [] }, "t", loader))).toEqual([]);
    expect(loader).not.toHaveBeenCalled();
  });
});
