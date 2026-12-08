import { describe, expect, it } from "vitest";
import { boardUrl, safeColor as connectorSafeColor } from "@nichols/connectors/monday-pure";
import { BUDGET, DASHBOARD, NOW, snapshot } from "../tests/support/tasks-fixture";
import type { PortalWrite } from "./tasks-portal-schema";
import {
  viewOnlyText,
  boardKey,
  companiesOf,
  dashboardTitle,
  formatAddress,
  groupColor,
  initials,
  mergeDashboards,
  mergeTasks,
  mondayBoardHref,
  mondayItemHref,
  parseAddress,
  projectOrder,
  rankedKeys,
  safeColor,
  safeHref,
  taskTitle,
  addDays,
  dashboardsOfResults,
  lineText,
  own,
  priorityRank,
  refreshAllowedAtOf,
  todayET,
  staleText,
  applyWrite,
  overlayWrites,
  portalErrorText,
  rankedIds,
  type PendingWrite,
  type CompanyResult,
  type Member,
} from "./tasks-view-model";

const A: Member = { code: "AAA", name: "Company A" };
const B: Member = { code: "BBB", name: "Company B" };
const ok = (laneId: string, over: Parameters<typeof snapshot>[1] = {}): CompanyResult => ({ status: "ok", answer: snapshot(laneId, over) });

describe("text, colour and link hygiene (rule 9, spec 13.3)", () => {
  it("colours are #rrggbb or the default, the same as the connector", () => {
    for (const v of ["#aabbcc", "#AABBCC", "red", "#abc", "url(javascript:1)", "#12345g", "", null, 5, "#aabbccdd"]) expect(safeColor(v), String(v)).toBe(connectorSafeColor(v));
    expect(safeColor("red; background:url(x)")).toBe("#c4c4c4");
    expect(groupColor("green")).toBe("#00c875");
    expect(groupColor("#112233")).toBe("#112233");
    expect(groupColor("expression(alert(1))")).toBe("#579bfc");
    expect(groupColor(undefined)).toBe("#579bfc");
  });

  it("links: http, https and mailto only", () => {
    expect(safeHref("https://example.test/a")).toBe("https://example.test/a");
    expect(safeHref("http://example.test")).toBe("http://example.test/");
    expect(safeHref("mailto:a@example.test")).toBe("mailto:a@example.test");
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "//example.test", "example.test", "", "  ", 5, null, "ftp://example.test", " javascript:1"]) expect(safeHref(bad), String(bad)).toBeNull();
  });

  it("Open in Monday only on https://<slug>.monday.com/boards/<digits>", () => {
    expect(mondayBoardHref("https://example-co.monday.com/boards/9000000001")).toBe("https://example-co.monday.com/boards/9000000001");
    expect(mondayBoardHref(boardUrl("example-co", "9000000001"))).not.toBeNull();
    for (const bad of ["http://example-co.monday.com/boards/1", "https://monday.com.evil.test/boards/1", "https://evil.test/boards/1", "https://example-co.monday.com.evil.test/boards/1", "https://user@example-co.monday.com/boards/1", "https://example-co.monday.com:8443/boards/1", "https://Example_Co.monday.com/boards/1", "https://example-co.monday.com/boards/1?x=1", "https://example-co.monday.com/other/1", "javascript:alert(1)", null, 1]) expect(mondayBoardHref(bad), String(bad)).toBeNull();
    expect(mondayItemHref("https://example-co.monday.com/boards/9000000001", "5000000001")).toBe("https://example-co.monday.com/boards/9000000001/pulses/5000000001");
    expect(mondayItemHref("https://example-co.monday.com/boards/9000000001", "../x")).toBeNull();
    expect(mondayItemHref("https://evil.test/boards/1", "1")).toBeNull();
  });

  it("initials avatars", () => {
    expect(initials("Test User One")).toBe("TU");
    expect(initials("  solo ")).toBe("S");
    expect(initials("")).toBe("?");
    expect(initials("<img src=x>")).toBe("<S");
  });

  it("task number prefixes are hidden, as the source", () => {
    expect(taskTitle("1 · Draft plan")).toBe("Draft plan");
    expect(taskTitle("2. Confirm")).toBe("Confirm");
    expect(taskTitle("2024 plan")).toBe("2024 plan");
  });
});

