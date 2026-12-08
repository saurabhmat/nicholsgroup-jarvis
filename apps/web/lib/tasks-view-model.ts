// The view model of the Tasks page (T-379; docs/specs/tasks-monday.md 11.2, 12, 13.3). PURE: no fetch, no storage, no DOM, no server code. It merges what each company's own snapshot route answered
// into one view for the page (one company on a company page, the group's members on the group page), and holds the small helpers that decide how Monday text is shown.
// Rule 9 (spec 13.3): every Monday string is data. A link is used only after `safeHref` (http, https, mailto), a colour only as `#rrggbb` (`safeColor`), an "Open in Monday" address only on a
// `<slug>.monday.com` host (`mondayBoardHref`). Nothing here decides access, a route or an action. Rule 1: a board keeps the `laneId` of the company whose route returned it; this module never
// takes boards from one company's answer and files them under another.
// Connector code is not imported as a value (the group page reaches no connector, spec 12): the few pure helpers the page needs are written out here and a test compares them with the connector's.
import type { MondayBoard, MondayCell, MondayColumn, MondayItem, MondayUpdate, MondayUser } from "@nichols/connectors/monday-pure";
export type { MondayBoard, MondayCell, MondayColumn, MondayItem, MondayUpdate, MondayUser };
import type { PortalWrite } from "./tasks-portal-schema";
import type { TasksBudgetView, TasksDashboardView, TasksEditing, TasksSnapshot, TasksStale } from "./tasks-types";

// ---------------------------------------------------------------- text, colour and link hygiene (spec 13.3)

const HEX = /^#[0-9a-fA-F]{6}$/;
export const DEFAULT_COLOR = "#c4c4c4";
/** A colour from Monday is used only as `#rrggbb`; anything else is the neutral grey. */
export const safeColor = (v: unknown): string => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : DEFAULT_COLOR);

// Monday group colour names -> hex, for the group header accent (the source's map).
const GROUP_COLORS: Record<string, string> = {
  green: "#00c875", "grass-green": "#037f4c", "dark-green": "#037f4c", orange: "#fdab3d", "dark-orange": "#ff642e",
  red: "#e2445c", "dark-red": "#bb3354", purple: "#a25ddc", "dark-purple": "#784bd1", blue: "#579bfc", "bright-blue": "#579bfc",
  "dark-blue": "#0086c0", aquamarine: "#4eccc6", chili: "#ff5ac4", sky: "#66ccff", yellow: "#ffcb00", brown: "#7f5347",
  grey: "#c4c4c4", "dark-grey": "#808080", indigo: "#5559df", lipstick: "#ff158a", "lime-green": "#9cd326",
};
/** A group's accent: a `#rrggbb` value, or one of the source's colour names, else the source's blue. Never a free CSS string. */
export const groupColor = (c: unknown): string => (typeof c === "string" ? (HEX.test(c) ? c.toLowerCase() : Object.hasOwn(GROUP_COLORS, c) ? (GROUP_COLORS[c] as string) : "#579bfc") : "#579bfc");

const SCHEMES = new Set(["http:", "https:", "mailto:"]);
/** A link from Monday text, only when it parses and its scheme is http, https or mailto; the normalised address, else null. */
export function safeHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s === "" || s.length > 2048) return null;
  try {
    const u = new URL(s);
    return SCHEMES.has(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

const SLUG_HOST = /^[a-z0-9-]{1,63}\.monday\.com$/;
/** "Open in Monday": the board's address only on `https://<slug>.monday.com/boards/<digits>` (spec 11.2), else no link. */
export function mondayBoardHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "" || !SLUG_HOST.test(u.hostname)) return null;
    if (!/^\/boards\/[0-9]{1,20}$/.test(u.pathname) || u.search !== "" || u.hash !== "") return null;
    return u.href;
  } catch {
    return null;
  }
}
/** The address of one item on its board, or null when the board has no safe address. */
export function mondayItemHref(boardUrl: unknown, itemId: string): string | null {
  const base = mondayBoardHref(boardUrl);
  return base !== null && /^[0-9]{1,20}$/.test(itemId) ? `${base}/pulses/${itemId}` : null;
}

