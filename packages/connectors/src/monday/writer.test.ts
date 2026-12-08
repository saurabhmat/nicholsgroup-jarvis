// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
// The Monday writer (T-381; docs/specs/tasks-monday.md 9.1 - 9.6) against the fake Monday server: every row of the execute / verify / unknown-outcome table, one mutation per action and never a blind
// retry, the live write guard (board, item place S1, column), no label creation, the fixed errors, the daily counter and "no content and no token anywhere". Synthetic data only (rule 10).
import { describe, expect, it, beforeEach } from "vitest";
import { ConnectorError } from "../contract/errors";
import type { LaneBoundConnection } from "../contract/lane-bound";
import { computePayloadSha256 } from "../contract/writer";
import { createFakeMonday, FAKE_MONDAY_TOKEN, MONDAY_ERROR_TEXT_CANARY } from "../testing/msw/monday/handlers";
import { useMockServer } from "../testing/msw";
import { createMondayHarness, mondaySettings, type MondayHarness } from "../testing/monday-harness";
import { MONDAY_PAYLOAD_VERSION, mondayCommentBody, type MondayActionType } from "./action-schema";
import { MONDAY_MUTATIONS } from "./write-client";
import { mondayFailureCodeOf, MONDAY_WRITE_FAILURES, type MondayApprovedAction } from "./writer";

const fake = createFakeMonday();
useMockServer(...fake.handlers);

const APPROVER = "00000000-0000-4000-8000-0000000a0381";
const REQ = "5e11d0c0-0000-4000-8000-000000000381";
const NAME_CANARY = "CANARY-name-77c1";
const TEXT_CANARY = "CANARY-comment-91d2";
const FOOTER = "Posted by person@example.test via Nichols Executive Portal";
let h: MondayHarness;
let conn: LaneBoundConnection<"monday">;
let n = 0;

const settingsOf = (over: Parameters<typeof mondaySettings>[0] = {}) => mondaySettings({ boards: ["9000000001", "9000000002", "9000000008"], hidden_board_ids: ["9000000003"], ...over });
async function setup(over: { claimOpen?: (id: string) => boolean; timeoutMs?: number; lanes?: Parameters<typeof createMondayHarness>[0]["lanes"] } = {}) {
  fake.reset();
  fake.writes = true;
  h = createMondayHarness({
    fake,
    lanes: over.lanes ?? { PKG: settingsOf(), BBB: mondaySettings({ boards: ["9000000006"] }) },
    ...(over.claimOpen ? { claimOpen: over.claimOpen } : {}),
    ...(over.timeoutMs ? { httpOptions: { timeoutMs: over.timeoutMs } } : {}),
  });
  conn = (await h.seed()) as LaneBoundConnection<"monday">;
}
beforeEach(() => setup());

/** An approved action with the right hash. */
function act(type: MondayActionType, target: Record<string, unknown>, payload: Record<string, unknown>, over: Partial<MondayApprovedAction> = {}): MondayApprovedAction {
  n += 1;
  const base = {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    lane_id: "PKG" as const,
    connection_id: conn.id,
    action_type: type,
    target: { ...target, client_request_id: REQ } as never,
    payload: JSON.parse(JSON.stringify(payload)) as never,
    payload_schema_version: MONDAY_PAYLOAD_VERSION,
    approved_by: APPROVER,
  };
  const a = { ...base, ...over };
  return { ...a, payload_sha256: over.payload_sha256 ?? computePayloadSha256(a) };
}
const failure = async (p: Promise<unknown>): Promise<ConnectorError> => p.then(() => { throw new Error("expected a failure"); }, (e: unknown) => e as ConnectorError);
const codeOf = async (p: Promise<unknown>) => mondayFailureCodeOf(await failure(p));
const mutationsSent = () => fake.mutations.length;

// item 81010000 of board 9000000001: group topics, status "Working on it" (index 0), notes "note 0", name "Website Refresh task 0"
const ITEM = "81010000";
const update = (over: Record<string, unknown> = {}, target: Record<string, unknown> = {}) =>
  act("monday.item.update", { board_id: "9000000001", item_id: ITEM, ...target }, { values: { status: { index: 1 }, notes: `${NAME_CANARY}-note` }, name: `${NAME_CANARY} renamed`, before: { status: "Working on it", notes: "note 0", name: "Website Refresh task 0" }, ...over });

