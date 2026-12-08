// T-382 end to end, everything real except the outside world: the real route handler (guards, body schema, limiter), the real `runMondayEdit` (propose, approve exact payload, execute once, verify, audit), the real
// Monday writer, the real read side and write guard, over the FAKE Monday server (MSW) and the in-memory twin of the database's act.* functions. What the fake server receives is what the real writer sends.
// Synthetic data (rule 10). The steps a human takes in a browser are covered by components/tasks/tasks-edit-ui.test.tsx; this file proves what Monday would see.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
import { beforeEach, describe, expect, it } from "vitest";
import { monday, useMockServer as mockServer } from "@nichols/connectors/testing/msw";
import { createMondayHarness, mondaySettings, type MondayHarness } from "@nichols/connectors/testing/monday";
import { EMAIL, OWNER, req, runMondayEdit, world } from "@nichols/approvals/testing";
import { normalizeBoard, normalizeColumns } from "@nichols/connectors/monday-pure";
import { createHash } from "node:crypto";
import { createTasksRoutes } from "@/lib/tasks-api";
import { archiveIntent, cellEditItem, commentIntent, createItemIntent, createSubitemIntent, moveEditItem, renameEditItem, type CellInput } from "@/lib/tasks-edit";

const fake = monday.createFakeMonday();
mockServer(...fake.handlers);

const BOARD = "9000000001";
const ITEM = "81010000";
let h: MondayHarness;
let conn: Awaited<ReturnType<MondayHarness["seed"]>>;
beforeEach(async () => {
  fake.reset();
  fake.writes = true;
  fake.extraColumns = true;
  h = createMondayHarness({ fake, lanes: { PKG: mondaySettings({ boards: [BOARD, "9000000002"] }) } });
  conn = await h.seed();
});

function realWorld(over: Parameters<typeof world>[0] = {}) {
  const w = world(over);
  Object.assign(w.deps, {
    findConnection: async () => conn,
    reads: h.reads,
    writeGuard: h.writeGuard,
    loadWriteConnection: async () => conn,
    writer: h.writer,
  });
  return w;
}

/** The route handler of company PKG for the owner, wired to the twin of the database and the real approvals step. */
const invalidated: string[] = [];
function route(w: ReturnType<typeof realWorld>) {
  const twin = w.rpcFor(OWNER);
  const client = {
    schema: () => ({
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === "allowed_lanes") return { data: ["PKG"], error: null };
        return twin(fn, args);
      },
    }),
  };
  return createTasksRoutes({
    guards: async () => ({ requireLane: async (l: string) => ({ client, session: { userId: OWNER, email: EMAIL }, laneId: l }) as never }),
    service: { snapshot: async () => ({ status: 404, reason: "not_enabled" }), updates: async () => ({ status: 404, reason: "not_enabled" }), invalidateAnswers: (l: string) => void invalidated.push(l) } as never,
    gate: async () => ({ limited: false, newsShown: true, visible: () => true }),
    limiter: { take: () => 0 },
    runEdit: (input) => runMondayEdit(w.deps, input),
    editLimiter: { take: () => 0 },
  });
}
const post = (intents: unknown[]) =>
  new Request("http://localhost:3000/api/lanes/PKG/tasks/edit", { method: "POST", headers: { "sec-fetch-site": "same-origin", origin: "http://localhost:3000", "content-type": "application/json" }, body: JSON.stringify({ intents }) });
const update = (n: number, over: Record<string, unknown> = {}) => ({ kind: "update", boardId: BOARD, clientRequestId: req(n), itemId: ITEM, values: { notes: "CANARY-e2e new note" }, before: { notes: "note 0" }, ...over });

