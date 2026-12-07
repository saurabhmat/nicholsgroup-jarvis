// Strict Zod shapes of each Monday answer, projected to an allow-list (T-378; spec 6.2): a field that is not named here is dropped by the parse, a field of the wrong type fails it. Ids are digit strings, a
// column or group id is a short token, text is cleaned (no control characters) and cut. Nothing from an answer is trusted beyond these shapes (rule 9).
import { z } from "zod";
import { cleanLine, cleanText, safeColor, SLUG, type MondayCell, type MondayGroup, type RawBoard, type RawColumn, type RawItem } from "./pure";

const digits = z.union([z.string(), z.number()]).transform((v) => String(v)).pipe(z.string().regex(/^[0-9]{1,20}$/));
/** Ids that Monday sends back may be negative where a system user is the creator (Monday uses one): the digit rule is for ids WE send. */
const signedDigits = z.union([z.string(), z.number()]).transform((v) => String(v)).pipe(z.string().regex(/^-?[0-9]{1,20}$/));
const token = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const text = (max: number) => z.string().transform((v) => cleanLine(v, max));
const maybeText = (max: number) => z.string().nullish().transform((v) => (v == null ? null : cleanText(v, max)));

export const meShape = z.object({
  me: z.object({ id: digits, name: text(200) }),
  account: z.object({ id: digits, slug: z.string().nullish().transform((s) => (typeof s === "string" && SLUG.test(s) ? s : null)) }),
});
export type MeAnswer = { userId: string; userName: string; accountId: string; slug: string | null };
export const parseMe = (data: unknown): MeAnswer => {
  const m = meShape.parse(data);
  return { userId: m.me.id, userName: m.me.name, accountId: m.account.id, slug: m.account.slug };
};

const userShape = z.object({ id: digits, name: text(200) });
export const usersShape = z.object({ users: z.array(userShape.nullable()).nullish() });

const folderShape = z.object({ id: digits, name: text(200), parent: z.object({ id: digits }).nullish() });
export const foldersShape = z.object({ folders: z.array(folderShape.nullable()).nullish() });
const scanBoardShape = z.object({ id: digits, name: text(200), type: z.string().nullish(), board_folder_id: digits.nullish() });
export const workspaceBoardsShape = z.object({ boards: z.array(scanBoardShape.nullable()).nullish() });
export const boardNamesShape = z.object({ boards: z.array(z.object({ id: digits, name: text(200) }).nullable()).nullish() });

const columnShape = z.object({ id: token, title: text(200), type: z.string().regex(/^[\x21-\x7e]{1,60}$/), settings: z.unknown().optional() });
const groupShape = z.object({ id: token, title: text(200), color: z.string().nullish().transform((c) => safeColor(c)) });

/** A column value is kept as the text Monday shows plus the parsed JSON value (needed by editors later); an oversized or unparsable value is dropped to null. */
const MAX_VALUE_BYTES = 16 * 1024;
const cellShape = z.object({ id: token, text: z.string().nullish(), value: z.unknown().optional() }).transform((c): { id: string; cell: MondayCell } => {
  let value: unknown = null;
  if (typeof c.value === "string" && c.value !== "") {
    if (c.value.length <= MAX_VALUE_BYTES) {
      try {
        value = JSON.parse(c.value);
      } catch {
        value = null;
      }
    }
  } else if (c.value !== undefined && c.value !== null && JSON.stringify(c.value).length <= MAX_VALUE_BYTES) value = c.value;
  return { id: c.id, cell: { text: c.text == null ? null : cleanText(c.text, 2000), value } };
});

type RawItemIn = { id: string; name: string; updated_at?: string | null; group?: { id: string } | null; column_values?: { id: string; cell: MondayCell }[] | null; subitems?: RawItemIn[] | null };
const itemBase = z.object({
  id: digits,
  name: text(500),
  updated_at: z.string().nullish(),
  group: z.object({ id: token }).nullish(),
  column_values: z.array(cellShape).nullish(),
});
const subitemShape = itemBase;
const itemShape = itemBase.extend({ subitems: z.array(subitemShape.nullable()).nullish() });

