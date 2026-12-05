// Finance page (T-244): net income for the selected period (core.finance_pnl) and the overview (core.finance_overview: open AR total and the A/R account line).
// Cash, bills, aging and the unmapped counts come from the same reads Home uses (home-finance.ts,
// home-finance-detail.ts). Every figure is computed in SQL (rule 7); this file maps rows defensively, formats, and chooses the
// words for empty states. It never adds, subtracts or estimates a figure, and never shows a sample number.
import type { Guards } from "@nichols/core/auth";
import type { LaneClient } from "@nichols/core/lane-router";
import { count, formatAsOf, formatMoney, instant, num, text, type FinanceState } from "./home-finance";

export const PERIOD_KEYS = ["week", "mtd", "last_month", "ytd"] as const;
export type FinancePeriod = (typeof PERIOD_KEYS)[number];
export const DEFAULT_PERIOD: FinancePeriod = "mtd";
export const PERIOD_LABEL: Record<FinancePeriod, string> = { week: "This week (Sat–Fri)", mtd: "Month to date", last_month: "Last month", ytd: "Year to date" };

/** The `?period=` search param: anything but one of the four keys (unknown, repeated, missing) is the default. */
export function parsePeriod(value: unknown): FinancePeriod {
  return typeof value === "string" && (PERIOD_KEYS as readonly string[]).includes(value) ? (value as FinancePeriod) : DEFAULT_PERIOD;
}

// ---------------------------------------------------------------------------------------------------------- accounting basis (T-333)

export const BASES = ["accrual", "cash"] as const;
export type FinanceBasis = (typeof BASES)[number];
export const BASIS_LABEL: Record<FinanceBasis, string> = { accrual: "Accrual", cash: "Cash" };

/**
 * The `?basis=` search param: exactly the string `cash` or `accrual`; a repeated key (an array), another type or any other text is NONE (null), meaning the default
 * basis that SQL returns. The value is never echoed: links are built from the two literals above, never from the request.
 */
export function parseBasis(value: unknown): FinanceBasis | null {
  return value === "accrual" || value === "cash" ? value : null;
}

/**
 * A link to the company Finance page. Only whitelisted values are written: the period key when it is not the default period, the basis when it is given (the caller passes a basis only when
 * it is not the company's default, so the default basis has no key). Period links keep the basis; basis links keep the period.
 */
export function financeHref(base: string, opts: { period?: FinancePeriod | null; basis?: FinanceBasis | null }): string {
  const q: string[] = [];
  if (opts.period && opts.period !== DEFAULT_PERIOD && PERIOD_KEYS.includes(opts.period)) q.push(`period=${opts.period}`);
  if (opts.basis && BASES.includes(opts.basis)) q.push(`basis=${opts.basis}`);
  return q.length === 0 ? base : `${base}?${q.join("&")}`;
}

const STATES: readonly string[] = ["not_connected", "no_data", "mapping_missing", "ok", "no_access"];
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (v: unknown): string | null => (typeof v === "string" && YMD.test(v.slice(0, 10)) ? v.slice(0, 10) : null);

// ---------------------------------------------------------------------------------------------------------- net income

export type FinancePnl =
  | { state: "unavailable" }
  | { state: "no_access" }
  | {
      state: Exclude<FinanceState, "no_access">;
      period: FinancePeriod;
      asOf: string | null;
      /** The requested window (calendar dates, America/New_York), also when nothing is cached. */
      windowStart: string | null;
      windowEnd: string | null;
      reason: string | null;
      income: number | null;
      expenses: number | null;
      net: number | null;
      start: string | null;
      end: string | null;
      /** The basis the report's own header states (`pnl_method`), or null when it states none. */
      method: string | null;
      /** The basis asked for after the default (`basis`), the company's default (`default_basis`) and what the cached row was requested with (`pnl_basis_requested`): the words accrual or cash, else null. */
      basis: FinanceBasis | null;
      defaultBasis: FinanceBasis | null;
      basisRequested: FinanceBasis | null;
      partial: boolean;
      reportAsOf: string | null;
    };

