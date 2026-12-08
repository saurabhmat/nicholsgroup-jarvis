// The Monday cell values of an edit (T-381; docs/specs/tasks-monday.md 9.1): `toMondayValue` turns what an editor produced (a plain, typed value) into the JSON Monday takes for that COLUMN TYPE, and
// `cellMatches` says whether a cell read back from Monday holds that value. Pure: no network, no secrets, no server import (the approvals module and, later, the editors may import it). The column's type comes
// from the board's live columns, never from the request; the browser never sends a Monday value (rule 9: nothing from the request or from Monday picks a column id, a type or a query).
//   * Only the editable types (spec 9.1) have a converter; anything else is refused.
//   * A status is chosen by its label from the board's live labels and sent by INDEX; a label that is not there is refused (never created: `create_labels_if_missing` is always false), and so is a label that
//     means archive (archiving is its own action).
//   * Clearing is allowed where Monday documents it for the type (text, long text, numbers, people); a date, timeline or link cannot be cleared here (the clear form is not confirmed: vendor facts F).
import { MONDAY_HIDDEN_CHARS } from "./action-schema";
import { MONDAY_EDITABLE_TYPES } from "./constants";
import { isArchiveLabel, statusLabels, type RawColumn } from "./pure";
import type { ItemCell } from "./shapes";

export type CellInput = string | boolean | readonly string[] | { from: string; to: string } | { url: string; text: string } | { phone: string; country: string } | null;
export type ValueRefusal = "type_not_editable" | "invalid_value" | "label_not_found" | "label_is_archive";
export type ValueResult = { ok: true; value: unknown } | { ok: false; reason: ValueRefusal };

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const isIsoDate = (s: unknown): s is string => {
  if (typeof s !== "string") return false;
  const m = DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};
const textOk = (s: unknown, max: number, multiline: boolean): s is string => typeof s === "string" && [...s].length <= max && !MONDAY_HIDDEN_CHARS.test(s) && !CONTROL.test(s) && (multiline || !s.includes("\n")) && s === s.normalize("NFC");
const refuse = (reason: ValueRefusal): ValueResult => ({ ok: false, reason });
const ok = (value: unknown): ValueResult => ({ ok: true, value });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const isEditableType = (type: string): boolean => MONDAY_EDITABLE_TYPES.has(type);

