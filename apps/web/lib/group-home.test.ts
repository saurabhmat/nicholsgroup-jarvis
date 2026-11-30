// The fake-loader test (docs/specs/group-view.md 13.3, T-308 step 0): every per-company read of the group view goes through `perLane`, which takes the group's MEMBERS, calls the
// loader once per member with exactly that member's lane id, and never with a lane the person can open but that is not a member, "group", an array or undefined.
// tests/group-structure.test.ts fails when lib/group-home*.ts exists without this file. Later sections add their own loaders to the section table at the bottom.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

// The PUBLIC readers use the real dependencies, so for their tests the per-company modules are replaced by forwarders to `live.deps` (the same recording fakes the `...With` tests inject), and
// the real `loadGroup` runs on a faked guards/session/setting. The `...With` forms below take their fakes directly and do not touch these.
const live = vi.hoisted(() => ({ deps: null as unknown as Record<string, (...a: unknown[]) => unknown>, lanes: [] as unknown[] }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("./group-setting", () => ({ readGroupSetting: () => ({ name: "Sample Group", lanes: ["AA", "BB"] }) }));
vi.mock("./guards", () => ({ guards: async () => ({ ...((await live.deps.guards?.()) as object), listLanes: async () => live.lanes, requireSession: async () => ({ userId: "u1" }) }) }));
vi.mock("./lane-modules", () => ({ laneGate: (...a: unknown[]) => live.deps.laneGate?.(...a) }));
vi.mock("./first-name", () => ({ firstNameFor: (...a: unknown[]) => live.deps.firstNameFor?.(...a) }));
vi.mock("./approvals-count", () => ({ waitingCount: (...a: unknown[]) => live.deps.waitingCount?.(...a) }));
vi.mock("./home-finance", async (importActual) => ({ ...(await importActual<typeof import("./home-finance")>()), homeFinanceFor: (...a: unknown[]) => live.deps.homeFinanceFor?.(...a), hasFinanceView: (...a: unknown[]) => live.deps.hasFinanceView?.(...a) }));
vi.mock("./briefing", async (importActual) => ({ ...(await importActual<typeof import("./briefing")>()), briefingFor: (...a: unknown[]) => live.deps.briefingFor?.(...a), latestBriefing: (...a: unknown[]) => live.deps.latestBriefing?.(...a) }));
import { dayWindow } from "@nichols/briefing/domain";
import { eventsWindow } from "./briefing";
import { AuthError } from "@nichols/core/auth";
import type { LaneGate } from "./lane-modules";
import { LANE_CODE, groupFirstName, groupFirstNameWith, hiddenLane, noAccessLane, okLane, perLane, readApprovals, readApprovalsWith, readBriefings, readBriefingsWith, readFinance, readFinanceWith, settled, type GroupDeps, type GroupMember } from "./group-home";
import { HOME_TZ } from "./home-tz";
import { isLoadedGroup, loadGroup } from "./group-page";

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

  it("a reader's answer can never override which company a result belongs to", async () => {
    const out = await settled(perLane(group, "t", async () => ({ state: "ok", value: 1, laneId: "BB", laneName: "Forged" }) as never));
    expect(out.map((r) => [r.laneId, r.laneName])).toEqual([["AA", "First Co"], ["BB", "Second Co"]]);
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

// ---------------------------------------------------------------------------------------------------------------- the section table: every per-company loader, faked
// Each loader the group Home calls is replaced by a recording fake. `fakeDeps` gives each lane its own client object, so a call that crossed lanes would show up as the wrong client.

const allVisible: LaneGate = { limited: false, visible: () => true, newsShown: true };
const BRIEF = (laneId: string, over: Record<string, unknown> = {}) => ({ laneId, viewerTz: HOME_TZ, mail: { access: true as const, attention: [], more: 0, fresh: [], stillWaiting: [], money: [], mailboxOf: {} }, coverage: [], coverageLine: "", calendar: { access: true as const, today: [], ahead: [], owners: [] }, config: {}, mailboxes: [], ...over });

function fakeDeps(over: Partial<GroupDeps> = {}) {
  const calls = {
    requireLane: [] as unknown[][],
    requireRole: [] as unknown[][],
    laneGate: [] as unknown[][],
    briefingFor: [] as unknown[][],
    latestBriefing: [] as unknown[][],
    firstNameFor: [] as unknown[][],
    waitingCount: [] as unknown[][],
    homeFinanceFor: [] as unknown[][],
    hasFinanceView: [] as unknown[][],
  };
  const client = (laneId: string) => ({ marker: `client:${laneId}` });
  const g = {
    requireLane: async (...a: unknown[]) => {
      calls.requireLane.push(a);
      return { client: client(a[0] as string), session: { userId: "u1" }, laneId: a[0] };
    },
    requireRole: async (...a: unknown[]) => {
      calls.requireRole.push(a);
      if (a[0] === "BB") throw new AuthError("forbidden");
      return { client: client(a[0] as string) };
    },
  };
  const deps = {
    guards: async () => g,
    firstNameFor: async (...a: unknown[]) => (calls.firstNameFor.push(a), "Sam"),
    laneGate: async (...a: unknown[]) => (calls.laneGate.push(a), allVisible),
    briefingFor: async (...a: unknown[]) => (calls.briefingFor.push(a), BRIEF(a[1] as string)),
    latestBriefing: async (...a: unknown[]) => (calls.latestBriefing.push(a), null),
    waitingCount: async (...a: unknown[]) => (calls.waitingCount.push(a), a[1] === "AA" ? 2 : 0),
    homeFinanceFor: async (...a: unknown[]) => (calls.homeFinanceFor.push(a), { state: "not_connected", lastSyncAt: null }),
    hasFinanceView: async (...a: unknown[]) => (calls.hasFinanceView.push(a), a[1] === "AA"),
    ...over,
  } as unknown as GroupDeps;
  return { deps, calls };
}
const NOW = new Date("2026-11-12T15:00:00Z");
// The lane id is the first argument of every loader except briefingFor and latestBriefing, which take the company's client first.
const lanesOf = (calls: unknown[][], laneIndex = 0) => calls.map((c) => c[laneIndex]);

describe("readBriefingsWith: briefingFor and latestBriefing, once per member, with that member's own client", () => {
  it("every loader is called exactly once per member, with exactly that member's lane id (and its own client), the shared instant and zone; never a lane outside the members, 'group', an array or undefined", async () => {
    const { deps, calls } = fakeDeps();
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    for (const [name, list] of Object.entries(calls)) {
      if (["firstNameFor", "waitingCount", "homeFinanceFor", "hasFinanceView"].includes(name)) continue;
      const laneArgs = lanesOf(list, name === "briefingFor" || name === "latestBriefing" ? 1 : 0);
      expect([...laneArgs].sort(), name).toEqual(["AA", "BB"]);
      for (const l of laneArgs) {
        expect(typeof l, name).toBe("string");
        expect(l, name).not.toBe("group");
        expect(l, name).not.toBe("CC");
        expect(l, name).not.toBeUndefined();
      }
    }
    // The two briefing reads get the company's OWN client, and the same instant and zone.
    for (const c of calls.briefingFor) {
      expect(c[0]).toEqual({ marker: `client:${String(c[1])}` });
      expect(c[2]).toBe(NOW);
      expect(c[3]).toBe("America/New_York");
      expect(c).toHaveLength(4);
    }
    for (const c of calls.latestBriefing) {
      expect(c[0]).toEqual({ marker: `client:${String(c[1])}` });
      expect(c).toHaveLength(2);
    }
    expect(calls.requireRole.every((c) => JSON.stringify(c[1]) === JSON.stringify(["owner", "admin_technical"]))).toBe(true);
  });

  it("a person with a third company outside the group: that company is never read", async () => {
    const { deps, calls } = fakeDeps();
    await settled(readBriefingsWith({ members: group.members }, NOW, deps));
    expect(JSON.stringify(calls)).not.toContain("CC");
  });

  it("the value says whether the company is admin (its own role answer) and which parts it shows", async () => {
    const { deps } = fakeDeps();
    const [a, b] = await settled(readBriefingsWith(group, NOW, deps));
    expect(a).toMatchObject({ laneId: "AA", state: "ok", value: { isAdmin: true, mailShown: true, calendarShown: true } });
    expect(b).toMatchObject({ laneId: "BB", state: "ok", value: { isAdmin: false } }); // BB's role check refused: that answer is BB's alone
  });

  it("a company that hides Mail and Calendar is hidden and nothing else of it is read; the other company is complete", async () => {
    const { deps, calls } = fakeDeps({
      laneGate: async (id: string) => (id === "AA" ? { limited: true, visible: (m: string) => m !== "comms" && m !== "calendar", newsShown: false } : allVisible),
    });
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(lanesOf(calls.briefingFor, 1)).toEqual(["BB"]);
    expect(lanesOf(calls.requireLane)).toEqual(["BB"]);
  });

  it("a company that hides only Calendar keeps its mail and shows no calendar (and the reverse)", async () => {
    const { deps } = fakeDeps({ laneGate: async () => ({ limited: true, visible: (m: string) => m !== "calendar", newsShown: false }) });
    const [a] = await settled(readBriefingsWith({ members: [members[0] as GroupMember] }, NOW, deps));
    expect(a).toMatchObject({ state: "ok", value: { mailShown: true, calendarShown: false, calendar: { access: false } } });
    const { deps: d2 } = fakeDeps({ laneGate: async () => ({ limited: true, visible: (m: string) => m !== "comms", newsShown: false }) });
    const [b] = await settled(readBriefingsWith({ members: [members[0] as GroupMember] }, NOW, d2));
    expect(b).toMatchObject({ state: "ok", value: { mailShown: false, calendarShown: true, mail: { access: false } } });
  });

  it("refused mid-request: requireLane rejects for one company after it was listed; that company contributes nothing and the other is complete (spec 13.2 test 3)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps, calls } = fakeDeps();
    const g = await deps.guards();
    const real = g.requireLane.bind(g);
    (g as { requireLane: unknown }).requireLane = async (id: string) => {
      if (id === "BB") throw new AuthError("forbidden");
      return real(id);
    };
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out.map((r) => r.state)).toEqual(["ok", "no_access"]);
    expect(lanesOf(calls.briefingFor, 1)).toEqual(["AA"]);
  });

  it("an outage in one company (its briefing view says unavailable) is that company's unavailable; the other company is complete", async () => {
    const { deps } = fakeDeps({ briefingFor: async (_c: unknown, id: string) => BRIEF(id, id === "AA" ? { unavailable: true } : {}) } as unknown as Partial<GroupDeps>);
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out.map((r) => r.state)).toEqual(["unavailable", "ok"]);
  });

  it("a loader that throws is that company's unavailable (logged by lane id and section only)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakeDeps({ latestBriefing: async (_c: unknown, id: string) => { if (id === "BB") throw new TypeError("secret subject"); return null; } } as unknown as Partial<GroupDeps>);
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out.map((r) => r.state)).toEqual(["ok", "unavailable"]);
    expect(warn.mock.calls).toEqual([["[group] section unavailable", { laneId: "BB", section: "briefing", error: "TypeError" }]]);
  });
});