export function toFinancePnl(data: unknown, period: FinancePeriod): FinancePnl {
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || typeof row.state !== "string" || !STATES.includes(row.state) || row.state === "no_access") return { state: "no_access" };
  return {
    state: row.state as Exclude<FinanceState, "no_access">,
    period,
    asOf: instant(row.as_of),
    windowStart: ymd(row.window_start),
    windowEnd: ymd(row.window_end),
    reason: text(row.pnl_reason),
    income: num(row.pnl_income),
    expenses: num(row.pnl_expenses),
    net: num(row.pnl_net),
    start: ymd(row.pnl_start),
    end: ymd(row.pnl_end),
    method: text(row.pnl_method),
    basis: parseBasis(row.basis),
    defaultBasis: parseBasis(row.default_basis),
    basisRequested: parseBasis(row.pnl_basis_requested),
    partial: row.pnl_partial === true,
    reportAsOf: instant(row.pnl_as_of),
  };
}

type Db = Pick<LaneClient, "schema">;

/** `basis` null = the company's default (the argument is not sent). A database error (for example the older functions that lack `last_month` or `p_basis`) throws: the page shows its error state, never a figure. */
export async function loadFinancePnl(client: Db, laneId: string, period: FinancePeriod, basis: FinanceBasis | null = null): Promise<FinancePnl> {
  const { data, error } = await client.schema("core").rpc("finance_pnl", { p_lane: laneId, p_period: period, ...(basis ? { p_basis: basis } : {}) });
  if (error) throw new Error("finance net income unavailable");
  return toFinancePnl(data, period);
}

export async function financePnlFor(g: Pick<Guards, "requireLane">, laneId: string, period: FinancePeriod, load = loadFinancePnl, basis: FinanceBasis | null = null): Promise<FinancePnl> {
  try {
    const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
    return await load(client, laneId, period, basis);
  } catch (e) {
    console.error("[finance] net income unavailable", { laneId, reason: e instanceof Error ? e.name : typeof e });
    return { state: "unavailable" };
  }
}

const PNL_REASONS: Record<string, string> = {
  report_not_cached: "The report for this period is not synced yet. QuickBooks reports are fetched nightly",
  basis_mismatch: "The report is in another accounting basis than the one asked for, so it is not shown",
  parent_figure_unverified: "The report has a parent account figure that could not be checked against QuickBooks' total",
  report_not_split_by_class: "The report is not split by class yet",
  report_has_columns: "The report could not be read",
  figure_unreadable: "The report could not be read",
  report_empty: "No income or expense lines in this period",
};
/** With the basis known, a report that is not cached says which basis is waiting: "The Cash basis report is fetched nightly; it has not been read yet." */
export const pnlReasonText = (reason: string, basis: FinanceBasis | null = null): string =>
  reason === "report_not_cached" && basis ? `The ${BASIS_LABEL[basis]} basis report is fetched nightly; it has not been read yet.` : (PNL_REASONS[reason] ?? "Not available yet");

/**
 * The card's basis line, from what QuickBooks stated in the report header (`pnl_method`), never from the configuration: "Cash basis, as stated by QuickBooks";
 * when the header states none: "Basis not stated by QuickBooks; Cash was asked for".
 */
export function basisLine(p: { method: string | null; basisRequested: FinanceBasis | null; basis: FinanceBasis | null }): string {
  const stated = parseBasis(p.method);
  if (stated) return `${BASIS_LABEL[stated]} basis, as stated by QuickBooks`;
  const asked = p.basisRequested ?? p.basis;
  return asked ? `Basis not stated by QuickBooks; ${BASIS_LABEL[asked]} was asked for` : "Basis not stated by QuickBooks";
}

// ---------------------------------------------------------------------------------------------------------- overview

export type FinanceOverview =
  | { state: "unavailable" }
  | { state: "no_access" }
  | {
      state: Exclude<FinanceState, "no_access">;
      asOf: string | null;
      lastSyncAt: string | null;
      /** T-332: when the processed figures (AR total) were read from QuickBooks, and the start of QuickBooks' newest whole-connection read; null = not recorded (also the SQL before part 46). */
      dataReadAt: string | null;
      lastReadAt: string | null;
      connectionStatus: string | null;
      /** Open AR of the own entity: equals the sum of the aging buckets (SQL). */
      arTotal: number | null;
      arInvoices: number;
      /** QuickBooks' own A/R account beside the invoice total (T-336 b); null when the database function does not return the columns. */
      arAccount: ArAccountLine | null;
    };

