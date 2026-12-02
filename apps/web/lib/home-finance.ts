// Home finance cards (T-233): cash (book balance), AR over 30 days and P&L month to date from `core.home_finance`, the
// read-only SQL function over fin.* (SECURITY INVOKER: RLS applies, AAL2 + the finance view). Every figure is computed in
// SQL (rule 7); this file only maps the row, formats money and dates, and chooses the words for an empty state. It never
// adds, subtracts or estimates anything, and never shows a sample number.
import type { Guards } from "@nichols/core/auth";
import type { LaneClient } from "@nichols/core/lane-router";

const BUSINESS_TZ = "America/New_York";

export type FinanceState = "not_connected" | "no_data" | "mapping_missing" | "ok" | "no_access";

export type CashAccount = { name: string; bookBalance: number | null; shared: boolean };

export type HomeFinanceView =
  | { state: "unavailable" }
  | { state: "no_access" }
  | {
      state: Exclude<FinanceState, "no_access">;
      asOf: string | null;
      lastSyncAt: string | null;
      /** core.connections.status of the QuickBooks connection (reconnect_required, degraded...), or null. */
      connectionStatus: string | null;
      cash: { reason: string | null; total: number | null; /** exact decimal text of `total` (T-317), or null when it cannot be known exactly */ totalText: string | null; asOf: string | null; accounts: CashAccount[]; unmapped: number; /** T-331: bank accounts left out on purpose (config), their names (at most 20), and the names of the unmapped ones (same cap). */ leftOut: number; leftOutNames: string[]; unmappedNames: string[] };
      ar: { reason: string | null; over30: number | null; over30Text: string | null; invoices: number; unmapped: number };
      pnl: { reason: string | null; income: number | null; expenses: number | null; net: number | null; netText: string | null; start: string | null; end: string | null; method: string | null; partial: boolean; asOf: string | null };
    };

const STATES: readonly string[] = ["not_connected", "no_data", "mapping_missing", "ok", "no_access"];

export const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
/**
 * The exact decimal text of a numeric(18,2) figure (T-317, docs/specs/group-view.md 9.7.1), or null when it cannot be known exactly.
 * A JSON string is kept when it is a plain decimal of up to 16 integer digits and 2 decimals. A JSON number n becomes String(n) (the shortest text that reads back as n), kept only
 * when it has at most 13 integer digits and 2 decimals (at most 15 significant digits: the digits JavaScript has not already lost). No arithmetic on the text.
 */
const EXACT_STRING = /^-?\d{1,16}(\.\d{1,2})?$/;
const EXACT_NUMBER = /^-?\d{1,13}(\.\d{1,2})?$/;
export const exactText = (v: unknown): string | null => {
  if (typeof v === "string") return EXACT_STRING.test(v) ? v : null;
  if (typeof v === "number" && Number.isFinite(v)) {
    const t = String(v);
    return EXACT_NUMBER.test(t) ? t : null;
  }
  return null;
};
export const count = (v: unknown): number => {
  const n = num(v);
  return n !== null && n >= 0 ? Math.floor(n) : 0;
};
export const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
export const instant = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** A list of names from SQL (jsonb array of strings): anything else is an empty list (the old SQL has no such column). Text only. */
function toNames(v: unknown): string[] {
  return Array.isArray(v) ? v.flatMap((x: unknown) => (typeof x === "string" && x.trim() !== "" ? [x] : [])) : [];
}

function toAccounts(v: unknown): CashAccount[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((a: unknown) => {
    if (typeof a !== "object" || a === null) return [];
    const r = a as Record<string, unknown>;
    const name = text(r.name);
    return name ? [{ name, bookBalance: num(r.book_balance), shared: r.shared === true }] : [];
  });
}

