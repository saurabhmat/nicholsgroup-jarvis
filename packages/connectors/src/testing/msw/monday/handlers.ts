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
          for (const b of FAKE_BOARDS) {
            if (b.type !== "board" || state.missing.has(b.id)) continue;
            for (let i = 0; i < b.items; i++) if (itemId(b, i) === id) return [{ id, board: { id: b.id }, group: { id: i % 2 === 0 ? "topics" : "doing" }, parent_item: null }];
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
        return ok({ items: [{ id, updates: updates.slice(0, limit) }] });
      }
      default:
        return HttpResponse.json({ errors: [err("InvalidQuery", undefined, auth)] });
    }
  }

  function opOf(query: string): string {
    if (query.includes("next_items_page")) return "nextItems";
    if (query.includes("items_page(")) return "boards";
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
    const op = opOf(query);
    const authorization = request.headers.get("authorization");
    const apiVersion = request.headers.get("api-version");
    requests.push({ op, cache: request.cache, variables: json?.variables ?? {}, authorization, apiVersion, query });
    if (apiVersion !== "2026-10") return HttpResponse.json({ errors: [err("API_VERSION_REQUIRED", 400, authorization)] }, { status: 400 });
    if (!authorization || !users.has(authorization.trim())) return HttpResponse.json({ errors: [err("Unauthorized", 401, authorization)] }, { status: 401 });
    if (query.trimStart().startsWith("mutation")) return HttpResponse.json({ errors: [err("WriteNotAllowedInTests", 400, authorization)] }, { status: 400 });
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
    rename: (id, n) => void names.set(id, n),
    setUser: (t, u) => void users.set(t, u),
    reset() {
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