function toRawItem(i: RawItemIn): RawItem {
  const values: Record<string, MondayCell> = {};
  for (const v of i.column_values ?? []) values[v.id] = v.cell;
  return {
    id: i.id,
    name: i.name,
    updatedAt: typeof i.updated_at === "string" ? i.updated_at.slice(0, 40) : "",
    groupId: i.group?.id ?? "",
    values,
    subitems: (i.subitems ?? []).filter((s): s is RawItemIn => s !== null).map(toRawItem),
  };
}

const itemsPageShape = z.object({ cursor: z.string().max(2000).nullish(), items: z.array(z.unknown()).nullish() });
export type ItemsPage = { cursor: string | null; items: RawItem[]; /** Items that failed the strict shape and were left out (counted, never shown). */ dropped: number };
const pageOf = (p: z.infer<typeof itemsPageShape> | null | undefined): ItemsPage => {
  const items: RawItem[] = [];
  let dropped = 0;
  for (const raw of p?.items ?? []) {
    if (raw === null) continue;
    const parsed = itemShape.safeParse(raw);
    if (parsed.success) items.push(toRawItem(parsed.data as RawItemIn));
    else dropped += 1;
  }
  return { cursor: p?.cursor ? p.cursor : null, items, dropped };
};

export const complexityShape = z.object({ before: z.number().nullish(), after: z.number().nullish(), reset_in_x_seconds: z.number().nullish() }).nullish();
export type ComplexityState = { before: number | null; after: number | null; resetInSeconds: number | null };
export const complexityOf = (c: z.infer<typeof complexityShape>): ComplexityState | null =>
  c ? { before: c.before ?? null, after: c.after ?? null, resetInSeconds: c.reset_in_x_seconds ?? null } : null;

export const boardsShape = z.object({
  complexity: complexityShape,
  boards: z
    .array(
      z
        .object({
          id: digits,
          name: text(200),
          columns: z.array(columnShape.nullable()).nullish(),
          groups: z.array(groupShape.nullable()).nullish(),
          items_page: itemsPageShape.nullish(),
        })
        .nullable(),
    )
    .nullish(),
});
export type BoardRead = { board: RawBoard; cursor: string | null; complexity: ComplexityState | null; /** The answer carried an `items_page` for this board (a board with errors may come without one). */ hasPage: boolean; dropped: number };
export function parseBoards(data: unknown): { boards: BoardRead[]; complexity: ComplexityState | null } {
  const d = boardsShape.parse(data);
  const complexity = complexityOf(d.complexity);
  const boards = (d.boards ?? []).filter((b): b is NonNullable<typeof b> => b !== null).map((b) => {
    const page = pageOf(b.items_page);
    const columns: RawColumn[] = (b.columns ?? []).filter((c): c is NonNullable<typeof c> => c !== null).map((c) => ({ id: c.id, title: c.title, type: c.type, settings: c.settings ?? null }));
    const groups: MondayGroup[] = (b.groups ?? []).filter((g): g is NonNullable<typeof g> => g !== null).map((g) => ({ id: g.id, title: g.title, color: g.color }));
    return { board: { id: b.id, name: b.name, columns, groups, items: page.items }, cursor: page.cursor, complexity, hasPage: b.items_page != null, dropped: page.dropped };
  });
  return { boards, complexity };
}

export const nextItemsShape = z.object({ complexity: complexityShape, next_items_page: itemsPageShape.nullish() });
export function parseNextItems(data: unknown): ItemsPage & { complexity: ComplexityState | null } {
  const d = nextItemsShape.parse(data);
  return { ...pageOf(d.next_items_page), complexity: complexityOf(d.complexity) };
}

export const subitemColumnsShape = z.object({ boards: z.array(z.object({ id: digits, columns: z.array(columnShape.nullable()).nullish() }).nullable()).nullish() });
export function parseSubitemColumns(data: unknown): RawColumn[] {
  const b = subitemColumnsShape.parse(data).boards?.find((x) => x !== null);
  return (b?.columns ?? []).filter((c): c is NonNullable<typeof c> => c !== null).map((c) => ({ id: c.id, title: c.title, type: c.type, settings: c.settings ?? null }));
}

