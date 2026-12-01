// @vitest-environment jsdom
// T-310 (spec 9.7, 16 tests 14, 15): "Money by company". One row per company that answered, each company's own figures from its own SQL; the caption; NO total anywhere; "book balance"; a company
// with no finance shows its own state; a role without the finance view leaves no trace. T-317 (spec 9.7.1): with two or more companies drawn, one extra row "Sum of the companies shown". Synthetic data only.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { FinanceRead, LaneResult } from "@/lib/group-home";
import type { HomeFinanceView } from "@/lib/home-finance";
import { GroupMoney, MONEY_CAPTION, MONEY_CAPTION_WITH_SUM } from "./group-home-money";

afterEach(cleanup);
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const NOW = new Date("2026-11-12T17:00:00Z");
const okView = (cash: number, ar: number, net: number): Exclude<HomeFinanceView, { state: "no_access" }> =>
  ({ state: "ok", asOf: "2026-11-12T11:00:00Z", lastSyncAt: "2026-11-12T11:00:00Z", dataReadAt: "2026-11-12T11:00:00Z", lastReadAt: "2026-11-12T11:00:00Z", connectionStatus: "active", cash: { total: cash, totalText: String(cash), asOf: "2026-11-12T11:00:00Z", reason: null, unmapped: 1, accounts: [] }, ar: { over30: ar, over30Text: String(ar), reason: null, unmapped: 0 }, pnl: { start: "2026-11-01", income: net + 10, expenses: 10, net, netText: String(net), partial: true, asOf: "2026-11-12T11:00:00Z", reason: null } }) as unknown as Exclude<HomeFinanceView, { state: "no_access" }>;
const ok = (c: { laneId: string; laneName: string }, finance: FinanceRead["finance"], isAdmin = true): Promise<LaneResult<FinanceRead>> => Promise.resolve({ ...c, state: "ok", value: { finance, isAdmin } });
const st = (c: { laneId: string; laneName: string }, state: "unavailable" | "hidden" | "no_access"): Promise<LaneResult<FinanceRead>> => Promise.resolve({ ...c, state });

describe("GroupMoney, behind QuickBooks (T-330)", () => {
  // T-332: QuickBooks was last read 6.5 hours after the data the figures describe: behind. The other company is current.
  const behindView = (): Exclude<HomeFinanceView, { state: "no_access" }> => ({ ...okView(1000, 200, 300), dataReadAt: "2026-11-12T05:00:00Z", lastReadAt: "2026-11-12T11:30:00Z", lastSyncAt: "2026-11-12T11:30:00Z" }) as Exclude<HomeFinanceView, { state: "no_access" }>;
  it("a company that is behind carries the SHORT flag in its Cash and AR cells, never in P&L; no full sentence in a cell; the cash and AR sums are withheld", async () => {
    render(await GroupMoney({ results: [ok(AA, behindView()), ok(BB, okView(5000, 410, 730))], now: NOW }));
    const [a, b] = screen.getAllByTestId("money-row").map((r) => within(r)) as [ReturnType<typeof within>, ReturnType<typeof within>];
    for (const id of ["money-cash", "money-ar30"]) {
      expect(a.getByTestId(id).textContent).toContain("Newer QuickBooks data is not shown yet");
      expect(a.getByTestId(id).textContent).toContain("As of Nov 12, 12:00 AM ET");
      expect(b.getByTestId(id).textContent).not.toContain("Newer QuickBooks data");
    }
    expect(a.getByTestId("money-pnl").textContent).not.toContain("Newer QuickBooks data");
    expect(document.body.textContent).not.toContain("Newer changes are not shown yet");
    expect(document.body.textContent).not.toContain("QuickBooks was last read");
    expect(screen.getByTestId("money-sum-ar30").textContent).toContain("Sum not shown: Alpha Co's figures are behind QuickBooks");
  });
  it("two companies behind: both flagged and both named in the reason", async () => {
    render(await GroupMoney({ results: [ok(AA, behindView()), ok(BB, behindView())], now: NOW }));
    expect(screen.getByTestId("money-sum-ar30").textContent).toContain("Sum not shown: Alpha Co's and Beta Co's figures are behind QuickBooks");
    expect(screen.getAllByText("Newer QuickBooks data is not shown yet")).toHaveLength(4);
  });
  it("not read for over 12 hours: the cells say 'Last read' with the time", async () => {
    render(await GroupMoney({ results: [ok(AA, okView(1000, 200, 300)), ok(BB, okView(5000, 410, 730))], now: new Date("2026-11-13T01:00:01Z") }));
    expect(within(screen.getAllByTestId("money-row")[0] as HTMLElement).getByTestId("money-cash").textContent).toContain("Last read Nov 12, 6:00 AM ET");
  });
});

