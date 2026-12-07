// The exact target and payload of each Monday write action (T-381; docs/specs/tasks-monday.md 9.1). One definition for the writer, the reconciler and the approvals module: the database says the same in
// `act.monday_shape_ok` (keys, id formats, text rules), so a proposal that passes one passes the other. Plain module: no server import, no network, safe for the approvals module and, later, the editors.
// Rule 6: the values, names, texts and footers in these shapes live in a proposal only while it is open; nothing here logs or throws a value.
import { z } from "zod";

export const MONDAY_PAYLOAD_VERSION = 1;
export const MONDAY_POLICY_CLASS = "monday" as const;
export const MONDAY_ACTION_TYPES = ["monday.item.update", "monday.item.move", "monday.item.archive", "monday.item.create", "monday.subitem.create", "monday.comment.create"] as const;
export type MondayActionType = (typeof MONDAY_ACTION_TYPES)[number];
export const isMondayActionType = (t: unknown): t is MondayActionType => typeof t === "string" && (MONDAY_ACTION_TYPES as readonly string[]).includes(t);

/** Most column cells one update may touch (the database says 20 too). */
export const MONDAY_MAX_CELLS = 20;
export const MONDAY_NAME_MAX = 255;
export const MONDAY_COMMENT_MAX = 10_000;
export const MONDAY_FOOTER_MAX = 300;

const id = z.string().regex(/^[1-9][0-9]{0,19}$/);
const groupId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const columnId = z.string().regex(/^[a-z0-9_]{1,100}$/);
const requestId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const labelIndex = z.number().int().min(0).max(999_999_999);

/** Controls the database refuses in a name (everything below U+0020 and U+007F-U+009F). */
// eslint-disable-next-line no-control-regex -- the point is to refuse control characters
const NAME_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// eslint-disable-next-line no-control-regex -- newline and tab are allowed in a comment
const TEXT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
/** S4 (T-381 security review): direction controls, line and paragraph separators, BOM and zero-width space are refused in a name and a comment (the joiners U+200C and U+200D stay: emoji sequences and some scripts need them). The database shape check does not do this. */
export const MONDAY_HIDDEN_CHARS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff\u200b]/;
export const mondayNameOk = (s: unknown, max = MONDAY_NAME_MAX): s is string => typeof s === "string" && !MONDAY_HIDDEN_CHARS.test(s) && s.length >= 1 && [...s].length <= max && s === s.normalize("NFC") && !NAME_CONTROL.test(s) && s === s.trim();
export const mondayTextOk = (s: unknown): s is string => typeof s === "string" && !MONDAY_HIDDEN_CHARS.test(s) && s.length >= 1 && [...s].length <= MONDAY_COMMENT_MAX && s === s.normalize("NFC") && !TEXT_CONTROL.test(s) && s.replace(/[ \t\n]/g, "") !== "";
const name = z.custom<string>((v) => mondayNameOk(v), "name");
const footer = z.custom<string>((v) => mondayNameOk(v, MONDAY_FOOTER_MAX), "footer");
const text = z.custom<string>((v) => mondayTextOk(v), "text");

export const mondayTargetShapes = {
  "monday.item.update": z.strictObject({ board_id: id, item_id: id, client_request_id: requestId }),
  "monday.item.move": z.strictObject({ board_id: id, item_id: id, client_request_id: requestId }),
  "monday.item.archive": z.strictObject({ board_id: id, item_id: id, client_request_id: requestId }),
  "monday.item.create": z.strictObject({ board_id: id, group_id: groupId, client_request_id: requestId }),
  "monday.subitem.create": z.strictObject({ board_id: id, parent_item_id: id, client_request_id: requestId }),
  "monday.comment.create": z.strictObject({ board_id: id, item_id: id, client_request_id: requestId }),
} as const;

/** `values`: column id -> the Monday value (any JSON the column takes); `before`: the same keys (and `name`) -> the text the person saw. */
const jsonValue: z.ZodType<unknown> = z.lazy(() => z.union([z.string().max(10_000), z.number().finite(), z.boolean(), z.null(), z.array(jsonValue).max(100), z.record(z.string().max(100), jsonValue)]));
export const mondayPayloadShapes = {
  "monday.item.update": z
    .strictObject({ values: z.record(columnId, jsonValue), name: name.optional(), before: z.record(z.string().regex(/^[a-z0-9_]{1,100}$/), z.string().max(20_000)) })
    .refine((p) => Object.keys(p.values).length <= MONDAY_MAX_CELLS && Object.keys(p.values).length + (p.name === undefined ? 0 : 1) >= 1, "cells")
    .refine((p) => !Object.hasOwn(p.values, "name"), "name key")
    .refine((p) => {
      const want = [...Object.keys(p.values), ...(p.name === undefined ? [] : ["name"])].sort();
      const have = Object.keys(p.before).sort();
      return want.length === have.length && want.every((k, i) => k === have[i]);
    }, "before keys")
    .refine((p) => JSON.stringify(p.values).length <= 16_384, "size"),
  "monday.item.move": z.strictObject({ group_id: groupId, before_group_id: groupId }),
  "monday.item.archive": z.strictObject({ column_id: columnId, label_index: labelIndex, before_label_index: labelIndex }),
  "monday.item.create": z.strictObject({ name }),
  "monday.subitem.create": z.strictObject({ name }),
  "monday.comment.create": z.strictObject({ text, footer }),
} as const;

