// What the editors of the Tasks page send for a Monday edit (T-381; docs/specs/tasks-monday.md 9.3, 10.2): the six INTENTS, as one Zod schema that both the browser (later, T-382) and the server import. A plain
// module on purpose: no server import, no network, no node module, no Vault: it can be bundled for the browser. The browser never sends a Monday value, a column type or a query: it sends what the person
// chose (a label name, a date, a list of people) and what they saw (`before`); the SERVER reads the board, checks the column's type and builds the exact target and payload (`runMondayEdit`).
// Rule 6: a name or a comment lives in the intent, the one proposal and the one request only; nothing here logs or throws a value.
// T-381 security review S4: a name or a comment text must not carry direction controls (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069), U+2028, U+2029, U+FEFF or U+200B (the joiners U+200C and U+200D
// stay: emoji sequences and some scripts need them); non-breaking spaces at the ends of a name are trimmed before the length check. The database's shape check does not do this; the writer repeats it.
import { z } from "zod";
import { MONDAY_COMMENT_MAX, MONDAY_HIDDEN_CHARS, MONDAY_MAX_CELLS, MONDAY_NAME_MAX, PEOPLE_ID, mondayNameOk, mondayTextOk } from "@nichols/connectors/monday-write-pure";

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

/** A string that goes into a cell (T-381 A5, B5): NFC and `\n` line breaks like a name or a comment (not trimmed), and none of the hidden characters of S4, whatever the field (text, link url and text, e-mail, phone). */
const cellString = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.normalize("NFC").replace(/\r\n?/g, "\n"))
    .refine((s) => !MONDAY_HIDDEN_CHARS.test(s), "hidden");
/**
 * What an editor produced for a cell: a plain, typed value (the server converts it by the column's live type). A CLEAR is `null`, an empty string or an empty list (B4); a timeline with one end empty and a link
 * with no url are clears too. People ids are at most 15 digits (B3).
 */
const cell = z.union([
  cellString(10_000),
  z.boolean(),
  z.array(z.string().regex(PEOPLE_ID)).max(50),
  z.strictObject({ from: cellString(10), to: cellString(10) }),
  z.strictObject({ url: cellString(2000), text: cellString(200) }),
  z.strictObject({ phone: cellString(30), country: cellString(2) }),
  z.null(),
]);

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
  z.strictObject({ kind: z.literal("archive"), ...common, itemId: id, columnId, beforeLabelIndex: z.number().int().min(0).max(999_999_999).nullable() }),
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

/**
 * Every reason `runMondayEdit` can give (T-381 B2): the database's gates in its order, the checks of the one user step, the database's other refusals and the failure codes of the writer. A fixed code: never a
 * Monday text, a name or a value. A swept action's `reconcile_*` codes (other than the one listed) and `reconcile_error` are mapped to `outcome_unknown` by `mondayResultOf`, so they are never a reason here.
 */
export const MONDAY_EDIT_REASONS = [
  // the database's gates (act: <text>), in its order
  "not_owner",
  "shape",
  "not_live",
  "policy",
  "drafts",
  "not_connected",
  "board",
  // the live guard and the checks of the one user step
  "owners_only",
  "item_not_on_board",
  "item_gone",
  "subitem_not_supported",
  "column",
  "value",
  "group",
  "changed_in_monday",
  "text_mismatch",
  "invalid",
  // the database's other refusals
  "step_up_required",
  "hash_mismatch",
  "too_many_pending",
  "not_supported",
  "not_found",
  "request_reused",
  "request_closed",
  "in_progress",
  "sent_unverified",
  "unavailable",
  "payload_changed",
  "connection_unavailable",
  /** An `act:` text that is not one of the above: one generic reason (C2). */
  "refused",
  // the failure codes of the writer (`MONDAY_WRITE_FAILURES` in the connector)
  "target_changed",
  "target_gone",
  "board_mismatch",
  "not_allowed",
  "column_refused",
  "group_not_found",
  "no_archive_label",
  "write_rejected",
  "not_permitted",
  "throttled",
  "monday_unavailable",
  "connection_unhealthy",
  "execution_refused",
  "verification_mismatch",
  "ambiguous_match",
  "outcome_unknown",
  "reconcile_connection_disconnected",
  "connection_disconnected",
  "expired",
  "outcome_pending",
  "verification_unavailable",
] as const;
export type MondayEditReason = (typeof MONDAY_EDIT_REASONS)[number];
export type MondayEditResult = { status: MondayEditStatus; actionId: string | null; reason: MondayEditReason | null };
export const isMondayEditReason = (s: unknown): s is MondayEditReason => typeof s === "string" && (MONDAY_EDIT_REASONS as readonly string[]).includes(s);