/** A value of a table only when the table itself holds the key (never an inherited member such as `constructor`): the keys come from settings or Monday text. */
export const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/** Up to two initials of a person's name (no photo is ever fetched or shown, P-8). */
export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => Array.from(w)[0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

// ---------------------------------------------------------------- cell helpers (the source's monday-shared, read side only)

const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** Ids of the people assigned in a people cell. */
export function peopleIds(cell?: MondayCell): string[] {
  const list = obj(cell?.value).personsAndTeams;
  return Array.isArray(list) ? list.filter((p) => obj(p).kind === "person").map((p) => String(obj(p).id)) : [];
}
export function statusIndex(cell?: MondayCell): number | null {
  const i = obj(cell?.value).index;
  return typeof i === "number" ? i : null;
}
const YMD = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
export function dateOf(cell?: MondayCell): string | null {
  const d = obj(cell?.value).date;
  return typeof d === "string" && YMD.test(d) ? d : null;
}
/** The text label of a status column on an item, e.g. "In Progress". */
export function labelFor(board: Pick<MondayBoard, "columns">, colId: string | null, item: MondayItem): string | null {
  if (!colId) return null;
  const col = board.columns.find((c) => c.id === colId);
  const idx = statusIndex(item.values[colId]);
  return col?.labels?.find((l) => l.index === idx)?.label ?? null;
}
/** Whether a status label is one of the company's archive labels (case-insensitive, exact, as the server's own test): never offered in the status picker. */
export const isArchiveLabelOf = (label: string | null | undefined, archiveLabels: readonly string[]): boolean => {
  const l = (label ?? "").trim().toLowerCase();
  return l !== "" && archiveLabels.some((a) => a.trim().toLowerCase() === l);
};
/** Whether a status label counts as done: the company's own `done_labels` (case-insensitive, exact), never a constant of this page. */
export const isDoneLabel = (label: string | null | undefined, doneLabels: readonly string[]): boolean => {
  const l = (label ?? "").trim().toLowerCase();
  return l !== "" && doneLabels.some((d) => d.trim().toLowerCase() === l);
};

// ---------------------------------------------------------------- merged shapes

/** A member company of the page: its code and display name (from the access check on the server page). */
export type Member = { code: string; name: string };

/** A board as the page holds it: Monday's board plus the company it came from (rule 1), that company's done labels and its Monday users. */
export type TasksBoard = MondayBoard & { laneId: string; laneName: string; doneLabels: readonly string[]; archiveLabels?: readonly string[]; users: readonly MondayUser[] };
/** `<CODE>.<boardId>`: the key of a board across companies (the address's `board=` value on the group page). */
export const boardKey = (laneId: string, boardId: string): string => `${laneId}.${boardId}`;
export const itemKey = (laneId: string, itemId: string): string => `${laneId}.${itemId}`;

export type MergedBoardRef = { id: string; name: string; laneId: string };
export type MergedDashboard = Omit<TasksDashboardView, "sections"> & { sections: { title: string; companies: { name: string; boards: MergedBoardRef[] }[] }[]; laneIds: string[] };

/** What one company's route said, reduced to what the page needs (the fetcher in lib/tasks-client.ts makes these; this module only merges). */
export type CompanyResult =
  | { status: "ok"; answer: TasksSnapshot }
  | { status: "skipped"; why: "not_connected" | "not_found" } // not connected, or the company has no Monday / no such dashboard: left out silently (spec 12)
  | { status: "reconnect"; dashboards: TasksDashboardView[] }
  | { status: "unavailable"; kind: "rate_limited" | "daily_limit" | "transient" | "budget"; retryAt: string | null; dashboards: TasksDashboardView[]; budget: TasksBudgetView }
  | { status: "failed"; code: "signed_out" | "rate_limited" | "unavailable" | "network" };

/** One line of the amber banner: which company (null when only one company is shown) and a fixed text. */
export type NoticeLine = { laneId: string; text: string; kind: "problem" | "budget" | "stale"; /** A stale line carries its data: the countdown in its text is drawn from the browser clock (`lineText`), so the merge does not depend on the clock. */ stale?: TasksStale };

export type MergedTasks = {
  /** The dashboards of the companies that answered, merged by id (spec 12). */
  dashboards: MergedDashboard[];
  /** The dashboard the page shows: the asked one when some company has it, else the default. */
  dashboardId: string | null;
  boards: TasksBoard[];
  /** Rank per board key (1 = top), per company. */
  ranks: Record<string, number>;
  /** Board keys that are completed. */
  completed: Record<string, { completedAt: string }>;
  /** `<CODE>.<itemId>` -> Critical | High | Medium | Low (boards without a Priority column). */
  taskPriorities: Record<string, string>;
  /** What each company's own answer says this person may change (T-380): rank projects, set task priorities, complete projects. Never guessed in the page; absent = no. */
  can: Record<string, { rank: boolean; priority: boolean; complete: boolean }>;
  /** What each company's own answer says this person may do to Monday there (T-382): never guessed in the page; absent = no. */
  editing: Record<string, TasksEditing>;
  /** The Monday user each company's connection posts as (comments say "as <name>"). */
  mondayUsers: Record<string, string | null>;
  /** Companies that returned boards, in member order. */
  shown: Member[];
  /** True when boards of two or more companies are shown (company chips and rank badges with a code, spec 12). */
  multi: boolean;
  /** True when two or more companies have ranked boards on this dashboard. */
  ranksMulti: boolean;
  /** Amber lines, one per company or board problem (spec 12 "Errors per company"). */
  lines: NoticeLine[];
  /** The oldest `fetchedAt` of the shown answers (ISO), for "Showing boards as of". */
  fetchedAt: string | null;
  /** The page has nothing yet from any company (still loading, or every company skipped / failed). */
  empty: boolean;
};

export const BUDGET_USED_TEXT = "Today's Monday allowance for the portal is used. It resets at midnight UTC.";
export const DAILY_LIMIT_TEXT = "Monday's daily limit for this account is reached. It resets at midnight UTC.";
export const RECONNECT_TEXT = "Monday needs a new token: an owner replaces it in Settings.";
export const REDUCED_TEXT = "Refreshing less often today (Monday's daily allowance)";
export const PAUSED_TEXT = "Paused. Click anywhere to refresh.";
export const NOT_CONNECTED_TEXT = (groupName: string): string => `No Monday boards are connected in ${groupName}.`;

/** The time of an answer in the company clock of the business (America/New_York), e.g. "3:42 PM ET". */
export function formatTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return `${new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })} ET`;
}