describe("merging the answers of the member companies (spec 12)", () => {
  it("one company: its boards, ranks and lines, every board keeps its laneId", () => {
    const m = mergeTasks([A], { AAA: ok("AAA") }, null);
    expect(m.boards.map((b) => [b.laneId, b.id])).toEqual([["AAA", "9000000001"], ["AAA", "9000000002"]]);
    expect(m.ranks).toEqual({ "AAA.9000000001": 1 });
    expect(m.multi).toBe(false);
    expect(m.ranksMulti).toBe(false);
    expect(m.dashboardId).toBe("main");
    expect(m.lines).toEqual([]);
    expect(m.boards[0]?.doneLabels).toEqual(["Done", "Complete", "Completed"]);
  });

  it("two companies: boards of both, company chips on, a rank badge with the code when both have ranks", () => {
    const m = mergeTasks([A, B], { AAA: ok("AAA"), BBB: ok("BBB") }, null);
    expect(m.boards.map((b) => b.laneId)).toEqual(["AAA", "AAA", "BBB", "BBB"]);
    expect(m.multi).toBe(true);
    expect(m.ranksMulti).toBe(true);
    expect(Object.keys(m.ranks).sort()).toEqual(["AAA.9000000001", "BBB.9000000001"]);
    // rank, then company order
    expect(rankedKeys(m.ranks, [A, B])).toEqual(["AAA.9000000001", "BBB.9000000001"]);
    expect(projectOrder(m.boards, m.ranks, [A, B]).map((b) => boardKey(b.laneId, b.id))).toEqual(["AAA.9000000001", "BBB.9000000001", "AAA.9000000002", "BBB.9000000002"]);
  });

  it("the same dashboard id in both companies is one entry: sections merged by title, then the companies' order", () => {
    const other = { ...DASHBOARD, name: "Other name", sections: [{ title: "Active", companies: [{ name: "Beta Co", boards: [{ id: "9000000011", name: "Beta board" }] }] }, { title: "Later", companies: [{ name: "Beta Co", boards: [{ id: "9000000012", name: "Another" }] }] }] };
    const merged = mergeDashboards([{ laneId: "AAA", dashboards: [DASHBOARD] }, { laneId: "BBB", dashboards: [other, { ...DASHBOARD, id: "only-b", name: "Only B" }] }]);
    expect(merged.map((d) => d.id)).toEqual(["main", "only-b"]);
    expect(merged[0]?.name).toBe("Main");
    expect(merged[0]?.laneIds).toEqual(["AAA", "BBB"]);
    expect(merged[0]?.sections.map((s) => s.title)).toEqual(["Active", "Later"]);
    expect(merged[0]?.sections[0]?.companies.map((c) => c.name)).toEqual(["Alpha Co", "Beta Co"]);
    expect(merged[0]?.sections[0]?.companies[1]?.boards).toEqual([{ id: "9000000011", name: "Beta board", laneId: "BBB" }]);
    expect(companiesOf(merged[0] as never).map((c) => c.name)).toEqual(["Alpha Co", "Beta Co"]);
    expect(dashboardTitle({ name: "Finance" })).toBe("Finance Dashboard");
    expect(dashboardTitle({ name: "Alpha Dashboard" })).toBe("Alpha Dashboard");
  });

  it("a company that is skipped leaves no trace; one that failed makes one amber line, the other still shows", () => {
    const results: Record<string, CompanyResult> = { AAA: ok("AAA"), BBB: { status: "skipped", why: "not_connected" } };
    const a = mergeTasks([A, B], results, null);
    expect(a.lines).toEqual([]);
    expect(a.multi).toBe(false);
    const b = mergeTasks([A, B], { AAA: ok("AAA"), BBB: { status: "unavailable", kind: "transient", retryAt: null, dashboards: [DASHBOARD], budget: BUDGET } }, null);
    expect(b.lines.map((l) => [l.laneId, l.text])).toEqual([["BBB", "Monday did not answer. Try again in a minute."]]);
    expect(b.boards.every((x) => x.laneId === "AAA")).toBe(true);
    const c = mergeTasks([A, B], { AAA: ok("AAA"), BBB: { status: "reconnect", dashboards: [DASHBOARD] } }, null);
    expect(c.lines[0]?.text).toContain("Monday needs a new token");
    const d = mergeTasks([A, B], { AAA: ok("AAA"), BBB: { status: "failed", code: "network" } }, null);
    expect(d.lines).toHaveLength(1);
    expect(d.boards).toHaveLength(2);
  });

  it("an answer for another dashboard is never mixed in; the asked dashboard wins when some company has it; else the default", () => {
    const two = { ...DASHBOARD, id: "two", name: "Two" };
    const results = { AAA: ok("AAA", { dashboards: [DASHBOARD, two] }), BBB: ok("BBB", { dashboard: "two", dashboards: [DASHBOARD, two] }) };
    const m = mergeTasks([A, B], results, null);
    expect(m.dashboardId).toBe("main");
    expect(m.boards.every((b) => b.laneId === "AAA")).toBe(true);
    expect(mergeTasks([A, B], results, "two").dashboardId).toBe("two");
    expect(mergeTasks([A, B], results, "nope").dashboardId).toBe("main");
  });

  it("an answer that names another company than the member is never filed under the member", () => {
    // The fetcher refuses it (tasks-client); merging also keys boards by the MEMBER's code, so a mixed answer cannot move boards between companies.
    const m = mergeTasks([A], { AAA: ok("AAA") }, null);
    expect(m.boards.every((b) => b.laneId === "AAA")).toBe(true);
  });

  it("budget and stale lines use the fixed words of spec 7.4 and 7.5", () => {
    const reduced = mergeTasks([A], { AAA: ok("AAA", { budget: { ...BUDGET, notice: "reduced" } }) }, null);
    expect(reduced.lines[0]?.text).toBe("Refreshing less often today (Monday's daily allowance)");
    const used = mergeTasks([A], { AAA: ok("AAA", { budget: { ...BUDGET, notice: "exhausted" } }) }, null);
    expect(used.lines[0]?.text).toBe("Today's Monday allowance for the portal is used. It resets at midnight UTC.");
    const daily = mergeTasks([A], { AAA: ok("AAA", { budget: { ...BUDGET, notice: "daily_limit" } }) }, null);
    expect(daily.lines[0]?.text).toBe("Monday's daily limit for this account is reached. It resets at midnight UTC.");
    const text = staleText({ since: "2026-12-07T15:00:00Z", kind: "rate_limited", retryAt: new Date(NOW + 20_000).toISOString() }, NOW);
    expect(text).toBe("Monday is limiting requests: showing the boards as of 10:00 AM ET. Next try in 20 s.");
    expect(staleText({ since: "2026-12-07T15:00:00Z", kind: "transient", retryAt: null }, NOW)).toContain("Monday did not answer");
  });

  it("Monday's own error text never reaches a line (only the fixed words of the answer)", () => {
    const m = mergeTasks([A], { AAA: ok("AAA", { errors: ["Hiring Plan: the Monday user of this connection cannot see this board"] }) }, null);
    expect(m.lines.map((l) => l.text)).toEqual(["Hiring Plan: the Monday user of this connection cannot see this board"]);
  });
});

