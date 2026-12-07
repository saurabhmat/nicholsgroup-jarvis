// The Monday reads over the fake server (T-378): every read and its strict projection (no email, no photo, no HTML body), paging, batches, the complexity split, boards that are missing or forbidden,
// the users fallback, and the call count of each operation.
import { beforeEach, describe, expect, it } from "vitest";
import { ConnectorError } from "../contract/errors";
import { createFakeMonday, FAKE_MONDAY_TOKEN, FAKE_WORKSPACE } from "../testing/msw/monday/handlers";
import { useMockServer } from "../testing/msw";
import { createMondayHarness, type MondayHarness } from "../testing/monday-harness";

const fake = createFakeMonday();
useMockServer(...fake.handlers);
let h: MondayHarness;
beforeEach(() => {
  fake.reset();
  h = createMondayHarness({ fake });
});
const failure = async (p: Promise<unknown>): Promise<ConnectorError> => p.then(() => { throw new Error("expected a failure"); }, (e: unknown) => e as ConnectorError);

describe("monday.me / monday.users", () => {
  it("me: the token's user and the account slug", async () => {
    const conn = await h.seed();
    expect(await h.reads.me("PKG", conn)).toEqual({ userId: "100001", userName: "Test User One", accountId: "5000001", slug: "example-co" });
    expect(fake.requests[0]?.query).not.toMatch(/email|photo|enabled|is_guest/);
  });
  it("users: id and name only, active users, sorted, paged with an explicit limit", async () => {
    const conn = await h.seed();
    const users = await h.reads.users("PKG", conn);
    expect(users).toEqual([{ id: "100001", name: "Test User One" }, { id: "100002", name: "Test User Two" }]);
    expect(fake.requests[0]?.variables).toEqual({ limit: 500, page: 1 });
    expect(fake.requests[0]?.query).toContain("status: [ACTIVE]");
    expect(JSON.stringify(users)).not.toMatch(/email|photo/);
  });
  it("users: a refused filter falls back to the plain form once", async () => {
    const conn = await h.seed();
    fake.refuseUserFilter = true;
    expect(await h.reads.users("PKG", conn)).toHaveLength(2);
    expect(fake.callsOf("users")).toBe(2);
  });
});

describe("the Monday reference (V-1, V-2)", () => {
  it("users: the filtered query is the documented list form; the old spelling is refused by the fake as a malformed query", async () => {
    const conn = await h.seed();
    await h.reads.users("PKG", conn);
    expect(fake.requests[0]?.query).toMatch(/status: \[ACTIVE\]/);
    const post = async (query: string, variables: Record<string, unknown>) =>
      (await (await fetch("https://api.monday.com/v2", { method: "POST", headers: { authorization: FAKE_MONDAY_TOKEN, "api-version": "2026-10", "content-type": "application/json" }, body: JSON.stringify({ query, variables }) })).json()) as { data?: unknown; errors?: unknown[] };
    const old = await post("query ($limit: Int!, $page: Int!) { users(limit: $limit, page: $page, status: active) { id name } }", { limit: 10, page: 1 });
    expect(old.errors).toHaveLength(1);
    const list = await post("query ($limit: Int!, $page: Int!) { users(limit: $limit, page: $page, status: [ACTIVE]) { id name } }", { limit: 10, page: 1 });
    expect(list.errors).toBeUndefined();
  });
  it("item places: `limit` is sent (the number of ids), so more than 25 ids come back; without it Monday would give 25", async () => {
    const conn = await h.seed();
    const ids: string[] = [];
    for (const b of ["9000000006"]) for (let i = 0; i < 40; i++) ids.push(`81${b.slice(-2)}${String(i).padStart(4, "0")}`);
    const places = await h.reads.itemPlaces("PKG", conn, ids);
    expect(fake.requests[0]?.query).toContain("limit: $limit");
    expect(fake.requests[0]?.variables).toMatchObject({ limit: 40 });
    expect(places).toHaveLength(40);
  });
  it("the fake gives 25 items when `items(ids)` is sent without a limit (Monday's default)", async () => {
    await h.seed();
    const ids = Array.from({ length: 40 }, (_, i) => `8106${String(i).padStart(4, "0")}`);
    const res = await fetch("https://api.monday.com/v2", { method: "POST", headers: { authorization: FAKE_MONDAY_TOKEN, "api-version": "2026-10", "content-type": "application/json" }, body: JSON.stringify({ query: "query ($ids: [ID!]) { items(ids: $ids) { id board { id } group { id } parent_item { id } } }", variables: { ids } }) });
    expect(((await res.json()) as { data: { items: unknown[] } }).data.items).toHaveLength(25);
  });
});

