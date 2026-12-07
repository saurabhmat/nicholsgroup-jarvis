// The Monday reads (T-378; spec 6.2): one function per operation over the guarded API client. Reads only. Every answer is parsed with a strict shape and projected to its allow-list (./shapes.ts).
// Paging is explicit (an explicit `limit`, a page cap), boards go in batches of at most 5 (a batch Monday refuses as too large is retried once as single-board queries), and a board that is missing from
// an answer, or that the token's user cannot read, is reported per board (`not_found`, `forbidden`) instead of failing the whole read (spec 6.5).
import type { LaneId } from "@nichols/core";
import { ConnectorError, isConnectorError } from "../contract/errors";
import type { MondayApi, MondayCallOptions } from "./api";
import { isComplexityTooBig, isCursorError } from "./errors";
import { ZodError } from "zod";
import {
  MONDAY_BOARDS_PER_QUERY,
  MONDAY_DISCOVER_BOARDS_PAGE,
  MONDAY_FOLDERS_PAGE,
  MONDAY_IDS_PER_QUERY,
  MONDAY_ITEMS_PAGE,
  MONDAY_MAX_ITEM_PAGES,
  MONDAY_MAX_SCAN_PAGES,
  MONDAY_UPDATES_LIMIT,
  MONDAY_USERS_PAGE,
} from "./constants";
import type { MondayUpdate, MondayUser, RawBoard, RawColumn } from "./pure";
import {
  parseBoardNames,
  parseBoardSchema,
  parseBoards,
  parseGroupItems,
  parseItemStates,
  parseNextGroupItems,
  parseSubitemsOf,
  parseFolders,
  parseItemPlaces,
  parseMe,
  parseNextItems,
  parseSubitemColumns,
  parseUpdates,
  parseUsers,
  parseWorkspaceBoards,
  type BoardSchema,
  type ComplexityState,
  type ItemPlace,
  type ItemState,
  type LookupItem,
  type MeAnswer,
} from "./shapes";

export type ReadOptions = Pick<MondayCallOptions, "signal" | "meter">;
/** `unreadable`: the board came back without its items twice, or is too large for one query on its own. */
export type BoardProblem = "not_found" | "forbidden" | "unreadable";
export type BoardsResult = {
  boards: Map<string, RawBoard>;
  /** Boards asked for that did not come back, and why. */
  problems: Map<string, BoardProblem>;
  /** Boards whose items were cut at the page cap (or whose paging cursor was refused midway). */
  truncated: Set<string>;
  /** Items of a board that failed the strict shape and were left out (the number only, never the content). */
  dropped: Map<string, number>;
  /** The newest complexity reading of the answers (spec 7.3 budget awareness). */
  complexity: ComplexityState | null;
};
export type ScanResult = { folders: { id: string; name: string; parent: string | null }[]; boards: { id: string; name: string; type: string | null; folderId: string | null }[] };

