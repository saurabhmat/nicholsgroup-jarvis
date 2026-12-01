// T-331 (item 2), T-333, T-334, T-336 (b) in a browser, against the LOCAL stack with the SYNTHETIC group fixture (it holds PKG's QuickBooks connection, one bank account and one invoice, no cached report).
// WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/finance-basis.spec.ts pnpm e2e:brain --project=desktop   (and --project=iphone for 375 px).
// The seed has no cached P&L at all, so this spec adds SYNTHETIC cache rows of its own through scripts/e2e-sql.mjs and removes them afterwards (rows tagged `"e2e":"finance-basis"` in params):
// this month and last month, each in both bases, with different figures so a test can tell the two bases apart. Round synthetic amounts only (rule 10).
//   this month  accrual: income 1200.00, expenses 300.00, net 900.00      cash: income 800.00, expenses 100.00, net 700.00
//   last month  accrual: income 5000.00, expenses 1000.00, net 4000.00    cash: income 4000.00, expenses 500.00, net 3500.00
import { expect, test, type Page } from "@playwright/test";
import { sql, sqlValue } from "../scripts/e2e-sql.mjs";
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

  test("the toggle and the period links are plain links in the served HTML: no button or script-only control stands in for them", async ({ context }) => {
    // The page streams its cards (Suspense), so it is NOT claimed to work without JavaScript. What is true: the HTML the server sends holds the controls as ordinary
    // <a href> elements (wherever in the document they come), fetched here without any browser rendering.
    const res = await context.request.get("/PKG/finance?basis=cash");
    expect(res.ok()).toBe(true);
    const html = await res.text();
    const navHtml = (testId: string) => {
      const m = new RegExp(`<nav\\b[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)</nav>`).exec(html);
      expect(m, `${testId} is in the served HTML`).not.toBeNull();
      return m?.[1] ?? "";
    };
    const hrefsIn = (fragment: string) => [...fragment.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((x) => (x[1] ?? "").replace(/&amp;/g, "&"));
    const basis = navHtml("finance-basis");
    const period = navHtml("finance-period");
    expect(hrefsIn(basis)).toEqual(["/PKG/finance", "/PKG/finance?basis=cash"]);
    expect(hrefsIn(period)).toEqual(["/PKG/finance?period=week&basis=cash", "/PKG/finance?basis=cash", "/PKG/finance?period=last_month&basis=cash", "/PKG/finance?period=ytd&basis=cash"]);
    for (const fragment of [basis, period]) {
      expect(fragment).not.toMatch(/<button\b|role="button"|onclick=|<form\b/i);
      expect((fragment.match(/<a\b/g) ?? []).length).toBe(hrefsIn(fragment).length);
    }
  });

  test("an unknown or repeated basis value changes nothing and is never echoed into a link or the page", async ({ page }) => {
    for (const query of ["basis=weird%3Cb%3Ex", "basis=cash&basis=accrual", "basis=CASH", "basis="]) {
      await page.goto(`/PKG/finance?${query}`);
      await expect(netCard(page)).toContainText("$900.00", { timeout: 60_000 });
      await expect(netCard(page)).toContainText("Accrual basis, as stated by QuickBooks");
      await expect(basisNav(page).getByRole("link", { name: /^Accrual/ })).toHaveAttribute("aria-current", "page");
      // the links of the two toggles (not the other Finance tabs, which are also under the finance path) hold only the whitelisted words
      const toggleHrefs = await page.locator("nav[data-testid='finance-basis'] a, nav[data-testid='finance-period'] a").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
      expect(toggleHrefs).toHaveLength(6);
      for (const href of toggleHrefs) expect(href, href).toMatch(/^\/PKG\/finance(\?(period=(week|last_month|ytd))?(&?basis=(cash|accrual))?)?$/);
      // and no link anywhere in the page holds the unknown value, in any form
      const allHrefs = await page.locator("main a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
      for (const href of allHrefs) expect(href, href).not.toMatch(/weird|%3C|<|basis=CASH|basis=(&|$)|basis=[a-z]+&basis=/);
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
    sql(`delete from fin.report_cache where params ->> 'e2e' = 'finance-basis' and params ->> 'method' = 'cash' and (params ->> 'end_date')::date >= date_trunc('month', ${TODAY})::date;`);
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

  const arCard = (page: Page) => page.getByRole("heading", { name: "Accounts receivable" }).first().locator("xpath=ancestor::*[@data-slot='kpi-card'][1]");

  test("the receivables card says whose invoices these are (the lane record's name) and that QuickBooks' A/R account line is not available yet", async ({ page }) => {
    // What core.finance_overview returns for the seed: its latest processing run has no `exclusion_marks`, so the reason is not_verified_yet (first in the order of reasons, ahead of
    // the several-companies reason the seed would otherwise give: its file is in mapping mode file_class).
    const company = sqlValue("select name from core.lanes where code = 'PKG';");
    expect(company.length).toBeGreaterThan(0);
    await page.goto("/PKG/finance");
    const ar = arCard(page);
    await expect(ar).toContainText(`${company} invoices only`, { timeout: 60_000 });
    await expect(ar).toContainText("QuickBooks A/R account balance: not available yet");
    await expect(ar).not.toContainText("Difference");
    await expect(page.getByTestId("finance-aging")).toContainText("All open invoices; equals the receivables aging total");
  });

  test("with a one-company file and a verified processing run the card shows QuickBooks' A/R account balance and the difference as the SQL computes them", async ({ page }) => {
    // What core.finance_overview needs for figures (migration G): one current connection; mapping mode `file` (one company in the file); a processing run of that connection that is its
    // latest and carries counts.exclusion_marks and a zero dead_invoices_sensitive; one active Accounts Receivable account with a balance. core.lane_config is insert-only, so the mode
    // is changed in a NEW version and put back in a further version equal to the original.
    // T-332: the A/R account line's "as of" is the run's data_read_at (null for a run without one: no "as of"), so this run carries one.
    const RUN = "'00000000-0000-4000-8000-0000003110b1'";
    const latest = "select config from core.lane_config where lane_id = 'PKG' order by version desc limit 1";
    const before = sqlValue("select max(version) from core.lane_config where lane_id = 'PKG';");
    expect(before).toMatch(/^\d+$/);
    expect(sqlValue(`select config #>> '{qbo,entity_mapping_mode}' from (${latest}) c;`)).toBe("file_class");
    try {
      sql(`begin;
insert into core.lane_config (lane_id, version, config)
select 'PKG', max(version) + 1, (select jsonb_set(config, '{qbo,entity_mapping_mode}', '"file"') from (${latest}) c) from core.lane_config where lane_id = 'PKG';
insert into fin.normalize_runs (lane_id, connection_id, mapping_mode, class_tracking, class_fallback, counts, started_at, finished_at, data_read_at)
values ('PKG', ${RUN}, 'file', false, false, '{"exclusion_marks": true, "dead_invoices_sensitive": 0, "e2e": "finance-basis"}', now() - interval '3 minutes', now() - interval '2 minutes', now() - interval '15 minutes');
insert into fin.accounts (lane_id, connection_id, provider, source_id, name, type, subtype, entity_code, active, current_balance)
values ('PKG', ${RUN}, 'quickbooks', 'e2e-finance-basis-ar', 'Synthetic Accounts Receivable', 'Accounts Receivable', 'AccountsReceivable', 'PKG', true, 1500.00);
commit;`);
      // the difference as the SQL defines it: the own entity's open USD invoices (not voided, not deleted) minus the account balance
      const diff = Number(sqlValue("select (coalesce(sum(i.balance), 0) - 1500.00)::numeric(18,2) from fin.invoices i where i.lane_id = 'PKG' and i.entity_code = 'PKG' and not i.voided and not i.deleted and i.balance > 0 and i.currency_code = 'USD';"));
      const money = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      await page.goto("/PKG/finance");
      const ar = arCard(page);
      await expect(ar).toContainText(`QuickBooks A/R account balance $1,500.00 · Difference ${money(diff)} · as of `, { timeout: 60_000 });
      await expect(ar).not.toContainText("not available");
      await expect(ar).not.toContainText("not comparable");
    } finally {
      // every row removed and the config put back: a further version equal to the original (the version in between stays in the history); only when the change was made
      sql(`begin;
delete from fin.accounts where connection_id = ${RUN} and source_id = 'e2e-finance-basis-ar';
delete from fin.normalize_runs where connection_id = ${RUN} and counts ->> 'e2e' = 'finance-basis';
insert into core.lane_config (lane_id, version, config)
select 'PKG', v.m + 1, (select config from core.lane_config where lane_id = 'PKG' and version = ${before}) from (select max(version) as m from core.lane_config where lane_id = 'PKG') v where (select config #>> '{qbo,entity_mapping_mode}' from (${latest}) c) = 'file';
commit;`);
    }
    expect(sqlValue(`select config #>> '{qbo,entity_mapping_mode}' from (${latest}) c;`)).toBe("file_class");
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