describe("groupFirstNameWith: one read, through the first member only", () => {
  it("firstNameFor is called once, with the first member's lane id", async () => {
    const { deps, calls } = fakeDeps();
    expect(await groupFirstNameWith(group, deps)).toBe("Sam");
    expect(calls.firstNameFor).toHaveLength(1);
    expect(calls.firstNameFor[0]?.[1]).toBe("AA");
  });
  it("no member, or an unreadable name: undefined", async () => {
    const { deps, calls } = fakeDeps();
    expect(await groupFirstNameWith({ members: [] }, deps)).toBeUndefined();
    expect(calls.firstNameFor).toHaveLength(0);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps: bad } = fakeDeps({ firstNameFor: async () => { throw new Error("x"); } } as unknown as Partial<GroupDeps>);
    expect(await groupFirstNameWith(group, bad)).toBeUndefined();
  });
});

describe("readApprovalsWith: waitingCount once per member with that member's lane id", () => {
  it("called once per member with the guards and exactly that member's lane id; never a lane outside the members, 'group', an array or undefined", async () => {
    const { deps, calls } = fakeDeps();
    const out = await settled(readApprovalsWith(group, deps));
    expect(out).toEqual([{ laneId: "AA", laneName: "First Co", state: "ok", value: 2 }, { laneId: "BB", laneName: "Second Co", state: "ok", value: 0 }]);
    expect(calls.waitingCount.map((c) => c[1])).toEqual(["AA", "BB"]);
    for (const c of calls.waitingCount) {
      expect(c).toHaveLength(2);
      expect(typeof c[1]).toBe("string");
      expect(c[1]).not.toBe("group");
      expect(c[1]).not.toBe("CC");
    }
    expect(calls.laneGate.map((c) => c[0]).sort()).toEqual(["AA", "BB"]);
  });
  it("a company that hides Approvals is hidden and its count is never read; the other is complete", async () => {
    const { deps, calls } = fakeDeps({ laneGate: async (id: string) => (id === "AA" ? { limited: true, visible: (m: string) => m !== "approvals", newsShown: false } : allVisible) });
    const out = await settled(readApprovalsWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(calls.waitingCount.map((c) => c[1])).toEqual(["BB"]);
  });
  it("one company's read failing is that company's unavailable and does not touch the other", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakeDeps({ waitingCount: async (_g: unknown, id: string) => { if (id === "AA") throw new Error("x"); return 3; } } as unknown as Partial<GroupDeps>);
    const out = await settled(readApprovalsWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["unavailable", "ok"]);
    expect(out[1]).toMatchObject({ value: 3 });
  });
});

