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
vi.mock("./lane-modules", () => ({ laneGate: (...a: unknown[]) => live.deps.laneGate?.(...a), emailWriteAllowed: (...a: unknown[]) => live.deps.emailWriteAllowed?.(...a) }));
vi.mock("./reply-microsoft-rows", () => ({ replyableMicrosoftConnections: (_deps: unknown, ...a: unknown[]) => live.deps.microsoftReplyable?.(...a) }));
vi.mock("@nichols/approvals/wire", () => ({ approvalsDeps: { marker: "approvals-deps" } }));
vi.mock("./first-name", () => ({ firstNameFor: (...a: unknown[]) => live.deps.firstNameFor?.(...a) }));
vi.mock("./approvals-count", () => ({ waitingCount: (...a: unknown[]) => live.deps.waitingCount?.(...a) }));
vi.mock("./home-finance", async (importActual) => ({ ...(await importActual<typeof import("./home-finance")>()), homeFinanceFor: (...a: unknown[]) => live.deps.homeFinanceFor?.(...a), hasFinanceView: (...a: unknown[]) => live.deps.hasFinanceView?.(...a) }));
vi.mock("./briefing", async (importActual) => ({ ...(await importActual<typeof import("./briefing")>()), briefingFor: (...a: unknown[]) => live.deps.briefingFor?.(...a), latestBriefing: (...a: unknown[]) => live.deps.latestBriefing?.(...a) }));
vi.mock("./inbox", async (importActual) => ({ ...(await importActual<typeof import("./inbox")>()), inboxFor: (...a: unknown[]) => live.deps.inboxFor?.(...a), waitingFor: (...a: unknown[]) => live.deps.waitingFor?.(...a) }));
vi.mock("./home-finance-detail", async (importActual) => ({ ...(await importActual<typeof import("./home-finance-detail")>()), homeFinanceDetailFor: (...a: unknown[]) => live.deps.homeFinanceDetailFor?.(...a) }));
vi.mock("./finance-page", async (importActual) => ({ ...(await importActual<typeof import("./finance-page")>()), financePnlFor: (...a: unknown[]) => live.deps.financePnlFor?.(...a), financeOverviewFor: (...a: unknown[]) => live.deps.financeOverviewFor?.(...a) }));
vi.mock("./calendar-page", async (importActual) => ({ ...(await importActual<typeof import("./calendar-page")>()), calendarFor: (...a: unknown[]) => live.deps.calendarFor?.(...a) }));
vi.mock("./teams-chats", async (importActual) => ({ ...(await importActual<typeof import("./teams-chats")>()), loadChatLists: (...a: unknown[]) => live.deps.loadChatLists?.(...a) }));
vi.mock("./teams-connection", async (importActual) => ({ ...(await importActual<typeof import("./teams-connection")>()), teamsSectionFor: (...a: unknown[]) => live.deps.teamsSectionFor?.(...a) }));
vi.mock("./signal-texts-real", () => ({ signalGroupFor: (...a: unknown[]) => live.deps.signalGroup?.(...a) }));
vi.mock("./combined-summary", async (importActual) => ({ ...(await importActual<typeof import("./combined-summary")>()), combinedEligible: (...a: unknown[]) => live.deps.combinedEligible?.(...a), latestCombined: (...a: unknown[]) => live.deps.latestCombined?.(...a) }));
import { dayWindow } from "@nichols/briefing/domain";
import { eventsWindow } from "./briefing";
import { AuthError } from "@nichols/core/auth";
import type { LaneGate } from "./lane-modules";
import { LANE_CODE, groupFirstName, groupFirstNameWith, hiddenLane, noAccessLane, okLane, perLane, readApprovals, readApprovalsWith, readBriefings, readBriefingsWith, readCalendars, readCalendarsWith, readCombined, readCombinedWith, countsForTasks, readFinancePage, readFinancePageWith, readGroupModules, readGroupModulesWith, readGroupTasks, readGroupTasksWith, offeredGroupPages, readInbox, readInboxWith, readMessages, readMessagesWith, readSignal, readSignalWith, settled, type GroupDeps, type GroupMember } from "./group-home";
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
    emailWriteAllowed: [] as unknown[][],
    microsoftReplyable: [] as unknown[][],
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
    emailWriteAllowed: async (...a: unknown[]) => (calls.emailWriteAllowed.push(a), true),
    microsoftReplyable: async (...a: unknown[]) => (calls.microsoftReplyable.push(a), new Set<string>()),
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
      if (["firstNameFor", "waitingCount", "homeFinanceFor", "hasFinanceView", "emailWriteAllowed", "microsoftReplyable"].includes(name)) continue;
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

  // T-316: the Reply answers are company Home's own, read once per member after that company's reads, with that member's own client and lane id.
  describe("reply rights (T-316)", () => {
    const microsoftMail = { access: true as const, attention: [], more: 0, fresh: [], stillWaiting: [], money: [], mailboxOf: {}, sourceOf: { c1: { provider: "microsoft" }, c2: { provider: "google" } } };
    const one = (id: string) => ({ members: [members.find((m) => m.laneId === id) as GroupMember] });
    it("the owner of a company that does not limit itself can reply; the policy is not even read; a company with no Microsoft row asks no Microsoft check", async () => {
      const { deps, calls } = fakeDeps();
      const [a] = await settled(readBriefingsWith(one("AA"), NOW, deps));
      const rights = await (a as { value: { reply: Promise<unknown> } }).value.reply;
      expect(rights).toEqual({ canReply: true, microsoft: new Set() });
      expect(calls.emailWriteAllowed).toEqual([]);
      expect(calls.microsoftReplyable).toEqual([]);
    });
    it("a limited company whose policy allows no email write: no Reply (asked with that company's own client and lane id, once)", async () => {
      const { deps, calls } = fakeDeps({ laneGate: async () => ({ limited: true, visible: () => true, newsShown: false }), emailWriteAllowed: async (...a: unknown[]) => (calls.emailWriteAllowed.push(a), false) } as unknown as Partial<GroupDeps>);
      const [a] = await settled(readBriefingsWith(one("AA"), NOW, deps));
      expect(await (a as { value: { reply: Promise<unknown> } }).value.reply).toEqual({ canReply: false, microsoft: new Set() });
      expect(calls.emailWriteAllowed).toEqual([[{ marker: "client:AA" }, "AA"]]);
    });
    it("a person who is not owner or admin_technical there (BB's role check refuses): no Reply, nothing asked", async () => {
      const { deps, calls } = fakeDeps();
      const [b] = await settled(readBriefingsWith(one("BB"), NOW, deps));
      expect(await (b as { value: { reply: Promise<unknown> } }).value.reply).toEqual({ canReply: false, microsoft: new Set() });
      expect(calls.emailWriteAllowed).toEqual([]);
      expect(calls.microsoftReplyable).toEqual([]);
    });
    it("a company with a Microsoft mailbox: the Microsoft check is asked once with that lane id and its own sources; its answer is kept; a failing check means none", async () => {
      const { deps, calls } = fakeDeps({ briefingFor: async (_c: unknown, id: string) => BRIEF(id, { mail: microsoftMail }), microsoftReplyable: async (...a: unknown[]) => (calls.microsoftReplyable.push(a), new Set(["c1"])) } as unknown as Partial<GroupDeps>);
      const [a] = await settled(readBriefingsWith(one("AA"), NOW, deps));
      expect(await (a as { value: { reply: Promise<unknown> } }).value.reply).toEqual({ canReply: true, microsoft: new Set(["c1"]) });
      expect(calls.microsoftReplyable).toEqual([["AA", microsoftMail.sourceOf]]);
      const { deps: d2 } = fakeDeps({ briefingFor: async (_c: unknown, id: string) => BRIEF(id, { mail: microsoftMail }), microsoftReplyable: async () => { throw new Error("boom"); } } as unknown as Partial<GroupDeps>);
      const [b] = await settled(readBriefingsWith(one("AA"), NOW, d2));
      expect(await (b as { value: { reply: Promise<unknown> } }).value.reply).toEqual({ canReply: true, microsoft: new Set() });
    });
    it("a company that hides Mail has no Reply and asks nothing; the answer never delays the briefing result", async () => {
      const { deps, calls } = fakeDeps({ laneGate: async () => ({ limited: true, visible: (m: string) => m !== "comms", newsShown: false }) });
      const [a] = await settled(readBriefingsWith(one("AA"), NOW, deps));
      expect(await (a as { value: { reply: Promise<unknown> } }).value.reply).toEqual({ canReply: false, microsoft: new Set() });
      expect(calls.emailWriteAllowed).toEqual([]);
      const { deps: slow } = fakeDeps({ microsoftReplyable: () => new Promise(() => undefined), briefingFor: async (_c: unknown, id: string) => BRIEF(id, { mail: microsoftMail }) } as unknown as Partial<GroupDeps>);
      const out = await settled(readBriefingsWith(one("AA"), NOW, slow)); // resolves although the check never answers
      expect(out[0]?.state).toBe("ok");
    });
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

  it("a company that hides Mail and Calendar is hidden (its answer is dropped; T-325: its SQL reads start beside the gate, as the company page's do); the other company is complete", async () => {
    const { deps, calls } = fakeDeps({
      laneGate: async (id: string) => (id === "AA" ? { limited: true, visible: (m: string) => m !== "comms" && m !== "calendar", newsShown: false } : allVisible),
    });
    const out = await settled(readBriefingsWith(group, NOW, deps));
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(out[0]).toEqual({ laneId: "AA", laneName: "First Co", state: "hidden" }); // nothing of the hidden company's answer reaches the page
    expect(lanesOf(calls.briefingFor, 1)).toEqual(["AA", "BB"]);
    expect(lanesOf(calls.requireLane)).toEqual(["AA", "BB"]);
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
  it("a company that hides Approvals is hidden (its count is dropped: T-325 starts the SQL read beside the gate); the other is complete", async () => {
    const { deps, calls } = fakeDeps({ laneGate: async (id: string) => (id === "AA" ? { limited: true, visible: (m: string) => m !== "approvals", newsShown: false } : allVisible) });
    const out = await settled(readApprovalsWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(out[0]).toEqual({ laneId: "AA", laneName: "First Co", state: "hidden" });
    expect(calls.waitingCount.map((c) => c[1])).toEqual(["AA", "BB"]);
  });
  it("one company's read failing is that company's unavailable and does not touch the other", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakeDeps({ waitingCount: async (_g: unknown, id: string) => { if (id === "AA") throw new Error("x"); return 3; } } as unknown as Partial<GroupDeps>);
    const out = await settled(readApprovalsWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["unavailable", "ok"]);
    expect(out[1]).toMatchObject({ value: 3 });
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
// ---------------------------------------------------------------------------------------------------------------- T-312 Calendar, T-315 Messages, the menu
// Their loaders are faked here with their own recorders (the table above stays the Home loaders). A fake returns the company it was asked for in its answer, so a read that crossed lanes shows.

const connected = (laneId: string, over: Record<string, unknown> = {}) => ({ state: "connected" as const, accounts: [], events: [], truncated: false, from: laneId, ...over });

function calendarDeps(answer: (laneId: string) => unknown = (id) => connected(id), over: Partial<GroupDeps> = {}) {
  const calendarCalls: unknown[][] = [];
  const base = fakeDeps({ calendarFor: (async (...a: unknown[]) => (calendarCalls.push(a), answer(a[1] as string))) as never, ...over });
  return { ...base, calendarCalls };
}

describe("readCalendarsWith: calendarFor once per member with that member's lane id", () => {
  it("called once per member with the guards, exactly that member's lane id and ONE shared period; never a lane outside the members, 'group', an array or undefined", async () => {
    const { deps, calendarCalls } = calendarDeps();
    const read = readCalendarsWith(group, { view: "week", date: "2026-11-12" }, deps, NOW);
    const out = await settled(read.results);
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    expect(lanesOf(calendarCalls, 1)).toEqual(["AA", "BB"]);
    for (const l of lanesOf(calendarCalls, 1)) {
      expect(typeof l).toBe("string");
      expect(l).not.toBe("group");
      expect(l).not.toBe("CC");
      expect(l).not.toBeUndefined();
    }
    expect(calendarCalls.every((c) => c.length === 3 && c[2] === read.period)).toBe(true);
    expect(read.period.view).toBe("week");
    expect(read.period.date).toBe("2026-11-12");
    expect(read.today).toBe("2026-11-12");
  });

  it("from the address ONLY view and date are used, validated by the company page's parser; a lane, a connection or an account in the address changes nothing", async () => {
    const { deps, calendarCalls } = calendarDeps();
    const query = { view: "month", date: "2026-11-12", lane: "CC", conn: "00000000-0000-0000-0000-000000000000", account: "x@example.test", laneId: "CC" };
    const read = readCalendarsWith(group, query, deps, NOW);
    await settled(read.results);
    expect(lanesOf(calendarCalls, 1)).toEqual(["AA", "BB"]);
    expect(read.period.view).toBe("month");
    // garbage falls back as on the company page: week, today; a far date is clamped
    const bad = readCalendarsWith(group, { view: "year", date: "not-a-date" }, deps, NOW);
    expect([bad.period.view, bad.period.date]).toEqual(["week", "2026-11-12"]);
    const far = readCalendarsWith(group, { view: ["day", "week"], date: "2099-01-01" }, deps, NOW);
    expect(far.period.date < "2029-01-01").toBe(true);
  });

  it("a company that hides Calendar is hidden (its events are dropped: T-325 starts the SQL read beside the gate); the other is complete", async () => {
    const { deps, calendarCalls } = calendarDeps(undefined, { laneGate: async (id: string) => (id === "AA" ? { ...allVisible, visible: (m: string) => m !== "calendar" } : allVisible) as LaneGate });
    const out = await settled(readCalendarsWith(group, {}, deps, NOW).results);
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(out[0]).toEqual({ laneId: "AA", laneName: "First Co", state: "hidden" });
    expect(lanesOf(calendarCalls, 1)).toEqual(["AA", "BB"]);
  });

  it("refused mid-request: requireLane rejects for one company; that company is no_access, the other is complete (13.2 test 3)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = calendarDeps((id) => {
      if (id === "BB") throw new AuthError("forbidden");
      return connected(id);
    });
    const out = await settled(readCalendarsWith(group, {}, deps, NOW).results);
    expect(out.map((r) => r.state)).toEqual(["ok", "no_access"]);
  });

  it("a loader that throws is that company's unavailable, logged by lane id and section only; the other is complete", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = calendarDeps((id) => {
      if (id === "AA") throw new Error("a secret event title");
      return connected(id);
    });
    const out = await settled(readCalendarsWith(group, {}, deps, NOW).results);
    expect(out.map((r) => r.state)).toEqual(["unavailable", "ok"]);
    expect(warn.mock.calls).toEqual([["[group] section unavailable", { laneId: "AA", section: "calendar", error: "Error" }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret/);
  });

  it("a role without a calendar (the loader's own no_access state) is an ok value that says so, the company's own state", async () => {
    const { deps } = calendarDeps((id) => (id === "AA" ? { state: "no_access" } : connected(id)));
    const out = await settled(readCalendarsWith(group, {}, deps, NOW).results);
    expect(out.map((r) => [r.laneId, r.state, r.state === "ok" ? r.value.state : null])).toEqual([["AA", "ok", "no_access"], ["BB", "ok", "connected"]]);
  });
});

describe("readCalendars (public): once per member, for the object loadGroup returned", () => {
  it("one calendarFor per member, never CC; a hand-built group is refused with an error that names no company", async () => {
    const { deps, calendarCalls } = calendarDeps();
    const g = await loadedGroup(deps);
    const read = readCalendars(g, { view: "day" });
    expect((await settled(read.results)).map((r) => r.laneId)).toEqual(["AA", "BB"]);
    expect(lanesOf(calendarCalls, 1)).toEqual(["AA", "BB"]);
    expect(() => readCalendars({ ...g } as never, {})).toThrow("group readers take the object loadGroup() returned");
    expect(() => readCalendars({ members: g.members } as never, {})).toThrow(/loadGroup/);
  });
});

const teamsView = (over: Record<string, unknown> = {}, conns: Record<string, unknown>[] = [{ id: "11111111-1111-4111-8111-111111111111", account: "pat@alpha.example.test", state: "connected", mine: true, has: ["chat_read"] }]) => ({ connections: conns, laneFeatures: ["chat_read"], maxAccounts: 1, needsAdminConsent: false, ...over });
const chatRow = (over: Record<string, unknown> = {}) => ({ key: "k1", conn: "11111111-1111-4111-8111-111111111111", account: "alpha.example.test", accountName: "pat@alpha.example.test", at: "2026-11-12T14:00:00.000Z", ord: 0, title: "Planning", preview: "see you", time: "9:00 AM", unread: true, external: false, ...over });

function messagesDeps(opts: { section?: (laneId: string) => unknown; lists?: (laneId: string, sources: unknown[]) => unknown } = {}, over: Partial<GroupDeps> = {}) {
  const sectionCalls: unknown[][] = [];
  const listCalls: unknown[][] = [];
  const base = fakeDeps({
    teamsChatState: (async (g: unknown, laneId: string) => {
      sectionCalls.push([g, laneId]);
      const { messagesStateOf } = await import("./teams-messages");
      return messagesStateOf((opts.section ?? (() => teamsView()))(laneId) as never);
    }) as never,
    loadChatLists: (async (...a: unknown[]) => (listCalls.push(a), (opts.lists ?? (() => ({ kind: "ok", rows: [chatRow()], moreCursor: null })))((a[0] as { laneId: string }).laneId, a[1] as unknown[]))) as never,
    ...over,
  });
  return { ...base, sectionCalls, listCalls };
}

describe("readMessagesWith: the company's own chat-list read once per member with that member's lane id", () => {
  it("the connect state and the chat list are read once per member with exactly that member's lane id and its own client and person; never a lane outside the members, 'group', an array or undefined", async () => {
    const { deps, sectionCalls, listCalls } = messagesDeps();
    const out = await settled(readMessagesWith(group, deps));
    expect(out.map((r) => [r.laneId, r.state, r.state === "ok" ? r.value.kind : null])).toEqual([["AA", "ok", "chats"], ["BB", "ok", "chats"]]);
    expect(lanesOf(sectionCalls, 1)).toEqual(["AA", "BB"]);
    expect(listCalls.map((c) => (c[0] as { laneId: string }).laneId)).toEqual(["AA", "BB"]);
    for (const c of listCalls) {
      const p = c[0] as { laneId: string; userId: string; client: unknown };
      expect(p.client).toEqual({ marker: `client:${p.laneId}` });
      expect(p.userId).toBe("u1");
      expect(Object.keys(p).sort()).toEqual(["client", "laneId", "userId"]);
      expect(p.laneId).not.toBe("group");
      expect(p.laneId).not.toBe("CC");
      expect(c[2]).toEqual({ selectedKey: null, selectedConn: null }); // no cursor: the first page only, nothing marked as open
      expect(c).toHaveLength(3);
    }
  });

  it("each usable account that reads chats is a source with its label (always, whatever the number of accounts); an account that cannot read chats or needs reconnecting is not read", async () => {
    const conns = [
      { id: "11111111-1111-4111-8111-111111111111", account: "pat@alpha.example.test", state: "connected", mine: true, has: ["chat_read"] },
      { id: "22222222-2222-4222-8222-222222222222", account: "pat@other.example.test", state: "reconnect_required", mine: true, has: ["chat_read"] },
      { id: "33333333-3333-4333-8333-333333333333", account: "pat@third.example.test", state: "connected", mine: true, has: [] },
      { id: "44444444-4444-4444-8444-444444444444", account: "someone@alpha.example.test", state: "connected", mine: false, has: ["chat_read"] },
    ];
    const { deps, listCalls } = messagesDeps({ section: () => teamsView({}, conns) });
    await settled(readMessagesWith({ members: group.members.slice(0, 1) }, deps));
    const sources = listCalls[0]?.[1] as { connectionId: string; label: string | null; ord: number }[];
    expect(sources.map((s) => [s.connectionId, s.label])).toEqual([["11111111-1111-4111-8111-111111111111", "alpha.example.test"]]);
  });

  it("keeps only what the list draws (no unread mark), and says whether the company has more chats", async () => {
    const { deps } = messagesDeps({ lists: () => ({ kind: "ok", rows: [chatRow()], moreCursor: "next", notes: [{ conn: "c", label: "alpha.example.test", kind: "busy", seconds: 5 }] }) });
    const [r] = await settled(readMessagesWith({ members: group.members.slice(0, 1) }, deps));
    const v = r?.state === "ok" ? r.value : null;
    expect(v?.kind === "chats" && v.more).toBe(true);
    expect(v?.kind === "chats" && v.notes).toEqual([{ label: "alpha.example.test", kind: "busy" }]);
    expect(v?.kind === "chats" && Object.keys(v.rows[0] ?? {}).sort()).toEqual(["account", "accountName", "at", "conn", "external", "key", "ord", "preview", "time", "title"]);
  });

  it("states: not connected, reconnect, paused, no chats, unavailable, not set up (T-386); no access gives no line", async () => {
    const kinds = async (section: () => unknown, lists?: () => unknown) => {
      const { deps } = messagesDeps({ section, ...(lists ? { lists } : {}) });
      const [r] = await settled(readMessagesWith({ members: group.members.slice(0, 1) }, deps));
      return r?.state === "ok" ? r.value.kind : (r?.state ?? null);
    };
    expect(await kinds(() => teamsView({}, []))).toBe("not_connected");
    expect(await kinds(() => teamsView({}, [{ id: "11111111-1111-4111-8111-111111111111", account: "a@alpha.example.test", state: "reconnect_required", mine: true, has: [] }]))).toBe("reconnect");
    expect(await kinds(() => teamsView({ paused: true }))).toBe("paused");
    expect(await kinds(() => teamsView({ laneFeatures: [] }))).toBe("no_chats");
    expect(await kinds(() => teamsView({ unavailable: true }))).toBe("unavailable");
    expect(await kinds(() => null)).toBe("no_access");
    expect(await kinds(() => teamsView({ paused: true }, []))).toBe("not_set_up"); // paused with no row: "not enabled": one line (T-386)
    expect(await kinds(() => teamsView(), () => ({ kind: "reconnect" }))).toBe("reconnect");
    expect(await kinds(() => teamsView(), () => ({ kind: "busy", seconds: 5 }))).toBe("unavailable");
  });

  it("a company that hides Messages is hidden: its connect state (SQL) starts beside the gate (T-325) and is dropped, and NO Microsoft Graph read is made for it; the other is complete", async () => {
    const { deps, sectionCalls, listCalls } = messagesDeps(undefined, { laneGate: async (id: string) => (id === "BB" ? { ...allVisible, visible: (m: string) => m !== "messages" } : allVisible) as LaneGate });
    const out = await settled(readMessagesWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["ok", "hidden"]);
    expect(out[1]).toEqual({ laneId: "BB", laneName: "Second Co", state: "hidden" });
    expect(lanesOf(sectionCalls, 1)).toEqual(["AA", "BB"]);
    expect(listCalls).toHaveLength(1); // the chat-list (Graph) read: only the company that shows Messages
  });

  it("refused mid-request: requireLane rejects for one company; that company is no_access and its list is never read; the other is complete (13.2 test 3)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps, listCalls } = messagesDeps();
    const refusing = { ...deps, guards: async () => ({ requireLane: async (id: string) => { if (id === "BB") throw new AuthError("forbidden"); return { client: { marker: `client:${id}` }, session: { userId: "u1" } }; } }) } as unknown as GroupDeps;
    const out = await settled(readMessagesWith(group, refusing));
    expect(out.map((r) => r.state)).toEqual(["ok", "no_access"]);
    expect(listCalls.map((c) => (c[0] as { laneId: string }).laneId)).toEqual(["AA"]);
  });

  it("one company failing (its state read throws) is that company's unavailable, logged by lane id and section only; the other is complete", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = messagesDeps({ section: (id) => { if (id === "AA") throw new Error("a secret chat title"); return teamsView(); } });
    const out = await settled(readMessagesWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["unavailable", "ok"]);
    expect(warn.mock.calls).toEqual([["[group] section unavailable", { laneId: "AA", section: "messages", error: "Error" }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret/);
  });
});

describe("readMessagesWith: a deadline per company (F2)", () => {
  const never = () => new Promise<never>(() => undefined);
  it("a company slower than the deadline is unavailable, logged once by lane id, section and error name; the other company's rows are complete and in order", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = messagesDeps({ lists: (id) => (id === "AA" ? never() : { kind: "ok", rows: [chatRow({ key: "k1" }), chatRow({ key: "k2", at: "2026-11-12T13:00:00.000Z" })], moreCursor: null }) });
    const out = await settled(readMessagesWith(group, { ...deps, messagesDeadlineMs: 20 }));
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "unavailable"], ["BB", "ok"]]);
    const b = out[1];
    expect(b?.state === "ok" && b.value.kind === "chats" && b.value.rows.map((r) => r.key)).toEqual(["k1", "k2"]);
    expect(warn.mock.calls).toEqual([["[group] section unavailable", { laneId: "AA", section: "messages", error: "Timeout" }]]);
  });

  it("a read that rejects after the deadline is swallowed (no unhandled rejection)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", on);
    try {
      const { deps } = messagesDeps({ lists: () => new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 60)) });
      const out = await settled(readMessagesWith({ members: group.members.slice(0, 1) }, { ...deps, messagesDeadlineMs: 10 }));
      expect(out[0]?.state).toBe("unavailable");
      await new Promise((r) => setTimeout(r, 120));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", on);
    }
  });

  it("a fast read is unaffected and leaves no pending timer", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const clears = vi.spyOn(globalThis, "clearTimeout");
    const { deps } = messagesDeps();
    const out = await settled(readMessagesWith(group, { ...deps, messagesDeadlineMs: 60_000 }));
    expect(out.map((r) => r.state)).toEqual(["ok", "ok"]);
    const deadlines = timers.mock.calls.filter((c) => c[1] === 60_000).length;
    expect(deadlines).toBe(2);
    expect(clears.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(timers.mock.results.filter((_, i) => timers.mock.calls[i]?.[1] === 60_000).every((r) => clears.mock.calls.some((c) => c[0] === r.value))).toBe(true);
  });

  it("the public reader uses the 8 second constant", async () => {
    const { MESSAGES_DEADLINE_MS } = await import("./group-home");
    expect(MESSAGES_DEADLINE_MS).toBe(8000);
  });

  it("the fan-out's Teams state read repeats the two calls of the company Messages page's messagesState (now lib/messages-state.ts, T-375)", () => {
    const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
    const call = /messagesStateOf\(await teamsSectionFor\(([^)]*)\)\)/;
    const company = call.exec(src("./messages-state.ts"))?.[1];
    const group = call.exec(src("./group-home.ts"))?.[1];
    expect(company).toBe("g, laneId, undefined, undefined, { keepEmpty: true }");
    expect(group).toBe(company);
  });
});