/** The amber line for a snapshot that is shown from an earlier read (spec 7.4, 7.5), or null. `now` is the browser clock. */
export function staleText(stale: TasksStale, now: number): string {
  const as = `showing the boards as of ${formatTime(stale.since)}`;
  const wait = stale.retryAt ? Math.max(0, Math.ceil((Date.parse(stale.retryAt) - now) / 1000)) : null;
  switch (stale.kind) {
    case "rate_limited":
      return `Monday is limiting requests: ${as}.${wait !== null ? ` Next try in ${String(wait)} s.` : ""}`;
    case "transient":
      return `Monday did not answer: ${as}.`;
    case "daily_limit":
      return `${DAILY_LIMIT_TEXT} Showing the boards as of ${formatTime(stale.since)}.`;
    case "budget":
      return `${BUDGET_USED_TEXT} Showing the boards as of ${formatTime(stale.since)}.`;
    case "reconnect_required":
      return `${RECONNECT_TEXT} Showing the boards as of ${formatTime(stale.since)}.`;
  }
}

// ---------------------------------------------------------------- merging (spec 12)

const asBoard = (b: MondayBoard, a: TasksSnapshot, laneName: string): TasksBoard => ({ ...b, laneId: a.laneId, laneName, doneLabels: a.doneLabels, ...(a.archiveLabels ? { archiveLabels: a.archiveLabels } : {}), users: a.users });

type MutableDashboard = { d: MergedDashboard };
/** Merges the dashboards of several companies: the same `id` is one entry (sections by title, then the companies' order); a dashboard only one company has keeps its place. */
export function mergeDashboards(lists: readonly { laneId: string; dashboards: readonly TasksDashboardView[] }[]): MergedDashboard[] {
  const byId = new Map<string, MutableDashboard>();
  const order: MutableDashboard[] = [];
  for (const { laneId, dashboards } of lists) {
    for (const d of dashboards) {
      const sections = d.sections.map((s) => ({ title: s.title, companies: s.companies.map((c) => ({ name: c.name, boards: c.boards.map((b) => ({ id: b.id, name: b.name, laneId })) })) }));
      const have = byId.get(d.id);
      if (!have) {
        const entry = { d: { ...d, sections, laneIds: [laneId] } };
        byId.set(d.id, entry);
        order.push(entry);
        continue;
      }
      // First company's name and icon win; a flag is on when any company has it.
      have.d.laneIds.push(laneId);
      have.d.noDueDates = have.d.noDueDates || d.noDueDates;
      have.d.allColumns = have.d.allColumns || d.allColumns;
      have.d.ownersOnly = have.d.ownersOnly || d.ownersOnly;
      for (const s of sections) {
        const mine = have.d.sections.find((x) => x.title === s.title);
        if (!mine) have.d.sections.push(s);
        else for (const c of s.companies) {
          const sameName = mine.companies.find((x) => x.name === c.name);
          if (sameName) sameName.boards.push(...c.boards);
          else mine.companies.push(c);
        }
      }
    }
  }
  return order.map((e) => e.d);
}

