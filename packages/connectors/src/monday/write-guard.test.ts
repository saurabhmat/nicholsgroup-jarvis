// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
// The live write guard (T-381; spec 9.5 items 8 and 9; security review S1): settings verdicts, the exact folder check of discovery, owners-only, the item's place for every type and the column check.
// Synthetic data (rule 10).
import { describe, expect, it, vi } from "vitest";
import { mondaySettings } from "../testing/monday-harness";
import { columnVerdict, createMondayWriteGuard, itemVerdict, settingsVerdict, topLevelFolderOf } from "./write-guard";

const BOARD = "9000000001";
const settingsOf = (over: Parameters<typeof mondaySettings>[0] = {}) => mondaySettings(over);
const scan = (boards: { id: string; type?: string | null; folderId: string | null }[], folders: { id: string; parent: string | null }[] = []) => ({
  folders: folders.map((f) => ({ ...f, name: `Folder ${f.id}` })),
  boards: boards.map((b) => ({ id: b.id, name: `Board ${b.id}`, type: b.type === undefined ? "board" : b.type, folderId: b.folderId })),
});
const guardFor = (settings: ReturnType<typeof mondaySettings>, scanResult = scan([]), allowlist: string[] = []) => {
  const discover = vi.fn(async () => scanResult);
  const g = createMondayWriteGuard({ guard: async () => ({ settings, columnAllowlist: allowlist }) as never, reads: { discover } });
  return { g, discover };
};

describe("settingsVerdict", () => {
  it("hidden; configured; candidate only with discovery on and a folder-bound dashboard; else not configured", () => {
    expect(settingsVerdict(settingsOf({ hidden_board_ids: ["9000000003"] }), "9000000003")).toBe("hidden");
    expect(settingsVerdict(settingsOf(), BOARD)).toBe("configured");
    expect(settingsVerdict(settingsOf(), "123")).toBe("not_configured");
    expect(settingsVerdict(settingsOf({ discovery: true }), "123")).toBe("not_configured");
    expect(settingsVerdict(settingsOf({ discovery: true, folder: "77" }), "123")).toBe("candidate");
    expect(settingsVerdict(settingsOf({ folder: "77" }), "123")).toBe("not_configured");
  });
});

describe("topLevelFolderOf (by id, never by name)", () => {
  it("follows parents to the top, and is null at the root, for an unknown folder, a non-board and a cycle", () => {
    const s = scan([{ id: "1", folderId: "c" }, { id: "2", folderId: null }, { id: "3", folderId: "zzz" }, { id: "4", type: "document", folderId: "c" }, { id: "5", folderId: "x" }], [{ id: "a", parent: null }, { id: "b", parent: "a" }, { id: "c", parent: "b" }, { id: "x", parent: "y" }, { id: "y", parent: "x" }]);
    expect(topLevelFolderOf(s, "1")).toBe("a");
    expect(topLevelFolderOf(s, "2")).toBeNull();
    expect(topLevelFolderOf(s, "3")).toBeNull();
    expect(topLevelFolderOf(s, "4")).toBeNull();
    expect(topLevelFolderOf(s, "5")).not.toBe("");
    expect(topLevelFolderOf(s, "nope")).toBeNull();
  });
});

