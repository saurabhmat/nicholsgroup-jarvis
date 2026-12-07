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

// eslint-disable-next-line no-control-regex -- the point is to refuse control characters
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

/** `archiveLabels` (the company's settings) keeps the archive label out of the status picker. */
export function toMondayValue(column: Pick<RawColumn, "type" | "settings">, input: unknown, archiveLabels: readonly string[]): ValueResult {
  if (!isEditableType(column.type)) return refuse("type_not_editable");
  switch (column.type) {
    case "text":
      return textOk(input, 2000, false) ? ok(input) : refuse("invalid_value");
    case "long_text":
      return textOk(input, 10_000, true) ? ok({ text: input }) : refuse("invalid_value");
    case "numbers":
      return typeof input === "string" && (input === "" || /^-?\d{1,15}(\.\d{1,8})?$/.test(input)) ? ok(input) : refuse("invalid_value");
    case "status": {
      if (typeof input !== "string" || input.trim() === "") return refuse("invalid_value");
      const hit = statusLabels(column.settings).find((l) => l.label === input.trim());
      if (!hit) return refuse("label_not_found");
      if (isArchiveLabel(hit.label, archiveLabels)) return refuse("label_is_archive");
      return ok({ index: hit.index });
    }
    case "people":
      return Array.isArray(input) && input.length <= 50 && input.every((x) => typeof x === "string" && /^[1-9][0-9]{0,19}$/.test(x)) && new Set(input).size === input.length
        ? ok({ personsAndTeams: (input as string[]).map((id) => ({ id: Number(id), kind: "person" })) })
        : refuse("invalid_value");
    case "date":
      return isIsoDate(input) ? ok({ date: input }) : refuse("invalid_value");
    case "timeline":
      return isObj(input) && isIsoDate(input.from) && isIsoDate(input.to) && input.from <= input.to ? ok({ from: input.from, to: input.to }) : refuse("invalid_value");
    case "link": {
      if (!isObj(input) || typeof input.url !== "string" || !textOk(input.text, 200, false) || input.url.length > 2000) return refuse("invalid_value");
      try {
        const u = new URL(input.url);
        if (!["http:", "https:", "mailto:"].includes(u.protocol)) return refuse("invalid_value");
      } catch {
        return refuse("invalid_value");
      }
      return ok({ url: input.url, text: input.text });
    }
    case "checkbox":
      return typeof input === "boolean" ? ok({ checked: input ? "true" : "false" }) : refuse("invalid_value");
    case "email":
      return typeof input === "string" && input.length <= 254 && /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/.test(input) ? ok({ email: input, text: input }) : refuse("invalid_value");
    case "phone":
      return isObj(input) && typeof input.phone === "string" && /^\+?[0-9 ()-]{5,20}$/.test(input.phone) && typeof input.country === "string" && /^[A-Z]{2}$/.test(input.country)
        ? ok({ phone: input.phone, countryShortName: input.country })
        : refuse("invalid_value");
    default:
      return refuse("type_not_editable");
  }
}

const norm = (s: string): string => s.normalize("NFC").replace(/\r\n?/g, "\n").trim();
/** The text of a cell as it is compared with what the person saw (`before`): NFC, line breaks as `\n`, trimmed; an empty cell is "". */
export const cellText = (cell: ItemCell | undefined): string => norm(cell?.text ?? "");
export const sameText = (a: string, b: string): boolean => norm(a) === norm(b);

const digitsOnly = (s: unknown): string => String(s ?? "").replace(/\D/g, "");

/** Whether `cell` (read back from Monday) holds `expected` (the value built by `toMondayValue`) for a column of `type`. Tolerant of the extra keys Monday adds to a stored value. */
export function cellMatches(type: string, expected: unknown, cell: ItemCell | undefined): boolean {
  const v = cell?.value;
  const rec = isObj(v) ? v : {};
  switch (type) {
    case "text":
      return norm(typeof v === "string" ? v : (cell?.text ?? "")) === norm(typeof expected === "string" ? expected : "");
    case "long_text":
      return isObj(expected) && norm(typeof rec.text === "string" ? rec.text : (cell?.text ?? "")) === norm(String(expected.text ?? ""));
    case "numbers": {
      const e = typeof expected === "string" ? expected : "";
      const a = typeof v === "string" || typeof v === "number" ? String(v) : (cell?.text ?? "");
      return e === "" || a === "" ? e === a : Number(e) === Number(a);
    }
    case "status":
      return isObj(expected) && rec.index === expected.index;
    case "people": {
      const want = isObj(expected) && Array.isArray(expected.personsAndTeams) ? (expected.personsAndTeams as { id: unknown }[]).map((p) => String(p.id)).sort() : [];
      const have = Array.isArray(rec.personsAndTeams) ? (rec.personsAndTeams as { id: unknown }[]).map((p) => String(p.id)).sort() : [];
      return want.length === have.length && want.every((x, i) => x === have[i]);
    }
    case "date":
      return isObj(expected) && rec.date === expected.date;
    case "timeline":
      return isObj(expected) && rec.from === expected.from && rec.to === expected.to;
    case "link":
      return isObj(expected) && rec.url === expected.url;
    case "checkbox":
      return isObj(expected) && String(rec.checked ?? "false") === String(expected.checked);
    case "email":
      return isObj(expected) && rec.email === expected.email;
    case "phone":
      return isObj(expected) && digitsOnly(rec.phone) === digitsOnly(expected.phone);
    default:
      return false;
  }
}
