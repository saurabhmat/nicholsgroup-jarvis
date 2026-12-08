// T-349, stage 1 (the spike): the Mail page keeps its LIST mounted and scrolled when a mail opens beside it. WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_SPECS=e2e/mail-pane.spec.ts pnpm e2e:brain --project=desktop
// What it decides (spec docs/specs/interface-round-2.md 3.3): on a client navigation to /PKG/inbox/<id> only the @reader slot changes, so the list's DOM node survives (same element, a property set from
// the test is still there), the list pane's scrollTop is unchanged, and Back returns to the empty pane with the list still there. It also records whether Next 16 passes `searchParams` to default.tsx.
// Seeds 50 synthetic mails (example.test only, fixed times) on a synthetic Google connection of the owner's and removes them again. The body read has no provider locally: the pane shows its
// "could not be loaded" state under the mail's header, which is enough here (the header and subject are what the pane is asked to show).
import { expect, test, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { aal2Cookie } from "./api-session";
import { OWNER, makeSignIn } from "./group-session";

const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");
test.setTimeout(240_000);

const CID = "00000000-0000-4000-8000-000000349001";
const COUNT = 50;
const OPEN_N = 30; // the 30th row, far enough down that the list has to be scrolled to it
const id = (n: number) => `t349-${String(n).padStart(2, "0")}`;
const subject = (n: number) => `Spike T-349 mail ${String(n).padStart(2, "0")}`;

const cleanup = () =>
  sql(`delete from comms.message_index where connection_id = '${CID}';
       delete from core.connections where id = '${CID}';`);

test.describe.configure({ mode: "serial" });
test.beforeAll(() => {
  cleanup();
  sql(`insert into core.connections (id, lane_id, provider, external_account_id, status, features, last_sync_at, owner_user_id)
       select '${CID}'::uuid, 'PKG', 'google', 't349@example.test', 'active', '{}', timestamptz '2026-11-30 12:00:00+00', (select id from auth.users where email = '${OWNER}');
       insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
       select 'PKG', '${CID}', 'google', 't349-' || lpad(g::text, 2, '0'), 't349t-' || lpad(g::text, 2, '0'), 'ann@alpha.example.test', 'Ann (Alpha Co)', '[{"address":"t349@example.test"}]',
              'Spike T-349 mail ' || lpad(g::text, 2, '0'), timestamptz '2026-11-30 12:00:00+00' - (g || ' minutes')::interval, false, g % 2 = 0, '{INBOX}', true, 'INBOX'
       from generate_series(1, ${COUNT}) g;`);
});
test.afterAll(cleanup);
test.beforeEach(async ({ context }, info) => {
  test.skip(info.project.name !== "desktop", "the spike is the desktop two-pane case");
  await signInAs(context, OWNER);
});

/** The page has finished streaming: no boundary pending, no streamed part waiting to be swapped in (see attentionSettled in group-session.ts). */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelector('template[id^="B:"]') === null && document.querySelector('div[hidden][id^="S:"]') === null, undefined, { timeout: 60_000 });
}

async function openList(page: Page, query = ""): Promise<void> {
  await page.goto(`/PKG/inbox${query}`);
  await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
}

/** The list lives in the `children` slot: after a hard load of a mail (default.tsx) and a later Close (page.tsx) an earlier copy of it may be kept in the page, hidden: always the visible one. */
const listUl = (page: Page) => page.locator('[data-testid="inbox-list"]:visible');
const listPane = (page: Page) => page.getByTestId("inbox-list-pane");
/** Next 16 keeps the PREVIOUS route's slot in the page, hidden (React Activity): anything that lives in the pane is looked up among the VISIBLE elements only, and never counted. */
const readerEmpty = (page: Page) => page.locator('[data-testid="inbox-reader-empty"]:visible');
// T-365: a row click draws the mail's header from the row at once (`mail-opening`), before the address has changed. "The mail is in the pane" therefore means the SERVER's pane (`mail-pane`), never that placeholder.
const paneText = (page: Page, text: string) => page.locator('[data-testid="inbox-reader-pane"]:visible [data-testid="mail-pane"]').getByText(text).first();
const rowLink = (page: Page, n: number) => listUl(page).locator(`a[href*="/${id(n)}"]`);

