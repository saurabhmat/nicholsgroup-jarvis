// T-312, T-313, T-314 and T-315 (docs/specs/group-view.md 16 tests 23, 24, 25 and 26, 10.3, 10.4) in a browser, against the LOCAL stack with the SYNTHETIC two-company fixture. WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/group-pages.spec.ts pnpm e2e:brain --project=desktop   (and --project=iphone for the tabs and More)
// Same switches, skip rule and session helper as group-home.spec.ts. The fixture has calendar events in both companies (today: a shared board sync in both with the same meeting link, a PKG pricing call and an NC
// lender call that overlap), mail in both companies (NC and PKG threads at 0.5, 1, 2, 2.5 ... hours, see fixtures/group-home.sql: NC 1 is the newest, PKG 1 the next), finance for PKG only (one QuickBooks connection; NC lists
// only comms and calendar), and NO Teams connection: the Messages page can only honestly show each company's connect state.
import { expect, test, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { OWNER, makeSignIn } from "./group-session";

const GROUP_ON = process.env.E2E_GROUP_VIEW === "1";
const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");

test.skip(!GROUP_ON || process.env.GROUP_SEED !== "1", "run with E2E_GROUP_VIEW=1 GROUP_SEED=1 (the group is on and the two-company fixture is loaded)");
test.setTimeout(240_000);
test.beforeAll(() => sql("update core.lanes set enabled = true where code = 'NC';"));

const isDesktop = () => test.info().project.name === "desktop";

/** Every request the page makes from now on: nothing here may be a POST, carry a Next-Action header or leave the local server. */
function watch(page: Page) {
  const seen: { method: string; url: string; headers: Record<string, string> }[] = [];
  page.on("request", (r) => seen.push({ method: r.method(), url: r.url(), headers: r.headers() }));
  return seen;
}
function expectReadOnly(seen: { method: string; url: string; headers: Record<string, string> }[]) {
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((r) => r.method !== "GET" && r.method !== "HEAD"), "no POST (no server action)").toEqual([]);
  expect(seen.filter((r) => "next-action" in r.headers), "no request carries a Next-Action header").toEqual([]);
  for (const r of seen.filter((x) => /^https?:/.test(x.url))) expect(new URL(r.url).hostname, r.url).toBe("127.0.0.1");
}