export interface MondayReads {
  /** `monday.me`: the token's user and the account. */
  me(laneId: LaneId, conn: unknown, o?: ReadOptions): Promise<MeAnswer>;
  /** `monday.users`: active users, `id` and `name` only, paged. */
  users(laneId: LaneId, conn: unknown, o?: ReadOptions): Promise<MondayUser[]>;
  /** `monday.discover`: the folders and active boards of the given workspaces, paged. */
  discover(laneId: LaneId, conn: unknown, workspaceIds: readonly string[], o?: ReadOptions): Promise<ScanResult>;
  /** `monday.board_names`: the active boards among `ids` with their live names (a board not returned is gone or not visible). */
  boardNames(laneId: LaneId, conn: unknown, ids: readonly string[], o?: ReadOptions): Promise<{ id: string; name: string }[]>;
  /** `monday.boards` + `monday.next_items`: the boards with every item (paged). */
  boards(laneId: LaneId, conn: unknown, ids: readonly string[], o?: ReadOptions): Promise<BoardsResult>;
  /** `monday.subitem_columns`: the columns of a subitems board. */
  subitemColumns(laneId: LaneId, conn: unknown, boardId: string, o?: ReadOptions): Promise<RawColumn[]>;
  /** `monday.item_place`: the board, group and parent of items. */
  itemPlaces(laneId: LaneId, conn: unknown, itemIds: readonly string[], o?: ReadOptions): Promise<ItemPlace[]>;
  /** `monday.updates`: the newest comments of one item, as plain text. */
  updates(laneId: LaneId, conn: unknown, itemId: string, o?: ReadOptions): Promise<MondayUpdate[]>;
  /** `monday.item_state` (T-381): items with their name, state, place and cells (up to 100 ids). An id Monday does not return is absent from the answer. */
  itemStates(laneId: LaneId, conn: unknown, itemIds: readonly string[], o?: ReadOptions): Promise<ItemState[]>;
  /** `monday.board_schema` (T-381): the live columns and groups of one board, or null when Monday returns no such board. */
  boardSchema(laneId: LaneId, conn: unknown, boardId: string, o?: ReadOptions): Promise<BoardSchema | null>;
  /** `monday.group_items` (T-381): the items of one group (first page, then at most `maxPages - 1` more), for the lookup after an unknown create. `complete` is false when the pages were cut. */
  groupItems(laneId: LaneId, conn: unknown, boardId: string, groupId: string, o?: ReadOptions): Promise<{ items: LookupItem[]; complete: boolean }>;
  /** `monday.subitems_of` (T-381): the subitems of one item; `found` is false when Monday returns no such item. */
  subitemsOf(laneId: LaneId, conn: unknown, itemId: string, o?: ReadOptions): Promise<{ found: boolean; items: LookupItem[] }>;
}

/** Pages followed by a lookup (a page is 100 items). */
export const MONDAY_LOOKUP_PAGES = 5;

const ID = /^[1-9][0-9]{0,19}$/;
const refuse = (m: string) => new ConnectorError({ kind: "invalid_input", message: m });
const ids = (list: readonly string[], max: number): string[] => {
  if (!Array.isArray(list) || list.length > max || list.some((i) => typeof i !== "string" || !ID.test(i))) throw refuse("A Monday id is not valid");
  return [...new Set(list)];
};
const chunks = <T>(list: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
};

/** Failures that are about the thing asked for (a board), not about the connection or the account. */
const boardProblemOf = (e: unknown): BoardProblem | null => (isConnectorError(e) ? (e.info.kind === "forbidden" ? "forbidden" : e.info.kind === "not_found" ? "not_found" : null) : null);

