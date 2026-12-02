/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into synthetic data they just built */
// T-333 / T-334 / T-336 (a), connector half: both accounting bases per P&L window, last month and its refresh window, the request count per night,
// the closed-period `has` check, the payroll argument with BOTH bases cached (D-25), and the tombstone marker. Synthetic data only (rule 10).
import { afterEach, describe, expect, it } from "vitest";
import { RateLimiter } from "../http/rate-limit";
import { useMockServer } from "../testing/msw/index";
import { createFakeIntuit, type FakeIntuit } from "../testing/msw/quickbooks/handlers";
import { REPORT_PAYROLL_ACCOUNT_IDS, syntheticCashProfitAndLoss, syntheticData, syntheticParentHeaderProfitAndLoss, syntheticReportAccounts, type FakeObject } from "../testing/msw/quickbooks/fixtures";
import { createQboHarness, type QboHarness } from "../testing/quickbooks-harness";
import { assertContentAllowed, assertNoForbiddenFields } from "../raw/guard";
import { projectTombstone, type ExclusionReason } from "./entities";
import type { QboConnection } from "./guard";
import { businessDayStart, lastMonthWindow, planLastMonth, planReports, projectReport, reportPolicy, type ReportRequest, type ReportSettings } from "./reports";

const server = useMockServer();
const LANE = "PKG";
afterEach(() => RateLimiter.resetForTests());

const DEFAULT_KINDS = ["pnl", "ar_aging_summary", "ap_aging_summary"] as const;
const base: ReportSettings = { method: "accrual", period: "year_to_date", classIds: [], kinds: DEFAULT_KINDS, weeks: 4, cashHistory: false, lastMonthRefreshDays: 10 };
const at = (iso: string) => Date.parse(iso);
const count = (s: ReportSettings, iso: string, cached: ReadonlySet<"accrual" | "cash"> = new Set()) => planReports(s, false, at(iso), cached).length;
const windowOf = (r: ReportRequest) => `${r.params.start_date}..${r.params.end_date}`;

describe("both bases per window and the request count per night (spec 16.2, 16.3)", () => {
  it("every P&L window is requested twice, the configured basis first, with the basis in params and in the query", () => {
    for (const method of ["accrual", "cash"] as const) {
      const pnl = planReports({ ...base, method }, false, at("2026-11-18T15:00:00Z"), new Set(["accrual", "cash"])).filter((r) => r.kind === "pnl");
      expect(pnl.map((r) => r.params.method)).toEqual(method === "cash" ? ["cash", "accrual", "cash", "accrual", "cash", "accrual"] : ["accrual", "cash", "accrual", "cash", "accrual", "cash"]);
      for (const r of pnl) expect(r.query.accounting_method).toBe(r.params.method === "cash" ? "Cash" : "Accrual");
      // the two bases of one window differ in params only by `method`, so they are two cache rows
      expect(pnl[0]!.params).toEqual({ ...pnl[1]!.params, method });
    }
    // the aging summaries are fetched once and carry no method
    const aging = planReports(base, false, at("2026-11-18T15:00:00Z")).filter((r) => r.kind !== "pnl");
    expect(aging.map((r) => r.kind)).toEqual(["ar_aging_summary", "ap_aging_summary"]);
    for (const r of aging) expect(r.params.method).toBeUndefined();
  });

  it("requests per night: before 5 / 6; after T-333 8 / 10; with last month refreshed 10 / 12 (the table of spec 16.2)", () => {
    const ALL_CACHED = new Set<"accrual" | "cash">(["accrual", "cash"]);
    const t12 = { ...base, period: "trailing_12_months" as const };
    // outside the refresh days (day 18) with last month already cached: T-333 alone
    expect(count(base, "2026-11-18T15:00:00Z", ALL_CACHED)).toBe(8);
    expect(count(t12, "2026-11-18T15:00:00Z", ALL_CACHED)).toBe(10);
    // inside the refresh days (day 6, a Friday): last month refreshed in both bases
    expect(count(base, "2026-11-06T15:00:00Z")).toBe(10);
    expect(count(t12, "2026-11-06T15:00:00Z")).toBe(12);
    // the boundary: day 10 is inside, day 11 is not
    expect(count(base, "2026-11-10T15:00:00Z", ALL_CACHED)).toBe(10);
    expect(count(base, "2026-11-11T15:00:00Z", ALL_CACHED)).toBe(8);
    // refresh days 0: only when not cached
    expect(count({ ...base, lastMonthRefreshDays: 0 }, "2026-11-01T15:00:00Z", ALL_CACHED)).toBe(8); // Sunday Nov 1: year, week (since Sat Oct 31) and month (today) are three windows
    expect(count({ ...base, lastMonthRefreshDays: 0 }, "2026-11-18T15:00:00Z", ALL_CACHED)).toBe(8);
    // fewer when windows share a start: a Saturday that is the 1st, January 1
    expect(count({ ...base, lastMonthRefreshDays: 0 }, "2026-08-01T15:00:00Z", ALL_CACHED)).toBe(6); // Sat Aug 1: week = month = today
    expect(count({ ...base, lastMonthRefreshDays: 0 }, "2027-01-01T15:00:00Z", ALL_CACHED)).toBe(2 + 2 * 2); // Jan 1 (a Friday): year = month; the week began Sat Dec 26
  });

  it("without the P&L in the kinds nothing is doubled; the Balance Sheet keeps the configured basis only", () => {
    expect(planReports({ ...base, kinds: ["ar_aging_summary", "cash_flow"] }, false, at("2026-11-18T15:00:00Z"))).toHaveLength(2);
    const bs = planReports({ ...base, method: "cash", kinds: ["balance_sheet"] }, false, at("2026-11-18T15:00:00Z"));
    expect(bs).toHaveLength(1);
    expect(bs[0]!.params.method).toBe("cash");
  });
});