test.describe("group Calendar and Messages for the owner (member of NC and PKG)", () => {
  test.beforeEach(async ({ context }) => {
    await signInAs(context, OWNER);
  });

  test("23: /group/calendar?view=week shows both companies' events, the shared invitation once with both chips, the legend grouped by company; no POST, no Next-Action", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    const seen = watch(page);
    await page.goto("/group/calendar?view=week");
    await expect(page.getByTestId("group-calendar")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("calendar-legend")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
    const grid = page.getByTestId("calendar-grid");
    await expect(grid.getByTestId("event").filter({ hasText: "Fixture PKG pricing call" })).toHaveCount(1);
    await expect(grid.getByTestId("event").filter({ hasText: "Fixture NC lender call" })).toHaveCount(1);
    // the same invitation (same title, times and meeting link in both companies) is drawn once, and its panel names both companies
    const shared = grid.getByTestId("event").filter({ hasText: "Fixture shared board sync" });
    await expect(shared).toHaveCount(1);
    await shared.locator("summary").click();
    expect((await shared.getByTestId("event-company-chip").allInnerTexts()).map((t) => t.trim())).toEqual(["Nichols Capital", "Pub K Group"]);
    // the legend is grouped by company, each company with its own accounts
    const legend = page.getByTestId("calendar-legend-company");
    await expect(legend).toHaveCount(2);
    await expect(legend.nth(0)).toContainText("Nichols Capital");
    await expect(legend.nth(1)).toContainText("Pub K Group");
    // the toolbar and the view links stay in the group (the event panels' own "open in calendar" links go to the external calendar, an https address, and are not part of this check)
    for (const href of await page.locator('[data-testid="group-calendar"] a[href^="/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))) expect(href, href).toMatch(/^\/group\/calendar\?view=(day|week|month)&date=\d{4}-\d{2}-\d{2}$/);
    for (const view of ["Day", "Month"]) {
      await page.getByRole("navigation", { name: "Calendar view" }).getByRole("link", { name: view }).click();
      await expect(page).toHaveURL(new RegExp(`/group/calendar\\?view=${view.toLowerCase()}&date=`));
      await expect(page.getByTestId("group-calendar")).toBeVisible();
    }
    await page.waitForTimeout(3_000);
    expectReadOnly(seen);
  });

  test("23: a lane, a connection or an account in the address changes nothing (only view and date are read)", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    await page.goto("/group/calendar?view=week&lane=NL&conn=00000000-0000-4000-8000-000000000000&account=x%40example.test");
    await expect(page.getByTestId("calendar-legend")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("calendar-legend-company")).toHaveCount(2);
    await expect(page.locator("body")).not.toContainText("Nichols Law");
  });

  test("26: /group/messages renders; NC hides Messages (fixture modules) and PKG has no Teams set up in the seed, so the page shows its plain empty state: no row, no line, no company named, no POST", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    const seen = watch(page);
    await page.goto("/group/messages");
    await expect(page.getByRole("heading", { level: 1, name: "Teams" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("No messages to show")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("group-chat-row")).toHaveCount(0);
    await expect(page.getByTestId("group-lane-notice")).toHaveCount(0);
    // nothing on the page names NC (hidden) and nothing names PKG either (no Teams: no line)
    await expect(page.getByTestId("group-messages")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("Nichols Capital");
    await expect(page.locator("main")).not.toContainText("Pub K Group");
    await page.waitForTimeout(3_000);
    expectReadOnly(seen);
  });

  test("24: /group/inbox lists both companies' mail newest first, each row with its company chip, in the company Inbox's own row; a row's link opens in ITS company; a forged cursor key changes nothing; no POST, no Next-Action", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    const seen = watch(page);
    await page.goto("/group/inbox");
    await expect(page.getByRole("heading", { level: 1, name: "Mail" })).toBeVisible();
    const list = page.getByTestId("group-inbox-list");
    await expect(list).toBeVisible({ timeout: 60_000 });
    const rows = list.locator("li");
    expect(await rows.count()).toBeGreaterThanOrEqual(4);
    // the fixture's newest mail is NC 1 (0.5 h), then PKG 1 (1 h): newest first across the two companies
    await expect(rows.nth(0)).toContainText("Fixture NC 1");
    await expect(rows.nth(0).getByTestId("inbox-company-chip")).toHaveText("Nichols Capital");
    await expect(rows.nth(1)).toContainText("Fixture PKG 1");
    await expect(rows.nth(1).getByTestId("inbox-company-chip")).toHaveText("Pub K Group");
    // every row opens in its own company, and the chip says which one
    for (const row of await rows.all()) {
      const href = (await row.locator("a").first().getAttribute("href")) ?? "";
      const lane = (await row.getByTestId("inbox-company-chip").getAttribute("data-lane")) ?? "";
      expect(href, href).toMatch(new RegExp(`^/${lane}/inbox/[^/]+$`));
    }
    await expect(rows.nth(0).locator("a").first()).toHaveAttribute("href", "/NC/inbox/g311-nc1");
    await expect(rows.nth(1).locator("a").first()).toHaveAttribute("href", "/PKG/inbox/g311-pkg1");
    // no reply, no mark-read, no form: a read-only list
    await expect(page.locator("main form, main button")).toHaveCount(0);
    const before = await list.innerText();
    // forged keys: a company outside the group, one the person can open but that is not a member, group, lower case, and a malformed value for a member
    await page.goto("/group/inbox?c.NL=2026-11-01T00:00:00.000Z%7Cx&c.XX=2026-11-01T00:00:00.000Z%7Cx&c.group=2026-11-01T00:00:00.000Z%7Cx&c.nc=2026-11-01T00:00:00.000Z%7Cx&c.PKG=garbage");
    await expect(page.getByTestId("group-inbox-list")).toBeVisible({ timeout: 60_000 });
    expect(await page.getByTestId("group-inbox-list").innerText()).toBe(before);
    await expect(page.locator("main")).not.toContainText("Nichols Law");
    // a row opens the message in its own company
    await page.goto("/group/inbox");
    await page.getByTestId("group-inbox-list").locator("li").nth(0).locator("a").first().click();
    await expect(page).toHaveURL(/\/NC\/inbox\/g311-nc1$/);
    await page.waitForTimeout(2_000);
    expectReadOnly(seen);
  });

  test("24: the filters: Unread, Important and Still waiting are links in the group's own address; Still waiting lists no cursor", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    await page.goto("/group/inbox");
    const nav = page.getByRole("navigation", { name: "Filter mail" });
    await expect(nav.getByRole("link")).toHaveText(["All", "Unread", "Important", "Still waiting"]);
    await expect(nav.getByRole("link", { name: "Unread" })).toHaveAttribute("href", "/group/inbox?filter=unread");
    await nav.getByRole("link", { name: "Still waiting" }).click();
    await expect(page).toHaveURL(/\/group\/inbox\?view=waiting$/);
    await expect(page.getByRole("heading", { level: 1, name: "Mail" })).toBeVisible();
    await expect(page.getByTestId("group-inbox-older")).toHaveCount(0);
  });

  test("25: /group/finance shows ONE company (only PKG has QuickBooks in the fixture): its four figure cards, 'book balance', the caption, no total, and no row or text for NC; no POST, no Next-Action", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    const seen = watch(page);
    await page.goto("/group/finance");
    await expect(page.getByRole("heading", { level: 1, name: /Finance/ })).toBeVisible();
    const cols = page.getByTestId("group-finance-company");
    await expect(cols).toHaveCount(1, { timeout: 60_000 });
    await expect(cols.first()).toHaveAttribute("data-lane", "PKG");
    await expect(cols.first().getByRole("heading", { level: 2 })).toHaveText("Pub K Group");
    await expect(cols.first().getByRole("heading", { level: 3 })).toHaveText(["Cash", "Accounts receivable", "Bills due in 14 days", "Net income"]);
    await expect(cols.first()).toContainText(/book balance/i);
    await expect(page.getByTestId("money-caption")).toHaveText("By company. Not a group total. Only companies whose finance you can see are listed.");
    // links into the company's own pages
    for (const seg of ["finance", "finance/receivables", "finance/weekly", "finance/cash"]) await expect(cols.first().locator(`a[href="/PKG/${seg}"]`)).toHaveCount(1);
    await expect(page.locator("main")).not.toContainText("Nichols Capital");
    await expect(page.locator("main")).not.toContainText(/sum of|total of/i);
    await expect(page.getByTestId("money-sum-row")).toHaveCount(0);
    // the period toggle stays in the group and applies to the (one) company
    await page.getByTestId("finance-period").getByRole("link", { name: "Year to date" }).click();
    await expect(page).toHaveURL(/\/group\/finance\?period=ytd$/);
    await expect(page.getByTestId("group-finance-company")).toHaveCount(1);
    await expect(page.getByTestId("group-finance-company").first()).toContainText("Year to date");
    await page.waitForTimeout(3_000);
    expectReadOnly(seen);
  });

  test("10.3: the side menu has Messages (Mail, Teams, Messages), Calendar, Finance and Contacts as group pages (under /group; Finance because PKG shows it), and no company-only page", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    await page.goto("/group");
    const menu = page.getByRole("navigation", { name: "Main" });
    // the optional entries join after the shell is drawn (T-325): wait for them
    await expect(menu.getByRole("link", { name: "Finance" })).toBeVisible({ timeout: 30_000 });
    // T-346: the group "Messages" is closed on Home; the person opens it (native details)
    const group = menu.locator("details[data-slot=nav-group]");
    await expect(group).toHaveCount(1);
    expect(await group.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    await group.locator("summary").click();
    await expect(group.getByRole("link")).toHaveText(["Mail", "Teams", "Messages"]);
    const links = (await menu.getByRole("link").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    expect(links).toEqual(["Home", "Mail", "Teams", "Messages", "Calendar", "Finance", "Contacts"]);
    for (const forbidden of ["Approvals", "Projects", "Settings", "Claude"]) expect(links, forbidden).not.toContain(forbidden);
    await expect(menu.getByRole("link", { name: "Mail" })).toHaveAttribute("href", "/group/inbox");
    await expect(menu.getByRole("link", { name: "Teams" })).toHaveAttribute("href", "/group/messages");
    await expect(menu.getByRole("link", { name: "Messages", exact: true })).toHaveAttribute("href", "/group/texts");
    await expect(menu.getByRole("link", { name: "Calendar" })).toHaveAttribute("href", "/group/calendar");
    await expect(menu.getByRole("link", { name: "Finance" })).toHaveAttribute("href", "/group/finance");
  });

  test("10.4: on the phone the tabs are Home, Messages, Calendar and More, and More lists Finance and Contacts (no Teams row)", async ({ page }) => {
    test.skip(isDesktop(), "phone layout, run on the iphone project");
    await page.goto("/group");
    const tabs = page.getByRole("navigation", { name: "Tabs" });
    await expect(tabs.getByRole("link", { name: "Calendar" })).toBeVisible({ timeout: 30_000 });
    await expect(tabs.getByRole("link")).toHaveText(["Home", "Messages", "Calendar", "More"]);
    await expect(tabs.getByRole("link", { name: "Messages" })).toHaveAttribute("href", "/group/inbox");
    await expect(tabs.getByRole("link", { name: "Calendar" })).toHaveAttribute("href", "/group/calendar");
    await page.goto("/group/more");
    const more = page.getByRole("list", { name: "Group pages" });
    await expect(more.getByRole("link", { name: "Finance" })).toHaveAttribute("href", "/group/finance");
    await expect(more.getByRole("link", { name: "Contacts" })).toHaveAttribute("href", "/group/contacts");
    await expect(more.getByRole("link", { name: "Messages" })).toHaveCount(0);
    await expect(more.getByRole("link", { name: "Teams" })).toHaveCount(0);
  });
  test("T-346: /group/texts is the Messages placeholder; the group's Messages entry is open on Mail, Teams and Messages with the matching one selected, and the phone switch uses /group links", async ({ page }) => {
    await page.goto("/group/texts");
    await expect(page.getByRole("heading", { level: 1, name: "Messages" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Messages are not set up yet")).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Pub K Group");
    if (isDesktop()) {
      const menu = page.getByRole("navigation", { name: "Main" });
      await expect(menu.getByRole("link", { name: "Finance" })).toBeVisible({ timeout: 30_000 });
      const group = menu.locator("details[data-slot=nav-group]");
      expect(await group.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
      await expect(group.locator('a[aria-current="page"]')).toHaveText(["Messages"]);
      for (const [name, path] of [["Mail", "/group/inbox"], ["Teams", "/group/messages"]] as const) {
        await group.getByRole("link", { name, exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`${path}(\\?.*)?$`), { timeout: 30_000 });
        await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({ timeout: 60_000 });
        await expect(group.locator('a[aria-current="page"]')).toHaveText([name]);
      }
    } else {
      const sw = page.locator("nav[data-slot=group-switch]");
      await expect(sw.getByRole("link", { name: "Messages", exact: true })).toHaveAttribute("href", "/group/texts", { timeout: 30_000 });
      await expect(sw.getByRole("link", { name: "Mail" })).toHaveAttribute("href", "/group/inbox");
      await expect(sw.getByRole("link", { name: "Teams" })).toHaveAttribute("href", "/group/messages");
      await expect(sw.locator('a[aria-current="page"]')).toHaveText(["Messages"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  });

  test("T-325 M1: nothing in the menu or the tab bar moves or changes width when the optional entries arrive (sampled from the first paint to the settled state)", async ({ page }) => {
    // Samples the geometry on every animation frame and every DOM change, from before the page's own script runs. Contacts' top (menu) and every tab's width (tab bar) must be the same in every sample taken
    // once the slot exists, and the slot count must not change; a jump would show as two different values.
    await page.addInitScript(() => {
      type Sample = { contactsTop: number | null; menuRows: number; tabWidths: number[] };
      const samples: Sample[] = [];
      (window as unknown as { __navSamples: Sample[] }).__navSamples = samples;
      const take = () => {
        const menu = document.querySelector('nav[aria-label="Main"]');
        const tabs = document.querySelector('nav[aria-label="Tabs"]');
        if (!menu || !tabs) return;
        // A streamed Suspense boundary leaves a <template> marker as a child until it settles: it is not an entry. A sample taken before the page's styles apply (nothing laid out yet) is skipped.
        const rows = [...menu.children].filter((c) => c.tagName !== "TEMPLATE");
        const slots = [...tabs.children].filter((c) => c.tagName !== "TEMPLATE");
        const menuBox = menu.getBoundingClientRect();
        const tabBox = tabs.getBoundingClientRect();
        if (menuBox.width === 0 && tabBox.width === 0) return;
        if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => !(l as HTMLLinkElement).sheet)) return; // the styles have not applied yet
        const contacts = menu.querySelector('a[href="/group/contacts"]');
        samples.push({ contactsTop: contacts && menuBox.width > 0 ? Math.round(contacts.getBoundingClientRect().top) : null, menuRows: rows.length, tabWidths: slots.map((c) => Math.round(c.getBoundingClientRect().width)) });
      };
      new MutationObserver(take).observe(document, { childList: true, subtree: true });
      const loop = () => { take(); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    await page.goto("/group", { waitUntil: "commit" });
    const nav = page.getByRole("navigation", { name: isDesktop() ? "Main" : "Tabs" });
    await expect(nav.getByRole("link", { name: "Calendar" })).toBeVisible({ timeout: 60_000 }); // the settled optional entry (Mail sits in the closed Messages group on /group)
    await page.waitForTimeout(1_500);
    const samples = await page.evaluate(() => (window as unknown as { __navSamples: { contactsTop: number | null; menuRows: number; tabWidths: number[] }[] }).__navSamples);
    expect(samples.length).toBeGreaterThan(1);
    // The distinct consecutive samples, kept in every failure message so a jump can be read off.
    const trail = JSON.stringify(samples.filter((x, i) => i === 0 || JSON.stringify(x) !== JSON.stringify(samples[i - 1])));
    test.info().annotations.push({ type: "nav-samples", description: trail });
    if (isDesktop()) {
      const tops = new Set(samples.map((x) => x.contactsTop).filter((t) => t !== null));
      expect([...tops], `Contacts stays at one top ${trail}`).toHaveLength(1);
      expect(new Set(samples.map((x) => x.menuRows)).size, "the menu has one row count from the first sample").toBe(1);
    } else {
      expect(new Set(samples.map((x) => x.tabWidths.length)).size, `the tab bar has one slot count from the first sample ${trail}`).toBe(1);
      for (let i = 0; i < (samples[0]?.tabWidths.length ?? 0); i++) expect(new Set(samples.map((x) => x.tabWidths[i])).size, `tab ${i} keeps its width`).toBe(1);
    }
  });
});