test("(a) a row click opens the mail in the pane; the list node, its scroll and the query survive", async ({ page }) => {
  await page.goto("/PKG/inbox");
  await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
  expect(await listUl(page).locator("li").count()).toBeGreaterThanOrEqual(COUNT);
  await expect(readerEmpty(page)).toHaveText("Select a mail to read it.");

  const link = rowLink(page, OPEN_N);
  await link.scrollIntoViewIfNeeded();
  const before = await listPane(page).evaluate((el) => el.scrollTop);
  expect(before, "the list pane is scrolled down").toBeGreaterThan(100);
  // Marks set as PROPERTIES from the test: React never writes them, so they survive only if the element itself survives.
  await listUl(page).evaluate((el) => ((el as unknown as { __t349: string }).__t349 = "list-node"));
  await listPane(page).evaluate((el) => ((el as unknown as { __t349: string }).__t349 = "pane-node"));

  await link.click();
  await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${id(OPEN_N)}$`));
  await expect(page.getByTestId("inbox-reader-pane").getByText(subject(OPEN_N)).first()).toBeVisible({ timeout: 60_000 });
  await settled(page);

  expect(await listUl(page).evaluate((el) => (el as unknown as { __t349?: string }).__t349), "the list's own element is still the one in the page").toBe("list-node");
  expect(await listPane(page).evaluate((el) => (el as unknown as { __t349?: string }).__t349)).toBe("pane-node");
  const after = await listPane(page).evaluate((el) => el.scrollTop);
  expect(Math.abs(after - before), `scrollTop ${String(before)} -> ${String(after)}`).toBeLessThanOrEqual(2);
  await expect(rowLink(page, OPEN_N)).toHaveAttribute("aria-current", "true");
  // Next 16 with cacheComponents keeps the previous route's slot in the page, hidden (React Activity), so the empty pane may still be an element: what counts is that nobody can see it.
  await expect(readerEmpty(page)).toHaveCount(0);
  await expect(page.getByTestId("inbox-frame")).toHaveAttribute("data-open", "true");
});

test("(a2) the row link keeps the list's query (filter, not the cursor)", async ({ page }) => {
  await openList(page, "?filter=important");
  const link = rowLink(page, 10); // even: important
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${id(10)}\\?filter=important$`));
  await expect(page.getByTestId("inbox-reader-pane").getByText(subject(10)).first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
  expect(await listUl(page).locator("li").count(), "the list is still the Important list (25 rows)").toBe(COUNT / 2);
});