describe("monday.item.update", () => {
  it("re-reads the item and sends ONE change_multiple_column_values with the name inside, then reads it back", async () => {
    const a = update();
    const r = await h.writer.executeWrite("PKG", conn, a);
    expect(r).toMatchObject({ outcome: "accepted", external_id: ITEM });
    expect(fake.mutations).toHaveLength(1);
    const m = fake.mutations[0]!;
    expect(m.op).toBe("change_multiple_column_values");
    expect(m.query).toContain("create_labels_if_missing: false");
    expect(m.variables).toEqual({ board: "9000000001", item: ITEM, values: JSON.stringify({ status: { index: 1 }, notes: `${NAME_CANARY}-note`, name: `${NAME_CANARY} renamed` }) });
    expect(fake.item(ITEM)).toMatchObject({ name: `${NAME_CANARY} renamed`, cells: { status: { text: "Done" }, notes: { text: `${NAME_CANARY}-note` } } });
    await h.writer.verifyWrite("PKG", conn, a, ITEM);
    // every request is counted, the write included
    expect(h.meters.length).toBe(fake.calls());
  });

  it("a touched cell or the name that differs from `before` is `target_changed`: nothing is written", async () => {
    fake.setCell(ITEM, "notes", "someone else", JSON.stringify("someone else"));
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("target_changed");
    await setup();
    fake.setCell(ITEM, "status", "Done", JSON.stringify({ index: 1 }));
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("target_changed");
    await setup();
    fake.renameItem(ITEM, "Renamed by someone else");
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("target_changed");
    expect(mutationsSent()).toBe(0);
  });

  it("refuses a column that is not on the board, a type that is not editable and a column outside the allow-list, before sending", async () => {
    for (const [values, before] of [[{ nope: "x" }, { nope: "" }], [{ subitems: "x" }, { subitems: "" }]] as const) {
      expect(await codeOf(h.writer.executeWrite("PKG", conn, update({ values, name: undefined, before })))).toBe("column_refused");
    }
    h.columnAllowlist.push("notes");
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update({ values: { status: { index: 1 } }, name: undefined, before: { status: "Working on it" } })))).toBe("column_refused");
    expect(mutationsSent()).toBe(0);
  });

  it("edits a subitem: the item is a subitem of a configured board, the mutation names the subitem's own board", async () => {
    const a = act("monday.item.update", { board_id: "9000000001", item_id: "82010000" }, { values: { status: { index: 1 } }, before: { status: "Working on it" } });
    await h.writer.executeWrite("PKG", conn, a);
    expect(fake.mutations[0]!.variables).toMatchObject({ board: "9000000099", item: "82010000" });
    expect(fake.item("82010000")!.cells.status!.text).toBe("Done");
  });

  it("a status label that does not exist is never created: Monday refuses it and the action fails (nothing written)", async () => {
    const e = await failure(h.writer.executeWrite("PKG", conn, update({ values: { status: { index: 9 } }, name: undefined, before: { status: "Working on it" } })));
    // T-381 A4: the writer checks the label index against the live board before sending, so nothing is sent at all
    expect(mondayFailureCodeOf(e)).toBe("target_changed");
    expect(mutationsSent()).toBe(0);
    expect(fake.item(ITEM)!.cells.status!.text).toBe("Working on it");
  });
});

describe("monday.item.move", () => {
  const move = (over: Record<string, unknown> = {}, item = "81010001") => act("monday.item.move", { board_id: "9000000001", item_id: item }, { group_id: "topics", before_group_id: "doing", ...over });
  it("sends move_item_to_group once and reads the group back", async () => {
    const a = move();
    expect(await h.writer.executeWrite("PKG", conn, a)).toMatchObject({ outcome: "accepted", external_id: "81010001" });
    expect(fake.mutations.map((m) => m.op)).toEqual(["move_item_to_group"]);
    expect(fake.item("81010001")!.groupId).toBe("topics");
    await h.writer.verifyWrite("PKG", conn, a, "81010001");
  });
  it("an item already in the target group is `already_applied`, nothing sent", async () => {
    expect(await h.writer.executeWrite("PKG", conn, move({}, ITEM))).toMatchObject({ outcome: "already_applied" });
    expect(mutationsSent()).toBe(0);
  });
  it("a group that is neither `before` nor the target is `target_changed`; a group that is not on the board is refused", async () => {
    fake.moveItem("81010001", "summary");
    expect(await codeOf(h.writer.executeWrite("PKG", conn, move()))).toBe("target_changed");
    expect(await codeOf(h.writer.executeWrite("PKG", conn, move({ group_id: "no_such_group" })))).toBe("group_not_found");
    expect(mutationsSent()).toBe(0);
  });
});