describe("last month (D-92): the window, the refresh days and the closed-period check", () => {
  it("is the first to the last day of the previous month, New York calendar: January gives December of the year before, leap February, month lengths", () => {
    expect(lastMonthWindow({ y: 2026, m: 12 })).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(lastMonthWindow({ y: 2027, m: 1 })).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(lastMonthWindow({ y: 2028, m: 3 })).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(lastMonthWindow({ y: 2027, m: 3 })).toEqual({ start: "2027-02-01", end: "2027-02-28" });
    expect(lastMonthWindow({ y: 2026, m: 7 })).toEqual({ start: "2026-06-01", end: "2026-06-30" });
  });

  it("DST months: the dates are calendar dates, not instants (the night after the clocks change, and 23:30 on the last day in New York)", () => {
    // 2026-03-08 is the spring-forward Sunday; 2026-11-01 the fall-back Sunday. Day 8 of March and day 2 of November are inside the refresh days.
    const march = planLastMonth(base, false, at("2026-03-08T12:00:00Z"));
    expect(march.map((m) => windowOf(m.request))).toEqual(["2026-02-01..2026-02-28", "2026-02-01..2026-02-28"]);
    const november = planLastMonth(base, false, at("2026-11-02T12:00:00Z"));
    expect(november.map((m) => windowOf(m.request))).toEqual(["2026-10-01..2026-10-31", "2026-10-01..2026-10-31"]);
    // 2026-12-01T04:30Z is 23:30 on Nov 30 in New York: still November, so last month is October
    expect(planLastMonth(base, false, at("2026-12-01T04:30:00Z"))[0]!.request.params.end_date).toBe("2026-10-31");
    expect(planLastMonth(base, false, at("2026-12-01T05:30:00Z"))[0]!.request.params.end_date).toBe("2026-11-30");
  });

  it("is added on day 1 to 10 whatever the cache holds, and on day 11 and later only for a basis the cache does not hold", () => {
    const lastMonth = (iso: string, cached: ("accrual" | "cash")[]) =>
      planReports(base, false, at(iso), new Set(cached))
        .filter((r) => r.kind === "pnl" && r.params.end_date === "2026-10-31")
        .map((r) => r.params.method);
    expect(lastMonth("2026-11-05T15:00:00Z", ["accrual", "cash"])).toEqual(["accrual", "cash"]);
    expect(lastMonth("2026-11-10T15:00:00Z", ["accrual", "cash"])).toEqual(["accrual", "cash"]);
    expect(lastMonth("2026-11-11T15:00:00Z", ["accrual", "cash"])).toEqual([]);
    expect(lastMonth("2026-11-11T15:00:00Z", ["accrual"])).toEqual(["cash"]);
    expect(lastMonth("2026-11-25T15:00:00Z", [])).toEqual(["accrual", "cash"]);
    // the refresh window is config
    expect(planReports({ ...base, lastMonthRefreshDays: 3 }, false, at("2026-11-04T15:00:00Z"), new Set(["accrual", "cash"])).filter((r) => r.params.end_date === "2026-10-31")).toHaveLength(0);
    expect(planReports({ ...base, lastMonthRefreshDays: 28 }, false, at("2026-11-28T15:00:00Z"), new Set(["accrual", "cash"])).filter((r) => r.params.end_date === "2026-10-31")).toHaveLength(2);
  });

  it("the instant a cached last month must be newer than is the first instant of the month that follows it, New York: 31-day month, February, January, both clock-change months", () => {
    const closedAt = (iso: string) => planLastMonth(base, false, at(iso))[0]!.asOfAfter;
    expect(closedAt("2026-12-15T15:00:00Z")).toBe("2026-12-01T05:00:00.000Z"); // November closed: Dec 1 00:00 EST
    expect(closedAt("2026-11-20T15:00:00Z")).toBe("2026-11-01T04:00:00.000Z"); // October (31 days) closed: Nov 1 00:00 EDT (the clocks change at 02:00 that day)
    expect(closedAt("2026-03-20T15:00:00Z")).toBe("2026-03-01T05:00:00.000Z"); // February closed: Mar 1 00:00 EST (clocks change on the 8th)
    expect(closedAt("2027-03-20T15:00:00Z")).toBe("2027-03-01T05:00:00.000Z"); // February (28 days)
    expect(closedAt("2026-04-20T15:00:00Z")).toBe("2026-04-01T04:00:00.000Z"); // March closed: Apr 1 00:00 EDT
    expect(closedAt("2027-01-20T15:00:00Z")).toBe("2027-01-01T05:00:00.000Z"); // December of the year before closed: Jan 1 00:00 EST
    expect(closedAt("2026-08-20T15:00:00Z")).toBe("2026-08-01T04:00:00.000Z"); // July (31 days) closed
    // both bases carry the same instant, and it is the day after the window's last day in New York
    expect(planLastMonth(base, false, at("2026-12-15T15:00:00Z")).map((m) => m.asOfAfter)).toEqual(["2026-12-01T05:00:00.000Z", "2026-12-01T05:00:00.000Z"]);
    expect(businessDayStart("2026-11-01")).toBe("2026-11-01T04:00:00.000Z");
    expect(businessDayStart("2026-11-02")).toBe("2026-11-02T05:00:00.000Z");
    expect(businessDayStart("2026-03-09")).toBe("2026-03-09T04:00:00.000Z");
  });

  it("last month's request carries the class and method rules of every other P&L window", () => {
    const r = planReports({ ...base, kinds: ["pnl"], classIds: ["7"] }, true, at("2026-11-05T15:00:00Z")).filter((x) => x.params.end_date === "2026-10-31");
    expect(r.map((x) => x.query)).toEqual([
      { start_date: "2026-10-01", end_date: "2026-10-31", accounting_method: "Accrual", class: "7" },
      { start_date: "2026-10-01", end_date: "2026-10-31", accounting_method: "Cash", class: "7" },
    ]);
  });
});