/** The one row of core.home_finance as the page uses it. Unknown states fail closed to no_access (nothing shown). */
export function toHomeFinance(data: unknown): HomeFinanceView {
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || typeof row.state !== "string" || !STATES.includes(row.state)) return { state: "no_access" };
  if (row.state === "no_access") return { state: "no_access" };
  return {
    state: row.state as Exclude<FinanceState, "no_access">,
    asOf: instant(row.as_of),
    lastSyncAt: instant(row.last_sync_at),
    connectionStatus: text(row.connection_status),
    cash: { reason: text(row.cash_reason), total: num(row.cash_total), totalText: exactText(row.cash_total), asOf: instant(row.cash_as_of), accounts: toAccounts(row.cash_accounts), unmapped: count(row.cash_unmapped), leftOut: count(row.cash_left_out), leftOutNames: toNames(row.cash_left_out_names), unmappedNames: toNames(row.cash_unmapped_names) },
    ar: { reason: text(row.ar_reason), over30: num(row.ar_over_30), over30Text: exactText(row.ar_over_30), invoices: count(row.ar_invoices), unmapped: count(row.ar_unmapped) },
    pnl: {
      reason: text(row.pnl_reason),
      income: num(row.pnl_income),
      expenses: num(row.pnl_expenses),
      net: num(row.pnl_net), netText: exactText(row.pnl_net),
      start: text(row.pnl_start),
      end: text(row.pnl_end),
      method: text(row.pnl_method),
      partial: row.pnl_partial === true,
      asOf: instant(row.pnl_as_of),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------- formatting

const MONEY = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "$1,234.56" / "-$20.00": formatting only. */
export const formatMoney = (n: number): string => MONEY.format(n);

const WHEN = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: BUSINESS_TZ });
/** "Nov 11, 3:00 PM ET". */
export const formatAsOf = (iso: string): string => `${WHEN.format(new Date(iso))} ET`;

const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
/** "November 2026" for a YYYY-MM-DD date string (no time zone shift: it is a calendar date). */
export const formatMonth = (ymd: string): string => MONTH.format(new Date(`${ymd}T00:00:00Z`));

// ---------------------------------------------------------------------------------------------------------- honest wording (T-330, T-335, T-337)

/**
 * How far the processed figures may trail the last QuickBooks read before the page says so (T-330). The sync interval of a company
 * (lane_config finance.qbo_sync.interval_hours, default 4) is not among the fields the page reads, so this is one fixed 6 hours:
 * the default interval plus a margin. Only two times the view already carries are compared; nothing is computed from a figure.
 */
export const BEHIND_AFTER_MS = 6 * 60 * 60 * 1000;
/** How long QuickBooks itself may go unread (three missed 4-hourly reads) before the page says so (T-330 review fix 3). */
export const NOT_READ_AFTER_MS = 12 * 60 * 60 * 1000;

const asTime = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN);

/**
 * THE rule for "behind" (the only copy): the last successful QuickBooks read is newer than the last successful processing by more than
 * BEHIND_AFTER_MS. False when either time is missing or not a time.
 */
export function isBehind(lastSyncAt: string | null | undefined, processedAt: string | null | undefined): boolean {
  const sync = asTime(lastSyncAt);
  const done = asTime(processedAt);
  return !Number.isNaN(sync) && !Number.isNaN(done) && sync - done > BEHIND_AFTER_MS;
}

/**
 * THE rule for "QuickBooks has not been read lately" (the only copy): the last successful read is older than NOT_READ_AFTER_MS at `now`
 * (passed in: no clock is read here). False when the time is missing or not a time, or `now` is not a valid date.
 */
export function isNotReadLately(lastSyncAt: string | null | undefined, now: Date): boolean {
  const sync = asTime(lastSyncAt);
  return !Number.isNaN(sync) && !Number.isNaN(now.getTime()) && now.getTime() - sync > NOT_READ_AFTER_MS;
}

/** The full sentence for "behind" (shown once on a page), or null when not behind. */
export function behindLine(lastSyncAt: string | null | undefined, processedAt: string | null | undefined): string | null {
  if (!isBehind(lastSyncAt, processedAt)) return null;
  return `QuickBooks was last read ${formatAsOf(lastSyncAt as string)}. These figures were last updated ${formatAsOf(processedAt as string)}. Newer changes are not shown yet.`;
}
/** The full sentence for "QuickBooks not read lately", or null. */
export function notReadLine(lastSyncAt: string | null | undefined, now: Date): string | null {
  return isNotReadLately(lastSyncAt, now) ? `QuickBooks was last read ${formatAsOf(lastSyncAt as string)}. Figures may be out of date.` : null;
}