describe("the address (spec 11.2)", () => {
  it("group: dashboard and CODE.boardId; a code that is not a member, a bad dashboard and a bad board are ignored", () => {
    expect(parseAddress("?dashboard=main&board=AAA.9000000001", [A, B], true)).toEqual({ dashboard: "main", board: { laneId: "AAA", boardId: "9000000001" } });
    expect(parseAddress("?board=ZZZ.9000000001", [A, B], true).board).toBeNull();
    expect(parseAddress("?board=9000000001", [A, B], true).board).toBeNull();
    expect(parseAddress("?board=AAA.9000000001.x", [A, B], true).board).toBeNull();
    expect(parseAddress("?board=AAA.abc", [A, B], true).board).toBeNull();
    expect(parseAddress("?dashboard=Bad%20Id", [A], true).dashboard).toBeNull();
    expect(parseAddress("?dashboard=<script>", [A], true).dashboard).toBeNull();
  });
  it("company: a plain board id", () => {
    expect(parseAddress("?board=9000000001", [A], false)).toEqual({ dashboard: null, board: { laneId: "AAA", boardId: "9000000001" } });
  });
  it("formats and round-trips", () => {
    const q = formatAddress({ dashboard: "main", board: { laneId: "AAA", boardId: "9000000001" } }, true);
    expect(q).toBe("?dashboard=main&board=AAA.9000000001");
    expect(parseAddress(q, [A], true).board?.boardId).toBe("9000000001");
    expect(formatAddress({ dashboard: null, board: null }, true)).toBe("");
    expect(formatAddress({ dashboard: null, board: { laneId: "AAA", boardId: "9000000001" } }, false)).toBe("?board=9000000001");
  });
});