type Setup = { intuit: FakeIntuit; h: QboHarness; conn: QboConnection };
async function setup(): Promise<Setup> {
  const data = syntheticData(1);
  data.Account = syntheticReportAccounts();
  const intuit = createFakeIntuit({ data });
  server.use(...intuit.handlers);
  const h = createQboHarness({ intuit });
  const conn = await h.connectViaCallback(LANE);
  intuit.state.apiRequests.length = 0;
  h.reportState.settings = { ...h.reportState.settings, kinds: [...DEFAULT_KINDS] };
  return { intuit, h, conn };
}
const reportCalls = (i: FakeIntuit) => i.state.reportRequests.length;
const accountQueries = (i: FakeIntuit) => i.state.queries.filter((q) => /from Account/i.test(q)).length;

describe("the nightly job: request counts, `has`, both bases stored apart", () => {
  it("day 5: 10 report requests and ONE Account query; both bases and last month are cached; the fake answers each basis with its own report", async () => {
    const { intuit, h, conn } = await setup();
    h.clock.t = at("2026-11-05T15:00:00Z");
    intuit.state.queries.length = 0;
    expect(await h.reportsJob.run(LANE, conn.id)).toMatchObject({ ok: true });
    expect(reportCalls(intuit)).toBe(10);
    expect(accountQueries(intuit)).toBe(1);
    const pnl = h.reportState.stored.filter((e) => e.report === "pnl");
    expect(pnl).toHaveLength(8);
    expect(new Set(pnl.map((e) => `${windowOf({ params: e.params } as ReportRequest)}:${e.params.method}`)).size).toBe(8);
    const accrual = pnl.find((e) => e.params.method === "accrual")!;
    const cash = pnl.find((e) => e.params.method === "cash")!;
    expect(accrual.payload.Header.ReportBasis).toBe("Accrual");
    expect(cash.payload.Header.ReportBasis).toBe("Cash");
    const incomeOf = (e: typeof accrual) => e.payload.Rows.Row.find((r) => r.ColData[0]?.value === "Subscription Income")?.ColData[1]?.value;
    expect(incomeOf(accrual)).toBe("152000.50");
    expect(incomeOf(cash)).toBe("140000.25");
    // the fake was asked with each basis
    const asked = intuit.state.reportRequests.filter((r) => r.name === "ProfitAndLoss").map((r) => r.query.accounting_method);
    expect(asked.filter((m) => m === "Accrual")).toHaveLength(4);
    expect(asked.filter((m) => m === "Cash")).toHaveLength(4);
  });

  it("day 20 with last month cached: 8 report requests, and a closed month is not fetched again; the check asks the store once per basis", async () => {
    const { intuit, h, conn } = await setup();
    h.clock.t = at("2026-11-05T15:00:00Z");
    await h.reportsJob.run(LANE, conn.id);
    const calls = h.reportState.hasCalls;
    h.clock.t = at("2026-11-20T15:00:00Z");
    intuit.state.reportRequests.length = 0;
    await h.reportsJob.run(LANE, conn.id);
    expect(h.reportState.hasCalls - calls).toBe(2);
    expect(reportCalls(intuit)).toBe(8);
    expect(intuit.state.reportRequests.some((r) => r.query.end_date === "2026-10-31")).toBe(false);
  });

  it("day 20 with nothing cached for last month: it is filled (10 requests); with one basis cached: only the other (9)", async () => {
    const a = await setup();
    a.h.clock.t = at("2026-11-20T15:00:00Z");
    await a.h.reportsJob.run(LANE, a.conn.id);
    expect(reportCalls(a.intuit)).toBe(10);
    expect(a.h.reportState.stored.filter((e) => e.params.end_date === "2026-10-31").map((e) => e.params.method).sort()).toEqual(["accrual", "cash"]);
    const b = await setup();
    b.h.clock.t = at("2026-11-05T15:00:00Z");
    await b.h.reportsJob.run(LANE, b.conn.id);
    b.h.reportState.stored = b.h.reportState.stored.filter((e) => !(e.params.end_date === "2026-10-31" && e.params.method === "cash"));
    b.h.clock.t = at("2026-11-20T15:00:00Z");
    b.intuit.state.reportRequests.length = 0;
    await b.h.reportsJob.run(LANE, b.conn.id);
    expect(reportCalls(b.intuit)).toBe(9);
    expect(b.intuit.state.reportRequests.filter((r) => r.query.end_date === "2026-10-31").map((r) => r.query.accounting_method)).toEqual(["Cash"]);
  });

  it("a store that cannot answer `has` is read as 'not cached' (one more request, never a wrong figure); a store without `has` fetches only inside the refresh days", async () => {
    const a = await setup();
    a.h.clock.t = at("2026-11-20T15:00:00Z");
    a.h.reportState.failHas = true;
    await a.h.reportsJob.run(LANE, a.conn.id);
    expect(reportCalls(a.intuit)).toBe(10);
    // a window of last month is also not asked when the store has no `has` at all (the capability is optional)
    const settings = { ...base, kinds: ["pnl"] as const };
    expect(planReports({ ...settings, kinds: [...settings.kinds] }, false, at("2026-11-20T15:00:00Z"), new Set(["accrual", "cash"])).filter((r) => r.params.end_date === "2026-10-31")).toHaveLength(0);
  });

  it("T-334: `has` true: last month is not fetched after the refresh days; `has` false: fetched; `has` failing: fetched and ONE fixed log line per basis, no error text", async () => {
    const a = await setup();
    a.h.clock.t = at("2026-11-05T15:00:00Z");
    await a.h.reportsJob.run(LANE, a.conn.id);
    a.h.clock.t = at("2026-11-20T15:00:00Z");
    a.intuit.state.reportRequests.length = 0;
    await a.h.reportsJob.run(LANE, a.conn.id);
    expect(a.intuit.state.reportRequests.some((r) => r.query.end_date === "2026-10-31")).toBe(false);
    const b = await setup();
    b.h.clock.t = at("2026-11-20T15:00:00Z");
    await b.h.reportsJob.run(LANE, b.conn.id);
    expect(b.intuit.state.reportRequests.filter((r) => r.query.end_date === "2026-10-31")).toHaveLength(2);
    const c = await setup();
    c.h.clock.t = at("2026-11-20T15:00:00Z");
    c.h.reportState.failHas = true;
    await c.h.reportsJob.run(LANE, c.conn.id);
    expect(c.intuit.state.reportRequests.filter((r) => r.query.end_date === "2026-10-31")).toHaveLength(2);
    const lines = c.h.logs.filter((l) => l.event === "qbo.reports.has_failed");
    expect(lines.map((l) => l.fields)).toEqual([{ report: "pnl", basis: "accrual" }, { report: "pnl", basis: "cash" }].map((f) => expect.objectContaining(f)));
    expect(JSON.stringify(lines)).not.toContain("unavailable");
  });

  it("T-334: a last-month report read on the LAST day at 02:00 is not 'cached' (it misses that day): last month is fetched again after the refresh days; one read on the 2nd counts", async () => {
    const a = await setup();
    // Oct 31 at 02:00 New York (06:00Z, still summer time): month-to-date of the last night has the params of "last month" for November's run
    a.h.clock.t = at("2026-10-31T06:00:00Z");
    await a.h.reportsJob.run(LANE, a.conn.id);
    a.h.reportState.stored = a.h.reportState.stored.filter((e) => e.params.end_date === "2026-10-31" && e.params.start_date === "2026-10-01");
    expect(a.h.reportState.stored.length).toBeGreaterThan(0);
    a.h.clock.t = at("2026-11-20T15:00:00Z");
    a.intuit.state.reportRequests.length = 0;
    a.h.reportState.hasAfter.length = 0;
    await a.h.reportsJob.run(LANE, a.conn.id);
    expect(a.h.reportState.hasAfter).toEqual(["2026-11-01T04:00:00.000Z", "2026-11-01T04:00:00.000Z"]);
    expect(a.intuit.state.reportRequests.filter((r) => r.query.end_date === "2026-10-31")).toHaveLength(2);

    const b = await setup();
    b.h.clock.t = at("2026-11-02T15:00:00Z");
    await b.h.reportsJob.run(LANE, b.conn.id); // read on the 2nd: after the month ended
    b.h.clock.t = at("2026-11-20T15:00:00Z");
    b.intuit.state.reportRequests.length = 0;
    await b.h.reportsJob.run(LANE, b.conn.id);
    expect(b.intuit.state.reportRequests.filter((r) => r.query.end_date === "2026-10-31")).toHaveLength(0);
  });

  it("T-334: `has` and the writer share one key: the params asked about are exactly the params written for the same basis and window", async () => {
    const { h, conn } = await setup();
    h.clock.t = at("2026-11-05T15:00:00Z");
    await h.reportsJob.run(LANE, conn.id);
    const written = h.reportState.stored.filter((e) => e.report === "pnl" && e.params.end_date === "2026-10-31").map((e) => JSON.stringify(Object.entries(e.params).sort()));
    const asked = planLastMonth({ ...h.reportState.settings, kinds: ["pnl"] }, false, h.clock.t).map((m) => JSON.stringify(Object.entries(m.request.params).sort()));
    expect(written.sort()).toEqual(asked.sort());
    expect(asked).toHaveLength(2);
  });

  it("with the cash basis as the configured default the cash report of each window is requested first", async () => {
    const { intuit, h, conn } = await setup();
    h.clock.t = at("2026-11-20T15:00:00Z");
    h.reportState.settings = { ...h.reportState.settings, method: "cash" };
    await h.reportsJob.run(LANE, conn.id);
    const asked = intuit.state.reportRequests.filter((r) => r.name === "ProfitAndLoss").map((r) => r.query.accounting_method);
    expect(asked.slice(0, 2)).toEqual(["Cash", "Accrual"]);
  });

  it("a report answered in the other basis than asked is still refused, per request", async () => {
    const { intuit, h, conn } = await setup();
    (intuit.state.cashProfitAndLoss as { Header: Record<string, unknown> }).Header.ReportBasis = "Accrual";
    const out = await h.reportsJob.run(LANE, conn.id);
    expect(out).toMatchObject({ ok: false, errorKind: "provider_error" });
    expect(h.reportState.stored.filter((e) => e.report === "pnl").every((e) => e.params.method === "accrual")).toBe(true);
    expect(JSON.stringify(h.logs)).not.toContain("140000");
  });
});

