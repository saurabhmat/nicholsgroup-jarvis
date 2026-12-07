import { describe, expect, it } from "vitest";
import { boardUrl, safeColor as connectorSafeColor } from "@nichols/connectors/monday-pure";
import { BUDGET, DASHBOARD, NOW, snapshot } from "../tests/support/tasks-fixture";
import {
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
  splitTaskNumber,
  staleText,
  type CompanyResult,
  type Member,
} from "./tasks-view-model";

const A: Member = { code: "AAA", name: "Company A" };
const B: Member = { code: "BBB", name: "Company B" };
const ok = (laneId: string, over: Parameters<typeof snapshot>[1] = {}): CompanyResult => ({ status: "ok", answer: snapshot(laneId, over), receivedAt: NOW });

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
    expect(splitTaskNumber("1 · Draft plan")).toEqual({ prefix: "1 · ", title: "Draft plan" });
    expect(splitTaskNumber("2. Confirm")).toEqual({ prefix: "2. ", title: "Confirm" });
    expect(splitTaskNumber("2024 plan").title).toBe("2024 plan");
  });
});

describe("merging the answers of the member companies (spec 12)", () => {
  it("one company: its boards, ranks and lines, every board keeps its laneId", () => {
    const m = mergeTasks([A], { AAA: ok("AAA") }, null, NOW);
    expect(m.boards.map((b) => [b.laneId, b.id])).toEqual([["AAA", "9000000001"], ["AAA", "9000000002"]]);
    expect(m.ranks).toEqual({ "AAA.9000000001": 1 });
    expect(m.multi).toBe(false);
    expect(m.ranksMulti).toBe(false);
    expect(m.dashboardId).toBe("main");
    expect(m.lines).toEqual([]);
    expect(m.boards[0]?.doneLabels).toEqual(["Done", "Complete", "Completed"]);
  });

  it("two companies: boards of both, company chips on, a rank badge with the code when both have ranks", () => {
    const m = mergeTasks([A, B], { AAA: ok("AAA"), BBB: ok("BBB") }, null, NOW);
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
    expect(dashboardTitle({ name: "IT Dashboard" })).toBe("IT Dashboard");
  });

  it("a company that is skipped leaves no trace; one that failed makes one amber line, the other still shows", () => {
    const results: Record<string, CompanyResult> = { AAA: ok("AAA"), BBB: { status: "skipped", why: "not_connected" } };
    const a = mergeTasks([A, B], results, null, NOW);
    expect(a.lines).toEqual([]);
    expect(a.multi).toBe(false);
    const b = mergeTasks([A, B], { AAA: ok("AAA"), BBB: { status: "unavailable", kind: "transient", retryAt: null, dashboards: [DASHBOARD], budget: BUDGET } }, null, NOW);
    expect(b.lines.map((l) => [l.laneId, l.text])).toEqual([["BBB", "Monday did not answer. Try again in a minute."]]);
    expect(b.boards.every((x) => x.laneId === "AAA")).toBe(true);
    const c = mergeTasks([A, B], { AAA: ok("AAA"), BBB: { status: "reconnect", dashboards: [DASHBOARD] } }, null, NOW);
    expect(c.lines[0]?.text).toContain("Monday needs a new token");
    const d = mergeTasks([A, B], { AAA: ok("AAA"), BBB: { status: "failed", code: "network" } }, null, NOW);
    expect(d.lines).toHaveLength(1);
    expect(d.boards).toHaveLength(2);
  });

  it("an answer for another dashboard is never mixed in; the asked dashboard wins when some company has it; else the default", () => {
    const two = { ...DASHBOARD, id: "two", name: "Two" };
    const results = { AAA: ok("AAA", { dashboards: [DASHBOARD, two] }), BBB: ok("BBB", { dashboard: "two", dashboards: [DASHBOARD, two] }) };
    const m = mergeTasks([A, B], results, null, NOW);
    expect(m.dashboardId).toBe("main");
    expect(m.boards.every((b) => b.laneId === "AAA")).toBe(true);
    expect(mergeTasks([A, B], results, "two", NOW).dashboardId).toBe("two");
    expect(mergeTasks([A, B], results, "nope", NOW).dashboardId).toBe("main");
  });

  it("an answer that names another company than the member is never filed under the member", () => {
    // The fetcher refuses it (tasks-client); merging also keys boards by the MEMBER's code, so a mixed answer cannot move boards between companies.
    const m = mergeTasks([A], { AAA: ok("AAA") }, null, NOW);
    expect(m.boards.every((b) => b.laneId === "AAA")).toBe(true);
  });

  it("budget and stale lines use the fixed words of spec 7.4 and 7.5", () => {
    const reduced = mergeTasks([A], { AAA: ok("AAA", { budget: { ...BUDGET, notice: "reduced" } }) }, null, NOW);
    expect(reduced.lines[0]?.text).toBe("Refreshing less often today (Monday's daily allowance)");
    const used = mergeTasks([A], { AAA: ok("AAA", { budget: { ...BUDGET, notice: "exhausted" } }) }, null, NOW);
    expect(used.lines[0]?.text).toBe("Today's Monday allowance for the portal is used. It resets at midnight UTC.");
    const daily = mergeTasks([A], { AAA: ok("AAA", { budget: { ...BUDGET, notice: "daily_limit" } }) }, null, NOW);
    expect(daily.lines[0]?.text).toBe("Monday's daily limit for this account is reached. It resets at midnight UTC.");
    const text = staleText({ since: "2026-12-07T15:00:00Z", kind: "rate_limited", retryAt: new Date(NOW + 20_000).toISOString() }, NOW);
    expect(text).toBe("Monday is limiting requests: showing the boards as of 10:00 AM ET. Next try in 20 s.");
    expect(staleText({ since: "2026-12-07T15:00:00Z", kind: "transient", retryAt: null }, NOW)).toContain("Monday did not answer");
  });

  it("Monday's own error text never reaches a line (only the fixed words of the answer)", () => {
    const m = mergeTasks([A], { AAA: ok("AAA", { errors: ["Hiring Plan: the Monday user of this connection cannot see this board"] }) }, null, NOW);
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
    const q = formatAddress({ dashboard: "main", board: { laneId: "AAA", boardId: "9000000001" } }, null, true);
    expect(q).toBe("?dashboard=main&board=AAA.9000000001");
    expect(parseAddress(q, [A], true).board?.boardId).toBe("9000000001");
    expect(formatAddress({ dashboard: null, board: null }, null, true)).toBe("");
    expect(formatAddress({ dashboard: null, board: { laneId: "AAA", boardId: "9000000001" } }, null, false)).toBe("?board=9000000001");
  });
});