describe("a cell edit from the page, end to end", () => {
  it("is saved with exactly ONE mutation in Monday, one approved-and-verified action as the signed-in owner, and nothing of the text in the audit", async () => {
    const w = realWorld();
    const res = await route(w).edit(post([update(1)]), "PKG");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: { status: string; actionId: string | null; reason: string | null }[] };
    expect(body.results).toEqual([{ status: "saved", actionId: expect.any(String), reason: null }]);
    expect(fake.mutations.map((m) => m.op)).toEqual(["change_multiple_column_values"]);
    expect(fake.item(ITEM)!.cells.notes!.text).toBe("CANARY-e2e new note");
    expect([...w.rows.values()]).toHaveLength(1);
    expect([...w.rows.values()][0]).toMatchObject({ status: "verified", approved_by: OWNER, proposer_user_id: OWNER });
    expect(JSON.stringify(w.audits)).not.toContain("CANARY-e2e");
    expect(JSON.stringify(body)).not.toContain("CANARY-e2e");
  });

  it("the same request sent twice (a lost answer, a double click) is still ONE mutation", async () => {
    const w = realWorld();
    const r = route(w);
    const [a, b] = await Promise.all([r.edit(post([update(2)]), "PKG"), r.edit(post([update(2)]), "PKG")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(fake.mutations).toHaveLength(1);
    expect(w.rows.size).toBe(1);
  });

  it("an item someone else changed meanwhile is 'changed in Monday': nothing proposed, nothing sent", async () => {
    const w = realWorld();
    fake.setCell(ITEM, "notes", "someone else wrote this", JSON.stringify("someone else wrote this"));
    const body = (await (await route(w).edit(post([update(3)]), "PKG")).json()) as { results: { status: string }[] };
    expect(body.results[0]?.status).toBe("changed_in_monday");
    expect(w.rows.size).toBe(0);
    expect(fake.mutations).toHaveLength(0);
  });
});

describe("a company where changes to Monday are switched off", () => {
  it("is refused with ZERO mutations and no action row, however the request is made", async () => {
    const w = realWorld({ facts: { approvalsLive: false } });
    const res = await route(w).edit(post([update(4)]), "PKG");
    const body = (await res.json()) as { results: { status: string; reason: string | null }[] };
    expect(body.results[0]).toMatchObject({ status: "not_saved", reason: "not_live" });
    expect(fake.mutations).toHaveLength(0);
    expect(w.rows.size).toBe(0);
  });
  it("a company whose policy does not list monday, and a person who is not an owner, are refused the same way", async () => {
    const policy = realWorld({ facts: { writeActionsAllowed: [] } });
    expect(((await (await route(policy).edit(post([update(5)]), "PKG")).json()) as { results: { status: string }[] }).results[0]?.status).toBe("not_saved");
    const notOwner = realWorld({ role: false });
    expect(((await (await route(notOwner).edit(post([update(6)]), "PKG")).json()) as { results: { status: string }[] }).results[0]?.status).toBe("not_saved");
    expect(fake.mutations).toHaveLength(0);
  });
});

describe("an archive of several tasks", () => {
  it("one action and one mutation per task, in order; a task that moved away is refused alone", async () => {
    const w = realWorld();
    const a = (n: number, item: string) => ({ kind: "archive", boardId: BOARD, clientRequestId: req(n), itemId: item, columnId: "status", beforeLabelIndex: null });
    fake.setCell(ITEM, "status", "", null);
    const body = (await (await route(w).edit(post([a(10, ITEM), a(11, "81020000")]), "PKG")).json()) as { results: { status: string; reason: string | null }[] };
    expect(body.results.map((r) => r.status)).toEqual(["saved", "not_saved"]);
    expect(body.results[1]?.reason).toBe("item_not_on_board");
    expect(fake.mutations.map((m) => m.op)).toEqual(["change_simple_column_value"]);
  });
});


// ---------------------------------------------------------------- C10: one case per kind of edit, built with the PAGE's own functions from the board the fake server itself answered
describe("every kind of edit the page can make, from the fake server's own answer", () => {
  type Page = { board: ReturnType<typeof normalizeBoard>; users: { id: string; name: string }[] };
  async function page(): Promise<Page> {
    const got = await h.reads.boards("PKG" as never, conn, [BOARD]);
    const raw = got.boards.get(BOARD);
    if (!raw) throw new Error("board");
    const subitemColumns = normalizeColumns(await h.reads.subitemColumns("PKG" as never, conn, "9000000099"));
    const users = await h.reads.users("PKG" as never, conn);
    return { board: normalizeBoard(raw, { company: "Alpha Co", slug: null, archiveLabels: ["Archive"], skippedGroupTitles: [], noDueDates: false, subitemColumns }), users };
  }
  const send = async (w: ReturnType<typeof realWorld>, intent: unknown) => ((await (await route(w).edit(post([intent]), "PKG")).json()) as { results: { status: string; reason: string | null }[] }).results[0];

  const CELLS: [string, string, CellInput, string][] = [
    ["text", "notes", "a new note", "a new note"],
    ["long text", "details", "line one\nline two", "line one\nline two"],
    ["numbers", "amount", "1000.50", "1000.5"],
    ["status", "status", "Done", "Done"],
    ["status cleared", "status", null, ""],
    ["people", "person", ["2"], "Test User Two"],
    ["people cleared", "person", [], ""],
    ["date", "date", "2026-12-09", "2026-12-09"],
    ["date cleared", "date", null, ""],
    ["timeline", "span", { from: "2026-12-02", to: "2026-12-06" }, "2026-12-02 - 2026-12-06"],
    ["timeline cleared", "span", null, ""],
    ["link", "ref", { url: "https://example.test/b", text: "B" }, "B - https://example.test/b"],
    ["link without a label", "ref", { url: "https://example.test/c", text: "" }, "https://example.test/c"],
    ["link cleared", "ref", null, ""],
    ["checkbox off", "flag", false, ""],
    ["email", "mail", "b@example.test", "b@example.test"],
    ["phone", "tel", { phone: "+1 555 010 0001", country: "US" }, "+1 555 010 0001"],
  ];
  it.each(CELLS)("%s: saved with exactly one mutation, and Monday holds the value", async (_name, colId, input, shown) => {
    const w = realWorld();
    const { board, users } = await page();
    const item = board.items.find((i) => i.id === ITEM);
    const col = board.columns.find((c) => c.id === colId);
    if (!item || !col) throw new Error("fixture");
    const chosen: CellInput = colId === "person" && Array.isArray(input) && input.length > 0 ? [users[1]?.id ?? "0"] : input;
    const edit = cellEditItem({ board, item }, col, chosen, users);
    expect(edit, "the page builds an intent").not.toBeNull();
    const r = await send(w, edit?.intent);
    expect(r).toMatchObject({ status: "saved", reason: null });
    expect(fake.mutations).toHaveLength(1);
    const cell = fake.item(ITEM)?.cells[colId];
    if (colId === "person") expect(cell?.text ?? "").toBe(shown === "" ? "" : (users[1]?.name ?? "?"));
    else expect(cell?.text ?? "").toBe(shown);
  });

  it("a rename, a move, a new task, a new subitem, an archive and a comment: each saved with exactly one mutation", async () => {
    const { board } = await page();
    const item = board.items.find((i) => i.id === ITEM);
    if (!item) throw new Error("fixture");
    const run = async (n: number, make: () => unknown, ops: string[]) => {
      fake.mutations.length = 0;
      const w = realWorld();
      expect(await send(w, make()), `case ${String(n)}`).toMatchObject({ status: "saved" });
      expect(fake.mutations.map((m) => m.op)).toEqual(ops);
    };
    await run(1, () => renameEditItem({ board, item }, "Renamed task")?.intent, ["change_multiple_column_values"]);
    expect(fake.item(ITEM)?.name).toBe("Renamed task");
    await run(2, () => moveEditItem({ board, item }, "doing")?.intent, ["move_item_to_group"]);
    await run(3, () => createItemIntent(BOARD, "topics", "A new task", req(31)), ["create_item"]);
    await run(4, () => createSubitemIntent(BOARD, ITEM, "A new subitem", req(41)), ["create_subitem"]);
    const archiveItem = board.items.find((i) => i.id === "81010002") ?? item;
    await run(5, () => archiveIntent({ board, item: archiveItem }, req(51)), ["change_simple_column_value"]);
    const text = "a comment";
    await run(6, () => commentIntent({ board, item }, text, createHash("sha256").update(text).digest("hex"), req(61)), ["create_update"]);
  });

  it("the cache of the company's answers is dropped after a saved edit and after an unknown one, and not after a refusal", async () => {
    invalidated.length = 0;
    const { board } = await page();
    const item = board.items.find((i) => i.id === ITEM);
    if (!item) throw new Error("fixture");
    const ok = realWorld();
    await send(ok, renameEditItem({ board, item }, "One")?.intent);
    expect(invalidated).toEqual(["PKG"]);
    invalidated.length = 0;
    const off = realWorld({ facts: { approvalsLive: false } });
    await send(off, renameEditItem({ board, item }, "Two")?.intent);
    expect(invalidated).toEqual([]);
  });
});
