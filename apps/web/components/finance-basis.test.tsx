// @vitest-environment jsdom
// T-331 (item 2), T-333, T-334, T-336 (b): the Finance page's basis toggle, labels, last month, A/R line and left-out accounts. Synthetic data only (rule 10).
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { FinanceBasis, FinancePeriod } from "@/lib/finance-page";
import { FinanceView, type FinanceData } from "./finance-page";
import { NOW, data } from "./finance-page.fixtures";

afterEach(cleanup);

const draw = (d: FinanceData, opts: { period?: FinancePeriod; basis?: FinanceBasis | null; name?: string } = {}) =>
  render(<FinanceView laneId="PKG" laneName={opts.name ?? "Alpha Co"} period={opts.period ?? "mtd"} basis={opts.basis ?? null} data={d} now={NOW} />);
const card = (name: string) => screen.getByRole("heading", { name }).closest("[data-slot='kpi-card']") as HTMLElement;
const hrefs = (testId: string) => within(screen.getByTestId(testId)).getAllByRole("link").map((l) => l.getAttribute("href"));
const current = (testId: string) => within(screen.getByTestId(testId)).getAllByRole("link").map((l) => l.getAttribute("aria-current"));
const cashRow = { basis: "cash", default_basis: "accrual", pnl_basis_requested: "cash", pnl_method: "cash", pnl_income: 900, pnl_expenses: 350, pnl_net: 550 };

describe("the basis toggle (spec 16.2): server-rendered links", () => {
  it("default basis: 'Accrual (default)' and 'Cash'; the default has no key, the other carries basis=cash; the default is the current one", () => {
    draw(data());
    expect(within(screen.getByTestId("finance-basis")).getAllByRole("link").map((l) => l.textContent)).toEqual(["Accrual (default)", "Cash"]);
    expect(hrefs("finance-basis")).toEqual(["/PKG/finance", "/PKG/finance?basis=cash"]);
    expect(current("finance-basis")).toEqual(["page", null]);
    expect(screen.getByTestId("finance-basis").getAttribute("aria-label")).toBe("Accounting basis");
  });

  it("cash chosen: the cash link is current; period links keep basis=cash; basis links keep the period", () => {
    draw(data({ pnl: { ...cashRow, period: "ytd" } }, "ytd"), { period: "ytd", basis: "cash" });
    expect(current("finance-basis")).toEqual([null, "page"]);
    expect(hrefs("finance-basis")).toEqual(["/PKG/finance?period=ytd", "/PKG/finance?period=ytd&basis=cash"]);
    expect(hrefs("finance-period")).toEqual(["/PKG/finance?period=week&basis=cash", "/PKG/finance?basis=cash", "/PKG/finance?period=last_month&basis=cash", "/PKG/finance?period=ytd&basis=cash"]);
  });

  it("when the company's default is cash, the cash link has no key and the accrual link carries basis=accrual", () => {
    draw(data({ pnl: { basis: "cash", default_basis: "cash", pnl_basis_requested: "cash", pnl_method: "cash" } }));
    expect(within(screen.getByTestId("finance-basis")).getAllByRole("link").map((l) => l.textContent)).toEqual(["Accrual", "Cash (default)"]);
    expect(hrefs("finance-basis")).toEqual(["/PKG/finance?basis=accrual", "/PKG/finance"]);
    expect(hrefs("finance-period")).toEqual(["/PKG/finance?period=week", "/PKG/finance", "/PKG/finance?period=last_month", "/PKG/finance?period=ytd"]);
  });

  it("an unknown value changes nothing and is never echoed: the page is drawn for the default and no link carries the raw text", () => {
    // The view receives what parseBasis returned for the address: null. The raw text never reaches the page.
    draw(data(), { basis: null });
    const all = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "").join(" ");
    expect(all).not.toMatch(/basis=(?!cash\b|accrual\b)/);
    expect(current("finance-basis")).toEqual(["page", null]);
    expect(card("Net income").textContent).toContain("Accrual basis, as stated by QuickBooks");
  });

  it("the card's basis is the one SQL returns from the report header, and the other basis's figures differ", () => {
    draw(data());
    expect(card("Net income").textContent).toContain("Accrual basis, as stated by QuickBooks");
    expect(card("Net income").textContent).toContain("$600.00");
    cleanup();
    draw(data({ pnl: cashRow }), { basis: "cash" });
    expect(card("Net income").textContent).toContain("Cash basis, as stated by QuickBooks");
    expect(card("Net income").textContent).toContain("$550.00");
    expect(card("Net income").textContent).not.toContain("Accrual basis");
  });

  it("a header that states no basis: the card says so and names what was asked for (never the configuration)", () => {
    draw(data({ pnl: { ...cashRow, pnl_method: null } }), { basis: "cash" });
    expect(card("Net income").textContent).toContain("Basis not stated by QuickBooks; Cash was asked for");
    expect(card("Net income").textContent).not.toContain("as stated by QuickBooks");
  });

  it("the chosen basis is not cached yet: its own sentence, no figure; the toggle still shows it as the one in force", () => {
    draw(data({ pnl: { basis: "cash", default_basis: "accrual", pnl_basis_requested: null, pnl_method: null, pnl_reason: "report_not_cached", pnl_net: null, pnl_income: null, pnl_expenses: null, pnl_start: null, pnl_end: null } }), { basis: "cash" });
    const c = card("Net income");
    expect(c.textContent).toContain("The Cash basis report is fetched nightly; it has not been read yet.");
    expect(c.textContent).not.toMatch(/\$\d/);
    expect(current("finance-basis")).toEqual([null, "page"]);
  });

  it("the P&L failed to load: the toggle still works from what the address asked for (valid word only) and no figure is drawn", () => {
    draw({ ...data(), pnl: { state: "unavailable" } }, { basis: "cash" });
    expect(current("finance-basis")).toEqual([null, "page"]);
    // the default is unknown while the P&L is down, so both links carry their word
    expect(hrefs("finance-basis")).toEqual(["/PKG/finance?basis=accrual", "/PKG/finance?basis=cash"]);
    expect(card("Net income").textContent).toContain("Could not load");
  });

  it("without the older SQL's new columns (no basis fields) the page still draws and the card says the header basis only", () => {
    const d = data({ pnl: { basis: undefined, default_basis: undefined, pnl_basis_requested: undefined } });
    draw(d);
    expect(card("Net income").textContent).toContain("$600.00");
    expect(hrefs("finance-basis")).toEqual(["/PKG/finance?basis=accrual", "/PKG/finance?basis=cash"]);
  });
});

