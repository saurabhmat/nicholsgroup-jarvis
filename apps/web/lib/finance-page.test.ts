// T-244: mapping and wording of the Finance page reads. Synthetic figures only (rule 10).
import { describe, expect, it, vi } from "vitest";
import { FIGURES_READ_LABEL } from "./home-finance";
import { CONTROLS_MISSING, arAccountLine, controlRows, financeOverviewFor, financePnlFor, formatRange, parsePeriod, pnlReasonText, reportLine, toFinanceOverview, toFinancePnl } from "./finance-page";

const pnlRow = {
  state: "ok", as_of: "2026-11-14T07:00:00Z", last_sync_at: "2026-11-14T06:50:00Z", connection_status: "active", period: "mtd",
  window_start: "2026-11-01", window_end: "2026-11-14", pnl_reason: null, pnl_income: "1000.00", pnl_expenses: 300, pnl_net: "700.00",
  pnl_start: "2026-11-01", pnl_end: "2026-11-14", pnl_method: "accrual", pnl_partial: false, pnl_as_of: "2026-11-14T07:01:00Z",
};

describe("parsePeriod", () => {
  it("accepts the three keys and falls back to month to date for anything else", () => {
    expect(parsePeriod("week")).toBe("week");
    expect(parsePeriod("mtd")).toBe("mtd");
    expect(parsePeriod("ytd")).toBe("ytd");
    for (const v of [undefined, "", "quarter", "YTD", ["ytd", "week"], 5, null, "mtd; drop table"]) expect(parsePeriod(v)).toBe("mtd");
  });
});

describe("toFinancePnl", () => {
  it("maps the row; numerics may be strings", () => {
    const v = toFinancePnl([pnlRow], "mtd");
    expect(v).toMatchObject({ state: "ok", period: "mtd", windowStart: "2026-11-01", windowEnd: "2026-11-14", reason: null, income: 1000, expenses: 300, net: 700, method: "accrual", partial: false });
  });
  it("fails closed: no row, unknown state or no_access give no_access", () => {
    expect(toFinancePnl(null, "ytd")).toEqual({ state: "no_access" });
    expect(toFinancePnl([], "ytd")).toEqual({ state: "no_access" });
    expect(toFinancePnl([{ state: "bogus" }], "ytd")).toEqual({ state: "no_access" });
    expect(toFinancePnl([{ state: "no_access" }], "ytd")).toEqual({ state: "no_access" });
  });
  it("a reason carries no figure; junk dates and numbers become null", () => {
    const v = toFinancePnl([{ ...pnlRow, pnl_reason: "report_not_cached", pnl_net: null, pnl_income: "x", window_start: "not a date" }], "week");
    expect(v).toMatchObject({ reason: "report_not_cached", net: null, income: null, windowStart: null });
  });
});

describe("reason wording", () => {
  it("every SQL reason has honest text; unknown reasons get a safe default", () => {
    expect(pnlReasonText("report_not_cached")).toMatch(/not synced yet/);
    expect(pnlReasonText("report_empty")).toMatch(/No income or expense lines/);
    expect(pnlReasonText("something_new")).toBe("Not available yet");
  });
});

describe("toFinanceOverview", () => {
  const row = {
    state: "ok", as_of: "2026-11-14T07:00:00Z", last_sync_at: "2026-11-14T06:50:00Z", last_normalized_at: "2026-11-14T06:55:00Z", connection_status: "active",
    ar_total: "5281.52", ar_invoices: 20, unmapped_bills_open: 1,
    reports: [
      { report: "pnl", start_date: "2026-11-01", end_date: "2026-11-14", report_date: null, method: "accrual", class_filtered: false, as_of: "2026-11-14T07:01:00Z" },
      { report: "ar_aging_summary", start_date: null, end_date: null, report_date: "2026-11-14", method: null, class_filtered: false, as_of: "2026-11-14T07:02:00Z" },
      { report: "", as_of: "2026-11-14T07:02:00Z" },
      { report: "pnl", as_of: "garbage" },
      "junk",
    ],
  };
  it("maps the row and drops junk report entries", () => {
    const v = toFinanceOverview([row]);
    if (v.state !== "ok") throw new Error("state");
    expect(v).toMatchObject({ arTotal: 5281.52, arInvoices: 20, unmappedBillsOpen: 1, lastNormalizedAt: "2026-11-14T06:55:00.000Z" });
    expect(v.reports).toHaveLength(2);
  });
  it("fails closed", () => {
    expect(toFinanceOverview([])).toEqual({ state: "no_access" });
    expect(toFinanceOverview([{ state: "no_access" }])).toEqual({ state: "no_access" });
  });
  it("report lines show range, basis and cache time, never figures", () => {
    const v = toFinanceOverview([row]);
    if (v.state !== "ok") throw new Error("state");
    expect(reportLine(v.reports[0] as never)).toEqual({ title: "Profit and loss", covers: "Nov 1, 2026 – Nov 14, 2026 · Accrual basis", cached: "Cached Nov 14, 2:01 AM ET" });
    expect(reportLine(v.reports[1] as never)).toMatchObject({ title: "Receivables aging (AR)", covers: "As of Nov 14, 2026" });
    expect(formatRange("2026-11-14", "2026-11-14")).toBe("Nov 14, 2026");
  });
});

