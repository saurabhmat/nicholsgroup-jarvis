import { mondaySchema } from "@nichols/core/lane-config";
import { describe, expect, it } from "vitest";
import { configuredBoardIds, dashboardBoardIds, labelOf, resolveDashboards, scannedWorkspaces, type ResolvedDashboard } from "./discovery";
import type { ScanResult } from "./reader";

const board = (id: string) => ({ id, name: `Setting ${id}` });
const settings = (over: Record<string, unknown> = {}) =>
  mondaySchema.parse({
    enabled: true,
    discovery: true,
    workspaces: [{ id: "9200000001", discover: true }, { id: "9200000002", discover: false }],
    hidden_board_ids: ["9000000003"],
    dashboards: [
      { id: "main", name: "Main", folder_id: "9100000001", sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: [board("9000000001"), board("9000000002")] }] }] },
      {
        id: "multi",
        name: "Multi",
        folder_id: "9100000002",
        new_boards_section: "Fresh",
        sections: [
          { title: "One", companies: [{ name: "Beta Co", boards: [board("9000000020")] }] },
          { title: "Two", companies: [{ name: "Gamma Co", boards: [board("9000000021")] }] },
        ],
      },
    ],
    ...over,
  });
const scan: ScanResult = {
  folders: [
    { id: "9100000001", name: "Alpha Co Projects", parent: null },
    { id: "9100000002", name: "Beta Folder", parent: null },
    { id: "9100000003", name: "Sub Folder", parent: "9100000001" },
    { id: "9100000004", name: "Sub of Beta", parent: "9100000002" },
    { id: "9100000009", name: "Unnamed Top", parent: null },
  ],
  boards: [
    { id: "9000000001", name: "Website Refresh", type: "board", folderId: "9100000001" },
    { id: "9000000003", name: "Hidden", type: "board", folderId: "9100000001" },
    { id: "9000000004", name: "New Board", type: "board", folderId: "9100000003" },
    { id: "9000000005", name: "Alpha New", type: "board", folderId: "9100000001" },
    { id: "9000000006", name: "In Unnamed Top", type: "board", folderId: "9100000009" },
    { id: "9000000007", name: "At the root", type: "board", folderId: null },
    { id: "9000000008", name: "Beta New", type: "board", folderId: "9100000004" },
    { id: "9000000099", name: "Sub items board", type: "sub_items_board", folderId: "9100000001" },
  ],
};
const live = (ids: string[]) => new Map(ids.map((id) => [id, `Live ${id}`]));

describe("resolveDashboards (spec 5.2)", () => {
  it("replaces setting names with live names and drops a board Monday no longer returns, and the empty company, section", () => {
    const d = resolveDashboards(settings({ discovery: false }), { folders: [], boards: [] }, live(["9000000001", "9000000020"]));
    expect(d[0]?.sections[0]?.companies[0]?.boards).toEqual([{ id: "9000000001", name: "Live 9000000001" }]);
    expect(d[1]?.sections.map((s) => s.title)).toEqual(["One"]);
  });
  it("a new board in a known top-level folder joins that dashboard's only list (by folder id, the sub folder too); hidden, configured, sub-item boards, root boards and unnamed folders do not", () => {
    const names = live(["9000000001", "9000000002", "9000000004", "9000000005", "9000000020", "9000000021"]);
    const d = resolveDashboards(settings(), scan, names);
    const main = d.find((x) => x.id === "main");
    expect(main?.sections).toHaveLength(1);
    expect(main?.sections[0]?.companies[0]?.boards.map((b) => b.id)).toEqual(["9000000001", "9000000002", "9000000005", "9000000004"]);
    expect(dashboardBoardIds(main as ResolvedDashboard)).not.toContain("9000000003");
    expect(dashboardBoardIds(main as ResolvedDashboard)).not.toContain("9000000099");
    expect(d.flatMap(dashboardBoardIds)).not.toContain("9000000006");
    expect(d.flatMap(dashboardBoardIds)).not.toContain("9000000007");
  });
  it("on a dashboard with several sections new boards go into the new boards section, grouped by their own folder", () => {
    const d = resolveDashboards(settings(), scan, live(["9000000001", "9000000002", "9000000020", "9000000021"]));
    const multi = d.find((x) => x.id === "multi");
    const fresh = multi?.sections.find((s) => s.title === "Fresh");
    expect(fresh?.companies).toEqual([{ name: "Sub of Beta", boards: [{ id: "9000000008", name: "Beta New" }] }]);
  });
  it("matches by folder id, never by name: a renamed folder keeps its dashboard", () => {
    const renamed: ScanResult = { ...scan, folders: scan.folders.map((f) => (f.id === "9100000001" ? { ...f, name: "Totally Renamed" } : f)) };
    const d = resolveDashboards(settings(), renamed, live(["9000000001", "9000000002", "9000000005"]));
    expect(dashboardBoardIds((d.find((x) => x.id === "main") as ResolvedDashboard))).toContain("9000000005");
  });
  it("discovery off, or no workspace to scan: only configured boards", () => {
    expect(scannedWorkspaces(settings())).toEqual(["9200000001"]);
    expect(scannedWorkspaces(settings({ discovery: false }))).toEqual([]);
    const d = resolveDashboards(settings({ workspaces: [{ id: "9200000001", discover: false }] }), scan, live(["9000000001", "9000000002"]));
    expect(dashboardBoardIds((d.find((x) => x.id === "main") as ResolvedDashboard))).toEqual(["9000000001", "9000000002"]);
  });
  it("a one-section dashboard whose boards are all gone gets its list back when a new board is discovered", () => {
    const d = resolveDashboards(settings(), scan, live(["9000000005"]));
    expect(d.find((x) => x.id === "main")?.sections[0]?.companies[0]?.name).toBe("Alpha Co");
    expect(dashboardBoardIds((d.find((x) => x.id === "main") as ResolvedDashboard))).toEqual(["9000000005", "9000000004"]);
  });
  it("a folder loop in the scan does not hang", () => {
    const loop: ScanResult = { folders: [{ id: "9100000001", name: "A", parent: "9100000002" }, { id: "9100000002", name: "B", parent: "9100000001" }], boards: [{ id: "9000000005", name: "X", type: "board", folderId: "9100000001" }] };
    expect(() => resolveDashboards(settings(), loop, live(["9000000005"]))).not.toThrow();
  });
  it("labelOf and the configured ids", () => {
    const s = settings();
    expect(configuredBoardIds(s)).toEqual(["9000000001", "9000000002", "9000000020", "9000000021"]);
    const d = resolveDashboards(s, scan, live(configuredBoardIds(s)));
    expect(labelOf((d[0] as ResolvedDashboard), "9000000002")).toEqual({ company: "Alpha Co", project: "Live 9000000002" });
    expect(labelOf((d[0] as ResolvedDashboard), "1")).toBeNull();
  });
});
