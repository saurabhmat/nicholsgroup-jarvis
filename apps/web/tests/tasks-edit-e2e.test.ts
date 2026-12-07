// T-382 end to end, everything real except the outside world: the real route handler (guards, body schema, limiter), the real `runMondayEdit` (propose, approve exact payload, execute once, verify, audit), the real
// Monday writer, the real read side and write guard, over the FAKE Monday server (MSW) and the in-memory twin of the database's act.* functions. What the fake server receives is what the real writer sends.
// Synthetic data (rule 10). The steps a human takes in a browser are covered by components/tasks/tasks-edit-ui.test.tsx; this file proves what Monday would see.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
import { beforeEach, describe, expect, it } from "vitest";
import { monday, useMockServer as mockServer } from "@nichols/connectors/testing/msw";
import { createMondayHarness, mondaySettings, type MondayHarness } from "@nichols/connectors/testing/monday";
import { EMAIL, OWNER, editRunner, req, world } from "@nichols/approvals/testing/monday-world";
import { createTasksRoutes } from "@/lib/tasks-api";

const fake = monday.createFakeMonday();
mockServer(...fake.handlers);

const BOARD = "9000000001";
const ITEM = "81010000";
let h: MondayHarness;
let conn: Awaited<ReturnType<MondayHarness["seed"]>>;
beforeEach(async () => {
  fake.reset();
  fake.writes = true;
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
    service: {} as never,
    gate: async () => ({ limited: false, newsShown: true, visible: () => true }),
    limiter: { take: () => 0 },
    runEdit: editRunner(w.deps),
    editLimiter: { take: () => 0 },
  });
}
const post = (intents: unknown[]) =>
  new Request("http://localhost:3000/api/lanes/PKG/tasks/edit", { method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ intents }) });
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