describe("controlRows", () => {
  const base = { connectionStatus: "active", lastSyncAt: "2026-11-14T06:50:00Z", lastNormalizedAt: "2026-11-14T06:55:00Z", dataReadAt: null, lastReadAt: null, unmappedBankAccounts: 0, unmappedInvoices: 0, unmappedBills: 0, sharedAccountNames: [], now: new Date("2026-11-14T12:30:00Z") };
  it("all clear", () => {
    const rows = controlRows({ ...base, dataReadAt: "2026-11-14T06:50:00Z", lastReadAt: "2026-11-14T06:50:00Z" });
    expect(rows.every((r) => r.status === "ok")).toBe(true);
    expect(rows.map((r) => r.key)).toEqual(["quickbooks_connection", "last_sync", "last_processed", "figures_read", "unmapped_bank_accounts", "unmapped_invoices", "unmapped_bills", "shared_bank_account"]);
  });
  it("problems are flagged with plain words", () => {
    const rows = controlRows({ ...base, connectionStatus: "reconnect_required", lastSyncAt: null, lastNormalizedAt: null, unmappedBankAccounts: 2, unmappedInvoices: 1, unmappedBills: 3, sharedAccountNames: ["Reserve"] });
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.quickbooks_connection).toMatchObject({ status: "warn", text: "Needs reconnecting" });
    expect(by.last_sync).toMatchObject({ status: "warn", text: "Not synced yet" });
    expect(by.last_processed).toMatchObject({ status: "warn", text: "Not processed yet" });
    expect(by.figures_read).toMatchObject({ status: "warn", text: "Not recorded yet. The next data processing records it." });
    expect(by.unmapped_bank_accounts?.text).toBe("2 accounts");
    expect(by.unmapped_invoices?.text).toBe("1 invoice");
    expect(by.unmapped_bills?.text).toBe("3 bills");
    expect(by.shared_bank_account).toMatchObject({ status: "warn", text: "Reserve" });
  });
  it("T-330: processing that trails the last read by more than 6 hours is red with the cards' sentence; a time alone is not green", () => {
    const behind = controlRows({ ...base, lastSyncAt: "2026-11-14T11:55:00Z", lastNormalizedAt: "2026-11-13T11:00:00Z" }).find((r) => r.key === "last_processed");
    expect(behind).toMatchObject({ status: "warn", text: "Behind: QuickBooks was last read Nov 14, 6:55 AM ET. These figures were last updated Nov 13, 6:00 AM ET. Newer changes are not shown yet." });
    // The sync row itself is fine here: the read is recent.
    expect(controlRows({ ...base, lastSyncAt: "2026-11-14T11:55:00Z", lastNormalizedAt: "2026-11-13T11:00:00Z" }).find((r) => r.key === "last_sync")).toMatchObject({ status: "ok", text: "Nov 14, 6:55 AM ET" });
    expect(controlRows(base).find((r) => r.key === "last_processed")).toMatchObject({ status: "ok", text: "Nov 14, 1:55 AM ET" });
  });
  it("T-330 fix 3: QuickBooks not read for over 12 hours turns the sync row red and starts it with 'Behind:'; exactly 12 hours is fine; processing is not blamed", () => {
    const now = new Date("2026-11-14T18:50:00Z"); // 12 h after 06:50
    expect(controlRows({ ...base, now }).find((r) => r.key === "last_sync")).toMatchObject({ status: "ok", text: "Nov 14, 1:50 AM ET" });
    const rows = controlRows({ ...base, now: new Date("2026-11-14T18:50:01Z") });
    expect(rows.find((r) => r.key === "last_sync")).toMatchObject({ status: "warn", text: "Behind: QuickBooks was last read Nov 14, 1:50 AM ET. Figures may be out of date." });
    expect(rows.find((r) => r.key === "last_processed")).toMatchObject({ status: "ok", text: "Nov 14, 1:55 AM ET" });
  });
  it("T-330: processing never succeeded: the row says 'Not processed yet' (today's behaviour, pinned) and nothing says 'Behind' for it", () => {
    const row = controlRows({ ...base, lastNormalizedAt: null }).find((r) => r.key === "last_processed");
    expect(row).toMatchObject({ status: "warn", text: "Not processed yet" });
  });
  it("T-331: a row names the accounts counted as cash, after the unmapped-accounts row; none given or none listed means no row", () => {
    const rows = controlRows({ ...base, cashAccountNames: ["Operating Checking", "Reserve"], unmappedBankAccounts: 1 });
    expect(rows.map((r) => r.key)).toEqual(["quickbooks_connection", "last_sync", "last_processed", "figures_read", "unmapped_bank_accounts", "cash_accounts_counted", "unmapped_invoices", "unmapped_bills", "shared_bank_account"]);
    expect(rows.find((r) => r.key === "cash_accounts_counted")).toMatchObject({ label: "Cash accounts counted", status: "ok", text: "Operating Checking, Reserve" });
    expect(rows.find((r) => r.key === "unmapped_bank_accounts")?.text).toBe("1 account");
    expect(controlRows({ ...base, cashAccountNames: [] }).some((r) => r.key === "cash_accounts_counted")).toBe(false);
  });
  it("a missing bank mapping is flagged, not reported as 'none unmapped'", () => {
    const row = controlRows({ ...base, bankMappingMissing: true }).find((r) => r.key === "unmapped_bank_accounts");
    expect(row).toMatchObject({ status: "warn", text: "Mapping missing" });
  });
  it("a check whose source failed to load is left out; the missing checks are stated", () => {
    expect(controlRows({ ...base, unmappedInvoices: null, unmappedBills: null }).map((r) => r.key)).not.toContain("unmapped_invoices");
    expect(CONTROLS_MISSING).toMatch(/Reconciliation/);
  });
});