export const itemPlaceShape = z.object({
  items: z
    .array(
      z
        .object({
          id: digits,
          board: z.object({ id: digits }).nullish(),
          group: z.object({ id: token }).nullish(),
          parent_item: z.object({ id: digits, board: z.object({ id: digits }).nullish() }).nullish(),
        })
        .nullable(),
    )
    .nullish(),
});
export type ItemPlace = { itemId: string; boardId: string | null; groupId: string | null; parentItemId: string | null; parentBoardId: string | null };
export function parseItemPlaces(data: unknown): ItemPlace[] {
  return (itemPlaceShape.parse(data).items ?? [])
    .filter((i): i is NonNullable<typeof i> => i !== null)
    .map((i) => ({ itemId: i.id, boardId: i.board?.id ?? null, groupId: i.group?.id ?? null, parentItemId: i.parent_item?.id ?? null, parentBoardId: i.parent_item?.board?.id ?? null }));
}

export const updatesShape = z.object({
  items: z
    .array(
      z
        .object({
          id: digits,
          updates: z.array(z.object({ id: digits, text_body: maybeText(10_000), created_at: z.string().nullish(), creator: z.object({ id: signedDigits, name: text(200) }).nullish() }).nullable()).nullish(),
        })
        .nullable(),
    )
    .nullish(),
});
export function parseUpdates(data: unknown): { id: string; text: string; createdAt: string; creator: { id: string; name: string } | null }[] {
  const item = updatesShape.parse(data).items?.find((i) => i !== null);
  return (item?.updates ?? [])
    .filter((u): u is NonNullable<typeof u> => u !== null)
    .map((u) => ({ id: u.id, text: u.text_body ?? "", createdAt: typeof u.created_at === "string" ? u.created_at.slice(0, 40) : "", creator: u.creator ? { id: u.creator.id, name: u.creator.name } : null }));
}

export const parseUsers = (data: unknown): { id: string; name: string }[] =>
  (usersShape.parse(data).users ?? []).filter((u): u is NonNullable<typeof u> => u !== null).map((u) => ({ id: u.id, name: u.name }));
export const parseFolders = (data: unknown): { id: string; name: string; parent: string | null }[] =>
  (foldersShape.parse(data).folders ?? []).filter((f): f is NonNullable<typeof f> => f !== null).map((f) => ({ id: f.id, name: f.name, parent: f.parent?.id ?? null }));
export const parseWorkspaceBoards = (data: unknown): { id: string; name: string; type: string | null; folderId: string | null }[] =>
  (workspaceBoardsShape.parse(data).boards ?? []).filter((b): b is NonNullable<typeof b> => b !== null).map((b) => ({ id: b.id, name: b.name, type: b.type ?? null, folderId: b.board_folder_id ?? null }));
export const parseBoardNames = (data: unknown): { id: string; name: string }[] =>
  (boardNamesShape.parse(data).boards ?? []).filter((b): b is NonNullable<typeof b> => b !== null).map((b) => ({ id: b.id, name: b.name }));


// ---- T-381: the reads of the write side (same rules: strict shape, allow-list, text cleaned)
const columnId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const instant = z.string().nullish().transform((v) => (typeof v === "string" ? v.slice(0, 40) : null));
export const itemStateShape = z.object({
  items: z
    .array(
      z
        .object({
          id: digits,
          name: maybeText(1000),
          state: z.string().nullish(),
          group: z.object({ id: token }).nullish(),
          board: z.object({ id: digits }).nullish(),
          parent_item: z.object({ id: digits, board: z.object({ id: digits }).nullish() }).nullish(),
          column_values: z.array(z.object({ id: columnId, text: maybeText(20_000), value: z.string().nullish() }).nullable()).nullish(),
        })
        .nullable(),
    )
    .nullish(),
});
export type ItemCell = { text: string | null; value: unknown };
export type ItemState = {
  id: string;
  name: string;
  state: string | null;
  boardId: string | null;
  groupId: string | null;
  parentItemId: string | null;
  parentBoardId: string | null;
  cells: Map<string, ItemCell>;
};
const parseJson = (v: string | null | undefined): unknown => {
  if (v == null || v === "") return null;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return null;
  }
};
export function parseItemStates(data: unknown): ItemState[] {
  return (itemStateShape.parse(data).items ?? [])
    .filter((i): i is NonNullable<typeof i> => i !== null)
    .map((i) => ({
      id: i.id,
      name: i.name ?? "",
      state: i.state ?? null,
      boardId: i.board?.id ?? null,
      groupId: i.group?.id ?? null,
      parentItemId: i.parent_item?.id ?? null,
      parentBoardId: i.parent_item?.board?.id ?? null,
      cells: new Map((i.column_values ?? []).filter((c): c is NonNullable<typeof c> => c !== null).map((c) => [c.id, { text: c.text, value: parseJson(c.value) }] as const)),
    }));
}