describe("last month (spec 16.3)", () => {
  const closed = { period: "last_month", window_start: "2026-10-01", window_end: "2026-10-31", pnl_start: "2026-10-01", pnl_end: "2026-10-31", pnl_as_of: "2026-11-10T07:04:00Z" };
  it("shows the closed month with its window and the time the report was read", () => {
    draw(data({ pnl: closed }, "last_month"), { period: "last_month" });
    const c = card("Net income");
    expect(c.textContent).toContain("Last month");
    expect(c.textContent).toContain("Oct 1, 2026 – Oct 31, 2026");
    expect(c.textContent).toContain("Report covers Oct 1, 2026 – Oct 31, 2026");
    expect(c.textContent).toContain("Read Nov 10, 2:04 AM ET");
    expect(current("finance-period")).toEqual([null, null, "page", null]);
  });
  it("the other periods keep 'As of'", () => {
    draw(data());
    expect(card("Net income").textContent).toContain("As of Nov 14, 6:00 AM ET");
    expect(card("Net income").textContent).not.toContain("Read Nov");
  });
});

describe("the receivables line (T-336 b)", () => {
  it("'{Company} invoices only' from the lane name, then the QuickBooks balance and difference, then the as-of line", () => {
    draw(data(), { name: "Alpha Co" });
    const lines = [...card("Accounts receivable").querySelectorAll("p")].map((p) => p.textContent);
    expect(lines.slice(1, 4)).toEqual(["Alpha Co invoices only", "QuickBooks A/R account balance $800.00 · Difference $50.00 · as of Nov 14, 6:58 AM ET", "As of Nov 14, 7:00 AM ET"]);
    cleanup();
    draw(data(), { name: "Beta Co" });
    expect(card("Accounts receivable").textContent).toContain("Beta Co invoices only");
    expect(card("Accounts receivable").textContent).not.toContain("Alpha Co");
  });
  it("withheld exactly when SQL says so: the reason text, and neither figure", () => {
    draw(data({ overview: { ar_account_reason: "withheld" } }));
    const t = card("Accounts receivable").textContent ?? "";
    expect(t).toContain("QuickBooks A/R account balance: withheld because some invoices are not stored for privacy reasons");
    expect(t).not.toContain("$800.00");
    expect(t).not.toContain("Difference");
    expect(t).toContain("$750.00");
  });
  it("not verified yet: the reason text, and no figure even when SQL sent one", () => {
    draw(data({ overview: { ar_account_reason: "not_verified_yet" } }));
    const t = card("Accounts receivable").textContent ?? "";
    expect(t).toContain("QuickBooks A/R account balance: not available yet");
    expect(t).not.toContain("$800.00");
    expect(t).not.toContain("Difference");
    expect(t).not.toContain("as of Nov 14, 6:58");
  });
  it("several companies in the file: not comparable", () => {
    draw(data({ overview: { ar_account_reason: "not_one_company", ar_account_balance: null, ar_account_difference: null } }));
    expect(card("Accounts receivable").textContent).toContain("not comparable: the company file has several companies");
  });
  it("the older SQL (no columns): only the 'invoices only' line, no QuickBooks line", () => {
    draw(data({ overview: { ar_account_balance: undefined, ar_account_difference: undefined, ar_account_as_of: undefined, ar_account_reason: undefined } }));
    expect(card("Accounts receivable").textContent).toContain("Alpha Co invoices only");
    expect(card("Accounts receivable").textContent).not.toContain("QuickBooks A/R account balance");
  });
  it("the receivables aging total row says what the total is", () => {
    draw(data());
    expect(screen.getByTestId("finance-aging").textContent).toContain("All open invoices; equals the receivables aging total");
  });
});

