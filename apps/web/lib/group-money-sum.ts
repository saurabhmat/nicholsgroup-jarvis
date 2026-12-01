// Group Home, "Money by company": the row "Sum of the companies shown" (docs/specs/group-view.md 9.7.1).
// Pure: no I/O, no clock read (the request time is passed in), no log, nothing stored. It adds the figures the section already shows, each company's own SQL figure, in WHOLE CENTS with BigInt from the exact decimal text
// `toHomeFinance` kept (`totalText`, `over30Text`, `netText`). No floating point anywhere on a figure. Each column is decided on its own: either the exact sum, or "Sum not shown: {reason}" for
// the FIRST failing condition, in the order of the spec's table. It is a sum of what is shown, not a consolidation. It is given only the companies that are drawn.
import { localDate } from "@nichols/briefing/domain";
import { financeCards, formatAsOf, formatMonth, isBehind, type FinanceCardKey, type HomeFinanceView } from "./home-finance";

export type SumRow = { laneId: string; laneName: string; finance: Exclude<HomeFinanceView, { state: "no_access" }> };
export type SumColumn = "cash" | "ar30" | "pnl";
export type ColumnSum = { value: string; asOf: string; asOfLine: string; qualifier?: string } | { notShown: string };
export type MoneySum = Record<SumColumn, ColumnSum>;

// BigInt literals (0n) need a compile target of ES2020; this app targets lower, so the constants are made with BigInt().
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);
const NY = "America/New_York";
export const NOT_SHOWN = "Sum not shown: ";

// ---------------------------------------------------------------------------------------------------------- exact cents

/** Whole cents of an exact decimal text ("-12.5" is -1250n), or null when the text is not a plain decimal of at most 2 decimals. */
export function centsOf(t: string | null | undefined): bigint | null {
  if (typeof t !== "string") return null;
  const m = /^(-?)(\d{1,18})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const cents = BigInt(`${m[2] ?? "0"}${(m[3] ?? "").padEnd(2, "0")}`);
  return m[1] === "-" ? -cents : cents;
}

/** "$1,234.56" / "-$20.00" from whole cents, exactly (the style of formatMoney, with no floating point). */
export function formatCents(c: bigint): string {
  const neg = c < ZERO;
  const abs = neg ? -c : c;
  const whole = (abs / HUNDRED).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (abs % HUNDRED).toString().padStart(2, "0");
  return `${neg ? "-" : ""}$${whole}.${frac}`;
}

// ---------------------------------------------------------------------------------------------------------- reasons

const lowerFirst = (s: string): string => (s === "" ? s : `${s.charAt(0).toLowerCase()}${s.slice(1)}`);
const and = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`);
const possessive = (names: readonly string[]): string => and(names.map((n) => `${n}'s`));

/** T-332: the cash and AR as-of is the company's read time with no fallback (a processing time or a sync time would claim to be the data's time): a company without one refuses the sum (condition 2, fail closed). The P&L keeps the report's own time. */
/** What one company contributes to one column, read from its view. */
type Part = { row: SumRow; text: string | null; hasFigure: boolean; asOf: string | null; caveat: string | null };

/** An as-of time that is a real instant, or null (a text that is not a time counts as no time: it could not be put on a day). */
const instantOrNull = (t: string | null): string | null => (t !== null && !Number.isNaN(Date.parse(t)) ? t : null);
/** Whether a caveat applies is read from the DATA (never from the card's wording); the text is the card's own line, with this fixed one if the card has none. */
const CAVEAT_WITHOUT_TEXT = "Has a caveat on this figure";

function partOf(row: SumRow, col: SumColumn, now: Date): Part {
  const v = row.finance;
  const cardOf = (key: FinanceCardKey) => financeCards(v, now).find((c) => c.key === key);
  if (v.state !== "ok") return { row, text: null, hasFigure: false, asOf: null, caveat: null };
  // "Has a figure" is the card's own rule: the sum adds what the row above it shows.
  if (col === "cash") {
    const has = v.cash.reason === null && v.cash.total !== null;
    return { row, hasFigure: has, text: has ? (v.cash.totalText ?? null) : null, asOf: instantOrNull(v.dataReadAt), caveat: v.cash.unmapped > 0 ? (cardOf("cash")?.flags[0] ?? CAVEAT_WITHOUT_TEXT) : null };
  }
  if (col === "ar30") {
    const has = v.ar.reason === null && v.ar.over30 !== null;
    return { row, hasFigure: has, text: has ? (v.ar.over30Text ?? null) : null, asOf: instantOrNull(v.dataReadAt), caveat: v.ar.unmapped > 0 ? (cardOf("ar30")?.flags[0] ?? CAVEAT_WITHOUT_TEXT) : null };
  }
  const has = v.pnl.reason === null && v.pnl.net !== null && v.pnl.income !== null && v.pnl.expenses !== null;
  return { row, hasFigure: has, text: has ? (v.pnl.netText ?? null) : null, asOf: instantOrNull(v.pnl.asOf ?? v.asOf), caveat: v.pnl.partial ? (cardOf("pnl")?.flags[0] ?? CAVEAT_WITHOUT_TEXT) : null };
}