/** The A/R account columns of `core.finance_overview`: the three figures are meaningful only with `reason` null; with a reason they are never shown. */
export type ArAccountLine = { reason: string | null; balance: number | null; difference: number | null; asOf: string | null };

function toArAccount(row: Record<string, unknown>): ArAccountLine | null {
  if (row.ar_account_reason === undefined && row.ar_account_balance === undefined) return null; // the older function: no such columns
  return { reason: text(row.ar_account_reason), balance: num(row.ar_account_balance), difference: num(row.ar_account_difference), asOf: instant(row.ar_account_as_of) };
}

export function toFinanceOverview(data: unknown): FinanceOverview {
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || typeof row.state !== "string" || !STATES.includes(row.state) || row.state === "no_access") return { state: "no_access" };
  return {
    state: row.state as Exclude<FinanceState, "no_access">,
    asOf: instant(row.as_of),
    lastSyncAt: instant(row.last_sync_at),
    dataReadAt: instant(row.data_read_at),
    lastReadAt: instant(row.last_read_at),
    connectionStatus: text(row.connection_status),
    arTotal: num(row.ar_total),
    arInvoices: count(row.ar_invoices),
    arAccount: toArAccount(row),
  };
}

export async function loadFinanceOverview(client: Db, laneId: string): Promise<FinanceOverview> {
  const { data, error } = await client.schema("core").rpc("finance_overview", { p_lane: laneId });
  if (error) throw new Error("finance overview unavailable");
  return toFinanceOverview(data);
}

export async function financeOverviewFor(g: Pick<Guards, "requireLane">, laneId: string, load = loadFinanceOverview): Promise<FinanceOverview> {
  try {
    const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
    return await load(client, laneId);
  } catch (e) {
    console.error("[finance] overview unavailable", { laneId, reason: e instanceof Error ? e.name : typeof e });
    return { state: "unavailable" };
  }
}

// ---------------------------------------------------------------------------------------------------------- wording

const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
/** "Nov 14, 2026" for a YYYY-MM-DD calendar date (no time zone shift). */
export const formatDay = (d: string): string => DAY.format(new Date(`${d}T00:00:00Z`));

/** "Nov 1, 2026 – Nov 14, 2026", or one day when both ends are the same. */
export const formatRange = (start: string, end: string): string => (start === end ? formatDay(start) : `${formatDay(start)} – ${formatDay(end)}`);

/** "{Company} invoices only": the receivables card says whose invoices the figure is (the company name comes from the lane record, never a literal). */
export const invoicesOnlyLine = (companyName: string): string => `${companyName} invoices only`;

const AR_ACCOUNT_REASONS: Record<string, string> = {
  not_verified_yet: "not available yet",
  withheld: "withheld because some invoices are not stored for privacy reasons",
  not_one_company: "not comparable: the company file has several companies",
  several_connections: "not comparable: there are several QuickBooks connections",
  no_ar_account: "not available",
  unreadable: "not available",
};

/**
 * The line under the receivables card (T-336 b), or null when the database function did not return the A/R account columns. With a reason the figures are not shown (withheld exactly when SQL says so);
 * a missing figure without a reason is shown as "not available" (fail closed). The difference is SQL's own field: nothing is subtracted here.
 */
export function arAccountLine(a: ArAccountLine | null): string | null {
  if (a === null) return null;
  if (a.reason !== null) return `QuickBooks A/R account balance: ${AR_ACCOUNT_REASONS[a.reason] ?? "not available"}`;
  if (a.balance === null || a.difference === null) return "QuickBooks A/R account balance: not available";
  return `QuickBooks A/R account balance ${formatMoney(a.balance)} · Difference ${formatMoney(a.difference)}${a.asOf ? ` · as of ${formatAsOf(a.asOf)}` : ""}`;
}