describe("readMessages (public): once per member, for the object loadGroup returned", () => {
  it("one chat list per member through the real state read (faked connection view and list), never CC; a hand-built group is refused", async () => {
    const m = messagesDeps();
    const g = await loadedGroup({ ...m.deps, teamsSectionFor: async (_g: unknown, laneId: string) => (m.sectionCalls.push([_g, laneId]), teamsView()) } as unknown as GroupDeps);
    const out = await settled(readMessages(g));
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    expect(lanesOf(m.sectionCalls, 1)).toEqual(["AA", "BB"]);
    expect(m.listCalls.map((c) => (c[0] as { laneId: string }).laneId)).toEqual(["AA", "BB"]);
    expect(() => readMessages({ members: g.members } as never)).toThrow(/loadGroup/);
  });
});

describe("readGroupTasksWith: once per member, the gate with that member's lane id", () => {
  it("members without Monday or without the module are left out (once per member)", async () => {
    const { deps, calls } = fakeDeps({ laneGate: async (id: string) => (calls.laneGate.push([id]), id === "AA" ? ({ ...allVisible, monday: { present: false, enabled: false, showOnCompanyPage: true } } as LaneGate) : allVisible) });
    expect((await readGroupTasksWith(group, deps)).map((m) => m.code)).toEqual(["BB"]);
    expect(lanesOf(calls.laneGate)).toEqual(["AA", "BB"]);
  });
});

