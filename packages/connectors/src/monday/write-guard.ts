// The live write guard of a Monday edit (T-381; docs/specs/tasks-monday.md 9.5 items 8 and 9, 13.4). The token can see far more boards than a company's settings list; nothing else may be written.
// Run twice: by the approvals module's one user step (through the connector's read side, before anything is proposed) and again by the writer at execute time, with the company's CURRENT settings.
//   board    : not hidden; on a dashboard of THIS company's settings, or joined one by discovery with the exact folder check (the board's TOP-LEVEL folder id equals the dashboard's `folder_id`, a board of
//              type `board` found in a scanned workspace, spec 5.2); and when every dashboard that holds it is `owners_only`, the person must be an owner.
//   item     : the item (or, for a subitem, its parent) lives on the declared board: Monday's `create_update`, `move_item_to_group` and `create_subitem` take only an item id and ignore the board, so the
//              place of the item is read and compared with the declared board BEFORE anything is sent (T-381 security review S1), for every type.
//   column   : exists on the item's own board, its type is editable (spec 9.1), and it is in `approvals.monday_column_allowlist` when that list is not empty.
// Everything Monday returns is data: it is compared with ids, never used as a path or a query (rule 9). The verdicts are fixed codes: no id, name or value is in any message.
import type { LaneId } from "@nichols/core";
import type { MondayConfig } from "@nichols/core/lane-config";
import { ConnectorError } from "../contract/errors";
import { configuredBoardIds, scannedWorkspaces } from "./discovery";
import type { MondayGuard } from "./guard";
import type { MondayReads, ScanResult } from "./reader";
import type { ItemPlace } from "./shapes";
import { isEditableType } from "./values";

export type BoardVerdict = "ok" | "not_enabled" | "hidden" | "not_configured" | "owners_only";
export type ItemVerdict = "ok" | "item_gone" | "not_on_board" | "subitem_not_supported";
export type ColumnVerdict = "ok" | "column_missing" | "column_not_editable" | "column_not_allowed";

type Boards = Pick<MondayConfig, "dashboards" | "hidden_board_ids" | "discovery" | "workspaces">;

/** The dashboards of the settings that hold the board by configuration. */
const holding = (s: Pick<MondayConfig, "dashboards">, boardId: string) => s.dashboards.filter((d) => d.sections.some((sec) => sec.companies.some((c) => c.boards.some((b) => b.id === boardId))));

/** The top-level folder id of a board in a scan, by following parents (never by name), or null (root, unknown folder, or a cycle). */
export function topLevelFolderOf(scan: ScanResult, boardId: string): string | null {
  const board = scan.boards.find((b) => b.id === boardId);
  if (!board || board.type !== "board") return null;
  const folders = new Map(scan.folders.map((f) => [f.id, f]));
  let top: string | null = null;
  const seen = new Set<string>();
  for (let f = board.folderId; f !== null && folders.has(f) && !seen.has(f); f = folders.get(f)?.parent ?? null) {
    seen.add(f);
    top = f;
  }
  return top;
}

/**
 * The settings-only part of the board check. `candidate` means the board is not configured but the company has discovery on and at least one dashboard folder: the exact folder check needs a scan
 * (`boardVerdict` makes it). Mirrors `act.monday_board_ok` in the database, which cannot make the folder check.
 */
export function settingsVerdict(s: Boards, boardId: string): "configured" | "candidate" | "hidden" | "not_configured" {
  if (s.hidden_board_ids.includes(boardId)) return "hidden";
  if (configuredBoardIds(s).includes(boardId)) return "configured";
  if (s.discovery && s.dashboards.some((d) => d.folder_id !== null)) return "candidate";
  return "not_configured";
}

export type WriteGuardDeps = { guard: MondayGuard; reads: Pick<MondayReads, "discover"> };
export type WriteGuardCall = { isOwner: boolean; meter?: () => void; signal?: AbortSignal };
export type BoardGuardResult = { verdict: BoardVerdict; settings: MondayConfig | null; columnAllowlist: readonly string[] };

export interface MondayWriteGuard {
  /** The board check of 9.5 item 8 for THIS company's current settings. Throws the guard's own ConnectorError for a connection that is not usable (nothing is read from Monday then). */
  board(laneId: LaneId, conn: unknown, boardId: string, call: WriteGuardCall): Promise<BoardGuardResult>;
}

export function createMondayWriteGuard(deps: WriteGuardDeps): MondayWriteGuard {
  return {
    async board(laneId, conn, boardId, call) {
      if (typeof boardId !== "string" || !/^[1-9][0-9]{0,19}$/.test(boardId)) throw new ConnectorError({ kind: "invalid_input", message: "A Monday id is not valid" });
      const g = await deps.guard(laneId, conn); // connection row, status, monday.enabled: before any read of Monday
      const settings = g.settings;
      const columnAllowlist = g.columnAllowlist;
      const v = settingsVerdict(settings, boardId);
      if (v === "hidden" || v === "not_configured") return { verdict: v, settings, columnAllowlist };
      let dashboards = holding(settings, boardId);
      if (v === "candidate") {
        // The exact folder check: the board is in a scanned workspace and its TOP-LEVEL folder is a dashboard's folder (never matched by name).
        const workspaces = scannedWorkspaces(settings);
        if (workspaces.length === 0) return { verdict: "not_configured", settings, columnAllowlist };
        const scan = await deps.reads.discover(laneId, conn, workspaces, { ...(call.meter ? { meter: call.meter } : {}), ...(call.signal ? { signal: call.signal } : {}) });
        const top = topLevelFolderOf(scan, boardId);
        dashboards = top === null ? [] : settings.dashboards.filter((d) => d.folder_id === top);
        if (dashboards.length === 0) return { verdict: "not_configured", settings, columnAllowlist };
      }
      if (dashboards.length > 0 && dashboards.every((d) => d.owners_only) && !call.isOwner) return { verdict: "owners_only", settings, columnAllowlist };
      return { verdict: "ok", settings, columnAllowlist };
    },
  };
}

/**
 * S1: the item (or parent) named by an action must live on the declared board. A normal item's own board is the declared board; a subitem lives on its subitems board and its PARENT's board is the
 * declared one. `place` is what Monday says now; no place at all means the item is gone.
 */
export function itemVerdict(place: ItemPlace | undefined, declaredBoardId: string, o: { allowSubitem: boolean }): ItemVerdict {
  if (!place) return "item_gone";
  if (place.parentItemId !== null) {
    if (!o.allowSubitem) return "subitem_not_supported";
    return place.parentBoardId === declaredBoardId ? "ok" : "not_on_board";
  }
  return place.boardId === declaredBoardId ? "ok" : "not_on_board";
}

/** 9.5 item 9 for one column of the item's own board. */
export function columnVerdict(column: { id: string; type: string } | undefined, allowlist: readonly string[]): ColumnVerdict {
  if (!column || column.type === "name") return "column_missing";
  if (!isEditableType(column.type)) return "column_not_editable";
  if (allowlist.length > 0 && !allowlist.includes(column.id)) return "column_not_allowed";
  return "ok";
}
