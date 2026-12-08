// What the editors of the Tasks page send and what they show while it is on its way (T-382; docs/specs/tasks-monday.md 9.1, 9.3, 11.2, 11.3). Plain functions, no directive and no server import (only the plain
// intent module of the approvals package; no connector code reaches the browser), so a client component can import values from here.
//   * INTENTS: the editor's OUTPUT (a label name, a date, a list of person ids, a timeline, a link, a boolean) plus what the person SAW (`before`), never a Monday value, a column type or a query. Every
//     intent is validated with the schema of `@nichols/approvals/monday-intent` before it is sent (the server validates it again). Each edit gets its own client request id; it is made ONCE per edit by the
//     caller and reused only for a retry of that same edit.
//   * OVERLAYS: the change shown at once (the source's `optimisticCell`, `mapItems`, archive filter), laid over the company's snapshot until the server's own state has been read (use-tasks-feed.ts).
// A name, a cell text or a comment here is the person's own typing or Monday text: it is data, never markup, and it is never logged (rule 6, rule 9).
import { mondayIntentSchema, mondayReasonText, normalizeMondayText, type MondayEditIntent } from "@nichols/approvals/monday-intent";
import type { EditFailure, EditOutcome, EditResult } from "./tasks-client";
import type { TasksSnapshot } from "./tasks-types";
import { CHANGED_IN_MONDAY_TEXT, UNKNOWN_OUTCOME_TEXT, statusIndex, type EditOverlay, type MondayCell, type MondayColumn, type MondayItem, type MondayUser, type TasksBoard } from "./tasks-view-model";

export { applyOverlay, type EditOverlay } from "./tasks-view-model";

/** The column types the editors can change (spec 9.1; the source's list). */
export const EDITABLE_TYPES: ReadonlySet<string> = new Set(["text", "long_text", "status", "people", "date", "timeline", "link", "numbers", "checkbox", "email", "phone"]);
/** The column ids the server's intent schema takes. */
const COLUMN_ID = /^[a-z0-9_]{1,100}$/;
export const isEditableColumn = (col: Pick<MondayColumn, "type" | "id">): boolean => EDITABLE_TYPES.has(col.type) && COLUMN_ID.test(col.id);
/** The snapshot cuts a cell's text at 2,000 characters while the server compares the whole text: a text or long-text cell at or over that length cannot be saved safely (C3). */
export const SNAPSHOT_TEXT_CUT = 2000;
export const tooLongToEdit = (col: Pick<MondayColumn, "type">, cell?: MondayCell): boolean => (col.type === "text" || col.type === "long_text") && [...(cell?.text ?? "")].length >= SNAPSHOT_TEXT_CUT;
export const TOO_LONG_TITLE = "Too long to edit here. Edit it in Monday.";
export const LOCKED_COLUMN_TITLE = "Edit this column in Monday";

/** What an editor produces for a cell (the intent's `cell` type): see `mondayIntentSchema`. */
export type CellInput = string | boolean | string[] | { from: string; to: string } | { url: string; text: string } | { phone: string; country: string } | null;

const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** A people cell that holds a team: an edit would replace the whole list with persons only, so the cell is read-only (spec 9.1; T-381 review). */
export function hasTeam(cell?: MondayCell): boolean {
  const list = obj(cell?.value).personsAndTeams;
  return Array.isArray(list) && list.some((p) => obj(p).kind !== "person");
}

/** The text of a cell as the person saw it: the intent's `before`. */
export const seenText = (cell?: MondayCell): string => cell?.text ?? "";

// ---------------------------------------------------------------- intents

/** Where an intent is aimed: the board of the company the person has open. A subitem's `boardId` is its parent's board (spec 9.3, S1). */
export type EditTarget = { board: Pick<TasksBoard, "id" | "roles">; item: MondayItem };

