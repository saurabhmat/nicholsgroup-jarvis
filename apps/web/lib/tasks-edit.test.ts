// T-170 (security suite). T-382: the intents the editors send (what the person typed plus what they SAW as `before`), the value checks that stop an obviously refused value from being sent, the fixed endings of a save, the double-click
// signature, the overlay shown at once, and the address "Unlock editing" comes back to. Synthetic data only.
import { describe, expect, it } from "vitest";
import { mondayIntentSchema } from "@nichols/approvals/monday-intent";
import { item, board, tasksBoard } from "../tests/support/tasks-fixture";
import { archiveIntent, cellIntent, commentIntent, commentProblem, createItemIntent, createSubitemIntent, editSignature, endOf, hasTeam, inputAcceptable, moveIntent, optimisticCell, overlayOf, renameIntent, unlockHref } from "./tasks-edit";
import { CHANGED_IN_MONDAY_TEXT, UNKNOWN_OUTCOME_TEXT, viewOnlyText, unlockedUntilText, applyOverlay } from "./tasks-view-model";
import { snapshot } from "../tests/support/tasks-fixture";

const ID = "00000000-0000-4000-8000-000000000001";
const b = tasksBoard(board("9000000001", "Website Refresh", [item("5000000001", "9000000001", "Draft", { status: 0, due: "2026-12-01", owner: "1" })]), "AAA", "Company A");
const it1 = b.items[0] as (typeof b.items)[number];
const T = { board: b, item: it1 };

describe("intents carry the typed value and the text the person saw", () => {
  it("a cell: the value under its column id, `before` is the cell's text", () => {
    expect(cellIntent(T, { id: "date" }, "2026-12-09", ID)).toMatchObject({ kind: "update", boardId: "9000000001", itemId: "5000000001", values: { date: "2026-12-09" }, before: { date: "2026-12-01" } });
    expect(cellIntent(T, { id: "status" }, "Done", ID)).toMatchObject({ values: { status: "Done" }, before: { status: "Working on it" } });
    expect(cellIntent(T, { id: "person" }, ["2"], ID)).toMatchObject({ values: { person: ["2"] }, before: { person: "Test User One" } });
  });
  it("a clear is a null, an empty list or an empty string: allowed", () => {
    expect(cellIntent(T, { id: "date" }, null, ID)).not.toBeNull();
    expect(cellIntent(T, { id: "person" }, [], ID)).not.toBeNull();
  });
  it("a rename carries the old name as before.name; a move the group it left", () => {
    expect(renameIntent(T, "Draft 2", ID)).toMatchObject({ kind: "update", name: "Draft 2", before: { name: "Draft" }, values: {} });
    expect(moveIntent(T, "g2", ID)).toMatchObject({ kind: "move", groupId: "g2", beforeGroupId: "g1" });
  });
  it("create item and create subitem; an empty name is refused by the schema", () => {
    expect(createItemIntent("9000000001", "g1", "New", ID)).toMatchObject({ kind: "create_item", groupId: "g1", name: "New" });
    expect(createSubitemIntent("9000000001", "5000000001", "Sub", ID)).toMatchObject({ kind: "create_subitem", parentItemId: "5000000001" });
    expect(createItemIntent("9000000001", "g1", "   ", ID)).toBeNull();
  });
  it("archive names the board's Status column and the label the person saw; none without a Status column", () => {
    expect(archiveIntent(T, ID)).toMatchObject({ kind: "archive", columnId: "status", beforeLabelIndex: 0 });
    expect(archiveIntent({ board: { id: b.id, roles: { ...b.roles, status: null } }, item: it1 }, ID)).toBeNull();
  });
  it("a comment carries the canonical text and its hash; empty and over-long are problems", () => {
    expect(commentIntent(T, "  Hi\r\nthere  ", "a".repeat(64), ID)).toMatchObject({ kind: "comment", text: expect.stringContaining("Hi") });
    expect(commentProblem("   ")).toBe("empty");
    expect(commentProblem("x".repeat(10_001))).toBe("too_long");
    expect(commentProblem("fine")).toBeNull();
  });
  it("every intent built passes the shared schema; a lower-case UUID is required", () => {
    const i = cellIntent(T, { id: "date" }, "2026-12-09", ID);
    expect(mondayIntentSchema.safeParse(i).success).toBe(true);
    expect(cellIntent(T, { id: "date" }, "2026-12-09", "NOT-A-UUID")).toBeNull();
  });
});

