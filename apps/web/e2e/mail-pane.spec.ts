// T-349, stage 1 (the spike): the Mail page keeps its LIST mounted and scrolled when a mail opens beside it. WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_SPECS=e2e/mail-pane.spec.ts pnpm e2e:brain --project=desktop
// What it decides (spec docs/specs/interface-round-2.md 3.3): on a client navigation to /PKG/inbox/<id> only the @reader slot changes, so the list's DOM node survives (same element, a property set from
// the test is still there), the list pane's scrollTop is unchanged, and Back returns to the empty pane with the list still there. It also records whether Next 16 passes `searchParams` to default.tsx.
// Seeds 50 synthetic mails (example.test only, fixed times) on a synthetic Google connection of the owner's and removes them again. The body read has no provider locally: the pane shows its
// "could not be loaded" state under the mail's header, which is enough here (the header and subject are what the pane is asked to show).
import { expect, test, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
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
  await expect(page.getByTestId("inbox-list").locator("li").first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
}

const listUl = (page: Page) => page.getByTestId("inbox-list");
const listPane = (page: Page) => page.getByTestId("inbox-list-pane");
const rowLink = (page: Page, n: number) => listUl(page).locator(`a[href*="/${id(n)}"]`);

test("(a) a row click opens the mail in the pane; the list node, its scroll and the query survive", async ({ page }) => {
  await page.goto("/PKG/inbox");
  await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
  expect(await listUl(page).locator("li").count()).toBeGreaterThanOrEqual(COUNT);
  await expect(page.getByTestId("inbox-reader-empty")).toHaveText("Select a mail to read it.");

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
  // Next 16 with cacheComponents keeps the previous route's slot in the DOM, hidden (React Activity), so the empty pane may still be an
  // element; what matters is that a person does not see it. The lead's diagnostic line says how it is hidden.
  const hiddenBy = await page.getByTestId("inbox-reader-empty").evaluateAll((els) =>
    els.map((el) => {
      let n: Element | null = el;
      while (n) {
        const d = getComputedStyle(n).display;
        if (d === "none") return `display:none on <${n.tagName.toLowerCase()}${n.hasAttribute("hidden") ? " hidden" : ""}${n.id ? ` id=${n.id}` : ""}>`;
        n = n.parentElement;
      }
      return "VISIBLE";
    }),
  );
  console.log(`T-349 spike: empty pane after opening a mail: ${JSON.stringify(hiddenBy)}`);
  await expect(page.getByTestId("inbox-reader-empty")).toBeHidden();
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
  await expect(page.getByTestId("inbox-reader-empty")).toHaveText("Select a mail to read it.", { timeout: 30_000 });
  await settled(page);
  expect(await listUl(page).evaluate((el) => (el as unknown as { __t349?: string }).__t349)).toBe("list-node");
  const after = await listPane(page).evaluate((el) => el.scrollTop);
  expect(Math.abs(after - before), `scrollTop ${String(before)} -> ${String(after)}`).toBeLessThanOrEqual(2);
  await expect(page.getByTestId("inbox-frame")).toHaveAttribute("data-open", "false");
});

test("(c) a hard load of /PKG/inbox/<id>: the list (first page of All) and the mail; records whether default.tsx gets searchParams", async ({ page }, info) => {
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
  const passes = rows === COUNT / 2;
  info.annotations.push({ type: "default.tsx gets searchParams", description: `${String(passes)} (list rows with ?filter=important on a hard load: ${String(rows)})` });
  console.log(`T-349 spike (c): default.tsx receives searchParams on a hard load: ${String(passes)} (rows ${String(rows)})`);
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
  await expect(page.getByTestId("inbox-reader-empty")).toHaveText("Select a mail to read it.", { timeout: 30_000 });
  await settled(page);
  await expect(listUl(page).locator("li")).toHaveCount(COUNT / 2);
  await expect(page.getByTestId("inbox-reader-pane").getByText(subject(4))).toHaveCount(0);
});