export type Staleness = { kind: "not_read" | "behind"; /** The one full sentence for the page. */ line: string; /** The short flag for a card, tile or table cell. */ flag: string };
/**
 * What a figure drawn from processed data must say, or null. "Not read lately" wins over "behind" when both apply: if QuickBooks itself
 * has not been read for a long time, that is the truer and more useful statement (the processing time is then old as well).
 */
export function staleness(lastSyncAt: string | null | undefined, processedAt: string | null | undefined, now: Date): Staleness | null {
  const notRead = notReadLine(lastSyncAt, now);
  if (notRead) return { kind: "not_read", line: notRead, flag: `Last read ${formatAsOf(lastSyncAt as string)}` };
  const behind = behindLine(lastSyncAt, processedAt);
  if (behind) return { kind: "behind", line: behind, flag: `Not updated since ${formatAsOf(processedAt as string)}` };
  return null;
}

/** `staleness` for a view that carries both times (`asOf` is the last processing time while the state is ok). */
export function viewStaleness(view: HomeFinanceView, now: Date): Staleness | null {
  return view.state === "ok" ? staleness(view.lastSyncAt, view.asOf, now) : null;
}

/**
 * The notices under a Finance page header, said once (T-330 review fix 1, 3): the connection note and the staleness line. When the
 * connection note already says the figures may be out of date and QuickBooks was not read lately, there is ONE notice (the connection
 * note with the read time added), never two for the same thing.
 */
export function pageNotices(input: { connectionStatus: string | null; lastSyncAt: string | null; processedAt: string | null }, now: Date): { connection: string | null; line: string | null } {
  const conn = connectionNoteFor(input.connectionStatus);
  const s = staleness(input.lastSyncAt, input.processedAt, now);
  if (s?.kind === "not_read" && conn) return { connection: `${conn} QuickBooks was last read ${formatAsOf(input.lastSyncAt as string)}.`, line: null };
  return { connection: conn, line: s?.line ?? null };
}

/** The profit-and-loss figure is net income only while no payroll row was removed from the report (D-25, D-89 a). */
export const NET_INCOME_LABEL = "Net income";
export const BEFORE_PAYROLL_LABEL = "Net income before payroll";
export const PAYROLL_NOT_INCLUDED = "Payroll accounts are not included.";
export const pnlLabel = (partial: boolean): string => (partial ? BEFORE_PAYROLL_LABEL : NET_INCOME_LABEL);

/**
 * The accounting-basis wording and the income / expenses words (T-333, T-334): ONE copy for the Finance page, Home and the group pages.
 * The sums did not change (Income = Income + Other income; Expenses = Cost of goods sold + Expenses + Other expenses), the words do.
 */
export const INCOME_LABEL = "Income incl. other income";
export const EXPENSES_LABEL = "Expenses incl. cost of goods sold and other expenses";
export const incomeExpensesLine = (income: string, expenses: string): string => `${INCOME_LABEL} ${income} · ${EXPENSES_LABEL} ${expenses}`;

/** "a, b and 3 more" when SQL says there are more accounts than the names it returned (it returns at most 20). Names are text from QuickBooks: rendered as text only. */
export function nameList(names: readonly string[], total: number): string {
  const list = names.join(", ");
  return total > names.length && names.length > 0 ? `${list} and ${String(total - names.length)} more` : list;
}

/** Under "Cash by account" and in the Cash tab (T-337, D-90 a): plain text, no number. */
export const BANK_FEED_DIFFERS = "QuickBooks' own total bank balance counts bank-feed balances and can differ.";
/** Under "Cash by account" on the Finance page. The Cash tab already says the figures are book balances, so it prints only BANK_FEED_DIFFERS. */
export const BANK_FEED_NOTE = `QuickBooks book balance. ${BANK_FEED_DIFFERS}`;