describe("readFinanceWith: homeFinanceFor once per member with that member's lane id", () => {
  it("called once per member with the guards and exactly that member's lane id; never a lane outside the members, 'group', an array or undefined; the detail read is not made", async () => {
    const { deps, calls } = fakeDeps();
    const out = await settled(readFinanceWith(group, deps));
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    expect(calls.homeFinanceFor.map((c) => c[1])).toEqual(["AA", "BB"]);
    for (const c of calls.homeFinanceFor) {
      expect(c).toHaveLength(2);
      expect(typeof c[1]).toBe("string");
      expect(c[1]).not.toBe("group");
      expect(c[1]).not.toBe("CC");
    }
    expect(calls.hasFinanceView).toEqual([]); // only asked during an outage
    // The company's own role answer: requireRole is called exactly once per member, with exactly that member's lane id and the two admin roles, never a lane outside the members or "group".
    expect(lanesOf(calls.requireRole)).toEqual(["AA", "BB"]);
    expect(calls.requireRole.every((c) => c.length === 2 && JSON.stringify(c[1]) === JSON.stringify(["owner", "admin_technical"]))).toBe(true);
    expect(lanesOf(calls.laneGate)).toEqual(["AA", "BB"]);
    expect(lanesOf(calls.requireLane)).toEqual([]); // finance opens no company through requireLane
  });
  it("a company that hides Finance is hidden and not read; the other is complete", async () => {
    const { deps, calls } = fakeDeps({ laneGate: async (id: string) => (id === "AA" ? { limited: true, visible: (m: string) => m !== "finance", newsShown: false } : allVisible) });
    const out = await settled(readFinanceWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(calls.homeFinanceFor.map((c) => c[1])).toEqual(["BB"]);
  });
  it("a role without the finance view (no_access) is no_access, and an outage is shown only to a holder of the view (hasFinanceView, asked for THAT company)", async () => {
    const { deps, calls } = fakeDeps({ homeFinanceFor: async (_g: unknown, id: string) => (id === "AA" ? { state: "no_access" } : { state: "unavailable" }) } as unknown as Partial<GroupDeps>);
    const out = await settled(readFinanceWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["no_access", "no_access"]); // BB: unavailable, and the fake says the caller has no finance view in BB
    expect(calls.hasFinanceView.map((c) => c[1])).toEqual(["BB"]);
    const { deps: d2 } = fakeDeps({ homeFinanceFor: async () => ({ state: "unavailable" }), hasFinanceView: async (_g: unknown, id: string) => id === "BB" } as unknown as Partial<GroupDeps>);
    const out2 = await settled(readFinanceWith(group, d2));
    expect(out2.map((r) => r.state)).toEqual(["no_access", "ok"]);
  });
  it("one company's read failing is that company's unavailable and the other is complete", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakeDeps({ homeFinanceFor: async (_g: unknown, id: string) => { if (id === "BB") throw new Error("x"); return { state: "not_connected", lastSyncAt: null }; } } as unknown as Partial<GroupDeps>);
    const out = await settled(readFinanceWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["ok", "unavailable"]);
  });
  it("the value carries that company's own admin answer", async () => {
    const { deps } = fakeDeps();
    const [a, b] = await settled(readFinanceWith(group, deps));
    expect(a).toMatchObject({ value: { isAdmin: true } });
    expect(b).toMatchObject({ value: { isAdmin: false } });
  });
});