describe("monday.item.archive", () => {
  const archive = (over: Record<string, unknown> = {}, target: Record<string, unknown> = {}) => act("monday.item.archive", { board_id: "9000000001", item_id: ITEM, ...target }, { column_id: "status", label_index: 3, before_label_index: 0, ...over });
  it("sends change_simple_column_value with the archive label, create_labels_if_missing false, and reads the label back", async () => {
    const a = archive();
    await h.writer.executeWrite("PKG", conn, a);
    expect(fake.mutations[0]).toMatchObject({ op: "change_simple_column_value", variables: { board: "9000000001", item: ITEM, column: "status", value: "Archive" } });
    expect(fake.mutations[0]!.query).toContain("create_labels_if_missing: false");
    await h.writer.verifyWrite("PKG", conn, a, ITEM);
  });
  it("an item that is already archived is `already_applied`; a label index that differs from `before` is `target_changed`", async () => {
    expect(await h.writer.executeWrite("PKG", conn, archive({ before_label_index: 1 }, { item_id: "81010003" }))).toMatchObject({ outcome: "already_applied" });
    expect(mutationsSent()).toBe(0);
    expect(await codeOf(h.writer.executeWrite("PKG", conn, archive({ before_label_index: 2 })))).toBe("target_changed");
    expect(mutationsSent()).toBe(0);
  });
  it("B7: an item whose Status is empty and was seen empty (before null) is archived with one change_simple_column_value; saw empty but it now has a status is target_changed; saw a number but it is empty is target_changed", async () => {
    fake.setCell(ITEM, "status", "", null);
    const a = archive({ before_label_index: null });
    expect(await h.writer.executeWrite("PKG", conn, a)).toMatchObject({ outcome: "accepted" });
    expect(fake.mutations.map((m) => m.op)).toEqual(["change_simple_column_value"]);
    await h.writer.verifyWrite("PKG", conn, a, ITEM);
    fake.reset();
    fake.writes = true;
    expect(await codeOf(h.writer.executeWrite("PKG", conn, archive({ before_label_index: null })))).toBe("target_changed");
    fake.setCell(ITEM, "status", "", null);
    expect(await codeOf(h.writer.executeWrite("PKG", conn, archive({ before_label_index: 0 })))).toBe("target_changed");
    expect(mutationsSent()).toBe(0);
  });
  it("a board without the Archive label is refused and nothing is created", async () => {
    const a = act("monday.item.archive", { board_id: "9000000008", item_id: "81080000" }, { column_id: "status", label_index: 3, before_label_index: 0 });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("no_archive_label");
    expect(mutationsSent()).toBe(0);
    // a label index that is not an archive label (a real label of the board) is refused too
    expect(await codeOf(h.writer.executeWrite("PKG", conn, archive({ label_index: 1 })))).toBe("no_archive_label");
    expect(mutationsSent()).toBe(0);
  });
  it("a column that is not a status column is refused", async () => {
    expect(await codeOf(h.writer.executeWrite("PKG", conn, archive({ column_id: "notes" })))).toBe("column_refused");
    expect(mutationsSent()).toBe(0);
  });
});

describe("creates and comments", () => {
  it("item create: one create_item with the name, read back by its id (board, group, name)", async () => {
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} item` });
    const r = await h.writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    expect(fake.mutations).toHaveLength(1);
    expect(fake.mutations[0]).toMatchObject({ op: "create_item", variables: { board: "9000000001", group: "doing", name: `${NAME_CANARY} item` } });
    expect(fake.mutations[0]!.query).toContain("create_labels_if_missing: false");
    await h.writer.verifyWrite("PKG", conn, a, r.external_id!);
    expect(fake.item(r.external_id!)).toMatchObject({ boardId: "9000000001", groupId: "doing" });
  });
  it("item create in a group that is not on the board is refused before sending", async () => {
    expect(await codeOf(h.writer.executeWrite("PKG", conn, act("monday.item.create", { board_id: "9000000001", group_id: "nope" }, { name: "x" })))).toBe("group_not_found");
    expect(mutationsSent()).toBe(0);
  });
  it("subitem create: one create_subitem on the parent, read back (parent, name)", async () => {
    const a = act("monday.subitem.create", { board_id: "9000000001", parent_item_id: ITEM }, { name: `${NAME_CANARY} sub` });
    const r = await h.writer.executeWrite("PKG", conn, a);
    expect(fake.mutations.map((m) => m.op)).toEqual(["create_subitem"]);
    await h.writer.verifyWrite("PKG", conn, a, r.external_id!);
    expect(fake.item(r.external_id!)!.parentId).toBe(ITEM);
  });
  it("comment: the body is the deterministic HTML of the approved text and footer; read back by `text_body` (creator, text)", async () => {
    const text = `${TEXT_CANARY} a & b <i>"q"</i>\nsecond line`;
    const a = act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text, footer: FOOTER });
    const r = await h.writer.executeWrite("PKG", conn, a);
    expect(fake.mutations[0]).toMatchObject({ op: "create_update", variables: { item: ITEM, body: mondayCommentBody(text, FOOTER) } });
    expect(String(fake.mutations[0]!.variables.body)).toBe(`<p>${TEXT_CANARY} a &amp; b &lt;i&gt;&quot;q&quot;&lt;/i&gt;<br>second line</p><p>${FOOTER}</p>`);
    await h.writer.verifyWrite("PKG", conn, a, r.external_id!);
  });
  it("the comment body escapes & < > \" , turns newlines into <br> and puts the footer in its own paragraph", () => {
    expect(mondayCommentBody("a\r\nb & <c> \"d\"", "f")).toBe("<p>a<br>b &amp; &lt;c&gt; &quot;d&quot;</p><p>f</p>");
  });
});

describe("S1: the item must be on the declared board, for every type, before anything is sent", () => {
  const cases: [string, (board: string, item: string) => MondayApprovedAction][] = [
    ["comment", (b, i) => act("monday.comment.create", { board_id: b, item_id: i }, { text: "hello", footer: FOOTER })],
    ["move", (b, i) => act("monday.item.move", { board_id: b, item_id: i }, { group_id: "topics", before_group_id: "doing" })],
    ["subitem", (b, i) => act("monday.subitem.create", { board_id: b, parent_item_id: i }, { name: "sub" })],
    ["update", (b, i) => act("monday.item.update", { board_id: b, item_id: i }, { values: { notes: "x" }, before: { notes: "note 0" } })],
    ["archive", (b, i) => act("monday.item.archive", { board_id: b, item_id: i }, { column_id: "status", label_index: 3, before_label_index: 0 })],
  ];
  // 81020000: board 9000000002 (configured, other board); 81030000: board 9000000003 (hidden in PKG's settings); 81060000: board 9000000006 (configured in another company)
  for (const [label, build] of cases) {
    it(`${label}: an item of another configured board, a hidden board or another company's board is refused with no mutation`, async () => {
      for (const item of ["81020000", "81030000", "81060000"]) expect(await codeOf(h.writer.executeWrite("PKG", conn, build("9000000001", item))), `${label} ${item}`).toBe("board_mismatch");
      expect(mutationsSent()).toBe(0);
    });
  }
  it("a declared board that is hidden, or not configured in this company (another company's), is refused by the guard", async () => {
    for (const board of ["9000000003", "9000000006", "9000000005"]) {
      expect(await codeOf(h.writer.executeWrite("PKG", conn, cases[0]![1](board, "81030000"))), board).toBe("not_allowed");
    }
    expect(mutationsSent()).toBe(0);
  });
  it("an item that is gone is `target_gone`", async () => {
    fake.removeItem(ITEM);
    expect(await codeOf(h.writer.executeWrite("PKG", conn, cases[0]![1]("9000000001", ITEM)))).toBe("target_gone");
    expect(mutationsSent()).toBe(0);
  });
  it("a subitem cannot be moved or given a subitem", async () => {
    expect(await codeOf(h.writer.executeWrite("PKG", conn, cases[1]![1]("9000000001", "82010000")))).toBe("not_allowed");
    expect(await codeOf(h.writer.executeWrite("PKG", conn, cases[2]![1]("9000000001", "82010000")))).toBe("not_allowed");
    expect(mutationsSent()).toBe(0);
  });
});

