// @vitest-environment jsdom
// T-310 (spec 9.7, 16 tests 14, 15): "Money by company". One row per company that answered, each company's own figures from its own SQL; the caption; NO total anywhere; "book balance"; a company
// with no finance shows its own state; a role without the finance view leaves no trace. Synthetic data only.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { FinanceRead, LaneResult } from "@/lib/group-home";
import type { HomeFinanceView } from "@/lib/home-finance";
import { GroupMoney, MONEY_CAPTION } from "./group-home-money";

afterEach(cleanup);
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const okView = (cash: number, ar: number, net: number): Exclude<HomeFinanceView, { state: "no_access" }> =>
  ({ state: "ok", asOf: "2026-11-12T11:00:00Z", lastSyncAt: "2026-11-12T11:00:00Z", connectionStatus: "active", cash: { total: cash, asOf: "2026-11-12T11:00:00Z", reason: null, unmapped: 1, accounts: [] }, ar: { over30: ar, reason: null, unmapped: 0 }, pnl: { start: "2026-11-01", income: net + 10, expenses: 10, net, partial: true, asOf: "2026-11-12T11:00:00Z", reason: null } }) as unknown as Exclude<HomeFinanceView, { state: "no_access" }>;
const ok = (c: { laneId: string; laneName: string }, finance: FinanceRead["finance"], isAdmin = true): Promise<LaneResult<FinanceRead>> => Promise.resolve({ ...c, state: "ok", value: { finance, isAdmin } });
const st = (c: { laneId: string; laneName: string }, state: "unavailable" | "hidden" | "no_access"): Promise<LaneResult<FinanceRead>> => Promise.resolve({ ...c, state });

describe("GroupMoney", () => {
  it("side by side: each company's own three figures, Cash labelled book balance, as-of and caveats kept, the company name links to its own Finance, the caption, and NO total", async () => {
    render(await GroupMoney({ results: [ok(AA, okView(1000, 200, 300)), ok(BB, okView(5000, 410, 730))] }));
    const rows = screen.getAllByTestId("money-row");
    expect(rows).toHaveLength(2);
    const a = within(rows[0] as HTMLElement);
    expect(a.getByRole("link", { name: "Alpha Co" }).getAttribute("href")).toBe("/AA/finance");
    expect(a.getByTestId("money-cash").textContent).toContain("$1,000.00");
    expect(a.getByTestId("money-cash").textContent).toContain("Excludes 1 unmapped account");
    expect(a.getByTestId("money-cash").textContent).toContain("As of");
    expect(a.getByTestId("money-ar30").textContent).toContain("$200.00");
    expect(a.getByTestId("money-pnl").textContent).toContain("Excludes payroll accounts");
    expect(within(rows[1] as HTMLElement).getByTestId("money-cash").textContent).toContain("$5,000.00");
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Company", "Cash (book balance)", "AR more than 30 days past due", "P&L month to date (net)"]);
    expect(screen.getByTestId("money-caption").textContent).toBe(MONEY_CAPTION);
    expect(MONEY_CAPTION).toBe("By company. Not a group total. Only companies whose finance you can see are listed.");
    // no sum of the companies' figures anywhere: cash 1,000 + 5,000, AR 200 + 410, P&L 300 + 730 (none of the sums equals a figure that is shown)
    for (const sum of ["$6,000.00", "$610.00", "$1,030.00"]) expect(document.body.textContent).not.toContain(sum);
    expect(document.body.textContent).toContain("$5,000.00");
    expect(screen.queryByText(/^total$/i)).toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(3); // the header row and one row per company: no total row
  });

  it("a figure, its qualifier, its 'As of' and each caveat are separate lines at every width (a column that is not limited to the phone), never one run of text", async () => {
    render(await GroupMoney({ results: [ok(AA, okView(1000, 200, 300))] }));
    for (const key of ["money-cash", "money-ar30", "money-pnl"]) {
      const lines = within(screen.getByTestId(key)).getByTestId("money-lines");
      expect(lines.parentElement?.tagName, key).toBe("TD");
      expect(lines.className.split(/\s+/), key).toEqual(expect.arrayContaining(["flex", "flex-col"]));
      expect(lines.children.length, key).toBeGreaterThanOrEqual(3); // the phone label, the figure, and at least one line under it
    }
  });

  it("only one company with finance (today's case): one row, no empty column, nothing for the other", async () => {
    render(await GroupMoney({ results: [st(AA, "hidden"), ok(BB, okView(5000, 410, 730))] }));
    expect(screen.getAllByTestId("money-row")).toHaveLength(1);
    expect(screen.queryByText("Alpha Co")).toBeNull();
    expect(screen.getByTestId("money-caption")).toBeTruthy();
  });

  it("no company with finance, or no finance view: the section is not drawn and no text says finance exists", async () => {
    for (const results of [[st(AA, "hidden"), st(BB, "hidden")], [st(AA, "no_access"), st(BB, "no_access")], [st(AA, "unavailable"), st(BB, "hidden")], []]) {
      const { container } = render(await GroupMoney({ results }));
      expect(container.innerHTML).toBe("");
    }
  });

  it("a company with Finance but no QuickBooks shows its own state (a link to its Settings for an admin), not a zero", async () => {
    const none = { state: "not_connected", lastSyncAt: null } as unknown as FinanceRead["finance"];
    render(await GroupMoney({ results: [ok(AA, none, true), ok(BB, none, false)] }));
    const rows = screen.getAllByTestId("money-row");
    const a = within(rows[0] as HTMLElement).getByTestId("money-cash");
    expect(a.textContent).toBe("Cash (book balance)Connect QuickBooks in Settings"); // the phone label, then the company's own state
    expect(within(a).getByRole("link").getAttribute("href")).toBe("/AA/settings");
    expect(within(within(rows[1] as HTMLElement).getByTestId("money-cash")).queryByRole("link")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$0\.00/);
  });

  it("an outage for a holder of the view is that company's own message in its own row; the other company's figures show", async () => {
    render(await GroupMoney({ results: [ok(AA, { state: "unavailable" }), ok(BB, okView(5000, 410, 730))] }));
    const rows = screen.getAllByTestId("money-row");
    expect(within(rows[0] as HTMLElement).getByTestId("money-cash").textContent).toContain("Could not load QuickBooks figures. Reload in a minute.");
    expect(within(rows[1] as HTMLElement).getByTestId("money-cash").textContent).toContain("$5,000.00");
  });

  it("figures are text: a company name with markup is not interpreted", async () => {
    render(await GroupMoney({ results: [ok({ laneId: "AA", laneName: "<i>Alpha</i>" }, okView(1, 2, 3))] }));
    expect(document.querySelector("i")).toBeNull();
  });
});
