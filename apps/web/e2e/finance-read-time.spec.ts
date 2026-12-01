// T-332 in a browser: every processed figure carries the READ time of the data (the start of the newest succeeded whole-connection sync that the processing run was made from), never
// the processing time or the connection's last sync; the behind notice compares two read times; a figure without a read time says so. Against the LOCAL stack with the SYNTHETIC group fixture
// (e2e/fixtures/group-home.sql: PKG's QuickBooks connection, one bank account, one invoice, one processing run whose data_read_at is the start of a succeeded scheduled sync).
// WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/finance-read-time.spec.ts pnpm e2e:brain --project=desktop   (and --project=iphone for 375 px).
//
// What the fixture holds (every time relative to now(), four different minutes so a page can be told which time it draws):
//   15 min ago  start of the succeeded scheduled sync            = the run's data_read_at   <- what the figures must say ("As of ...")
//   12 / 10     the processing run started / finished            <- must NOT be drawn on a figure
//    5          a succeeded WEBHOOK sync                         <- must not count as a read (so nothing is "behind")
//    4          a succeeded REPORTS job row                      <- must not count either
//    3          core.connections.last_sync_at                    <- must NOT be drawn on a figure
// The expected texts are built from what the SQL holds (the same New York wording the page uses), never from the clock of the test. Rows this spec adds are tagged `"e2e":"finance-read-time"`
// in `counts` (runs) or `params` (the cached P&L) and removed again by the spec (also when a test fails); core.lane_config is not touched (it is insert-only).
// The page streams its cards (Suspense): every read waits until no `template[id^="B:"]` and no `div[hidden][id^="S:"]` is left. At 375 px a few texts are in the DOM but not visible (the Cash tab's
// column headings, the Home Finance section), so those checks read the text, not the visibility.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { sql, sqlValue } from "../scripts/e2e-sql.mjs";
import { makeSignIn, openGroup, OWNER } from "./group-session";

const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");
const CONN = "00000000-0000-4000-8000-0000003110b1";
const TAG = "finance-read-time";

test.skip(process.env.E2E_GROUP_VIEW !== "1" || process.env.GROUP_SEED !== "1", "run with E2E_GROUP_VIEW=1 GROUP_SEED=1 (the group fixture holds PKG's QuickBooks connection)");
test.setTimeout(240_000);

// The page's own wording of a time (apps/web/lib/home-finance.ts, formatAsOf): "Nov 14, 6:50 AM ET".
const WHEN = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
const fmt = (iso: string): string => `${WHEN.format(new Date(iso))} ET`;
/** A text as a pattern that accepts any white space (newer ICU versions put a narrow no-break space before AM/PM). */
const said = (text: string): RegExp => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s"));
const iso = (expr: string): string => sqlValue(`select to_char((${expr}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');`);

/** The latest processing run of the connection (the one the readers use): its read time, and when it finished. */
const latestRun = () => ({
  read: iso(`select data_read_at from fin.normalize_runs where connection_id = '${CONN}' order by finished_at desc, started_at desc limit 1`),
  finished: iso(`select finished_at from fin.normalize_runs where connection_id = '${CONN}' order by finished_at desc, started_at desc limit 1`),
});
/** The start of the newest succeeded whole-connection sync that is not a webhook (what last_read_at is). */
const lastReadIso = () => iso(`select max(started_at) from core.sync_runs where connection_id = '${CONN}' and job = 'sync' and status = 'succeeded' and kind in ('full', 'incremental') and trigger <> 'webhook'`);
const lastSyncIso = () => iso(`select last_sync_at from core.connections where id = '${CONN}'`);

const addRun = (readExpr: string) =>
  sql(`insert into fin.normalize_runs (lane_id, connection_id, mapping_mode, class_tracking, class_fallback, counts, started_at, finished_at, data_read_at)
values ('PKG', '${CONN}', 'file_class', true, false, '{"e2e": "${TAG}"}', now() - interval '2 minutes', now() - interval '1 minute', ${readExpr});`);
const dropRuns = () => sql(`delete from fin.normalize_runs where connection_id = '${CONN}' and counts ->> 'e2e' = '${TAG}';`);

