// Fake Monday GraphQL server (MSW) for the connector, route and cache tests (T-378; docs/specs/tasks-monday.md 15.1). Synthetic data only (rule 10): account slug `example-co`, users "Test User One" and
// "Test User Two", one workspace, folders and boards listed below, a fake token. No real id, name or token exists in this file.
//
//   workspace 9200000001        folders: 9100000001 "Alpha Co Projects", 9100000002 "Beta Folder", 9100000003 "Sub Folder" (inside 9100000001)
//   9000000001 "Website Refresh"  folder 1: Status, Priority, Owner, Due date, Notes, Subitems; groups "Backlog", "Doing", "Project Summary"; items with subitems; an archived item
//   9000000002 "Hiring Plan"      folder 1
//   9000000003 "Hidden Board"     folder 1 (a test hides it in the settings)
//   9000000004 "New Board"        inside folder 3 (a new board in a known top-level folder)
//   9000000005 "Other Folder Board" folder 2 (a new top-level folder: not shown unless a dashboard names it)
//   9000000006 "Big Board"        folder 1, 230 items (paging at 100)
//   9000000007 "No Priority"      folder 1, no Priority column
//   9000000008 "No Archive"       folder 1, a Status without an Archive label
//   9000000099 subitems board     columns of the Subitems of board 1 (type `sub_items_board`: never listed as a project)
//   9000000010 "Elsewhere"        in another workspace (found only by id)
//
// T-381 (writes): with `fake.writes = true` the six mutations of the write client are served over an in-memory overlay (an edited cell, a moved item, a created item, subitem or update), so a test can read
// the result back through the same reads; a column id or label that does not exist is refused (nothing is ever created, as `create_labels_if_missing: false`). Write switches (`writeFault`) answer the next
// MUTATION only: an answer lost after the write was applied (500, a dropped connection or a timeout), a 500 that applied nothing, 401, 403, 429, a refusal with HTTP 200, an answer without an id. Without
// `writes` every mutation is refused with 400 (the reader tests rely on it). Every mutation is recorded in `mutations` (and counted in `requests` as `mutation:<name>`).
//
// Faithful where it matters: the `Authorization` header must be the fake token (else 401) and `API-Version` must be `2026-10` (else 400 `API_VERSION_REQUIRED`); application errors come as HTTP 200 with
// `errors[].extensions.code` and a partial `data`; a rate limit answers 429 with `Retry-After` and `retry_in_seconds`; every error text ECHOES the bearer token and carries `MONDAY_ERROR_TEXT_CANARY`
// (so a leak into an error, a log or a record would show); the `User` type has only `id` and `name` queryable (no `enabled`, `is_guest`, photo, email: asking for them is a 200 error, as in 2026-10);
// `body` (HTML) of an update exists in the fake and is never asked for. Every request is recorded (operation, variables, Authorization, API-Version).
import { HttpResponse, delay, http, type RequestHandler } from "msw";

export const API = "https://api.monday.com/v2";
export const FAKE_MONDAY_TOKEN = "synthetic-monday-token-aaaa1111bbbb2222cccc3333";
export const FAKE_MONDAY_TOKEN_OTHER_USER = "synthetic-monday-token-dddd4444eeee5555ffff6666";
/** In every error message the fake serves; the connector must never store, show or log it. */
export const MONDAY_ERROR_TEXT_CANARY = "monday-error-text-canary-7c21-not-real";
export const FAKE_ACCOUNT = { id: "5000001", slug: "example-co" } as const;
export const FAKE_USERS = [
  { id: "100001", name: "Test User One" },
  { id: "100002", name: "Test User Two" },
] as const;
export const FAKE_WORKSPACE = "9200000001";
export const FAKE_FOLDERS = [
  { id: "9100000001", name: "Alpha Co Projects", parent: null },
  { id: "9100000002", name: "Beta Folder", parent: null },
  { id: "9100000003", name: "Sub Folder", parent: "9100000001" },
] as const;

type FakeBoard = { id: string; name: string; type: "board" | "sub_items_board"; folder: string | null; workspace: string; items: number; priority: boolean; archiveLabel: boolean; subitems: boolean; summaryGroup: boolean };
const B = (id: string, name: string, over: Partial<FakeBoard> = {}): FakeBoard => ({ id, name, type: "board", folder: "9100000001", workspace: FAKE_WORKSPACE, items: 4, priority: true, archiveLabel: true, subitems: false, summaryGroup: false, ...over });
export const FAKE_BOARDS: readonly FakeBoard[] = [
  B("9000000001", "Website Refresh", { subitems: true, summaryGroup: true }),
  B("9000000002", "Hiring Plan"),
  B("9000000003", "Hidden Board"),
  B("9000000004", "New Board", { folder: "9100000003" }),
  B("9000000005", "Other Folder Board", { folder: "9100000002" }),
  B("9000000006", "Big Board", { items: 230 }),
  B("9000000007", "No Priority", { priority: false }),
  B("9000000008", "No Archive", { archiveLabel: false }),
  B("9000000099", "Subitems of Website Refresh", { type: "sub_items_board", folder: null }),
  B("9000000010", "Elsewhere", { workspace: "9200000002", folder: null }),
];

/** What the fake does with the next requests (consumed in order; `repeat` N times). */
export type FakeMondayFault =
  | { kind: "http"; status: 401 | 403 | 500 | 502; code?: string; repeat?: number }
  | { kind: "rate_429"; retryAfter?: number; retryIn?: number; rateLimit?: string; code?: string; repeat?: number }
  | { kind: "daily_429"; repeat?: number }
  | { kind: "daily_200"; repeat?: number }
  | { kind: "complexity_budget_200"; retryIn?: number; retryAfter?: number; rateLimit?: string; repeat?: number }
  /** The next `next_items_page` call answers with an expired cursor (HTTP 200, no data). */
  | { kind: "cursor_expired"; repeat?: number }
  /** The next `boards` call answers the first board WITHOUT its `items_page`, next to a non-fatal error (a partial answer). */
  | { kind: "board_no_page"; repeat?: number }
  | { kind: "too_big_200"; /** Also refuse a query for ONE board. */ single?: boolean; repeat?: number }
  | { kind: "unauthorized_200"; repeat?: number }
  | { kind: "timeout"; repeat?: number }
  | { kind: "html"; repeat?: number };