/** The source's `dashboardTitle`: "<name> Dashboard" unless the name already ends in "Dashboard". */
export const dashboardTitle = (d: Pick<MergedDashboard, "name">): string => (d.name.endsWith("Dashboard") ? d.name : `${d.name} Dashboard`);

/** Every source-label company of a dashboard with all its boards across sections (a label may appear in more than one section). */
export function companiesOf(d: Pick<MergedDashboard, "sections">): { name: string; boards: MergedBoardRef[] }[] {
  const all: { name: string; boards: MergedBoardRef[] }[] = [];
  for (const c of d.sections.flatMap((s) => s.companies)) {
    const have = all.find((x) => x.name === c.name);
    if (have) have.boards = [...have.boards, ...c.boards];
    else all.push({ name: c.name, boards: [...c.boards] });
  }
  return all;
}

/**
 * Merges the answers of the member companies (member order). `asked` is the dashboard the page asked for (null = each company's default). A company that is not `ok` adds no boards: skipped companies
 * leave no trace, the others make one amber line. Nothing here widens access: only what a company's own route returned is shown.
 */
export function mergeTasks(members: readonly Member[], results: Readonly<Record<string, CompanyResult | undefined>>, asked: string | null): MergedTasks {
  const oks: { member: Member; answer: TasksSnapshot }[] = [];
  const dashLists: { laneId: string; dashboards: readonly TasksDashboardView[] }[] = [];
  const lines: NoticeLine[] = [];
  for (const m of members) {
    const r = results[m.code];
    if (!r || r.status === "skipped") continue;
    if (r.status === "ok") {
      oks.push({ member: m, answer: r.answer });
      dashLists.push({ laneId: m.code, dashboards: r.answer.dashboards });
    } else if (r.status === "reconnect") {
      dashLists.push({ laneId: m.code, dashboards: r.dashboards });
      lines.push({ laneId: m.code, text: RECONNECT_TEXT, kind: "problem" });
    } else if (r.status === "unavailable") {
      dashLists.push({ laneId: m.code, dashboards: r.dashboards });
      lines.push({ laneId: m.code, text: r.kind === "daily_limit" ? DAILY_LIMIT_TEXT : r.kind === "budget" ? BUDGET_USED_TEXT : "Monday did not answer. Try again in a minute.", kind: r.kind === "daily_limit" || r.kind === "budget" ? "budget" : "problem" });
    } else {
      lines.push({ laneId: m.code, text: r.code === "signed_out" ? "Your session ended. Sign in again." : r.code === "rate_limited" ? "Too many requests. Wait a moment." : "The boards could not be loaded. Try again in a minute.", kind: "problem" });
    }
  }
  const dashboards = mergeDashboards(dashLists);
  const firstOkDashboard = oks[0]?.answer.dashboard ?? null;
  const dashboardId = asked !== null && dashboards.some((d) => d.id === asked) ? asked : firstOkDashboard !== null && dashboards.some((d) => d.id === firstOkDashboard) ? firstOkDashboard : (dashboards[0]?.id ?? null);

  const boards: TasksBoard[] = [];
  const ranks: Record<string, number> = {};
  const completed: Record<string, { completedAt: string }> = {};
  const taskPriorities: Record<string, string> = {};
  const rankedLanes = new Set<string>();
  const can: MergedTasks["can"] = {};
  const editing: MergedTasks["editing"] = {};
  const mondayUsers: MergedTasks["mondayUsers"] = {};
  const fetched: string[] = [];
  for (const { member, answer } of oks) {
    // A company that answered for another dashboard than the one shown contributes nothing (its route was asked for this one; a stale answer is never mixed in).
    if (dashboardId !== null && answer.dashboard !== dashboardId) continue;
    fetched.push(answer.fetchedAt);
    editing[member.code] = answer.editing;
    mondayUsers[member.code] = answer.mondayUser ?? null;
    can[member.code] = { rank: answer.canRank === true, priority: answer.taskPrioritiesSavable === true, complete: answer.canComplete === true };
    for (const b of answer.boards) boards.push(asBoard(b, answer, member.name));
    for (const [id, r] of Object.entries(answer.ranks)) {
      ranks[boardKey(member.code, id)] = r;
      rankedLanes.add(member.code);
    }
    for (const [id, c] of Object.entries(answer.completed)) completed[boardKey(member.code, id)] = c;
    for (const [id, p] of Object.entries(answer.taskPriorities)) taskPriorities[itemKey(member.code, id)] = p;
    if (answer.errors.length > 0) for (const text of answer.errors) lines.push({ laneId: member.code, text, kind: "problem" });
    if (answer.stale) lines.push({ laneId: member.code, text: staleText(answer.stale, 0), kind: "stale", stale: answer.stale });
    else if (answer.budget.notice === "reduced") lines.push({ laneId: member.code, text: REDUCED_TEXT, kind: "budget" });
    else if (answer.budget.notice === "exhausted") lines.push({ laneId: member.code, text: BUDGET_USED_TEXT, kind: "budget" });
    else if (answer.budget.notice === "daily_limit") lines.push({ laneId: member.code, text: DAILY_LIMIT_TEXT, kind: "budget" });
  }
  const shown = members.filter((m) => boards.some((b) => b.laneId === m.code));
  return {
    dashboards,
    dashboardId,
    boards,
    ranks,
    completed,
    taskPriorities,
    can,
    editing,
    mondayUsers,
    shown,
    multi: shown.length >= 2,
    ranksMulti: rankedLanes.size >= 2,
    lines: dedupe(lines),
    fetchedAt: fetched.length > 0 ? fetched.reduce((a, b) => (a < b ? a : b)) : null,
    empty: boards.length === 0 && oks.length === 0,
  };
}

