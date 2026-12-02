// T-331 (item 2), T-333, T-334, T-336 (b): the basis toggle's address handling, the labels, last month, the left-out account lists and the A/R line. Synthetic data only (rule 10).
import { describe, expect, it, vi } from "vitest";
import { BANK_FEED_NOTE, EXPENSES_LABEL, INCOME_LABEL, incomeExpensesLine, nameList, toHomeFinance } from "./home-finance";
import {
  BASES,
  PERIOD_KEYS,
  PERIOD_LABEL,
  arAccountLine,
  basisLine,
  controlRows,
  financeHref,
  financePnlFor,
  invoicesOnlyLine,
  loadFinancePnl,
  loadFinanceOverview,
  parseBasis,
  parsePeriod,
  pnlReasonText,
  toFinanceOverview,
  toFinancePnl,
} from "./finance-page";

const okPnl = {
  state: "ok", as_of: "2026-11-14T07:00:00Z", last_sync_at: "2026-11-14T06:50:00Z", connection_status: "active", period: "mtd", window_start: "2026-11-01", window_end: "2026-11-14",
  pnl_reason: null, pnl_income: "1000.00", pnl_expenses: 300, pnl_net: "700.00", pnl_start: "2026-11-01", pnl_end: "2026-11-14", pnl_method: "cash", pnl_partial: false, pnl_as_of: "2026-11-14T07:01:00Z",
  basis: "cash", default_basis: "accrual", pnl_basis_requested: "cash",
};

describe("parseBasis: the address key `basis` (spec 16.2)", () => {
  it("accepts exactly the strings cash and accrual; anything else, a repeated key or a non-string is none (the default)", () => {
    expect(parseBasis("cash")).toBe("cash");
    expect(parseBasis("accrual")).toBe("accrual");
    for (const v of [undefined, null, "", "Cash", "ACCRUAL", " cash", "cash ", "cash,accrual", ["cash"], ["cash", "accrual"], 1, true, {}, "cash&period=ytd", "<script>alert(1)</script>"]) {
      expect(parseBasis(v), JSON.stringify(v)).toBeNull();
    }
    expect(BASES).toEqual(["accrual", "cash"]);
  });
});

describe("financeHref: links write only whitelisted values; the default has no key", () => {
  const base = "/PKG/finance";
  it("period links keep the basis; the default period and the default basis have no key", () => {
    expect(financeHref(base, {})).toBe(base);
    expect(financeHref(base, { period: "mtd" })).toBe(base);
    expect(financeHref(base, { period: "week" })).toBe("/PKG/finance?period=week");
    expect(financeHref(base, { period: "last_month", basis: "cash" })).toBe("/PKG/finance?period=last_month&basis=cash");
    expect(financeHref(base, { period: "mtd", basis: "cash" })).toBe("/PKG/finance?basis=cash");
    expect(financeHref(base, { basis: null })).toBe(base);
  });
  it("a value that is not whitelisted is never written, whatever the caller passes", () => {
    expect(financeHref(base, { period: "x; drop" as never, basis: "<b>" as never })).toBe(base);
  });
});

describe("last month and the period labels (spec 16.3)", () => {
  it("is a fourth period with its label; parsePeriod accepts it and nothing else new", () => {
    expect(PERIOD_KEYS).toEqual(["week", "mtd", "last_month", "ytd"]);
    expect(PERIOD_LABEL).toEqual({ week: "This week (Sat–Fri)", mtd: "Month to date", last_month: "Last month", ytd: "Year to date" });
    expect(parsePeriod("last_month")).toBe("last_month");
    for (const v of ["lastmonth", "LAST_MONTH", ["last_month"], undefined]) expect(parsePeriod(v)).toBe("mtd");
  });
  it("the income and expenses words say what the sums contain (one constant)", () => {
    expect(INCOME_LABEL).toBe("Income incl. other income");
    expect(EXPENSES_LABEL).toBe("Expenses incl. cost of goods sold and other expenses");
    expect(incomeExpensesLine("$1.00", "$2.00")).toBe("Income incl. other income $1.00 · Expenses incl. cost of goods sold and other expenses $2.00");
  });
});

