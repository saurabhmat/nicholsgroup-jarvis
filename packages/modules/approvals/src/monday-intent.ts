// What the editors of the Tasks page send for a Monday edit (T-381; docs/specs/tasks-monday.md 9.3, 10.2): the six INTENTS, as one Zod schema that both the browser (later, T-382) and the server import. A plain
// module on purpose: no server import, no network, no node module, no Vault: it can be bundled for the browser. The browser never sends a Monday value, a column type or a query: it sends what the person
// chose (a label name, a date, a list of people) and what they saw (`before`); the SERVER reads the board, checks the column's type and builds the exact target and payload (`runMondayEdit`).
// Rule 6: a name or a comment lives in the intent, the one proposal and the one request only; nothing here logs or throws a value.
// T-381 security review S4: a name or a comment text must not carry direction controls (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069), U+2028, U+2029, U+FEFF or U+200B (the joiners U+200C and U+200D
// stay: emoji sequences and some scripts need them); non-breaking spaces at the ends of a name are trimmed before the length check. The database's shape check does not do this; the writer repeats it.
import { z } from "zod";
import { MONDAY_COMMENT_MAX, MONDAY_MAX_CELLS, MONDAY_NAME_MAX, mondayNameOk, mondayTextOk } from "@nichols/connectors/monday-write-pure";

/** The product name in the comment footer (spec 9.3, Q-5): one constant. */
export const MONDAY_PRODUCT_NAME = "Nichols Executive Portal";
/** "Posted by <the person's portal sign-in address> via Nichols Executive Portal". */
export const mondayFooter = (signInAddress: string): string => `Posted by ${signInAddress} via ${MONDAY_PRODUCT_NAME}`;

/** A name as it is stored and sent: NFC, with every kind of space (a non-breaking space too) trimmed from the ends. */
export const normalizeMondayName = (s: string): string => s.normalize("NFC").trim();
/** A comment as it is stored, hashed and sent: NFC, `\n` line breaks, trimmed. The browser hashes THIS text (`textSha256`) and the server hashes its own normalisation: they must match. */
export const normalizeMondayText = (s: string): string => s.normalize("NFC").replace(/\r\n?/g, "\n").trim();

const id = z.string().regex(/^[1-9][0-9]{0,19}$/);
const groupId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const columnId = z.string().regex(/^[a-z0-9_]{1,100}$/);
/** The browser's lower-case UUID per edit: a double click or a repeated request is the same action. */
const clientRequestId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

const name = z
  .string()
  .max(MONDAY_NAME_MAX * 4)
  .transform(normalizeMondayName)
  .refine((s) => mondayNameOk(s, MONDAY_NAME_MAX), "name");
const commentText = z
  .string()
  .max(MONDAY_COMMENT_MAX * 4)
  .transform(normalizeMondayText)
  .refine((s) => mondayTextOk(s), "text");

/** What an editor produced for a cell: a plain, typed value (the server converts it by the column's live type). */
const cell = z.union([z.string().max(10_000), z.boolean(), z.array(z.string().max(20)).max(50), z.strictObject({ from: z.string().max(10), to: z.string().max(10) }), z.strictObject({ url: z.string().max(2000), text: z.string().max(200) }), z.strictObject({ phone: z.string().max(30), country: z.string().max(2) }), z.null()]);

const common = { boardId: id, clientRequestId };

export const mondayIntentSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("update"),
      ...common,
      itemId: id,
      values: z.record(columnId, cell),
      name: name.optional(),
      /** What the person saw: the cell texts (column id -> text) and the name under `name`. Compared with what the server reads; a difference is `changed_in_monday`. */
      before: z.record(z.string().regex(/^[a-z0-9_]{1,100}$/), z.string().max(20_000)),
    })
    .refine((i) => Object.keys(i.values).length <= MONDAY_MAX_CELLS && Object.keys(i.values).length + (i.name === undefined ? 0 : 1) >= 1, "cells")
    .refine((i) => !Object.hasOwn(i.values, "name"), "name key")
    .refine((i) => {
      const want = [...Object.keys(i.values), ...(i.name === undefined ? [] : ["name"])].sort();
      const have = Object.keys(i.before).sort();
      return want.length === have.length && want.every((k, n) => k === have[n]);
    }, "before keys"),
  z.strictObject({ kind: z.literal("move"), ...common, itemId: id, groupId, beforeGroupId: groupId }),
  z.strictObject({ kind: z.literal("archive"), ...common, itemId: id, columnId, beforeLabelIndex: z.number().int().min(0).max(999_999_999) }),
  z.strictObject({ kind: z.literal("create_item"), ...common, groupId, name }),
  z.strictObject({ kind: z.literal("create_subitem"), ...common, parentItemId: id, name }),
  z.strictObject({ kind: z.literal("comment"), ...common, itemId: id, text: commentText, textSha256: sha256 }),
]);

export type MondayEditIntent = z.infer<typeof mondayIntentSchema>;
export type MondayEditIntentKind = MondayEditIntent["kind"];
export type MondayCellInput = z.infer<typeof cell>;
export const MONDAY_ACTION_OF_INTENT = {
  update: "monday.item.update",
  move: "monday.item.move",
  archive: "monday.item.archive",
  create_item: "monday.item.create",
  create_subitem: "monday.subitem.create",
  comment: "monday.comment.create",
} as const satisfies Record<MondayEditIntentKind, string>;

/** What `runMondayEdit` says (spec 9.3): a status for the page, the action's id (null when nothing was proposed) and a fixed reason code (null when saved). */
export const MONDAY_EDIT_STATUSES = ["saved", "not_saved", "changed_in_monday", "unknown"] as const;
export type MondayEditStatus = (typeof MONDAY_EDIT_STATUSES)[number];