describe("loading", () => {
  const g = (client: unknown) => ({ requireLane: async () => ({ client }) }) as never;
  it("calls finance_pnl with the lane and the period", async () => {
    const rpc = vi.fn(async () => ({ data: [pnlRow], error: null }));
    const v = await financePnlFor(g({ schema: () => ({ rpc }) }), "PKG", "week");
    expect(rpc).toHaveBeenCalledWith("finance_pnl", { p_lane: "PKG", p_period: "week" });
    expect(v.state).toBe("ok");
  });
  it("an outage is 'unavailable', never an empty figure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bad = g({ schema: () => ({ rpc: async () => ({ data: null, error: { message: "boom" } }) }) });
    expect(await financePnlFor(bad, "PKG", "ytd")).toEqual({ state: "unavailable" });
    expect(await financeOverviewFor(bad, "PKG")).toEqual({ state: "unavailable" });
  });
});

describe("T-332 U-1: toFinanceOverview reads the two keys", () => {
  const row = { state: "ok", as_of: "2026-11-14T06:55:00Z", last_sync_at: "2026-11-14T06:50:00Z", last_normalized_at: "2026-11-14T06:55:00Z", connection_status: "active", ar_total: 100, ar_invoices: 1, unmapped_bills_open: 0, reports: [] };
  it("reads both as instants; missing columns (the SQL before part 46), null and a non-time give null", () => {
    expect(toFinanceOverview([{ ...row, data_read_at: "2026-11-14T06:00:00+00:00", last_read_at: "2026-11-14T06:50:00Z" }])).toMatchObject({ dataReadAt: "2026-11-14T06:00:00.000Z", lastReadAt: "2026-11-14T06:50:00.000Z" });
    for (const over of [{}, { data_read_at: null, last_read_at: null }, { data_read_at: "later", last_read_at: 7 }]) {
      expect(toFinanceOverview([{ ...row, ...over }])).toMatchObject({ dataReadAt: null, lastReadAt: null });
    }
  });
  it("the A/R account line still draws its own time only when SQL sends figures without a reason (D-100: not drawn today)", () => {
    const v = toFinanceOverview([{ ...row, data_read_at: "2026-11-14T06:00:00Z", ar_account_reason: "not_verified_yet", ar_account_balance: 5, ar_account_difference: 1, ar_account_as_of: null }]);
    if (v.state !== "ok") throw new Error("state");
    expect(arAccountLine(v.arAccount)).toBe("QuickBooks A/R account balance: not available yet");
  });
});