export const boardSchemaShape = z.object({
  boards: z
    .array(z.object({ id: digits, columns: z.array(z.object({ id: columnId, title: text(200), type: z.string().max(64), settings: z.unknown().optional() }).nullable()).nullish(), groups: z.array(z.object({ id: token, title: text(200) }).nullable()).nullish() }).nullable())
    .nullish(),
});
export type BoardSchema = { id: string; columns: RawColumn[]; groups: { id: string; title: string }[] };
export function parseBoardSchema(data: unknown): BoardSchema | null {
  const b = boardSchemaShape.parse(data).boards?.find((x) => x !== null);
  if (!b) return null;
  return {
    id: b.id,
    columns: (b.columns ?? []).filter((c): c is NonNullable<typeof c> => c !== null).map((c) => ({ id: c.id, title: c.title, type: c.type, settings: c.settings ?? null })),
    groups: (b.groups ?? []).filter((g): g is NonNullable<typeof g> => g !== null),
  };
}

const lookupItem = z.object({ id: digits, name: maybeText(1000), state: z.string().nullish(), created_at: instant, creator_id: z.union([z.string(), z.number()]).nullish(), group: z.object({ id: token }).nullish() });
export type LookupItem = { id: string; name: string; state: string | null; createdAt: string | null; creatorId: string | null; groupId: string | null };
const lookupOf = (i: z.infer<typeof lookupItem>): LookupItem => ({ id: i.id, name: i.name ?? "", state: i.state ?? null, createdAt: i.created_at, creatorId: i.creator_id == null ? null : String(i.creator_id), groupId: i.group?.id ?? null });
export const groupItemsShape = z.object({
  boards: z.array(z.object({ groups: z.array(z.object({ id: token, items_page: z.object({ cursor: z.string().nullish(), items: z.array(lookupItem.nullable()).nullish() }).nullish() }).nullable()).nullish() }).nullable()).nullish(),
});
export type LookupPage = { items: LookupItem[]; cursor: string | null };
export function parseGroupItems(data: unknown): LookupPage {
  const g = groupItemsShape.parse(data).boards?.find((b) => b !== null)?.groups?.find((x) => x !== null);
  return { items: (g?.items_page?.items ?? []).filter((i): i is NonNullable<typeof i> => i !== null).map(lookupOf), cursor: g?.items_page?.cursor ?? null };
}
export const nextGroupItemsShape = z.object({ next_items_page: z.object({ cursor: z.string().nullish(), items: z.array(lookupItem.nullable()).nullish() }).nullish() });
export function parseNextGroupItems(data: unknown): LookupPage {
  const p = nextGroupItemsShape.parse(data).next_items_page;
  return { items: (p?.items ?? []).filter((i): i is NonNullable<typeof i> => i !== null).map(lookupOf), cursor: p?.cursor ?? null };
}
export const subitemsOfShape = z.object({ items: z.array(z.object({ id: digits, subitems: z.array(lookupItem.nullable()).nullish() }).nullable()).nullish() });
export function parseSubitemsOf(data: unknown): { found: boolean; items: LookupItem[] } {
  const it = subitemsOfShape.parse(data).items?.find((i) => i !== null);
  return { found: it !== undefined, items: (it?.subitems ?? []).filter((i): i is NonNullable<typeof i> => i !== null).map(lookupOf) };
}