describe("monday.discover and monday.board_names", () => {
  it("scans the folders and active boards of the workspaces, with the paging fields", async () => {
    const conn = await h.seed();
    const scan = await h.reads.discover("PKG", conn, [FAKE_WORKSPACE]);
    expect(scan.folders.map((f) => f.name)).toEqual(["Alpha Co Projects", "Beta Folder", "Sub Folder"]);
    expect(scan.folders[2]?.parent).toBe("9100000001");
    expect(scan.boards.map((b) => b.id)).toContain("9000000004");
    expect(scan.boards.find((b) => b.id === "9000000004")).toMatchObject({ type: "board", folderId: "9100000003" });
    expect(scan.boards.map((b) => b.id)).not.toContain("9000000010");
    expect(fake.calls()).toBe(2);
  });
  it("no workspace: no request", async () => {
    const conn = await h.seed();
    expect(await h.reads.discover("PKG", conn, [])).toEqual({ folders: [], boards: [] });
    expect(fake.calls()).toBe(0);
  });
  it("board names by id: live names, a board that is gone is not returned", async () => {
    const conn = await h.seed();
    fake.rename("9000000001", "Renamed");
    fake.missing.add("9000000002");
    expect(await h.reads.boardNames("PKG", conn, ["9000000001", "9000000002", "9000000010"])).toEqual([{ id: "9000000001", name: "Renamed" }, { id: "9000000010", name: "Elsewhere" }]);
  });
  it("refuses an id that is not a digit string, before any request", async () => {
    const conn = await h.seed();
    expect((await failure(h.reads.boardNames("PKG", conn, ["0123"]))).info.kind).toBe("invalid_input");
    expect((await failure(h.reads.boards("PKG", conn, ["1; drop"]))).info.kind).toBe("invalid_input");
    expect(fake.calls()).toBe(0);
  });
});