describe("T-332 U-7: controlRows, the figures_read row and the new behind sentence", () => {
  const base = { connectionStatus: "active", lastSyncAt: "2026-12-01T20:00:00Z", lastNormalizedAt: "2026-12-01T20:05:00Z", unmappedBankAccounts: 0, unmappedInvoices: 0, unmappedBills: 0, sharedAccountNames: [], now: new Date("2026-12-01T20:30:00Z") };
  it("the row follows 'Last data processing' and is ok with the read time", () => {
    const rows = controlRows({ ...base, dataReadAt: "2026-12-01T20:00:00Z", lastReadAt: "2026-12-01T20:00:00Z" });
    expect(rows.map((r) => r.key).slice(0, 5)).toEqual(["quickbooks_connection", "last_sync", "last_processed", "figures_read", "unmapped_bank_accounts"]);
    expect(rows.find((r) => r.key === "figures_read")).toEqual({ key: "figures_read", label: FIGURES_READ_LABEL, status: "ok", text: "Dec 1, 3:00 PM ET" });
    expect(FIGURES_READ_LABEL).toBe("Figures are as of");
  });
  it("without a read time it is a warning with the exact words", () => {
    expect(controlRows({ ...base, dataReadAt: null, lastReadAt: null }).find((r) => r.key === "figures_read")).toEqual({ key: "figures_read", label: "Figures are as of", status: "warn", text: "Not recorded yet. The next data processing records it." });
  });
  it("'Last data processing' carries the new behind sentence; the processing time itself is not the test", () => {
    const behind = controlRows({ ...base, dataReadAt: "2026-12-01T13:00:00Z", lastReadAt: "2026-12-01T19:30:00Z" }).find((r) => r.key === "last_processed");
    expect(behind).toMatchObject({ status: "warn", text: "Behind: QuickBooks was last read Dec 1, 2:30 PM ET. These figures are as of Dec 1, 8:00 AM ET. Newer changes are not shown yet." });
    // A webhook-only difference: last_sync_at is 7 hours later but the last whole read is the read time: green.
    const webhook = controlRows({ ...base, lastSyncAt: "2026-12-01T20:00:00Z", lastNormalizedAt: "2026-12-01T13:05:00Z", dataReadAt: "2026-12-01T13:00:00Z", lastReadAt: "2026-12-01T13:00:00Z" });
    expect(webhook.find((r) => r.key === "last_processed")).toMatchObject({ status: "ok" });
  });
  it("the sync row is unchanged (a health fact)", () => {
    expect(controlRows({ ...base, dataReadAt: null, lastReadAt: null }).find((r) => r.key === "last_sync")).toMatchObject({ status: "ok", text: "Dec 1, 3:00 PM ET" });
  });
});

describe("T-332 review: Controls follow the last whole read for 'not read lately'", () => {
  const base = { connectionStatus: "active", lastSyncAt: "2026-12-04T14:00:00Z", lastNormalizedAt: "2026-12-04T00:05:00Z", dataReadAt: "2026-12-01T13:00:00Z", lastReadAt: "2026-12-01T13:00:00Z", unmappedBankAccounts: 0, unmappedInvoices: 0, unmappedBills: 0, sharedAccountNames: [], now: new Date("2026-12-04T15:00:00Z") };
  it("three days of failed scheduled syncs with fresh webhook syncs: the sync row is red with the whole read's time", () => {
    expect(controlRows(base).find((r) => r.key === "last_sync")).toEqual({ key: "last_sync", label: "Last QuickBooks sync", status: "warn", text: "Behind: QuickBooks was last read Dec 1, 8:00 AM ET. Figures may be out of date." });
  });
  it("a fresh whole read with an old last_sync_at: the row is ok and shows the sync time as before", () => {
    const rows = controlRows({ ...base, lastSyncAt: "2026-11-20T00:00:00Z", lastReadAt: "2026-12-04T10:00:00Z", dataReadAt: "2026-12-04T10:00:00Z" });
    expect(rows.find((r) => r.key === "last_sync")).toMatchObject({ status: "ok", text: "Nov 19, 7:00 PM ET" });
  });
  it("no whole read recorded: today's rule on last_sync_at", () => {
    expect(controlRows({ ...base, lastReadAt: null, dataReadAt: null, lastSyncAt: "2026-12-01T13:00:00Z" }).find((r) => r.key === "last_sync")).toMatchObject({ status: "warn", text: "Behind: QuickBooks was last read Dec 1, 8:00 AM ET. Figures may be out of date." });
  });
});
