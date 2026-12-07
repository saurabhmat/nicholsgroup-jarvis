import { describe, expect, it } from "vitest";
import { boardUrl, cleanLine, cleanText, detectRoles, isArchiveLabel, isDoneLabel, isSkippedGroup, normalizeBoard, normalizeColumns, safeColor, statusLabels, subitemsBoardId, type RawBoard } from "./pure";

const col = (id: string, title: string, type: string) => ({ id, title, type });

describe("detectRoles (ported from the source application; column roles by type and title)", () => {
  it("status: a status column titled Status or Task Status, else any containing status", () => {
    expect(detectRoles([col("a", "Stage status", "status"), col("b", "Status", "status")]).status).toBe("b");
    expect(detectRoles([col("a", "Stage status", "status"), col("b", "Task Status", "status")]).status).toBe("b");
    expect(detectRoles([col("a", "Stage status", "status")]).status).toBe("a");
    expect(detectRoles([col("a", "Status", "text")]).status).toBeNull();
  });
  it("priority: a status column titled Priority, else one containing priority except those starting Exec", () => {
    expect(detectRoles([col("a", "Exec Priority", "status"), col("b", "Priority", "status")]).priority).toBe("b");
    expect(detectRoles([col("a", "Exec Priority", "status")]).priority).toBeNull();
    expect(detectRoles([col("a", "Task priority level", "status")]).priority).toBe("a");
  });
  it("owner: a people column (owner, then person or assignee, then any), else a text column titled Owner", () => {
    expect(detectRoles([col("a", "Team", "people"), col("b", "Owner", "people")]).owner).toBe("b");
    expect(detectRoles([col("a", "Team", "people"), col("b", "Assignee", "people")]).owner).toBe("b");
    expect(detectRoles([col("a", "Team", "people")]).owner).toBe("a");
    expect(detectRoles([col("a", "Notes", "text"), col("b", "Owners", "text")]).owner).toBe("b");
    expect(detectRoles([col("a", "Notes", "text")]).owner).toBeNull();
  });
  it("due: a date column containing due, else the first date column", () => {
    expect(detectRoles([col("a", "Start", "date"), col("b", "Due date", "date")]).due).toBe("b");
    expect(detectRoles([col("a", "Start", "date"), col("b", "End", "date")]).due).toBe("a");
    expect(detectRoles([]).due).toBeNull();
  });
});

describe("labels, colours and text hygiene", () => {
  const settings = { labels: { "0": "Working on it", "1": "Done", "2": "Old", "x": "Bad", "3": "Archive" }, labels_colors: { "0": { color: "#fdab3d" }, "1": { color: "red" }, "3": { color: "#C4C4C4" } }, labels_positions_v2: { "0": 5, "1": 2, "3": 9 }, deactivated_labels: [2] };
  it("reads index, label and colour; drops deactivated labels and non-numeric keys; orders by position", () => {
    expect(statusLabels(settings)).toEqual([
      { index: 1, label: "Done", color: "#c4c4c4" },
      { index: 0, label: "Working on it", color: "#fdab3d" },
      { index: 3, label: "Archive", color: "#c4c4c4" },
    ]);
  });
  it("settings may come as a JSON string (older shape) or garbage", () => {
    expect(statusLabels(JSON.stringify(settings))).toHaveLength(3);
    expect(statusLabels("{not json")).toEqual([]);
    expect(statusLabels(null)).toEqual([]);
  });
  it("a colour that is not #rrggbb becomes the neutral grey", () => {
    for (const bad of ["red", "#fff", "#12345g", "javascript:1", "", null, 5, "url(x)"]) expect(safeColor(bad)).toBe("#c4c4c4");
    expect(safeColor("#00C875")).toBe("#00c875");
  });
  it("removes control characters and cuts long text", () => {
    expect(cleanText("a\u0000b\u0020c\n\td\u0085e")).toBe("ab\u0020c\n de");
    expect(cleanText("x".repeat(50), 10)).toHaveLength(10);
    expect(cleanText(5)).toBe("");
  });
  it("keeps paragraph breaks so words are not joined, and turns \\r\\n, \\r and a tab into plain breaks and spaces", () => {
    expect(cleanText("First paragraph.\r\nSecond paragraph.\rThird")).toBe("First paragraph.\nSecond paragraph.\nThird");
    expect(cleanText("one\u2028two\u2029three\tfour")).toBe("one\ntwo\nthree four");
    expect(cleanText("a\n\nb")).toBe("a\n\nb");
    expect(cleanLine("Name\r\nwith break\nand more")).toBe("Name with break and more");
  });
  it("the board link only for a plain slug and a numeric id", () => {
    expect(boardUrl("example-co", "9000000001")).toBe("https://example-co.monday.com/boards/9000000001");
    for (const slug of ["Example", "a.b", "a/b", "", null, "x".repeat(64)]) expect(boardUrl(slug, "1")).toBeNull();
    expect(boardUrl("ok", "12/../3")).toBeNull();
  });
  it("done, archive and skipped-group tests are case-insensitive exact matches", () => {
    expect(isDoneLabel(" DONE ", ["Done", "Complete"])).toBe(true);
    expect(isDoneLabel("Done!", ["Done"])).toBe(false);
    expect(isDoneLabel(null, ["Done"])).toBe(false);
    expect(isArchiveLabel("archived", ["Archive", "Archived"])).toBe(true);
    expect(isArchiveLabel("Archive it", ["Archive"])).toBe(false);
    expect(isSkippedGroup("project summary", ["Project Summary"])).toBe(true);
    expect(isSkippedGroup("Project Summary 2", ["Project Summary"])).toBe(false);
  });
  it("the subitems board id comes from a subtasks column's settings", () => {
    expect(subitemsBoardId({ boardIds: [9000000099] })).toBe("9000000099");
    expect(subitemsBoardId({ boardIds: ["0123"] })).toBeNull();
    expect(subitemsBoardId({})).toBeNull();
  });
});

