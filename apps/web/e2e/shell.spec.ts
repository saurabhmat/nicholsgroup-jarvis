// T-023 in the browser: the app shell, the company switcher and the lane in the URL, on desktop and iPhone viewports.
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { completeMfa, expectLaneHome, nextTotpWindow, signInWithEmailCode } from "./helpers";
import { clearMailbox } from "./mailpit";
import { personas } from "./personas";

const AXE = readFileSync(path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js"), "utf8");
/** axe on the whole page (WCAG 2 A/AA); fails with the rule ids and the first nodes (as e2e/onboarding.spec.ts). */
async function expectNoAxeViolations(page: Page): Promise<void> {
  await page.addScriptTag({ content: AXE });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: unknown) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }> } }).axe;
    const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target) }));
  });
  expect(violations).toEqual([]);
}
const setTheme = (page: Page, theme: "light" | "dark") => page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

// T-235 part 5 review: the four main pages fit a 390 px phone (no sideways scroll). The phone project's member is finance_operator,
// who can open Mail, Finance, Approvals and Settings (the first three are visited by the test above; Settings by settings-google.spec.ts).
test("phone: Settings, Approvals, Finance and Mail do not scroll sideways at 390 px", async ({ page }, info) => {
  test.skip(info.project.name === "desktop", "phone viewport only");
  const { member } = personas(info);
  await clearMailbox();
  await signInWithEmailCode(page, member);
  await nextTotpWindow(page);
  await completeMfa(page, member);
  await expectLaneHome(page);
  for (const [path, heading] of [
    ["settings", /Settings/],
    ["approvals", /Approvals/],
    ["finance", /Finance/],
    ["inbox", /Mail/],
  ] as const) {
    await page.goto(`/PKG/${path}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toContainText(heading, { timeout: 30_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${path} scrolls sideways`).toBe(true);
  }
});