export function createMondayReads(api: MondayApi): MondayReads {
  const call = (laneId: LaneId, conn: unknown, op: Parameters<MondayApi["query"]>[2], vars: Record<string, unknown>, o: ReadOptions | undefined, scoped = false) =>
    api.query(laneId, conn, op, vars, { ...(o?.signal ? { signal: o.signal } : {}), ...(o?.meter ? { meter: o.meter } : {}), scoped });

  /** A call that is not about one board: any error left in a partial answer is an error of the call. */
  const whole = async (laneId: LaneId, conn: unknown, op: Parameters<MondayApi["query"]>[2], vars: Record<string, unknown>, o?: ReadOptions) => {
    const ans = await call(laneId, conn, op, vars, o);
    const bad = ans.errors.find((e) => e.class === "denied" || e.class === "other" || e.class === "not_found");
    if (bad) throw new ConnectorError({ kind: bad.class === "denied" ? "reconnect_required" : "provider_error", message: bad.class === "denied" ? "Monday needs a new token" : "Monday could not complete the request", http_status: bad.status ?? 200, provider_error_code: bad.code });
    return ans;
  };

  /** One `boards` query for `batch`: the boards that came back and the error items that came with the answer. */
  async function boardsOnce(laneId: LaneId, conn: unknown, batch: string[], o: ReadOptions | undefined) {
    const ans = await call(laneId, conn, "boards", { ids: batch, limit: MONDAY_ITEMS_PAGE }, o, true);
    return { read: parseBoards(ans.data), errors: ans.errors };
  }

  async function readBatch(laneId: LaneId, conn: unknown, batch: string[], o: ReadOptions | undefined, out: BoardsResult, cursors: Map<string, string | null>, retried = false): Promise<void> {
    let result: Awaited<ReturnType<typeof boardsOnce>>;
    try {
      result = await boardsOnce(laneId, conn, batch, o);
    } catch (e) {
      const problem = boardProblemOf(e);
      const tooBig = isConnectorError(e) && isComplexityTooBig(e.info.provider_error_code);
      if (batch.length > 1 && (problem !== null || tooBig)) {
        for (const id of batch) await readBatch(laneId, conn, [id], o, out, cursors);
        return;
      }
      if (batch.length === 1 && (problem !== null || tooBig)) {
        // One board that cannot be read (refused to the token's user, gone, or too large for a query of its own) is a problem of that board, not of the dashboard.
        out.problems.set(batch[0] as string, problem ?? "unreadable");
        return;
      }
      throw e;
    }
    for (const b of result.read.boards) {
      if (!b.hasPage && result.errors.length > 0) {
        // The answer carried errors and this board has no items: not an empty board. Ask for it once more alone; if that fails too it is a problem of that board (never cached as empty).
        if (retried) out.problems.set(b.board.id, "unreadable");
        else await readBatch(laneId, conn, [b.board.id], o, out, cursors, true);
        continue;
      }
      out.boards.set(b.board.id, b.board);
      cursors.set(b.board.id, b.cursor);
      if (b.dropped > 0) out.dropped.set(b.board.id, (out.dropped.get(b.board.id) ?? 0) + b.dropped);
    }
    if (result.read.complexity) out.complexity = result.read.complexity;
    const missing = batch.filter((id) => !out.boards.has(id) && !out.problems.has(id));
    if (missing.length === 0) return;
    if (batch.length === 1) {
      // The one board did not come back: refused to the token's user, or gone (Monday leaves out a board that does not exist without an error).
      out.problems.set(batch[0] as string, result.errors.some((e) => e.class === "denied") ? "forbidden" : "not_found");
      return;
    }
    if (result.errors.length === 0) {
      for (const id of missing) out.problems.set(id, "not_found");
      return;
    }
    // An error came with a partial answer: ask for the missing boards one by one so each gets its own reason.
    for (const id of missing) await readBatch(laneId, conn, [id], o, out, cursors, retried);
  }

  return {
    async me(laneId, conn, o) {
      return parseMe((await whole(laneId, conn, "me", {}, o)).data);
    },

    async users(laneId, conn, o) {
      const all: MondayUser[] = [];
      let op: "users" | "usersPlain" = "users";
      for (let page = 1; page <= MONDAY_MAX_SCAN_PAGES; page++) {
        let batch: MondayUser[];
        try {
          batch = parseUsers((await whole(laneId, conn, op, { limit: MONDAY_USERS_PAGE, page }, o)).data);
        } catch (e) {
          // The filtered form was refused as a malformed query (an argument spelling): once, without the filter.
          if (op === "users" && page === 1 && isConnectorError(e) && e.info.kind === "provider_error") {
            op = "usersPlain";
            batch = parseUsers((await whole(laneId, conn, op, { limit: MONDAY_USERS_PAGE, page }, o)).data);
          } else throw e;
        }
        all.push(...batch);
        if (batch.length < MONDAY_USERS_PAGE) break;
      }
      const seen = new Set<string>();
      return all.filter((u) => (seen.has(u.id) ? false : (seen.add(u.id), true))).sort((a, b) => a.name.localeCompare(b.name));
    },

    async discover(laneId, conn, workspaceIds, o) {
      const ws = ids(workspaceIds, 10);
      const folders: ScanResult["folders"] = [];
      const boards: ScanResult["boards"] = [];
      if (ws.length === 0) return { folders, boards };
      for (let page = 1; page <= MONDAY_MAX_SCAN_PAGES; page++) {
        const got = parseFolders((await whole(laneId, conn, "folders", { ws, limit: MONDAY_FOLDERS_PAGE, page }, o)).data);
        folders.push(...got);
        if (got.length < MONDAY_FOLDERS_PAGE) break;
      }
      for (let page = 1; page <= MONDAY_MAX_SCAN_PAGES; page++) {
        const got = parseWorkspaceBoards((await whole(laneId, conn, "workspaceBoards", { ws, limit: MONDAY_DISCOVER_BOARDS_PAGE, page }, o)).data);
        boards.push(...got);
        if (got.length < MONDAY_DISCOVER_BOARDS_PAGE) break;
      }
      return { folders, boards };
    },

    async boardNames(laneId, conn, boardIds, o) {
      const out: { id: string; name: string }[] = [];
      for (const batch of chunks(ids(boardIds, 5000), MONDAY_IDS_PER_QUERY)) {
        out.push(...parseBoardNames((await whole(laneId, conn, "boardNames", { ids: batch, limit: MONDAY_IDS_PER_QUERY }, o)).data));
      }
      return out;
    },

    async boards(laneId, conn, boardIds, o) {
      const out: BoardsResult = { boards: new Map(), problems: new Map(), truncated: new Set(), dropped: new Map(), complexity: null };
      const cursors = new Map<string, string | null>();
      for (const batch of chunks(ids(boardIds, 500), MONDAY_BOARDS_PER_QUERY)) await readBatch(laneId, conn, batch, o, out, cursors);
      // The remaining pages of each board, one after another.
      for (const [id, first] of cursors) {
        let cursor = first;
        const board = out.boards.get(id);
        for (let page = 1; cursor && board; page++) {
          if (page >= MONDAY_MAX_ITEM_PAGES) {
            out.truncated.add(id);
            break;
          }
          let next: ReturnType<typeof parseNextItems>;
          try {
            next = parseNextItems((await whole(laneId, conn, "nextItems", { cursor, limit: MONDAY_ITEMS_PAGE }, o)).data);
          } catch (e) {
            // A cursor Monday refuses midway (expired) or an answer of the wrong shape: keep what was read and say the board is cut.
            if ((isConnectorError(e) && isCursorError(e.info.provider_error_code)) || e instanceof ZodError) {
              out.truncated.add(id);
              break;
            }
            throw e;
          }
          if (next.dropped > 0) out.dropped.set(id, (out.dropped.get(id) ?? 0) + next.dropped);
          board.items.push(...next.items);
          if (next.complexity) out.complexity = next.complexity;
          cursor = next.cursor;
        }
      }
      return out;
    },

    async subitemColumns(laneId, conn, boardId, o) {
      const [id] = ids([boardId], 1);
      return parseSubitemColumns((await whole(laneId, conn, "subitemColumns", { ids: [id] }, o)).data).filter((c) => c.type !== "name");
    },

    async itemPlaces(laneId, conn, itemIds, o) {
      const out: ItemPlace[] = [];
      for (const batch of chunks(ids(itemIds, 500), MONDAY_IDS_PER_QUERY)) out.push(...parseItemPlaces((await whole(laneId, conn, "itemPlace", { ids: batch, limit: batch.length }, o)).data));
      return out;
    },

    async updates(laneId, conn, itemId, o) {
      const [id] = ids([itemId], 1);
      return parseUpdates((await whole(laneId, conn, "updates", { ids: [id], limit: MONDAY_UPDATES_LIMIT }, o)).data);
    },

    async itemStates(laneId, conn, itemIds, o) {
      const list = ids(itemIds, MONDAY_IDS_PER_QUERY);
      if (list.length === 0) return [];
      return parseItemStates((await whole(laneId, conn, "itemState", { ids: list, limit: list.length }, o)).data);
    },

    async boardSchema(laneId, conn, boardId, o) {
      const [id] = ids([boardId], 1);
      return parseBoardSchema((await whole(laneId, conn, "boardSchema", { ids: [id] }, o)).data);
    },

    async groupItems(laneId, conn, boardId, groupId, o) {
      const [board] = ids([boardId], 1);
      if (typeof groupId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(groupId)) throw refuse("A Monday group id is not valid");
      let page = parseGroupItems((await whole(laneId, conn, "groupItems", { ids: [board], group: [groupId], limit: MONDAY_ITEMS_PAGE }, o)).data);
      const items = [...page.items];
      for (let n = 1; page.cursor !== null && n < MONDAY_LOOKUP_PAGES; n++) {
        page = parseNextGroupItems((await whole(laneId, conn, "nextGroupItems", { cursor: page.cursor, limit: MONDAY_ITEMS_PAGE }, o)).data);
        items.push(...page.items);
      }
      return { items, complete: page.cursor === null };
    },

    async subitemsOf(laneId, conn, itemId, o) {
      const [id] = ids([itemId], 1);
      return parseSubitemsOf((await whole(laneId, conn, "subitemsOf", { ids: [id], limit: 1 }, o)).data);
    },
  };
}