describe("readGroupModulesWith: laneGate once per member with that member's lane id", () => {
  it("Calendar and Messages are offered when at least one member shows the module", async () => {
    const { deps, calls } = fakeDeps({ laneGate: async (id: string) => (calls.laneGate.push([id]), id === "AA" ? ({ ...allVisible, visible: (m: string) => m !== "calendar" && m !== "messages" } as LaneGate) : ({ ...allVisible, visible: (m: string) => m === "calendar" } as LaneGate)) });
    expect(await readGroupModulesWith(group, deps)).toEqual({ inbox: true, calendar: true, finance: true, messages: false, projects: true });
    expect(lanesOf(calls.laneGate)).toEqual(["AA", "BB"]);
    const none = fakeDeps({ laneGate: async () => ({ ...allVisible, visible: () => false }) as LaneGate });
    expect(await readGroupModulesWith(group, none.deps)).toEqual({ inbox: false, calendar: false, finance: false, messages: false, projects: false });
    const all = fakeDeps();
    expect(await readGroupModulesWith(group, all.deps)).toEqual({ inbox: true, calendar: true, finance: true, messages: true, projects: true });
  });

  it("T-379: Tasks is offered when a member shows projects and its settings say monday.enabled; unknown or absent settings do not offer it", async () => {
    const gate = (monday: LaneGate["monday"]) => ({ ...allVisible, monday }) as LaneGate;
    const on = fakeDeps({ laneGate: async (id: string) => (id === "BB" ? gate({ present: true, enabled: true, showOnCompanyPage: false }) : gate(null)) });
    expect((await readGroupModulesWith(group, on.deps)).projects).toBe(true);
    const off = fakeDeps({ laneGate: async () => gate({ present: true, enabled: false, showOnCompanyPage: true }) });
    expect((await readGroupModulesWith(group, off.deps)).projects).toBe(false);
    // The same rule as the page: unknown settings (a person who cannot read them) offer the entry; known and disabled, or known and absent, do not.
    const unknown = fakeDeps({ laneGate: async () => gate(null) });
    expect((await readGroupModulesWith(group, unknown.deps)).projects).toBe(true);
    const unset = fakeDeps({ laneGate: async () => allVisible });
    expect((await readGroupModulesWith(group, unset.deps)).projects).toBe(true);
    const absent = fakeDeps({ laneGate: async () => gate({ present: false, enabled: false, showOnCompanyPage: true }) });
    expect((await readGroupModulesWith(group, absent.deps)).projects).toBe(false);
    const hidden = fakeDeps({ laneGate: async () => ({ ...allVisible, visible: (m: string) => m !== "projects" }) as LaneGate });
    expect((await readGroupModulesWith(group, hidden.deps)).projects).toBe(false);
    // One predicate for the menu and the page
    for (const g of [gate(null), allVisible, gate({ present: true, enabled: true, showOnCompanyPage: true }), gate({ present: true, enabled: false, showOnCompanyPage: true }), gate({ present: false, enabled: false, showOnCompanyPage: true })]) {
      expect(countsForTasks(g)).toBe((await readGroupTasksWith(group, fakeDeps({ laneGate: async () => g }).deps)).length === 2);
    }
  });

});

