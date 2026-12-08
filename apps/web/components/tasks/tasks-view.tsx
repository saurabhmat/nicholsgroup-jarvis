"use client";
// The cross-board Tasks view (T-379; ported from the source's TasksView): the filter bar, the three stat cards and the projects table with its open-project task tables. Monday can be changed here only
// where `actions.edit` says the person may change that board's company (T-382: allowed AND unlocked): the cell editors, the inline rename, the archive column with its floating bar and confirmation dialog
// (at most 50 per click; disabled with a reason on a board whose Status has no Archive label); elsewhere none of it is drawn. The portal's own data can be changed (T-380) by an owner of the board's company: the rank select and the "Set priorities" editor, the
// task-priority select on boards without a Priority column and "Mark completed" with its dialog; they are drawn only when `actions.portal` says the person may (no dead control is drawn).
// Everything shown from Monday is text; counts and dates come from the view model (lib/tasks-view-model.ts). "Done" is the company's own `done_labels` (carried on each board), never a constant here.
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpRight, Building2, CheckCircle2, Calendar, CalendarClock, ChevronRight, CircleDashed, Flag, Flame, FolderKanban, ListChecks, Maximize2, SlidersHorizontal, X, Archive } from "lucide-react";
import { MAX_ARCHIVE_PER_CLICK } from "@/lib/tasks-edit-schema";
import { Fragment, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { cn } from "@nichols/ui";
import {
  addDays,
  boardKey,
  dateOf,
  groupColor,
  isDoneLabel,
  isHot,
  itemKey,
  labelFor,
  own,
  priorityRank,
  projectOrder,
  safeColor,
  NO_ARCHIVE_LABEL_TITLE,
  taskPrefix,
  taskTitle,
  todayET,
  type DueFilter,
  type MondayColumn,
  type MondayItem,
  type Member,
  type MergedBoardRef,
  type TasksBoard,
  isPlaceholder,
} from "@/lib/tasks-view-model";
import { cellSaver, nameSaver, type ViewActions } from "./board-view";
import CellEditor, { InlineText } from "./cell-editor";
import FilterSelect from "./filter-select";
import type { TaskPriorityWord } from "@/lib/tasks-portal-limits";
import PriorityEditor, { RankBadge, RankSelect } from "./priority-editor";

interface Row {
  item: MondayItem;
  board: TasksBoard;
  group: string;
  groupColor: string;
  status: string | null;
  priority: string | null;
  due: string | null;
  done: boolean;
}

const TASK_PRIORITY_COLORS: Record<string, string> = { Critical: "#df2f4a", High: "#fb923c", Medium: "#fdab3d", Low: "#579bfc" };
const TASK_PRIORITIES = ["Critical", "High", "Medium", "Low"] as const;

const DUE_OPTIONS: { value: DueFilter; label: string }[] = [
  { value: "", label: "Any due date" },
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Due today" },
  { value: "7", label: "Due in next 7 days" },
  { value: "14", label: "Due in next 14 days" },
  { value: "30", label: "Due in next 30 days" },
  { value: "later", label: "Due after 30 days" },
  { value: "none", label: "No due date" },
];

type SortKey = "task" | "status" | "priority" | "due";

// Priority filter value meaning "Critical or High"
const HOT = "__hot";
// Project filter value meaning "any priority project"
const PRIORITY_PROJECTS = "__priority";
// Project list cells: visible column lines, compact rows
const PROJECT_TH = "text-left px-3 py-2 border-r border-slate-200";
const PROJECT_TD = "px-3 py-2 border-r border-slate-200";

// What each summary card shows when clicked. 'total' is no card of its own: it's the reset state when an active card is clicked again.
type CardKey = "total" | "overdue" | "due7" | "hot";
const CARD_FILTERS: Record<CardKey, { due: DueFilter; hideDone: boolean; priority: string }> = {
  total: { due: "", hideDone: false, priority: "" },
  overdue: { due: "overdue", hideDone: false, priority: "" },
  due7: { due: "7", hideDone: true, priority: "" },
  hot: { due: "", hideDone: true, priority: HOT },
};

type ProjectView = { status: string; dueSort: "" | "asc" | "desc"; showArchived: boolean };
const DEFAULT_VIEW: ProjectView = { status: "", dueSort: "", showArchived: false };

/** Priority for a task on a board without a Priority column: saved on the portal, not in Monday (the source's select). Only drawn for an owner of the board's company. */
function TaskPrioritySelect({ value, onChange }: { value: string | null; onChange: (p: TaskPriorityWord | null) => void }) {
  const color = value ? own(TASK_PRIORITY_COLORS, value) : undefined;
  return (
    <select
      value={value ?? ""}
      onChange={(e) => onChange(TASK_PRIORITIES.find((w) => w === e.target.value) ?? null)}
      title="Priority (saved on this dashboard, not in Monday)"
      aria-label="Task priority"
      style={color ? { backgroundColor: color, borderColor: color } : undefined}
      className={cn("h-7 w-full cursor-pointer rounded-md border pl-2 pr-6 text-xs outline-none focus:ring-2 focus:ring-blue-200", value ? "font-semibold text-white" : "border-slate-300 bg-white text-slate-400")}
    >
      <option value="">—</option>
      {TASK_PRIORITIES.map((p) => (
        <option key={p} value={p}>
          {p}
        </option>
      ))}
    </select>
  );
}

export type TasksViewProps = {
  boards: TasksBoard[];
  /** The dashboard's source-label companies and their boards, for the filters. */
  companies: { name: string; boards: MergedBoardRef[] }[];
  members: readonly Member[];
  ranks: Readonly<Record<string, number>>;
  /** True when two or more companies have ranked boards: the badge then carries the company code. */
  ranksMulti: boolean;
  taskPriorities: Readonly<Record<string, string>>;
  actions: ViewActions;
  onOpenBoard: (key: string) => void;
  /** Opened projects show every Monday column (named as in Monday) instead of Due Date and Owner */
  allColumns?: boolean;
  /** The browser clock (ms): "today" for the due filters. */
  now: number;
};

export default function TasksView({ boards, companies, members, ranks, ranksMulti, taskPriorities, actions, onOpenBoard, allColumns = false, now }: TasksViewProps) {
  const [company, setCompany] = useState("");
  const [project, setProject] = useState("");
  const [task, setTask] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [hideDone, setHideDone] = useState(false);
  const [due, setDue] = useState<DueFilter>("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "due", dir: 1 });
  // Projects whose toggle is open (board keys)
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Inside each open project: its own status choice and due-date sort
  const [projectView, setProjectView] = useState<Record<string, ProjectView>>({});
  // Project waiting for the owner's "mark as completed?" confirmation
  const [confirmComplete, setConfirmComplete] = useState<{ laneId: string; boardId: string; name: string } | null>(null);
  /** The button that opened the dialog: focus goes back to it when the dialog closes. */
  const completeTrigger = useRef<HTMLElement | null>(null);
  const closeComplete = () => {
    setConfirmComplete(null);
    completeTrigger.current?.focus();
  };
  const portal = actions.portal;
  // Tasks ticked for archiving (`<CODE>.<itemId>` keys) and whether the "archive these?" confirmation is open (T-382)
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmArchive, setConfirmArchive] = useState(false);
  /** Where focus goes when the archive dialog closes (the bar's button unmounts while the dialog is open): the bar again after Cancel / Escape, the page after an archive. */
  const barButton = useRef<HTMLButtonElement | null>(null);
  const pageRoot = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeArchive = () => {
    restoreFocus.current = true;
    setConfirmArchive(false);
  };
  useEffect(() => {
    if (!confirmArchive && restoreFocus.current) {
      restoreFocus.current = false;
      (barButton.current ?? pageRoot.current)?.focus();
    }
  }, [confirmArchive, selected]);
  const editOn = (board: TasksBoard): boolean => actions.edit?.can(board.laneId) === true;
  const toggleSelected = (keys: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  const viewOf = (id: string): ProjectView => projectView[id] ?? DEFAULT_VIEW;
  const setView = (id: string, patch: Partial<ProjectView>) => setProjectView((prev) => ({ ...prev, [id]: { ...(prev[id] ?? DEFAULT_VIEW), ...patch } }));
  const toggleProject = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // "Today" is the calendar day of the business (America/New_York), whatever zone the browser is in; due dates are plain `YYYY-MM-DD` strings compared as strings.
  const today = todayET(now);
  const in30 = addDays(today, 30);

  const { rows, archivedRows } = useMemo(() => {
    const toRow = (board: TasksBoard, item: MondayItem): Row => {
      const g = board.groups.find((x) => x.id === item.groupId);
      const status = labelFor(board, board.roles.status, item);
      return {
        item,
        board,
        group: g?.title ?? "",
        groupColor: groupColor(g?.color ?? ""),
        status,
        priority: board.roles.priority ? labelFor(board, board.roles.priority, item) : (taskPriorities[itemKey(board.laneId, item.id)] ?? null),
        due: board.roles.due ? dateOf(item.values[board.roles.due]) : null,
        done: isDoneLabel(status, board.doneLabels),
      };
    };
    return {
      rows: boards.flatMap((board) => board.items.map((item) => toRow(board, item))),
      // Archived tasks only ever show inside their project, behind "Show archived"
      archivedRows: boards.flatMap((board) => (board.archivedItems ?? []).map((item) => toRow(board, item))),
    };
  }, [boards, taskPriorities]);
  // Dashboards without due dates hide every date-based column, filter and card
  const hasDue = boards.some((b) => b.roles.due);
  const projectCols = hasDue ? 6 : 5;

  const isOverdue = (r: Row) => !!r.due && r.due < today && !r.done;

  // "Next N days" runs from today to today + N and leaves out overdue tasks
  const matchesDue = (r: Row) => {
    switch (due) {
      case "":
        return true;
      case "overdue":
        return isOverdue(r);
      case "none":
        return !r.due;
      case "today":
        return r.due === today;
      case "later":
        return !!r.due && r.due > in30;
      default:
        return !!r.due && r.due >= today && r.due <= addDays(today, Number(due));
    }
  };

  // Boards spell some labels differently ("Not Started" / "Not started"), so merge them ignoring case
  const uniq = (xs: (string | null)[]) => {
    const seen = new Map<string, string>();
    for (const x of xs) if (x && !seen.has(x.toLowerCase())) seen.set(x.toLowerCase(), x);
    return [...seen.values()].sort();
  };
  const same = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase();
  const statusOptions = useMemo(() => uniq(rows.map((r) => r.status)), [rows]);
  const priorityOptions = useMemo(() => uniq(rows.map((r) => r.priority)).sort((a, b) => priorityRank(a) - priorityRank(b)), [rows]);
  // First colour Monday uses for each status / priority label, for the dots in the filters
  const labelColors = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of boards)
      for (const id of [b.roles.status, b.roles.priority])
        for (const l of b.columns.find((c) => c.id === id)?.labels ?? []) if (!m.has(l.label)) m.set(l.label, safeColor(l.color));
    for (const p of TASK_PRIORITIES) if (!m.has(p)) m.set(p, TASK_PRIORITY_COLORS[p] as string);
    return m;
  }, [boards]);

  const inCompany = (r: Row) => !company || r.board.company === company;
  const inProject = (r: Row) => !project || (project === PRIORITY_PROJECTS ? !!ranks[boardKey(r.board.laneId, r.board.id)] : boardKey(r.board.laneId, r.board.id) === project);
  // Task choices follow the company and project filters
  const taskOptions = rows
    .filter((r) => inCompany(r) && inProject(r))
    .map((r) => ({ value: itemKey(r.board.laneId, r.item.id), label: taskTitle(r.item.name), hint: [r.board.project, r.group].filter(Boolean).join(" · ") }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const filtered = rows.filter((r) => inCompany(r) && inProject(r) && (!task || itemKey(r.board.laneId, r.item.id) === task) && (!status || same(r.status, status)) && (!priority || (priority === HOT ? isHot(r.priority) : same(r.priority, priority))) && (!hideDone || !r.done) && matchesDue(r));

  const sorted = [...filtered].sort((a, b) => {
    const blankLast = (x: unknown, y: unknown): number | null => (x == null && y == null ? 0 : x == null ? 1 : y == null ? -1 : null);
    let cmp = 0;
    switch (sort.key === "due" && !hasDue ? "priority" : sort.key) {
      case "task":
        cmp = a.item.name.localeCompare(b.item.name);
        break;
      case "status":
        cmp = blankLast(a.status, b.status) ?? (a.status as string).localeCompare(b.status as string);
        break;
      case "priority": {
        const pa = a.priority ? priorityRank(a.priority) : null;
        const pb = b.priority ? priorityRank(b.priority) : null;
        cmp = blankLast(pa, pb) ?? (pa as number) - (pb as number);
        break;
      }
      case "due":
        cmp = blankLast(a.due, b.due) ?? (a.due as string).localeCompare(b.due as string);
        break;
    }
    return cmp * sort.dir;
  });

  const open = filtered.filter((r) => !r.done);
  const overdueCount = filtered.filter(isOverdue).length;
  const cardActive = (k: CardKey) => {
    const f = CARD_FILTERS[k];
    return due === f.due && hideDone === f.hideDone && priority === f.priority;
  };
  // Clicking a card applies its filter (or clears it if already on) and opens the projects to show the tasks
  const applyCard = (k: CardKey) => {
    const f = CARD_FILTERS[cardActive(k) && k !== "total" ? "total" : k];
    setDue(f.due);
    setHideDone(f.hideDone);
    setPriority(f.priority);
    setExpanded(new Set(boards.map((b) => boardKey(b.laneId, b.id))));
    document.getElementById("tasks-projects")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  const card = (k: CardKey, hint: string) => ({ onClick: () => applyCard(k), active: k !== "total" && cardActive(k), sub: k !== "total" && cardActive(k) ? "Filter on · click to reset" : hint });

  const allStats: StatCardProps[] = [
    { label: "Overdue", value: overdueCount, icon: AlertTriangle, tint: "bg-rose-50 text-rose-600", alert: overdueCount > 0, ...card("overdue", "Past due date · click to filter") },
    { label: "Due in 7 days", value: open.filter((r) => r.due && r.due >= today && r.due <= addDays(today, 7)).length, icon: CalendarClock, tint: "bg-amber-50 text-amber-600", ...card("due7", "Open, due soon · click to filter") },
    { label: "Critical / High", value: open.filter((r) => isHot(r.priority)).length, icon: Flame, tint: "bg-orange-50 text-orange-600", ...card("hot", "Open, high priority · click to filter") },
  ];
  const stats = hasDue ? allStats : allStats.filter((c) => c.label === "Critical / High");

  // Open and overdue counts per project, following the company filter only; ranked projects first (then company order)
  const projectCards = projectOrder(boards, ranks, members)
    .filter((b) => !company || b.company === company)
    .map((b) => {
      const mine = rows.filter((r) => r.board === b);
      const doneN = mine.filter((r) => r.done).length;
      return { board: b, key: boardKey(b.laneId, b.id), total: mine.length, open: mine.length - doneN, overdue: mine.filter(isOverdue).length };
    });

  // The companies whose projects this person may rank here (the server's word, per company), and their projects of the dashboard in the settings' order.
  const rankLanes = portal ? members.filter((m) => portal.canRank(m.code) && companies.some((c) => c.boards.some((b) => b.laneId === m.code))) : [];
  const editorProjects = companies.flatMap((c) => c.boards.filter((b) => rankLanes.some((l) => l.code === b.laneId)).map((b) => ({ laneId: b.laneId, id: b.id, name: b.name, company: c.name })));
  const canCompleteAny = portal ? projectCards.some((p) => portal.canComplete(p.board.laneId)) : false;

  const anyFilter = company || project || task || status || priority || hideDone || due;
  const clear = () => {
    setCompany("");
    setProject("");
    setTask("");
    setStatus("");
    setPriority("");
    setHideDone(false);
    setDue("");
  };

  // Every other Monday column, in board order (Priority and Status are already the first columns)
  const extraColumns = (board: TasksBoard) => (allColumns ? board.columns.filter((c) => c.id !== board.roles.status && c.id !== board.roles.priority && c.type !== "subtasks") : []);
  const columnCount = (board: TasksBoard) => (allColumns ? 3 + extraColumns(board).length : hasDue ? 5 : 4) + (editOn(board) ? 1 : 0);
  /** A task can be ticked for archive when its board has a Status column and a Status with an Archive label (the control is disabled, with its reason, otherwise). */
  const archiveReason = (board: TasksBoard): string | null => (!board.roles.status ? "This board has no Status column" : !board.canArchive ? NO_ARCHIVE_LABEL_TITLE : null);

  const roleCell = (r: Row, colId: string | null) => {
    const col: MondayColumn | undefined = colId ? r.board.columns.find((c) => c.id === colId) : undefined;
    if (!col) return <span className="px-1.5 text-slate-300" title="This board has no such column">n/a</span>;
    return <CellEditor col={col} cell={r.item.values[col.id]} users={r.board.users} onSave={cellSaver(actions, r.board, r.item, col)} archiveLabels={r.board.archiveLabels} />;
  };

  // The priority of a task on a board without a Priority column: set on the portal by an owner of the board's company, else shown as a coloured label
  const portalPriority = (r: Row) => {
    if (portal?.canPrioritise(r.board.laneId)) return <TaskPrioritySelect value={r.priority} onChange={(p) => portal.setTaskPriority(r.board, r.item, p)} />;
    const color = r.priority ? own(TASK_PRIORITY_COLORS, r.priority) : undefined;
    return (
      <span className={cn("block min-h-[28px] truncate rounded px-2 py-1 text-xs", r.priority ? "font-semibold text-white" : "text-slate-300")} style={color ? { backgroundColor: color } : undefined}>
        {r.priority ?? "—"}
      </span>
    );
  };

  // One task row inside a project toggle
  const taskRow = (r: Row) => (
    <tr key={itemKey(r.board.laneId, r.item.id)} className={cn("group border-b border-slate-200 hover:bg-slate-50", selected.has(itemKey(r.board.laneId, r.item.id)) && "bg-amber-50/60 hover:bg-amber-50")}>
      <td className="px-1 py-1.5 align-top">{r.board.roles.priority ? roleCell(r, r.board.roles.priority) : portalPriority(r)}</td>
      {editOn(r.board) && (
        <td className="px-1 py-1.5 text-center align-top">
          <input
            type="checkbox"
            checked={selected.has(itemKey(r.board.laneId, r.item.id))}
            onChange={(e) => toggleSelected([itemKey(r.board.laneId, r.item.id)], e.target.checked)}
            disabled={archiveReason(r.board) !== null || isPlaceholder(r.item.id)}
            title={archiveReason(r.board) ?? "Select to archive"}
            aria-label={`Select ${taskTitle(r.item.name)} to archive`}
            className="mt-1.5 h-4 w-4 cursor-pointer rounded border-slate-300 accent-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          />
        </td>
      )}
      <td className="px-1 py-1.5 align-top">{roleCell(r, r.board.roles.status)}</td>
      <td className="px-2 py-1.5">
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1">
            {/* The number in front of the name is hidden here (as in the source) */}
            <InlineText value={taskTitle(r.item.name)} onSave={nameSaver(actions, r.board, r.item, taskPrefix(r.item.name))} label={`Rename ${taskTitle(r.item.name)}`} className="font-medium" />
            <p className="truncate px-1.5 text-[11px]" style={{ color: r.groupColor }}>
              {r.group}
              {r.item.subitems.length > 0 && <span className="text-slate-400"> · {r.item.subitems.length} subitems</span>}
            </p>
          </div>
          {!isPlaceholder(r.item.id) && (
            <button onClick={() => actions.openItem(r.item, r.board)} className="mt-0.5 p-1 text-slate-300 opacity-0 hover:text-blue-600 focus-visible:opacity-100 group-hover:opacity-100" title="Open item" aria-label={`Open ${taskTitle(r.item.name)}`}>
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </td>
      {allColumns ? (
        extraColumns(r.board).map((c) => (
          <td key={c.id} className="px-1 py-1.5 align-top">
            {roleCell(r, c.id)}
          </td>
        ))
      ) : (
        <>
          {hasDue && <td className={cn("px-1 py-1.5 align-top", isOverdue(r) && "[&_span]:font-medium [&_span]:text-red-600")}>{roleCell(r, r.board.roles.due)}</td>}
          <td className="px-1 py-1.5 align-top">{roleCell(r, r.board.roles.owner)}</td>
        </>
      )}
    </tr>
  );

  // An archived task, shown greyed out behind "Show archived" (edit it in Monday)
  const archivedRow = (r: Row) => {
    const text = (colId: string | null) => (colId ? r.item.values[colId]?.text : "") || "—";
    return (
      <tr key={itemKey(r.board.laneId, r.item.id)} className="border-b border-slate-200 bg-slate-50/80 text-slate-400">
        <td className="px-2.5 py-2 align-top text-xs">{r.board.roles.priority ? text(r.board.roles.priority) : (r.priority ?? "—")}</td>
        {editOn(r.board) && <td className="px-1 py-2" />}
        <td className="px-1 py-2 align-top">
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600">
            <Archive className="h-3 w-3" /> Archived
          </span>
        </td>
        <td className="px-2 py-2">
          <div className="flex items-start gap-1">
            <div className="min-w-0 flex-1">
              <p className="break-words px-1.5 text-sm text-slate-500 line-through decoration-slate-300">{taskTitle(r.item.name)}</p>
              <p className="truncate px-1.5 text-[11px]">{r.group}</p>
            </div>
            {!isPlaceholder(r.item.id) && (
              <button onClick={() => actions.openItem(r.item, r.board)} className="mt-0.5 p-1 text-slate-300 hover:text-blue-600" title="Open item" aria-label={`Open ${taskTitle(r.item.name)}`}>
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </td>
        {allColumns ? (
          extraColumns(r.board).map((c) => (
            <td key={c.id} className="truncate px-2.5 py-2 align-top text-xs">
              {text(c.id)}
            </td>
          ))
        ) : (
          <>
            {hasDue && <td className="whitespace-nowrap px-2.5 py-2 align-top text-xs">{r.due ? new Date(`${r.due}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—"}</td>}
            <td className="truncate px-2.5 py-2 align-top text-xs">{text(r.board.roles.owner)}</td>
          </>
        )}
      </tr>
    );
  };

  // Ticked tasks that are still on the dashboard and can be archived by this person now
  const selectedRows = rows.filter((r) => selected.has(itemKey(r.board.laneId, r.item.id)) && editOn(r.board) && archiveReason(r.board) === null);
  const MAX_ARCHIVE = MAX_ARCHIVE_PER_CLICK;
  const th = (k: SortKey | undefined, children: ReactNode, className?: string) => <Th k={k} sort={sort} onSort={setSort} {...(className ? { className } : {})}>{children}</Th>;

  return (
    <div ref={pageRoot} tabIndex={-1} className="space-y-4 outline-none">
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-slate-300 bg-white p-2.5 shadow-md shadow-slate-900/5">
        <span className="inline-flex items-center gap-1.5 pl-1.5 pr-1 text-xs font-semibold uppercase tracking-wider text-slate-600">
          <SlidersHorizontal className="h-4 w-4 text-blue-600" /> Filters
        </span>
        <FilterSelect label="Priority" icon={Flag} allLabel="Any priority" value={priority} onChange={setPriority} options={[{ value: HOT, label: "Critical + High", hint: "Both top priorities" }, ...priorityOptions.map((p) => ({ value: p, label: p, color: labelColors.get(p) }))]} />
        {hasDue && <FilterSelect label="Due" icon={Calendar} allLabel="Any due date" value={due} onChange={(v) => setDue(v as DueFilter)} options={DUE_OPTIONS.filter((o) => o.value).map((o) => ({ value: o.value, label: o.label }))} />}
        <FilterSelect label="Status" icon={CircleDashed} allLabel="Any status" searchable value={status} onChange={setStatus} options={statusOptions.map((s) => ({ value: s, label: s, color: labelColors.get(s) }))} />
        <FilterSelect
          label="Company"
          icon={Building2}
          allLabel="All companies"
          value={company}
          onChange={(v) => {
            setCompany(v);
            setProject("");
            setTask("");
          }}
          options={companies.map((c) => ({ value: c.name, label: c.name, hint: `${c.boards.length} project${c.boards.length === 1 ? "" : "s"}` }))}
        />
        <FilterSelect
          label="Project"
          icon={FolderKanban}
          allLabel="All projects"
          value={project}
          onChange={(v) => {
            setProject(v);
            setTask("");
          }}
          options={[
            { value: PRIORITY_PROJECTS, label: "Priority projects", hint: "Every ranked project" },
            ...companies
              .filter((c) => !company || c.name === company)
              .flatMap((c) => c.boards.map((p) => ({ value: boardKey(p.laneId, p.id), label: p.name, hint: c.name, rank: ranks[boardKey(p.laneId, p.id)] ?? Number.MAX_SAFE_INTEGER })))
              .sort((a, b) => a.rank - b.rank)
              .map(({ rank, ...o }) => ({ ...o, label: rank !== Number.MAX_SAFE_INTEGER ? `#${String(rank)} ${o.label}` : o.label })),
          ]}
        />
        <FilterSelect
          label="Task"
          icon={ListChecks}
          allLabel="All tasks"
          searchable
          value={task}
          onChange={(v) => {
            setTask(v);
            const hit = rows.find((r) => itemKey(r.board.laneId, r.item.id) === v)?.board;
            if (hit) setExpanded((prev) => new Set(prev).add(boardKey(hit.laneId, hit.id)));
          }}
          options={taskOptions}
        />
        <button type="button" role="switch" aria-checked={hideDone} onClick={() => setHideDone((h) => !h)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm hover:border-slate-400 hover:bg-slate-50">
          <span className={cn("relative h-[18px] w-8 rounded-full transition-colors", hideDone ? "bg-blue-600" : "bg-slate-400")}>
            <span className={cn("absolute left-[2px] top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-transform", hideDone && "translate-x-[14px]")} />
          </span>
          Hide done
        </button>
        {anyFilter && (
          <button onClick={clear} className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900">
            <X className="h-3.5 w-3.5" /> Clear all
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {stats.map((s) => (
          <StatCard key={s.label} {...s} />
        ))}
      </div>

      <section id="tasks-projects" className="scroll-mt-24">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Projects</h2>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500">
              {company || "All companies"} · {projectCards.length} project{projectCards.length === 1 ? "" : "s"} · priority projects first
            </span>
            <button onClick={() => setExpanded(expanded.size ? new Set() : new Set(projectCards.map((p) => p.key)))} className="inline-flex h-8 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 shadow-sm hover:border-slate-400 hover:bg-slate-50">
              {expanded.size ? "Collapse all" : "Expand all"}
            </button>
            {portal && rankLanes.length > 0 && <PriorityEditor lanes={rankLanes} projects={editorProjects} ranking={portal.ranking} held={portal.held} onSave={portal.setRanks} />}
          </div>
        </div>
        <div className="overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] table-fixed border-collapse text-sm">
              <colgroup>
                <col />
                <col className="w-[200px]" />
                <col className="w-[130px]" />
                <col className="w-[84px]" />
                {hasDue && <col className="w-[92px]" />}
                <col className={canCompleteAny ? "w-[72px]" : "w-[44px]"} />
              </colgroup>
              <thead>
                <tr className="border-b border-slate-300 bg-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                  <th className={cn(PROJECT_TH, "pl-9")}>Project</th>
                  <th className={PROJECT_TH}>Company</th>
                  <th className={PROJECT_TH}>Priority</th>
                  <th className={cn(PROJECT_TH, "text-right")}>Open</th>
                  {hasDue && <th className={cn(PROJECT_TH, "text-right")}>Overdue</th>}
                  <th className="px-2 py-2">
                    <span className="sr-only">Open board</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {projectCards.map((p) => {
                  const isOpen = expanded.has(p.key);
                  const view = viewOf(p.key);
                  const projectTasks = isOpen ? sorted.filter((r) => r.board === p.board) : [];
                  const statusCounts = new Map<string, number>();
                  for (const r of projectTasks) {
                    const key = r.status ? (statusOptions.find((o) => same(r.status, o)) ?? r.status) : "";
                    if (key) statusCounts.set(key, (statusCounts.get(key) ?? 0) + 1);
                  }
                  const projectArchived = isOpen ? archivedRows.filter((r) => r.board === p.board).sort((a, b) => (a.due ?? "9").localeCompare(b.due ?? "9")) : [];
                  const tasks = projectTasks
                    .filter((r) => !view.status || same(r.status, view.status))
                    .sort((a, b) => {
                      if (!view.dueSort) return 0;
                      // Tasks with no due date always go last
                      if (!a.due || !b.due) return !a.due && !b.due ? 0 : !a.due ? 1 : -1;
                      return a.due.localeCompare(b.due) * (view.dueSort === "asc" ? 1 : -1);
                    });
                  const rank = ranks[p.key];
                  return (
                    <Fragment key={p.key}>
                      <tr
                        tabIndex={0}
                        aria-expanded={isOpen}
                        onClick={() => toggleProject(p.key)}
                        onKeyDown={(e) => {
                          // Enter or Space on a control inside the row (the "Open board" button) acts on that control, not on the row
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            toggleProject(p.key);
                          }
                        }}
                        className={cn("cursor-pointer border-b border-slate-200 outline-none transition-colors focus-visible:bg-blue-50", isOpen ? "bg-slate-50" : "hover:bg-slate-50")}
                      >
                        {/* #1 project gets an amber edge */}
                        <td className={cn(PROJECT_TD, rank === 1 && "shadow-[inset_3px_0_0_#f59e0b]")}>
                          <div className="flex min-w-0 items-center gap-2">
                            <ChevronRight className={cn("h-4 w-4 flex-shrink-0 text-slate-400 transition-transform", isOpen && "rotate-90 text-slate-700")} />
                            <span className="truncate font-medium text-slate-900">{p.board.project}</span>
                          </div>
                        </td>
                        <td className={cn(PROJECT_TD, "truncate text-slate-600")}>{p.board.company}</td>
                        <td className={PROJECT_TD} onClick={portal?.canRank(p.board.laneId) ? (e) => e.stopPropagation() : undefined}>
                          {portal?.canRank(p.board.laneId) ? (
                            <RankSelect boardId={p.board.id} name={p.board.project} order={portal.ranking(p.board.laneId)} onSave={(order) => portal.setRanks(p.board.laneId, order)} />
                          ) : rank ? (
                            <RankBadge rank={rank} code={ranksMulti ? p.board.laneId : undefined} />
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className={cn(PROJECT_TD, "text-right font-medium tabular-nums text-slate-900")}>{p.open}</td>
                        {hasDue && (
                          <td className={cn(PROJECT_TD, "text-right tabular-nums")}>
                            {p.overdue > 0 ? (
                              <span className="inline-flex items-center gap-1.5 font-semibold text-rose-600">
                                <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                                {p.overdue}
                              </span>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                        )}
                        <td className="whitespace-nowrap px-1 py-2 text-center">
                          {portal?.canComplete(p.board.laneId) && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                completeTrigger.current = e.currentTarget;
                                setConfirmComplete({ laneId: p.board.laneId, boardId: p.board.id, name: p.board.project });
                              }}
                              className="rounded-md p-1 text-slate-400 hover:bg-emerald-50 hover:text-emerald-600"
                              title="Mark project completed"
                              aria-label={`Mark ${p.board.project} completed`}
                            >
                              <CheckCircle2 className="h-4 w-4" />
                            </button>
                          )}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenBoard(p.key);
                            }}
                            className="rounded-md p-1 text-slate-400 hover:bg-blue-50 hover:text-blue-600"
                            title="Open board"
                            aria-label={`Open board ${p.board.project}`}
                          >
                            <ArrowUpRight className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-slate-200">
                          <td colSpan={projectCols} className="bg-slate-50 p-0">
                            <div className="py-3 pl-9 pr-3">
                              <div className="mb-2 flex flex-wrap items-center gap-2">
                                <FilterSelect
                                  label="Status"
                                  icon={CircleDashed}
                                  allLabel="All statuses"
                                  value={view.status}
                                  onChange={(v) => setView(p.key, { status: v })}
                                  options={[...statusCounts].sort((a, b) => a[0].localeCompare(b[0])).map(([st, n]) => ({ value: st, label: st, color: labelColors.get(st), hint: `${String(n)} task${n === 1 ? "" : "s"}` }))}
                                />
                                {hasDue && (
                                  <FilterSelect
                                    label="Sort"
                                    icon={Calendar}
                                    allLabel="Default order"
                                    value={view.dueSort}
                                    onChange={(v) => setView(p.key, { dueSort: v as "" | "asc" | "desc" })}
                                    options={[
                                      { value: "asc", label: "Due: soonest first" },
                                      { value: "desc", label: "Due: latest first" },
                                    ]}
                                  />
                                )}
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={view.showArchived}
                                  onClick={() => setView(p.key, { showArchived: !view.showArchived })}
                                  disabled={projectArchived.length === 0}
                                  title={projectArchived.length === 0 ? "No archived tasks in this project" : undefined}
                                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm hover:border-slate-400 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <span className={cn("relative h-[18px] w-8 rounded-full transition-colors", view.showArchived ? "bg-slate-700" : "bg-slate-300")}>
                                    <span className={cn("absolute left-[2px] top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-transform", view.showArchived && "translate-x-[14px]")} />
                                  </span>
                                  Show archived ({projectArchived.length})
                                </button>
                                <span className="ml-auto text-xs tabular-nums text-slate-500">
                                  {tasks.length} of {projectTasks.length} task{projectTasks.length === 1 ? "" : "s"}
                                </span>
                              </div>
                              <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
                                <table className="w-full min-w-[760px] table-fixed border-collapse text-sm" style={allColumns ? { minWidth: 500 + extraColumns(p.board).length * 170 } : editOn(p.board) ? { minWidth: 844 } : undefined}>
                                  <thead>
                                    <tr className="border-b border-slate-300 bg-slate-100 text-[11px] uppercase tracking-wider text-slate-600">
                                      {th("priority", "Priority", "w-[120px]")}
                                      {editOn(p.board) && (
                                        <th className="w-[84px] px-2 py-2 text-center font-medium">
                                          {(() => {
                                            const off = archiveReason(p.board) !== null;
                                            const keys = off ? [] : tasks.map((t) => itemKey(t.board.laneId, t.item.id));
                                            const all = keys.length > 0 && keys.every((k) => selected.has(k));
                                            return (
                                              <label className="inline-flex cursor-pointer items-center gap-1.5 normal-case" title={archiveReason(p.board) ?? "Select every task shown in this project"}>
                                                <input
                                                  type="checkbox"
                                                  checked={all}
                                                  ref={(el) => {
                                                    if (el) el.indeterminate = !all && keys.some((k) => selected.has(k));
                                                  }}
                                                  onChange={(e) => toggleSelected(keys, e.target.checked)}
                                                  disabled={keys.length === 0}
                                                  aria-label="Select all tasks in this project to archive"
                                                  className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-700"
                                                />
                                                <span className="uppercase tracking-wider">Archive</span>
                                              </label>
                                            );
                                          })()}
                                        </th>
                                      )}
                                      {th("status", "Status", "w-[140px]")}
                                      {allColumns ? (
                                        <>
                                          {th("task", p.board.nameTitle, "w-[240px]")}
                                          {extraColumns(p.board).map((c) => (
                                            <Th key={c.id} sort={sort} onSort={setSort} className="w-[170px] whitespace-nowrap">
                                              {c.title}
                                            </Th>
                                          ))}
                                        </>
                                      ) : (
                                        <>
                                          {th("task", "Task")}
                                          {hasDue && th("due", "Due Date", "w-[130px]")}
                                          {th(undefined, "Owner", "w-[150px]")}
                                        </>
                                      )}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {tasks.map(taskRow)}
                                    {view.showArchived && projectArchived.length > 0 && (
                                      <tr className="border-y border-slate-300 bg-slate-100">
                                        <td colSpan={columnCount(p.board)} className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                          Archived · {projectArchived.length}
                                        </td>
                                      </tr>
                                    )}
                                    {view.showArchived && projectArchived.map(archivedRow)}
                                    {tasks.length === 0 && !(view.showArchived && projectArchived.length) && (
                                      <tr>
                                        <td colSpan={columnCount(p.board)} className="py-6 text-center text-slate-400">
                                          {p.total ? "No tasks match these filters" : "No tasks in this project"}
                                        </td>
                                      </tr>
                                    )}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {projectCards.length === 0 && (
                  <tr>
                    <td colSpan={projectCols} className="px-4 py-8 text-center text-sm text-slate-400">
                      No projects
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {confirmArchive && selectedRows.length > 0 && actions.edit && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={closeArchive}
          onKeyDown={(e) => {
            if (e.key === "Escape") closeArchive();
            // Focus stays inside the dialog: Tab from the last control goes to the first and the other way round.
            if (e.key === "Tab") {
              const f = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
              const first = f[0];
              const last = f[f.length - 1];
              if (first && last && e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
              } else if (first && last && !e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
              }
            }
          }}
        >
          <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="archive-title" className="w-full max-w-md rounded-xl border border-slate-300 bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3 p-5">
              <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 id="archive-title" className="text-base font-semibold text-slate-900">
                  {selectedRows.length === 1 ? "Archive this task?" : `Archive these ${String(selectedRows.length)} tasks?`}
                </h2>
                <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-sm text-slate-700">
                  {selectedRows.map((r) => (
                    <li key={itemKey(r.board.laneId, r.item.id)} className="break-words">
                      “{taskTitle(r.item.name)}” <span className="text-xs text-slate-400">· {r.board.project}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-sm text-slate-500">
                  {selectedRows.length === 1 ? "Its" : "Their"} status in Monday will be set to <strong>Archive</strong> and {selectedRows.length === 1 ? "it" : "they"} will no longer show on this dashboard. To bring {selectedRows.length === 1 ? "it" : "one"} back, change its status in Monday.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 rounded-b-xl border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button onClick={closeArchive} className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50">
                Cancel
              </button>
              <button
                autoFocus
                onClick={() => {
                  actions.edit?.archive(selectedRows.map((r) => ({ board: r.board, item: r.item })));
                  setSelected(new Set());
                  closeArchive();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-800 px-4 text-sm font-semibold text-white hover:bg-slate-900"
              >
                <Archive className="h-4 w-4" /> Archive {selectedRows.length === 1 ? "task" : `${String(selectedRows.length)} tasks`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Selection bar: archive the ticked tasks together */}
      {selectedRows.length > 0 && !confirmArchive && (
        <div className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-xl bg-slate-900 py-2 pl-4 pr-2 text-white shadow-2xl">
          <span className="text-sm font-medium tabular-nums">
            {selectedRows.length} task{selectedRows.length === 1 ? "" : "s"} selected
          </span>
          {selectedRows.length > MAX_ARCHIVE && <span className="text-xs text-amber-300">Archive up to {MAX_ARCHIVE} at a time</span>}
          <button
            ref={barButton}
            onClick={() => setConfirmArchive(true)}
            disabled={selectedRows.length > MAX_ARCHIVE}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Archive className="h-4 w-4" /> Archive
          </button>
          <button onClick={() => setSelected(new Set())} className="h-8 rounded-lg px-3 text-sm text-slate-300 hover:bg-white/10 hover:text-white">
            Clear
          </button>
        </div>
      )}

      {confirmComplete && portal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={closeComplete}
          onKeyDown={(e) => {
            if (e.key === "Escape") closeComplete();
          }}
        >
          <div role="alertdialog" aria-modal="true" aria-labelledby="complete-title" className="w-full max-w-md rounded-xl border border-slate-300 bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3 p-5">
              <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h2 id="complete-title" className="text-base font-semibold text-slate-900">
                  Mark “{confirmComplete.name}” as completed?
                </h2>
                <p className="mt-2 text-sm text-slate-500">
                  It moves from the dashboard to the <strong>Completed</strong> section on the left, and comes off the priority list. Its tasks can still be opened, and you can reopen it at any time. Monday isn&apos;t changed.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 rounded-b-xl border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button onClick={closeComplete} className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50">
                Cancel
              </button>
              <button
                autoFocus
                onClick={() => {
                  portal.setCompleted(confirmComplete.laneId, confirmComplete.boardId, true);
                  closeComplete();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                <CheckCircle2 className="h-4 w-4" /> Mark completed
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Th({ k, sort, onSort, children, className }: { k?: SortKey | undefined; sort: { key: SortKey; dir: 1 | -1 }; onSort: (s: { key: SortKey; dir: 1 | -1 }) => void; children: ReactNode; className?: string }) {
  return (
    <th className={cn("px-2 py-2 text-left font-medium", className)}>
      {k ? (
        <button onClick={() => onSort({ key: k, dir: sort.key === k ? (-sort.dir as 1 | -1) : 1 })} className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800">
          {children}
          {sort.key === k && (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
        </button>
      ) : (
        children
      )}
    </th>
  );
}

interface StatCardProps {
  label: string;
  value: number;
  sub: string;
  icon: ComponentType<{ className?: string }>;
  tint: string;
  progress?: number;
  onClick?: () => void;
  active?: boolean;
  alert?: boolean;
}

function StatCard({ label, value, sub, icon: Icon, tint, progress, onClick, active, alert }: StatCardProps) {
  return (
    <button onClick={onClick} disabled={!onClick} className={cn("relative flex flex-col justify-start rounded-xl border bg-white p-5 text-left shadow-sm transition", onClick ? "cursor-pointer hover:border-slate-400 hover:shadow-md" : "cursor-default", active ? "border-blue-500 ring-2 ring-blue-100" : "border-slate-300")}>
      <div className="-mx-5 -mt-5 mb-3 flex items-center justify-between gap-2 border-b border-slate-200 px-5 pb-3 pt-4">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">{label}</p>
        <span className={cn("flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl", tint)}>
          <Icon className="h-[18px] w-[18px]" />
        </span>
      </div>
      <p className={cn("mt-1 text-3xl font-semibold tabular-nums tracking-tight", alert ? "text-rose-600" : "text-slate-900")}>{value}</p>
      {progress !== undefined && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-200">
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${String(progress)}%` }} />
        </div>
      )}
      <p className="mt-2 text-xs leading-snug text-slate-500">{sub}</p>
    </button>
  );
}