// ------------------------------------------------------------------------------------------------------ payroll, D-25, both bases

const POLICY = reportPolicy(syntheticReportAccounts(), { accountIds: [...REPORT_PAYROLL_ACCOUNT_IDS], accountSubtypes: ["PayrollExpenses"], excludedEntityIds: [] });
const request = (method: "accrual" | "cash"): ReportRequest => planReports({ ...base, kinds: ["pnl"] }, false, at("2026-11-18T15:00:00Z"), new Set(["accrual", "cash"])).find((r) => r.params.method === method)!;
type Rows = ReturnType<typeof projectReport>["payload"]["Rows"]["Row"];
const figures = (rows: Rows): string[] => rows.flatMap((r) => r.ColData.slice(1).map((c) => c.value)).filter((v) => /^-?\d+\.\d{2}$/.test(v));

describe("payroll cannot be recovered with BOTH bases cached (spec 16.2 argument; D-25)", () => {
  // The fixtures' payroll: accrual 39000.00 section (9000.00 + 30000.00) + 500.00 safety-net row = 39500.00; cash 36000.00 (8000.00 + 28000.00) + 450.00 = 36450.00.
  const PAYROLL = ["39000.00", "9000.00", "30000.00", "500.00", "36000.00", "8000.00", "28000.00", "450.00", "39500.00", "36450.00", "3050.00"];

  it("points 1 and 2: both bases are projected with the same policy; each withholds every Summary above the removed row and every computed-only total", () => {
    const accrual = projectReport(request("accrual"), createSynthetic("accrual"), POLICY);
    const cash = projectReport(request("cash"), createSynthetic("cash"), POLICY);
    for (const p of [accrual, cash]) {
      expect(p.payload.Header.TotalsWithheld).toBe("true");
      expect(p.excludedRows).toBeGreaterThan(0);
      const labels = p.payload.Rows.Row.map((r) => r.ColData[0]?.value);
      // Total Expenses (above the removed section) and Net Income (computed only) are gone; Total Income (nothing removed below) stays
      expect(labels).not.toContain("Total Expenses");
      expect(labels).not.toContain("Net Income");
      expect(labels).not.toContain("Total Team Costs");
      expect(labels).toContain("Total Income");
      // no kept Summary lies after (or above) a removed row: the only Summary left is the income total
      expect(p.payload.Rows.Row.filter((r) => r.type === "Summary").map((r) => r.ColData[0]?.value)).toEqual(["Total Income"]);
      expect(JSON.stringify(p.payload)).not.toMatch(/Team Costs|Salaries|Base Costs/);
    }
    expect(excludedSame(accrual, cash)).toBe(true);
  });

  it("point 4: nothing the connector stores for the two bases contains a payroll amount, a payroll-including total or the difference between the bases", () => {
    const accrual = projectReport(request("accrual"), createSynthetic("accrual"), POLICY);
    const cash = projectReport(request("cash"), createSynthetic("cash"), POLICY);
    const kept = [...figures(accrual.payload.Rows.Row), ...figures(cash.payload.Rows.Row)];
    for (const p of PAYROLL) expect(kept, p).not.toContain(p);
    // not recoverable by subtraction either: no pair of kept figures (of one or both bases) differs by a payroll amount or by the bases' payroll difference
    const n = kept.map((k) => Math.round(Number(k) * 100));
    const payroll = new Set(PAYROLL.map((p) => Math.round(Number(p) * 100)));
    for (const x of n) for (const y of n) if (x !== y) expect(payroll.has(Math.abs(x - y)), `${String(x)} ${String(y)}`).toBe(false);
    // the expenses the reader can sum are the non-payroll rows only, in each basis (the difference of the two is the difference of those rows)
    const expenses = (p: typeof accrual) => p.payload.Rows.Row.filter((r) => r.type === "Data" && r.group === "Expenses").map((r) => Math.round(Number(r.ColData[1]?.value) * 100));
    expect(expenses(accrual)).toEqual([120000, 1200]);
    expect(expenses(cash)).toEqual([110000]);
  });

  it("a total that INCLUDED payroll would not survive: a report whose Net Income and Total Expenses are in the answer is stripped of both in each basis, whatever the amounts", () => {
    for (const method of ["accrual", "cash"] as const) {
      const raw = createSynthetic(method) as { Rows: { Row: unknown[] } };
      raw.Rows.Row.push({ type: "Section", group: "GrossProfit", Summary: { ColData: [{ value: "Gross Profit" }, { value: "7777.77" }] } });
      const p = projectReport(request(method), raw, POLICY);
      expect(JSON.stringify(p.payload)).not.toMatch(/7777\.77|Gross Profit|Net Income|Total Expenses/);
    }
  });

  it("point 3: when payroll has no activity in one basis QuickBooks omits the row, nothing is removed, the totals are kept and hold no payroll figure", () => {
    const noPayroll = createSynthetic("cash") as { Rows: { Row: { Rows?: { Row: unknown[] } }[] } };
    noPayroll.Rows.Row[1]!.Rows!.Row = noPayroll.Rows.Row[1]!.Rows!.Row.filter((r) => !JSON.stringify(r).includes("Team Costs") && !JSON.stringify(r).includes("Salaries"));
    const p = projectReport(request("cash"), noPayroll, POLICY);
    expect(p.excludedRows).toBe(0);
    expect(p.payload.Header.TotalsWithheld).toBe("false");
    expect(p.payload.Rows.Row.some((r) => r.ColData[0]?.value === "Total Expenses")).toBe(true);
  });

  it("through the job: with both bases cached, no cached payload and no log line holds a payroll amount, a withheld total or a payroll label", async () => {
    const { h, conn } = await setup();
    h.clock.t = at("2026-11-05T15:00:00Z");
    await h.reportsJob.run(LANE, conn.id);
    const text = JSON.stringify([h.reportState.stored, h.logs]);
    for (const p of PAYROLL) expect(text, p).not.toContain(`"${p}"`);
    for (const word of ["Team Costs", "Salaries", "Base Costs", "Total Expenses", "Net Income", "111288.50", "102450.25"]) expect(text, word).not.toContain(word);
    const flags = h.reportState.stored.filter((e) => e.report === "pnl").map((e) => e.payload.Header.TotalsWithheld);
    expect(new Set(flags)).toEqual(new Set(["true"]));
  });
});

