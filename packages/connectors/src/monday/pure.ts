// Monday types and pure helpers (T-378; docs/specs/tasks-monday.md 6.1 `pure.ts`, 6.2 roles). Client-safe: no network, no secrets, no server imports. Ported from the source application
// (`detectRoles`, the label and colour reading, the done and archive tests), with the company-specific parts (labels, skipped groups) taken as arguments from `lane_config.monday`.
// Everything here treats Monday text as data (rule 9): nothing in it decides access, a route or an action.
import { MONDAY_DEFAULT_COLOR } from "./constants";

// ---- shapes of the snapshot (spec 6.3)
export type MondayLabel = { index: number; label: string; color: string };
export type MondayColumn = {
  id: string;
  title: string;
  type: string;
  /** Status columns: the active labels in board order. */
  labels?: MondayLabel[];
  /** A `subtasks` column: the id of the board its subitems live on. */
  subitemsBoardId?: string;
};
export type MondayGroup = { id: string; title: string; color: string };
export type MondayCell = { text: string | null; value: unknown };
export type MondayItem = {
  id: string;
  name: string;
  boardId: string;
  groupId: string;
  updatedAt: string;
  values: Record<string, MondayCell>;
  subitems: MondayItem[];
};
/** Columns that play a known role on the Tasks view; ids differ per board. */
export type BoardRoles = { status: string | null; priority: string | null; owner: string | null; due: string | null };
export type MondayBoard = {
  id: string;
  name: string;
  /** The label of the company in the settings' dashboard ("Alpha Co"): a setting, not a portal company. */
  company: string;
  project: string;
  /** `https://<slug>.monday.com/boards/<id>`, or null when the account slug is unknown or not a plain slug. */
  url: string | null;
  /** Monday's title for the item name column, e.g. "Name". */
  nameTitle: string;
  /** Without the name column. */
  columns: MondayColumn[];
  groups: MondayGroup[];
  items: MondayItem[];
  /** Tasks with an archive label: shown only by a project's "Show archived" switch. */
  archivedItems: MondayItem[];
  subitemColumns: MondayColumn[];
  roles: BoardRoles;
  /** Whether the status column has a label that counts as archive (the control is disabled without one, spec P-5). */
  canArchive: boolean;
};
export type MondayUser = { id: string; name: string };
export type MondayUpdate = { id: string; text: string; createdAt: string; creator: { id: string; name: string } | null };

// ---- text and colour hygiene
/**
 * Text of Monday (a comment, a long-text cell): `\n` is kept (a paragraph break must not join two words), `\r\n` and `\r` become `\n`, a tab becomes a space, the line and paragraph separators become
 * `\n`, and every other control character is dropped. The result is shown as text only (rule 9).
 */
const isControl = (c: number): boolean => c < 0x20 || (c >= 0x7f && c <= 0x9f);
export function cleanText(v: unknown, max = 2000): string {
  if (typeof v !== "string") return "";
  let out = "";
  let last = "";
  for (const ch of v.slice(0, max * 2)) {
    const c = ch.codePointAt(0) ?? 0;
    let put = ch;
    if (c === 0x0d) put = "\n";
    else if (c === 0x2028 || c === 0x2029) put = "\n";
    else if (c === 0x09) put = " ";
    else if (c !== 0x0a && isControl(c)) continue;
    if (last === "\r" && c === 0x0a) {
      last = "";
      continue; // the \n of a \r\n: the \r already gave one
    }
    last = c === 0x0d ? "\r" : "";
    out += put;
  }
  return out.slice(0, max);
}
/** A name, title or label: one line (any line break becomes a space). */
export const cleanLine = (v: unknown, max = 200): string => cleanText(v, max).replace(/\n+/g, " ");

const HEX = /^#[0-9a-fA-F]{6}$/;
/** A colour from Monday is accepted only as `#rrggbb` (spec 6.2, 13.3); anything else becomes the neutral grey. */
export const safeColor = (v: unknown): string => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : MONDAY_DEFAULT_COLOR);