describe("toFinancePnl: the basis comes from the report header, not from what was asked", () => {
  it("reads basis, default_basis, pnl_basis_requested and pnl_method; a word that is not one of the two is none", () => {
    const v = toFinancePnl([okPnl], "mtd");
    expect(v).toMatchObject({ state: "ok", method: "cash", basis: "cash", defaultBasis: "accrual", basisRequested: "cash" });
    expect(toFinancePnl([{ ...okPnl, basis: "weekly", default_basis: 3, pnl_basis_requested: null }], "mtd")).toMatchObject({ basis: null, defaultBasis: null, basisRequested: null });
  });
  it("the older SQL (no such columns) still maps: everything null", () => {
    const old = Object.fromEntries(Object.entries(okPnl).filter(([k]) => !["basis", "default_basis", "pnl_basis_requested"].includes(k)));
    expect(toFinancePnl([old], "mtd")).toMatchObject({ state: "ok", method: "cash", basis: null, defaultBasis: null, basisRequested: null });
  });
  it("basisLine: the stated basis; or, when the header states none, which one was asked for", () => {
    expect(basisLine({ method: "cash", basisRequested: "cash", basis: "cash" })).toBe("Cash basis, as stated by QuickBooks");
    expect(basisLine({ method: "accrual", basisRequested: "accrual", basis: "accrual" })).toBe("Accrual basis, as stated by QuickBooks");
    expect(basisLine({ method: null, basisRequested: "cash", basis: "cash" })).toBe("Basis not stated by QuickBooks; Cash was asked for");
    expect(basisLine({ method: null, basisRequested: null, basis: "accrual" })).toBe("Basis not stated by QuickBooks; Accrual was asked for");
    expect(basisLine({ method: "weekly", basisRequested: null, basis: null })).toBe("Basis not stated by QuickBooks");
  });
  it("reasons: a basis that is not cached says which one waits; the new refusals have their own text", () => {
    expect(pnlReasonText("report_not_cached", "cash")).toBe("The Cash basis report is fetched nightly; it has not been read yet.");
    expect(pnlReasonText("report_not_cached", "accrual")).toBe("The Accrual basis report is fetched nightly; it has not been read yet.");
    expect(pnlReasonText("report_not_cached")).toMatch(/not synced yet/);
    expect(pnlReasonText("parent_figure_unverified")).toBe("The report has a parent account figure that could not be checked against QuickBooks' total");
    expect(pnlReasonText("basis_mismatch")).toMatch(/another accounting basis/);
  });
});

describe("the loader: the argument is sent only when a basis was chosen; an error is an error state, never a figure", () => {
  const client = (result: { data: unknown; error: unknown }) => {
    const rpc = vi.fn().mockResolvedValue(result);
    return { rpc, client: { schema: () => ({ rpc }) } as never };
  };
  it("no basis: the same two arguments as before; a basis: p_basis; last month is a period like the others", async () => {
    const a = client({ data: [okPnl], error: null });
    await loadFinancePnl(a.client, "PKG", "mtd");
    expect(a.rpc).toHaveBeenCalledWith("finance_pnl", { p_lane: "PKG", p_period: "mtd" });
    const b = client({ data: [okPnl], error: null });
    await loadFinancePnl(b.client, "PKG", "last_month", "cash");
    expect(b.rpc).toHaveBeenCalledWith("finance_pnl", { p_lane: "PKG", p_period: "last_month", p_basis: "cash" });
  });
  it("T-333 deploy safety: against the older database functions (no last_month, no p_basis) the call fails and the page gets `unavailable`, with no figure", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const old = client({ data: null, error: { code: "PGRST202", message: "Could not find the function core.finance_pnl(p_basis, p_lane, p_period)" } });
      await expect(loadFinancePnl(old.client, "PKG", "mtd", "cash")).rejects.toThrow("finance net income unavailable");
      const g = { requireLane: async () => ({ client: old.client }) } as never;
      expect(await financePnlFor(g, "PKG", "last_month", loadFinancePnl, "cash")).toEqual({ state: "unavailable" });
      // and the error text of the database is never logged
      expect(JSON.stringify(quiet.mock.calls)).not.toContain("Could not find");
    } finally {
      quiet.mockRestore();
    }
  });
  it("the load function gets the basis; the overview loader throws on an error as well", async () => {
    const load = vi.fn().mockResolvedValue({ state: "no_data" });
    const g = { requireLane: async () => ({ client: {} }) } as never;
    await financePnlFor(g, "PKG", "ytd", load, "accrual");
    expect(load).toHaveBeenCalledWith({}, "PKG", "ytd", "accrual");
    await financePnlFor(g, "PKG", "ytd", load);
    expect(load).toHaveBeenLastCalledWith({}, "PKG", "ytd", null);
    await expect(loadFinanceOverview(client({ data: null, error: { code: "42883" } }).client, "PKG")).rejects.toThrow("finance overview unavailable");
  });
});