describe("GroupMoney", () => {
  it("side by side: each company's own three figures, Cash labelled book balance, as-of and caveats kept, the company name links to its own Finance, the caption, and NO total", async () => {
    render(await GroupMoney({ results: [ok(AA, okView(1000, 200, 300)), ok(BB, okView(5000, 410, 730))], now: NOW }));
    const rows = screen.getAllByTestId("money-row");
    expect(rows).toHaveLength(2);
    const a = within(rows[0] as HTMLElement);
    expect(a.getByRole("link", { name: "Alpha Co" }).getAttribute("href")).toBe("/AA/finance");
    expect(a.getByTestId("money-cash").textContent).toContain("$1,000.00");
    expect(a.getByTestId("money-cash").textContent).toContain("Excludes 1 unmapped account");
    expect(a.getByTestId("money-cash").textContent).toContain("As of");
    expect(a.getByTestId("money-ar30").textContent).toContain("$200.00");
    expect(a.getByTestId("money-pnl").textContent).toContain("Payroll accounts are not included.");
    expect(a.getByTestId("money-pnl").textContent).toContain("Before payroll, ");
    expect(within(rows[1] as HTMLElement).getByTestId("money-cash").textContent).toContain("$5,000.00");
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Company", "Cash (book balance)", "AR more than 30 days past due", "P&L month to date"]);
    // T-317: two companies are drawn, so the sum row and its caption (the fixture's caveats make cash and P&L "not shown"; AR is summed)
    expect(screen.getByTestId("money-caption").textContent).toBe(MONEY_CAPTION_WITH_SUM);
    expect(MONEY_CAPTION).toBe("By company. Not a group total. Only companies whose finance you can see are listed.");
    // outside the sum row no number is a sum of the companies' figures: cash 1,000 + 5,000, AR 200 + 410, P&L 300 + 730
    const rowsText = rows.map((r) => r.textContent ?? "").join(" ");
    for (const sum of ["$6,000.00", "$610.00", "$1,030.00"]) expect(rowsText).not.toContain(sum);
    expect(rowsText).toContain("$5,000.00");
    // inside it, each value is the exact sum of the column
    expect(screen.getByTestId("money-sum-ar30").textContent).toContain("$610.00");
    expect(screen.getByTestId("money-sum-cash").textContent).toBe("Cash (book balance)Sum not shown: Alpha Co excludes 1 unmapped account and Beta Co excludes 1 unmapped account");
    expect(screen.queryByText(/^total$/i)).toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(4); // the header row, one row per company, and the sum row
  });

  const clean = (cash: string, ar: string, net: string, at = "2026-11-12T11:00:00Z"): Exclude<HomeFinanceView, { state: "no_access" }> =>
    ({ state: "ok", asOf: at, lastSyncAt: at, dataReadAt: at, lastReadAt: at, connectionStatus: "active", cash: { total: 1, totalText: cash, asOf: at, reason: null, unmapped: 0, accounts: [{ name: "Op", bookBalance: 1, shared: false }] }, ar: { over30: 1, over30Text: ar, reason: null, unmapped: 0 }, pnl: { start: "2026-11-01", end: "2026-11-12", method: "accrual", income: 1, expenses: 1, net: 1, netText: net, partial: false, asOf: at, reason: null } }) as unknown as Exclude<HomeFinanceView, { state: "no_access" }>;

  it("T-317 (spec tests 27, 31): two companies with comparable figures: a row 'Sum of the companies shown' with the exact sums, cash labelled book balance, the earliest as-of, the new caption", async () => {
    render(await GroupMoney({ results: [ok(AA, clean("0.10", "200.00", "300.00", "2026-11-12T16:00:00Z")), ok(BB, clean("0.20", "410.50", "-730.00", "2026-11-12T14:00:00Z"))], now: NOW }));
    const sum = screen.getByTestId("money-sum-row");
    expect(sum.tagName).toBe("TR");
    expect(within(sum).getByRole("rowheader").textContent).toBe("Sum of the companies shown");
    expect(screen.getAllByTestId("money-row")).toHaveLength(2); // the company rows are unchanged; the sum row is its own row
    const cash = screen.getByTestId("money-sum-cash");
    expect(within(cash).getByTestId("money-lines").className.split(/\s+/)).toEqual(expect.arrayContaining(["flex", "flex-col"]));
    expect(Array.from(within(cash).getByTestId("money-lines").children).map((c) => c.textContent)).toEqual(["Cash (book balance)", "$0.30", "book balance", "As of Nov 12, 9:00 AM ET"]);
    expect(screen.getByTestId("money-sum-ar30").textContent).toContain("$610.50");
    expect(screen.getByTestId("money-sum-pnl").textContent).toContain("-$430.00");
    expect(screen.getByTestId("money-sum-pnl").textContent).toContain("Net, November 2026");
    expect(screen.getByTestId("money-caption").textContent).toBe("By company, with the sum of the companies shown. Not a consolidation: amounts between the companies are not removed. Only companies whose finance you can see are listed and summed.");
  });

  it("T-317, T-332 (test 29): the read times on different New York days: the cash and AR cells say so, the P&L is decided on its own (the report's time) and carries no figure in a not-shown cell", async () => {
    const a = clean("1.00", "2.00", "3.00", "2026-11-12T16:00:00Z");
    const b = clean("1.00", "2.00", "3.00", "2026-11-13T16:00:00Z");
    if (a.state === "ok" && b.state === "ok") { b.asOf = a.asOf; b.lastSyncAt = a.lastSyncAt; }
    if (a.state === "ok" && b.state === "ok") b.pnl.asOf = a.pnl.asOf;
    render(await GroupMoney({ results: [ok(AA, a), ok(BB, b)], now: NOW }));
    expect(screen.getByTestId("money-sum-cash").textContent).toBe("Cash (book balance)Sum not shown: the figures are not from the same day");
    expect(screen.getByTestId("money-sum-ar30").textContent).toContain("Sum not shown: the figures are not from the same day");
    expect(screen.getByTestId("money-sum-pnl").textContent).toContain("$6.00");
  });

  it("T-332: a company with no read time refuses the cash and AR sums ('no as-of time for Beta Co') and its cells say 'Read time not recorded yet'; no other time stands in; the P&L still sums", async () => {
    const a = clean("1.00", "2.00", "3.00");
    const b = clean("1.00", "2.00", "3.00");
    if (b.state === "ok") { b.dataReadAt = null; b.lastReadAt = null; }
    render(await GroupMoney({ results: [ok(AA, a), ok(BB, b)], now: NOW }));
    expect(screen.getByTestId("money-sum-cash").textContent).toBe("Cash (book balance)Sum not shown: no as-of time for Beta Co");
    expect(screen.getByTestId("money-sum-ar30").textContent).toBe("AR more than 30 days past dueSum not shown: no as-of time for Beta Co");
    expect(screen.getByTestId("money-sum-pnl").textContent).toContain("$6.00");
    const beta = within(screen.getAllByTestId("money-row")[1] as HTMLElement);
    expect(beta.getByTestId("money-cash").textContent).toContain("Read time not recorded yet");
    expect(beta.getByTestId("money-ar30").textContent).toContain("Read time not recorded yet");
    expect(beta.getByTestId("money-pnl").textContent).toContain("As of Nov 12, 6:00 AM ET");
  });

  it("T-317: no row with one company (drawn alone, or the other hidden, refused or unavailable), the old caption, and the sum never names or counts a company that is not drawn (test 30)", async () => {
    const hiddenName = { laneId: "CC", laneName: "Gamma Co" };
    for (const other of ["hidden", "no_access", "unavailable"] as const) {
      const { unmount } = render(await GroupMoney({ results: [ok(AA, clean("1.00", "2.00", "3.00")), st(hiddenName, other)], now: NOW }));
      expect(screen.queryByTestId("money-sum-row"), other).toBeNull();
      expect(screen.getByTestId("money-caption").textContent).toBe(MONEY_CAPTION);
      expect(document.body.textContent).not.toMatch(/Gamma|Sum of the companies/);
      expect(screen.getAllByRole("row")).toHaveLength(2);
      unmount();
    }
    // three results, one not drawn: the sum is of the two drawn, and no text names the third
    render(await GroupMoney({ results: [ok(AA, clean("1.00", "2.00", "3.00")), st(hiddenName, "no_access"), ok(BB, clean("10.00", "20.00", "30.00"))], now: NOW }));
    expect(screen.getByTestId("money-sum-cash").textContent).toContain("$11.00");
    expect(document.body.textContent).not.toContain("Gamma");
  });

  it("T-317: a not-shown cell has no figure, and one drawn company with no finance of its own state gives 'no figure for' that company", async () => {
    const none = { state: "not_connected", lastSyncAt: null } as unknown as FinanceRead["finance"];
    render(await GroupMoney({ results: [ok(AA, clean("1.00", "2.00", "3.00")), ok(BB, none)], now: NOW }));
    for (const k of ["money-sum-cash", "money-sum-ar30", "money-sum-pnl"]) expect(screen.getByTestId(k).textContent).toMatch(/Sum not shown: no figure for Beta Co$/);
    expect(screen.getByTestId("money-sum-cash").textContent).not.toMatch(/\$/);
  });

  it("a figure, its qualifier, its 'As of' and each caveat are separate lines at every width (a column that is not limited to the phone), never one run of text", async () => {
    render(await GroupMoney({ results: [ok(AA, okView(1000, 200, 300))], now: NOW }));
    for (const key of ["money-cash", "money-ar30", "money-pnl"]) {
      const lines = within(screen.getByTestId(key)).getByTestId("money-lines");
      expect(lines.parentElement?.tagName, key).toBe("TD");
      expect(lines.className.split(/\s+/), key).toEqual(expect.arrayContaining(["flex", "flex-col"]));
      expect(lines.children.length, key).toBeGreaterThanOrEqual(3); // the phone label, the figure, and at least one line under it
    }
  });

  it("only one company with finance (today's case): one row, no empty column, nothing for the other", async () => {
    render(await GroupMoney({ results: [st(AA, "hidden"), ok(BB, okView(5000, 410, 730))], now: NOW }));
    expect(screen.getAllByTestId("money-row")).toHaveLength(1);
    expect(screen.queryByText("Alpha Co")).toBeNull();
    expect(screen.getByTestId("money-caption")).toBeTruthy();
  });

  it("no company with finance, or no finance view: the section is not drawn and no text says finance exists", async () => {
    for (const results of [[st(AA, "hidden"), st(BB, "hidden")], [st(AA, "no_access"), st(BB, "no_access")], [st(AA, "unavailable"), st(BB, "hidden")], []]) {
      const { container } = render(await GroupMoney({ results, now: NOW }));
      expect(container.innerHTML).toBe("");
    }
  });

  it("a company with Finance but no QuickBooks shows its own state (a link to its Settings for an admin), not a zero", async () => {
    const none = { state: "not_connected", lastSyncAt: null } as unknown as FinanceRead["finance"];
    render(await GroupMoney({ results: [ok(AA, none, true), ok(BB, none, false)], now: NOW }));
    const rows = screen.getAllByTestId("money-row");
    const a = within(rows[0] as HTMLElement).getByTestId("money-cash");
    expect(a.textContent).toBe("Cash (book balance)Connect QuickBooks in Settings"); // the phone label, then the company's own state
    expect(within(a).getByRole("link").getAttribute("href")).toBe("/AA/settings");
    expect(within(within(rows[1] as HTMLElement).getByTestId("money-cash")).queryByRole("link")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$0\.00/);
  });

  it("an outage for a holder of the view is that company's own message in its own row; the other company's figures show", async () => {
    render(await GroupMoney({ results: [ok(AA, { state: "unavailable" }), ok(BB, okView(5000, 410, 730))], now: NOW }));
    const rows = screen.getAllByTestId("money-row");
    expect(within(rows[0] as HTMLElement).getByTestId("money-cash").textContent).toContain("Could not load QuickBooks figures. Reload in a minute.");
    expect(within(rows[1] as HTMLElement).getByTestId("money-cash").textContent).toContain("$5,000.00");
  });

  it("figures are text: a company name with markup is not interpreted", async () => {
    render(await GroupMoney({ results: [ok({ laneId: "AA", laneName: "<i>Alpha</i>" }, okView(1, 2, 3))], now: NOW }));
    expect(document.querySelector("i")).toBeNull();
  });
});