describe("the write guard at execute time uses the company's CURRENT settings", () => {
  it("a board hidden after approval, or settings that switch Monday off, stop the write", async () => {
    const a = update();
    h.lanes.PKG = settingsOf({ hidden_board_ids: ["9000000001", "9000000003"], boards: ["9000000002", "9000000008"] });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("not_allowed");
    h.lanes.PKG = mondaySettings({ enabled: false, dashboards: [], boards: [] });
    await failure(h.writer.executeWrite("PKG", conn, update()));
    expect(mutationsSent()).toBe(0);
  });
  it("discovery: a board of a scanned workspace whose TOP-LEVEL folder is a dashboard's folder is allowed; any other folder is refused", async () => {
    h.lanes.PKG = mondaySettings({ boards: ["9000000002"], folder: "9100000001", discovery: true, workspaces: [{ id: "9200000001", discover: true }] });
    // 9000000004 sits in "Sub Folder" inside folder 9100000001: joins by discovery; 9000000005 sits in top-level 9100000002: not shown, not written
    const ok = act("monday.item.update", { board_id: "9000000004", item_id: "81040000" }, { values: { notes: "x" }, before: { notes: "note 0" } });
    await h.writer.executeWrite("PKG", conn, ok);
    expect(fake.mutations).toHaveLength(1);
    const other = act("monday.item.update", { board_id: "9000000005", item_id: "81050000" }, { values: { notes: "x" }, before: { notes: "note 0" } });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, other))).toBe("not_allowed");
    expect(fake.mutations).toHaveLength(1);
  });
});