// ---------------------------------------------------------------------------------------------------------- cards

export const CONNECT_TEXT = "Connect QuickBooks in Settings";

export type FinanceCardKey = "cash" | "ar30" | "pnl";
export type FinanceCard = {
  key: FinanceCardKey;
  label: string;
  qualifier?: string;
  bookBalance?: boolean;
  /** Pre-formatted figure; present only when SQL returned one. */
  value?: string;
  /** Shown instead of a figure. */
  statusText?: string;
  /** "As of ..." line for the figure, or null. */
  asOf: string | null;
  /** Show the link to Settings -> Connections. */
  connectLink: boolean;
  /** Short caveats that must travel with the figure (rule 7 / D-18): what the figure leaves out. */
  flags: string[];
};

const CASH_REASONS: Record<string, string> = {
  balance_unreadable: "A bank account has no balance yet. It fills in the next time QuickBooks data is re-processed",
  bank_mapping_missing: "Bank accounts are not mapped to this company yet",
  no_own_bank_accounts: "No active bank account is mapped to this company",
};
const AR_REASONS: Record<string, string> = { no_invoices: "No invoices synced yet" };
const PNL_REASONS: Record<string, string> = {
  month_report_not_cached: "The month-to-date report is not synced yet",
  report_not_split_by_class: "The report is not split by class yet",
  report_has_columns: "The report could not be read",
  figure_unreadable: "The report could not be read",
  report_empty: "No income or expense lines yet this month",
  basis_mismatch: "The report is in another accounting basis than the one asked for, so it is not shown",
  parent_figure_unverified: "The report has a parent account figure that could not be checked against QuickBooks' total",
};

const reasonText = (map: Record<string, string>, reason: string): string => map[reason] ?? "Not available yet";

/** The wording of a whole-section empty state for a state and the last sync, or null when the figures themselves are shown. */
export function emptyTextFor(state: "unavailable" | "not_connected" | "no_data" | "mapping_missing" | "ok", lastSyncAt: string | null): string | null {
  switch (state) {
    case "unavailable":
      return "Could not load QuickBooks figures. Reload in a minute.";
    case "not_connected":
      return CONNECT_TEXT;
    case "no_data":
      return `No QuickBooks data yet (${lastSyncAt ? `last sync ${formatAsOf(lastSyncAt)}` : "not synced yet"})`;
    case "mapping_missing":
      return "QuickBooks is connected, but this company's entity mapping is missing. Ask your administrator to set it up.";
    case "ok":
      return null;
  }
}

/** The wording of a whole-section empty state, or null when the figures themselves are shown. */
export function emptyStateText(view: Exclude<HomeFinanceView, { state: "no_access" }>): string | null {
  return emptyTextFor(view.state, view.state === "unavailable" ? null : view.lastSyncAt);
}

