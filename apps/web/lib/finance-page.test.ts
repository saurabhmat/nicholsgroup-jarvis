// T-244: mapping and wording of the Finance page reads. Synthetic figures only (rule 10).
import { describe, expect, it, vi } from "vitest";
import { arAccountLine, financeOverviewFor, financePnlFor, formatRange, parsePeriod, pnlReasonText, toFinanceOverview, toFinancePnl } from "./finance-page";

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
    ar_total: "5281.52", ar_invoices: 20,
  };
  it("maps the row", () => {
    const v = toFinanceOverview([row]);
    if (v.state !== "ok") throw new Error("state");
    expect(v).toMatchObject({ arTotal: 5281.52, arInvoices: 20 });
  });
  it("fails closed", () => {
    expect(toFinanceOverview([])).toEqual({ state: "no_access" });
    expect(toFinanceOverview([{ state: "no_access" }])).toEqual({ state: "no_access" });
  });
  it("formats a range", () => {
    expect(formatRange("2026-11-14", "2026-11-14")).toBe("Nov 14, 2026");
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
