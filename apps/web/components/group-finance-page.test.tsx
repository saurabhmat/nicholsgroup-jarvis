// @vitest-environment jsdom
// T-314 (docs/specs/group-view.md 11.3, 9.7, 13.2, 16 test 25): the group Finance page rendered from synthetic figures. Alpha Co and Beta Co only. No total anywhere.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { FINANCE_CAPTION, GroupFinanceBody } from "./group-finance-page";
import { NOW, data } from "./finance-page.fixtures";
import type { FinanceOverviewRead, FinancePageRead, LaneResult } from "@/lib/group-home";
import type { FinancePeriod } from "@/lib/finance-page";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
afterEach(cleanup);

const ok = (laneId: string, laneName: string, v: FinanceOverviewRead = data() as FinanceOverviewRead): Promise<LaneResult<FinanceOverviewRead>> => Promise.resolve({ laneId, laneName, state: "ok", value: v });
const st = (laneId: string, laneName: string, s: "unavailable" | "hidden" | "no_access"): Promise<LaneResult<FinanceOverviewRead>> => Promise.resolve({ laneId, laneName, state: s });
async function draw(results: Promise<LaneResult<FinanceOverviewRead>>[], period: FinancePeriod = "mtd") {
  const read: FinancePageRead = { period, results };
  return render(await GroupFinanceBody({ read, now: NOW }));
}
const columns = () => screen.queryAllByTestId("group-finance-company");