test("(b) browser Back: the empty pane, and the list node and scroll are still there", async ({ page }) => {
  await openList(page);
  const link = rowLink(page, OPEN_N);
  await link.scrollIntoViewIfNeeded();
  const before = await listPane(page).evaluate((el) => el.scrollTop);
  await listUl(page).evaluate((el) => ((el as unknown as { __t349: string }).__t349 = "list-node"));
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${id(OPEN_N)}$`));
  await expect(page.getByTestId("inbox-reader-pane").getByText(subject(OPEN_N)).first()).toBeVisible({ timeout: 60_000 });
  await settled(page);

  await page.goBack();
  await expect(page).toHaveURL(/\/PKG\/inbox$/);
  await expect(readerEmpty(page)).toHaveText("Select a mail to read it.", { timeout: 30_000 });
  await settled(page);
  expect(await listUl(page).evaluate((el) => (el as unknown as { __t349?: string }).__t349)).toBe("list-node");
  const after = await listPane(page).evaluate((el) => el.scrollTop);
  expect(Math.abs(after - before), `scrollTop ${String(before)} -> ${String(after)}`).toBeLessThanOrEqual(2);
  await expect(page.getByTestId("inbox-frame")).toHaveAttribute("data-open", "false");
});

test("(c) a hard load of /PKG/inbox/<id>: the list (first page of All) and the mail; default.tsx gets the address's query", async ({ page }, info) => {
  await page.goto(`/PKG/inbox/${id(5)}`);
  await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("inbox-reader-pane").getByText(subject(5)).first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
  expect(await listUl(page).locator("li").count()).toBeGreaterThanOrEqual(COUNT);
  await expect(page.getByTestId("inbox-frame")).toHaveAttribute("data-open", "true");

  // Does Next 16 hand the address's query to default.tsx? With ?filter=important, the Important list has 25 rows (All has 50).
  await page.goto(`/PKG/inbox/${id(6)}?filter=important`);
  await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("inbox-reader-pane").getByText(subject(6)).first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
  const rows = await listUl(page).locator("li").count();
  info.annotations.push({ type: "default.tsx gets searchParams", description: `list rows with ?filter=important on a hard load: ${String(rows)}` });
  // The spike found that Next 16 passes searchParams to default.tsx; the list uses them (spec 3.3).
  expect(rows, "default.tsx got the address's query: the Important list").toBe(COUNT / 2);
});

test("(d) a filter link while a mail is open: the list is re-rendered for the filter and the pane is empty again", async ({ page }) => {
  await openList(page);
  const link = rowLink(page, 4);
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${id(4)}$`));
  await expect(page.getByTestId("inbox-reader-pane").getByText(subject(4)).first()).toBeVisible({ timeout: 60_000 });
  await settled(page);

  await page.getByRole("navigation", { name: "Filter mail" }).getByRole("link", { name: "Important" }).click();
  await expect(page).toHaveURL(/\/PKG\/inbox\?filter=important$/);
  await expect(readerEmpty(page)).toHaveText("Select a mail to read it.", { timeout: 30_000 });
  await settled(page);
  await expect(listUl(page).locator("li")).toHaveCount(COUNT / 2);
  // the earlier mail's pane may still be in the page, hidden (see above): what counts is that nobody can see it
  // getByText also matches text inside a HIDDEN earlier slot (the container itself is visible), so count only what is visible.
  await expect(page.locator('[data-testid="inbox-reader-pane"]:visible').getByText(subject(4)).filter({ visible: true })).toHaveCount(0);
});

// ---- Stage 2 (T-349): acceptance tests 1 to 5 and 15 of spec 3.8, and the cross-lane case 1 of 3.6. WRITTEN, NOT RUN by the builder.
// Both widths run in the desktop project (the phone width is a viewport of 375 px, not the iPhone project: the sign-in here is by API cookie and needs no device).
// The mail's body has no provider on the local stack, so the pane shows the "could not be loaded" state under the header: that state is the proof that a body read was ATTEMPTED, and its absence is the proof that none was.
const BODY_STATE = "The message text could not be loaded";
const NOT_FOUND = "This mail could not be found.";
const GROUP_ON = process.env.E2E_GROUP_VIEW === "1" && process.env.GROUP_SEED === "1";