/** One cached P&L row of this month (accrual) with its own report time, so the P&L card has a figure and a time that is neither the read time nor the processing time. */
const addPnl = () =>
  sql(`insert into fin.report_cache (lane_id, connection_id, provider, report, params, payload, as_of, fetched_at)
values ('PKG', '${CONN}', 'quickbooks', 'pnl',
  jsonb_build_object('start_date', date_trunc('month', (now() at time zone 'America/New_York')::date)::date::text, 'end_date', (now() at time zone 'America/New_York')::date::text, 'method', 'accrual', 'class', '1', 'e2e', '${TAG}'),
  jsonb_build_object(
    'Header', jsonb_build_object('ReportBasis', 'Accrual', 'TotalsWithheld', 'false', 'SummarizeColumnsBy', 'Total'),
    'Columns', jsonb_build_object('Column', jsonb_build_array(jsonb_build_object('ColTitle', '', 'ColType', 'Account'), jsonb_build_object('ColTitle', 'Total', 'ColType', 'Money'))),
    'Rows', jsonb_build_object('Row', jsonb_build_array(
      jsonb_build_object('type', 'Data', 'level', 1, 'group', 'Income', 'ColData', jsonb_build_array(jsonb_build_object('value', 'Synthetic Income', 'id', '9001'), jsonb_build_object('value', '1200.00'))),
      jsonb_build_object('type', 'Data', 'level', 1, 'group', 'Expenses', 'ColData', jsonb_build_array(jsonb_build_object('value', 'Synthetic Supplies', 'id', '9002'), jsonb_build_object('value', '300.00')))))),
  now() - interval '90 minutes', now() - interval '90 minutes');`);
const dropPnl = () => sql(`delete from fin.report_cache where params ->> 'e2e' = '${TAG}';`);
const pnlIso = () => iso(`select as_of from fin.report_cache where params ->> 'e2e' = '${TAG}' limit 1`);

test.beforeAll(() => {
  dropRuns();
  dropPnl();
});
test.afterEach(() => {
  dropRuns();
  dropPnl();
});
test.afterAll(() => {
  dropRuns();
  dropPnl();
});
test.beforeEach(async ({ context }) => {
  await signInAs(context, OWNER);
});

/** Waits until every streamed boundary of the page has been replaced by its content (see attentionSettled in group-session.ts). */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelector('template[id^="B:"]') === null && document.querySelector('div[hidden][id^="S:"]') === null, undefined, { timeout: 60_000 });
}
async function open(page: Page, path: string, ready: Locator | null = null): Promise<void> {
  await page.goto(path);
  await page.getByRole("heading", { level: 1 }).first().waitFor({ state: "attached", timeout: 60_000 });
  await settled(page);
  if (ready) await ready.first().waitFor({ state: "attached", timeout: 60_000 });
}
const card = (page: Page, name: string): Locator => page.getByRole("heading", { name, exact: true }).first().locator("xpath=ancestor::*[@data-slot='kpi-card'][1]");
const control = (page: Page, key: string): Locator => page.getByTestId("finance-controls").locator(`[data-control='${key}']`);
const THREE = ["Cash", "Accounts receivable", "Bills due in 14 days"];