describe("readGroupTasks (public): once per member, for the object loadGroup returned", () => {
  it("one gate read per member with its own lane id; members without Monday or without the module are left out; a hand-built group is refused", async () => {
    const { deps, calls } = fakeDeps({
      laneGate: async (id: string) => (calls.laneGate.push([id]), id === "AA" ? ({ ...allVisible, monday: { present: false, enabled: false, showOnCompanyPage: true } } as LaneGate) : ({ ...allVisible, monday: { present: true, enabled: true, showOnCompanyPage: false } } as LaneGate)),
    });
    expect((await readGroupTasksWith(group, deps)).map((m) => m.code)).toEqual(["BB"]);
    expect(lanesOf(calls.laneGate)).toEqual(["AA", "BB"]);
    const unknown = fakeDeps({ laneGate: async () => allVisible });
    expect((await readGroupTasksWith(group, unknown.deps)).map((m) => m.code)).toEqual(["AA", "BB"]);
    const hidden = fakeDeps({ laneGate: async () => ({ ...allVisible, visible: (m: string) => m !== "projects" }) as LaneGate });
    expect(await readGroupTasksWith(group, hidden.deps)).toEqual([]);
    expect(() => readGroupTasks({ members: group.members } as never)).toThrow(/loadGroup/);
  });

  it("a member whose module list cannot be read (a throw) shows nothing, and does not stop the other", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakeDeps({ laneGate: async (id: string) => { if (id === "AA") throw new Error("x"); return allVisible; } });
    expect(await readGroupModulesWith(group, deps)).toEqual({ inbox: true, calendar: true, finance: true, messages: true, projects: true });
  });

});