for (const width of [1280, 375] as const) {
  const phone = width === 375;
  test.describe(`acceptance at ${phone ? "375 px (phone)" : "desktop"}`, () => {
    test.use({ viewport: { width, height: phone ? 812 : 800 } });

    test("3: /PKG/inbox has no mail open and the pane says so (desktop); the phone shows the list alone", async ({ page }) => {
      await openList(page);
      await expect(page.getByTestId("inbox-frame")).toHaveAttribute("data-open", "false");
      if (phone) {
        await expect(listPane(page)).toBeVisible();
        await expect(page.getByTestId("inbox-reader-pane")).toBeHidden();
      } else {
        await expect(readerEmpty(page)).toHaveText("Select a mail to read it.");
      }
    });

    test("1 and 4: a tap on row 40 opens that mail (address, selected row, same list node); on the phone it fills the screen with '← Mail', which returns to the list at the same place", async ({ page }) => {
      await openList(page);
      const n = 40;
      const link = rowLink(page, n);
      await link.scrollIntoViewIfNeeded();
      const scroller = () => (phone ? page.evaluate(() => window.scrollY) : listPane(page).evaluate((el) => el.scrollTop));
      const before = await scroller();
      expect(before).toBeGreaterThan(100);
      await listUl(page).evaluate((el) => ((el as unknown as { __t349: string }).__t349 = "list-node"));
      await link.click();
      await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${id(n)}$`));
      await expect(paneText(page, subject(n))).toBeVisible({ timeout: 60_000 });
      await settled(page);
      if (phone) {
        // On the phone the list is hidden while a mail is open (still mounted), so it is read from the DOM, not as a visible element.
        const marked = await page.evaluate((href) => {
          const lists = [...document.querySelectorAll('[data-testid="inbox-list"]')].filter((el) => (el as unknown as { __t349?: string }).__t349 === "list-node");
          return { count: lists.length, selected: lists[0]?.querySelector(`a[href*="/${href}"]`)?.getAttribute("aria-current") ?? null };
        }, id(n));
        expect(marked.count, "the list was not re-rendered (same node, hidden)").toBe(1);
        expect(marked.selected).toBe("true");
      } else {
        expect(await listUl(page).evaluate((el) => (el as unknown as { __t349?: string }).__t349), "the list was not re-rendered (same node)").toBe("list-node");
        await expect(rowLink(page, n)).toHaveAttribute("aria-current", "true");
      }
      if (!phone) {
        expect(Math.abs((await scroller()) - before)).toBeLessThanOrEqual(2);
        await expect(rowLink(page, n)).toBeInViewport();
        await expect(page.locator('[data-testid="mail-pane-close"]:visible')).toHaveAttribute("href", "/PKG/inbox");
        return;
      }
      // phone: the mail is the whole screen; the list is hidden but mounted
      await expect(listPane(page)).toBeHidden();
      const back = page.locator('[data-testid="mail-pane-back"]:visible');
      await expect(back).toHaveText("← Mail");
      await expect(page.locator('[data-testid="mail-pane-close"]:visible')).toHaveCount(0);
      await back.click();
      await expect(page).toHaveURL(/\/PKG\/inbox$/);
      await expect(listPane(page)).toBeVisible();
      await expect(page.getByTestId("inbox-reader-pane")).toBeHidden();
      expect(await listUl(page).evaluate((el) => (el as unknown as { __t349?: string }).__t349)).toBe("list-node");
      await expect(rowLink(page, n)).toBeInViewport();
      expect(Math.abs((await scroller()) - before), "the list is where the tap was").toBeLessThanOrEqual(4);
    });

    test("2: Back from an open mail gives /PKG/inbox, nothing open, and the list kept its scroll", async ({ page }) => {
      await openList(page);
      const link = rowLink(page, 35);
      await link.scrollIntoViewIfNeeded();
      const scroller = () => (phone ? page.evaluate(() => window.scrollY) : listPane(page).evaluate((el) => el.scrollTop));
      const before = await scroller();
      await link.click();
      await expect(paneText(page, subject(35))).toBeVisible({ timeout: 60_000 });
      await page.goBack();
      await expect(page).toHaveURL(/\/PKG\/inbox$/);
      await expect(page.getByTestId("inbox-frame")).toHaveAttribute("data-open", "false"); // the defect of the spike: it stayed "true"
      if (phone) await expect(listPane(page)).toBeVisible();
      else await expect(readerEmpty(page)).toHaveText("Select a mail to read it.");
      await settled(page);
      expect(Math.abs((await scroller()) - before)).toBeLessThanOrEqual(4);
      // Forward: the mail opens again
      await page.goForward();
      await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${id(35)}$`));
      await expect(paneText(page, subject(35))).toBeVisible({ timeout: 30_000 });
    });

    test("5: an unknown id and an id with an encoded slash are the same in-pane text, the list stays, and no body is read; a visible mail does read (control)", async ({ page }) => {
      // control first: the seeded mail attempts its body read (no provider locally: the state text says so)
      await page.goto(`/PKG/inbox/${id(3)}`);
      await expect(paneText(page, BODY_STATE)).toBeVisible({ timeout: 60_000 });
      for (const bad of ["t349-does-not-exist", "a%2Fb"]) {
        await page.goto(`/PKG/inbox/${bad}`);
        // the list stays: visible beside the pane on desktop; on the phone hidden under the pane but drawn
        if (phone) await expect(page.locator('[data-testid="inbox-list"] li').first()).toBeAttached({ timeout: 60_000 });
        else await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
        await expect(paneText(page, NOT_FOUND)).toBeVisible({ timeout: 60_000 });
        await settled(page);
        await expect(page.locator('[data-testid="inbox-reader-pane"]:visible').getByText(BODY_STATE).filter({ visible: true })).toHaveCount(0);
        await expect(page.locator('[data-testid="message-body"]:visible')).toHaveCount(0);
        expect(await page.title()).not.toMatch(/404|not found/i); // a normal page, not the 404 page
      }
    });

    test("5: a malformed escape (%E0%A4%A) is refused by Next itself or shows the same in-pane text; either way no mail text and no body read", async ({ page }) => {
      const res = await page.goto("/PKG/inbox/%E0%A4%A");
      const status = res?.status() ?? 0;
      if (status < 400) {
        // the app did render: the same in-pane text as for an unknown id
        await expect(paneText(page, NOT_FOUND)).toBeVisible({ timeout: 60_000 });
        await settled(page);
      }
      expect(status >= 400 || (await paneText(page, NOT_FOUND).isVisible()), `status ${String(status)}`).toBe(true);
      await expect(page.locator('[data-testid="message-body"]')).toHaveCount(0);
      await expect(page.getByText(BODY_STATE)).toHaveCount(0);
      await expect(page.getByText("Spike T-349 mail")).toHaveCount(0); // none of the synthetic mails is in the page
    });
  });
}