const raw = (over: Partial<RawBoard> = {}): RawBoard => ({
  id: "9000000001",
  name: "Website Refresh",
  columns: [
    { id: "name", title: "Task", type: "name", settings: {} },
    { id: "status", title: "Status", type: "status", settings: { labels: { "0": "Working", "1": "Done", "2": "Archive" } } },
    { id: "date", title: "Due date", type: "date", settings: {} },
    { id: "subitems", title: "Subitems", type: "subtasks", settings: { boardIds: [9000000099] } },
  ],
  groups: [
    { id: "g1", title: "Backlog", color: "#579bfc" },
    { id: "g2", title: "Project Summary", color: "#9d50dd" },
  ],
  items: [
    { id: "1", name: "Open", updatedAt: "", groupId: "g1", values: { status: { text: "Working", value: null } }, subitems: [] },
    { id: "2", name: "Old", updatedAt: "", groupId: "g1", values: { status: { text: "Archive", value: null } }, subitems: [] },
    { id: "3", name: "Summary row", updatedAt: "", groupId: "g2", values: { status: { text: "Working", value: null } }, subitems: [] },
  ],
  ...over,
});
const opts = { company: "Alpha Co", slug: "example-co", archiveLabels: ["Archive", "Archived"], skippedGroupTitles: ["Project Summary"], noDueDates: false, subitemColumns: [] };

describe("normalizeBoard", () => {
  it("drops the name column, skipped groups with their items, and splits archived items", () => {
    const b = normalizeBoard(raw(), opts);
    expect(b.nameTitle).toBe("Task");
    expect(b.columns.map((c) => c.id)).toEqual(["status", "date", "subitems"]);
    expect(b.columns[2]?.subitemsBoardId).toBe("9000000099");
    expect(b.groups.map((g) => g.id)).toEqual(["g1"]);
    expect(b.items.map((i) => i.id)).toEqual(["1"]);
    expect(b.archivedItems.map((i) => i.id)).toEqual(["2"]);
    expect(b.roles).toEqual({ status: "status", priority: null, owner: null, due: "date" });
    expect(b.url).toBe("https://example-co.monday.com/boards/9000000001");
    expect(b.company).toBe("Alpha Co");
  });
  it("keeps the archive label out of the status picker and says whether archiving is possible", () => {
    const b = normalizeBoard(raw(), opts);
    expect(b.columns[0]?.labels?.map((l) => l.label)).toEqual(["Working", "Done"]);
    expect(b.canArchive).toBe(true);
    const none = raw({ columns: raw().columns.map((c) => (c.id === "status" ? { ...c, settings: { labels: { "0": "Working", "1": "Done" } } } : c)) });
    expect(normalizeBoard(none, opts).canArchive).toBe(false);
  });
  it("a dashboard without due dates has no due role", () => {
    expect(normalizeBoard(raw(), { ...opts, noDueDates: true }).roles.due).toBeNull();
  });
  it("settings-driven labels: another archive label and skipped group", () => {
    const b = normalizeBoard(raw(), { ...opts, archiveLabels: ["Done"], skippedGroupTitles: [] });
    expect(b.items.map((i) => i.id).sort()).toEqual(["2", "3", "1"].sort());
    expect(normalizeColumns(raw().columns).find((c) => c.type === "name")).toBeUndefined();
  });
});