describe("the A/R account line (T-336 b): withheld exactly when SQL says so; the difference is SQL's own field", () => {
  const row = { state: "ok", as_of: "2026-11-14T07:00:00Z", last_sync_at: "2026-11-14T06:50:00Z", last_normalized_at: "2026-11-14T06:55:00Z", connection_status: "active", ar_total: "700.00", ar_invoices: 3, unmapped_bills_open: 0, reports: [] };
  const line = (extra: Record<string, unknown>) => {
    const v = toFinanceOverview([{ ...row, ...extra }]);
    return v.state === "ok" ? arAccountLine(v.arAccount) : "not ok";
  };
  it("shows the balance and the difference when there is no reason", () => {
    expect(line({ ar_account_balance: "800.00", ar_account_difference: "100.00", ar_account_as_of: "2026-11-14T06:55:00Z", ar_account_reason: null })).toBe("QuickBooks A/R account balance $800.00 · Difference $100.00 · as of Nov 14, 1:55 AM ET");
    expect(line({ ar_account_balance: 650, ar_account_difference: -50, ar_account_reason: null })).toBe("QuickBooks A/R account balance $650.00 · Difference -$50.00");
  });
  it("a reason hides both figures, even when SQL sent them", () => {
    const texts: Record<string, string> = {
      not_verified_yet: "QuickBooks A/R account balance: not available yet",
      withheld: "QuickBooks A/R account balance: withheld because some invoices are not stored for privacy reasons",
      not_one_company: "QuickBooks A/R account balance: not comparable: the company file has several companies",
      several_connections: "QuickBooks A/R account balance: not comparable: there are several QuickBooks connections",
      no_ar_account: "QuickBooks A/R account balance: not available",
      unreadable: "QuickBooks A/R account balance: not available",
      something_new: "QuickBooks A/R account balance: not available",
    };
    for (const [reason, text] of Object.entries(texts)) {
      // a figure (and a time) sent together with a reason is never drawn
      const t = line({ ar_account_balance: "800.00", ar_account_difference: "100.00", ar_account_as_of: "2026-11-14T06:55:00Z", ar_account_reason: reason });
      expect(t, reason).toBe(text);
      expect(t, reason).not.toMatch(/\$|800|100|as of/);
    }
  });
  it("no reason but a missing figure fails closed; the older SQL (no columns) gives no line at all", () => {
    expect(line({ ar_account_balance: null, ar_account_difference: null, ar_account_reason: null })).toBe("QuickBooks A/R account balance: not available");
    expect(line({ ar_account_balance: 800, ar_account_difference: null, ar_account_reason: null })).toBe("QuickBooks A/R account balance: not available");
    expect(line({})).toBeNull();
  });
  it("the company's name comes from the argument: no name is in this module", () => {
    expect(invoicesOnlyLine("Alpha Co")).toBe("Alpha Co invoices only");
    expect(invoicesOnlyLine("Beta Co")).toBe("Beta Co invoices only");
  });
});