test("5 and 3.6 case 1: a mail of ANOTHER company's mailbox under /PKG/inbox/ is 'could not be found' with no body read; under its own company it opens (control)", async ({ page }) => {
  test.skip(!GROUP_ON, "needs the group fixture (NC mail g311-nc1): E2E_GROUP_VIEW=1 GROUP_SEED=1");
  await page.goto("/PKG/inbox/g311-nc1");
  await expect(paneText(page, NOT_FOUND)).toBeVisible({ timeout: 60_000 });
  await settled(page);
  await expect(page.locator('[data-testid="inbox-reader-pane"]:visible').getByText(BODY_STATE).filter({ visible: true })).toHaveCount(0);
  await expect(page.locator('[data-testid="inbox-reader-pane"]:visible').getByText("Fixture NC 1").filter({ visible: true })).toHaveCount(0);
  await expect(listUl(page).locator("li").first()).toBeVisible(); // PKG's own list stays
  await page.goto("/NC/inbox/g311-nc1");
  await expect(paneText(page, "Fixture NC 1: term sheet questions")).toBeVisible({ timeout: 60_000 });
  await expect(paneText(page, BODY_STATE)).toBeVisible({ timeout: 60_000 }); // a body read was attempted for the company's own mail
});

test("15: a row of the group Inbox opens that company's Mail page with the mail in the pane beside that company's list", async ({ page }) => {
  test.skip(!GROUP_ON, "needs the group fixture: E2E_GROUP_VIEW=1 GROUP_SEED=1");
  await page.goto("/group/inbox");
  const row = page.getByTestId("group-inbox-list").locator("li").filter({ hasText: "Fixture PKG 1:" });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.locator("a").first().click();
  await expect(page).toHaveURL(/\/PKG\/inbox\/g311-pkg1$/);
  await expect(paneText(page, "Fixture PKG 1: evidence package questions")).toBeVisible({ timeout: 60_000 });
  await settled(page);
  await expect(page.locator('[data-testid="inbox-list-pane"] a[href^="/PKG/inbox/g311-pkg1"]')).toHaveAttribute("aria-current", "true");
  await expect(page.locator('[data-testid="inbox-list-pane"]').getByText("Fixture NC 1:").filter({ visible: true })).toHaveCount(0); // that company's list only
});