function createSynthetic(method: "accrual" | "cash"): unknown {
  const intuit = createFakeIntuit({ data: syntheticData(1) });
  return JSON.parse(JSON.stringify(method === "cash" ? intuit.state.cashProfitAndLoss : intuit.state.reports.ProfitAndLoss));
}
const excludedSame = (a: { excludedRows: number }, b: { excludedRows: number }) => a.excludedRows > 0 && b.excludedRows > 0;

describe("the fake serves a different synthetic report per basis, each with its own header", () => {
  it("accrual and cash differ in figures and the header names the basis", () => {
    const accrual = createSynthetic("accrual") as { Header: { ReportBasis: string } };
    const cash = createSynthetic("cash") as { Header: { ReportBasis: string } };
    expect(accrual.Header.ReportBasis).toBe("Accrual");
    expect(cash.Header.ReportBasis).toBe("Cash");
    expect(JSON.stringify(accrual)).not.toBe(JSON.stringify(cash));
    expect(syntheticCashProfitAndLoss().Header).toMatchObject({ ReportBasis: "Cash" });
  });

  it("a parent account with its own postings on its header row is available as a synthetic fixture and survives projection with its figure", () => {
    const raw = syntheticParentHeaderProfitAndLoss() as FakeObject;
    const p = projectReport(request("accrual"), raw, POLICY);
    const header = p.payload.Rows.Row.find((r) => r.type === "Header" && r.ColData[0]?.value === "Office Costs");
    expect(header?.ColData[1]?.value).toBe("300.00");
    expect(p.payload.Rows.Row.find((r) => r.ColData[0]?.value === "Total Office Costs")?.ColData[1]?.value).toBe("1500.00");
  });
});

