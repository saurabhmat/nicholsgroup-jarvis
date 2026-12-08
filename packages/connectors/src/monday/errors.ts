// The Monday error map (T-378; docs/specs/tasks-monday.md 6.5, 7.5; `.agent/notes/T-378-vendor-facts.md` section D). Monday sends application errors with HTTP 200 and a body
// `{ data (maybe partial), errors: [{ message, extensions: { code, status_code, retry_in_seconds } }] }`, and transport errors with 400, 401, 403, 429 and 5xx. So the classifier looks at
// `errors[].extensions.code` and `status_code` whatever the HTTP status is.
//
// Monday's own `message` text is NEVER shown, stored or logged (it can quote content): it is read here only to recognise a limit error whose code is missing, and it never leaves this module.
// Everything that leaves is a class, a code from a closed shape, a status and a number of seconds.
import { MONDAY_DAILY_LIMIT_CODE, MONDAY_MAX_RETRY_SECONDS, MONDAY_MIN_RETRY_SECONDS } from "./constants";

export type MondayErrorClass =
  /** The token is not valid (401, `Unauthorized`, an IP restriction). */
  | "auth"
  /** The token's user may not read this board or item (403, `UserUnauthorizedException`, `USER_ACCESS_DENIED`). */
  | "denied"
  | "not_found"
  /** Per minute, complexity budget, concurrency or IP rate. */
  | "rate"
  /** The account's daily call allowance (resets at midnight UTC). */
  | "daily"
  /** One query is too large (`REQUEST_MAX_COMPLEXITY_EXCEEDED`): a smaller query may pass. */
  | "complexity"
  /** A paging cursor that expired or is not valid (the items read so far are kept). */
  | "cursor"
  /** A malformed or refused API version: a configuration fault of ours. */
  | "version"
  | "transient"
  | "other";

export type MondayErrorItem = { code: string | null; status: number | null; retryIn: number | null; class: MondayErrorClass };

const key = (v: string | null): string => (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** A code kept for display or storage only when it is a short token (Monday's codes are identifiers; free text is never kept). */
const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_ ]{0,63}$/;
export const safeCode = (v: unknown): string | null => (typeof v === "string" && SAFE_CODE.test(v.trim()) ? v.trim() : null);

const CODE_CLASS: Record<string, MondayErrorClass> = {
  unauthorized: "auth",
  youripisrestricted: "auth",
  useraccessdenied: "denied",
  userunauthorizedexception: "denied",
  resourcenotfoundexception: "not_found",
  invalidboardidexception: "not_found",
  invaliditemidexception: "not_found",
  complexitybudgetexhausted: "rate",
  ipratelimitexceeded: "rate",
  maxconcurrencyexceeded: "rate",
  ratelimitexceeded: "rate",
  dailylimitexceeded: "daily",
  requestmaxcomplexityexceeded: "complexity",
  cursorexpirederror: "cursor",
  cursorexpiredexception: "cursor",
  invalidcursorexception: "cursor",
  apiversionrequired: "version",
  invalidversionexception: "version",
  internalservererror: "transient",
};

/** Recognises a limit error that has no usable code, from its message (the message itself is discarded). */
function classFromMessage(message: unknown): MondayErrorClass | null {
  if (typeof message !== "string") return null;
  const m = message.toLowerCase();
  if (m.includes("daily limit") || m.includes("daily call")) return "daily";
  if (m.includes("concurrency limit") || m.includes("minute limit") || m.includes("rate limit") || m.includes("complexity budget")) return "rate";
  return null;
}

function classOf(code: string | null, status: number | null, message: unknown): MondayErrorClass {
  const byCode = CODE_CLASS[key(code)];
  if (byCode) return byCode;
  if (status === 401) return "auth";
  if (status === 403) return "denied";
  if (status === 404) return "not_found";
  if (status === 429) return "rate";
  if (status !== null && status >= 500) return "transient";
  return classFromMessage(message) ?? "other";
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : typeof v === "string" && /^[0-9]{1,9}$/.test(v) ? Number(v) : null);

/** Every error of a Monday body (the `errors` array, and the older single-error shape `{ error_code, status_code }`), reduced to class, code, status and wait. Text is dropped. */
export function parseMondayErrors(body: unknown): MondayErrorItem[] {
  if (typeof body !== "object" || body === null) return [];
  const b = body as Record<string, unknown>;
  const out: MondayErrorItem[] = [];
  if (Array.isArray(b.errors)) {
    for (const e of b.errors.slice(0, 50)) {
      if (typeof e !== "object" || e === null) continue;
      const rec = e as Record<string, unknown>;
      const ext = typeof rec.extensions === "object" && rec.extensions !== null ? (rec.extensions as Record<string, unknown>) : {};
      const code = safeCode(ext.code);
      const status = num(ext.status_code);
      out.push({ code, status, retryIn: num(ext.retry_in_seconds), class: classOf(code, status, rec.message) });
    }
  }
  if (out.length === 0 && (typeof b.error_code === "string" || typeof b.error_message === "string")) {
    const code = safeCode(b.error_code);
    const status = num(b.status_code);
    out.push({ code, status, retryIn: num(b.retry_in_seconds), class: classOf(code, status, b.error_message) });
  }
  return out;
}

/** The first error of the most serious class that the call must stop on, or null when every error is of a kind a per-board or per-item answer can carry. */
const FATAL: readonly MondayErrorClass[] = ["auth", "daily", "rate", "version", "transient"];
export const firstFatal = (items: readonly MondayErrorItem[]): MondayErrorItem | null => {
  for (const c of FATAL) {
    const hit = items.find((i) => i.class === c);
    if (hit) return hit;
  }
  return null;
};

/** `Retry-After` (seconds), the `RateLimit` header's `t` or `reset` parameter, and `retry_in_seconds` of the error: the largest, at least 60 seconds, at most a day (spec 6.5). */
export function waitSeconds(input: { retryIn?: readonly (number | null)[]; retryAfterHeader?: string | null; rateLimitHeader?: string | null }): number {
  const vals: number[] = [];
  for (const r of input.retryIn ?? []) if (r !== null && r !== undefined) vals.push(r);
  const ra = input.retryAfterHeader?.trim();
  if (ra && /^[0-9]{1,9}$/.test(ra)) vals.push(Number(ra));
  const rl = input.rateLimitHeader;
  if (rl) {
    for (const m of rl.matchAll(/(?:^|[;,\s])(?:t|reset)=(\d{1,9})(?![\d.])/g)) vals.push(Number(m[1]));
  }
  const biggest = vals.length ? Math.max(...vals) : 0;
  return Math.min(MONDAY_MAX_RETRY_SECONDS, Math.max(MONDAY_MIN_RETRY_SECONDS, Math.ceil(biggest)));
}

/** Seconds until the next midnight UTC (when the daily allowance resets), at least one. */
export function secondsToMidnightUtc(nowMs: number): number {
  const d = new Date(nowMs);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - nowMs) / 1000));
}

export const isDailyLimit = (code: string | null | undefined): boolean => key(code ?? null) === key(MONDAY_DAILY_LIMIT_CODE);
export const isComplexityTooBig = (code: string | null | undefined): boolean => key(code ?? null) === "requestmaxcomplexityexceeded";
export const isCursorError = (code: string | null | undefined): boolean => CODE_CLASS[key(code ?? null)] === "cursor";

/** The code of a 2xx answer whose body could not be read as a JSON object (T-381 A1): not an error Monday named, so a write that gets it has an UNKNOWN outcome. */
export const MONDAY_UNREADABLE_CODE = "UNREADABLE_BODY";