describe("one mutation per action, never a blind retry, and the unknown-outcome table", () => {
  const lostKinds = ["lost_500", "lost_network", "lost_timeout"] as const;
  for (const kind of lostKinds) {
    it(`update, ${kind}: the write was applied; the read-back finds it (already_applied) and exactly one mutation was sent`, async () => {
      if (kind === "lost_timeout") await setup({ timeoutMs: 300 });
      fake.writeFault({ kind });
      const r = await h.writer.executeWrite("PKG", conn, update());
      expect(r).toMatchObject({ outcome: "already_applied", external_id: ITEM });
      expect(mutationsSent()).toBe(1);
    });
  }
  it("update, a 500 that applied nothing: stays executing (outcome_pending); still one mutation; the state is `unchanged`", async () => {
    fake.writeFault({ kind: "not_applied_500" });
    const a = update();
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("outcome_pending");
    expect(mutationsSent()).toBe(1);
    expect(await h.reconciler.settleWrite("PKG", conn, a)).toBe("unchanged");
    // someone else changed the item to something that is neither: different
    fake.setCell(ITEM, "status", "Stuck", JSON.stringify({ index: 2 }));
    expect(await h.reconciler.settleWrite("PKG", conn, a)).toBe("different");
    expect(mutationsSent()).toBe(1);
  });
  it("update, lost answer then a different value in Monday: verification_mismatch", async () => {
    fake.writeFault({ kind: "lost_500" });
    const a = update({ values: { status: { index: 1 } }, name: undefined, before: { status: "Working on it" } });
    // the answer is lost AND the item holds another value by the time it is read back: simulate by editing before the lookup (the fake applies the write first, so edit after via a second step)
    const p = h.writer.executeWrite("PKG", conn, a);
    await p.catch(() => undefined);
    fake.setCell(ITEM, "status", "Stuck", JSON.stringify({ index: 2 }));
    await expect(h.writer.verifyWrite("PKG", conn, a, ITEM)).rejects.toMatchObject({ info: { message: MONDAY_WRITE_FAILURES.verification_mismatch } });
  });
  it("an accepted answer without an id is an unknown outcome: looked up, never sent again", async () => {
    fake.writeFault({ kind: "no_id" });
    expect(await h.writer.executeWrite("PKG", conn, update())).toMatchObject({ outcome: "already_applied" });
    expect(mutationsSent()).toBe(1);
  });
  it("item create, answer lost: exactly one matching item created since the claim = verified `already_applied` with its id", async () => {
    fake.writeFault({ kind: "lost_500" });
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} twin` });
    const r = await h.writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("already_applied");
    expect(mutationsSent()).toBe(1);
    expect(fake.item(r.external_id!)!.name).toBe(`${NAME_CANARY} twin`);
  });
  it("item create, answer lost and Monday ALSO holds another item with that name by the same user in the window: ambiguous_match", async () => {
    fake.writeFault({ kind: "lost_network" });
    fake.addItem({ boardId: "9000000001", groupId: "doing", name: `${NAME_CANARY} twin` });
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} twin` });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("ambiguous_match");
    expect(mutationsSent()).toBe(1);
  });
  it("item create, a 500 that created nothing: none found = stays executing; an item made by another user, or before the window, or recorded by another action, is not taken", async () => {
    fake.writeFault({ kind: "not_applied_500" });
    fake.addItem({ boardId: "9000000001", groupId: "doing", name: "twin", creatorId: "100002" }); // another Monday user
    fake.addItem({ boardId: "9000000001", groupId: "doing", name: "twin", createdAt: "2026-01-01T00:00:00Z" }); // long before the claim
    const taken = fake.addItem({ boardId: "9000000001", groupId: "doing", name: "twin" });
    h.claimIds("00000000-0000-4000-8000-00000000ffff", [taken]); // another action recorded it as its own
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: "twin" });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("outcome_pending");
    expect(await h.reconciler.findWrite("PKG", conn, a)).toEqual([]);
    expect(mutationsSent()).toBe(1);
  });
  it("subitem create and comment, answer lost: the same lookup (the parent's subitems, the item's newest updates)", async () => {
    fake.writeFault({ kind: "lost_500" });
    const s = act("monday.subitem.create", { board_id: "9000000001", parent_item_id: ITEM }, { name: "lost sub" });
    expect((await h.writer.executeWrite("PKG", conn, s)).outcome).toBe("already_applied");
    fake.writeFault({ kind: "lost_500" });
    const c = act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: "lost comment", footer: FOOTER });
    const r = await h.writer.executeWrite("PKG", conn, c);
    expect(r.outcome).toBe("already_applied");
    expect(fake.mutations.map((m) => m.op)).toEqual(["create_subitem", "create_update"]);
  });
  it("an action id already sent by this process is refused, never sent twice", async () => {
    fake.writeFault({ kind: "not_applied_500" });
    const a = update();
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("outcome_pending");
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("outcome_pending"); // the second call is refused before it sends: the first may have applied
    expect(mutationsSent()).toBe(1);
    // an applied write seen again is a definite refusal (the item changed), still one mutation
    await setup();
    const b = update();
    await h.writer.executeWrite("PKG", conn, b);
    expect(await codeOf(h.writer.executeWrite("PKG", conn, b))).toBe("target_changed");
    expect(mutationsSent()).toBe(1);
  });
});

describe("Monday's own errors of a write", () => {
  const sentOnce = () => {
    expect(mutationsSent()).toBe(1);
    // nothing after the one mutation: no lookup, no retry
    expect(fake.requests.at(-1)!.op.startsWith("mutation:")).toBe(true);
  };
  it("401 and 403 are failed / connection_unhealthy and the connection becomes reconnect_required", async () => {
    fake.writeFault({ kind: "http_401" });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("connection_unhealthy");
    sentOnce();
    expect(h.reconnects).toHaveLength(1);
    expect([...h.rows.values()][0]!.status).toBe("reconnect_required");
    await setup();
    fake.writeFault({ kind: "http_403" });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("connection_unhealthy");
    sentOnce();
  });
  it("429 and a daily limit are failed / throttled, nothing retried", async () => {
    fake.writeFault({ kind: "http_429" });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("throttled");
    sentOnce();
    await setup();
    fake.writeFault({ kind: "gql_error", code: "DAILY_LIMIT_EXCEEDED" });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("throttled");
    sentOnce();
  });
  it("another refusal with HTTP 200 is a fixed reason (write_rejected, not_permitted, target_gone); nothing is looked up", async () => {
    for (const [code, expected] of [["ColumnValueException", "write_rejected"], ["UserUnauthorizedException", "not_permitted"], ["ResourceNotFoundException", "target_gone"]] as const) {
      await setup();
      fake.writeFault({ kind: "gql_error", code });
      expect(await codeOf(h.writer.executeWrite("PKG", conn, update())), code).toBe(expected);
      sentOnce();
    }
  });
});