describe("readBriefingsWith keeps which parts a failed company shows", () => {
  it("a whole-read failure carries the gate's flags (mail and calendar), so each section draws a line only for a company that belongs to it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakeDeps({
      laneGate: async (id: string) => ({ limited: true, visible: (m: string) => (id === "AA" ? m === "comms" : m === "calendar"), newsShown: false }),
      briefingFor: async () => { throw new Error("x"); },
    } as unknown as Partial<GroupDeps>);
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out).toEqual([
      { laneId: "AA", laneName: "First Co", state: "unavailable", shown: { mail: true, calendar: false } },
      { laneId: "BB", laneName: "Second Co", state: "unavailable", shown: { mail: false, calendar: true } },
    ]);
  });
  it("an outage view (briefingFor's own swallow) keeps the flags too", async () => {
    const { deps } = fakeDeps({ briefingFor: async (_c: unknown, id: string) => BRIEF(id, { unavailable: true }) } as unknown as Partial<GroupDeps>);
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out.every((r) => r.state === "unavailable" && r.shown?.mail === true && r.shown.calendar === true)).toBe(true);
  });
  it("a partial outage (mail or calendar part) stays on the value: the company is ok and the part says unavailable", async () => {
    const { deps } = fakeDeps({ briefingFor: async (_c: unknown, id: string) => BRIEF(id, { mail: { access: false, unavailable: true }, calendar: { access: false, unavailable: true } }) } as unknown as Partial<GroupDeps>);
    const [a] = await settled(readBriefingsWith(group, NOW, deps));
    expect(a).toMatchObject({ state: "ok", value: { mail: { access: false, unavailable: true }, calendar: { access: false, unavailable: true } } });
  });
});