test("a member sees the shell, a switcher with only the allowed lane, and a 404 for any other lane", async ({ page, isMobile }, info) => {
  const { member } = personas(info);
  await clearMailbox();
  await signInWithEmailCode(page, member);
  await nextTotpWindow(page);
  await completeMfa(page, member);
  await expectLaneHome(page);

  const switcher = page.locator("[data-slot=lane-switcher]:visible");
  await expect(switcher).toHaveCount(1);
  await expect(switcher).toContainText("Pub K Group");
  await expect(page.getByText("Ask Pub K")).toHaveCount(0);
  await expect(page.getByText("All companies")).toHaveCount(0);

  if (isMobile) {
    const tabs = page.getByRole("navigation", { name: "Tabs" });
    await expect(tabs.getByRole("link")).toHaveText(["Home", "Messages", "Calendar", "Claude", "More"]); // T-271, T-346
    await tabs.getByRole("link", { name: "Messages" }).click();
  } else {
    const menu = page.getByRole("navigation", { name: "Main" });
    // T-346: the Messages disclosure is closed on Home and role queries skip the content of a closed details: first the list without its three pages, then open it
    await expect(menu.getByRole("link")).toHaveText(["Home", "Calendar", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Settings"]); // T-271: one menu for every company; Get started, Approvals and Assistant are opened from Settings
    await menu.locator("details[data-slot=nav-group] > summary").click(); // Mail sits under the Messages disclosure
    await expect(menu.getByRole("link")).toHaveText(["Home", "Mail", "Teams", "Messages", "Calendar", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Settings"]);
    await menu.getByRole("link", { name: "Mail" }).click();
  }
  await expect(page).toHaveURL(/\/PKG\/inbox$/, { timeout: 30_000 }); // first visit compiles the route in next dev
  await expect(page.getByRole("heading", { name: "Mail", level: 1 })).toBeVisible();
  await expect(page.getByText("Sample data")).toHaveCount(0);
  await expect(page.locator("[data-slot=page-eyebrow]:visible")).toContainText("Pub K Group"); // from the lane record

  // Page structure per the signed-off prototype (D-20): shared header, sections as empty states, no figures.
  await page.goto("/PKG/finance");
  await expect(page.getByRole("heading", { name: "Finance at a glance", level: 1 })).toBeVisible();
  // The period choice is a navigation of four links since T-333 ("Last month" was added; each period has its own address).
  const period = page.getByRole("navigation", { name: "Period" });
  await expect(period.getByRole("link")).toHaveText(["This week (Sat–Fri)", "Month to date", "Last month", "Year to date"]);
  for (const title of ["Receivables aging", "Cash by account"]) {
    await expect(page.getByRole("heading", { name: title, level: 2 })).toBeVisible();
  }
  for (const title of ["Subscriptions", "Controls", "Reports"]) await expect(page.getByRole("heading", { name: title, level: 2 })).toHaveCount(0);
  await expect(page.getByText("Book balance").first()).toBeVisible();
  await period.getByRole("link", { name: "Year to date" }).click();
  await expect(period.getByRole("link", { name: "Year to date" })).toHaveAttribute("aria-current", "page");

  await page.goto("/PKG/approvals");
  await expect(page.getByRole("heading", { name: "Approvals waiting for you", level: 1 })).toBeVisible();
  await expect(page.getByText("Nothing is sent or changed until you approve it")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Waiting for you", level: 2 })).toBeVisible();
  await expect(page.locator("[data-slot=side-menu], [data-slot=tab-bar]").getByLabel(/pending/)).toHaveCount(0); // no badge without a count

  await page.goto("/PKG");
  await expect(page.getByRole("heading", { name: /^Good (morning|afternoon|evening)/, level: 1 })).toBeVisible();
  // T-237 part E: the calendar card's heading reads "Today" (its region keeps the name "Today's calendar").
  for (const title of ["Needs your attention", "Today"]) {
    await expect(page.getByRole("heading", { name: title, level: 2, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("region", { name: "Today's calendar" })).toBeVisible();
  // T-235 part 5: news off and no project board are slim one-line cards (labelled regions, no heading).
  await expect(page.getByRole("region", { name: "GovCon news" })).toContainText("GovCon news is off");
  await expect(page.getByRole("region", { name: "Tasks at a glance" })).toContainText("No task board connected");
  await expect(page.getByRole("button", { name: /Next 7 days/ })).toHaveAttribute("aria-expanded", "false"); // T-234: collapsed by default
  // T-345 (D-102 (a)): Home draws no QuickBooks figure row and no Connect QuickBooks tile, on either device.
  await expect(page.getByTestId("kpi-tile")).toHaveCount(0);
  await expect(page.getByTestId("kpi-connect")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Ask Jarvis" })).toHaveAttribute("href", "/PKG/assistant");
  if (isMobile) {
    const band = page.locator("[data-slot=mobile-header]");
    await expect(band).toContainText("Pub K Group");
    await expect(band).toContainText(/Good (morning|afternoon|evening)/);
    for (const link of await page.getByRole("navigation", { name: "Tabs" }).getByRole("link").all()) {
      await expect(link.locator("svg[aria-hidden=true]")).toHaveCount(1);
    }
    await expect(page.getByText(/‹/)).toHaveCount(0); // no back link on tab pages
  }

  // Owner of every seeded lane, but only PKG is enabled: another lane's URL is a 404, same as an unknown lane.
  for (const lane of ["APK", "NL", "ZZZ"]) {
    const res = await page.goto(`/${lane}/finance`);
    expect(res?.status(), lane).toBe(404);
    await expect(page.getByText("Page not found")).toBeVisible();
    await expect(page.getByText("Pub K Group")).toHaveCount(0);
  }
});

test("a user in no lane is not shown PKG and its URL is a 404", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the outsider persona is enrolled once per run");
  await signInWithEmailCode(page, "outsider@example.test");
  await nextTotpWindow(page);
  await completeMfa(page, "outsider@example.test");
  await expect(page.getByText("no company access")).toBeVisible();
  const res = await page.goto("/PKG");
  expect(res?.status()).toBe(404);
  await expect(page.getByText("Pub K Group")).toHaveCount(0);
});

// T-230 A: a menu click shows the page skeleton at once (the layout and menu stay), even when the server is slow.
// T-356: this case used to assert "within 300 ms". On the build server (one core shared by the browser, the app and the database) the same click measured 346 to 1,023 ms, before and after unrelated changes, and
// the case passed about one run in four: it measured the machine's load, not the page. What T-230 promises is an ORDER, and that is what is asserted now: the skeleton is on the screen while the page's own
// request is still being held (so it came from the prefetched loading boundary and did not wait for the server), and the menu stays. The measured time is kept as an annotation, not as a limit.
test("a sidebar click shows the skeleton before the page's own request is answered (the request is held for 4 s)", async ({ page, isMobile }, info) => {
  test.skip(isMobile, "the side menu is desktop; the tab bar uses the same links and loading boundaries");
  const { member } = personas(info);
  let prefetched = false; // the menu link's prefetch of the Calendar loading boundary has been answered
  page.on("response", (r) => {
    if (/\/PKG\/calendar/.test(r.url()) && r.request().headers()["next-router-prefetch"]) prefetched = true;
  });
  await clearMailbox();
  await signInWithEmailCode(page, member);
  await nextTotpWindow(page);
  await completeMfa(page, member);
  await expectLaneHome(page);
  const menu = page.getByRole("navigation", { name: "Main" });
  await expect(menu.getByRole("link", { name: "Calendar" })).toBeVisible();
  await expect.poll(() => prefetched, { timeout: 15_000 }).toBe(true);

  // Hold the page's own (non-prefetch) request for 4 s: what shows meanwhile is the loading boundary, not the old page.
  let held = 0; // the page's own requests that were held
  let released = 0; // ... and let go again
  await page.route(/\/PKG\/calendar/, async (route) => {
    const h = route.request().headers();
    if (h["rsc"] && !h["next-router-prefetch"]) {
      held += 1;
      await new Promise((r) => setTimeout(r, 4000));
      released += 1;
    }
    await route.continue();
  });
  await page.evaluate(() => {
    const w = window as unknown as { __skel: { click: number | null; skel: number | null } };
    w.__skel = { click: null, skel: null };
    document.addEventListener("click", () => (w.__skel.click = performance.now()), { capture: true, once: true });
    const tick = () => {
      if (w.__skel.skel === null && w.__skel.click !== null && document.querySelector("[data-testid=page-skeleton]")) w.__skel.skel = performance.now();
      if (w.__skel.skel === null) requestAnimationFrame(tick);
    };
    tick();
  });
  await menu.getByRole("link", { name: "Calendar" }).click();
  await page.waitForFunction(() => (window as unknown as { __skel: { skel: number | null } }).__skel.skel !== null, undefined, { timeout: 3_500 });
  expect(released, "the skeleton is shown while the page's own request is still held").toBe(0);
  const { click, skel } = await page.evaluate(() => (window as unknown as { __skel: { click: number; skel: number } }).__skel);
  info.annotations.push({ type: "skeleton-ms", description: String(Math.round(skel - click)) });
  await expect(page.getByTestId("page-skeleton")).toBeVisible(); // still loading: the menu is still there
  await expect(menu).toBeVisible();
  await expect.poll(() => held, { message: "the page's own request was really held (otherwise the order above proves nothing)" }).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: "Calendar", level: 1 })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("page-skeleton")).toHaveCount(0);
});

// T-346 (D-103 (b)): "Messages" in the menu with Mail, Teams and Messages under it, on desktop, on the phone and in the group view. WRITTEN, NOT RUN by the builder: the lead runs Playwright.
// The pages stream (Suspense): the checks wait for the page's own heading and read links inside their container.
test("Messages menu: the disclosure, the three pages, the phone tab and switch, no Teams row under More, and the same under /group", async ({ page, isMobile }, info) => {
  const { member } = personas(info);
  await clearMailbox();
  await signInWithEmailCode(page, member);
  await nextTotpWindow(page);
  await completeMfa(page, member);
  await expectLaneHome(page);
  const settled = async () => {
    // wait until no streamed boundary is left (see attentionSettled in e2e/group-session.ts)
    await expect(page.locator('template[id^="B:"]')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('div[hidden][id^="S:"]')).toHaveCount(0, { timeout: 30_000 });
  };

  if (!isMobile) {
    const menu = page.getByRole("navigation", { name: "Main" });
    const group = menu.locator("details[data-slot=nav-group]");
    await expect(group).toHaveCount(1);
    expect(await group.evaluate((e) => (e as HTMLDetailsElement).open), "closed on Home").toBe(false);
    await group.locator("summary").click(); // the summary opens the disclosure
    expect(await group.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    await expect(group.getByRole("link")).toHaveText(["Mail", "Teams", "Messages"]);
    for (const [name, path] of [["Mail", "/PKG/inbox"], ["Teams", "/PKG/messages"], ["Messages", "/PKG/texts"]] as const) {
      if (!(await group.evaluate((e) => (e as HTMLDetailsElement).open))) await group.locator("summary").click();
      await group.getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path}(\\?.*)?$`), { timeout: 30_000 });
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({ timeout: 30_000 });
      expect(await group.evaluate((e) => (e as HTMLDetailsElement).open), `${path}: the group is open`).toBe(true);
      await expect(group.locator('a[aria-current="page"]')).toHaveText([name]); // the selected leaf only
      await expect(group.locator("summary")).not.toHaveAttribute("aria-current", /.+/);
      await settled();
    }
    // a mail opened from the list keeps Mail selected (the address /PKG/inbox/<id>)
    await page.goto("/PKG/inbox");
    await settled();
    const first = page.locator('main a[href^="/PKG/inbox/"]').first();
    if ((await first.count()) > 0) {
      await first.click();
      await expect(page).toHaveURL(/\/PKG\/inbox\/[A-Za-z0-9_-]+/, { timeout: 30_000 });
      await expect(page.locator('nav[aria-label="Main"] a[aria-current="page"]')).toHaveText(["Mail"]);
    }
    // another page closes it again
    await page.goto("/PKG/calendar");
    expect(await page.locator("details[data-slot=nav-group]").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    // axe: the group closed (Calendar) and open (Mail), light and dark
    for (const p of ["/PKG/calendar", "/PKG/inbox"]) {
      await page.goto(p);
      await settled();
      await expectNoAxeViolations(page);
      await setTheme(page, "dark");
      await expectNoAxeViolations(page);
      await setTheme(page, "light");
    }
  } else {
    const tabs = page.getByRole("navigation", { name: "Tabs" });
    await expect(tabs.getByRole("link", { name: "Messages" })).toHaveAttribute("href", "/PKG/inbox");
    for (const [name, path] of [["Mail", "/PKG/inbox"], ["Teams", "/PKG/messages"], ["Messages", "/PKG/texts"]] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toContainText(name, { timeout: 30_000 });
      await expect(tabs.getByRole("link", { name: "Messages" })).toHaveAttribute("aria-current", "page");
      const sw = page.getByRole("navigation", { name: "Messages" }).and(page.locator("[data-slot=group-switch]"));
      await expect(sw.getByRole("link")).toHaveText(["Mail", "Teams", "Messages"]);
      await expect(sw.locator('a[aria-current="page"]')).toHaveText([name]);
      for (const l of await sw.getByRole("link").all()) expect(Math.round((await l.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${path} scrolls sideways`).toBe(true);
      await settled();
    }
    // the mail open full screen has no switch
    await page.goto("/PKG/inbox");
    await settled();
    const first = page.locator('main a[href^="/PKG/inbox/"]').first();
    if ((await first.count()) > 0) {
      await first.click();
      await expect(page).toHaveURL(/\/PKG\/inbox\/[A-Za-z0-9_-]+/, { timeout: 30_000 });
      await expect(page.locator("[data-slot=group-switch]")).toHaveCount(0);
    }
    await page.goto("/PKG/more");
    const more = page.locator("main");
    await expect(more.getByRole("link", { name: "Teams" })).toHaveCount(0);
    await expect(more.getByRole("link", { name: "Messages" })).toHaveCount(0);
  }
});