/** The account slug of a Monday host: a plain lower-case slug only (spec 11.2 "Open in Monday"). */
export const SLUG = /^[a-z0-9-]{1,63}$/;
export const boardUrl = (slug: string | null | undefined, boardId: string): string | null =>
  typeof slug === "string" && SLUG.test(slug) && /^[0-9]{1,20}$/.test(boardId) ? `https://${slug}.monday.com/boards/${boardId}` : null;

const norm = (s: string | null | undefined): string => (s ?? "").trim().toLowerCase();
const inList = (label: string | null | undefined, list: readonly string[]): boolean => {
  const l = norm(label);
  return l !== "" && list.some((x) => norm(x) === l);
};
/** A status label that counts as done (case-insensitive exact, from `lane_config.monday.done_labels`). */
export const isDoneLabel = (label: string | null | undefined, doneLabels: readonly string[]): boolean => inList(label, doneLabels);
/** A status label that means archived (`lane_config.monday.archive_labels`). */
export const isArchiveLabel = (label: string | null | undefined, archiveLabels: readonly string[]): boolean => inList(label, archiveLabels);
/** A Monday group left out with its items (`lane_config.monday.skipped_group_titles`, case-insensitive exact title). */
export const isSkippedGroup = (title: string | null | undefined, skipped: readonly string[]): boolean => inList(title, skipped);

// ---- status labels (spec 6.2: index, label, colour; deactivated labels dropped)
/** Settings of a Monday column as an object: Monday sends JSON (2026-10: `settings`), an older shape sent a string. */
export function settingsObject(v: unknown): Record<string, unknown> {
  let x: unknown = v;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      return {};
    }
  }
  return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

const asIndex = (k: string): number | null => (/^[0-9]{1,6}$/.test(k) ? Number(k) : null);

export function statusLabels(settings: unknown): MondayLabel[] {
  const s = settingsObject(settings);
  const labels = settingsObject(s.labels);
  const colors = settingsObject(s.labels_colors);
  const positions = settingsObject(s.labels_positions_v2);
  const deactivated = new Set(Array.isArray(s.deactivated_labels) ? (s.deactivated_labels as unknown[]).map((n) => Number(n)) : []);
  const out: MondayLabel[] = [];
  for (const [key, label] of Object.entries(labels)) {
    const index = asIndex(key);
    if (index === null || typeof label !== "string" || label === "" || deactivated.has(index)) continue;
    out.push({ index, label: cleanLine(label, 100), color: safeColor(settingsObject(colors[key]).color) });
  }
  const pos = (i: number): number => {
    const p = positions[String(i)];
    return typeof p === "number" && Number.isFinite(p) ? p : i;
  };
  return out.sort((a, b) => pos(a.index) - pos(b.index));
}

/** The board id of a `subtasks` column's linked subitems board, or null. */
export function subitemsBoardId(settings: unknown): string | null {
  const ids = settingsObject(settings).boardIds;
  const first: unknown = Array.isArray(ids) ? ids[0] : undefined;
  const s = typeof first === "number" ? String(first) : first;
  return typeof s === "string" && /^[1-9][0-9]{0,19}$/.test(s) ? s : null;
}

// ---- roles (the source's detectRoles, handoff section 5 "Column roles"): by type and title, not by id
export function detectRoles(columns: readonly Pick<MondayColumn, "id" | "title" | "type">[]): BoardRoles {
  const find = (type: string, ...patterns: RegExp[]): string | null => {
    for (const p of patterns) {
      const c = columns.find((col) => col.type === type && p.test(col.title.trim()));
      if (c) return c.id;
    }
    return null;
  };
  return {
    status: find("status", /^(task )?status$/i, /status/i),
    // "Exec Priority" is the project's priority, not the task's.
    priority: find("status", /^priority$/i, /^(?!exec).*priority/i),
    // Some boards keep owners as plain text.
    owner: find("people", /owner/i, /person|assignee/i, /./) ?? find("text", /^owners?$/i, /owner|assignee/i),
    due: find("date", /due/i, /./),
  };
}