/** The reason a column's sum is not shown (the first failing condition of 9.7.1, in its order), or the exact sum. */
function decide(rows: readonly SumRow[], col: SumColumn, now: Date): ColumnSum {
  const parts = rows.map((r) => partOf(r, col, now));
  const no = (reason: string): ColumnSum => ({ notShown: `${NOT_SHOWN}${reason}` });
  const names = (ps: readonly Part[]) => ps.map((p) => p.row.laneName);

  // 1. a figure is missing (state not ok, a reason set, a null value), or has no exact text
  const missing = parts.filter((p) => !p.hasFigure);
  if (missing.length > 0) return no(`no figure for ${and(names(missing))}`);
  if (parts.some((p) => p.text === null || centsOf(p.text) === null)) return no("cannot be added exactly");
  // 2. no as-of time
  const noAsOf = parts.filter((p) => p.asOf === null);
  if (noAsOf.length > 0) return no(`no as-of time for ${and(names(noAsOf))}`);
  // 3. the as-of times fall on different New York calendar days
  const days = new Set(parts.map((p) => localDate(new Date(p.asOf ?? ""), NY)));
  if (days.size > 1) return no("the figures are not from the same day");
  if (col === "pnl") {
    // 4. the months differ
    const ps = rows.map((r) => (r.finance.state === "ok" ? r.finance.pnl : null));
    const key = (p: (typeof ps)[number]) => (p && p.start !== null && p.end !== null ? `${p.start}|${p.end}` : null);
    const keys = ps.map(key);
    if (keys.some((k) => k === null) || new Set(keys).size > 1) return no("the months differ");
    // 5. the accounting method is unknown for one, or differs
    const unknown = rows.filter((r) => r.finance.state === "ok" && r.finance.pnl.method === null);
    if (unknown.length > 0) return no(`accounting method unknown for ${and(unknown.map((r) => r.laneName))}`);
    if (new Set(ps.map((p) => p?.method)).size > 1) return no("the accounting methods differ");
  }
  // 6. a shared bank account
  if (col === "cash" && rows.some((r) => r.finance.state === "ok" && r.finance.cash.accounts.some((a) => a.shared))) return no("a bank account is shared between companies");
  // 7. a caveat on the figure
  const caveated = parts.filter((p) => p.caveat !== null);
  // The only caveat on the P&L figure is "payroll accounts are not included" (T-335): said once for the companies concerned, so one or two companies read grammatically.
  if (col === "pnl" && caveated.length > 0) return no(`${possessive(names(caveated))} payroll accounts are not included`);
  if (caveated.length > 0) return no(caveated.map((p) => `${p.row.laneName} ${lowerFirst(p.caveat ?? "").replace(/\.$/, "")}`).join(" and "));
  // 8. the QuickBooks connection needs attention
  const stale = rows.filter((r) => r.finance.state === "ok" && (r.finance.connectionStatus === "reconnect_required" || r.finance.connectionStatus === "degraded"));
  if (stale.length > 0) return no(`${possessive(stale.map((r) => r.laneName))} QuickBooks figures may be out of date`);
  // 9. a company's figures are behind QuickBooks (T-330): after the connection reason (8) and before the sum. The same test as the card flag (`isBehind`); the P&L sum is not affected.
  if (col !== "pnl") {
    const behind = rows.filter((r) => r.finance.state === "ok" && isBehind({ lastSyncAt: r.finance.lastSyncAt, lastReadAt: r.finance.lastReadAt, dataReadAt: r.finance.dataReadAt, processedAt: r.finance.asOf }));
    if (behind.length > 0) return no(`${possessive(behind.map((r) => r.laneName))} figures are behind QuickBooks`);
  }

  let total = ZERO;
  for (const p of parts) total += centsOf(p.text) ?? ZERO;
  const earliest = parts.map((p) => p.asOf ?? "").reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
  const first = rows[0]?.finance;
  const month = col === "pnl" && first?.state === "ok" && first.pnl.start ? formatMonth(first.pnl.start) : "this month";
  return { value: formatCents(total), asOf: earliest, asOfLine: `As of ${formatAsOf(earliest)}`, ...(col === "pnl" ? { qualifier: `Net, ${month}` } : {}) };
}

/**
 * The sum of the companies shown, per column. `rows` are exactly the companies drawn in the section, in drawn order (the caller draws the row only for two or more). The result is built
 * from the view each company's own SQL gave; it is never stored, logged or given to a model.
 */
export function sumShown(rows: readonly SumRow[], now: Date): MoneySum {
  return { cash: decide(rows, "cash", now), ar30: decide(rows, "ar30", now), pnl: decide(rows, "pnl", now) };
}