/** What the fake does with the next MUTATION (consumed in order). `lost_*`: the mutation IS applied, the answer is lost. */
export type FakeWriteFault =
  | { kind: "lost_500" | "lost_network" | "lost_timeout" | "not_applied_500" | "no_id" | "http_400" | "http_401" | "http_403" | "http_429" | "gql_error_nocode"; /** Runs right after the write was applied (another person changing the item before the read-back). */ after?: () => void }
  | { kind: "gql_error"; code: string; applied?: false }
  /** A 200 answer whose body is not JSON (`html`), empty or cut off (`truncated`); `applied: false` = Monday did NOT apply the write (default: it did). */
  | { kind: "unreadable_200"; body: "html" | "empty" | "truncated"; applied?: boolean };
export type FakeMutation = { op: string; variables: Record<string, unknown>; query: string };
export type FakeItem = { id: string; name: string; state: string; boardId: string; groupId: string; parentId: string | null; cells: Record<string, { text: string; value: string | null }>; createdAt: string; creatorId: string };

export type FakeMondayRequest = { op: string; cache: string; variables: Record<string, unknown>; authorization: string | null; apiVersion: string | null; query: string };

export interface FakeMonday {
  handlers: RequestHandler[];
  requests: FakeMondayRequest[];
  /** Number of requests seen (every request counts, as Monday counts it). */
  calls(): number;
  callsOf(op: string): number;
  /** Queue a fault for the next requests. */
  fault(f: FakeMondayFault): void;
  /** Boards that are left out of every answer (deleted, archived, not shared), and boards the token's user may not read (a 200 error with the rest of the data). */
  missing: Set<string>;
  forbidden: Set<string>;
  /** Make `users(status: active)` a malformed query (the filtered form is refused) so the plain form is used. */
  refuseUserFilter: boolean;
  /** Odd but legal data: an item without a group, empty and null texts, a column without settings, a comment with no creator and one by a system user (negative id). */
  odd: boolean;
  /** Items of a board when it should have another number than the default (a 50-page test). */
  itemCounts: Map<string, number>;
  /** Items (the first N of every board) whose id is not a number, so they fail the strict shape. */
  badItems: number;
  /** T-381: serve the mutations (default false: every mutation is refused with 400). */
  writes: boolean;
  /** T-382: every board also has one column of each other editable type (long text `details`, numbers `amount`, timeline `span`, link `ref`, checkbox `flag`, email `mail`, phone `tel`), with a value on every item. Default false. */
  extraColumns: boolean;
  /** Every mutation seen, in order (applied or not). */
  mutations: FakeMutation[];
  mutationCount(): number;
  /** Queue a fault for the next mutations. */
  writeFault(f: FakeWriteFault): void;
  /** The item as Monday holds it now (generated, created, with every edit), or null when it does not exist. */
  item(id: string): FakeItem | null;
  /** The text of the comments of an item written through the write client, newest first. */
  comments(itemId: string): { id: string; textBody: string; creatorId: string; createdAt: string }[];
  /** Another person edits a cell in Monday (a concurrent change). */
  setCell(itemId: string, columnId: string, text: string, valueJson: string | null): void;
  /** Another person renames an item in Monday. */
  renameItem(itemId: string, name: string): void;
  /** Another person moves an item to a group in Monday. */
  moveItem(itemId: string, groupId: string): void;
  /** An item (or subitem, with `parentId`) created in Monday itself, by `creatorId` (default the token's user), as a lookup after an unknown outcome would find it. */
  addItem(o: { boardId: string; groupId: string; name: string; creatorId?: string; parentId?: string; createdAt?: string }): string;
  /** An item deleted in Monday. */
  removeItem(id: string): void;
  /** Rename a board in Monday. */
  rename(id: string, name: string): void;
  /** The account the token belongs to (`me`). */
  setUser(token: string, user: { id: string; name: string }): void;
  reset(): void;
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const STATUS_LABELS = (archive: boolean): Record<string, string> => ({ "0": "Working on it", "1": "Done", "2": "Stuck", ...(archive ? { "3": "Archive" } : {}) });
const statusSettings = (labels: Record<string, string>) => ({
  labels,
  labels_colors: Object.fromEntries(Object.keys(labels).map((k, i) => [k, { color: ["#fdab3d", "#00c875", "#e2445c", "#c4c4c4"][i % 4], border: "#000000", var_name: "x" }])),
  labels_positions_v2: Object.fromEntries(Object.keys(labels).map((k, i) => [k, i])),
  deactivated_labels: [] as number[],
});
/** The fake's `extraColumns` switch (module level because `columnsOf` and `itemOf` are plain functions). */
let EXTRA_COLUMNS = false;
const EXTRA_COLUMN_LIST = [
  { id: "details", title: "Details", type: "long_text", settings: {} },
  { id: "amount", title: "Amount", type: "numbers", settings: {} },
  { id: "span", title: "Span", type: "timeline", settings: {} },
  { id: "ref", title: "Reference", type: "link", settings: {} },
  { id: "flag", title: "Flag", type: "checkbox", settings: {} },
  { id: "mail", title: "Contact email", type: "email", settings: {} },
  { id: "tel", title: "Phone", type: "phone", settings: {} },
];
const extraValues = (i: number): Record<string, unknown>[] => [
  { id: "details", text: `long ${String(i)}`, value: JSON.stringify({ text: `long ${String(i)}` }) },
  { id: "amount", text: String(10 + i), value: JSON.stringify(String(10 + i)) },
  { id: "span", text: "2026-12-01 - 2026-12-05", value: JSON.stringify({ from: "2026-12-01", to: "2026-12-05" }) },
  { id: "ref", text: "Doc - https://example.test/a", value: JSON.stringify({ url: "https://example.test/a", text: "Doc" }) },
  { id: "flag", text: "v", value: JSON.stringify({ checked: "true" }) },
  { id: "mail", text: "a@example.test", value: JSON.stringify({ email: "a@example.test", text: "a@example.test" }) },
  { id: "tel", text: "+15550100000", value: JSON.stringify({ phone: "+15550100000", countryShortName: "US" }) },
];
const PRIORITY_LABELS = { "0": "Critical", "1": "High", "2": "Medium", "3": "Low" };

function columnsOf(b: FakeBoard): { id: string; title: string; type: string; settings: unknown }[] {
  if (b.type === "sub_items_board") {
    return [
      { id: "name", title: "Subitem", type: "name", settings: {} },
      { id: "status", title: "Status", type: "status", settings: statusSettings(STATUS_LABELS(true)) },
      { id: "person", title: "Owner", type: "people", settings: {} },
    ];
  }
  return [
    { id: "name", title: "Name", type: "name", settings: {} },
    ...(b.subitems ? [{ id: "subitems", title: "Subitems", type: "subtasks", settings: { boardIds: [9000000099] } }] : []),
    { id: "status", title: "Status", type: "status", settings: statusSettings(STATUS_LABELS(b.archiveLabel)) },
    ...(b.priority ? [{ id: "priority", title: "Priority", type: "status", settings: statusSettings(PRIORITY_LABELS) }] : []),
    { id: "person", title: "Owner", type: "people", settings: {} },
    { id: "date", title: "Due date", type: "date", settings: {} },
    { id: "notes", title: "Notes", type: "text", settings: {} },
    ...(EXTRA_COLUMNS ? EXTRA_COLUMN_LIST : []),
  ];
}

const groupsOf = (b: FakeBoard) => [
  { id: "topics", title: "Backlog", color: "#579bfc" },
  { id: "doing", title: "Doing", color: "#fdab3d" },
  ...(b.summaryGroup ? [{ id: "summary", title: "Project Summary", color: "#9d50dd" }] : []),
];

const boardNo = (b: FakeBoard) => b.id.slice(-2);
const itemId = (b: FakeBoard, i: number) => `81${boardNo(b)}${pad(i, 4)}`;

function itemOf(b: FakeBoard, i: number, sub: boolean): Record<string, unknown> {
  const archived = b.archiveLabel && i === 3 && !sub;
  const statusIdx = archived ? 3 : i % 3;
  const labels = STATUS_LABELS(b.archiveLabel);
  const values: Record<string, unknown>[] = [
    { id: "status", text: labels[String(statusIdx)] ?? "", value: JSON.stringify({ index: statusIdx }) },
    ...(b.priority && !sub ? [{ id: "priority", text: PRIORITY_LABELS[String(i % 4) as keyof typeof PRIORITY_LABELS], value: JSON.stringify({ index: i % 4 }) }] : []),
    { id: "person", text: FAKE_USERS[i % 2]?.name ?? "", value: JSON.stringify({ personsAndTeams: [{ id: Number(FAKE_USERS[i % 2]?.id), kind: "person" }] }) },
    ...(sub ? [] : [{ id: "date", text: `2026-12-${pad((i % 28) + 1, 2)}`, value: JSON.stringify({ date: `2026-12-${pad((i % 28) + 1, 2)}` }) }, { id: "notes", text: `note ${String(i)}`, value: JSON.stringify(`note ${String(i)}`) }]),
  ];
  if (EXTRA_COLUMNS && !sub) values.push(...extraValues(i));
  const base: Record<string, unknown> = {
    id: sub ? `82${boardNo(b)}${pad(i, 4)}` : itemId(b, i),
    name: sub ? `Subitem ${String(i)}` : `${b.name} task ${String(i)}`,
    updated_at: "2026-12-01T10:00:00Z",
    group: { id: b.summaryGroup && i === 2 ? "summary" : i % 2 === 0 ? "topics" : "doing" },
    column_values: values,
  };
  if (!sub) base.subitems = b.subitems && i === 0 ? [itemOf(b, 0, true), itemOf(b, 1, true)] : [];
  return base;
}

export function createFakeMonday(opts: { token?: string } = {}): FakeMonday {
  const requests: FakeMondayRequest[] = [];
  const faults: FakeMondayFault[] = [];
  const names = new Map<string, string>();
  const users = new Map<string, { id: string; name: string }>([[opts.token ?? FAKE_MONDAY_TOKEN, FAKE_USERS[0]], [FAKE_MONDAY_TOKEN_OTHER_USER, FAKE_USERS[1]]]);
  const state = { missing: new Set<string>(), forbidden: new Set<string>(), refuseUserFilter: false, odd: false, badItems: 0, itemCounts: new Map<string, number>() };
  /** Items `start..end` of a board (generated on demand). */
  const itemsOf = (b: FakeBoard, start: number, end: number): Record<string, unknown>[] => {
    const total = state.itemCounts.get(b.id) ?? b.items;
    const out: Record<string, unknown>[] = [];
    for (let i = start; i < Math.min(end, total); i++) {
      let item = itemOf(b, i, false);
      if (state.odd && i === 1) item = { ...item, group: null, column_values: (item.column_values as Record<string, unknown>[]).map((c) => (c.id === "notes" ? { ...c, text: null, value: null } : c.id === "status" ? { ...c, text: "" } : c)) };
      if (i < state.badItems) item = { ...item, id: "not-a-number" };
      out.push(item);
    }
    return out;
  };
  const columnsFor = (b: FakeBoard) => (state.odd ? columnsOf(b).map((c) => (c.id === "notes" ? { id: c.id, title: c.title, type: c.type } : c)) : columnsOf(b));
  const token = opts.token ?? FAKE_MONDAY_TOKEN;

  // ---- T-381: the write overlay
  const wstate = {
    writes: false,
    mutations: [] as FakeMutation[],
    writeFaults: [] as FakeWriteFault[],
    overrides: new Map<string, { name?: string; group?: string; cells: Record<string, { text: string; value: string | null }> }>(),
    made: new Map<string, FakeItem>(),
    gone: new Set<string>(),
    updates: new Map<string, { id: string; textBody: string; creatorId: string; createdAt: string }[]>(),
    seq: 0,
  };
  const BASE_TIME = "2026-11-01T10:00:00Z";
  const nowIso = () => new Date().toISOString();
  /** The board a created subitem lives on (the subitems board of the parent's board). */
  const SUBITEM_BOARD = "9000000099";
  function locate(id: string): { board: FakeBoard; index: number; sub: boolean } | null {
    for (const b of FAKE_BOARDS) {
      if (b.type !== "board") continue;
      for (let i = 0; i < b.items; i++) if (itemId(b, i) === id) return { board: b, index: i, sub: false };
      if (b.subitems) for (let i = 0; i < 2; i++) if (id === `82${boardNo(b)}${pad(i, 4)}`) return { board: b, index: i, sub: true };
    }
    return null;
  }
  const cellsOf = (raw: unknown): Record<string, { text: string; value: string | null }> =>
    Object.fromEntries((raw as { id: string; text: string | null; value: string | null }[]).map((c) => [c.id, { text: c.text ?? "", value: c.value }]));
  function fullItem(id: string): FakeItem | null {
    if (wstate.gone.has(id)) return null;
    const ov = wstate.overrides.get(id);
    const made = wstate.made.get(id);
    let base: FakeItem | null = made ? structuredClone(made) : null;
    if (!base) {
      const loc = locate(id);
      if (!loc || state.missing.has(loc.board.id)) return null;
      const raw = itemOf(loc.board, loc.index, loc.sub);
      base = {
        id,
        name: raw.name as string,
        state: "active",
        boardId: loc.sub ? SUBITEM_BOARD : loc.board.id,
        groupId: loc.sub ? "topics" : ((raw.group as { id: string }).id),
        parentId: loc.sub ? itemId(loc.board, 0) : null,
        cells: cellsOf(raw.column_values),
        createdAt: BASE_TIME,
        creatorId: "100001",
      };
    }
    if (ov) {
      if (ov.name !== undefined) base.name = ov.name;
      if (ov.group !== undefined) base.groupId = ov.group;
      base.cells = { ...base.cells, ...ov.cells };
    }
    return base;
  }
  const parentBoardOf = (it: FakeItem): string | null => (it.parentId === null ? null : (fullItem(it.parentId)?.boardId ?? null));
  const boardOfItem = (it: FakeItem): FakeBoard | undefined => find(it.boardId);
  const statusIndexOf = (b: FakeBoard, colId: string, label: string): string | null => {
    const labels = colId === "priority" ? PRIORITY_LABELS : STATUS_LABELS(b.archiveLabel);
    return Object.entries(labels).find(([, l]) => l === label)?.[0] ?? null;
  };
  const labelsOf = (b: FakeBoard, colId: string): Record<string, string> => (colId === "priority" ? PRIORITY_LABELS : STATUS_LABELS(b.archiveLabel));
  class WriteRefusal extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  }
  /** Applies one `column_values` entry to an item's overlay (a column that does not exist, or a label that does not exist, is refused). */
  function applyCell(it: FakeItem, colId: string, v: unknown): void {
    const b = boardOfItem(it);
    const col = b ? columnsOf(b).find((c) => c.id === colId) : undefined;
    if (!b || !col) throw new WriteRefusal("InvalidColumnIdException");
    const o = wstate.overrides.get(it.id) ?? { cells: {} };
    const rec = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
    let cell: { text: string; value: string | null };
    switch (col.type) {
      case "status": {
        if (Object.keys(rec).length === 0) {
          cell = { text: "", value: null }; // `{}` clears
          break;
        }
        const idx = typeof rec.index === "number" ? String(rec.index) : typeof rec.label === "string" ? statusIndexOf(b, colId, rec.label) : null;
        const label = idx === null ? undefined : labelsOf(b, colId)[idx];
        if (label === undefined) throw new WriteRefusal("ColumnValueException");
        cell = { text: label, value: JSON.stringify({ index: Number(idx) }) };
        break;
      }
      case "people": {
        if (Object.keys(rec).length === 0) {
          cell = { text: "", value: null };
          break;
        }
        const list = Array.isArray(rec.personsAndTeams) ? (rec.personsAndTeams as { id: number }[]) : [];
        cell = { text: list.map((p) => FAKE_USERS.find((u) => u.id === String(p.id))?.name ?? `User ${String(p.id)}`).join(", "), value: JSON.stringify({ personsAndTeams: list }) };
        break;
      }
      case "date":
        if (Object.keys(rec).length === 0) {
          cell = { text: "", value: null };
          break;
        }
        if (typeof rec.date !== "string") throw new WriteRefusal("ColumnValueException");
        cell = { text: rec.date, value: JSON.stringify({ date: rec.date }) };
        break;
      case "text":
        if (typeof v !== "string") throw new WriteRefusal("ColumnValueException");
        cell = { text: v, value: v === "" ? null : JSON.stringify(v) };
        break;
      case "numbers": {
        if (typeof v !== "string") throw new WriteRefusal("ColumnValueException");
        // Monday shows a number without trailing zeros ("1000.50" reads back as "1000.5").
        const shown = v === "" ? "" : String(Number(v));
        cell = { text: shown, value: v === "" ? null : JSON.stringify(shown) };
        break;
      }
      case "long_text":
        cell = Object.keys(rec).length === 0 ? { text: "", value: null } : { text: String(rec.text ?? ""), value: JSON.stringify({ text: String(rec.text ?? "") }) };
        break;
      case "timeline":
        if (Object.keys(rec).length === 0) cell = { text: "", value: null };
        else if (typeof rec.from === "string" && typeof rec.to === "string") cell = { text: `${rec.from} - ${rec.to}`, value: JSON.stringify({ from: rec.from, to: rec.to }) };
        else throw new WriteRefusal("ColumnValueException");
        break;
      case "link":
        if (Object.keys(rec).length === 0) cell = { text: "", value: null };
        else if (typeof rec.url === "string") {
          const label = typeof rec.text === "string" ? rec.text : "";
          cell = { text: label === "" ? rec.url : `${label} - ${rec.url}`, value: JSON.stringify({ url: rec.url, text: label }) };
        } else throw new WriteRefusal("ColumnValueException");
        break;
      case "checkbox":
        cell = rec.checked === "true" || rec.checked === true ? { text: "v", value: JSON.stringify({ checked: "true" }) } : { text: "", value: null };
        break;
      case "email":
        if (Object.keys(rec).length === 0) cell = { text: "", value: null };
        else if (typeof rec.email === "string") cell = { text: rec.email, value: JSON.stringify({ email: rec.email, text: typeof rec.text === "string" ? rec.text : rec.email }) };
        else throw new WriteRefusal("ColumnValueException");
        break;
      case "phone":
        if (Object.keys(rec).length === 0) cell = { text: "", value: null };
        else if (typeof rec.phone === "string" && typeof rec.countryShortName === "string") cell = { text: rec.phone, value: JSON.stringify({ phone: rec.phone, countryShortName: rec.countryShortName }) };
        else throw new WriteRefusal("ColumnValueException");
        break;
      default:
        throw new WriteRefusal("ColumnValueException");
    }
    o.cells[colId] = cell;
    wstate.overrides.set(it.id, o);
  }
  /** `text_body` of an update from the HTML body the writer sends. */
  const textBodyOf = (html: string): string =>
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>\s*<p>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, ">")
      .replace(/&lt;/g, "<")
      .replace(/&amp;/g, "&");

  /** Applies one mutation. Returns the answer's `data`, or throws a WriteRefusal (nothing applied). */
  function applyMutation(op: string, v: Record<string, unknown>, user: { id: string; name: string }): Record<string, unknown> {
    const item = (id: unknown) => {
      const it = typeof id === "string" ? fullItem(id) : null;
      if (!it) throw new WriteRefusal("InvalidItemIdException");
      return it;
    };
    switch (op) {
      case "change_multiple_column_values": {
        const it = item(v.item);
        if (it.boardId !== v.board) throw new WriteRefusal("InvalidBoardIdException");
        let values: Record<string, unknown>;
        try {
          values = JSON.parse(String(v.values)) as Record<string, unknown>;
        } catch {
          throw new WriteRefusal("ColumnValueException");
        }
        // all or nothing: validate on a scratch copy first
        const before = new Map(wstate.overrides);
        try {
          for (const [col, val] of Object.entries(values)) {
            if (col === "name") {
              if (typeof val !== "string" || val.length < 1 || val.length > 255) throw new WriteRefusal("ColumnValueException");
              const o = wstate.overrides.get(it.id) ?? { cells: {} };
              o.name = val;
              wstate.overrides.set(it.id, o);
            } else applyCell(it, col, val);
          }
        } catch (e) {
          wstate.overrides.clear();
          for (const [k, x] of before) wstate.overrides.set(k, x);
          throw e;
        }
        return { change_multiple_column_values: { id: it.id } };
      }
      case "move_item_to_group": {
        const it = item(v.item);
        const b = boardOfItem(it);
        if (!b || !groupsOf(b).some((g) => g.id === v.group)) throw new WriteRefusal("InvalidGroupIdException");
        const o = wstate.overrides.get(it.id) ?? { cells: {} };
        o.group = String(v.group);
        wstate.overrides.set(it.id, o);
        return { move_item_to_group: { id: it.id } };
      }
      case "change_simple_column_value": {
        const it = item(v.item);
        const b = boardOfItem(it);
        const col = b ? columnsOf(b).find((c) => c.id === v.column) : undefined;
        if (!b || !col || it.boardId !== v.board) throw new WriteRefusal("InvalidColumnIdException");
        if (col.type !== "status") throw new WriteRefusal("ColumnValueException");
        applyCell(it, String(v.column), { label: String(v.value) });
        return { change_simple_column_value: { id: it.id } };
      }
      case "create_item": {
        const b = find(String(v.board));
        if (!b || state.missing.has(b.id)) throw new WriteRefusal("InvalidBoardIdException");
        if (!groupsOf(b).some((g) => g.id === v.group)) throw new WriteRefusal("InvalidGroupIdException");
        wstate.seq += 1;
        const id = `83${pad(wstate.seq, 6)}`;
        wstate.made.set(id, { id, name: String(v.name), state: "active", boardId: b.id, groupId: String(v.group), parentId: null, cells: {}, createdAt: nowIso(), creatorId: user.id });
        return { create_item: { id } };
      }
      case "create_subitem": {
        const parent = item(v.parent);
        if (parent.parentId !== null) throw new WriteRefusal("InvalidItemIdException");
        wstate.seq += 1;
        const id = `84${pad(wstate.seq, 6)}`;
        wstate.made.set(id, { id, name: String(v.name), state: "active", boardId: SUBITEM_BOARD, groupId: "topics", parentId: parent.id, cells: {}, createdAt: nowIso(), creatorId: user.id });
        return { create_subitem: { id, board: { id: SUBITEM_BOARD } } };
      }
      case "create_update": {
        const it = item(v.item);
        wstate.seq += 1;
        const id = `85${pad(wstate.seq, 6)}`;
        const list = wstate.updates.get(it.id) ?? [];
        list.unshift({ id, textBody: textBodyOf(String(v.body)), creatorId: user.id, createdAt: nowIso() });
        wstate.updates.set(it.id, list);
        return { create_update: { id } };
      }
      default:
        throw new WriteRefusal("InvalidQuery");
    }
  }
  const lookupRow = (it: FakeItem) => ({ id: it.id, name: it.name, state: it.state, created_at: it.createdAt, creator_id: it.creatorId, group: { id: it.groupId } });
  /** The items of a group: generated ones (by their group), created ones, with edits. */
  function groupMembers(b: FakeBoard, group: string): FakeItem[] {
    const out: FakeItem[] = [];
    const total = state.itemCounts.get(b.id) ?? b.items;
    for (let i = 0; i < total; i++) {
      const it = fullItem(itemId(b, i));
      if (it && it.groupId === group) out.push(it);
    }
    for (const m of wstate.made.values()) if (m.boardId === b.id && m.parentId === null && !wstate.gone.has(m.id)) {
      const it = fullItem(m.id);
      if (it && it.groupId === group) out.push(it);
    }
    return out;
  }

  const name = (b: FakeBoard) => names.get(b.id) ?? b.name;
  const find = (id: string) => FAKE_BOARDS.find((b) => b.id === id);
  const err = (code: string, status: number | undefined, auth: string | null, extra: Record<string, unknown> = {}) => ({
    message: `${MONDAY_ERROR_TEXT_CANARY} for ${auth ?? "no token"}`,
    extensions: { code, ...(status ? { status_code: status } : {}), ...extra },
  });
  const ok = (data: unknown, errors?: unknown[]) => HttpResponse.json(errors ? { data, errors, account_id: 5000001 } : { data, account_id: 5000001 });

  function answer(op: string, v: Record<string, unknown>, auth: string | null, query: string): Response | Promise<Response> {
    const user = users.get((auth ?? "").trim()) ?? FAKE_USERS[0];
    switch (op) {
      case "me":
        return ok({ me: { id: user.id, name: user.name }, account: { id: FAKE_ACCOUNT.id, slug: FAKE_ACCOUNT.slug } });
      case "users": {
        const page = Number(v.page ?? 1);
        const limit = Number(v.limit ?? 200);
        return ok({ users: FAKE_USERS.slice((page - 1) * limit, page * limit).map((u) => ({ id: u.id, name: u.name })) });
      }
      case "folders": {
        const page = Number(v.page ?? 1);
        const limit = Number(v.limit ?? 100);
        const ws = (v.ws as string[] | undefined) ?? [];
        const list = ws.includes(FAKE_WORKSPACE) ? FAKE_FOLDERS : [];
        return ok({ folders: list.slice((page - 1) * limit, page * limit).map((f) => ({ id: f.id, name: f.name, parent: f.parent ? { id: f.parent } : null })) });
      }
      case "workspaceBoards": {
        const page = Number(v.page ?? 1);
        const limit = Number(v.limit ?? 500);
        const ws = (v.ws as string[] | undefined) ?? [];
        const list = FAKE_BOARDS.filter((b) => ws.includes(b.workspace) && !state.missing.has(b.id));
        return ok({ boards: list.slice((page - 1) * limit, page * limit).map((b) => ({ id: b.id, name: name(b), type: b.type, board_folder_id: b.folder })) });
      }
      case "boardNames": {
        const ids = (v.ids as string[] | undefined) ?? [];
        return ok({ boards: ids.flatMap((id) => { const b = find(id); return b && !state.missing.has(id) ? [{ id, name: name(b), state: "active" }] : []; }) });
      }
      case "boards": {
        const ids = (v.ids as string[] | undefined) ?? [];
        const limit = Number(v.limit ?? 100);
        const head = faults[0];
        const tooBig = head?.kind === "too_big_200" && (ids.length > 1 || head.single === true);
        if (tooBig) {
          const f = faults[0] as { repeat?: number };
          if ((f.repeat ?? 1) <= 1) faults.shift();
          else f.repeat = (f.repeat ?? 1) - 1;
          return HttpResponse.json({ errors: [err("REQUEST_MAX_COMPLEXITY_EXCEEDED", undefined, auth)], account_id: 5000001 });
        }
        const noPage = faults[0]?.kind === "board_no_page";
        if (noPage) {
          const f = faults[0] as { repeat?: number };
          if ((f.repeat ?? 1) <= 1) faults.shift();
          else f.repeat = (f.repeat ?? 1) - 1;
        }
        const out: unknown[] = [];
        const errors: unknown[] = [];
        for (const id of ids) {
          const b = find(id);
          if (!b || state.missing.has(id)) continue;
          if (state.forbidden.has(id)) {
            errors.push(err("UserUnauthorizedException", 403, auth, { error_data: { board_id: id } }));
            continue;
          }
          const total = state.itemCounts.get(b.id) ?? b.items;
          if (noPage && out.length === 0) {
            out.push({ id: b.id, name: name(b), columns: columnsFor(b), groups: groupsOf(b) });
            errors.push(err("ColumnValueException", undefined, auth));
            continue;
          }
          out.push({
            id: b.id,
            name: name(b),
            columns: columnsFor(b),
            groups: groupsOf(b),
            items_page: { cursor: total > limit ? `cur-${b.id}-${String(limit)}` : null, items: itemsOf(b, 0, limit) },
          });
        }
        return ok({ complexity: { before: 4_000_000, after: 3_990_000, reset_in_x_seconds: 30 }, boards: out }, errors.length ? errors : undefined);
      }
      case "nextItems": {
        const m = /^cur-(\d+)-(\d+)$/.exec(String(v.cursor ?? ""));
        const b = m ? find(m[1] as string) : undefined;
        if (!m || !b) return HttpResponse.json({ errors: [err("InvalidCursorException", undefined, auth)] });
        const start = Number(m[2]);
        const limit = Number(v.limit ?? 100);
        const total = state.itemCounts.get(b.id) ?? b.items;
        const slice = itemsOf(b, start, start + limit);
        return ok({ complexity: { before: 3_990_000, after: 3_980_000, reset_in_x_seconds: 30 }, next_items_page: { cursor: start + limit < total ? `cur-${b.id}-${String(start + limit)}` : null, items: slice } });
      }
      case "subitemColumns": {
        const b = find(((v.ids as string[] | undefined) ?? [])[0] ?? "");
        return ok({ boards: b ? [{ id: b.id, columns: columnsFor(b) }] : [] });
      }
      case "itemPlace": {
        // `items(ids)` returns 25 items unless a `limit` is sent (Monday reference, 2026-10).
        const ids = ((v.ids as string[] | undefined) ?? []).slice(0, query.includes("limit: $limit") ? Math.min(100, Number(v.limit ?? 25)) : 25);
        const items = ids.flatMap((id): Record<string, unknown>[] => {
          if (wstate.gone.has(id)) return [];
          const made = wstate.made.get(id);
          if (made) return [{ id, board: { id: made.boardId }, group: { id: wstate.overrides.get(id)?.group ?? made.groupId }, parent_item: made.parentId ? { id: made.parentId, board: { id: parentBoardOf(made) } } : null }];
          const moved = wstate.overrides.get(id)?.group;
          for (const b of FAKE_BOARDS) {
            if (b.type !== "board" || state.missing.has(b.id)) continue;
            for (let i = 0; i < b.items; i++) if (itemId(b, i) === id) return [{ id, board: { id: b.id }, group: { id: moved ?? (i % 2 === 0 ? "topics" : "doing") }, parent_item: null }];
            if (b.subitems && (id === `82${boardNo(b)}0000` || id === `82${boardNo(b)}0001`)) return [{ id, board: { id: "9000000099" }, group: { id: "topics" }, parent_item: { id: itemId(b, 0), board: { id: b.id } } }];
          }
          return [];
        });
        return ok({ items });
      }
      case "updates": {
        const id = ((v.ids as string[] | undefined) ?? [])[0] ?? "";
        const limit = Number(v.limit ?? 30);
        const updates = [
          { id: "7000001", text_body: "First comment <b>not html</b>", created_at: "2026-12-02T09:00:00Z", creator: { id: "100001", name: "Test User One" } },
          { id: "7000002", text_body: "Second comment", created_at: "2026-12-03T09:00:00Z", creator: { id: "100002", name: "Test User Two" } },
          ...(state.odd ? [{ id: "7000003", text_body: "By a system user", created_at: "2026-12-04T09:00:00Z", creator: { id: "-4", name: "System" } }, { id: "7000004", text_body: null, created_at: "2026-12-05T09:00:00Z", creator: null }] : []),
        ];
        const written = (wstate.updates.get(id) ?? []).map((u) => ({ id: u.id, text_body: u.textBody, created_at: u.createdAt, creator: { id: u.creatorId, name: FAKE_USERS.find((x) => x.id === u.creatorId)?.name ?? "Test User" } }));
        return ok({ items: [{ id, updates: [...written, ...updates].slice(0, limit) }] });
      }
      case "itemState": {
        const ids = ((v.ids as string[] | undefined) ?? []).slice(0, Math.min(100, Number(v.limit ?? 25)));
        const items = ids.flatMap((id) => {
          const it = fullItem(id);
          if (!it) return [];
          const pb = parentBoardOf(it);
          return [{ id: it.id, name: it.name, state: it.state, group: { id: it.groupId }, board: { id: it.boardId }, parent_item: it.parentId ? { id: it.parentId, board: { id: pb } } : null, column_values: Object.entries(it.cells).map(([cid, c]) => ({ id: cid, text: c.text, value: c.value })) }];
        });
        return ok({ items });
      }
      case "boardSchema": {
        const b = find(((v.ids as string[] | undefined) ?? [])[0] ?? "");
        return ok({ boards: b && !state.missing.has(b.id) ? [{ id: b.id, columns: columnsFor(b), groups: groupsOf(b).map((g) => ({ id: g.id, title: g.title })) }] : [] });
      }
      case "groupItems": {
        const b = find(((v.ids as string[] | undefined) ?? [])[0] ?? "");
        const group = ((v.group as string[] | undefined) ?? [])[0] ?? "";
        if (!b || state.missing.has(b.id) || !groupsOf(b).some((g) => g.id === group)) return ok({ boards: b && !state.missing.has(b.id) ? [{ groups: [] }] : [] });
        const all = groupMembers(b, group);
        const limit = Number(v.limit ?? 25);
        return ok({ boards: [{ groups: [{ id: group, items_page: { cursor: all.length > limit ? `gc-${b.id}-${group}-${String(limit)}` : null, items: all.slice(0, limit).map(lookupRow) } }] }] });
      }
      case "nextGroupItems": {
        const m = /^gc-(\d+)-([A-Za-z0-9_-]+)-(\d+)$/.exec(String(v.cursor ?? ""));
        const b = m ? find(m[1] as string) : undefined;
        if (!m || !b) return HttpResponse.json({ errors: [err("InvalidCursorException", undefined, auth)] });
        const all = groupMembers(b, m[2] as string);
        const start = Number(m[3]);
        const limit = Number(v.limit ?? 25);
        return ok({ next_items_page: { cursor: start + limit < all.length ? `gc-${b.id}-${m[2] as string}-${String(start + limit)}` : null, items: all.slice(start, start + limit).map(lookupRow) } });
      }
      case "subitemsOf": {
        const parent = fullItem(((v.ids as string[] | undefined) ?? [])[0] ?? "");
        if (!parent) return ok({ items: [] });
        const loc = locate(parent.id);
        const subs: FakeItem[] = [];
        if (loc && !loc.sub && loc.board.subitems && loc.index === 0) for (const i of [0, 1]) { const s2 = fullItem(`82${boardNo(loc.board)}${pad(i, 4)}`); if (s2) subs.push(s2); }
        for (const m of wstate.made.values()) if (m.parentId === parent.id && !wstate.gone.has(m.id)) { const s2 = fullItem(m.id); if (s2) subs.push(s2); }
        return ok({ items: [{ id: parent.id, subitems: subs.map(lookupRow) }] });
      }
      default:
        return HttpResponse.json({ errors: [err("InvalidQuery", undefined, auth)] });
    }
  }

  function opOf(query: string): string {
    if (query.includes("next_items_page")) return query.includes("complexity") ? "nextItems" : "nextGroupItems";
    if (query.includes("groups(ids")) return "groupItems";
    if (query.includes("subitems {") && query.includes("creator_id")) return "subitemsOf";
    if (query.includes("items_page(")) return "boards";
    if (query.includes("column_values") && query.includes("parent_item")) return "itemState";
    if (query.includes("groups {") && query.includes("columns {")) return "boardSchema";
    if (query.includes("folders(")) return "folders";
    if (query.includes("workspace_ids")) return "workspaceBoards";
    if (query.includes("users(")) return "users";
    if (query.includes("updates(")) return "updates";
    if (query.includes("parent_item")) return "itemPlace";
    if (query.includes("state")) return "boardNames";
    if (query.includes("columns {")) return "subitemColumns";
    if (query.includes("me {")) return "me";
    return "unknown";
  }

  const handler = http.post(API, async ({ request }) => {
    const json = (await request.json().catch(() => null)) as { query?: unknown; variables?: Record<string, unknown> } | null;
    const query = typeof json?.query === "string" ? json.query : "";
    const isMutation = query.trimStart().startsWith("mutation");
    const mutationName = /\b(change_multiple_column_values|move_item_to_group|change_simple_column_value|create_subitem|create_item|create_update)\(/.exec(query)?.[1] ?? "unknown";
    const op = isMutation ? `mutation:${mutationName}` : opOf(query);
    const authorization = request.headers.get("authorization");
    const apiVersion = request.headers.get("api-version");
    requests.push({ op, cache: request.cache, variables: json?.variables ?? {}, authorization, apiVersion, query });
    if (apiVersion !== "2026-10") return HttpResponse.json({ errors: [err("API_VERSION_REQUIRED", 400, authorization)] }, { status: 400 });
    if (!authorization || !users.has(authorization.trim())) return HttpResponse.json({ errors: [err("Unauthorized", 401, authorization)] }, { status: 401 });
    if (isMutation) {
      wstate.mutations.push({ op: mutationName, variables: json?.variables ?? {}, query });
      if (!wstate.writes) return HttpResponse.json({ errors: [err("WriteNotAllowedInTests", 400, authorization)] }, { status: 400 });
      const user = users.get((authorization ?? "").trim()) ?? FAKE_USERS[0];
      const wf = wstate.writeFaults.shift();
      if (wf?.kind === "http_400") return HttpResponse.json({ errors: [err("ArgumentError", 400, authorization)] }, { status: 400 });
      // 200 with an error that has a message and NO code: Monday did not name a refusal (T-381 A1)
      if (wf?.kind === "gql_error_nocode") return HttpResponse.json({ data: { [mutationName]: null }, errors: [{ message: "something went wrong" }] });
      if (wf?.kind === "http_401") return HttpResponse.json({ errors: [err("Unauthorized", 401, authorization)] }, { status: 401 });
      if (wf?.kind === "http_403") return HttpResponse.json({ errors: [err("UserUnauthorizedException", 403, authorization)] }, { status: 403 });
      if (wf?.kind === "http_429") return HttpResponse.json({ errors: [err("Rate Limit Exceeded", 429, authorization, { retry_in_seconds: 30 })] }, { status: 429, headers: { "retry-after": "30" } });
      if (wf?.kind === "not_applied_500") return HttpResponse.json({ errors: [err("InternalServerError", 500, authorization)] }, { status: 500 });
      if (wf?.kind === "gql_error") return HttpResponse.json({ data: { [mutationName]: null }, errors: [err(wf.code, undefined, authorization)] });
      if (wf?.kind === "unreadable_200") {
        if (wf.applied !== false) {
          try {
            applyMutation(mutationName, json?.variables ?? {}, user);
          } catch (e) {
            if (!(e instanceof WriteRefusal)) throw e;
          }
        }
        if (wf.body === "html") return new HttpResponse("<html><body>Bad gateway</body></html>", { status: 200, headers: { "content-type": "text/html" } });
        if (wf.body === "empty") return new HttpResponse("", { status: 200, headers: { "content-type": "application/json" } });
        return new HttpResponse('{"data":{"create_item":{"id":"5', { status: 200, headers: { "content-type": "application/json" } });
      }
      let data: Record<string, unknown>;
      try {
        data = applyMutation(mutationName, json?.variables ?? {}, user);
      } catch (e) {
        if (e instanceof WriteRefusal) return HttpResponse.json({ data: { [mutationName]: null }, errors: [err(e.code, undefined, authorization)] });
        throw e;
      }
      if (wf && "after" in wf) wf.after?.();
      if (wf?.kind === "lost_500") return HttpResponse.json({ errors: [err("InternalServerError", 500, authorization)] }, { status: 500 });
      if (wf?.kind === "lost_network") return HttpResponse.error();
      if (wf?.kind === "lost_timeout") {
        await delay(2_000);
        return HttpResponse.json({ data });
      }
      if (wf?.kind === "no_id") return HttpResponse.json({ data: { [mutationName]: {} } });
      return ok(data);
    }
    // The `User` type of 2026-10 has no `enabled`, `is_guest`, email or photo fields.
    if (/\b(enabled|is_guest|email|photo_[a-z_]+)\b/.test(query) || /\bbody\b/.test(query)) return HttpResponse.json({ errors: [err("undefinedField", 400, authorization)] });
    // `users(status: ...)` takes a LIST of the upper-case enum (`[ACTIVE]`); any other spelling is a malformed query.
    if (op === "users" && query.includes("status:") && (state.refuseUserFilter || !/status:\s*\[(ACTIVE|INACTIVE|PENDING)(\s*,\s*(ACTIVE|INACTIVE|PENDING))*\]/.test(query))) return HttpResponse.json({ errors: [err("argumentLiteralsIncompatible", 400, authorization)] });

    const f = faults[0];
    // `too_big_200` is consumed by the batch branch of `boards` (a single-board query always passes); every other fault is consumed here.
    if (f && f.kind !== "too_big_200" && f.kind !== "board_no_page" && !(f.kind === "cursor_expired" && op !== "nextItems")) {
      if ((f.repeat ?? 1) <= 1) faults.shift();
      else f.repeat = (f.repeat ?? 1) - 1;
      switch (f.kind) {
        case "http":
          return HttpResponse.json({ errors: [err(f.code ?? "InternalServerError", f.status, authorization)], error_message: `${MONDAY_ERROR_TEXT_CANARY} ${authorization ?? ""}` }, { status: f.status });
        case "rate_429":
          return HttpResponse.json(
            { errors: [err(f.code ?? "Rate Limit Exceeded", 429, authorization, f.retryIn !== undefined ? { retry_in_seconds: f.retryIn } : {})] },
            { status: 429, headers: { ...(f.retryAfter !== undefined ? { "retry-after": String(f.retryAfter) } : {}), ...(f.rateLimit ? { ratelimit: f.rateLimit } : {}) } },
          );
        case "daily_429":
          return HttpResponse.json({ errors: [err("DAILY_LIMIT_EXCEEDED", 429, authorization)] }, { status: 429 });
        case "daily_200":
          return HttpResponse.json({ errors: [err("DAILY_LIMIT_EXCEEDED", 429, authorization)] });
        case "complexity_budget_200":
          return HttpResponse.json({ errors: [err("COMPLEXITY_BUDGET_EXHAUSTED", 429, authorization, { retry_in_seconds: f.retryIn ?? 45 })] }, { headers: { ...(f.retryAfter !== undefined ? { "retry-after": String(f.retryAfter) } : {}), ...(f.rateLimit ? { ratelimit: f.rateLimit } : {}) } });
        case "cursor_expired":
          return HttpResponse.json({ errors: [err("CursorExpiredError", undefined, authorization)] });
        case "unauthorized_200":
          return HttpResponse.json({ errors: [err("Unauthorized", 401, authorization)] });
        case "timeout":
          await delay(2_000);
          return HttpResponse.json({ data: {} });
        case "html":
          return new HttpResponse("<html>gateway</html>", { status: 200, headers: { "content-type": "text/html" } });
      }
    }
    return answer(op, json?.variables ?? {}, authorization, query);
  });

  const fake: FakeMonday = {
    handlers: [handler],
    requests,
    calls: () => requests.length,
    callsOf: (op) => requests.filter((r) => r.op === op).length,
    fault: (f) => void faults.push({ ...f }),
    get missing() {
      return state.missing;
    },
    get forbidden() {
      return state.forbidden;
    },
    get odd() {
      return state.odd;
    },
    set odd(v: boolean) {
      state.odd = v;
    },
    get itemCounts() {
      return state.itemCounts;
    },
    get badItems() {
      return state.badItems;
    },
    set badItems(v: number) {
      state.badItems = v;
    },
    get refuseUserFilter() {
      return state.refuseUserFilter;
    },
    set refuseUserFilter(v: boolean) {
      state.refuseUserFilter = v;
    },
    get extraColumns() {
      return EXTRA_COLUMNS;
    },
    set extraColumns(v: boolean) {
      EXTRA_COLUMNS = v;
    },
    get writes() {
      return wstate.writes;
    },
    set writes(v: boolean) {
      wstate.writes = v;
    },
    mutations: wstate.mutations,
    mutationCount: () => wstate.mutations.length,
    writeFault: (f) => void wstate.writeFaults.push(f),
    item: (id) => fullItem(id),
    comments: (itemId2) => (wstate.updates.get(itemId2) ?? []).map((u) => ({ ...u })),
    setCell(itemId2, columnId2, text, valueJson) {
      const o = wstate.overrides.get(itemId2) ?? { cells: {} };
      o.cells[columnId2] = { text, value: valueJson };
      wstate.overrides.set(itemId2, o);
    },
    renameItem(itemId2, name2) {
      const o = wstate.overrides.get(itemId2) ?? { cells: {} };
      o.name = name2;
      wstate.overrides.set(itemId2, o);
    },
    moveItem(itemId2, groupId2) {
      const o = wstate.overrides.get(itemId2) ?? { cells: {} };
      o.group = groupId2;
      wstate.overrides.set(itemId2, o);
    },
    addItem(o) {
      wstate.seq += 1;
      const id = `86${pad(wstate.seq, 6)}`;
      wstate.made.set(id, { id, name: o.name, state: "active", boardId: o.parentId ? SUBITEM_BOARD : o.boardId, groupId: o.groupId, parentId: o.parentId ?? null, cells: {}, createdAt: o.createdAt ?? nowIso(), creatorId: o.creatorId ?? "100001" });
      return id;
    },
    removeItem: (id) => void wstate.gone.add(id),
    rename: (id, n) => void names.set(id, n),
    setUser: (t, u) => void users.set(t, u),
    reset() {
      EXTRA_COLUMNS = false;
      wstate.writes = false;
      wstate.mutations.length = 0;
      wstate.writeFaults.length = 0;
      wstate.overrides.clear();
      wstate.made.clear();
      wstate.gone.clear();
      wstate.updates.clear();
      wstate.seq = 0;
      requests.length = 0;
      faults.length = 0;
      names.clear();
      state.missing.clear();
      state.forbidden.clear();
      state.refuseUserFilter = false;
      state.odd = false;
      state.badItems = 0;
      state.itemCounts.clear();
      users.clear();
      users.set(token, FAKE_USERS[0]);
      users.set(FAKE_MONDAY_TOKEN_OTHER_USER, FAKE_USERS[1]);
    },
  };
  return fake;
}

/** Default handlers: none (a test creates its own fake with `createFakeMonday()` and passes `fake.handlers` to `useMockServer`, so every test has its own call log and switches). */
export const handlers: RequestHandler[] = [];