describe("accounts left out of cash on purpose (T-331 item 2)", () => {
  const home = {
    state: "ok", as_of: "2026-11-14T12:00:00Z", last_sync_at: "2026-11-14T11:55:00Z", connection_status: "active",
    cash_reason: null, cash_total: 100, cash_as_of: null, cash_accounts: [{ name: "Operating Checking", book_balance: 100, shared: false }], cash_unmapped: 1,
    ar_reason: null, ar_over_30: 0, ar_invoices: 0, ar_unmapped: 0, pnl_reason: "report_empty",
  };
  it("toHomeFinance reads the three new columns tolerantly: with and without them", () => {
    const v = toHomeFinance([{ ...home, cash_left_out: 2, cash_left_out_names: ["AA Clearing", "BB Processor"], cash_unmapped_names: ["Spare Savings"] }]);
    if (v.state !== "ok") throw new Error("state");
    expect(v.cash).toMatchObject({ unmapped: 1, leftOut: 2, leftOutNames: ["AA Clearing", "BB Processor"], unmappedNames: ["Spare Savings"] });
    const old = toHomeFinance([home]);
    if (old.state !== "ok") throw new Error("state");
    expect(old.cash).toMatchObject({ unmapped: 1, leftOut: 0, leftOutNames: [], unmappedNames: [] });
    const junk = toHomeFinance([{ ...home, cash_left_out: "x", cash_left_out_names: [1, null, "", "AA Clearing", { a: 1 }], cash_unmapped_names: "nope" }]);
    if (junk.state !== "ok") throw new Error("state");
    expect(junk.cash).toMatchObject({ leftOut: 0, leftOutNames: ["AA Clearing"], unmappedNames: [] });
  });
  it("nameList: the names, and 'and k more' past the cap SQL puts on the names", () => {
    expect(nameList(["a", "b"], 2)).toBe("a, b");
    expect(nameList(Array.from({ length: 20 }, (_v, i) => `n${String(i)}`), 23)).toMatch(/, n19 and 3 more$/);
    expect(nameList([], 3)).toBe("");
  });
  const base = { connectionStatus: "active", lastSyncAt: "2026-11-14T06:50:00Z", lastNormalizedAt: "2026-11-14T06:55:00Z", dataReadAt: null, lastReadAt: null, unmappedBankAccounts: 0, unmappedInvoices: 0, unmappedBills: 0, sharedAccountNames: [], now: new Date("2026-11-14T12:30:00Z") };
  it("controls: the left-out row follows the counted accounts; the unmapped row names its accounts", () => {
    const rows = controlRows({ ...base, cashAccountNames: ["Operating Checking"], leftOutBankAccounts: 2, leftOutNames: ["AA Clearing", "BB Processor"], unmappedBankAccounts: 1, unmappedNames: ["Spare Savings"] });
    expect(rows.map((r) => r.key)).toEqual(["quickbooks_connection", "last_sync", "last_processed", "figures_read", "unmapped_bank_accounts", "cash_accounts_counted", "left_out_bank_accounts", "unmapped_invoices", "unmapped_bills", "shared_bank_account"]);
    expect(rows.find((r) => r.key === "left_out_bank_accounts")).toEqual({ key: "left_out_bank_accounts", label: "Left out of cash on purpose", status: "ok", text: "AA Clearing, BB Processor" });
    expect(rows.find((r) => r.key === "unmapped_bank_accounts")).toMatchObject({ status: "warn", text: "1 account: Spare Savings" });
  });
  it("controls: none left out says None and is never a fault; a left-out account alone keeps the unmapped row green", () => {
    const rows = controlRows({ ...base, leftOutBankAccounts: 0, leftOutNames: [] });
    expect(rows.find((r) => r.key === "left_out_bank_accounts")).toMatchObject({ status: "ok", text: "None" });
    const some = controlRows({ ...base, leftOutBankAccounts: 1, leftOutNames: ["AA Clearing"] });
    expect(some.find((r) => r.key === "unmapped_bank_accounts")).toMatchObject({ status: "ok", text: "None" });
    // older callers (no left-out input) get no extra row
    expect(controlRows(base).some((r) => r.key === "left_out_bank_accounts")).toBe(false);
  });
  it("the bank-feed note is unchanged", () => {
    expect(BANK_FEED_NOTE).toMatch(/^QuickBooks book balance\./);
  });
});