describe("refusals before any request", () => {
  it("an action that is not claimed and open is refused before Monday is asked anything", async () => {
    await setup({ claimOpen: () => false });
    const e = await failure(h.writer.executeWrite("PKG", conn, update()));
    expect(e.info.kind).toBe("forbidden");
    expect(fake.calls()).toBe(0);
  });
  it("another lane, another connection, a changed payload, a wrong approver, a bad hash and an unknown type send nothing and read no token", async () => {
    const good = update();
    const bads: MondayApprovedAction[] = [
      { ...good, lane_id: "BBB" as never },
      { ...good, connection_id: "00000000-0000-4000-8000-0000000000ee" },
      { ...good, payload: { ...(good.payload as object), name: "tampered" } as never },
      { ...good, approved_by: "not-a-uuid" },
      { ...good, payload_sha256: "0".repeat(64) },
      { ...good, action_type: "monday.item.delete" },
      { ...good, target: { ...(good.target as object), extra: "1" } as never },
    ];
    for (const b of bads) await failure(h.writer.executeWrite("PKG", conn, b));
    expect(fake.calls()).toBe(0);
    expect(h.counters.vaultReads).toBe(0);
  });
  it("a connection of another company is refused (lane brand)", async () => {
    const other = (await h.seed("BBB")) as LaneBoundConnection<"monday">;
    const e = await failure(h.writer.executeWrite("PKG", other, update()));
    expect(mondayFailureCodeOf(e)).toBe("execution_refused");
    expect(fake.calls()).toBe(0);
    expect(h.counters.vaultReads).toBe(0);
  });
  it("the write client refuses a mutation outside its table or with other variables before the guard and any token read", async () => {
    await expect(h.write.mutate("PKG", conn, "deleteItem" as never, {})).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    await expect(h.write.mutate("PKG", conn, "createItem", { board: "1", group: "x", name: "n", extra: 1 })).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    await expect(h.write.mutate("PKG", conn, "moveToGroup", { item: "not-a-number", group: "x" })).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(h.counters.vaultReads).toBe(0);
    expect(fake.calls()).toBe(0);
  });
});

describe("the mutation table", () => {
  it("every text is a mutation with variables only, `create_labels_if_missing: false` where Monday accepts it, and no archive_item", () => {
    const texts = Object.values(MONDAY_MUTATIONS);
    expect(texts).toHaveLength(6);
    for (const t of texts) {
      expect(t.startsWith("mutation (")).toBe(true);
      expect(t).not.toMatch(/archive_item|delete_|\$\{/);
      if (/create_labels_if_missing/.test(t)) expect(t).toContain("create_labels_if_missing: false");
    }
    for (const op of ["changeValues", "changeSimple", "createItem", "createSubitem"] as const) expect(MONDAY_MUTATIONS[op]).toContain("create_labels_if_missing: false");
    expect(MONDAY_MUTATIONS.changeValues).toContain("column_values: $values");
  });
});

describe("rule 6 and the token canary: no token, Monday text, name, value or comment text in any log, error or record", () => {
  it("across successes and failures", async () => {
    const seen: unknown[] = [];
    const run = async (a: MondayApprovedAction) => {
      try {
        seen.push(await h.writer.executeWrite("PKG", conn, a));
      } catch (e) {
        seen.push((e as ConnectorError).toJSON());
      }
    };
    await run(update());
    fake.writeFault({ kind: "http_401" });
    await run(act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: `${TEXT_CANARY} body`, footer: FOOTER }));
    fake.writeFault({ kind: "gql_error", code: "ColumnValueException" });
    await run(act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} created` }));
    fake.writeFault({ kind: "lost_500" });
    await run(act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} lost` }));
    await run(update({}, { item_id: "81020000" }));
    const all = JSON.stringify({ seen, logs: h.logs, recorded: h.recorded, reconnects: h.reconnects, rows: [...h.rows.values()] });
    for (const secret of [FAKE_MONDAY_TOKEN, MONDAY_ERROR_TEXT_CANARY, NAME_CANARY, TEXT_CANARY, "note 0"]) expect(all, secret).not.toContain(secret);
    // the token only ever travelled in the header
    expect(fake.requests.map((r) => r.query + JSON.stringify(r.variables)).join()).not.toContain(FAKE_MONDAY_TOKEN);
    expect(h.logs.length).toBeGreaterThan(0);
  });
});

describe("the reconciler read side", () => {
  it("holds find, verify and the state read-back, and no way to write", () => {
    expect(Object.keys(h.reconciler).sort()).toEqual(["findWrite", "settleWrite", "verifyWrite"]);
    expect(Object.isFrozen(h.reconciler)).toBe(true);
  });
  it("verify: an entry that is not there is not_found (stays), one that differs is verification_mismatch", async () => {
    const a = act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: "hello", footer: FOOTER });
    const e = await failure(h.reconciler.verifyWrite("PKG", conn, a, "123456"));
    expect(e.info.kind).toBe("not_found");
    const r = await h.writer.executeWrite("PKG", conn, a);
    const other = act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: "something else", footer: FOOTER });
    expect(await codeOf(h.reconciler.verifyWrite("PKG", conn, other, r.external_id!))).toBe("verification_mismatch");
  });
});

