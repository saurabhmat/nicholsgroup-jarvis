// Test support for the Tasks page (T-379): a synthetic snapshot, the shape of `GET /api/lanes/<CODE>/tasks/snapshot`. Synthetic only: boards `9000000001`..., "Alpha Co", "Test User One", `example.test`.
// No id, name or person of any real board appears here (rules 2 and 10).
import type { MondayBoard, MondayCell, MondayItem } from "@nichols/connectors/monday-pure";
import type { TasksBudgetView, TasksDashboardView, TasksSnapshot } from "@/lib/tasks-types";
import type { TasksBoard } from "@/lib/tasks-view-model";

/** The browser clock of the tests: Dec 7, 2026, noon (local). */
export const NOW = new Date(2026, 11, 7, 12, 0, 0).getTime();

export const STATUS_LABELS = [
  { index: 0, label: "Working on it", color: "#fdab3d" },
  { index: 1, label: "Done", color: "#00c875" },
  { index: 2, label: "Stuck", color: "#e2445c" },
];
export const PRIORITY_LABELS = [
  { index: 0, label: "Critical", color: "#df2f4a" },
  { index: 1, label: "High", color: "#fb923c" },
  { index: 2, label: "Medium", color: "#fdab3d" },
  { index: 3, label: "Low", color: "#579bfc" },
];

const idx = (i: number): MondayCell => ({ text: null, value: { index: i } });
const cell = (text: string | null, value: unknown = null): MondayCell => ({ text, value });
export function item(id: string, boardId: string, name: string, over: { status?: number; priority?: number; due?: string | null; owner?: string | null; groupId?: string; subitems?: MondayItem[]; extra?: Record<string, MondayCell> } = {}): MondayItem {
  const values: Record<string, MondayCell> = { ...(over.extra ?? {}) };
  if (over.status !== undefined) values.status = { text: STATUS_LABELS[over.status]?.label ?? null, value: { index: over.status } };
  if (over.priority !== undefined) values.priority = { text: PRIORITY_LABELS[over.priority]?.label ?? null, value: { index: over.priority } };
  if (over.due) values.date = { text: over.due, value: { date: over.due } };
  if (over.owner) values.person = { text: over.owner === "1" ? "Test User One" : "Test User Two", value: { personsAndTeams: [{ id: Number(over.owner), kind: "person" }] } };
  return { id, name, boardId, groupId: over.groupId ?? "g1", updatedAt: "2026-12-06T10:00:00Z", values, subitems: over.subitems ?? [] };
}

export function board(id: string, name: string, items: MondayItem[], over: Partial<MondayBoard> = {}): MondayBoard {
  void idx;
  void cell;
  return {
    id,
    name,
    company: "Alpha Co",
    project: name,
    url: `https://example-co.monday.com/boards/${id}`,
    nameTitle: "Name",
    columns: [
      { id: "status", title: "Status", type: "status", labels: STATUS_LABELS },
      { id: "priority", title: "Priority", type: "status", labels: PRIORITY_LABELS },
      { id: "person", title: "Owner", type: "people" },
      { id: "date", title: "Due Date", type: "date" },
    ],
    groups: [{ id: "g1", title: "Active work", color: "green" }],
    items,
    archivedItems: [],
    subitemColumns: [],
    roles: { status: "status", priority: "priority", owner: "person", due: "date" },
    canArchive: true,
    ...over,
  };
}

/** Two boards: Website Refresh (1 overdue, 1 due in 7 days, 1 done) and Hiring Plan (1 stuck high, 1 archived). */
export function boards(): MondayBoard[] {
  const one = "9000000001";
  const two = "9000000002";
  return [
    board(one, "Website Refresh", [
      item("5000000001", one, "1 · Draft plan", { status: 0, priority: 0, due: "2026-12-01", owner: "1" }),
      item("5000000002", one, "Ship it", { status: 1, priority: 1, due: "2026-12-03", owner: "2" }),
      item("5000000003", one, "Review copy", { status: 0, priority: 2, due: "2026-12-10", owner: "1" }),
    ]),
    board(two, "Hiring Plan", [item("5000000004", two, "Interview round", { status: 2, priority: 1 })], { archivedItems: [item("5000000009", two, "Old role", { status: 1 })] }),
  ];
}

export const DASHBOARD: TasksDashboardView = {
  id: "main",
  name: "Main",
  icon: "dashboard",
  noDueDates: false,
  allColumns: false,
  ownersOnly: false,
  sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: [{ id: "9000000001", name: "Website Refresh" }, { id: "9000000002", name: "Hiring Plan" }] }] }],
};

export const BUDGET: TasksBudgetView = { budget: 500, used: 10, refreshSeconds: 60, idlePauseMinutes: 10, notice: null, resetsAt: "2026-12-08T00:00:00.000Z", refreshAllowedAt: null };

export function snapshot(laneId = "PKG", over: Partial<TasksSnapshot> = {}): TasksSnapshot {
  return {
    state: "ok",
    laneId,
    dashboards: [DASHBOARD],
    dashboard: "main",
    boards: boards(),
    users: [{ id: "1", name: "Test User One" }, { id: "2", name: "Test User Two" }],
    ranks: { "9000000001": 1 },
    ranksAreDefault: true,
    taskPriorities: {},
    completed: {},
    ranksSavable: false,
    taskPrioritiesSavable: false,
    completedSavable: false,
    editing: { allowed: false, reason: "not_live", unlocked: false, unlockedUntil: null },
    canComplete: false,
    canRank: false,
    doneLabels: ["Done", "Complete", "Completed"],
    showOnCompanyPage: true,
    errors: [],
    fetchedAt: "2026-12-07T11:59:00.000Z",
    stale: null,
    justRefreshed: false,
    budget: BUDGET,
    ...over,
  };
}

/** The board as the page holds it (with its company and done labels). */
export function tasksBoard(b: MondayBoard, laneId = "PKG", laneName = "Test Company"): TasksBoard {
  return { ...b, laneId, laneName, doneLabels: ["Done"], users: [{ id: "1", name: "Test User One" }, { id: "2", name: "Test User Two" }] };
}