/** Checks an intent with the shared schema; the parsed (normalised) intent, or null. */
export function validIntent(raw: unknown): MondayEditIntent | null {
  const r = mondayIntentSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** One cell changed. `before` is the text the person saw in that cell. */
export function cellIntent(t: EditTarget, col: Pick<MondayColumn, "id">, input: CellInput, requestId: string): MondayEditIntent | null {
  return validIntent({ kind: "update", boardId: t.board.id, clientRequestId: requestId, itemId: t.item.id, values: { [col.id]: input }, before: { [col.id]: seenText(t.item.values[col.id]) } });
}
/** A task or subitem renamed. */
export function renameIntent(t: EditTarget, name: string, requestId: string): MondayEditIntent | null {
  return validIntent({ kind: "update", boardId: t.board.id, clientRequestId: requestId, itemId: t.item.id, values: {}, name, before: { name: t.item.name } });
}
export function moveIntent(t: EditTarget, groupId: string, requestId: string): MondayEditIntent | null {
  return validIntent({ kind: "move", boardId: t.board.id, clientRequestId: requestId, itemId: t.item.id, groupId, beforeGroupId: t.item.groupId });
}
export function createItemIntent(boardId: string, groupId: string, name: string, requestId: string): MondayEditIntent | null {
  return validIntent({ kind: "create_item", boardId, clientRequestId: requestId, groupId, name });
}
export function createSubitemIntent(boardId: string, parentItemId: string, name: string, requestId: string): MondayEditIntent | null {
  return validIntent({ kind: "create_subitem", boardId, clientRequestId: requestId, parentItemId, name });
}
/** One archive intent per task (P-2: one action per task); `null` when the board has no Status column. */
export function archiveIntent(t: EditTarget, requestId: string): MondayEditIntent | null {
  const columnId = t.board.roles.status;
  if (columnId === null) return null;
  return validIntent({ kind: "archive", boardId: t.board.id, clientRequestId: requestId, itemId: t.item.id, columnId, beforeLabelIndex: statusIndex(t.item.values[columnId]) });
}

/** Why a comment cannot be posted (the page shows one fixed line), or null. After normalising, as the server does. */
export type CommentProblem = "empty" | "too_long" | "refused";
export function commentProblem(raw: string): CommentProblem | null {
  const text = normalizeMondayText(raw);
  if (text === "") return "empty";
  if ([...text].length > COMMENT_MAX) return "too_long";
  return validIntent({ kind: "comment", boardId: "1", clientRequestId: "00000000-0000-4000-8000-000000000000", itemId: "1", text, textSha256: "0".repeat(64) }) === null ? "refused" : null;
}
/** The comment as it is sent: the canonical text and its hash (computed by the caller with `sendTextHash` below). */
export function commentIntent(t: EditTarget, rawText: string, sha256: string, requestId: string): MondayEditIntent | null {
  return validIntent({ kind: "comment", boardId: t.board.id, clientRequestId: requestId, itemId: t.item.id, text: normalizeMondayText(rawText), textSha256: sha256 });
}

/** The comment length limit of the intent schema (`MONDAY_COMMENT_MAX`): the schema still decides, this only names the limit for the counter. */
const COMMENT_MAX = 10_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const isIsoDate = (v: unknown): boolean => {
  const m = typeof v === "string" ? ISO_DATE.exec(v) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};
const isEmptyInput = (v: unknown): boolean => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * Whether a cell input would obviously be refused by the server's value rules (a number that is not a number, an e-mail without an @, a link that is not http, https or mailto, a date that is not a date), so
 * that the person is told at once and nothing is sent. Convenience only: the intent schema and the server (`toMondayValue`) decide again. A status is chosen from the board's labels, so it is not checked here.
 * Returns true when the value may be sent.
 */
export function inputAcceptable(col: Pick<MondayColumn, "type">, input: CellInput): boolean {
  if (isEmptyInput(input)) return true; // a clear (the writer clears every editable type)
  const o = obj(input);
  switch (col.type) {
    case "status":
      return typeof input === "string";
    case "text":
      return typeof input === "string" && [...input].length <= 2000 && !input.includes("\n") && input.trim() !== "";
    case "long_text":
      return typeof input === "string" && [...input].length <= 10_000 && input.trim() !== "";
    case "numbers":
      return typeof input === "string" && /^-?\d{1,15}(\.\d{1,8})?$/.test(input);
    case "people":
      return Array.isArray(input) && input.length <= 50 && input.every((x) => typeof x === "string" && /^[1-9][0-9]{0,14}$/.test(x)) && new Set(input).size === input.length;
    case "date":
      return isIsoDate(input);
    case "timeline":
      return typeof o.from === "string" && typeof o.to === "string" && (o.from === "" || o.to === "" || (isIsoDate(o.from) && isIsoDate(o.to) && o.from <= o.to));
    case "link": {
      if (typeof o.url !== "string" || o.url === "") return true; // a link without a url is a clear
      if (o.url.length > 2000 || (typeof o.text === "string" && [...o.text].length > 200)) return false;
      try {
        return ["http:", "https:", "mailto:"].includes(new URL(o.url).protocol);
      } catch {
        return false;
      }
    }
    case "checkbox":
      return typeof input === "boolean";
    case "email":
      return typeof input === "string" && input.length <= 254 && /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/.test(input);
    case "phone":
      return typeof o.phone === "string" && /^\+?[0-9 ()-]{5,20}$/.test(o.phone) && o.phone.replace(/\D/g, "").length >= 5 && typeof o.country === "string" && /^[A-Z]{2}$/.test(o.country);
    default:
      return false;
  }
}

/** A single edit's identity for the double click: the same change to the same thing, whatever its request id. */
export function editSignature(code: string, intent: MondayEditIntent): string {
  const { clientRequestId: _id, ...rest } = intent;
  void _id;
  return `${code}\u0000${JSON.stringify(rest)}`;
}

// ---------------------------------------------------------------- what is shown at once

/** The cell as the page shows it right after the change (the source's `optimisticCell`; the text mirrors what Monday would read back). */
export function optimisticCell(col: Pick<MondayColumn, "type" | "labels">, input: CellInput, users: readonly Pick<MondayUser, "id" | "name">[]): MondayCell {
  const empty = input === null || input === "" || (Array.isArray(input) && input.length === 0);
  switch (col.type) {
    case "status": {
      const hit = typeof input === "string" ? col.labels?.find((l) => l.label === input.trim()) : undefined;
      return hit ? { text: hit.label, value: { index: hit.index } } : { text: null, value: {} };
    }
    case "people": {
      const ids = Array.isArray(input) ? input : [];
      return { text: ids.map((id) => users.find((u) => u.id === id)?.name ?? id).join(", "), value: { personsAndTeams: ids.map((id) => ({ id: Number(id), kind: "person" })) } };
    }
    case "date":
      return typeof input === "string" && input !== "" ? { text: input, value: { date: input } } : { text: "", value: {} };
    case "timeline": {
      const t = obj(input);
      return typeof t.from === "string" && t.from !== "" && typeof t.to === "string" && t.to !== "" ? { text: `${t.from} - ${t.to}`, value: { from: t.from, to: t.to } } : { text: "", value: {} };
    }
    case "link": {
      const l = obj(input);
      return typeof l.url === "string" && l.url !== "" ? { text: typeof l.text === "string" && l.text !== "" ? `${l.text} - ${l.url}` : l.url, value: { url: l.url, text: typeof l.text === "string" ? l.text : "" } } : { text: "", value: {} };
    }
    case "checkbox":
      return input === true ? { text: "v", value: { checked: true } } : { text: "", value: {} };
    case "long_text":
      return empty ? { text: "", value: {} } : { text: String(input), value: { text: String(input) } };
    case "email":
      return empty ? { text: "", value: {} } : { text: String(input), value: { email: String(input), text: String(input) } };
    case "phone": {
      const p = obj(input);
      return typeof p.phone === "string" && p.phone !== "" ? { text: p.phone, value: { phone: p.phone, countryShortName: typeof p.country === "string" ? p.country : "" } } : { text: "", value: {} };
    }
    default:
      return { text: empty ? "" : String(input), value: empty ? "" : String(input) };
  }
}

/** What an edit changes on the page, or null when it shows nothing at once (a new task, a new subitem, a comment: they appear with the reread). */
export function overlayOf(intent: MondayEditIntent, col: Pick<MondayColumn, "type" | "labels"> | null, users: readonly MondayUser[]): EditOverlay | null {
  switch (intent.kind) {
    case "update": {
      const entries = Object.entries(intent.values);
      const first = entries[0];
      if (first !== undefined && col !== null) return { kind: "cell", boardId: intent.boardId, itemId: intent.itemId, colId: first[0], cell: optimisticCell(col, first[1], users) };
      return intent.name !== undefined ? { kind: "name", boardId: intent.boardId, itemId: intent.itemId, name: intent.name } : null;
    }
    case "move":
      return { kind: "move", boardId: intent.boardId, itemId: intent.itemId, groupId: intent.groupId };
    case "archive":
      return { kind: "archive", boardId: intent.boardId, itemIds: [intent.itemId] };
    case "create_item":
      return { kind: "create", boardId: intent.boardId, groupId: intent.groupId, name: intent.name, tempId: intent.clientRequestId, parentItemId: null };
    case "create_subitem":
      return { kind: "create", boardId: intent.boardId, groupId: "", name: intent.name, tempId: intent.clientRequestId, parentItemId: intent.parentItemId };
    default:
      return null;
  }
}


// ---------------------------------------------------------------- what the answer means for the page (spec 11.3)

/**
 * One action's end as the page shows it. `keep`: the change stays laid over the answers until the server's own state has been read (saved, or not sure it arrived: the optimistic value is kept until the
 * reread); otherwise it is taken off at once and the old value is back. `text`: the one fixed line (or null when saved). `relock`: the step-up window has lapsed, so the page goes back to "Unlock editing".
 * Every sentence comes from the table in `@nichols/approvals/monday-intent` or from the constants of the view model; nothing from the answer is shown.
 */
export type EditEnd = { keep: boolean; text: string | null; relock: boolean };

const FAILURE_TEXT: Record<Exclude<EditFailure, "unknown">, string> = {
  signed_out: "Your session ended. Sign in again.",
  rate_limited: "Too many changes. Wait a moment.",
  not_found: "Tasks are not available for this company.",
  unavailable: `Couldn't save to Monday: ${mondayReasonText("unavailable")}`,
  failed: `Couldn't save to Monday: ${mondayReasonText("shape")}`,
};

export function endOf(result: EditResult, n: number): EditEnd {
  if (!result.ok) return result.kind === "unknown" ? { keep: true, text: UNKNOWN_OUTCOME_TEXT, relock: false } : { keep: false, text: FAILURE_TEXT[result.kind], relock: false };
  const o: EditOutcome | undefined = result.results[n];
  if (o === undefined) return { keep: true, text: UNKNOWN_OUTCOME_TEXT, relock: false };
  switch (o.status) {
    case "saved":
      return { keep: true, text: null, relock: false };
    case "changed_in_monday":
      return { keep: false, text: CHANGED_IN_MONDAY_TEXT, relock: false };
    case "unknown":
      return { keep: true, text: UNKNOWN_OUTCOME_TEXT, relock: false };
    default:
      return { keep: false, text: `Couldn't save to Monday: ${mondayReasonText(o.reason)}`, relock: o.reason === "step_up_required" };
  }
}

// ---------------------------------------------------------------- Unlock editing (spec 11.4)

const TASKS_PATH = /^\/(group\/projects|[A-Z]{1,8}\/projects)$/;
const TASKS_QUERY = /^(\?[A-Za-z0-9=&._-]{0,200})?$/;
/**
 * Where "Unlock editing" sends the person: the existing authenticator step-up (`/mfa?reauth=1`) with the SAME Tasks address as the page to come back to (the dashboard and board in the query are kept). Only
 * the two Tasks pages and a query of ids are accepted here (no other path, no scheme, no host, no open redirect); anything else comes back to the Tasks page's own path, or to the home page. The step-up
 * page validates `next` again (`safeNextPath`).
 */
export function unlockHref(pathname: string, search: string): string {
  const path = TASKS_PATH.test(pathname) ? pathname : "/";
  const back = path !== "/" && TASKS_QUERY.test(search) ? `${path}${search}` : path;
  return `/mfa?reauth=1&next=${encodeURIComponent(back)}`;
}

/** A fresh request id for one edit (null where the browser has no crypto: the caller then does not send). Local on purpose: the group view's import graph may not reach the Teams send module. */
export function newRequestId(): string | null {
  const c = globalThis.crypto;
  return typeof c?.randomUUID === "function" ? c.randomUUID() : null;
}

/** SHA-256 of the canonical comment text as lower-case hex (null where unavailable). */
export async function sendTextHash(canonical: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}


// ---------------------------------------------------------------- one change of one cell, serialised (C2)

/**
 * One change as the feed takes it. `key` names the cell it changes (board, item, column / name / move): at most ONE save of a cell is in flight, a newer value waits (the latest wins). `again` builds the
 * change from the FRESH answer that confirmed the save before it: `before` is then Monday's own text and the request id is new.
 */
export type EditItem = {
  intent: MondayEditIntent;
  overlay: EditOverlay | null;
  key?: string;
  again?: (answer: TasksSnapshot) => EditItem | null;
};

type FoundRaw = { board: Pick<TasksBoard, "id" | "roles">; item: MondayItem; columns: readonly MondayColumn[] };
/** An item of the answer by id (a task or a subitem), with its board and the columns that apply to it. */
export function findInAnswer(answer: TasksSnapshot, boardId: string, itemId: string): FoundRaw | null {
  const b = answer.boards.find((x) => x.id === boardId);
  if (!b) return null;
  for (const i of b.items) {
    if (i.id === itemId) return { board: b, item: i, columns: b.columns };
    const sub = i.subitems.find((x) => x.id === itemId);
    if (sub) return { board: b, item: sub, columns: b.subitemColumns };
  }
  return null;
}

/** Whether a cell already holds what the editor would produce (the text Monday would read back is the same). */
const cellHolds = (col: Pick<MondayColumn, "type" | "labels">, cell: MondayCell | undefined, input: CellInput, users: readonly MondayUser[]): boolean => (cell?.text ?? "") === (optimisticCell(col, input, users).text ?? "");

export function cellEditItem(t: EditTarget, col: Pick<MondayColumn, "id" | "type" | "labels">, input: CellInput, users: readonly MondayUser[]): EditItem | null {
  const id = newRequestId();
  if (id === null) return null;
  const intent = cellIntent(t, col, input, id);
  if (intent === null) return null;
  return {
    intent,
    overlay: overlayOf(intent, col, users),
    key: `${t.board.id}|${t.item.id}|${col.id}`,
    again: (answer) => {
      const hit = findInAnswer(answer, t.board.id, t.item.id);
      if (!hit) return null;
      const fresh = hit.columns.find((c) => c.id === col.id) ?? col;
      if (cellHolds(fresh, hit.item.values[col.id], input, answer.users)) return null;
      return cellEditItem({ board: hit.board, item: hit.item }, fresh, input, answer.users);
    },
  };
}
export function renameEditItem(t: EditTarget, name: string): EditItem | null {
  const id = newRequestId();
  if (id === null) return null;
  const intent = renameIntent(t, name, id);
  if (intent === null) return null;
  return {
    intent,
    overlay: overlayOf(intent, null, []),
    key: `${t.board.id}|${t.item.id}|name`,
    again: (answer) => {
      const hit = findInAnswer(answer, t.board.id, t.item.id);
      if (!hit || hit.item.name === name) return null;
      return renameEditItem({ board: hit.board, item: hit.item }, name);
    },
  };
}
export function moveEditItem(t: EditTarget, groupId: string): EditItem | null {
  const id = newRequestId();
  if (id === null) return null;
  const intent = moveIntent(t, groupId, id);
  if (intent === null) return null;
  return {
    intent,
    overlay: overlayOf(intent, null, []),
    key: `${t.board.id}|${t.item.id}|move`,
    again: (answer) => {
      const hit = findInAnswer(answer, t.board.id, t.item.id);
      if (!hit || hit.item.groupId === groupId) return null;
      return moveEditItem({ board: hit.board, item: hit.item }, groupId);
    },
  };
}