describe("group Finance (test 25)", () => {
  it("T-359: no Subscriptions, Controls or Reports card, only the four figure cards per company", async () => {
    const { container } = await draw([ok("AA", "Alpha Co"), ok("BB", "Beta Co")]);
    for (const name of ["Subscriptions", "Controls", "Reports"]) expect(screen.queryByRole("region", { name })).toBeNull();
    expect(container.querySelector("[data-testid='finance-controls'], [data-testid='finance-reports']")).toBeNull();
    expect(container.textContent).not.toMatch(/Subscriptions|No reports cached/);
  });
  it("only one company has finance: one column with the company's four figure cards, its own as-of lines, the caption, and no total", async () => {
    const { container } = await draw([st("AA", "Alpha Co", "hidden"), ok("BB", "Beta Co")]);
    expect(columns()).toHaveLength(1);
    const col = columns()[0] as HTMLElement;
    expect(col.getAttribute("data-lane")).toBe("BB");
    expect(within(col).getByRole("heading", { level: 2 }).textContent).toBe("Beta Co");
    expect(within(col).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Cash", "Accounts receivable", "Bills due in 14 days", "Net income"]);
    expect(col.textContent).toContain("$2,001.00");
    expect(col.textContent).toMatch(/book balance/i);
    expect(col.textContent).toMatch(/As of /);
    expect(screen.getByTestId("money-caption").textContent).toBe("By company. Not a group total. Only companies whose finance you can see are listed.");
    expect(container.textContent).not.toMatch(/Alpha Co|sum of|total of the companies|group total.*\$/i);
    expect(container.textContent).not.toMatch(/Sum of the companies/i);
  });

  it("T-330: a company that is behind QuickBooks carries the short flag on its Cash, Accounts receivable and Bills cards; no full sentence anywhere; the other company is untouched", async () => {
    // No read times (the SQL before part 46): today's rule and today's texts.
    const none = { data_read_at: null, last_read_at: null };
    const behind = data({
      finance: { as_of: "2026-11-13T11:00:00Z", last_sync_at: "2026-11-14T11:55:00Z", cash_as_of: "2026-11-13T11:00:00Z", ...none },
      detail: { as_of: "2026-11-13T11:00:00Z", ...none },
      overview: { as_of: "2026-11-13T11:00:00Z", last_sync_at: "2026-11-14T11:55:00Z", last_normalized_at: "2026-11-13T11:00:00Z", ...none },
    }) as FinanceOverviewRead;
    await draw([ok("AA", "Alpha Co", behind), ok("BB", "Beta Co")]);
    const [a, b] = columns() as [HTMLElement, HTMLElement];
    expect((a.textContent?.match(/Not updated since Nov 13, 6:00 AM ET/g) ?? []).length).toBe(3);
    expect(b.textContent).not.toContain("Not updated since");
    expect(document.body.textContent).not.toContain("QuickBooks was last read");
    expect(document.body.textContent).not.toContain("Newer changes are not shown yet");
  });

  it("T-332: with read times the short flag is 'Newer QuickBooks data is not shown yet' beside each card's own 'As of {read time}'; a company without a read time says so on its cards", async () => {
    const read = { data_read_at: "2026-11-13T11:00:00Z", last_read_at: "2026-11-14T11:55:00Z" };
    const behind = data({ finance: read, detail: read, overview: read }) as FinanceOverviewRead;
    const unread = data({ finance: { data_read_at: null, last_read_at: null }, detail: { data_read_at: null, last_read_at: null }, overview: { data_read_at: null, last_read_at: null } }) as FinanceOverviewRead;
    await draw([ok("AA", "Alpha Co", behind), ok("BB", "Beta Co", unread)]);
    const [a, b] = columns() as [HTMLElement, HTMLElement];
    expect((a.textContent?.match(/Newer QuickBooks data is not shown yet/g) ?? []).length).toBe(3);
    expect((a.textContent?.match(/As of Nov 13, 6:00 AM ET/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((b.textContent?.match(/Read time not recorded yet/g) ?? []).length).toBe(3);
    expect(b.textContent).not.toContain("Newer QuickBooks data");
    expect(document.body.textContent).not.toContain("Newer changes are not shown yet");
  });

  it("the caption is the wording the Home table had, word for word (T-345: the Home table is gone, the literal stays)", () => {
    expect(FINANCE_CAPTION).toBe("By company. Not a group total. Only companies whose finance you can see are listed.");
  });

  it("two companies side by side: each column has its own figures (never mixed), and still no total, sum row or sum text", async () => {
    const beta = data({ finance: { cash_total: 500, cash_accounts: [{ name: "Operating", book_balance: 500, shared: false }], cash_unmapped: 0 } }) as FinanceOverviewRead;
    const { container } = await draw([ok("AA", "Alpha Co"), ok("BB", "Beta Co", beta)]);
    expect(columns().map((c) => c.getAttribute("data-lane"))).toEqual(["AA", "BB"]);
    expect((columns()[0] as HTMLElement).textContent).toContain("$2,001.00");
    expect((columns()[1] as HTMLElement).textContent).toContain("$500.00");
    expect((columns()[1] as HTMLElement).textContent).not.toContain("$2,001.00");
    expect(container.querySelector("[data-testid='money-sum-row'], tfoot, table")).toBeNull();
    expect(container.textContent).not.toMatch(/sum of|total cash|combined|consolidat/i);
    expect(container.textContent).not.toContain("$2,501.00"); // 2,001.00 + 500.00 is never computed
  });

  it("every column links to ITS company: the name, Receivables, Invoices & payments and Cash", async () => {
    await draw([ok("AA", "Alpha Co"), ok("BB", "Beta Co")]);
    for (const col of columns()) {
      const lane = col.getAttribute("data-lane");
      const links = within(col).getAllByRole("link").map((a) => a.getAttribute("href"));
      expect(links).toContain(`/${lane}/finance`);
      expect(links).toEqual(expect.arrayContaining([`/${lane}/finance/receivables`, `/${lane}/finance/weekly`, `/${lane}/finance/cash`]));
      for (const h of links) expect(h).toMatch(new RegExp(`^/${lane}/`));
    }
    const nav = within(columns()[0] as HTMLElement).getByRole("navigation", { name: /finance reports/ });
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual(["Cash", "Receivables", "Invoices & payments"]);
  });

  it("the period toggle (links, group address) applies to every company: the P&L card names the period", async () => {
    await draw([ok("AA", "Alpha Co"), ok("BB", "Beta Co")], "ytd");
    const links = within(screen.getByTestId("finance-period")).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/group/finance?period=week", "/group/finance", "/group/finance?period=last_month", "/group/finance?period=ytd"]);
    expect(links.map((l) => l.getAttribute("aria-current"))).toEqual([null, null, null, "page"]);
    for (const col of columns()) expect(col.textContent).toContain("Year to date");
  });

  it("no company shows finance (hidden, no finance view, could not be asked): the page says nothing that tells finance exists, names no company, and has no caption or toggle", async () => {
    const { container } = await draw([st("AA", "Alpha Co", "hidden"), st("BB", "Beta Co", "no_access")]);
    expect(columns()).toHaveLength(0);
    expect(container.textContent).toBe("Nothing to show here");
    expect(screen.queryByTestId("money-caption")).toBeNull();
    expect(screen.queryByTestId("finance-period")).toBeNull();
    cleanup();
    const { container: c2 } = await draw([st("AA", "Alpha Co", "unavailable"), st("BB", "Beta Co", "hidden")]);
    expect(c2.textContent).not.toMatch(/Alpha Co|Beta Co|finance/i);
  });

  it("a company without finance is neither named nor counted (a hidden company's name is not part of the other's label)", async () => {
    const { container } = await draw([ok("AA", "Same Name"), st("BB", "Same Name", "no_access")]);
    expect(within(columns()[0] as HTMLElement).getByRole("heading", { level: 2 }).textContent).toBe("Same Name");
    expect(container.textContent).not.toContain("(BB)");
  });

  it("a company's own states show as they do on its page: not connected has its sentence and Settings link, an outage its own text; the other company is unaffected", async () => {
    const notConnected = data({ finance: { state: "not_connected" } }) as FinanceOverviewRead;
    await draw([ok("AA", "Alpha Co", notConnected), ok("BB", "Beta Co")]);
    expect((columns()[0] as HTMLElement).textContent).toMatch(/Connect QuickBooks/i);
    expect(within(columns()[0] as HTMLElement).getAllByRole("link").map((a) => a.getAttribute("href"))).toContain("/AA/settings#connections");
    expect((columns()[1] as HTMLElement).textContent).toContain("$2,001.00");
  });

  it("does not import the sum module, the Home money table or any loader (checked on the source)", () => {
    const src = readFileSync(join(__dirname, "group-finance-page.tsx"), "utf8");
    expect(src).not.toMatch(/group-money-sum|sumShown|group-home-money|financePnlFor|homeFinanceFor|requireLane/);
  });
});
