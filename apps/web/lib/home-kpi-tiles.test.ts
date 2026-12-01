// T-332: the Home tiles carry the short behind flag, with the one behind rule and its two inputs (the read times). Synthetic figures only (rule 10).
import { describe, expect, it } from "vitest";
import { toHomeFinance } from "./home-finance";
import { toHomeFinanceDetail } from "./home-finance-detail";
import { kpiTiles } from "./home-kpi-tiles";

const NOW = new Date("2026-12-01T20:30:00Z");
const finRow = {
  state: "ok", as_of: "2026-12-01T19:58:00Z", last_sync_at: "2026-12-01T20:00:00Z", connection_status: "active",
  cash_reason: null, cash_total: 1000, cash_accounts: [{ name: "Operating Checking", book_balance: 1000, shared: false }], cash_unmapped: 0,
  ar_reason: null, ar_over_30: 200, ar_invoices: 3, ar_unmapped: 0,
  pnl_reason: null, pnl_income: 500, pnl_expenses: 100, pnl_net: 400, pnl_start: "2026-12-01", pnl_end: "2026-12-01", pnl_method: "accrual", pnl_partial: false, pnl_as_of: "2026-12-01T19:00:00Z",
};
const detRow = { state: "ok", as_of: "2026-12-01T19:58:00Z", bills_due_14_total: 300, bills_due_14_count: 2, aging: [], oldest: [], unmapped_invoices: 0, unmapped_bills: 0 };
const tiles = (fin: Record<string, unknown>, det: Record<string, unknown>) => kpiTiles(toHomeFinance([{ ...finRow, ...fin }]), toHomeFinanceDetail([{ ...detRow, ...det }]), [] as never, NOW);
const flagsOf = (t: ReturnType<typeof tiles>, key: string) => t.find((x) => x.key === key)?.flags;

describe("T-332: Home tiles, the behind flag", () => {
  const behindRead = { data_read_at: "2026-12-01T08:00:00Z", last_read_at: "2026-12-01T19:30:00Z" };
  it("with read times: Cash, AR and Bills carry 'Newer QuickBooks data is not shown yet'; Net income never does", () => {
    const t = tiles(behindRead, behindRead);
    for (const k of ["cash", "ar30", "bills14"]) expect(flagsOf(t, k), k).toEqual(["Newer QuickBooks data is not shown yet"]);
    expect(flagsOf(t, "pnl")).toEqual([]);
  });
  it("a webhook-only gap (last sync 7 hours after the read, the last whole read equal to it) shows no flag", () => {
    const same = { data_read_at: "2026-12-01T13:00:00Z", last_read_at: "2026-12-01T13:00:00Z" };
    const t = tiles({ ...same, last_sync_at: "2026-12-01T20:00:00Z" }, same);
    for (const k of ["cash", "ar30", "bills14"]) expect(flagsOf(t, k), k).toEqual([]);
  });
  it("without read times (the SQL before part 46): today's rule and today's flag", () => {
    const none = { data_read_at: null, last_read_at: null };
    const t = tiles({ ...none, as_of: "2026-12-01T10:00:00Z", last_sync_at: "2026-12-01T20:00:00Z" }, { ...none, as_of: "2026-12-01T10:00:00Z" });
    for (const k of ["cash", "ar30", "bills14"]) expect(flagsOf(t, k), k).toEqual(["Not updated since Dec 1, 5:00 AM ET"]);
  });
  it("the Bills tile uses the detail's own read time (the Cash and AR tiles use the Home finance read time)", () => {
    const t = tiles({ data_read_at: "2026-12-01T19:30:00Z", last_read_at: "2026-12-01T19:30:00Z" }, behindRead);
    expect(flagsOf(t, "cash")).toEqual([]);
    expect(flagsOf(t, "bills14")).toEqual(["Newer QuickBooks data is not shown yet"]);
  });
});

describe("T-332 review: Home tiles and 'not read lately'", () => {
  it("webhook syncs keep last_sync_at fresh but the last whole read is 3 days old: every QuickBooks tile says 'Last read {whole read}'", () => {
    const old = { data_read_at: "2026-11-28T13:00:00Z", last_read_at: "2026-11-28T13:00:00Z" };
    const t = tiles({ ...old, last_sync_at: "2026-12-01T20:00:00Z" }, old);
    for (const k of ["cash", "ar30", "bills14"]) expect(flagsOf(t, k), k).toEqual(["Last read Nov 28, 8:00 AM ET"]);
  });
  it("the Bills tile uses only the detail's own whole read", () => {
    const t = tiles({ data_read_at: "2026-12-01T19:30:00Z", last_read_at: "2026-12-01T19:30:00Z" }, { data_read_at: "2026-11-28T13:00:00Z", last_read_at: "2026-11-28T13:00:00Z" });
    expect(flagsOf(t, "cash")).toEqual([]);
    expect(flagsOf(t, "bills14")).toEqual(["Last read Nov 28, 8:00 AM ET"]);
  });
});