// ------------------------------------------------------------------------------------------------------ parent headers above a removed row (D-25)

describe("a parent header's figure is blanked when anything below it was removed (D-25)", () => {
  const PAY = reportPolicy([], { accountIds: ["900"], accountSubtypes: [], excludedEntityIds: [] });
  const cell = (value: string, id?: string) => (id === undefined ? { value } : { value, id });
  const data = (label: string, figure: string, id: string) => ({ type: "Data", ColData: [cell(label, id), cell(figure)] });
  const section = (label: string, figure: string, id: string, rows: unknown[], total?: string) => ({
    type: "Section",
    Header: { ColData: [cell(label, id), cell(figure)] },
    Rows: { Row: rows },
    Summary: { ColData: [cell(`Total ${label}`), cell(total ?? figure)] },
  });
  const report = (method: "accrual" | "cash", rows: unknown[]) => ({
    Header: { Time: "2026-11-18T10:00:00Z", ReportName: "ProfitAndLoss", ReportBasis: method === "cash" ? "Cash" : "Accrual", StartPeriod: "2026-01-01", EndPeriod: "2026-11-18" },
    Columns: { Column: [{ ColTitle: "", ColType: "Account" }, { ColTitle: "Total", ColType: "Money" }] },
    Rows: { Row: rows },
  });
  const headerOf = (p: ReturnType<typeof projectReport>, label: string) => p.payload.Rows.Row.find((r) => r.type === "Header" && r.ColData[0]?.value === label);

  for (const method of ["accrual", "cash"] as const) {
    it(`${method}: a parent header with a payroll child keeps its label and account id but no figure; its total is withheld too`, () => {
      const raw = report(method, [section("Office Costs", "300.00", "50", [data("Rent", "100.00", "51"), data("Team Pay", "200.00", "900")], "600.00")]);
      const p = projectReport(request(method), raw, PAY);
      expect(headerOf(p, "Office Costs")?.ColData).toEqual([{ value: "Office Costs", id: "50" }, { value: "" }]);
      expect(p.payload.Rows.Row.map((r) => r.ColData[0]?.value)).toEqual(["Office Costs", "Rent"]);
      expect(JSON.stringify(p.payload)).not.toMatch(/300\.00|600\.00|200\.00|Team Pay/);
      expect(p.payload.Header.TotalsWithheld).toBe("true");
    });

    it(`${method}: with no payroll child the header figure and the total are kept`, () => {
      const raw = report(method, [section("Office Costs", "300.00", "50", [data("Rent", "100.00", "51"), data("Supplies", "200.00", "52")], "600.00")]);
      const p = projectReport(request(method), raw, PAY);
      expect(headerOf(p, "Office Costs")?.ColData).toEqual([{ value: "Office Costs", id: "50" }, { value: "300.00" }]);
      expect(p.payload.Rows.Row.find((r) => r.type === "Summary")?.ColData[1]?.value).toBe("600.00");
      expect(p.payload.Header.TotalsWithheld).toBe("false");
    });

    it(`${method}: nested parents: every header above the removed row is blanked, a clean sibling parent keeps its figure`, () => {
      const inner = section("Inner", "20.00", "20", [data("Team Pay", "5.00", "900"), data("Other", "15.00", "21")], "40.00");
      const clean = section("Clean Sibling", "70.00", "30", [data("Fees", "70.00", "31")]);
      const raw = report(method, [section("Outer", "10.00", "10", [inner, clean, data("Direct", "1.00", "11")], "121.00")]);
      const p = projectReport(request(method), raw, PAY);
      expect(headerOf(p, "Outer")?.ColData).toEqual([{ value: "Outer", id: "10" }, { value: "" }]);
      expect(headerOf(p, "Inner")?.ColData).toEqual([{ value: "Inner", id: "20" }, { value: "" }]);
      expect(headerOf(p, "Clean Sibling")?.ColData).toEqual([{ value: "Clean Sibling", id: "30" }, { value: "70.00" }]);
      // the clean sibling's own total stays, the totals above a removed row do not
      expect(p.payload.Rows.Row.filter((r) => r.type === "Summary").map((r) => r.ColData[0]?.value)).toEqual(["Total Clean Sibling"]);
      expect(JSON.stringify(p.payload)).not.toMatch(/10\.00|20\.00|40\.00|121\.00|Team Pay/);
    });
  }

  it("a header that is itself a payroll account is removed with its section (unchanged), and a removed row in one section does not blank the header of the next", () => {
    const raw = report("accrual", [
      section("Payroll Costs", "9.00", "900", [data("x", "9.00", "901")]),
      section("Office Costs", "300.00", "50", [data("Rent", "300.00", "51")]),
    ]);
    const p = projectReport(request("accrual"), raw, PAY);
    expect(p.payload.Rows.Row.map((r) => r.ColData[0]?.value)).toEqual(["Office Costs", "Rent", "Total Office Costs"]);
    expect(headerOf(p, "Office Costs")?.ColData[1]?.value).toBe("300.00");
  });
});