// ---- normalising one board's answer (spec 6.2 / 6.3)
export type RawColumn = { id: string; title: string; type: string; settings: unknown };
export type RawItem = {
  id: string;
  name: string;
  updatedAt: string;
  groupId: string;
  values: Record<string, MondayCell>;
  subitems: RawItem[];
};
export type RawBoard = { id: string; name: string; columns: RawColumn[]; groups: MondayGroup[]; items: RawItem[] };

export type NormalizeOptions = {
  company: string;
  slug: string | null;
  archiveLabels: readonly string[];
  skippedGroupTitles: readonly string[];
  noDueDates: boolean;
  /** Columns of the linked subitems board (already normalised by `normalizeColumns`). */
  subitemColumns: MondayColumn[];
};

export function normalizeColumns(raw: readonly RawColumn[]): MondayColumn[] {
  return raw
    .filter((c) => c.type !== "name")
    .map((c) => {
      const col: MondayColumn = { id: c.id, title: cleanLine(c.title, 200), type: c.type };
      if (c.type === "status") col.labels = statusLabels(c.settings);
      if (c.type === "subtasks") {
        const b = subitemsBoardId(c.settings);
        if (b !== null) col.subitemsBoardId = b;
      }
      return col;
    });
}

const toItem = (boardId: string, i: RawItem): MondayItem => ({
  id: i.id,
  name: cleanLine(i.name, 500),
  boardId,
  groupId: i.groupId,
  updatedAt: i.updatedAt,
  values: i.values,
  subitems: i.subitems.map((s) => toItem(boardId, s)),
});

export function normalizeBoard(raw: RawBoard, o: NormalizeOptions): MondayBoard {
  const columns = normalizeColumns(raw.columns);
  const roles = detectRoles(columns);
  const statusCol = columns.find((c) => c.id === roles.status);
  // The archive label is never in the status picker (spec 9.1); whether the board has one decides whether archiving is possible (P-5).
  const canArchive = Boolean(statusCol?.labels?.some((l) => isArchiveLabel(l.label, o.archiveLabels)));
  if (statusCol?.labels) statusCol.labels = statusCol.labels.filter((l) => !isArchiveLabel(l.label, o.archiveLabels));
  const skipped = new Set(raw.groups.filter((g) => isSkippedGroup(g.title, o.skippedGroupTitles)).map((g) => g.id));
  const all = raw.items.map((i) => toItem(raw.id, i)).filter((i) => !skipped.has(i.groupId));
  const archived = (i: MondayItem): boolean => roles.status !== null && isArchiveLabel(i.values[roles.status]?.text, o.archiveLabels);
  return {
    id: raw.id,
    name: cleanLine(raw.name, 200),
    company: o.company,
    project: cleanLine(raw.name, 200),
    url: boardUrl(o.slug, raw.id),
    nameTitle: cleanLine(raw.columns.find((c) => c.type === "name")?.title, 200) || "Name",
    columns,
    groups: raw.groups.filter((g) => !skipped.has(g.id)),
    items: all.filter((i) => !archived(i)),
    archivedItems: all.filter(archived),
    subitemColumns: o.subitemColumns,
    roles: o.noDueDates ? { ...roles, due: null } : roles,
    canArchive,
  };
}

/** The project's progress for the stat cards is the UI's work (T-379); this is the one fact it needs from the settings. */
/** Used by T-379 (the page counts open tasks). */
export const isDoneItem = (item: MondayItem, statusColumn: string | null, doneLabels: readonly string[]): boolean => statusColumn !== null && isDoneLabel(item.values[statusColumn]?.text, doneLabels);