describe("readGroupModules (public): laneGate once per member, for the object loadGroup returned", () => {
  it("the public form takes the object loadGroup returned", async () => {
    const { deps, calls } = fakeDeps();
    const g = await loadedGroup(deps);
    expect(await readGroupModules(g)).toEqual({ inbox: true, calendar: true, finance: true, messages: true, projects: true });
    expect(lanesOf(calls.laneGate)).toEqual(["AA", "BB"]);
    expect(() => readGroupModules({ members: g.members } as never)).toThrow(/loadGroup/);
  });
});


// ---------------------------------------------------------------------------------------------------------------- Inbox (T-313)
const NOW_ISO = "2026-11-12T15:00:00.000Z";
function inboxDeps(over: Partial<GroupDeps> = {}) {
  const inboxCalls: unknown[][] = [];
  const waitingCalls: unknown[][] = [];
  const { deps, calls } = fakeDeps({
    inboxFor: async (...a: unknown[]) => (inboxCalls.push(a), { filter: "all", rows: [], next: null }),
    waitingFor: async (...a: unknown[]) => (waitingCalls.push(a), { rows: [], freshHours: 24 }),
    ...over,
  } as unknown as Partial<GroupDeps>);
  return { deps, calls, inboxCalls, waitingCalls };
}
const AA_CURSOR = "2026-11-10T10:00:00.000Z|m-aa-1";
const BB_CURSOR = "2026-11-11T10:00:00.000Z|m-bb-1";