describe("monday.boards", () => {
  it("one board: columns, groups, items with subitems, projected (no board field, no unknown column values)", async () => {
    const conn = await h.seed();
    const r = await h.reads.boards("PKG", conn, ["9000000001"]);
    const b = r.boards.get("9000000001");
    expect(b?.name).toBe("Website Refresh");
    expect(b?.columns.map((c) => c.id)).toEqual(["name", "subitems", "status", "priority", "person", "date", "notes"]);
    expect(b?.groups.map((g) => g.title)).toEqual(["Backlog", "Doing", "Project Summary"]);
    expect(b?.items).toHaveLength(4);
    expect(b?.items[0]?.subitems).toHaveLength(2);
    expect(b?.items[0]?.values.status).toEqual({ text: "Working on it", value: { index: 0 } });
    expect(r.complexity).toEqual({ before: 4_000_000, after: 3_990_000, resetInSeconds: 30 });
    expect(fake.requests[0]?.query).not.toMatch(/\bbody\b|email|photo/);
  });
  it("five boards go in one query; six boards in two", async () => {
    const conn = await h.seed();
    await h.reads.boards("PKG", conn, ["9000000001", "9000000002", "9000000003", "9000000004", "9000000005"]);
    expect(fake.callsOf("boards")).toBe(1);
    fake.requests.length = 0;
    await h.reads.boards("PKG", conn, ["9000000001", "9000000002", "9000000003", "9000000004", "9000000005", "9000000007"]);
    expect(fake.callsOf("boards")).toBe(2);
  });
  it("a board over one page is followed page by page (230 items = 1 + 2 calls)", async () => {
    const conn = await h.seed();
    const r = await h.reads.boards("PKG", conn, ["9000000006"]);
    expect(r.boards.get("9000000006")?.items).toHaveLength(230);
    expect(fake.callsOf("boards")).toBe(1);
    expect(fake.callsOf("nextItems")).toBe(2);
    expect(r.truncated.size).toBe(0);
  });
  it("a batch that Monday refuses as too large is retried once as single-board queries", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "too_big_200", repeat: 1 });
    const r = await h.reads.boards("PKG", conn, ["9000000001", "9000000002"]);
    expect([...r.boards.keys()].sort()).toEqual(["9000000001", "9000000002"]);
    expect(fake.callsOf("boards")).toBe(3); // the refused batch and two singles
  });
  it("a single board that is too large is an error, not a loop", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "complexity_budget_200", retryIn: 30 });
    const e = await failure(h.reads.boards("PKG", conn, ["9000000001"]));
    expect(e.info.kind).toBe("rate_limited");
    expect(fake.calls()).toBe(1);
  });
  it("a board that is missing is reported not_found; one the token's user cannot read, forbidden; the others load", async () => {
    const conn = await h.seed();
    fake.missing.add("9000000002");
    fake.forbidden.add("9000000007");
    const r = await h.reads.boards("PKG", conn, ["9000000001", "9000000002", "9000000007"]);
    expect([...r.boards.keys()]).toEqual(["9000000001"]);
    expect(r.problems.get("9000000002")).toBe("not_found");
    expect(r.problems.get("9000000007")).toBe("forbidden");
    expect(h.reconnects).toHaveLength(0);
  });
  it("one board that is forbidden alone is forbidden (one call, no loop)", async () => {
    const conn = await h.seed();
    fake.forbidden.add("9000000001");
    const r = await h.reads.boards("PKG", conn, ["9000000001"]);
    expect(r.problems.get("9000000001")).toBe("forbidden");
    expect(fake.calls()).toBe(1);
  });
  it("a board the account has, not named in a request, is never returned", async () => {
    const conn = await h.seed();
    const r = await h.reads.boards("PKG", conn, ["9000000001"]);
    expect([...r.boards.keys()]).toEqual(["9000000001"]);
  });
});

describe("subitem columns, item places, updates", () => {
  it("columns of the subitems board, without the name column", async () => {
    const conn = await h.seed();
    expect((await h.reads.subitemColumns("PKG", conn, "9000000099")).map((c) => c.id)).toEqual(["status", "person"]);
  });
  it("item places: board, group and parent of an item and of a subitem", async () => {
    const conn = await h.seed();
    const places = await h.reads.itemPlaces("PKG", conn, ["81010000", "82010000", "5"]);
    expect(places).toEqual([
      { itemId: "81010000", boardId: "9000000001", groupId: "topics", parentItemId: null, parentBoardId: null },
      { itemId: "82010000", boardId: "9000000099", groupId: "topics", parentItemId: "81010000", parentBoardId: "9000000001" },
    ]);
  });
  it("updates: plain text only (text_body), HTML body never requested", async () => {
    const conn = await h.seed();
    const u = await h.reads.updates("PKG", conn, "81010000");
    expect(u.map((x) => x.text)).toEqual(["First comment <b>not html</b>", "Second comment"]);
    expect(u[0]).toMatchObject({ id: "7000001", creator: { id: "100001", name: "Test User One" } });
    expect(fake.requests[0]?.query).toContain("text_body");
    expect(fake.requests[0]?.query).not.toMatch(/\bbody\b/);
    expect(fake.requests[0]?.variables).toMatchObject({ limit: 30 });
  });
});

