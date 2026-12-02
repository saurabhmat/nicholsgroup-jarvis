// @vitest-environment jsdom
// T-244: the Finance page view. Synthetic figures only (rule 10).
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { FinancePeriod } from "@/lib/finance-page";
import { FinanceView } from "./finance-page";
import { NOW, data } from "./finance-page.fixtures";

afterEach(cleanup);

const draw = (d = data(), period: FinancePeriod = "mtd", now = NOW) => render(<FinanceView laneId="PKG" laneName="Pub K Group" period={period} data={d} now={now} />);
const card = (name: string) => screen.getByRole("heading", { name }).closest("[data-slot='kpi-card']") as HTMLElement;

describe("Finance page, live figures", () => {
  it("the four cards come from the same SQL figures as Home", () => {
    draw();
    expect(card("Cash").textContent).toContain("$2,001.00");
    expect(card("Cash").textContent).toMatch(/book balance/i);
    expect(card("Cash").textContent).toContain("Excludes 1 unmapped account");
    expect(card("Accounts receivable").textContent).toContain("$750.00");
    // T-336 b: whose invoices the figure is; the old sentence moved to the receivables aging total row
    expect(card("Accounts receivable").textContent).toContain("Pub K Group invoices only");
    expect(card("Accounts receivable").textContent).not.toContain("equals the receivables aging total");
    expect(screen.getByTestId("finance-aging").textContent).toContain("All open invoices; equals the receivables aging total");
    expect(card("Accounts receivable").textContent).toContain("Excludes 2 invoices with no company");
    expect(card("Bills due in 14 days").textContent).toContain("$410.50");
    expect(card("Bills due in 14 days").textContent).toContain("2 bills");
    expect(card("Net income").textContent).toContain("$600.00");
    expect(card("Net income").textContent).toContain("Income incl. other income $1,000.00 · Expenses incl. cost of goods sold and other expenses $400.00");
    expect(card("Net income").textContent).not.toContain("Payroll accounts are not included");
    expect(card("Net income").textContent).toContain("Month to date");
    expect(card("Net income").textContent).toContain("Nov 1, 2026 – Nov 14, 2026");
  });

  it("T-335: payroll rows removed from the report: the figure is 'Net income before payroll' with its line, never 'Net income'", () => {
    draw(data({ pnl: { pnl_partial: true } }));
    const c = card("Net income before payroll");
    expect(c.textContent).toContain("$600.00");
    expect(c.textContent).toContain("Payroll accounts are not included.");
    expect(screen.queryByRole("heading", { name: "Net income" })).toBeNull();
    expect(document.body.textContent).not.toContain("Excludes payroll accounts");
  });

  it("the period toggle is links with ?period; the selected one is current; the default has no query", () => {
    draw(data({}, "ytd"), "ytd");
    const nav = screen.getByTestId("finance-period");
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/PKG/finance?period=week", "/PKG/finance", "/PKG/finance?period=last_month", "/PKG/finance?period=ytd"]);
    expect(links.map((l) => l.getAttribute("aria-current"))).toEqual([null, null, null, "page"]);
    expect(card("Net income").textContent).toContain("Year to date");
  });

  it("T-300, T-302: the tab row links Overview (current), Cash, Receivables and Invoices & payments; the period switcher stays on the Overview", () => {
    draw();
    const links = within(screen.getByTestId("finance-tabs")).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href"), l.getAttribute("aria-current")])).toEqual([
      ["Overview", "/PKG/finance", "page"], ["Cash", "/PKG/finance/cash", null], ["Receivables", "/PKG/finance/receivables", null], ["Invoices & payments", "/PKG/finance/weekly", null],
    ]);
    expect(screen.getByTestId("finance-period")).toBeTruthy();
  });

  it("a week period names the week", () => {
    draw(data({ pnl: { period: "week", window_start: "2026-11-14", window_end: "2026-11-14" } }, "week"), "week");
    expect(card("Net income").textContent).toContain("This week (Sat–Fri)");
    expect(card("Net income").textContent).toContain("Nov 14, 2026");
  });

  it("a P&L that is not synced yet says so; no number", () => {
    draw(data({ pnl: { pnl_reason: "report_not_cached", pnl_net: null, pnl_income: null, pnl_expenses: null, pnl_start: null, pnl_end: null } }));
    const c = card("Net income");
    expect(c.textContent).toContain("The Accrual basis report is fetched nightly; it has not been read yet.");
    expect(c.textContent).not.toMatch(/\$\d/);
  });

  it("receivables aging: five buckets and a total that is the SQL total", () => {
    draw();
    const sec = screen.getByTestId("finance-aging");
    expect([...sec.querySelectorAll("[data-bucket]")].map((e) => e.getAttribute("data-bucket"))).toEqual(["current", "1_30", "31_60", "61_90", "90_plus"]);
    expect(within(sec).getByTestId("finance-aging-total").textContent).toBe("$750.00");
  });

  it("cash by account: each own account with its book balance, a shared flag and the balance's own time (not the connection's last sync); unmapped counted, not listed", () => {
    draw();
    const rows = screen.getAllByTestId("finance-cash-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Operating");
    expect(rows[0]?.textContent).toContain("$1,500.50");
    expect(rows[0]?.textContent).toContain("Book balance as of Nov 14, 6:50 AM ET");
    expect(screen.getByRole("region", { name: "Cash by account" }).textContent).not.toContain("Last sync");
    expect(rows[0]?.textContent).not.toContain("Shared account");
    expect(rows[1]?.textContent).toContain("Shared account");
    expect(screen.getByRole("region", { name: "Cash by account" }).textContent).toContain("1 bank account not mapped to a company");
    expect(screen.getByRole("region", { name: "Cash by account" }).textContent).toMatch(/Book balance/i);
  });

  it("T-337: the bank-feed note sits under Cash by account, plain text", () => {
    draw();
    expect(screen.getByTestId("finance-bank-feed-note").textContent).toBe("QuickBooks book balance. QuickBooks' own total bank balance counts bank-feed balances and can differ.");
  });

  it("T-330, T-332: a balance read before the connection's last sync shows its OWN read time under the account, never the fresh sync or processing time", () => {
    draw(data({ finance: { as_of: "2026-11-14T11:58:00Z", cash_as_of: "2026-11-14T11:58:00Z", data_read_at: "2026-11-10T22:00:00Z", last_read_at: "2026-11-10T22:00:00Z", last_sync_at: "2026-11-14T11:55:00Z" } }));
    const row = screen.getAllByTestId("finance-cash-row")[0];
    expect(row?.textContent).toContain("Book balance as of Nov 10, 5:00 PM ET");
    expect(row?.textContent).not.toContain("Nov 14");
  });

  it("controls: what exists, with an honest line for what is missing", () => {
    draw();
    const list = screen.getByTestId("finance-controls");
    expect(list.querySelector("[data-control='quickbooks_connection']")?.textContent).toContain("Connected");
    expect(list.querySelector("[data-control='unmapped_bank_accounts']")?.getAttribute("data-status")).toBe("warn");
    expect(list.querySelector("[data-control='shared_bank_account']")?.textContent).toContain("Reserve");
    expect(screen.getByTestId("finance-controls-missing").textContent).toMatch(/Reconciliation, bank feed health/);
  });

  it("T-331: Controls names the accounts counted as cash and keeps the unmapped count row", () => {
    draw();
    const list = screen.getByTestId("finance-controls");
    const row = list.querySelector("[data-control='cash_accounts_counted']");
    expect(row?.textContent).toBe("Cash accounts countedOperating, Reserve");
    expect(row?.getAttribute("data-status")).toBe("ok");
    expect(list.querySelector("[data-control='unmapped_bank_accounts']")?.textContent).toContain("1 account");
  });

  it("reports: cached reports (type, range, cache time) and the missing weekly and month-end reports", () => {
    draw();
    const rows = screen.getAllByTestId("finance-report-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Profit and loss");
    expect(rows[0]?.textContent).toContain("Cached Nov 14, 6:00 AM ET");
    expect(screen.getByTestId("finance-reports-missing").textContent).toMatch(/weekly cash report/);
  });

  it("subscriptions keep the current empty message", () => {
    draw();
    expect(screen.getByRole("region", { name: "Subscriptions" }).textContent).toContain("No subscription data yet");
  });
});