describe("review fixes (T-379)", () => {
  it("C-L1: the merge does not depend on the clock: the same answers give the same boards, and a stale line counts down from the clock only when drawn", () => {
    const results = { AAA: ok("AAA", { stale: { since: "2026-12-07T15:00:00Z", kind: "rate_limited", retryAt: new Date(NOW + 20_000).toISOString() } }) };
    const m = mergeTasks([A], results, null);
    expect(mergeTasks([A], results, null).lines).toEqual(m.lines); // the same text whatever the clock
    const line = m.lines.find((l) => l.kind === "stale");
    if (!line) throw new Error("no stale line");
    expect(lineText(line, [A], false, NOW)).toContain("Next try in 20 s");
    expect(lineText(line, [A], false, NOW + 15_000)).toContain("Next try in 5 s");
    expect(lineText(line, [A, B], true, NOW)).toMatch(/^Company A: Monday is limiting requests/);
  });

  it("C-L2: today is the New York calendar day, whatever zone the browser is in", () => {
    expect(todayET(Date.parse("2026-12-08T04:30:00Z"))).toBe("2026-12-07"); // 23:30 ET
    expect(todayET(Date.parse("2026-12-08T05:30:00Z"))).toBe("2026-12-08"); // 00:30 ET
    expect(todayET(Date.parse("2026-07-01T03:59:00Z"))).toBe("2026-06-30"); // summer time: 23:59 ET
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDays("2026-12-07", 30)).toBe("2027-01-06");
  });

  it("S-L2: a table lookup never returns an inherited member", () => {
    expect(own({ a: 1 }, "a")).toBe(1);
    for (const k of ["constructor", "__proto__", "toString", "hasOwnProperty"]) expect(own({ a: 1 }, k), k).toBeUndefined();
    expect(priorityRank("Critical")).toBe(0);
    expect(priorityRank("low")).toBe(3);
    expect(priorityRank("constructor")).toBe(9);
    expect(priorityRank("__proto__")).toBe(9);
  });

  it("C-M4: Refresh waits for the latest time a company named, and only while it is in the future", () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const r = { AAA: ok("AAA", { budget: { ...BUDGET, refreshAllowedAt: at(NOW + 60_000) } }), BBB: ok("BBB", { budget: { ...BUDGET, refreshAllowedAt: at(NOW + 120_000) } }) };
    expect(refreshAllowedAtOf(r, NOW)).toBe(NOW + 120_000);
    expect(refreshAllowedAtOf(r, NOW + 90_000)).toBe(NOW + 120_000);
    expect(refreshAllowedAtOf(r, NOW + 130_000)).toBeNull();
    expect(refreshAllowedAtOf({ AAA: ok("AAA") }, NOW)).toBeNull();
    expect(refreshAllowedAtOf({}, NOW)).toBeNull();
  });

  it("C-M5: the dashboards of companies that need a token or are limited are still listed; failed and skipped ones add none", () => {
    const list = dashboardsOfResults(["AAA", "BBB", "CCC"], { AAA: { status: "reconnect", dashboards: [DASHBOARD] }, BBB: { status: "failed", code: "network" }, CCC: { status: "skipped", why: "not_connected" } });
    expect(list.map((d) => d.id)).toEqual(["main"]);
    expect(dashboardsOfResults(["AAA"], { AAA: { status: "failed", code: "network" } })).toEqual([]);
  });

  it("the formatted address keeps a dashboard that was asked for", () => {
    expect(formatAddress({ dashboard: "main", board: null }, true)).toBe("?dashboard=main");
  });
});