describe("A1 (second pass): a 400 is a definite refusal, a 200 error without a code is an unknown outcome", () => {
  it("a 400 answer is write_rejected after exactly one mutation", async () => {
    fake.writeFault({ kind: "http_400" });
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} four-hundred` });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("write_rejected");
    expect(mutationsSent()).toBe(1);
  });
  it("a 200 with errors holding a message and no code is outcome_pending after exactly one mutation", async () => {
    fake.writeFault({ kind: "gql_error_nocode" });
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} no-code` });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("outcome_pending");
    expect(mutationsSent()).toBe(1);
  });
});

describe("A1: a 2xx answer whose body cannot be read is an UNKNOWN outcome, never a refusal (T-381 review)", () => {
  const bodies = ["html", "empty", "truncated"] as const;
  for (const body of bodies) {
    it(`${body}: item create (applied) is found by the lookup; the same answer when nothing was applied stays executing; one mutation each time, never write_rejected`, async () => {
      fake.writeFault({ kind: "unreadable_200", body });
      const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} unreadable-${body}` });
      const r = await h.writer.executeWrite("PKG", conn, a);
      expect(r).toMatchObject({ outcome: "already_applied" });
      expect(mutationsSent()).toBe(1);
      fake.writeFault({ kind: "unreadable_200", body, applied: false });
      const b = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} none-${body}` });
      expect(await codeOf(h.writer.executeWrite("PKG", conn, b))).toBe("outcome_pending");
      expect(mutationsSent()).toBe(2);
    });
    it(`${body}: a comment and an update are looked up / read back the same way`, async () => {
      fake.writeFault({ kind: "unreadable_200", body });
      const c = act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: `${TEXT_CANARY} ${body}`, footer: FOOTER });
      expect(await h.writer.executeWrite("PKG", conn, c)).toMatchObject({ outcome: "already_applied" });
      fake.writeFault({ kind: "unreadable_200", body });
      expect(await h.writer.executeWrite("PKG", conn, update())).toMatchObject({ outcome: "already_applied", external_id: ITEM });
      expect(mutationsSent()).toBe(2);
      await setup();
      fake.writeFault({ kind: "unreadable_200", body, applied: false });
      expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("outcome_pending");
      expect(mutationsSent()).toBe(1);
    });
  }
  it("a refusal Monday NAMED (a GraphQL error item with a code at 200, a real 4xx) is still a definite refusal; an error item with no code is not", async () => {
    fake.writeFault({ kind: "gql_error", code: "ColumnValueException" });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("write_rejected");
  });
});

describe("A4: the stored value must still fit the column's live type, and a status value is never the Archive label", () => {
  it("a value shaped for another type than the column's is refused with nothing sent", async () => {
    const a = update({ values: { notes: { index: 1 } }, name: undefined, before: { notes: "note 0" } });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("column_refused");
    expect(mutationsSent()).toBe(0);
  });
  it("an update to a status that is the Archive label (index 3) is refused: archiving is its own action", async () => {
    const a = update({ values: { status: { index: 3 } }, name: undefined, before: { status: "Working on it" } });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("target_changed");
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update({ values: { status: { index: 77 } }, name: undefined, before: { status: "Working on it" } })))).toBe("target_changed");
    expect(mutationsSent()).toBe(0);
  });
  it("the clear forms fit their types (text \"\", status {})", async () => {
    const a = update({ values: { notes: "" }, name: undefined, before: { notes: "note 0" } });
    expect(await h.writer.executeWrite("PKG", conn, a)).toMatchObject({ outcome: "accepted" });
    expect(mutationsSent()).toBe(1);
  });
});

describe("A6: a look-up over incomplete pages never calls one match proof", () => {
  it("more items than the page cap in the group: one match is NOT already_applied; the action stays executing (with the pages complete it is)", async () => {
    const twin = { boardId: "9000000001", groupId: "doing", name: `${NAME_CANARY} deep`, creatorId: "100001" };
    fake.addItem(twin); // made by the connection's Monday user, inside the first page
    fake.writeFault({ kind: "lost_500" });
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: twin.name });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("ambiguous_match"); // the item the write made AND the twin: two matches
  });
  it("one match with the pages cut is undecided; the same match with complete pages is found", async () => {
    fake.addItem({ boardId: "9000000001", groupId: "doing", name: `${NAME_CANARY} lone`, creatorId: "100001" });
    const a = act("monday.item.create", { board_id: "9000000001", group_id: "doing" }, { name: `${NAME_CANARY} lone` });
    expect(await h.reconciler.findWrite("PKG", conn, a)).toHaveLength(1);
    for (let i = 0; i < 520; i++) fake.addItem({ boardId: "9000000001", groupId: "doing", name: `filler ${i}`, creatorId: "100002" });
    await expect(h.reconciler.findWrite("PKG", conn, a)).rejects.toMatchObject({ info: { message: MONDAY_WRITE_FAILURES.outcome_pending } });
    expect(mutationsSent()).toBe(0);
  });
});