/** The three cards for a view. [] for a role that may not see finance. */
export function financeCards(view: HomeFinanceView, now: Date): FinanceCard[] {
  if (view.state === "no_access") return [];
  const base = (key: FinanceCardKey, label: string, extra: Partial<FinanceCard> = {}): FinanceCard => ({ key, label, asOf: null, connectLink: false, flags: [], ...extra });
  const empty = emptyStateText(view);
  if (empty !== null) {
    const link = view.state === "not_connected";
    return [
      base("cash", "Cash", { bookBalance: true, statusText: empty, connectLink: link }),
      base("ar30", "AR > 30 days", { statusText: empty, connectLink: link }),
      base("pnl", "P&L month to date", { statusText: empty, connectLink: link }),
    ];
  }
  if (view.state !== "ok") return [];

  const asOfFor = (iso: string | null) => {
    const at = iso ?? view.asOf;
    return at ? `As of ${formatAsOf(at)}` : null;
  };

  const behind = viewStaleness(view, now)?.flag ?? null;
  const c = view.cash;
  const cash =
    c.reason === null && c.total !== null
      ? base("cash", "Cash", {
          bookBalance: true,
          value: formatMoney(c.total),
          asOf: asOfFor(c.asOf),
          flags: [...(c.unmapped > 0 ? [`Excludes ${String(c.unmapped)} unmapped ${c.unmapped === 1 ? "account" : "accounts"}`] : []), ...(behind ? [behind] : [])],
        })
      : base("cash", "Cash", { bookBalance: true, statusText: reasonText(CASH_REASONS, c.reason ?? "") });

  const a = view.ar;
  const ar =
    a.reason === null && a.over30 !== null
      ? base("ar30", "AR > 30 days", {
          value: formatMoney(a.over30),
          asOf: asOfFor(view.asOf),
          qualifier: "more than 30 days past due",
          flags: [...(a.unmapped > 0 ? [`Excludes ${String(a.unmapped)} ${a.unmapped === 1 ? "invoice" : "invoices"} with no company`] : []), ...(behind ? [behind] : [])],
        })
      : base("ar30", "AR > 30 days", { statusText: reasonText(AR_REASONS, a.reason ?? "") });

  const p = view.pnl;
  const pnl =
    p.reason === null && p.net !== null && p.income !== null && p.expenses !== null
      ? base("pnl", "P&L month to date", {
          qualifier: `${p.partial ? "Before payroll" : "Net"}, ${p.start ? formatMonth(p.start) : "this month"}`,
          value: formatMoney(p.net),
          asOf: asOfFor(p.asOf),
          flags: p.partial ? [PAYROLL_NOT_INCLUDED] : [],
        })
      : base("pnl", "P&L month to date", { statusText: reasonText(PNL_REASONS, p.reason ?? "") });

  return [cash, ar, pnl];
}

/** A line telling the user a connection needs attention, for a connection status. */
export function connectionNoteFor(status: string | null): string | null {
  if (status === "reconnect_required") return "QuickBooks needs reconnecting. These figures may be out of date.";
  if (status === "degraded") return "The QuickBooks connection has problems. These figures may be out of date.";
  return null;
}

/** A line telling the user a connection needs attention, for the section note. */
export function connectionNote(view: HomeFinanceView): string | null {
  if (view.state === "no_access" || view.state === "unavailable") return null;
  return connectionNoteFor(view.connectionStatus);
}

// ---------------------------------------------------------------------------------------------------------- loading

type Db = Pick<LaneClient, "schema">;

/** Reads core.home_finance for the lane. Throws on a database error. */
export async function loadHomeFinance(client: Db, laneId: string): Promise<HomeFinanceView> {
  const { data, error } = await client.schema("core").rpc("home_finance", { p_lane: laneId });
  if (error) throw new Error("finance unavailable");
  return toHomeFinance(data);
}

/** The lane gate has already run on the page; an outage gives `unavailable`, never an empty or invented figure. */
export async function homeFinanceFor(g: Pick<Guards, "requireLane">, laneId: string, load = loadHomeFinance): Promise<HomeFinanceView> {
  try {
    const { client } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
    return await load(client, laneId);
  } catch (e) {
    console.error("[home] finance unavailable", { laneId, reason: e instanceof Error ? e.name : typeof e });
    return { state: "unavailable" };
  }
}

type Rpc = { schema(name: string): { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> } };

/**
 * Whether the signed-in user holds the lane's `finance` view: the existing core.allowed_lanes read (own uid, AAL2), the same check the
 * database applies. Used only to decide whether a finance OUTAGE may be shown (a role without the view must not learn that finance
 * exists or is down). Any failure answers false: fail closed.
 */
export async function hasFinanceView(g: Pick<Guards, "requireLane">, laneId: string): Promise<boolean> {
  try {
    const { client, session } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
    const { data, error } = await (client as unknown as Rpc).schema("core").rpc("allowed_lanes", { p_uid: session.userId, p_view: "finance" });
    return !error && Array.isArray(data) && data.includes(laneId);
  } catch {
    return false;
  }
}