// ------------------------------------------------------------------------------------------------------ tombstone marker (T-336 a)

describe("the exclusion marker on a tombstone (T-336 a, connector half)", () => {
  const raw = { Id: "42", SyncToken: "3", TotalAmt: 31337.31, CustomerRef: { value: "9", name: "Alpha Co" }, Line: [{ Amount: 31337.31, Description: "SECRET-LINE" }], MetaData: { LastUpdatedTime: "2026-11-05T10:00:00-05:00" } };

  it("holds exactly two keys, the Id and the fixed reason word: never an amount, a name, a reference or an account", () => {
    for (const reason of ["payroll", "employee", "entity"] as const) {
      const t = projectTombstone("Invoice", raw, reason)!;
      expect(t.deleted).toBe(true);
      expect(t.externalId).toBe("42");
      expect(Object.keys(t.payload).sort()).toEqual(["Excluded", "Id"]);
      expect(t.payload).toEqual({ Id: "42", Excluded: reason });
      expect(JSON.stringify(t)).not.toMatch(/31337|SECRET|Alpha|CustomerRef|SyncToken/);
    }
  });

  it("the raw-record guards accept the marker: the key `Excluded` is not a forbidden or body field", () => {
    const records = (["payroll", "employee", "entity"] as const).map((reason) => ({ provider: "quickbooks", payload: projectTombstone("Invoice", raw, reason)!.payload }));
    expect(() => assertNoForbiddenFields(records)).not.toThrow();
    expect(() => assertContentAllowed(records, { storeContentBodies: false })).not.toThrow();
  });

  it("a word outside the three is never stored (defence in depth for a cast value), and an object without a usable Id gives no tombstone", () => {
    const t = projectTombstone("Invoice", raw, "something else" as unknown as ExclusionReason)!;
    expect(t.payload).toEqual({ Id: "42", Excluded: "entity" });
    expect(projectTombstone("Invoice", { TotalAmt: 5 }, "payroll")).toBeNull();
  });
});