/** The one sentence of each reason, for the page: plain and fixed; names no person and carries no Monday text, name or value. */
export const MONDAY_REASON_TEXT: Readonly<Record<MondayEditReason, string>> = Object.freeze({
  not_owner: "View only: only an owner can change Monday from here.",
  shape: "This change could not be saved. Reload and try again.",
  not_live: "View only: changes to Monday are switched off for this company.",
  policy: "View only: changes to Monday are switched off for this company.",
  drafts: "View only: changes to Monday are switched off for this company.",
  not_connected: "View only: Monday is not connected for this company. Connect it in Settings.",
  board: "This board cannot be changed from the portal, so nothing was saved.",
  owners_only: "Only an owner can change this board, so nothing was saved.",
  item_not_on_board: "This item is not on the board it was opened from, so nothing was saved.",
  item_gone: "This item is no longer in Monday, so nothing was saved.",
  subitem_not_supported: "A subitem cannot be changed this way, so nothing was saved.",
  column: "This column cannot be changed from the portal, so nothing was saved.",
  value: "Monday would not accept that value, so nothing was saved.",
  group: "This group is not on the board, so nothing was saved.",
  changed_in_monday: "This changed in Monday after you opened it, so nothing was saved. Reload and try again.",
  text_mismatch: "The comment changed before it was sent, so nothing was saved. Try again.",
  invalid: "This change is not valid, so nothing was saved.",
  step_up_required: "Unlock editing, then try again.",
  hash_mismatch: "This change was altered before it was saved, so nothing was saved. Try again.",
  too_many_pending: "Too many changes are waiting. Try again in a minute.",
  not_supported: "This change cannot be saved this way, so nothing was saved.",
  not_found: "This change was not found, so nothing was saved.",
  request_reused: "This change was already used for something else. Reload and try again.",
  request_closed: "This change was closed before it was saved. Try again.",
  in_progress: "This change is being saved. Check the board in a moment.",
  sent_unverified: "The change was sent and is being checked. Check the board in a moment.",
  unavailable: "The portal could not save this. Try again.",
  payload_changed: "This change was altered before it was saved, so nothing was saved. Try again.",
  connection_unavailable: "Monday is not available for this company right now, so nothing was saved.",
  refused: "This change could not be saved, so nothing was saved.",
  target_changed: "This changed in Monday after you opened it, so nothing was saved. Reload and try again.",
  target_gone: "This item, group or board is no longer in Monday, so nothing was saved.",
  board_mismatch: "This item is not on the board it was opened from, so nothing was saved.",
  not_allowed: "This board or column cannot be changed from the portal, so nothing was saved.",
  column_refused: "This column cannot be changed from the portal, so nothing was saved.",
  group_not_found: "This group is not on the board, so nothing was saved.",
  no_archive_label: "This board's Status has no Archive label. Add it in Monday to archive here.",
  write_rejected: "Monday did not accept this change, so nothing was saved.",
  not_permitted: "Your Monday user may not make this change, so nothing was saved.",
  throttled: "Monday is limiting requests or its daily limit is reached, so nothing was saved. Try again later.",
  monday_unavailable: "Monday did not answer, so nothing was saved. Try again.",
  connection_unhealthy: "The Monday token needs to be replaced, so nothing was saved. Replace it in Settings.",
  execution_refused: "This change could not be saved, so nothing was saved.",
  verification_mismatch: "Saved, but Monday shows something different. Check the board.",
  ambiguous_match: "More than one matching entry was found in Monday. Check the board.",
  outcome_unknown: "Not sure it reached Monday. Check the board before doing it again.",
  reconcile_connection_disconnected: "The Monday connection was removed while this was being saved; it may have reached Monday. Check the board before doing it again.",
  connection_disconnected: "The Monday connection was removed before this was saved, so nothing was saved.",
  expired: "This change expired before it was saved, so nothing was saved. Try again.",
  outcome_pending: "The change may not have reached Monday yet; it is being checked.",
  verification_unavailable: "The change was sent, but Monday could not be asked about it yet. Check the board in a moment.",
});
/** The sentence of a reason, or a generic one for a code that is not in the table (never the code itself, never any other text). */
export const mondayReasonText = (reason: string | null | undefined): string => (typeof reason === "string" && Object.hasOwn(MONDAY_REASON_TEXT, reason) ? MONDAY_REASON_TEXT[reason as MondayEditReason] : "This change could not be saved. Check the board before doing it again.");
