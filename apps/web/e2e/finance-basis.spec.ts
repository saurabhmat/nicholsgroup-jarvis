// T-331 (item 2), T-333, T-334, T-336 (b) in a browser, against the LOCAL stack with the SYNTHETIC group fixture (it holds PKG's QuickBooks connection, one bank account and one invoice, no cached report).
// WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/finance-basis.spec.ts pnpm e2e:brain --project=desktop   (and --project=iphone for 375 px).
// The seed has no cached P&L at all, so this spec adds SYNTHETIC cache rows of its own through scripts/e2e-sql.mjs and removes them afterwards (rows tagged `"e2e":"finance-basis"` in params):
// this month and last month, each in both bases, with different figures so a test can tell the two bases apart. Round synthetic amounts only (rule 10).
//   this month  accrual: income 1200.00, expenses 300.00, net 900.00      cash: income 800.00, expenses 100.00, net 700.00
//   last month  accrual: income 5000.00, expenses 1000.00, net 4000.00    cash: income 4000.00, expenses 500.00, net 3500.00
import { expect, test, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { makeSignIn, OWNER } from "./group-session";

const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");
const CONN = "00000000-0000-4000-8000-0000003110b1";

test.skip(process.env.E2E_GROUP_VIEW !== "1" || process.env.GROUP_SEED !== "1", "run with E2E_GROUP_VIEW=1 GROUP_SEED=1 (the group fixture holds PKG's QuickBooks connection)");
test.setTimeout(240_000);

/** One cached P&L row: window start and end are SQL expressions (New York calendar), figures are text. */
const row = (start: string, end: string, method: "accrual" | "cash", income: string, expenses: string) => `
insert into fin.report_cache (lane_id, connection_id, provider, report, params, payload, as_of, fetched_at)
values ('PKG', '${CONN}', 'quickbooks', 'pnl',
  jsonb_build_object('start_date', (${start})::text, 'end_date', (${end})::text, 'method', '${method}', 'class', '1', 'e2e', 'finance-basis'),
  jsonb_build_object(
    'Header', jsonb_build_object('ReportBasis', '${method === "cash" ? "Cash" : "Accrual"}', 'TotalsWithheld', 'false', 'SummarizeColumnsBy', 'Total'),
    'Columns', jsonb_build_object('Column', jsonb_build_array(jsonb_build_object('ColTitle', '', 'ColType', 'Account'), jsonb_build_object('ColTitle', 'Total', 'ColType', 'Money'))),
    'Rows', jsonb_build_object('Row', jsonb_build_array(
      jsonb_build_object('type', 'Data', 'level', 1, 'group', 'Income', 'ColData', jsonb_build_array(jsonb_build_object('value', 'Synthetic Income', 'id', '9001'), jsonb_build_object('value', '${income}'))),
      jsonb_build_object('type', 'Data', 'level', 1, 'group', 'Expenses', 'ColData', jsonb_build_array(jsonb_build_object('value', 'Synthetic Supplies', 'id', '9002'), jsonb_build_object('value', '${expenses}')))))),
  now() - interval '1 hour', now() - interval '1 hour');`;

const TODAY = "(now() at time zone 'America/New_York')::date";
const MONTH_START = `date_trunc('month', ${TODAY})::date`;
const LAST_START = `(date_trunc('month', ${TODAY}) - interval '1 month')::date`;
const LAST_END = `(date_trunc('month', ${TODAY}) - interval '1 day')::date`;

test.beforeAll(() => {
  sql("update core.lanes set enabled = true where code = 'NC';");
  sql(`begin;
delete from fin.report_cache where params ->> 'e2e' = 'finance-basis';
${row(MONTH_START, TODAY, "accrual", "1200.00", "300.00")}
${row(MONTH_START, TODAY, "cash", "800.00", "100.00")}
${row(LAST_START, LAST_END, "accrual", "5000.00", "1000.00")}
${row(LAST_START, LAST_END, "cash", "4000.00", "500.00")}
commit;`);
});
test.afterAll(() => sql("delete from fin.report_cache where params ->> 'e2e' = 'finance-basis';"));
test.beforeEach(async ({ context }) => {
  await signInAs(context, OWNER);
});

const netCard = (page: Page) => page.getByRole("heading", { name: /^Net income/ }).first().locator("xpath=ancestor::*[@data-slot='kpi-card'][1]");
const basisNav = (page: Page) => page.getByTestId("finance-basis");
const periodNav = (page: Page) => page.getByTestId("finance-period");

test.describe("Finance: the basis toggle, last month and the receivables line", () => {
  test("the toggle switches the card between two cached reports, the label follows, and the address and the period are kept", async ({ page }) => {
    await page.goto("/PKG/finance");
    await expect(netCard(page)).toContainText("$900.00", { timeout: 60_000 });
    await expect(netCard(page)).toContainText("Accrual basis, as stated by QuickBooks");
    await expect(netCard(page)).toContainText("Income incl. other income $1,200.00 · Expenses incl. cost of goods sold and other expenses $300.00");
    await expect(basisNav(page).getByRole("link")).toHaveText(["Accrual (default)", "Cash"]);
    await expect(basisNav(page).getByRole("link", { name: /^Accrual/ })).toHaveAttribute("aria-current", "page");
    // to Cash: the address gets the key, the card shows the other cached report and says Cash
    await basisNav(page).getByRole("link", { name: "Cash" }).click();
    await expect(page).toHaveURL(/\/PKG\/finance\?basis=cash$/);
    await expect(netCard(page)).toContainText("$700.00");
    await expect(netCard(page)).toContainText("Cash basis, as stated by QuickBooks");
    await expect(netCard(page)).not.toContainText("Accrual basis");
    await expect(basisNav(page).getByRole("link", { name: "Cash" })).toHaveAttribute("aria-current", "page");
    // a period link keeps the basis; a basis link keeps the period
    await periodNav(page).getByRole("link", { name: "Year to date" }).click();
    await expect(page).toHaveURL(/\/PKG\/finance\?period=ytd&basis=cash$/);
    await basisNav(page).getByRole("link", { name: /^Accrual/ }).click();
    await expect(page).toHaveURL(/\/PKG\/finance\?period=ytd$/);
  });

  test("works without JavaScript: the toggle and the period links are plain links in the server HTML", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL: baseURL ?? "" });
    await signInAs(context, OWNER);
    const page = await context.newPage();
    await page.goto("/PKG/finance?basis=cash");
    await expect(netCard(page)).toContainText("$700.00", { timeout: 60_000 });
    await expect(basisNav(page).getByRole("link", { name: /^Accrual/ })).toHaveAttribute("href", "/PKG/finance");
    await expect(periodNav(page).getByRole("link", { name: "Last month" })).toHaveAttribute("href", "/PKG/finance?period=last_month&basis=cash");
    await context.close();
  });

  test("an unknown or repeated basis value changes nothing and is never echoed into a link or the page", async ({ page }) => {
    for (const query of ["basis=weird%3Cb%3Ex", "basis=cash&basis=accrual", "basis=CASH", "basis="]) {
      await page.goto(`/PKG/finance?${query}`);
      await expect(netCard(page)).toContainText("$900.00", { timeout: 60_000 });
      await expect(netCard(page)).toContainText("Accrual basis, as stated by QuickBooks");
      await expect(basisNav(page).getByRole("link", { name: /^Accrual/ })).toHaveAttribute("aria-current", "page");
      const hrefs = await page.locator("main a[href^='/PKG/finance']").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
      for (const href of hrefs) expect(href, href).toMatch(/^\/PKG\/finance(\?(period=(week|last_month|ytd))?(&?basis=(cash|accrual))?)?$/);
      await expect(page.locator("main")).not.toContainText("weird");
    }
  });

  test("Last month shows the closed month with its own figure and the time its report was read; the toggle applies to it", async ({ page }) => {
    await page.goto("/PKG/finance");
    await periodNav(page).getByRole("link", { name: "Last month" }).click();
    await expect(page).toHaveURL(/\/PKG\/finance\?period=last_month$/);
    await expect(netCard(page)).toContainText("Last month", { timeout: 60_000 });
    await expect(netCard(page)).toContainText("$4,000.00");
    await expect(netCard(page)).toContainText(/Read [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} (AM|PM) ET/);
    await expect(periodNav(page).getByRole("link", { name: "Last month" })).toHaveAttribute("aria-current", "page");
    await basisNav(page).getByRole("link", { name: "Cash" }).click();
    await expect(page).toHaveURL(/\/PKG\/finance\?period=last_month&basis=cash$/);
    await expect(netCard(page)).toContainText("$3,500.00");
  });

  test("a basis that is not cached says which report is waiting, and shows no figure", async ({ page }) => {
    sql("delete from fin.report_cache where params ->> 'e2e' = 'finance-basis' and params ->> 'method' = 'cash' and (params ->> 'end_date')::date >= date_trunc('month', now())::date;");
    try {
      await page.goto("/PKG/finance?basis=cash");
      await expect(netCard(page)).toContainText("The Cash basis report is fetched nightly; it has not been read yet.", { timeout: 60_000 });
      await expect(netCard(page)).not.toContainText("$");
    } finally {
      sql(`begin;
${row(MONTH_START, TODAY, "cash", "800.00", "100.00")}
commit;`);
    }
  });

  test("the receivables card says whose invoices these are, from the company's own record, and gives QuickBooks' A/R line its own state", async ({ page }) => {
    await page.goto("/PKG/finance");
    const ar = page.getByRole("heading", { name: "Accounts receivable" }).first().locator("xpath=ancestor::*[@data-slot='kpi-card'][1]");
    await expect(ar).toContainText("Pub K Group invoices only", { timeout: 60_000 });
    // the seed holds no A/R account: the line says so instead of showing a figure
    await expect(ar).toContainText("QuickBooks A/R account balance: not available");
    await expect(ar).not.toContainText("Difference");
    await expect(page.getByTestId("finance-aging")).toContainText("All open invoices; equals the receivables aging total");
  });

  test("Home shows the default basis whatever the Finance page was last set to", async ({ page }) => {
    await page.goto("/PKG/finance?basis=cash");
    await expect(netCard(page)).toContainText("$700.00", { timeout: 60_000 });
    await page.goto("/PKG");
    await expect(page.getByTestId("finance-net")).toContainText("$900.00", { timeout: 60_000 });
  });

  test("the group Finance page has no basis toggle and shows the default basis", async ({ page }) => {
    await page.goto("/group/finance");
    await expect(page.getByTestId("group-finance-company")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId("finance-basis")).toHaveCount(0);
    await expect(periodNav(page).getByRole("link")).toHaveText(["This week (Sat–Fri)", "Month to date", "Last month", "Year to date"]);
    await expect(page.getByTestId("group-finance-company").first()).toContainText("Accrual basis, as stated by QuickBooks");
  });
});
