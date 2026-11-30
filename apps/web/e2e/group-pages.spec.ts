// T-312 and T-315 (docs/specs/group-view.md 16 tests 23 and 26, 10.3, 10.4) in a browser, against the LOCAL stack with the SYNTHETIC two-company fixture. WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/group-pages.spec.ts pnpm e2e:brain --project=desktop   (and --project=iphone for the tabs and More)
// Same switches, skip rule and session helper as group-home.spec.ts. The fixture has calendar events in both companies (today: a shared board sync in both with the same meeting link, a PKG pricing call and an NC
// lender call that overlap), and NO Teams connection: the Messages page can only honestly show each company's connect state.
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

  test("26: /group/messages renders; with no Teams connection each company shows its own connect state linking to its own Messages page, no row from nowhere, no POST", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    const seen = watch(page);
    await page.goto("/group/messages");
    await expect(page.getByRole("heading", { level: 1, name: "Messages" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("group-messages")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("group-chat-row")).toHaveCount(0);
    // NC hides Messages in the fixture (modules comms and calendar only): it is absent and unnamed. PKG has no Teams connection in the seed: the page shows its state.
    await expect(page.locator("body")).not.toContainText("Nichols Capital");
    const notices = page.getByTestId("group-lane-notice");
    const links = await notices.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    for (const l of links) expect(l, l ?? "").toMatch(/^\/PKG\/messages/);
    await page.waitForTimeout(3_000);
    expectReadOnly(seen);
  });

  test("10.3: the side menu has Calendar and Messages as group pages (under /group), and no company-only page", async ({ page }) => {
    test.skip(!isDesktop(), "content checks run once, on the desktop project");
    await page.goto("/group");
    const menu = page.getByRole("navigation", { name: "Main" });
    const links = (await menu.getByRole("link").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    expect(links).toEqual(expect.arrayContaining(["Home", "Calendar", "Contacts", "Messages"]));
    for (const forbidden of ["Inbox", "Finance", "Approvals", "Projects", "Settings", "Claude"]) expect(links, forbidden).not.toContain(forbidden);
    await expect(menu.getByRole("link", { name: "Calendar" })).toHaveAttribute("href", "/group/calendar");
    await expect(menu.getByRole("link", { name: "Messages" })).toHaveAttribute("href", "/group/messages");
  });

  test("10.4: on the phone the tabs are Home, Calendar and More, and More lists Messages", async ({ page }) => {
    test.skip(isDesktop(), "phone layout, run on the iphone project");
    await page.goto("/group");
    const tabs = page.getByRole("navigation", { name: "Tabs" });
    await expect(tabs.getByRole("link")).toHaveText(["Home", "Calendar", "More"]);
    await expect(tabs.getByRole("link", { name: "Calendar" })).toHaveAttribute("href", "/group/calendar");
    await page.goto("/group/more");
    await expect(page.getByRole("list", { name: "Group pages" }).getByRole("link", { name: "Messages" })).toHaveAttribute("href", "/group/messages");
  });
});