function dedupe(lines: NoticeLine[]): NoticeLine[] {
  const seen = new Set<string>();
  return lines.filter((l) => {
    const k = `${l.laneId}\u0000${l.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The dashboards the answers carry (also those of a company that needs a new token or is limited), merged by id, companies in the order of `codes`. */
export function dashboardsOfResults(codes: readonly string[], results: Readonly<Record<string, CompanyResult | undefined>>): MergedDashboard[] {
  const lists: { laneId: string; dashboards: readonly TasksDashboardView[] }[] = [];
  for (const code of codes) {
    const r = results[code];
    if (r?.status === "ok") lists.push({ laneId: code, dashboards: r.answer.dashboards });
    else if (r?.status === "reconnect" || r?.status === "unavailable") lists.push({ laneId: code, dashboards: r.dashboards });
  }
  return mergeDashboards(lists);
}

/** The text of a notice line: with the company's name in front when more than one company is on the page. */
export const lineText = (l: NoticeLine, members: readonly Member[], withName: boolean, now: number): string => {
  const name = members.find((m) => m.code === l.laneId)?.name;
  const text = l.stale ? staleText(l.stale, now) : l.text;
  return withName && name ? `${name}: ${text}` : text;
};

/** The latest time (ms) before which the Refresh button is not allowed, over the companies whose answer names one (spec 7.5: at a limit), or null. Only the answers still in the future count. */
export function refreshAllowedAtOf(results: Readonly<Record<string, CompanyResult | undefined>>, now: number): number | null {
  let latest: number | null = null;
  for (const r of Object.values(results)) {
    const iso = r?.status === "ok" ? r.answer.budget.refreshAllowedAt : r?.status === "unavailable" ? r.budget.refreshAllowedAt : null;
    const t = iso ? Date.parse(iso) : Number.NaN;
    if (!Number.isNaN(t) && t > now && (latest === null || t > latest)) latest = t;
  }
  return latest;
}

// ---------------------------------------------------------------- ordering, counts, filters

/** Sort key that puts ranked projects first (rank order, then company order). */
export function projectOrder(boards: readonly TasksBoard[], ranks: Readonly<Record<string, number>>, members: readonly Member[]): TasksBoard[] {
  const lane = (id: string) => {
    const i = members.findIndex((m) => m.code === id);
    return i === -1 ? members.length : i;
  };
  return [...boards].sort((a, b) => (ranks[boardKey(a.laneId, a.id)] ?? Number.MAX_SAFE_INTEGER) - (ranks[boardKey(b.laneId, b.id)] ?? Number.MAX_SAFE_INTEGER) || lane(a.laneId) - lane(b.laneId));
}

/** Board keys that have a rank, in the page's order (rank, then company order). */
export function rankedKeys(ranks: Readonly<Record<string, number>>, members: readonly Member[]): string[] {
  const lane = (key: string) => {
    const i = members.findIndex((m) => m.code === key.split(".")[0]);
    return i === -1 ? members.length : i;
  };
  return Object.keys(ranks)
    .filter((k) => ranks[k])
    .sort((a, b) => (ranks[a] as number) - (ranks[b] as number) || lane(a) - lane(b));
}

export const isDone = (board: TasksBoard, item: MondayItem): boolean => isDoneLabel(labelFor(board, board.roles.status, item), board.doneLabels);
/** Tasks on the board that are not done yet. */
export const openCount = (board: TasksBoard): number => board.items.filter((i) => !isDone(board, i)).length;

const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** Today's calendar day in the business time zone (America/New_York, rule 11) as `YYYY-MM-DD`, whatever zone the browser is in. */
export const todayET = (nowMs: number): string => ET_DAY.format(nowMs);
/** A `YYYY-MM-DD` day plus `n` days, as plain calendar arithmetic (no local-zone shift). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export type DueFilter = "" | "overdue" | "today" | "7" | "14" | "30" | "later" | "none";
const PRIORITY_RANKS: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
/** The sort rank of a priority label (Critical first), or 9 for any other label. */
export const priorityRank = (label: string): number => own(PRIORITY_RANKS, label.toLowerCase()) ?? 9;
export const isHot = (p: string | null): boolean => /^(critical|high)$/i.test(p ?? "");

/** Task names on some boards start with a number ("1 · Plan…", "2. Confirm…"); the page hides it (the source's rule). */
const TASK_NUMBER = /^\s*\d+\s*[·.):\-–—]\s*/;
export function taskTitle(name: string): string {
  const m = TASK_NUMBER.exec(name);
  return m && m[0].length < name.length ? name.slice(m[0].length) : name;
}

/** The number in front of a task name that the page hides, kept in front of what is typed when the task is renamed (the source's rule). */
export const taskPrefix = (name: string): string => name.slice(0, name.length - taskTitle(name).length);

/** Column helpers shared by the views. */
export const isSubtasks = (c: MondayColumn): boolean => c.type === "subtasks";

// ---------------------------------------------------------------- the address (spec 11.2: ?dashboard=<id>&board=<CODE>.<boardId> on the group page)

const DASH = /^[a-z0-9-]{1,40}$/;
const BOARD = /^[0-9]{1,20}$/;
export type Address = { dashboard: string | null; board: { laneId: string; boardId: string } | null };

/** Reads the page's own query. A dashboard that is not an id, a company code that is not a member and a board that is not digits are ignored (never trusted). */
export function parseAddress(search: string, members: readonly Member[], grouped: boolean): Address {
  const q = new URLSearchParams(search);
  const d = q.get("dashboard");
  const dashboard = d !== null && DASH.test(d) ? d : null;
  const b = q.get("board");
  let board: Address["board"] = null;
  if (b !== null) {
    if (grouped) {
      const [code, id, ...rest] = b.split(".");
      if (rest.length === 0 && code !== undefined && id !== undefined && BOARD.test(id) && members.some((m) => m.code === code)) board = { laneId: code, boardId: id };
    } else if (BOARD.test(b) && members[0]) board = { laneId: members[0].code, boardId: b };
  }
  return { dashboard, board };
}

/** The query to keep in the address bar (`replaceState`), or "" when it is the default view. */
export function formatAddress(state: { dashboard: string | null; board: { laneId: string; boardId: string } | null }, grouped: boolean): string {
  const p = new URLSearchParams();
  if (state.dashboard !== null) p.set("dashboard", state.dashboard);
  if (state.board) p.set("board", grouped ? boardKey(state.board.laneId, state.board.boardId) : state.board.boardId);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}

// ---------------------------------------------------------------- writes into the portal's own tables, shown at once (T-380)

/** A write the person made that the page shows before the server has answered, and until a read that began after it ended has landed (use-tasks-feed.ts decides when, with the per-company read numbers). */
export type PendingPortalWrite = {
  id: number;
  /** The company whose route the write goes to (rule 1). */
  code: string;
  write: PortalWrite;
  /** The time shown as "completed on ..." while the write is pending (ISO, the browser's clock). */
  at: string;
  /** The number of the newest read of the company when the write ended well; null while it is in flight. Only a read numbered above it may retire the write. */
  settledSeq: number | null;
};
/** T-382: a Monday edit in flight, laid over the company's answers in the same way (`edit` is what it shows at once, or null for a new task or a comment, which appear with the reread). */
export type PendingEdit = {
  id: number;
  code: string;
  edit: EditOverlay | null;
  at: string;
  /** Not null once the save has ended (`edit` of the feed); the entry is retired by an answer fetched no earlier than `endedAt`. */
  settledSeq: number | null;
  /** The edit without its request id, so a double click on the same change is one request (`editSignature`). */
  sig: string;
  /** The server's time when the save ended (ISO; the edit answer's `at`), or null while in flight. Only an answer whose `fetchedAt` is not earlier than this retires the entry. */
  endedAt: string | null;
  /** The browser's clock when it ended (ms), only for the 10-minute cap. */
  endedLocal: number | null;
  /** The cell (company, board, item, column / name / move) this edit changes, or null for a create, an archive or a comment: at most one save per cell is in flight. */
  key: string | null;
  /** A newer value for a cell whose save is still on its way: shown at once, sent (rebuilt from fresh data) when the first save has settled and a fresh answer landed. Never sent as it is. */
  wanting: boolean;
};
export type PendingWrite = PendingPortalWrite | PendingEdit;

/** A change laid over a company's snapshot until the server's own state has been read. */
export type EditOverlay =
  | { kind: "cell"; boardId: string; itemId: string; colId: string; cell: MondayCell }
  | { kind: "name"; boardId: string; itemId: string; name: string }
  | { kind: "move"; boardId: string; itemId: string; groupId: string }
  | { kind: "archive"; boardId: string; itemIds: string[] }
  /** A new task / subitem shown at once as a placeholder (not editable) until a fresh answer holds it. */
  | { kind: "create"; boardId: string; groupId: string; name: string; tempId: string; parentItemId: string | null };

/** The id prefix of a placeholder row (a task or subitem that Monday has not confirmed yet). */
export const PLACEHOLDER_PREFIX = "pending:";
export const isPlaceholder = (id: string): boolean => id.startsWith(PLACEHOLDER_PREFIX);

function mapItem(items: MondayItem[], id: string, fn: (i: MondayItem) => MondayItem): MondayItem[] {
  return items.map((i) => (i.id === id ? fn(i) : i.subitems.length > 0 ? { ...i, subitems: mapItem(i.subitems, id, fn) } : i));
}

/** One overlay laid over one company's snapshot (pure). The same object comes back when it changes nothing. */
export function applyOverlay(snap: TasksSnapshot, o: EditOverlay): TasksSnapshot {
  if (!snap.boards.some((b) => b.id === o.boardId)) return snap;
  const boards = snap.boards.map((b) => {
    if (b.id !== o.boardId) return b;
    switch (o.kind) {
      case "cell":
        return { ...b, items: mapItem(b.items, o.itemId, (i) => ({ ...i, values: { ...i.values, [o.colId]: o.cell } })) };
      case "name":
        return { ...b, items: mapItem(b.items, o.itemId, (i) => ({ ...i, name: o.name })) };
      case "move":
        return { ...b, items: mapItem(b.items, o.itemId, (i) => ({ ...i, groupId: o.groupId })) };
      case "archive": {
        const ids = new Set(o.itemIds);
        const gone = b.items.filter((i) => ids.has(i.id));
        const have = new Set(b.archivedItems.map((i) => i.id));
        return { ...b, items: b.items.filter((i) => !ids.has(i.id)), archivedItems: [...b.archivedItems, ...gone.filter((i) => !have.has(i.id))] };
      }
      case "create": {
        const row = (groupId: string): MondayItem => ({ id: `${PLACEHOLDER_PREFIX}${o.tempId}`, name: o.name, boardId: b.id, groupId, updatedAt: "", values: {}, subitems: [] });
        if (o.parentItemId === null) return { ...b, items: [...b.items, row(o.groupId)] };
        return { ...b, items: b.items.map((i) => (i.id === o.parentItemId ? { ...i, subitems: [...i.subitems, row(i.groupId)] } : i)) };
      }
    }
  });
  return { ...snap, boards };
}

/** The ranking of a company as a list of board ids, in rank order (the order the editor and the rank menu work on). */
export function rankedIds(ranks: Readonly<Record<string, number>>): string[] {
  return Object.keys(ranks)
    .filter((k) => ranks[k])
    .sort((a, b) => (ranks[a] as number) - (ranks[b] as number));
}

/** One write laid over one company's snapshot (pure). A write for another dashboard changes nothing. Completing takes the project off the ranking and the others move up (as the database does). */
export function applyWrite(snap: TasksSnapshot, w: PortalWrite, at: string): TasksSnapshot {
  if (w.dashboard !== snap.dashboard) return snap;
  switch (w.action) {
    case "set_ranks":
      // A board that a pending completion has taken off the ranking stays off it.
      return { ...snap, ranksAreDefault: false, ranks: Object.fromEntries(w.order.filter((id) => !(id in snap.completed)).map((id, i) => [id, i + 1])) };
    case "set_task_priority": {
      const rest = Object.entries(snap.taskPriorities).filter(([id]) => id !== w.itemId);
      if (w.priority) rest.push([w.itemId, w.priority]);
      return { ...snap, taskPriorities: Object.fromEntries(rest) };
    }
    case "set_project_completed": {
      const others = Object.entries(snap.completed).filter(([id]) => id !== w.boardId);
      const completed: TasksSnapshot["completed"] = Object.fromEntries(w.completed ? [...others, [w.boardId, { completedAt: at }]] : others);
      const order = rankedIds(snap.ranks).filter((id) => !(w.completed && id === w.boardId));
      return { ...snap, completed, ranks: Object.fromEntries(order.map((id, i) => [id, i + 1])) };
    }
  }
}

/** The answers with every pending write laid over them, oldest first. The same object comes back when nothing is pending. */
export function overlayWrites<T extends Readonly<Record<string, CompanyResult | undefined>>>(results: T, pending: readonly PendingWrite[]): T {
  if (pending.length === 0) return results;
  const out: Record<string, CompanyResult | undefined> = { ...results };
  for (const p of pending) {
    const r = out[p.code];
    if (r?.status !== "ok") continue;
    if ("write" in p) out[p.code] = { status: "ok", answer: applyWrite(r.answer, p.write, p.at) };
    else if (p.edit !== null) out[p.code] = { status: "ok", answer: applyOverlay(r.answer, p.edit) };
  }
  return out as T;
}

const WRITE_HEAD: Record<PortalWrite["action"], string> = {
  set_ranks: "Couldn't save project priorities",
  set_task_priority: "Couldn't save the task priority",
  set_project_completed: "Couldn't update the project",
};
type WriteReason = "not_owner" | "signed_out" | "mfa_required" | "not_found" | "unavailable" | "not_connected" | "reconnect_required" | "rate_limited" | "failed";
const WRITE_WHY: Record<WriteReason, string> = {
  not_owner: "only an owner of this company can change it",
  signed_out: "your session ended, sign in again",
  mfa_required: "the second sign-in step is needed, sign in again",
  not_found: "it is no longer on this dashboard",
  unavailable: "Monday did not answer, try again in a minute",
  not_connected: "Monday is not connected for this company",
  reconnect_required: "Monday needs a new token, an owner replaces it in Settings",
  rate_limited: "too many changes, wait a moment",
  failed: "try again",
};
/** Reasons that are a whole sentence of their own, the same words as the read side where there is one. */
const STANDALONE = { signed_out: "Your session ended. Sign in again.", mfa_required: "A second sign-in step is needed. Sign in again.", rate_limited: "Too many changes. Wait a moment.", reconnect_required: RECONNECT_TEXT } as const;
/** The one fixed line shown when a write was refused or did not arrive (never the server's own text). */
export const portalErrorText = (action: PortalWrite["action"], reason: WriteReason): string => (reason in STANDALONE ? (STANDALONE[reason as keyof typeof STANDALONE] as string) : `${WRITE_HEAD[action]}: ${WRITE_WHY[reason]}`);


// ---------------------------------------------------------------- Monday edits (T-382)

/** Whether the editors of a company are on: the server said this person may (all gates open) and the authenticator step-up is inside the window. */
export const canEditMonday = (e: TasksEditing | undefined): boolean => e?.allowed === true && e.unlocked === true;

/** The line under the header for a company whose boards cannot be changed by this person, or null (editing on, or on after "Unlock editing"). Fixed wording (spec 9.5). */
export function viewOnlyText(e: TasksEditing | undefined, company: string): string | null {
  if (e === undefined || e.reason === null) return null;
  if (e.reason === "unavailable") return "Editing is not available right now.";
  return e.reason === "not_owner" ? "View only: only an owner can change Monday boards." : `View only: changes to Monday are switched off for ${company}.`;
}

/** "Editing unlocked until 3:45 PM ET", or null. */
export function unlockedUntilText(e: TasksEditing | undefined): string | null {
  if (!e?.allowed || !e.unlocked || e.unlockedUntil === null) return null;
  const t = new Date(e.unlockedUntil);
  if (Number.isNaN(t.getTime())) return null;
  return `Editing unlocked until ${t.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })} ET`;
}

export const CHANGED_IN_MONDAY_TEXT = "Changed in Monday since the page loaded. The latest value is shown.";
export const UNKNOWN_OUTCOME_TEXT = "Not sure it reached Monday: check the board before doing it again.";
export const NO_ARCHIVE_LABEL_TITLE = "This board's Status has no Archive label. Add it in Monday to archive here.";