test("switching company (a soft navigation) leaves nothing of the old mail VISIBLE; the new company's pane shows its own state and a row click there opens its own mail", async ({ page }) => {
  test.skip(!GROUP_ON, "needs the group fixture (two companies): E2E_GROUP_VIEW=1 GROUP_SEED=1");
  await page.goto("/PKG/inbox/g311-pkg1");
  await expect(paneText(page, "Fixture PKG 1: evidence package questions")).toBeVisible({ timeout: 60_000 });
  // The company switcher opens the other company's Home (T-387) and is a client navigation, and so is the menu's Mail link: the earlier company's pane may stay in the page, hidden, for the same
  // person (accepted); nobody can see it.
  const switcher = page.locator("[data-slot=lane-switcher]:visible");
  await switcher.locator("summary").click();
  await switcher.locator('a[href="/NC"]').click();
  await expect(page).toHaveURL(/\/NC$/);
  await page.locator('a[href="/NC/inbox"]:visible').first().click();
  await expect(page).toHaveURL(/\/NC\/inbox$/);
  await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
  await expect(readerEmpty(page)).toHaveText("Select a mail to read it.");
  await expect(page.locator('[data-testid="inbox-reader-pane"]:visible').getByText("Fixture PKG 1").filter({ visible: true })).toHaveCount(0);
  await expect(page.locator('[data-testid="inbox-list-pane"]:visible').getByText("Fixture PKG 1").filter({ visible: true })).toHaveCount(0);
  await listUl(page).locator('a[href^="/NC/inbox/g311-nc1"]').click();
  await expect(page).toHaveURL(/\/NC\/inbox\/g311-nc1$/);
  await expect(paneText(page, "Fixture NC 1: term sheet questions")).toBeVisible({ timeout: 60_000 });
});

test("sign-out is a full page load: after it the page holds NO element with the opened mail's text, hidden or not", async ({ page, context }) => {
  // a session of its own, so the cached owner session of the other cases is not ended
  const header = await aal2Cookie(OWNER, process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");
  await context.clearCookies();
  await context.addCookies(header.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: "127.0.0.1", path: "/" })));
  await openList(page);
  await rowLink(page, 3).click();
  await expect(paneText(page, subject(3))).toBeVisible({ timeout: 60_000 });
  await settled(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/sign-in/, { timeout: 60_000 });
  await page.waitForLoadState("load");
  // a reloaded document: count 0 is right here (the mail's earlier pane cannot be kept in it)
  await expect(page.getByText(subject(3))).toHaveCount(0);
  await expect(page.locator('[data-testid="message-body"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="inbox-reader-pane"]')).toHaveCount(0);
});

test("desktop: the window itself does not scroll while the list pane does (the pane height fits the shell)", async ({ page }) => {
  // 900 px high: the page has a minimum height of 44rem (as the Teams page), so a 720 px window scrolls by the difference; that is intended. What must never happen is the
  // window scrolling by the LIST's length (hidden labels inside the rows once escaped the pane and made the document as tall as the whole list).
  await page.setViewportSize({ width: 1280, height: 900 });
  await openList(page);
  const m = await page.evaluate(() => ({ over: (document.scrollingElement?.scrollHeight ?? 0) - window.innerHeight }));
  expect(m.over, "the document is no taller than the window").toBeLessThanOrEqual(1);
  const pane = await listPane(page).evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(pane.scroll, "the list pane scrolls on its own").toBeGreaterThan(pane.client);
});

test("the Close link on desktop returns to the same list (its query kept)", async ({ page }) => {
  await openList(page, "?filter=important");
  await rowLink(page, 8).click();
  await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${id(8)}\\?filter=important$`));
  await expect(paneText(page, subject(8))).toBeVisible({ timeout: 60_000 });
  await page.locator('[data-testid="mail-pane-close"]:visible').click();
  await expect(page).toHaveURL(/\/PKG\/inbox\?filter=important$/);
  await expect(readerEmpty(page)).toBeVisible({ timeout: 30_000 });
  await expect(listUl(page).locator("li")).toHaveCount(COUNT / 2);
});