describe("readInboxWith: inboxFor once per member with that member's lane id and that member's own cursor", () => {
  it("each member is read once with exactly its own lane id and cursor; a key for a company outside the group, 'group', a lower-case code or a lane the person can open but that is not a member is never looked at", async () => {
    const { deps, inboxCalls } = inboxDeps();
    const read = readInboxWith(group, { filter: "unread", "c.AA": AA_CURSOR, "c.BB": BB_CURSOR, "c.CC": "2026-11-09T10:00:00.000Z|m-cc-1", "c.group": AA_CURSOR, "c.aa": BB_CURSOR, c: AA_CURSOR, "c.NL": BB_CURSOR }, deps, new Date(NOW_ISO));
    await settled(read.results);
    expect(read.filter).toBe("unread");
    expect(inboxCalls.map((c) => [c[1], c[2]])).toEqual([
      ["AA", { filter: "unread", before: "2026-11-10T10:00:00.000Z", bid: "m-aa-1" }],
      ["BB", { filter: "unread", before: "2026-11-11T10:00:00.000Z", bid: "m-bb-1" }],
    ]);
    // one company's cursor never reaches another company's read, and nothing of CC / group / NL appears in any call
    expect(JSON.stringify(inboxCalls)).not.toMatch(/m-cc-1|CC|group|NL/);
    for (const c of inboxCalls) expect(c.slice(3)).toEqual([{ allSources: true }]); // T-327: the group asks the loader for every row's mailbox name (default of the loader unchanged)
  });

  it("a key counts only for a member: with the third company NOT in the group nothing about it is read, and a company that IS a member is matched to its own key even when keys are given in another order", async () => {
    const { deps, inboxCalls } = inboxDeps();
    await settled(readInboxWith({ members: [members[1] as GroupMember, members[0] as GroupMember] }, { "c.AA": AA_CURSOR, "c.BB": BB_CURSOR }, deps, new Date(NOW_ISO)).results);
    expect(inboxCalls.map((c) => [c[1], (c[2] as { bid: string }).bid])).toEqual([["BB", "m-bb-1"], ["AA", "m-aa-1"]]);
  });

  it("each value is validated by the company cursor's own rules before a loader sees it: a malformed, repeated or half value is no cursor (that company's first page), never an error", async () => {
    const { deps, inboxCalls } = inboxDeps();
    const bad = ["garbage", "", "|", "2026-11-10T10:00:00.000Z", "|m1", "not-a-date|m1", "2026-11-10T10:00:00.000Z|a/b", "2026-11-10T10:00:00.000Z|id|x", "2026-11-10T10:00:00.000Z|..", "2026-11-10T10:00:00.000Z|" + "x".repeat(513)];
    for (const v of bad) {
      inboxCalls.length = 0;
      const out = await settled(readInboxWith(group, { "c.AA": v, "c.BB": [AA_CURSOR, BB_CURSOR] }, deps, new Date(NOW_ISO)).results);
      expect(out.map((r) => r.state), v).toEqual(["ok", "ok"]);
      expect(inboxCalls.map((c) => c[2]), v).toEqual([{ filter: "all" }, { filter: "all" }]);
    }
  });

  it("'end' marks a company that has no older mail: it is not read, and its result says so; the other company is read from its own cursor", async () => {
    const { deps, inboxCalls } = inboxDeps();
    const out = await settled(readInboxWith(group, { "c.AA": "end", "c.BB": BB_CURSOR }, deps, new Date(NOW_ISO)).results);
    expect(out[0]).toMatchObject({ laneId: "AA", state: "ok", value: { kind: "ended" } });
    expect(inboxCalls.map((c) => c[1])).toEqual(["BB"]);
  });

  it("L1: an `end` cursor is honoured only AFTER the module gate: a company that hides Mail with `c.AA=end` is hidden, not ended, and the given map still has its value", async () => {
    const { deps, inboxCalls } = inboxDeps({ laneGate: async (id: string) => (id === "AA" ? { ...allVisible, visible: (m: string) => m !== "comms" } : allVisible) as LaneGate });
    const read = readInboxWith(group, { "c.AA": "end", "c.BB": BB_CURSOR }, deps, new Date(NOW_ISO));
    const out = await settled(read.results);
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(inboxCalls.map((c) => c[1])).toEqual(["BB"]);
    expect(read.given).toEqual({ AA: "end", BB: { before: "2026-11-11T10:00:00.000Z", id: "m-bb-1" } });
  });

  it("the filter is validated by the company page's parser (anything unknown or repeated is 'all')", async () => {
    const { deps, inboxCalls } = inboxDeps();
    for (const f of [undefined, "nope", ["unread", "all"]]) {
      inboxCalls.length = 0;
      const read = readInboxWith(group, { filter: f as string }, deps, new Date(NOW_ISO));
      await settled(read.results);
      expect(read.filter).toBe("all");
      expect(inboxCalls.map((c) => c[2])).toEqual([{ filter: "all" }, { filter: "all" }]);
    }
  });

  it("?view=waiting calls waitingFor once per member (with the page's instant), never inboxFor, and looks at no cursor", async () => {
    const { deps, inboxCalls, waitingCalls } = inboxDeps();
    const read = readInboxWith(group, { view: "waiting", "c.AA": AA_CURSOR }, deps, new Date(NOW_ISO));
    const out = await settled(read.results);
    expect(read.waiting).toBe(true);
    expect(inboxCalls).toEqual([]);
    expect(waitingCalls.map((c) => c[1])).toEqual(["AA", "BB"]);
    for (const c of waitingCalls) expect(c[2]).toEqual(new Date(NOW_ISO));
    expect(out.map((r) => (r.state === "ok" ? r.value.kind : r.state))).toEqual(["waiting", "waiting"]);
  });

  it("a company that hides Mail is hidden (T-325: its SQL read starts beside the gate and is dropped); the other is complete", async () => {
    const { deps, inboxCalls } = inboxDeps({ laneGate: async (id: string) => (id === "AA" ? { ...allVisible, visible: (m: string) => m !== "comms" } : allVisible) as LaneGate });
    const out = await settled(readInboxWith(group, {}, deps, new Date(NOW_ISO)).results);
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(out[0]).toEqual({ laneId: "AA", laneName: "First Co", state: "hidden" });
    expect(inboxCalls.map((c) => c[1])).toEqual(["AA", "BB"]);
  });

  it("refused mid-request: the lane check rejects for one company; it is no_access and the other is complete (13.2 test 3)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = inboxDeps({ inboxFor: async (_g: unknown, id: string) => { if (id === "BB") throw new AuthError("forbidden"); return { filter: "all", rows: [], next: null }; } } as unknown as Partial<GroupDeps>);
    const out = await settled(readInboxWith(group, {}, deps, new Date(NOW_ISO)).results);
    expect(out.map((r) => r.state)).toEqual(["ok", "no_access"]);
  });

  it("a loader that throws is that company's unavailable, logged by lane id and section only", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = inboxDeps({ inboxFor: async (_g: unknown, id: string) => { if (id === "AA") throw new Error("a secret subject"); return { filter: "all", rows: [], next: null }; } } as unknown as Partial<GroupDeps>);
    const out = await settled(readInboxWith(group, {}, deps, new Date(NOW_ISO)).results);
    expect(out.map((r) => r.state)).toEqual(["unavailable", "ok"]);
    expect(warn.mock.calls).toEqual([["[group] section unavailable", { laneId: "AA", section: "inbox", error: "Error" }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret/);
  });

  it("L2: an early read dropped because its gate said hidden, rejecting AFTER that, leaves no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", on);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = inboxDeps({
      laneGate: async (id: string) => (id === "AA" ? { ...allVisible, visible: (m: string) => m !== "comms" } : allVisible) as LaneGate,
      inboxFor: async (_g: unknown, id: string) => { await new Promise((r) => setTimeout(r, 20)); if (id === "AA") throw new Error("late failure"); return { filter: "all", rows: [], next: null }; },
    } as unknown as Partial<GroupDeps>);
    const out = await settled(readInboxWith(group, {}, deps, new Date(NOW_ISO)).results);
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    await new Promise((r) => setTimeout(r, 60));
    process.off("unhandledRejection", on);
    expect(unhandled).toEqual([]);
  });

  it("the public form takes only the object loadGroup returned", () => {
    expect(() => readInbox({ members } as never, {})).toThrow(/loadGroup/);
    expect(() => readInbox({ ...group } as never, {})).toThrow(/loadGroup/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- Finance (T-314)
function financeDeps(over: Partial<GroupDeps> = {}) {
  const c = { detail: [] as unknown[][], pnl: [] as unknown[][], overview: [] as unknown[][] };
  const { deps, calls } = fakeDeps({
    homeFinanceDetailFor: async (...a: unknown[]) => (c.detail.push(a), { state: "ok" }),
    financePnlFor: async (...a: unknown[]) => (c.pnl.push(a), { state: "ok" }),
    financeOverviewFor: async (...a: unknown[]) => (c.overview.push(a), { state: "ok" }),
    homeFinanceFor: async (...a: unknown[]) => (calls0.push(a), { state: "ok" }),
    ...over,
  } as unknown as Partial<GroupDeps>);
  const calls0: unknown[][] = [];
  return { deps, calls, homeCalls: calls0, ...c };
}

describe("readFinancePageWith: the four company Finance reads once per member with that member's lane id", () => {
  it("each of the four loaders is called exactly once per member with exactly that member's lane id (the P&L with the page's period), never a lane outside the members, 'group' or undefined", async () => {
    const f = financeDeps();
    const read = readFinancePageWith(group, { period: "ytd" }, f.deps);
    const out = await settled(read.results);
    expect(read.period).toBe("ytd");
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    expect(f.homeCalls.map((c) => c[1])).toEqual(["AA", "BB"]);
    expect(f.detail.map((c) => c[1])).toEqual(["AA", "BB"]);
    expect(f.overview.map((c) => c[1])).toEqual(["AA", "BB"]);
    expect(f.pnl.map((c) => [c[1], c[2]])).toEqual([["AA", "ytd"], ["BB", "ytd"]]);
    expect(JSON.stringify([f.homeCalls, f.detail, f.pnl, f.overview].map((l) => l.map((c) => c.slice(1))))).not.toMatch(/CC|group/);
  });

  it("the period is the company page's parser's: anything unknown or repeated is the default", async () => {
    const f = financeDeps();
    for (const p of [undefined, "decade", ["week", "ytd"]]) expect(readFinancePageWith(group, { period: p as string }, f.deps).period).toBe("mtd");
    expect(readFinancePageWith(group, { period: "week" }, f.deps).period).toBe("week");
  });

  it("a company that hides Finance is hidden (T-325: its SQL reads start beside the gate and are dropped); the other is complete", async () => {
    const f = financeDeps({ laneGate: async (id: string) => (id === "AA" ? { ...allVisible, visible: (m: string) => m !== "finance" } : allVisible) as LaneGate });
    const out = await settled(readFinancePageWith(group, {}, f.deps).results);
    expect(out.map((r) => r.state)).toEqual(["hidden", "ok"]);
    expect(out[0]).toEqual({ laneId: "AA", laneName: "First Co", state: "hidden" });
  });

  it("a role without the finance view is no_access (absent), and an outage is shown only to a holder of the view, asked for THAT company", async () => {
    const f = financeDeps({ homeFinanceFor: async (_g: unknown, id: string) => (id === "AA" ? { state: "no_access" } : { state: "unavailable" }) } as unknown as Partial<GroupDeps>);
    const out = await settled(readFinancePageWith(group, {}, f.deps).results);
    expect(out.map((r) => r.state)).toEqual(["no_access", "no_access"]); // BB: an outage, and the fake says the caller has no finance view in BB
    expect(f.calls.hasFinanceView.map((c) => c[1])).toEqual(["BB"]);
    const holder = financeDeps({ homeFinanceFor: async () => ({ state: "ok" }), financeOverviewFor: async () => ({ state: "unavailable" }), hasFinanceView: async (_g: unknown, id: string) => id === "BB" } as unknown as Partial<GroupDeps>);
    const out2 = await settled(readFinancePageWith(group, {}, holder.deps).results);
    expect(out2.map((r) => r.state)).toEqual(["no_access", "ok"]);
  });

  it("refused mid-request: one company is no_access; a failing loader is that company's unavailable, logged by lane id and section; the other is complete", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const f = financeDeps({ financePnlFor: async (_g: unknown, id: string) => { if (id === "BB") throw new AuthError("forbidden"); if (id === "AA") throw new Error("12,345.67"); return { state: "ok" }; } } as unknown as Partial<GroupDeps>);
    const out = await settled(readFinancePageWith(group, {}, f.deps).results);
    expect(out.map((r) => r.state)).toEqual(["unavailable", "no_access"]);
    expect(warn.mock.calls).toEqual([["[group] section unavailable", { laneId: "AA", section: "finance", error: "Error" }], ["[group] section unavailable", { laneId: "BB", section: "finance", error: "AuthError" }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/12,345/);
  });
});

describe("readInbox (public): inboxFor once per member, for the object loadGroup returned", () => {
  it("one list read per member through the real readers (faked loaders), each from its own cursor, never CC; a hand-built group is refused", async () => {
    const { deps, inboxCalls } = inboxDeps();
    const g = await loadedGroup(deps);
    const read = readInbox(g, { "c.BB": BB_CURSOR, "c.CC": AA_CURSOR });
    await settled(read.results);
    expect(inboxCalls.map((c) => [c[1], c[2]])).toEqual([["AA", { filter: "all" }], ["BB", { filter: "all", before: "2026-11-11T10:00:00.000Z", bid: "m-bb-1" }]]);
    expect(() => readInbox({ members: g.members } as never, {})).toThrow(/loadGroup/);
  });
});

describe("readFinancePage (public): the four reads once per member, for the object loadGroup returned", () => {
  it("one set of four reads per member through the real readers (faked loaders), never CC; a hand-built group is refused", async () => {
    const f = financeDeps();
    const g = await loadedGroup(f.deps);
    const out = await settled(readFinancePage(g, { period: "week" }).results);
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    expect(f.detail.map((c) => c[1])).toEqual(["AA", "BB"]);
    expect(f.pnl.map((c) => [c[1], c[2]])).toEqual([["AA", "week"], ["BB", "week"]]);
    expect(() => readFinancePage({ members: g.members } as never, {})).toThrow(/loadGroup/);
  });
});

describe("offeredGroupPages: the one rule for which group pages are shown (layout and More)", () => {
  const pages = ["home", "inbox", "calendar", "finance", "contacts", "messages"] as const;
  it("T-379: Tasks is offered only when a member shows projects with Monday enabled", () => {
    const all = { inbox: true, calendar: true, finance: true, messages: true };
    expect(offeredGroupPages(["home", "projects"], { ...all, projects: false })).toEqual(["home"]);
    expect(offeredGroupPages(["home", "projects"], { ...all, projects: true })).toEqual(["home", "projects"]);
  });
  it("a page that needs a company module is offered only when a member shows it; the others always are", () => {
    expect(offeredGroupPages(pages, { inbox: true, calendar: true, finance: true, messages: true, projects: true })).toEqual([...pages]);
    expect(offeredGroupPages(pages, { inbox: false, calendar: true, finance: false, messages: false, projects: false })).toEqual(["home", "calendar", "contacts"]);
    expect(offeredGroupPages(pages, { inbox: false, calendar: false, finance: false, messages: false, projects: false })).toEqual(["home", "contacts"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------- T-322 combined summary
// `combinedEligible` (the rule the combined run also uses) and `latestCombined` are faked with recorders. Each company has its own client object, so a read that crossed lanes shows as the wrong client.

function combinedFakes(eligible: (laneId: string) => unknown = (id) => ({ userId: "u1", client: { marker: `client:${id}` }, source: { id: `sum-${id}`, preparedAt: "2026-11-12T13:00:00Z", lines: ["SECRET-LINE"], priorities: [] } }), over: Partial<GroupDeps> = {}) {
  const eligibleCalls: unknown[][] = [];
  const latestCalls: unknown[][] = [];
  const { deps } = fakeDeps({
    combinedEligible: (async (...a: unknown[]) => (eligibleCalls.push(a), eligible(a[1] as string))) as unknown as GroupDeps["combinedEligible"],
    latestCombined: (async (...a: unknown[]) => (latestCalls.push(a), null)) as unknown as GroupDeps["latestCombined"],
    ...over,
  });
  return { deps, eligibleCalls, latestCalls };
}

describe("readCombinedWith: combinedEligible and latestCombined once per member, with that member's own client and lane", () => {
  it("one eligibility check per member (the guards and exactly that lane) and one stored-copy read per qualifying member, through that company's OWN client; never CC, 'group' or an array", async () => {
    const { deps, eligibleCalls, latestCalls } = combinedFakes();
    const out = await settled(readCombinedWith(group, deps));
    expect(out).toEqual([
      { laneId: "AA", laneName: "First Co", state: "ok", value: { qualifies: true, summaryId: "sum-AA", summaryAt: "2026-11-12T13:00:00Z", copy: null } },
      { laneId: "BB", laneName: "Second Co", state: "ok", value: { qualifies: true, summaryId: "sum-BB", summaryAt: "2026-11-12T13:00:00Z", copy: null } },
    ]);
    expect(eligibleCalls.map((c) => c[1])).toEqual(["AA", "BB"]);
    for (const c of eligibleCalls) {
      expect(c).toHaveLength(2);
      expect(typeof c[1]).toBe("string");
      expect(["CC", "group"]).not.toContain(c[1]);
    }
    expect(latestCalls.map((c) => [(c[0] as { marker: string }).marker, c[1]])).toEqual([["client:AA", "AA"], ["client:BB", "BB"]]);
    // what comes back carries no summary text, and no client
    expect(JSON.stringify(out)).not.toContain("SECRET-LINE");
    expect(JSON.stringify(out)).not.toContain("client:");
  });

  it("a company that does not qualify contributes only `qualifies: false` (no detail) and its stored copy is never read; the other is unaffected", async () => {
    const { deps, latestCalls } = combinedFakes((id) => (id === "AA" ? null : { userId: "u1", client: { marker: `client:${id}` }, source: { id: "s", preparedAt: "2026-11-12T13:00:00Z", lines: [], priorities: [] } }));
    const out = await settled(readCombinedWith(group, deps));
    expect(out[0]).toEqual({ laneId: "AA", laneName: "First Co", state: "ok", value: { qualifies: false } });
    expect(out[1]).toMatchObject({ state: "ok", value: { qualifies: true } });
    expect(latestCalls.map((c) => c[1])).toEqual(["BB"]);
  });

  it("a failing read is that company's unavailable (logged by name only) and does not touch the other", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = combinedFakes((id) => {
      if (id === "AA") throw new Error("SECRET-MESSAGE");
      return null;
    });
    const out = await settled(readCombinedWith(group, deps));
    expect(out.map((r) => r.state)).toEqual(["unavailable", "ok"]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("SECRET-MESSAGE");
  });
});

describe("readCombined (public): once per member, for the object loadGroup returned", () => {
  it("one eligibility check per member through the real reader (faked loaders), never CC; a hand-built group is refused", async () => {
    const { deps, eligibleCalls } = combinedFakes();
    const g = await loadedGroup(deps);
    const out = await settled(readCombined(g));
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "ok"], ["BB", "ok"]]);
    expect(eligibleCalls.map((c) => c[1])).toEqual(["AA", "BB"]);
    expect(() => readCombined({ members: g.members } as never)).toThrow(/loadGroup/);
  });
});

// T-396: the person's own Signal conversations, once per member (database only: the one per-company read is `signalGroupFor`, never the bridge).
describe("readSignalWith: the company's own Signal read once per member with that member's lane id", () => {
  const read = (rows: string[] = ["Direct Friend"], unreachable = false) => ({ rows: rows.map((t, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, group: false, title: t, at: "2026-12-09T14:50:00.000Z", time: "9:50 AM", unread: false, preview: "hi" })), unreachable });

  it("signalGroup is called once per member with exactly that member's lane id and nothing else; never a lane outside the members, 'group', an array or undefined", async () => {
    const calls: unknown[][] = [];
    const { deps } = fakeDeps({ signalGroup: async (...a: unknown[]) => (calls.push(a), read()) } as Partial<GroupDeps>);
    const out = await settled(readSignalWith(group, deps));
    expect(calls).toEqual([["AA"], ["BB"]]);
    expect(out.map((r) => [r.laneId, r.laneName, r.state])).toEqual([["AA", "First Co", "ok"], ["BB", "Second Co", "ok"]]);
    for (const [arg] of calls) {
      expect(arg).not.toBe("group");
      expect(arg).not.toBe("CC");
    }
  });

  it("a company that answers null is hidden (silent), a failing one is that company's 'unavailable' and never hides another, a refused one is 'no_access'", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakeDeps({ signalGroup: async (laneId: string) => (laneId === "AA" ? null : read(["Beta Friend"])) } as Partial<GroupDeps>);
    expect((await settled(readSignalWith(group, deps))).map((r) => [r.laneId, r.state])).toEqual([["AA", "hidden"], ["BB", "ok"]]);
    const failing = fakeDeps({ signalGroup: async (laneId: string) => { if (laneId === "AA") throw new Error("CANARY-DB-MESSAGE"); if (laneId === "BB") throw new AuthError("forbidden"); return null; } } as Partial<GroupDeps>);
    expect((await settled(readSignalWith(group, failing.deps))).map((r) => [r.laneId, r.state])).toEqual([["AA", "unavailable"], ["BB", "no_access"]]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("CANARY"); // the lane id, the section and the error name only
  });

  it("the company is attached after the answer: a row can never name another company", async () => {
    const { deps } = fakeDeps({ signalGroup: async () => ({ ...read(), laneId: "BB", laneName: "Forged" }) } as Partial<GroupDeps>);
    const out = await settled(readSignalWith({ members: group.members.slice(0, 1) }, deps));
    expect(out.map((r) => [r.laneId, r.laneName])).toEqual([["AA", "First Co"]]);
  });
});

describe("readSignal (public): once per member, for the object loadGroup returned", () => {
  it("one Signal read per member through the real reader (faked loader), never CC; a hand-built group is refused", async () => {
    const calls: unknown[][] = [];
    const { deps } = fakeDeps({ signalGroup: async (...a: unknown[]) => (calls.push(a), null) } as Partial<GroupDeps>);
    const g = await loadedGroup(deps);
    const out = await settled(readSignal(g));
    expect(out.map((r) => [r.laneId, r.state])).toEqual([["AA", "hidden"], ["BB", "hidden"]]);
    expect(calls).toEqual([["AA"], ["BB"]]);
    expect(() => readSignal({ members: g.members } as never)).toThrow(/loadGroup/);
  });
});