describe("failures pass through with their kind", () => {
  it("a 401 on a read ends the connection's use and is not retried", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "http", status: 401 });
    expect((await failure(h.reads.users("PKG", conn))).info.kind).toBe("reconnect_required");
    expect(fake.calls()).toBe(1);
  });
  it("an error that is not about a board, inside a 200, fails the read (a denied one needs a new token)", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "daily_200" });
    expect((await failure(h.reads.discover("PKG", conn, [FAKE_WORKSPACE]))).info).toMatchObject({ kind: "rate_limited", provider_error_code: "DAILY_LIMIT_EXCEEDED" });
  });
});

describe("incomplete answers (S-M2, C-M1, C-M4)", () => {
  it("every request is sent with cache: no-store", async () => {
    const conn = await h.seed();
    const real = globalThis.fetch;
    const seen: (string | undefined)[] = [];
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => (seen.push((init as { cache?: string } | undefined)?.cache), real(input, init))) as typeof fetch;
    try {
      await h.reads.boards("PKG", conn, ["9000000001"]);
    } finally {
      globalThis.fetch = real;
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((c) => c === "no-store")).toBe(true);
  });
  it("an expired cursor midway marks the board truncated and keeps the items read so far", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "http", status: 500, repeat: 0 });
    fake.reset();
    fake.fault({ kind: "cursor_expired" });
    const r = await h.reads.boards("PKG", conn, ["9000000006"]);
    expect(r.truncated.has("9000000006")).toBe(true);
    expect(r.boards.get("9000000006")?.items).toHaveLength(100);
  });
  it("an item that fails the strict shape is dropped and counted; the rest of the batch is read", async () => {
    const conn = await h.seed();
    fake.badItems = 2;
    const r = await h.reads.boards("PKG", conn, ["9000000001", "9000000006"]);
    expect(r.boards.get("9000000001")?.items).toHaveLength(2);
    expect(r.dropped.get("9000000001")).toBe(2);
    expect(r.boards.get("9000000006")?.items).toHaveLength(228);
    expect(r.dropped.get("9000000006")).toBe(2);
  });
  it("odd but legal data (no group, null text, a column without settings, a null or system creator) is read", async () => {
    const conn = await h.seed();
    fake.odd = true;
    const r = await h.reads.boards("PKG", conn, ["9000000002"]);
    const board = r.boards.get("9000000002");
    expect(board?.items).toHaveLength(4);
    expect(board?.items[1]?.groupId).toBe("");
    expect(board?.items[1]?.values.notes?.text).toBeNull();
    expect(board?.columns.find((c) => c.id === "notes")?.settings).toBeNull();
    const updates = await h.reads.updates("PKG", conn, "810101");
    expect(updates.map((u) => u.creator?.id ?? null)).toEqual(["100001", "100002", "-4", null]);
    expect(updates[3]?.text).toBe("");
  });
  it("the 50-page cap: the board is cut at 50 pages and marked truncated", async () => {
    const conn = await h.seed();
    fake.itemCounts.set("9000000002", 5300);
    const r = await h.reads.boards("PKG", conn, ["9000000002"]);
    expect(r.truncated.has("9000000002")).toBe(true);
    expect(r.boards.get("9000000002")?.items).toHaveLength(5000);
    expect(fake.callsOf("nextItems")).toBe(49);
  });
  it("a board that comes back without items next to an error is asked for again alone and then read", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "board_no_page" });
    const r = await h.reads.boards("PKG", conn, ["9000000001", "9000000002"]);
    expect([...r.boards.keys()].sort()).toEqual(["9000000001", "9000000002"]);
    expect(r.boards.get("9000000001")?.items.length).toBeGreaterThan(0);
    expect(r.problems.size).toBe(0);
  });
  it("a board that stays without items is a problem of that board, never an empty board", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "board_no_page", repeat: 2 });
    const r = await h.reads.boards("PKG", conn, ["9000000001"]);
    expect(r.boards.has("9000000001")).toBe(false);
    expect(r.problems.get("9000000001")).toBe("unreadable");
  });
  it("one board that is too large for a query of its own is a problem of that board, not of the dashboard", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "too_big_200", single: true, repeat: 1 });
    const r = await h.reads.boards("PKG", conn, ["9000000001"]);
    expect(r.problems.get("9000000001")).toBe("unreadable");
  });
});