test.describe("Finance: one true as-of time per figure", () => {
  test("Overview: Cash, AR and Bills say 'As of' the read time; under each cash account 'Book balance as of' the same time; never the processing time or the last sync; nothing is behind", async ({ page }) => {
    const { read, finished } = latestRun();
    expect(read).not.toBe("");
    expect(fmt(read)).not.toBe(fmt(finished));
    expect(fmt(read)).not.toBe(fmt(lastSyncIso()));
    await open(page, "/PKG/finance", page.getByTestId("finance-controls"));
    for (const name of THREE) {
      await expect(card(page, name)).toContainText(said(`As of ${fmt(read)}`), { timeout: 60_000 });
      await expect(card(page, name)).not.toContainText(said(fmt(finished)));
      await expect(card(page, name)).not.toContainText(said(fmt(lastSyncIso())));
      await expect(card(page, name)).not.toContainText("Read time not recorded yet");
    }
    // one time for every account (the read of the Account query), and not the old "No time recorded"
    const rows = page.getByTestId("finance-cash-row");
    await expect(rows.first()).toContainText(said(`Book balance as of ${fmt(read)}`));
    for (const text of await rows.allTextContents()) expect(text).not.toContain("No time recorded");
    // the webhook run (5 minutes ago) and the reports row (4 minutes ago) are not reads: nothing is behind, no flag, no sentence
    await expect(page.getByTestId("finance-behind")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("Newer QuickBooks data is not shown yet");
    expect(lastReadIso()).toBe(read);
  });

  test("Controls: 'Figures are as of' follows 'Last data processing', is ok and shows the read time; 'Last QuickBooks sync' and 'Last data processing' keep their own times", async ({ page }) => {
    const { read, finished } = latestRun();
    await open(page, "/PKG/finance", page.getByTestId("finance-controls"));
    const keys = await page.getByTestId("finance-controls").locator("[data-control]").evaluateAll((els) => els.map((e) => e.getAttribute("data-control")));
    expect(keys.indexOf("figures_read")).toBe(keys.indexOf("last_processed") + 1);
    expect(keys.indexOf("figures_read")).toBeGreaterThan(0);
    await expect(control(page, "figures_read")).toHaveAttribute("data-status", "ok");
    await expect(control(page, "figures_read")).toContainText("Figures are as of");
    await expect(control(page, "figures_read")).toContainText(said(fmt(read)));
    await expect(control(page, "last_processed")).toContainText(said(fmt(finished)));
    await expect(control(page, "last_processed")).toHaveAttribute("data-status", "ok");
    await expect(control(page, "last_sync")).toContainText(said(fmt(lastSyncIso())));
  });

  test("the P&L card keeps the report's own time, whatever the read time", async ({ page }) => {
    addPnl();
    const { read } = latestRun();
    const report = pnlIso();
    expect(fmt(report)).not.toBe(fmt(read));
    await open(page, "/PKG/finance", card(page, "Net income"));
    await expect(card(page, "Net income")).toContainText("$900.00", { timeout: 60_000 });
    await expect(card(page, "Net income")).toContainText(said(`As of ${fmt(report)}`));
    await expect(card(page, "Net income")).not.toContainText(said(fmt(read)));
  });

  test("a newer whole read 7 hours after the data the figures describe: the new behind sentence once, the short flag on Cash, AR and Bills, 'Behind:' in Controls", async ({ page }) => {
    // The latest run now describes data read 8 hours ago; the fixture's succeeded scheduled sync (15 minutes ago) is the newest whole read: 7 hours 45 minutes later.
    addRun("now() - interval '8 hours'");
    const { read } = latestRun();
    const last = lastReadIso();
    expect(Date.parse(last) - Date.parse(read)).toBeGreaterThan(6 * 3600 * 1000);
    const sentence = `QuickBooks was last read ${fmt(last)}. These figures are as of ${fmt(read)}. Newer changes are not shown yet.`;
    await open(page, "/PKG/finance", page.getByTestId("finance-controls"));
    await expect(page.getByTestId("finance-behind")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId("finance-behind")).toHaveText(said(sentence));
    for (const name of THREE) {
      await expect(card(page, name)).toContainText("Newer QuickBooks data is not shown yet");
      await expect(card(page, name)).toContainText(said(`As of ${fmt(read)}`));
    }
    await expect(control(page, "last_processed")).toHaveAttribute("data-status", "warn");
    await expect(control(page, "last_processed")).toContainText(said(`Behind: ${sentence}`));
    await expect(control(page, "figures_read")).toContainText(said(fmt(read)));
  });

  test("a run with no read time (an old run): every processed figure says 'Read time not recorded yet', no other time stands in, and Controls says so", async ({ page }) => {
    addRun("null");
    await open(page, "/PKG/finance", page.getByTestId("finance-controls"));
    for (const name of THREE) {
      await expect(card(page, name)).toContainText("Read time not recorded yet", { timeout: 60_000 });
      await expect(card(page, name)).not.toContainText("As of");
    }
    await expect(page.getByTestId("finance-cash-row").first()).toContainText("Book balance: read time not recorded yet");
    await expect(control(page, "figures_read")).toHaveAttribute("data-status", "warn");
    await expect(control(page, "figures_read")).toContainText("Not recorded yet. The next data processing records it.");
    // today's rule applies without a read time: the last sync (3 minutes ago) is not newer than the processing by more than 6 hours
    await expect(page.getByTestId("finance-behind")).toHaveCount(0);
  });

  test("Cash tab: the Today column says 'As of {read time}' (it said 'Books synced'); without a read time 'Read time not recorded yet'", async ({ page }) => {
    const { read } = latestRun();
    await open(page, "/PKG/finance/cash", page.getByTestId("finance-cash-table"));
    const today = page.getByTestId("finance-cash-table").locator("[role='columnheader'][data-column]").first();
    await expect(today).toContainText("Today");
    await expect(today).toContainText(said(`As of ${fmt(read)}`));
    await expect(page.getByTestId("finance-cash-table")).not.toContainText("Books synced");
    addRun("null");
    await open(page, "/PKG/finance/cash", page.getByTestId("finance-cash-table"));
    await expect(page.getByTestId("finance-cash-table").locator("[role='columnheader'][data-column]").first()).toContainText("Read time not recorded yet");
  });

  test("Receivables and Invoices & payments tabs: the note says 'data from {read time}'; without a read time '· read time not recorded yet'", async ({ page }) => {
    const { read, finished } = latestRun();
    for (const [path, region] of [["/PKG/finance/receivables", "Aged receivables by customer"], ["/PKG/finance/weekly", "Invoices and payments by week"]] as const) {
      await open(page, path, page.getByRole("region", { name: region }));
      await expect(page.getByRole("region", { name: region })).toContainText(said(`data from ${fmt(read)}`), { timeout: 60_000 });
      await expect(page.getByRole("region", { name: region })).not.toContainText(said(`data from ${fmt(finished)}`));
    }
    addRun("null");
    for (const [path, region] of [["/PKG/finance/receivables", "Aged receivables by customer"], ["/PKG/finance/weekly", "Invoices and payments by week"]] as const) {
      await open(page, path, page.getByRole("region", { name: region }));
      await expect(page.getByRole("region", { name: region })).toContainText("read time not recorded yet", { timeout: 60_000 });
      await expect(page.getByRole("region", { name: region })).not.toContainText("data from");
    }
  });

  test("Home: the Finance section note says 'book figures as of {read time}'", async ({ page }) => {
    const { read } = latestRun();
    await open(page, "/PKG", page.getByTestId("finance-as-of"));
    await expect(page.getByTestId("finance-as-of")).toContainText(said(`QuickBooks, book figures as of ${fmt(read)}`), { timeout: 60_000 });
    addRun("null");
    await open(page, "/PKG", page.getByTestId("finance-as-of"));
    await expect(page.getByTestId("finance-as-of")).toContainText("QuickBooks book figures; read time not recorded yet");
  });

  test("group Home: the money cells of Pub K Group say 'As of {read time}'; without a read time they say so", async ({ page }) => {
    const { read } = latestRun();
    await openGroup(page);
    const row = page.getByTestId("money-row").first();
    await expect(row.getByTestId("money-cash")).toContainText(said(`As of ${fmt(read)}`), { timeout: 60_000 });
    await expect(row.getByTestId("money-ar30")).toContainText(said(`As of ${fmt(read)}`));
    addRun("null");
    await openGroup(page);
    const none = page.getByTestId("money-row").first();
    await expect(none.getByTestId("money-cash")).toContainText("Read time not recorded yet", { timeout: 60_000 });
    await expect(none.getByTestId("money-ar30")).toContainText("Read time not recorded yet");
  });
});