/** The id of a person in a people cell: at most 15 digits, so that `Number(id)` never loses a digit (T-381 B3). */
export const PEOPLE_ID = /^[1-9][0-9]{0,14}$/;
const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * `archiveLabels` (the company's settings) keeps the archive label out of the status picker.
 * CLEARING (T-381 B4), with the forms the source application uses (taken from it, not confirmed against Monday's reference page): the input `null`, `""` or `[]` clears; `text` and `numbers` clear with `""`;
 * `long_text`, `status`, `people`, `date`, `timeline`, `link`, `email` and `phone` with `{}`; an unchecked `checkbox` with `{}`. A timeline with only one end and a link without a url are a clear. A status clear
 * never touches the Archive rule (archiving is its own action type).
 */
export function toMondayValue(column: Pick<RawColumn, "type" | "settings">, input: unknown, archiveLabels: readonly string[]): ValueResult {
  if (!isEditableType(column.type)) return refuse("type_not_editable");
  switch (column.type) {
    case "text":
      if (isEmpty(input)) return ok("");
      return textOk(input, 2000, false) && input.trim() !== "" ? ok(input) : refuse("invalid_value");
    case "long_text":
      if (isEmpty(input)) return ok({});
      return textOk(input, 10_000, true) && input.trim() !== "" ? ok({ text: input }) : refuse("invalid_value");
    case "numbers":
      if (isEmpty(input)) return ok("");
      return typeof input === "string" && /^-?\d{1,15}(\.\d{1,8})?$/.test(input) ? ok(input) : refuse("invalid_value");
    case "status": {
      if (isEmpty(input)) return ok({});
      if (typeof input !== "string" || input.trim() === "") return refuse("invalid_value");
      const hit = statusLabels(column.settings).find((l) => l.label === input.trim());
      if (!hit) return refuse("label_not_found");
      if (isArchiveLabel(hit.label, archiveLabels)) return refuse("label_is_archive");
      return ok({ index: hit.index });
    }
    case "people":
      if (isEmpty(input)) return ok({});
      return Array.isArray(input) && input.length <= 50 && input.every((x) => typeof x === "string" && PEOPLE_ID.test(x)) && new Set(input).size === input.length
        ? ok({ personsAndTeams: (input as string[]).map((id) => ({ id: Number(id), kind: "person" })) })
        : refuse("invalid_value");
    case "date":
      if (isEmpty(input)) return ok({});
      return isIsoDate(input) ? ok({ date: input }) : refuse("invalid_value");
    case "timeline": {
      if (isEmpty(input)) return ok({});
      if (!isObj(input)) return refuse("invalid_value");
      if (isEmpty(input.from) || isEmpty(input.to)) return ok({}); // one end only: a clear (as the source application)
      return isIsoDate(input.from) && isIsoDate(input.to) && input.from <= input.to ? ok({ from: input.from, to: input.to }) : refuse("invalid_value");
    }
    case "link": {
      if (isEmpty(input)) return ok({});
      if (!isObj(input)) return refuse("invalid_value");
      if (isEmpty(input.url)) return ok({}); // a link without a url: a clear
      if (typeof input.url !== "string" || !textOk(input.text ?? "", 200, false) || input.url.length > 2000 || MONDAY_HIDDEN_CHARS.test(input.url) || CONTROL.test(input.url)) return refuse("invalid_value");
      try {
        const u = new URL(input.url);
        if (!["http:", "https:", "mailto:"].includes(u.protocol)) return refuse("invalid_value");
      } catch {
        return refuse("invalid_value");
      }
      return ok({ url: input.url, text: input.text ?? "" });
    }
    case "checkbox":
      if (input === null || input === undefined) return ok({});
      return typeof input === "boolean" ? ok(input ? { checked: "true" } : {}) : refuse("invalid_value");
    case "email":
      if (isEmpty(input)) return ok({});
      return typeof input === "string" && input.length <= 254 && !MONDAY_HIDDEN_CHARS.test(input) && !CONTROL.test(input) && /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/.test(input) ? ok({ email: input, text: input }) : refuse("invalid_value");
    case "phone":
      if (isEmpty(input)) return ok({});
      return isObj(input) && typeof input.phone === "string" && /^\+?[0-9 ()-]{5,20}$/.test(input.phone) && input.phone.replace(/\D/g, "").length >= 5 && typeof input.country === "string" && /^[A-Z]{2}$/.test(input.country)
        ? ok({ phone: input.phone, countryShortName: input.country })
        : refuse("invalid_value");
    default:
      return refuse("type_not_editable");
  }
}

/** Whether a value built by `toMondayValue` has the shape the live column TYPE takes (a clear form included): checked again by the writer, because the type can change between the proposal and the claim (T-381 A4). */
export function valueFitsType(type: string, value: unknown): boolean {
  const keys = isObj(value) ? Object.keys(value) : [];
  const only = (...allowed: string[]) => isObj(value) && keys.every((k) => allowed.includes(k));
  switch (type) {
    case "text":
    case "numbers":
      return typeof value === "string";
    case "long_text":
      return only("text") && (keys.length === 0 || typeof (value as { text: unknown }).text === "string");
    case "status":
      return only("index") && (keys.length === 0 || Number.isInteger((value as { index: unknown }).index));
    case "people":
      return only("personsAndTeams") && (keys.length === 0 || Array.isArray((value as { personsAndTeams: unknown }).personsAndTeams));
    case "date":
      return only("date") && (keys.length === 0 || typeof (value as { date: unknown }).date === "string");
    case "timeline":
      return only("from", "to") && (keys.length === 0 || keys.length === 2);
    case "link":
      return only("url", "text") && (keys.length === 0 || typeof (value as { url: unknown }).url === "string");
    case "checkbox":
      return only("checked") && (keys.length === 0 || (value as { checked: unknown }).checked === "true");
    case "email":
      return only("email", "text") && (keys.length === 0 || typeof (value as { email: unknown }).email === "string");
    case "phone":
      return only("phone", "countryShortName") && (keys.length === 0 || keys.length === 2);
    default:
      return false;
  }
}

const norm = (s: string): string => s.normalize("NFC").replace(/\r\n?/g, "\n").trim();
/** The text of a cell as it is compared with what the person saw (`before`): NFC, line breaks as `\n`, trimmed; an empty cell is "". */
export const cellText = (cell: ItemCell | undefined): string => norm(cell?.text ?? "");
export const sameText = (a: string, b: string): boolean => norm(a) === norm(b);

const digitsOnly = (s: unknown): string => String(s ?? "").replace(/\D/g, "");

/** Whether `cell` (read back from Monday) holds `expected` (the value built by `toMondayValue`) for a column of `type`. Tolerant of the extra keys Monday adds to a stored value. */
/** Two phone digit strings are the same number when they are equal or the longer ends with the shorter and the extra leading digits are a country prefix (at most 3; the shorter one at least 7 digits). */
const phoneBridges = (a: string, e: string): boolean => a === e || (Math.min(a.length, e.length) >= 7 && Math.abs(a.length - e.length) <= 3 && (a.endsWith(e) || e.endsWith(a)));

/** `opts.before`: what the cell held before the write (its text). For a phone that the tolerant compare cannot tell from the expected value, "applied" needs exact digit equality (an unchanged phone must not read as saved). */
export function cellMatches(type: string, expected: unknown, cell: ItemCell | undefined, opts: { before?: string } = {}): boolean {
  const v = cell?.value;
  const rec = isObj(v) ? v : {};
  switch (type) {
    case "text":
      return norm(typeof v === "string" ? v : (cell?.text ?? "")) === norm(typeof expected === "string" ? expected : "");
    case "long_text":
      if (isObj(expected) && expected.text === undefined) return norm(typeof rec.text === "string" ? rec.text : (cell?.text ?? "")) === ""; // a clear: an empty cell is the proof
      return isObj(expected) && norm(typeof rec.text === "string" ? rec.text : (cell?.text ?? "")) === norm(String(expected.text ?? ""));
    case "numbers": {
      const e = typeof expected === "string" ? expected : "";
      const a = typeof v === "string" || typeof v === "number" ? String(v) : (cell?.text ?? "");
      return e === "" || a === "" ? e === a : Number(e) === Number(a);
    }
    case "status":
      if (isObj(expected) && expected.index === undefined) return (rec.index === undefined || rec.index === null) && norm(cell?.text ?? "") === ""; // a clear: no label
      return isObj(expected) && rec.index === expected.index;
    case "people": {
      const want = isObj(expected) && Array.isArray(expected.personsAndTeams) ? (expected.personsAndTeams as { id: unknown }[]).map((p) => String(p.id)).sort() : [];
      const have = Array.isArray(rec.personsAndTeams) ? (rec.personsAndTeams as { id: unknown }[]).map((p) => String(p.id)).sort() : [];
      return want.length === have.length && want.every((x, i) => x === have[i]);
    }
    case "date":
      if (isObj(expected) && expected.date === undefined) return !rec.date;
      return isObj(expected) && rec.date === expected.date;
    case "timeline":
      if (isObj(expected) && expected.from === undefined) return !rec.from && !rec.to;
      return isObj(expected) && rec.from === expected.from && rec.to === expected.to;
    case "link":
      if (isObj(expected) && expected.url === undefined) return !rec.url;
      return isObj(expected) && rec.url === expected.url;
    case "checkbox": {
      if (!isObj(expected)) return false;
      const want = expected.checked === "true" || expected.checked === true;
      return (rec.checked === true || rec.checked === "true") === want;
    }
    case "email":
      if (isObj(expected) && expected.email === undefined) return !rec.email;
      return isObj(expected) && rec.email === expected.email;
    case "phone": {
      if (!isObj(expected)) return false;
      const e = digitsOnly(expected.phone);
      const a = digitsOnly(rec.phone);
      if (e === "") return a === ""; // a clear
      // Monday may add a country prefix (at most 3 digits): tolerant, unless the BEFORE value is also the same number under that compare: then only exact digits prove the write
      if (opts.before !== undefined && phoneBridges(digitsOnly(opts.before), e)) return a === e;
      return phoneBridges(a, e);
    }
    default:
      return false;
  }
}