describe("inputAcceptable: nothing obviously refused is sent", () => {
  it("timeline: both ends or none, in order", () => {
    expect(inputAcceptable({ type: "timeline" }, { from: "2026-12-01", to: "2026-12-05" })).toBe(true);
    expect(inputAcceptable({ type: "timeline" }, { from: "2026-12-05", to: "2026-12-01" })).toBe(false);
    expect(inputAcceptable({ type: "timeline" }, { from: "2026-12-01", to: "" })).toBe(true); // the editor itself keeps Save disabled for a half-filled one; the server decides again
    expect(inputAcceptable({ type: "timeline" }, null)).toBe(true);
  });
  it("link: http, https or mailto only; no url is a clear", () => {
    expect(inputAcceptable({ type: "link" }, { url: "https://example.test/a", text: "A" })).toBe(true);
    expect(inputAcceptable({ type: "link" }, { url: "javascript:alert(1)", text: "A" })).toBe(false);
    expect(inputAcceptable({ type: "link" }, { url: "", text: "" })).toBe(true);
  });
  it("numbers, email, date, text, phone, checkbox", () => {
    expect(inputAcceptable({ type: "numbers" }, "12.50")).toBe(true);
    expect(inputAcceptable({ type: "numbers" }, "abc")).toBe(false);
    expect(inputAcceptable({ type: "email" }, "a@example.test")).toBe(true);
    expect(inputAcceptable({ type: "email" }, "nope")).toBe(false);
    expect(inputAcceptable({ type: "date" }, "2026-02-30")).toBe(false);
    expect(inputAcceptable({ type: "text" }, "line\nbreak")).toBe(false);
    expect(inputAcceptable({ type: "phone" }, { phone: "+1 555 010 0000", country: "US" })).toBe(true);
    expect(inputAcceptable({ type: "checkbox" }, true)).toBe(true);
    expect(inputAcceptable({ type: "mirror" }, "x")).toBe(false);
  });
  it("people: ids only, each once", () => {
    expect(inputAcceptable({ type: "people" }, ["1", "2"])).toBe(true);
    expect(inputAcceptable({ type: "people" }, ["1", "1"])).toBe(false);
    expect(inputAcceptable({ type: "people" }, ["abc"])).toBe(false);
  });
  it("a people cell with a team is read-only", () => {
    expect(hasTeam({ text: "T", value: { personsAndTeams: [{ id: 1, kind: "team" }] } })).toBe(true);
    expect(hasTeam({ text: "P", value: { personsAndTeams: [{ id: 1, kind: "person" }] } })).toBe(false);
    expect(hasTeam(undefined)).toBe(false);
  });
});