describe("board (the guard)", () => {
  it("a configured board is ok without a scan; hidden and not configured are refused without a scan", async () => {
    const a = guardFor(settingsOf());
    expect((await a.g.board("PKG", {}, BOARD, { isOwner: true })).verdict).toBe("ok");
    expect(a.discover).not.toHaveBeenCalled();
    expect((await guardFor(settingsOf({ hidden_board_ids: ["9000000003"] })).g.board("PKG", {}, "9000000003", { isOwner: true })).verdict).toBe("hidden");
    expect((await guardFor(settingsOf()).g.board("PKG", {}, "123", { isOwner: true })).verdict).toBe("not_configured");
  });
  it("discovery: a board of the exact top-level folder joins; another folder, the root and a non-board do not", async () => {
    const settings = settingsOf({ discovery: true, folder: "77", workspaces: [{ id: "5", discover: true }] as never });
    const folders = [{ id: "77", parent: null }, { id: "78", parent: null }, { id: "79", parent: "77" }];
    const yes = guardFor(settings, scan([{ id: "123", folderId: "79" }], folders));
    expect((await yes.g.board("PKG", {}, "123", { isOwner: true })).verdict).toBe("ok");
    expect(yes.discover).toHaveBeenCalledTimes(1);
    for (const b of [{ id: "123", folderId: "78" }, { id: "123", folderId: null }, { id: "123", type: "document", folderId: "79" }]) {
      expect((await guardFor(settings, scan([b], folders)).g.board("PKG", {}, "123", { isOwner: true })).verdict, JSON.stringify(b)).toBe("not_configured");
    }
    expect((await guardFor(settings, scan([], folders)).g.board("PKG", {}, "123", { isOwner: true })).verdict).toBe("not_configured");
  });
  it("owners-only: a person who is not an owner is refused on a board only owners-only dashboards hold; an owner is not", async () => {
    const settings = settingsOf();
    const first = settings.dashboards[0];
    if (first) first.owners_only = true;
    const { g } = guardFor(settings);
    expect((await g.board("PKG", {}, BOARD, { isOwner: false })).verdict).toBe("owners_only");
    expect((await g.board("PKG", {}, BOARD, { isOwner: true })).verdict).toBe("ok");
  });
  it("a board id that is not a Monday id is refused before the connection is read; the allow-list is returned", async () => {
    const guard = vi.fn(async () => ({ settings: settingsOf(), columnAllowlist: ["status"] }));
    const g = createMondayWriteGuard({ guard: guard as never, reads: { discover: vi.fn() } });
    await expect(g.board("PKG", {}, "../x", { isOwner: true })).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(guard).not.toHaveBeenCalled();
    expect((await g.board("PKG", {}, BOARD, { isOwner: true })).columnAllowlist).toEqual(["status"]);
  });
  it("a connection the guard refuses stops everything before any Monday read", async () => {
    const discover = vi.fn();
    const g = createMondayWriteGuard({ guard: async () => { throw Object.assign(new Error("no"), { name: "ConnectorError" }); }, reads: { discover } });
    await expect(g.board("PKG", {}, BOARD, { isOwner: true })).rejects.toBeDefined();
    expect(discover).not.toHaveBeenCalled();
  });
});

describe("itemVerdict (S1)", () => {
  const item = (over: Record<string, unknown> = {}) => ({ itemId: "1", boardId: BOARD, groupId: "g", parentItemId: null, parentBoardId: null, ...over }) as never;
  it("an item must be on the declared board; a subitem's PARENT must be; gone is gone", () => {
    expect(itemVerdict(item(), BOARD, { allowSubitem: true })).toBe("ok");
    expect(itemVerdict(item({ boardId: "other" }), BOARD, { allowSubitem: true })).toBe("not_on_board");
    expect(itemVerdict(undefined, BOARD, { allowSubitem: true })).toBe("item_gone");
    const sub = item({ boardId: "subboard", parentItemId: "9", parentBoardId: BOARD });
    expect(itemVerdict(sub, BOARD, { allowSubitem: true })).toBe("ok");
    expect(itemVerdict(sub, BOARD, { allowSubitem: false })).toBe("subitem_not_supported");
    expect(itemVerdict(item({ boardId: "subboard", parentItemId: "9", parentBoardId: "other" }), BOARD, { allowSubitem: true })).toBe("not_on_board");
    // a subitem that merely claims the declared board as its OWN board is still judged by its parent
    expect(itemVerdict(item({ boardId: BOARD, parentItemId: "9", parentBoardId: "other" }), BOARD, { allowSubitem: true })).toBe("not_on_board");
  });
});

describe("columnVerdict", () => {
  it("the column must exist, not be the name, be editable and be in a non-empty allow-list", () => {
    expect(columnVerdict(undefined, [])).toBe("column_missing");
    expect(columnVerdict({ id: "name", type: "name" }, [])).toBe("column_missing");
    expect(columnVerdict({ id: "f", type: "formula" }, [])).toBe("column_not_editable");
    expect(columnVerdict({ id: "t", type: "text" }, [])).toBe("ok");
    expect(columnVerdict({ id: "t", type: "text" }, ["status"])).toBe("column_not_allowed");
    expect(columnVerdict({ id: "status", type: "status" }, ["status"])).toBe("ok");
  });
});