// The group's day window is company Home's: both pass the SAME exported zone to the same window function (review item 6).
describe("the group's day window equals company Home's, across DST changes", () => {
  it("company Home and the group import the one HOME_TZ (no second private copy)", () => {
    const home = readFileSync(`${__dirname}/../components/home-page.tsx`, "utf8");
    expect(home).toMatch(/import \{ HOME_TZ \} from "@\/lib\/home-tz"/);
    expect(home).not.toMatch(/const HOME_TZ\s*=/);
    expect(readFileSync(`${__dirname}/group-home.ts`, "utf8")).toMatch(/import \{ HOME_TZ \} from "\.\/home-tz"/);
    expect(HOME_TZ).toBe("America/New_York");
  });
  it("readBriefings hands briefingFor the same zone and instant company Home does, and the window it computes is identical on 2026-03-08 (23 h) and 2026-11-01 (25 h)", async () => {
    for (const [iso, hours] of [["2026-03-08T15:00:00Z", 23], ["2026-03-08T06:30:00Z", 23], ["2026-11-01T15:00:00Z", 25], ["2026-11-01T04:30:00Z", 25], ["2026-11-12T15:00:00Z", 24]] as const) {
      const now = new Date(iso);
      const { deps, calls } = fakeDeps();
      await settled(readBriefingsWith(group, now, deps));
      const groupTz = calls.briefingFor[0]?.[3] as string;
      const groupWindow = dayWindow(now, groupTz);
      const homeWindow = dayWindow(now, HOME_TZ); // what loadBriefing computes for company Home (viewerTz = HOME_TZ)
      expect(groupWindow, iso).toEqual(homeWindow);
      expect((groupWindow.to.getTime() - groupWindow.from.getTime()) / 3_600_000, iso).toBe(hours);
      expect(eventsWindow(groupWindow.from, groupWindow.to)).toEqual(eventsWindow(homeWindow.from, homeWindow.to));
      expect(calls.briefingFor.every((c) => c[2] === now && c[3] === HOME_TZ)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- the PUBLIC readers (S1): only the object loadGroup() returned
// `loadGroup` is the real one on a faked session. `React.cache` outside a request does not memoise in vitest (each call returns a NEW object); that is fine for the set, because
// every object loadGroup returns is added to it before it is returned (asserted below).

async function loadedGroup(deps: GroupDeps) {
  live.deps = deps as unknown as typeof live.deps;
  live.lanes = group.lanes.map((l) => ({ ...l, dataPlane: "core" }));
  return loadGroup();
}

describe("loadGroup's result is the only thing the public readers accept", () => {
  it("every object loadGroup returns is accepted by isLoadedGroup; copies, hand-built lists and non-objects are not", async () => {
    const { deps } = fakeDeps();
    const a = await loadedGroup(deps);
    const b = await loadedGroup(deps); // outside a request React.cache does not memoise: a second object, also in the set
    expect(isLoadedGroup(a)).toBe(true);
    expect(isLoadedGroup(b)).toBe(true);
    expect(a.members.map((m) => m.laneId)).toEqual(["AA", "BB"]);
    for (const x of [{ ...a }, { members: a.members }, { members: a.lanes }, Object.create(a), structuredClone(a), null, undefined, "AA", 1, [a]]) expect(isLoadedGroup(x)).toBe(false);
  });

  it.each([
    ["readBriefings", (g: never) => readBriefings(g, NOW)],
    ["readApprovals", (g: never) => readApprovals(g)],
    ["readFinance", (g: never) => readFinance(g)],
    ["groupFirstName", (g: never) => groupFirstName(g)],
  ] as const)("%s throws (never an empty list) for a hand-built list, a spread copy and the wider lane list, and calls no loader", async (name, run) => {
    const { deps, calls } = fakeDeps();
    const g = await loadedGroup(deps);
    for (const bad of [{ members: [{ laneId: "AA", name: "x" }] }, { ...g }, { members: g.lanes }, { members: g.members }, null, undefined, "AA"]) {
      // readers are sync for the lists and async for the name: either way the call must fail with the fixed message
      await expect(Promise.resolve().then(() => run(bad as never) as unknown), `${name} ${JSON.stringify(bad)?.slice(0, 40)}`).rejects.toThrow("group readers take the object loadGroup() returned");
    }
    expect(Object.values(calls).flat()).toEqual([]);
  });

  it("the loaded group cannot be changed after the check: the object, both lists and every entry are frozen, each way of changing it throws, and the readers still read only its members", async () => {
    const { deps, calls } = fakeDeps();
    const g = await loadedGroup(deps);
    const open = g as unknown as { members: { laneId: string; name: string }[]; lanes: { laneId: string; name: string }[]; name: string };
    expect([g, g.members, g.lanes, ...g.members, ...g.lanes].every((x) => Object.isFrozen(x))).toBe(true);
    expect(g.lanes.map((l) => l.laneId)).toContain("CC"); // the wider list holds a company outside the group
    const changes: [string, () => unknown][] = [
      ["members = lanes", () => (open.members = open.lanes)],
      ["members.push", () => open.members.push({ laneId: "CC", name: "x" })],
      ["members.splice", () => open.members.splice(0, 1, ...open.lanes)],
      ["members[0] =", () => (open.members[0] = { laneId: "CC", name: "x" })],
      ["members[0].laneId =", () => ((open.members[0] as { laneId: string }).laneId = "CC")],
      ["Object.assign", () => Object.assign(open, { members: open.lanes })],
      ["defineProperty", () => Object.defineProperty(open, "members", { get: () => open.lanes })],
      ["name =", () => (open.name = "x")],
    ];
    for (const [what, change] of changes) expect(change, what).toThrow(TypeError);
    expect(g.members.map((m) => m.laneId)).toEqual(["AA", "BB"]);
    await settled(readFinance(g));
    await settled(readApprovals(g));
    expect(isLoadedGroup(g)).toBe(true);
    const laneArgs = Object.values(calls).flat(2).filter((a): a is string => typeof a === "string" && /^[A-Z]{1,8}$/.test(a));
    expect(laneArgs.length).toBeGreaterThan(0);
    expect(new Set(laneArgs)).toEqual(new Set(["AA", "BB"])); // every loader was asked for the two members only, never the third company
  });

  it("the refusal names no company", async () => {
    const { deps } = fakeDeps();
    await loadedGroup(deps);
    try {
      readApprovals({ members: [{ laneId: "AA", name: "First Co" }] } as never);
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toBe("group readers take the object loadGroup() returned");
      expect((e as Error).message).not.toMatch(/First Co|AA|Sample Group/);
    }
  });
});

describe("readBriefings (public): once per member, for the object loadGroup returned", () => {
  it("calls briefingFor and latestBriefing once per member with that member's lane id, never CC (a company outside the group), and answers one result per member", async () => {
    const { deps, calls } = fakeDeps();
    const g = await loadedGroup(deps);
    const out = await settled(readBriefings(g, NOW));
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    expect(lanesOf(calls.briefingFor, 1)).toEqual(["AA", "BB"]);
    expect(lanesOf(calls.latestBriefing, 1)).toEqual(["AA", "BB"]);
    expect(calls.briefingFor.every((c) => c[2] === NOW && c[3] === HOME_TZ)).toBe(true);
  });
});
describe("groupFirstName (public): once, through the first member only", () => {
  it("reads the name once, on the first member's lane", async () => {
    const { deps, calls } = fakeDeps();
    const g = await loadedGroup(deps);
    expect(await groupFirstName(g)).toBe("Sam");
    expect(lanesOf(calls.firstNameFor, 1)).toEqual(["AA"]);
  });
});
describe("readApprovals (public): waitingCount once per member with that member's lane id", () => {
  it("one count per member, in member order", async () => {
    const { deps, calls } = fakeDeps();
    const g = await loadedGroup(deps);
    const out = await settled(readApprovals(g));
    expect(out.map((r) => [r.laneId, r.state === "ok" ? r.value : null])).toEqual([["AA", 2], ["BB", 0]]);
    expect(lanesOf(calls.waitingCount, 1)).toEqual(["AA", "BB"]);
  });
});
describe("readFinance (public): homeFinanceFor once per member with that member's lane id", () => {
  it("one finance read per member, never a lane outside the members", async () => {
    const { deps, calls } = fakeDeps();
    const g = await loadedGroup(deps);
    const out = await settled(readFinance(g));
    expect(out.map((r) => r.laneId)).toEqual(["AA", "BB"]);
    expect(lanesOf(calls.homeFinanceFor, 1)).toEqual(["AA", "BB"]);
    expect(lanesOf(calls.homeFinanceFor, 1)).not.toContain("CC");
  });
});