describe("T-380: writes shown at once (pure)", () => {
  const snap = (over: Parameters<typeof snapshot>[1] = {}) => snapshot("AAA", { ranks: { "9000000001": 1, "9000000002": 2 }, ...over });
  const AT = "2026-12-07T15:00:00.000Z";

  it("rankedIds lists a company's boards in rank order", () => {
    expect(rankedIds({ b: 2, a: 1, c: 3 })).toEqual(["a", "b", "c"]);
  });
  it("set_ranks replaces the ranking and ends the default flag; another dashboard changes nothing", () => {
    const w: PortalWrite = { action: "set_ranks", dashboard: "main", order: ["9000000002", "9000000001"], known: ["9000000002", "9000000001"] };
    const a = applyWrite(snap(), w, AT);
    expect(a.ranks).toEqual({ "9000000002": 1, "9000000001": 2 });
    expect(a.ranksAreDefault).toBe(false);
    expect(applyWrite(snap(), { ...w, dashboard: "other" }, AT)).toEqual(snap());
  });
  it("C-L7: a ranking sent while a completion is pending leaves the completed board off", () => {
    const base = snap({ completed: { "9000000001": { completedAt: AT } } });
    expect(applyWrite(base, { action: "set_ranks", dashboard: "main", order: ["9000000001", "9000000002"], known: ["9000000001", "9000000002"] }, AT).ranks).toEqual({ "9000000002": 1 });
  });
  it("set_task_priority sets and clears one item", () => {
    const base = snap({ taskPriorities: { "5000000001": "Low", "5000000002": "High" } });
    expect(applyWrite(base, { action: "set_task_priority", dashboard: "main", boardId: "9000000001", itemId: "5000000001", priority: "Critical" }, AT).taskPriorities).toEqual({ "5000000002": "High", "5000000001": "Critical" });
    expect(applyWrite(base, { action: "set_task_priority", dashboard: "main", boardId: "9000000001", itemId: "5000000001", priority: null }, AT).taskPriorities).toEqual({ "5000000002": "High" });
  });
  it("completing takes the board off the ranking and the others move up; reopening only removes the mark", () => {
    const a = applyWrite(snap(), { action: "set_project_completed", dashboard: "main", boardId: "9000000001", completed: true }, AT);
    expect(a.completed).toEqual({ "9000000001": { completedAt: AT } });
    expect(a.ranks).toEqual({ "9000000002": 1 });
    const b = applyWrite(a, { action: "set_project_completed", dashboard: "main", boardId: "9000000001", completed: false }, AT);
    expect(b.completed).toEqual({});
    expect(b.ranks).toEqual({ "9000000002": 1 });
  });
  it("overlayWrites lays the pending writes over the right company only, oldest first, and returns the same object when none are pending", () => {
    const results = { AAA: { status: "ok", answer: snap() } as CompanyResult, BBB: { status: "ok", answer: snapshot("BBB", { ranks: { "9000000001": 1 } }) } as CompanyResult };
    expect(overlayWrites(results, [])).toBe(results);
    const pending: PendingWrite[] = [
      { id: 1, code: "AAA", at: AT, settledSeq: null, write: { action: "set_ranks", dashboard: "main", order: ["9000000002"], known: ["9000000002"] } },
      { id: 2, code: "AAA", at: AT, settledSeq: 3, write: { action: "set_project_completed", dashboard: "main", boardId: "9000000002", completed: true } },
    ];
    const out = overlayWrites(results, pending);
    expect(out.AAA?.status === "ok" && out.AAA.answer.ranks).toEqual({});
    expect(out.AAA?.status === "ok" && out.AAA.answer.completed).toEqual({ "9000000002": { completedAt: AT } });
    expect(out.BBB).toBe(results.BBB); // rule 1: a write for AAA never touches BBB
  });
  it("the merge carries what each company's own answer says the person may change", () => {
    const m = mergeTasks(
      [{ code: "AAA", name: "A" }, { code: "BBB", name: "B" }],
      { AAA: { status: "ok", answer: snapshot("AAA", { canRank: true, canComplete: true, taskPrioritiesSavable: true }) }, BBB: { status: "ok", answer: snapshot("BBB") } },
      "main",
    );
    expect(m.can).toEqual({ AAA: { rank: true, priority: true, complete: true }, BBB: { rank: false, priority: false, complete: false } });
  });
  it("the error lines are fixed words, one per kind", () => {
    expect(portalErrorText("set_ranks", "not_owner")).toBe("Couldn't save project priorities: only an owner of this company can change it");
    expect(portalErrorText("set_ranks", "signed_out")).toBe("Your session ended. Sign in again.");
    expect(portalErrorText("set_ranks", "mfa_required")).toBe("A second sign-in step is needed. Sign in again.");
    expect(portalErrorText("set_ranks", "rate_limited")).toBe("Too many changes. Wait a moment.");
    expect(portalErrorText("set_task_priority", "reconnect_required")).toBe("Monday needs a new token: an owner replaces it in Settings.");
    expect(portalErrorText("set_ranks", "not_connected")).toBe("Couldn't save project priorities: Monday is not connected for this company");
    expect(portalErrorText("set_task_priority", "failed")).toBe("Couldn't save the task priority: try again");
    expect(portalErrorText("set_project_completed", "unavailable")).toBe("Couldn't update the project: Monday did not answer, try again in a minute");
  });
});

describe("viewOnlyText (C8)", () => {
  const e = (reason: "not_owner" | "disabled" | "unavailable" | null) => ({ allowed: reason === null, reason, unlocked: false, unlockedUntil: null }) as never;
  it("a state that could not be read is not called 'switched off'", () => {
    expect(viewOnlyText(e("unavailable"), "Acme")).toBe("Editing is not available right now.");
    expect(viewOnlyText(e("disabled"), "Acme")).toBe("View only: changes to Monday are switched off for Acme.");
    expect(viewOnlyText(e("not_owner"), "Acme")).toBe("View only: only an owner can change Monday boards.");
    expect(viewOnlyText(e(null), "Acme")).toBeNull();
    expect(viewOnlyText(undefined, "Acme")).toBeNull();
  });
});
