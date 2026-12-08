// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
// T-381 A8: `runMondayEdit` with the REAL connector writer, guard and reads against the fake Monday server (MSW), and the in-memory twin of the database functions. Only the outside world is fake: what is sent
// to Monday is what the real writer sends. Synthetic data (rule 10).
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { monday, useMockServer } from "@nichols/connectors/testing/msw";
import { createMondayHarness, mondaySettings, type MondayHarness } from "@nichols/connectors/testing/monday";
import { runMondayEdit } from "./monday";
import { EMAIL, OWNER, req, world } from "./test-stubs/monday-world";

const fake = monday.createFakeMonday();
useMockServer(...fake.handlers);

const BOARD = "9000000001";
const ITEM = "81010000";
let h: MondayHarness;
let conn: Awaited<ReturnType<MondayHarness["seed"]>>;

async function setup() {
  fake.reset();
  fake.writes = true;
  h = createMondayHarness({ fake, lanes: { PKG: mondaySettings({ boards: [BOARD, "9000000002"] }) } });
  conn = await h.seed();
}
function realWorld(over: Parameters<typeof world>[0] = {}) {
  const w = world(over);
  Object.assign(w.deps, {
    findConnection: async () => conn,
    reads: h.reads,
    writeGuard: h.writeGuard,
    loadWriteConnection: async () => conn,
    writer: { executeWrite: (l: never, c: never, a: never) => h.writer.executeWrite(l, c, a), verifyWrite: (l: never, c: never, a: never, id: string) => h.writer.verifyWrite(l, c, a, id) },
  });
  return w;
}
beforeEach(() => setup());

const updateIntent = (n: number, over: Record<string, unknown> = {}) => ({ kind: "update", boardId: BOARD, clientRequestId: req(n), itemId: ITEM, values: { notes: "CANARY-real-writer new note" }, before: { notes: "note 0" }, ...over });

describe("runMondayEdit over the real writer", () => {
  it("an update: the real writer sends ONE change_multiple_column_values and the item holds the new text", async () => {
    const w = realWorld();
    const r = await runMondayEdit(w.deps, w.input(updateIntent(1)));
    expect(r).toMatchObject({ status: "saved", reason: null });
    expect(fake.mutations.map((m) => m.op)).toEqual(["change_multiple_column_values"]);
    expect(fake.item(ITEM)!.cells.notes!.text).toBe("CANARY-real-writer new note");
    expect(JSON.stringify(w.audits)).not.toContain("CANARY-real-writer");
    expect([...w.rows.values()][0]).toMatchObject({ status: "verified", approved_by: OWNER, proposer_user_id: OWNER });
  });

  it("a comment: ONE create_update with the footer built from the sign-in address, read back", async () => {
    const w = realWorld();
    const text = "CANARY-real-comment hello";
    const r = await runMondayEdit(w.deps, w.input({ kind: "comment", boardId: BOARD, clientRequestId: req(2), itemId: ITEM, text, textSha256: createHash("sha256").update(text).digest("hex") }));
    expect(r).toMatchObject({ status: "saved" });
    expect(fake.mutations.map((m) => m.op)).toEqual(["create_update"]);
    expect(String(fake.mutations[0]!.variables.body)).toContain(`Posted by ${EMAIL} via Nichols Executive Portal`);
    expect(fake.comments(ITEM)).toHaveLength(1);
  });

  it("a double click (two overlapping requests with the same request id): ONE action and ONE mutation on the server", async () => {
    const w = realWorld();
    const [a, b] = await Promise.all([runMondayEdit(w.deps, w.input(updateIntent(3))), runMondayEdit(w.deps, w.input(updateIntent(3)))]);
    expect(w.rows.size).toBe(1);
    expect(fake.mutations).toHaveLength(1);
    expect([a.status, b.status]).toContain("saved");
  });

  it("B1: the same request id again after the save answers saved with the same action id, and sends nothing", async () => {
    const w = realWorld();
    const a = await runMondayEdit(w.deps, w.input(updateIntent(4)));
    const b = await runMondayEdit(w.deps, w.input(updateIntent(4)));
    expect(a.status).toBe("saved");
    expect(b).toMatchObject({ status: "saved", actionId: a.actionId });
    expect(fake.mutations).toHaveLength(1);
  });

  it("drift: an item that changed after it was opened is changed_in_monday and nothing is proposed or sent", async () => {
    const w = realWorld();
    fake.setCell(ITEM, "notes", "someone else wrote this", JSON.stringify("someone else wrote this"));
    const r = await runMondayEdit(w.deps, w.input(updateIntent(5)));
    expect(r).toMatchObject({ status: "changed_in_monday" });
    expect(w.rows.size).toBe(0);
    expect(fake.mutations).toHaveLength(0);
  });

  it("an item of another board than the declared one is refused before anything is proposed", async () => {
    const w = realWorld();
    const r = await runMondayEdit(w.deps, w.input(updateIntent(6, { itemId: "81020000" })));
    expect(r).toMatchObject({ status: "not_saved", reason: "item_not_on_board" });
    expect(w.rows.size).toBe(0);
    expect(fake.mutations).toHaveLength(0);
  });

  it("a lost answer: the real writer looks the change up and never sends again; the result is saved and there is one mutation", async () => {
    const w = realWorld();
    fake.writeFault({ kind: "lost_500" });
    const r = await runMondayEdit(w.deps, w.input(updateIntent(7)));
    expect(r.status).toBe("saved");
    expect(fake.mutations).toHaveLength(1);
  });

  it("clearing a text cell sends the empty string and the read-back accepts the empty cell as the proof", async () => {
    const w = realWorld();
    const r = await runMondayEdit(w.deps, w.input(updateIntent(8, { values: { notes: null }, before: { notes: "note 0" } })));
    expect(r.status).toBe("saved");
    expect(fake.item(ITEM)!.cells.notes!.text ?? "").toBe("");
  });
  it("B7: archive of an item whose Status is empty (the person saw it empty) is saved with one change_simple_column_value; a status that appeared since is changed_in_monday with no mutation", async () => {
    fake.setCell(ITEM, "status", "", null);
    const w = realWorld();
    const r = await runMondayEdit(w.deps, w.input({ kind: "archive", boardId: BOARD, clientRequestId: req(9), itemId: ITEM, columnId: "status", beforeLabelIndex: null }));
    expect(r).toMatchObject({ status: "saved" });
    expect(fake.mutations.map((m) => m.op)).toEqual(["change_simple_column_value"]);
    await setup();
    const w2 = realWorld();
    const r2 = await runMondayEdit(w2.deps, w2.input({ kind: "archive", boardId: BOARD, clientRequestId: req(10), itemId: ITEM, columnId: "status", beforeLabelIndex: null }));
    expect(r2).toMatchObject({ status: "changed_in_monday" });
    expect(fake.mutations).toHaveLength(0);
  });
});