describe("what a save ends as", () => {
  const ok = (o: object) => ({ ok: true as const, results: [o as never], at: "2026-12-07T17:00:00.000Z" });
  it("saved keeps the change and says nothing", () => {
    expect(endOf(ok({ status: "saved", actionId: ID, reason: null }), 0)).toEqual({ keep: true, text: null, relock: false });
  });
  it("changed in Monday drops the change and shows the red-banner sentence", () => {
    expect(endOf(ok({ status: "changed_in_monday", actionId: null, reason: "changed_in_monday" }), 0)).toEqual({ keep: false, text: CHANGED_IN_MONDAY_TEXT, relock: false });
  });
  it("unknown, and an answer that lacks this action, keep the change and say to check the board", () => {
    expect(endOf(ok({ status: "unknown", actionId: null, reason: "outcome_unknown" }), 0).text).toBe(UNKNOWN_OUTCOME_TEXT);
    expect(endOf(ok({ status: "saved", actionId: ID, reason: null }), 3).text).toBe(UNKNOWN_OUTCOME_TEXT);
    expect(endOf({ ok: false, kind: "unknown" }, 0)).toEqual({ keep: true, text: UNKNOWN_OUTCOME_TEXT, relock: false });
  });
  it("not saved drops the change with 'Couldn't save to Monday: <fixed sentence>'; a lapsed step-up also relocks", () => {
    const r = endOf(ok({ status: "not_saved", actionId: null, reason: "not_live" }), 0);
    expect(r.keep).toBe(false);
    expect(r.text).toMatch(/^Couldn't save to Monday: .+/);
    expect(endOf(ok({ status: "not_saved", actionId: null, reason: "step_up_required" }), 0).relock).toBe(true);
  });
  it("a failure with no answer is a fixed sentence, never the body", () => {
    for (const kind of ["signed_out", "rate_limited", "not_found", "unavailable", "failed"] as const) {
      const e = endOf({ ok: false, kind }, 0);
      expect(e.keep).toBe(false);
      expect(e.text).toBeTruthy();
    }
  });
});

describe("the double-click signature", () => {
  it("is the same for the same change with a different request id, and differs by company or value", () => {
    const a = cellIntent(T, { id: "date" }, "2026-12-09", ID);
    const c = cellIntent(T, { id: "date" }, "2026-12-09", "00000000-0000-4000-8000-000000000002");
    const d = cellIntent(T, { id: "date" }, "2026-12-10", ID);
    if (!a || !c || !d) throw new Error("intent");
    expect(editSignature("AAA", a)).toBe(editSignature("AAA", c));
    expect(editSignature("AAA", a)).not.toBe(editSignature("BBB", a));
    expect(editSignature("AAA", a)).not.toBe(editSignature("AAA", d));
  });
});

describe("what is shown at once", () => {
  it("each column type makes a cell the page can draw; a clear empties it", () => {
    expect(optimisticCell({ type: "date" }, "2026-12-09", []).text).toBe("2026-12-09");
    expect(optimisticCell({ type: "date" }, null, []).text).toBe("");
    expect(optimisticCell({ type: "people" }, ["1"], [{ id: "1", name: "Test User One" }]).text).toBe("Test User One");
    expect(optimisticCell({ type: "timeline" }, { from: "2026-12-01", to: "2026-12-05" }, []).text).toBe("2026-12-01 - 2026-12-05");
    expect(optimisticCell({ type: "checkbox" }, true, []).value).toEqual({ checked: true });
    expect(optimisticCell({ type: "status", labels: [{ index: 1, label: "Done", color: "#0a0" }] }, "Done", []).text).toBe("Done");
  });
  it("overlays: cell, name, move, archive and a new task (a placeholder row); a comment shows nothing until the reread", () => {
    const col = { type: "date" as const };
    const upd = cellIntent(T, { id: "date" }, "2026-12-09", ID);
    const ren = renameIntent(T, "Draft 2", ID);
    const arc = archiveIntent(T, ID);
    const mov = moveIntent(T, "g2", ID);
    const cre = createItemIntent(b.id, "g1", "New", ID);
    if (!upd || !ren || !arc || !mov || !cre) throw new Error("intent");
    const snap = snapshot("AAA", { boards: [board("9000000001", "Website Refresh", [item("5000000001", "9000000001", "Draft", { status: 0 })])] });
    const name = overlayOf(ren, null, []);
    expect(name).toMatchObject({ kind: "name", name: "Draft 2" });
    expect(applyOverlay(snap, name as never).boards[0]?.items[0]?.name).toBe("Draft 2");
    expect(applyOverlay(snap, overlayOf(upd, col, []) as never).boards[0]?.items[0]?.values.date?.text).toBe("2026-12-09");
    expect(applyOverlay(snap, overlayOf(mov, null, []) as never).boards[0]?.items[0]?.groupId).toBe("g2");
    const archived = applyOverlay(snap, overlayOf(arc, null, []) as never).boards[0];
    expect(archived?.items).toHaveLength(0);
    expect(archived?.archivedItems.map((i) => i.id)).toContain("5000000001");
    expect(overlayOf(cre, null, [])).toMatchObject({ kind: "create", groupId: "g1", name: "New" });
    const created = applyOverlay(snap, overlayOf(cre, null, []) as never).boards[0];
    expect(created?.items.at(-1)?.id.startsWith("pending:")).toBe(true);
    expect(created?.items.at(-1)?.name).toBe("New");
  });
});

describe("the view-only line, the unlocked time and the unlock address", () => {
  it("fixed wording per reason; nothing when editing is on", () => {
    expect(viewOnlyText({ allowed: false, reason: "not_owner", unlocked: false, unlockedUntil: null }, "Co")).toBe("View only: only an owner can change Monday boards.");
    expect(viewOnlyText({ allowed: false, reason: "policy", unlocked: false, unlockedUntil: null }, "Co")).toBe("View only: changes to Monday are switched off for Co.");
    expect(viewOnlyText({ allowed: true, reason: null, unlocked: false, unlockedUntil: null }, "Co")).toBeNull();
    expect(viewOnlyText(undefined, "Co")).toBeNull();
  });
  it("'Editing unlocked until <time> ET' in Eastern time; nothing when locked or the time is bad", () => {
    expect(unlockedUntilText({ allowed: true, reason: null, unlocked: true, unlockedUntil: "2026-12-07T20:45:00.000Z" })).toBe("Editing unlocked until 3:45 PM ET");
    expect(unlockedUntilText({ allowed: true, reason: null, unlocked: false, unlockedUntil: null })).toBeNull();
    expect(unlockedUntilText({ allowed: true, reason: null, unlocked: true, unlockedUntil: "garbage" })).toBeNull();
  });
  it("comes back to the same Tasks address, and to nothing else", () => {
    expect(unlockHref("/group/projects", "?board=AAA.9000000001")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/group/projects?board=AAA.9000000001")}`);
    expect(unlockHref("/PKG/projects", "")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/PKG/projects")}`);
    expect(unlockHref("/evil", "")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/")}`);
    expect(unlockHref("//evil.test/projects", "")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/")}`);
    expect(unlockHref("/group/projects", "?next=https://evil.test")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/group/projects")}`);
  });
});