describe("accounts left out of cash on purpose (T-331 item 2)", () => {
  const left = { cash_left_out: 2, cash_left_out_names: ["AA Clearing", "BB Processor"], cash_unmapped: 1, cash_unmapped_names: ["Spare Savings"] };
  it("Cash by account: two lines, with the names", () => {
    draw(data({ finance: left }));
    expect(screen.getByTestId("finance-left-out").textContent).toBe("2 bank accounts left out on purpose: AA Clearing, BB Processor.");
    expect(screen.getByTestId("finance-unmapped").textContent).toBe("1 bank account not mapped to a company: Spare Savings. It is not listed or counted in cash.");
  });
  it("past the cap: 'and k more'", () => {
    const names = Array.from({ length: 20 }, (_v, i) => `Acct ${String(i + 1)}`);
    draw(data({ finance: { cash_left_out: 23, cash_left_out_names: names, cash_unmapped: 0, cash_unmapped_names: [] } }));
    expect(screen.getByTestId("finance-left-out").textContent).toMatch(/^23 bank accounts left out on purpose: Acct 1, .*Acct 20 and 3 more\.$/);
  });
  it("none left out: no line; unmapped only: the old meaning, now with names", () => {
    draw(data({ finance: { cash_left_out: 0, cash_left_out_names: [], cash_unmapped: 2, cash_unmapped_names: ["AA", "BB"] } }));
    expect(screen.queryByTestId("finance-left-out")).toBeNull();
    expect(screen.getByTestId("finance-unmapped").textContent).toBe("2 bank accounts not mapped to a company: AA, BB. They are not listed or counted in cash.");
  });
  it("the cash card no longer counts a left-out account: its flag follows cash_unmapped only", () => {
    draw(data({ finance: { cash_left_out: 2, cash_left_out_names: ["AA Clearing", "BB Processor"], cash_unmapped: 0, cash_unmapped_names: [] } }));
    expect(card("Cash").textContent).not.toContain("unmapped");
    expect(card("Cash").textContent).not.toContain("left out");
  });
  it("Controls: the unmapped row names its accounts; a new row lists the left-out ones", () => {
    draw(data({ finance: left }));
    const controls = screen.getByTestId("finance-controls");
    expect(controls.querySelector("[data-control='unmapped_bank_accounts']")?.textContent).toContain("1 account: Spare Savings");
    const row = controls.querySelector("[data-control='left_out_bank_accounts']");
    expect(row?.textContent).toContain("Left out of cash on purpose");
    expect(row?.textContent).toContain("AA Clearing, BB Processor");
    expect(row?.getAttribute("data-status")).toBe("ok");
  });
  it("account names from QuickBooks are rendered as text, never as markup", () => {
    draw(data({ finance: { cash_left_out: 1, cash_left_out_names: ["<img src=x onerror=alert(1)>"], cash_unmapped: 0, cash_unmapped_names: [] } }));
    expect(screen.getByTestId("finance-left-out").querySelector("img")).toBeNull();
    expect(screen.getByTestId("finance-left-out").textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("Home and the group pages show the default basis only", () => {
  it("the company Finance page's cards for the group (no toggle there) use the same card; the toggle is only on the company page", () => {
    draw(data());
    expect(screen.getAllByTestId("finance-basis")).toHaveLength(1);
  });
});