describe("T-330: figures that are behind the QuickBooks read say so", () => {
  const SENTENCE = "QuickBooks was last read Nov 14, 6:55 AM ET. These figures were last updated Nov 13, 6:00 AM ET. Newer changes are not shown yet.";
  const FLAG = "Not updated since Nov 13, 6:00 AM ET";
  // The T-330 texts and rule: the read times are missing (the SQL before part 46, or no run since part 46), so the old rule and the old texts apply.
  const NO_READ = { data_read_at: null, last_read_at: null };
  const behind = () => ({
    finance: { as_of: "2026-11-13T11:00:00Z", last_sync_at: "2026-11-14T11:55:00Z", cash_as_of: "2026-11-13T11:00:00Z", ...NO_READ },
    detail: { as_of: "2026-11-13T11:00:00Z", ...NO_READ },
    overview: { as_of: "2026-11-13T11:00:00Z", last_sync_at: "2026-11-14T11:55:00Z", last_normalized_at: "2026-11-13T11:00:00Z", ...NO_READ },
  });
  const count = (text: string, part: string) => text.split(part).length - 1;

  it("the full sentence appears ONCE, under the header (role status); Cash, AR and Bills carry only the short flag; the P&L card nothing", () => {
    draw(data(behind()));
    const line = screen.getByTestId("finance-behind");
    expect(line.textContent).toBe(SENTENCE);
    expect(line.getAttribute("role")).toBe("status");
    // Above the cards, below the tabs.
    expect(screen.getByTestId("finance-tabs").compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(card("Cash")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const name of ["Cash", "Accounts receivable", "Bills due in 14 days"]) {
      expect(card(name).textContent).toContain(FLAG);
      expect(card(name).textContent).not.toContain("QuickBooks was last read");
    }
    expect(card("Net income").textContent).not.toContain("Not updated since");
    expect(screen.getByRole("region", { name: "Receivables aging" }).textContent).not.toContain("QuickBooks was last read");
    expect(screen.getByRole("region", { name: "Cash by account" }).textContent).not.toContain("QuickBooks was last read");
    // Once on the page besides the Controls row (which starts with "Behind:").
    const body = document.body.textContent ?? "";
    expect(count(body, "Newer changes are not shown yet.")).toBe(2);
  });

  it("Controls: 'Last data processing' is red, starts with 'Behind:' and carries the sentence", () => {
    draw(data(behind()));
    const row = screen.getByTestId("finance-controls").querySelector("[data-control='last_processed']");
    expect(row?.getAttribute("data-status")).toBe("warn");
    expect(row?.textContent).toContain(`Behind: ${SENTENCE}`);
    expect(row?.querySelector("span.text-danger")).not.toBeNull();
  });

  it("not behind (processing within 6 hours of the read, or newer): no line, no flag, and the Controls row is green with its time", () => {
    draw(data({ finance: { as_of: "2026-11-14T06:00:00Z", last_sync_at: "2026-11-14T11:55:00Z", ...NO_READ }, detail: { as_of: "2026-11-14T06:00:00Z", ...NO_READ }, overview: { as_of: "2026-11-14T06:00:00Z", last_normalized_at: "2026-11-14T06:00:00Z", ...NO_READ } }));
    expect(document.body.textContent).not.toContain("QuickBooks was last read");
    expect(document.body.textContent).not.toContain("Not updated since");
    expect(screen.getByTestId("finance-controls").querySelector("[data-control='last_processed']")?.getAttribute("data-status")).toBe("ok");
  });

  it("a missing processing time or a missing sync time: no line, no flag, no crash", () => {
    draw(data({ finance: { as_of: null }, detail: { as_of: null }, overview: { as_of: null, last_normalized_at: null } }));
    expect(screen.queryByTestId("finance-behind")).toBeNull();
    expect(document.body.textContent).not.toContain("Not updated since");
    cleanup();
    draw(data({ finance: { last_sync_at: null }, overview: { last_sync_at: null } }));
    expect(screen.queryByTestId("finance-behind")).toBeNull();
    expect(document.body.textContent).not.toContain("Not updated since");
    expect(document.body.textContent).not.toContain("Last read");
  });

  it("processing never succeeded while invoices exist: the cards say nothing (the view's time falls back to the sync), Controls says 'Not processed yet' (pinned, today's behaviour)", () => {
    draw(data({ finance: { as_of: "2026-11-14T11:55:00Z", ...NO_READ }, overview: { last_normalized_at: null, ...NO_READ } }));
    expect(screen.queryByTestId("finance-behind")).toBeNull();
    expect(card("Accounts receivable").textContent).not.toContain("Not updated since");
    expect(screen.getByTestId("finance-controls").querySelector("[data-control='last_processed']")?.textContent).toContain("Not processed yet");
  });

  it("T-330 fix 3: QuickBooks not read for over 12 hours: one line 'Figures may be out of date' (it wins over 'behind'), cards say 'Last read', the sync row is red", () => {
    const late = new Date("2026-11-15T01:00:00Z"); // 13 h after the 11:55Z (6:55 ET) read
    draw(data(behind()), "mtd", late);
    expect(screen.getByTestId("finance-behind").textContent).toBe("QuickBooks was last read Nov 14, 6:55 AM ET. Figures may be out of date.");
    expect(screen.getAllByTestId("finance-behind")).toHaveLength(1);
    for (const name of ["Cash", "Accounts receivable", "Bills due in 14 days"]) expect(card(name).textContent).toContain("Last read Nov 14, 6:55 AM ET");
    expect(card("Cash").textContent).not.toContain("Not updated since");
    const sync = screen.getByTestId("finance-controls").querySelector("[data-control='last_sync']");
    expect(sync?.getAttribute("data-status")).toBe("warn");
    expect(sync?.textContent).toContain("Behind: ");
  });

  it("fix 3: when the connection note already says the figures may be out of date, there is ONE notice with the read time added", () => {
    const late = new Date("2026-11-15T01:00:00Z");
    draw(data({ ...behind(), finance: { ...behind().finance, connection_status: "reconnect_required" } }), "mtd", late);
    expect(screen.queryByTestId("finance-behind")).toBeNull();
    expect(screen.getByTestId("finance-connection-note").textContent).toBe("QuickBooks needs reconnecting. These figures may be out of date. QuickBooks was last read Nov 14, 6:55 AM ET.");
  });
});

describe("Finance page, non-ok states", () => {
  const states = {
    not_connected: "Connect QuickBooks in Settings",
    mapping_missing: "entity mapping is missing",
    no_data: "No QuickBooks data yet",
  } as const;
  for (const [state, wording] of Object.entries(states)) {
    it(`${state}: every card and section says so, with no figure`, () => {
      const blank = { as_of: null, last_sync_at: null };
      draw(data({ finance: { state, ...blank }, detail: { state }, pnl: { state }, overview: { state } }));
      expect(card("Cash").textContent).toContain(wording);
      expect(card("Net income").textContent).toContain(wording);
      expect(screen.getByRole("region", { name: "Controls" }).textContent).toContain(wording);
      expect(screen.getByRole("region", { name: "Reports" }).textContent).toContain(wording);
      expect(document.body.textContent).not.toMatch(/\$\d/);
    });
  }

  it("no_access: no figures, no toggle, a plain message", () => {
    draw({ finance: { state: "no_access" }, detail: { state: "no_access" }, pnl: { state: "no_access" }, overview: { state: "no_access" } });
    expect(screen.getByText("No access to finance figures")).toBeTruthy();
    expect(screen.queryByTestId("finance-period")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$\d/);
  });

  it("an outage is one honest line per card; no invented figure", () => {
    draw({ finance: { state: "unavailable" }, detail: { state: "unavailable" }, pnl: { state: "unavailable" }, overview: { state: "unavailable" } });
    expect(card("Cash").textContent).toContain("Could not load");
    expect(document.body.textContent).not.toMatch(/\$\d/);
  });

  it("the cash reasons use Home's words", () => {
    draw(data({ finance: { cash_reason: "bank_mapping_missing", cash_total: null, cash_accounts: [] } }));
    expect(card("Cash").textContent).toContain("Bank accounts are not mapped to this company yet");
    expect(screen.getByRole("region", { name: "Cash by account" }).textContent).toContain("Bank accounts are not mapped to this company yet");
  });

  it("controls: a missing bank mapping shows 'Mapping missing' as a warning", () => {
    draw(data({ finance: { cash_reason: "bank_mapping_missing", cash_total: null, cash_accounts: [], cash_unmapped: 0 } }));
    const row = screen.getByTestId("finance-controls").querySelector("[data-control='unmapped_bank_accounts']");
    expect(row?.getAttribute("data-status")).toBe("warn");
    expect(row?.textContent).toContain("Mapping missing");
  });

  it("a reconnect-required connection is noted", () => {
    draw(data({ finance: { connection_status: "reconnect_required" } }));
    expect(screen.getByTestId("finance-connection-note").textContent).toMatch(/needs reconnecting/);
  });
});

// ---------------------------------------------------------------------------------------------------------- T-332

describe("T-332 U-10: every processed figure draws the SQL read time", () => {
  const NO_READ = { data_read_at: null, last_read_at: null };
  const asOfOf = (name: string) => [...card(name).querySelectorAll("p")].map((p) => p.textContent);
  it("Cash, AR and Bills cards say 'As of {read time}' (06:50 AM), not the processing time (7:00 AM) or the sync time", () => {
    draw();
    for (const name of ["Cash", "Accounts receivable", "Bills due in 14 days"]) {
      expect(asOfOf(name)).toContain("As of Nov 14, 6:50 AM ET");
      expect(card(name).textContent).not.toContain("7:00 AM");
      expect(card(name).textContent).not.toContain("6:55 AM");
    }
  });
  it("each card reads its OWN view's time: Cash from Home finance, AR from the overview, Bills from the detail", () => {
    draw(data({ finance: { data_read_at: "2026-11-14T10:00:00Z", last_read_at: "2026-11-14T10:00:00Z" }, overview: { data_read_at: "2026-11-14T11:00:00Z", last_read_at: "2026-11-14T11:00:00Z" }, detail: { data_read_at: "2026-11-14T12:00:00Z", last_read_at: "2026-11-14T12:00:00Z" } }));
    expect(asOfOf("Cash")).toContain("As of Nov 14, 5:00 AM ET");
    expect(asOfOf("Accounts receivable")).toContain("As of Nov 14, 6:00 AM ET");
    expect(asOfOf("Bills due in 14 days")).toContain("As of Nov 14, 7:00 AM ET");
  });
  it("without a read time every processed figure says 'Read time not recorded yet', never another time; the P&L card keeps the report's time", () => {
    draw(data({ finance: NO_READ, overview: NO_READ, detail: NO_READ }));
    for (const name of ["Cash", "Accounts receivable", "Bills due in 14 days"]) {
      expect(asOfOf(name)).toContain("Read time not recorded yet");
      expect(card(name).textContent).not.toMatch(/As of/);
    }
    expect(asOfOf("Net income")).toContain("As of Nov 14, 6:00 AM ET");
    const rows = screen.getAllByTestId("finance-cash-row");
    expect(rows[0]?.textContent).toContain("Book balance: read time not recorded yet");
    expect(rows[0]?.textContent).not.toContain("Nov 14");
  });
  it("Cash by account: the same read time under every account", () => {
    draw();
    const rows = screen.getAllByTestId("finance-cash-row");
    expect(rows.map((r) => r.textContent?.includes("Book balance as of Nov 14, 6:50 AM ET"))).toEqual([true, true]);
  });
  it("the receivables aging section draws no time of its own (unchanged)", () => {
    draw();
    expect(screen.getByRole("region", { name: "Receivables aging" }).textContent).not.toMatch(/As of|read time/i);
  });
});

describe("T-332 U-11: the P&L card's read line is unchanged", () => {
  const pnlLines = () => [...card("Net income").querySelectorAll("p")].map((p) => p.textContent);
  it("'As of {report}' for the period views, 'Read {report}' for last month, whatever the read time", () => {
    draw(data({ finance: { data_read_at: null } }));
    expect(pnlLines()).toContain("As of Nov 14, 6:00 AM ET");
    cleanup();
    draw(data({ pnl: { period: "last_month" }, finance: { data_read_at: "2026-11-01T00:00:00Z" } }, "last_month"), "last_month");
    expect(pnlLines()).toContain("Read Nov 14, 6:00 AM ET");
  });
});

describe("T-332: behind, with read times", () => {
  const SENTENCE = "QuickBooks was last read Nov 14, 6:55 AM ET. These figures are as of Nov 13, 6:00 AM ET. Newer changes are not shown yet.";
  const FLAG = "Newer QuickBooks data is not shown yet";
  const behindRead = () => ({
    finance: { as_of: "2026-11-14T11:58:00Z", last_sync_at: "2026-11-14T11:55:00Z", data_read_at: "2026-11-13T11:00:00Z", last_read_at: "2026-11-14T11:55:00Z" },
    detail: { as_of: "2026-11-14T11:58:00Z", data_read_at: "2026-11-13T11:00:00Z", last_read_at: "2026-11-14T11:55:00Z" },
    overview: { as_of: "2026-11-14T11:58:00Z", last_sync_at: "2026-11-14T11:55:00Z", last_normalized_at: "2026-11-14T11:58:00Z", data_read_at: "2026-11-13T11:00:00Z", last_read_at: "2026-11-14T11:55:00Z" },
  });
  it("the new sentence once under the header, the new flag on Cash, AR and Bills (each beside its as-of line), the P&L card nothing", () => {
    draw(data(behindRead()));
    expect(screen.getByTestId("finance-behind").textContent).toBe(SENTENCE);
    for (const name of ["Cash", "Accounts receivable", "Bills due in 14 days"]) {
      expect(card(name).textContent).toContain(FLAG);
      expect(card(name).textContent).toContain("As of Nov 13, 6:00 AM ET");
    }
    expect(card("Net income").textContent).not.toContain(FLAG);
  });
  it("Controls: 'Last data processing' carries the new sentence and 'Figures are as of' shows the read time", () => {
    draw(data(behindRead()));
    const list = screen.getByTestId("finance-controls");
    expect(list.querySelector("[data-control='last_processed']")?.textContent).toContain(`Behind: ${SENTENCE}`);
    const row = list.querySelector("[data-control='figures_read']");
    expect(row?.getAttribute("data-status")).toBe("ok");
    expect(row?.textContent).toBe("Figures are as ofNov 13, 6:00 AM ET");
    const keys = [...list.querySelectorAll("[data-control]")].map((e) => e.getAttribute("data-control"));
    expect(keys.indexOf("figures_read")).toBe(keys.indexOf("last_processed") + 1);
  });
  it("a webhook-only difference (last sync 7 hours after the read, last whole read equal to it) is NOT behind", () => {
    draw(data({ finance: { last_sync_at: "2026-11-14T18:50:00Z" }, overview: { last_sync_at: "2026-11-14T18:50:00Z" } }, "mtd"), "mtd", new Date("2026-11-14T19:00:00Z"));
    expect(screen.queryByTestId("finance-behind")).toBeNull();
    expect(document.body.textContent).not.toContain(FLAG);
  });
  it("Controls without a read time: a warning with the exact words", () => {
    draw(data({ finance: { data_read_at: null, last_read_at: null } }));
    const row = screen.getByTestId("finance-controls").querySelector("[data-control='figures_read']");
    expect(row?.getAttribute("data-status")).toBe("warn");
    expect(row?.textContent).toBe("Figures are as ofNot recorded yet. The next data processing records it.");
  });
  it("the old SQL (no keys at all): the page says so, with today's rule and today's texts", () => {
    const strip = (o: Record<string, unknown>) => ({ ...o, data_read_at: undefined, last_read_at: undefined });
    draw(data({ finance: strip({ as_of: "2026-11-13T11:00:00Z", last_sync_at: "2026-11-14T11:55:00Z" }), detail: strip({}), overview: strip({ as_of: "2026-11-13T11:00:00Z", last_normalized_at: "2026-11-13T11:00:00Z" }) }));
    expect(screen.getByTestId("finance-behind").textContent).toBe("QuickBooks was last read Nov 14, 6:55 AM ET. These figures were last updated Nov 13, 6:00 AM ET. Newer changes are not shown yet.");
    expect(card("Cash").textContent).toContain("Not updated since Nov 13, 6:00 AM ET");
    expect(card("Cash").textContent).toContain("Read time not recorded yet");
  });
});

describe("T-332 review: 'not read lately' on the page follows the last whole read", () => {
  it("failed scheduled syncs and fresh webhook syncs: one page line, the card flags and Controls all print the whole read's time", () => {
    const old = { data_read_at: "2026-11-11T13:00:00Z", last_read_at: "2026-11-11T13:00:00Z" };
    draw(data({ finance: { ...old, last_sync_at: "2026-11-14T11:55:00Z" }, detail: old, overview: { ...old, last_sync_at: "2026-11-14T11:55:00Z" } }));
    expect(screen.getByTestId("finance-behind").textContent).toBe("QuickBooks was last read Nov 11, 8:00 AM ET. Figures may be out of date.");
    for (const name of ["Cash", "Accounts receivable", "Bills due in 14 days"]) expect(card(name).textContent).toContain("Last read Nov 11, 8:00 AM ET");
    const sync = screen.getByTestId("finance-controls").querySelector("[data-control='last_sync']");
    expect(sync?.getAttribute("data-status")).toBe("warn");
    expect(sync?.textContent).toContain("Behind: QuickBooks was last read Nov 11, 8:00 AM ET. Figures may be out of date.");
  });
});