export type MondayAction =
  | { type: "monday.item.update"; boardId: string; itemId: string; clientRequestId: string; values: Record<string, unknown>; name: string | undefined; before: Record<string, string> }
  | { type: "monday.item.move"; boardId: string; itemId: string; clientRequestId: string; groupId: string; beforeGroupId: string }
  | { type: "monday.item.archive"; boardId: string; itemId: string; clientRequestId: string; columnId: string; labelIndex: number; beforeLabelIndex: number }
  | { type: "monday.item.create"; boardId: string; groupId: string; clientRequestId: string; name: string }
  | { type: "monday.subitem.create"; boardId: string; parentItemId: string; clientRequestId: string; name: string }
  | { type: "monday.comment.create"; boardId: string; itemId: string; clientRequestId: string; text: string; footer: string };

/** The typed action for a stored target and payload of `type`, or null when either is not exactly the shape (never an error that quotes a value). */
export function parseMondayAction(type: unknown, target: unknown, payload: unknown): MondayAction | null {
  if (!isMondayActionType(type)) return null;
  const t = mondayTargetShapes[type].safeParse(target);
  if (!t.success) return null;
  const p = mondayPayloadShapes[type].safeParse(payload);
  if (!p.success) return null;
  const tt = t.data as Record<string, string>;
  const pp = p.data as Record<string, unknown>;
  const common = { boardId: tt.board_id as string, clientRequestId: tt.client_request_id as string };
  switch (type) {
    case "monday.item.update":
      return { type, ...common, itemId: tt.item_id as string, values: pp.values as Record<string, unknown>, name: pp.name as string | undefined, before: pp.before as Record<string, string> };
    case "monday.item.move":
      return { type, ...common, itemId: tt.item_id as string, groupId: pp.group_id as string, beforeGroupId: pp.before_group_id as string };
    case "monday.item.archive":
      return { type, ...common, itemId: tt.item_id as string, columnId: pp.column_id as string, labelIndex: pp.label_index as number, beforeLabelIndex: pp.before_label_index as number };
    case "monday.item.create":
      return { type, ...common, groupId: tt.group_id as string, name: pp.name as string };
    case "monday.subitem.create":
      return { type, ...common, parentItemId: tt.parent_item_id as string, name: pp.name as string };
    case "monday.comment.create":
      return { type, ...common, itemId: tt.item_id as string, text: pp.text as string, footer: pp.footer as string };
  }
}

/** The stored `target` and `payload` of a typed action (the inverse of `parseMondayAction`); what the proposal and its hash are made of. */
export function mondayProposalContent(a: MondayAction): { target: Record<string, unknown>; payload: Record<string, unknown> } {
  const c = { board_id: a.boardId, client_request_id: a.clientRequestId };
  switch (a.type) {
    case "monday.item.update":
      return { target: { ...c, item_id: a.itemId }, payload: { values: a.values, ...(a.name === undefined ? {} : { name: a.name }), before: a.before } };
    case "monday.item.move":
      return { target: { ...c, item_id: a.itemId }, payload: { group_id: a.groupId, before_group_id: a.beforeGroupId } };
    case "monday.item.archive":
      return { target: { ...c, item_id: a.itemId }, payload: { column_id: a.columnId, label_index: a.labelIndex, before_label_index: a.beforeLabelIndex } };
    case "monday.item.create":
      return { target: { ...c, group_id: a.groupId }, payload: { name: a.name } };
    case "monday.subitem.create":
      return { target: { ...c, parent_item_id: a.parentItemId }, payload: { name: a.name } };
    case "monday.comment.create":
      return { target: { ...c, item_id: a.itemId }, payload: { text: a.text, footer: a.footer } };
  }
}

/** The item (or parent) the action is about, or null for a create in a group. */
export const mondaySubjectItem = (a: MondayAction): string | null => (a.type === "monday.item.create" ? null : a.type === "monday.subitem.create" ? a.parentItemId : a.itemId);

/**
 * The body of a Monday update (comment) for approved plain text and its footer: deterministic (spec 9.3), so the approved bytes are the posted bytes. `& < > "` are escaped, a newline becomes `<br>`, and
 * the footer is a paragraph of its own. Monday's reference does not say which HTML `create_update` accepts (vendor facts F): the first real comment is read back by `text_body` (H-124).
 */
export function mondayCommentBody(text: string, footerText: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const para = (s: string) => `<p>${esc(s.replace(/\r\n?/g, "\n")).replace(/\n/g, "<br>")}</p>`;
  return `${para(text)}${para(footerText)}`;
}

/** The text a read-back is compared with: NFC, every run of whitespace one space, trimmed. */
export const mondayComparable = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();