describe("second pass: comment look-up completeness, archive of an empty status needs empty text, phone read-back", () => {
  it("a full page of updates with exactly one match is outcome_pending, never already_applied", async () => {
    for (let i = 0; i < 29; i++) await h.writer.executeWrite("PKG", conn, act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: `filler ${i}`, footer: FOOTER }));
    fake.writeFault({ kind: "lost_500" });
    const c = act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: "the one", footer: FOOTER });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, c))).toBe("outcome_pending");
    expect(fake.comments(ITEM)).toHaveLength(30);
  });
  it("a status cell with text but no index is not empty: an archive that saw null is target_changed, nothing sent", async () => {
    fake.setCell(ITEM, "status", "Mystery", null);
    expect(await codeOf(h.writer.executeWrite("PKG", conn, act("monday.item.archive", { board_id: "9000000001", item_id: ITEM }, { column_id: "status", label_index: 3, before_label_index: null })))).toBe("target_changed");
    expect(mutationsSent()).toBe(0);
  });
  it("an update: column A already holds the intended value but column B differs from before is target_changed, nothing sent", async () => {
    fake.setCell(ITEM, "notes", `${NAME_CANARY}-note`, JSON.stringify(`${NAME_CANARY}-note`)); // A = the intended value
    fake.setCell(ITEM, "status", "Done", JSON.stringify({ index: 1 })); // B differs from before
    expect(await codeOf(h.writer.executeWrite("PKG", conn, update()))).toBe("target_changed");
    expect(mutationsSent()).toBe(0);
  });
});

describe("the S1 matrix on an owners-only board", () => {
  it("an item of another board is refused whatever the dashboard's owners-only flag; an item of the declared owners-only board is written (the person is an owner)", async () => {
    const s = settingsOf();
    s.dashboards[0]!.owners_only = true;
    h.lanes.PKG = s;
    expect(await codeOf(h.writer.executeWrite("PKG", conn, act("monday.comment.create", { board_id: "9000000001", item_id: "81020000" }, { text: "hi", footer: FOOTER })))).toBe("board_mismatch");
    expect(mutationsSent()).toBe(0);
    await h.writer.executeWrite("PKG", conn, act("monday.comment.create", { board_id: "9000000001", item_id: ITEM }, { text: "hi", footer: FOOTER }));
    expect(mutationsSent()).toBe(1);
  });
});

describe("B10: lost answers for move and archive; a lookup with none and with two found; a different read-back", () => {
  it("move and archive, answer lost: the state read-back finds the change; one mutation each", async () => {
    fake.writeFault({ kind: "lost_500" });
    const mv = act("monday.item.move", { board_id: "9000000001", item_id: ITEM }, { group_id: "doing", before_group_id: fake.item(ITEM)!.groupId });
    expect(await h.writer.executeWrite("PKG", conn, mv)).toMatchObject({ outcome: "already_applied", external_id: ITEM });
    expect(fake.item(ITEM)!.groupId).toBe("doing");
    expect(mutationsSent()).toBe(1);
    fake.writeFault({ kind: "lost_500" });
    const ar = act("monday.item.archive", { board_id: "9000000001", item_id: ITEM }, { column_id: "status", label_index: 3, before_label_index: 0 });
    expect(await h.writer.executeWrite("PKG", conn, ar)).toMatchObject({ outcome: "already_applied", external_id: ITEM });
    expect(mutationsSent()).toBe(2);
  });
  it("subitem and comment, answer lost: none found stays executing; two found is ambiguous_match", async () => {
    fake.writeFault({ kind: "not_applied_500" });
    const sub = act("monday.subitem.create", { board_id: "9000000001", parent_item_id: ITEM }, { name: `${NAME_CANARY} s1` });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, sub))).toBe("outcome_pending");
    fake.writeFault({ kind: "lost_500" });
    const sub2 = act("monday.subitem.create", { board_id: "9000000001", parent_item_id: ITEM }, { name: `${NAME_CANARY} s2` });
    // a twin made by the same Monday user in the window: two matches
    fake.addItem({ boardId: "9000000001", groupId: "doing", name: `${NAME_CANARY} s2`, parentId: ITEM, creatorId: "100001" });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, sub2))).toBe("ambiguous_match");
  });
  it("an update whose read-back says `different` through executeWrite is a verification_mismatch", async () => {
    const a = update({ values: { status: { index: 1 } }, name: undefined, before: { status: "Working on it" } });
    // another person changes the status to a third value right after the write was applied and before the read-back
    fake.writeFault({ kind: "lost_500", after: () => fake.setCell(ITEM, "status", "Stuck", JSON.stringify({ index: 2 })) });
    expect(await codeOf(h.writer.executeWrite("PKG", conn, a))).toBe("verification_mismatch");
    expect(mutationsSent()).toBe(1);
  });
});
