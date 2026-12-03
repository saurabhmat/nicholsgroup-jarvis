// T-350 and T-354: Reply, Reply all and Forward in the Mail page's pane. WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_SPECS=e2e/mail-compose.spec.ts pnpm e2e:brain --project=desktop
// What the browser can show on the local stack: the buttons for the owner and none for a person who cannot send; Reply all's lists for a seeded mail (the sending mailbox in neither); Reply all not offered above 50 people;
// that opening, typing and closing the composer change client state only (the list's own DOM node and scroll survive, and the browser makes no request except the approvals route's POSTs); the phone layout at 375 px; and
// that `?compose=reply_all` (the return from the step-up) opens the composer and is taken off the address. There is NO mail provider locally, so a send cannot be completed or verified here: Send is checked only up to
// its refusal or its readiness (the capability message when sending is not live for the local company). A real send, its Sent copy and the authenticator round trip on the phone are for Saurabh's hand check (H-109).
// Lessons (T-349): Next keeps the previous route's slot in the page, hidden: look only at VISIBLE elements, never count pane elements; wait until nothing is streaming.
import { expect, test, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { OWNER, VIEWER, makeSignIn } from "./group-session";

const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");
test.setTimeout(240_000);

const CID = "00000000-0000-4000-8000-000000350001";
const BOX = "t350@example.test";
const SMALL = "t350-small";
const BIG = "t350-big";
const NOREPLY = "t354-noreply"; // a no-reply sender: Forward only
const NOTHREAD = "t354-nothread"; // a mail without a thread: Forward only
const COUNT = 30; // filler rows so the list has to be scrolled
const filler = (n: number) => `t350-f${String(n).padStart(2, "0")}`;

const cleanup = () =>
  sql(`delete from comms.message_index where connection_id = '${CID}';
       delete from core.connections where id = '${CID}';`);

test.describe.configure({ mode: "serial" });
test.beforeAll(() => {
  cleanup();
  const sixty = Array.from({ length: 60 }, (_, i) => `{"address":"p${i}@beta.example.test"}`).join(",");
  sql(`insert into core.connections (id, lane_id, provider, external_account_id, status, features, last_sync_at, owner_user_id)
       select '${CID}'::uuid, 'PKG', 'google', '${BOX}', 'active', '{}', timestamptz '2026-11-30 12:00:00+00', (select id from auth.users where email = '${OWNER}');
       insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, cc_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
       values
         ('PKG', '${CID}', 'google', '${SMALL}', 't350-thread-s', 'alice@alpha.example.test', 'Alice (Alpha Co)', '[{"address":"${BOX}"},{"address":"bob@beta.example.test"}]', '[{"address":"carol@alpha.example.test"}]', 'T-350 plan for Alpha Co', timestamptz '2026-11-30 12:00:00+00', false, false, '{INBOX}', true, 'INBOX'),
         ('PKG', '${CID}', 'google', '${BIG}', 't350-thread-b', 'alice@alpha.example.test', 'Alice (Alpha Co)', '[${sixty}]', '[]', 'T-350 mail to sixty people', timestamptz '2026-11-30 11:59:00+00', false, false, '{INBOX}', true, 'INBOX');
       insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
       select 'PKG', '${CID}', 'google', 't350-f' || lpad(g::text, 2, '0'), 't350-ft-' || lpad(g::text, 2, '0'), 'ann@alpha.example.test', 'Ann (Alpha Co)', '[{"address":"${BOX}"}]',
              'T-350 filler ' || lpad(g::text, 2, '0'), timestamptz '2026-11-30 10:00:00+00' - (g || ' minutes')::interval, false, false, '{INBOX}', true, 'INBOX'
       from generate_series(1, ${COUNT}) g;
       insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, cc_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
       values
         ('PKG', '${CID}', 'google', '${NOREPLY}', 't354-thread-n', 'no-reply@system.example.test', 'Notifier', '[{"address":"${BOX}"}]', '[]', 'T-354 notification for Alpha Co', timestamptz '2026-11-30 09:00:00+00', false, false, '{INBOX}', true, 'INBOX'),
         ('PKG', '${CID}', 'google', '${NOTHREAD}', null, 'alice@alpha.example.test', 'Alice (Alpha Co)', '[{"address":"${BOX}"}]', '[]', 'T-354 mail with no thread', timestamptz '2026-11-30 08:59:00+00', false, false, '{INBOX}', true, 'INBOX');`);
});
test.afterAll(cleanup);

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelector('template[id^="B:"]') === null && document.querySelector('div[hidden][id^="S:"]') === null, undefined, { timeout: 60_000 });
}
const listUl = (page: Page) => page.locator('[data-testid="inbox-list"]:visible');
const pane = (page: Page) => page.locator('[data-testid="inbox-reader-pane"]:visible');
/** Only elements a person can see: a hidden earlier copy of a pane may hold the same test ids. */
const visible = (page: Page, testId: string) => page.locator(`[data-testid="${testId}"]:visible`);
async function openMail(page: Page, id: string, query = ""): Promise<void> {
  await page.goto(`/PKG/inbox/${id}${query}`);
  await expect(pane(page).getByTestId("mail-pane").first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
}

test.describe("the owner", () => {
  test.beforeEach(async ({ context }, info) => {
    test.skip(info.project.name !== "desktop", "desktop project (the phone case sets its own viewport)");
    await signInAs(context, OWNER);
  });

  test("(a) the buttons are Reply, Reply all and Forward; Reply all lists alice and bob in To and carol in Cc, the sending mailbox in neither", async ({ page }) => {
    await openMail(page, SMALL);
    await expect(visible(page, "mail-compose-reply")).toBeVisible({ timeout: 30_000 });
    await expect(visible(page, "mail-compose-reply-all")).toBeVisible();
    await expect(visible(page, "mail-compose-forward")).toBeVisible();
    await visible(page, "mail-compose-reply-all").click();
    const panel = visible(page, "mail-compose-panel");
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByTestId("mail-compose-sends-as")).toContainText(`Sends as ${BOX}`, { timeout: 30_000 });
    const to = (await panel.getByTestId("mail-compose-to").locator('[data-testid$="-chip"]').allTextContents()).map((t) => t.replace("×", "").trim());
    const cc = (await panel.getByTestId("mail-compose-cc").locator('[data-testid$="-chip"]').allTextContents()).map((t) => t.replace("×", "").trim());
    expect(to).toEqual(["alice@alpha.example.test", "bob@beta.example.test"]);
    expect(cc).toEqual(["carol@alpha.example.test"]);
    await expect(panel.getByTestId("mail-compose-subject")).toHaveValue("Re: T-350 plan for Alpha Co");
    await expect(panel.getByTestId("mail-compose-subject")).toHaveAttribute("readonly", "");
    await expect(panel.getByTestId("mail-compose-flags")).toContainText("Outside your company");
  });

  test("(b) opening, typing and closing the composer change client state only: the list's own element and scroll survive and the browser requests nothing but the approvals route", async ({ page }) => {
    await page.goto("/PKG/inbox");
    await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
    await settled(page);
    const link = listUl(page).locator(`a[href*="/${filler(20)}"]`);
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${filler(20)}$`));
    await expect(visible(page, "mail-compose-reply")).toBeVisible({ timeout: 60_000 });
    await settled(page);
    const listPane = page.getByTestId("inbox-list-pane");
    const before = await listPane.evaluate((el) => el.scrollTop);
    await listUl(page).evaluate((el) => ((el as unknown as { __t350: string }).__t350 = "list-node"));
    const requests: string[] = [];
    // `_rsc` GETs are Next's own prefetches of links in view: ignored. What must not happen: any request for the list's data or the list route.
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (r.method() === "GET" && (u.searchParams.has("_rsc") || r.headers()["rsc"] === "1")) return;
      requests.push(`${r.method()} ${u.pathname}${u.search}`);
    });
    await visible(page, "mail-compose-reply").click();
    await expect(visible(page, "mail-compose-body")).toBeVisible({ timeout: 30_000 });
    await visible(page, "mail-compose-body").fill("A synthetic unsent line");
    await visible(page, "mail-compose-close").click();
    await expect(visible(page, "mail-compose-panel")).toHaveCount(0);
    await visible(page, "mail-compose-reply").click();
    await expect(visible(page, "mail-compose-body")).toBeVisible();
    expect(await listUl(page).evaluate((el) => (el as unknown as { __t350?: string }).__t350)).toBe("list-node");
    expect(Math.abs((await listPane.evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
    expect(requests.filter((r) => /inbox_messages|\/PKG\/inbox(\?|$)/.test(r)), "no request reaches the list's data or the list route").toEqual([]);
    expect(requests.filter((r) => !r.startsWith("POST /api/lanes/PKG/approvals")), "nothing but the approvals route was requested").toEqual([]);
  });

  test("(c) a mail sent to 60 people: Reply all is not offered and says why; Reply is", async ({ page }) => {
    await openMail(page, BIG);
    await expect(visible(page, "mail-compose-reply")).toBeVisible({ timeout: 30_000 });
    await expect(visible(page, "mail-compose-reply-all")).toHaveCount(0);
    await expect(visible(page, "mail-compose-reply-all-note")).toContainText("more than 50 people");
  });

  test("(d) ?compose=reply_all (the return from the step-up) opens the composer once and is taken off the address", async ({ page }) => {
    await page.goto(`/PKG/inbox/${SMALL}?compose=reply_all`);
    await expect(visible(page, "mail-compose-panel")).toBeVisible({ timeout: 60_000 });
    await settled(page);
    await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${SMALL}$`));
    await expect(visible(page, "mail-compose-panel").getByTestId("mail-compose-sends-as")).toBeVisible({ timeout: 30_000 });
  });

  test("(e) Send: ready, or refused with the capability message when sending is not live for the local company; there is no provider locally, so a send itself is not exercised", async ({ page }) => {
    await openMail(page, SMALL);
    await visible(page, "mail-compose-reply").click();
    const panel = visible(page, "mail-compose-panel");
    await expect(panel.getByTestId("mail-compose-sends-as")).toBeVisible({ timeout: 30_000 });
    await panel.getByTestId("mail-compose-body").fill("Synthetic reply text");
    const send = panel.getByTestId("mail-compose-send");
    if (await send.isDisabled()) {
      await expect(panel.locator('[data-testid="mail-compose-disabled-reason"], [data-testid="mail-compose-refused"]').first()).toBeVisible();
    } else {
      await expect(send).toBeEnabled();
    }
    // no keyboard shortcut sends
    await panel.getByTestId("mail-compose-body").press("Control+Enter");
    await expect(panel.getByTestId("mail-compose-result")).toHaveCount(0);
  });

  test("(h) T-354 Forward: To and Cc are empty, the subject is the fixed 'Fwd:' line (read-only), 'Sends as', the line about the original and attachments, no Draft with AI; nothing of the original's text is in the composer", async ({ page }) => {
    await openMail(page, SMALL);
    await expect(visible(page, "mail-compose-forward")).toBeVisible({ timeout: 30_000 });
    await visible(page, "mail-compose-forward").click();
    const panel = visible(page, "mail-compose-panel");
    await expect(panel.getByTestId("mail-compose-sends-as")).toContainText(`Sends as ${BOX}`, { timeout: 30_000 });
    await expect(panel).toHaveAttribute("data-mode", "forward");
    await expect(panel.getByTestId("mail-compose-to").locator('[data-testid$="-chip"]')).toHaveCount(0);
    await expect(panel.getByTestId("mail-compose-cc").locator('[data-testid$="-chip"]')).toHaveCount(0);
    await expect(panel.getByTestId("mail-compose-subject")).toHaveValue("Fwd: T-350 plan for Alpha Co");
    await expect(panel.getByTestId("mail-compose-subject")).toHaveAttribute("readonly", "");
    await expect(panel.getByTestId("mail-compose-forward-note")).toContainText("The original mail (from Alice (Alpha Co)");
    await expect(panel.getByTestId("mail-compose-forward-note")).toContainText("is added below your text when it is sent. Attachments are not forwarded.");
    await expect(panel.getByTestId("mail-compose-ai")).toHaveCount(0);
    await expect(panel.getByTestId("mail-compose-derived")).toHaveCount(0);
    // Send needs a recipient: refused on the screen before any request; no keyboard shortcut sends
    await panel.getByTestId("mail-compose-body").fill("Synthetic forward text");
    await panel.getByTestId("mail-compose-body").press("Control+Enter");
    await expect(panel.getByTestId("mail-compose-result")).toHaveCount(0);
    const send = panel.getByTestId("mail-compose-send");
    if (await send.isEnabled()) {
      await send.click();
      await expect(panel.getByTestId("mail-compose-error")).toContainText("Add at least one recipient in To.");
    } else {
      await expect(panel.locator('[data-testid="mail-compose-disabled-reason"], [data-testid="mail-compose-refused"]').first()).toBeVisible();
    }
  });

  test("(i) T-354: a no-reply notification and a mail without a thread offer Forward and neither Reply nor Reply all", async ({ page }) => {
    for (const id of [NOREPLY, NOTHREAD]) {
      await openMail(page, id);
      await expect(visible(page, "mail-compose-forward"), id).toBeVisible({ timeout: 30_000 });
      await expect(visible(page, "mail-compose-reply"), id).toHaveCount(0);
      await expect(visible(page, "mail-compose-reply-all"), id).toHaveCount(0);
      await expect(visible(page, "mail-compose-reply-all-note"), id).toHaveCount(0);
      await visible(page, "mail-compose-forward").click();
      await expect(visible(page, "mail-compose-panel").getByTestId("mail-compose-sends-as"), id).toBeVisible({ timeout: 30_000 });
    }
  });

  test("(j) T-354: ?compose=forward (the return from the step-up) opens Forward once and is taken off the address; the list is not touched", async ({ page }) => {
    await page.goto(`/PKG/inbox/${SMALL}?compose=forward`);
    await expect(visible(page, "mail-compose-panel")).toBeVisible({ timeout: 60_000 });
    await settled(page);
    await expect(visible(page, "mail-compose-panel")).toHaveAttribute("data-mode", "forward");
    await expect(page).toHaveURL(new RegExp(`/PKG/inbox/${SMALL}$`));
  });

  test("(k) T-354: the Approvals page card of a forward (only if the local stack lets a forward be proposed: no provider locally, so the proposal needs sending to be enabled for the local company)", async ({ page }) => {
    await openMail(page, SMALL);
    await visible(page, "mail-compose-forward").click();
    const panel = visible(page, "mail-compose-panel");
    await expect(panel.getByTestId("mail-compose-sends-as")).toBeVisible({ timeout: 30_000 });
    const to = panel.getByTestId("mail-compose-to-input");
    await to.fill("dave@beta.example.test");
    await to.press("Enter");
    await panel.getByTestId("mail-compose-body").fill("Synthetic forward for the card");
    const send = panel.getByTestId("mail-compose-send");
    test.skip(await send.isDisabled(), "sending is not enabled for the local company: nothing can be proposed here (the card is covered by components/approval-card-forward.test.tsx)");
    // Send proposes, then tries to approve: with no step-up the person is sent to /mfa; either way a pending forward now exists
    await send.click();
    await page.waitForURL(/\/mfa|\/PKG\/inbox\//, { timeout: 30_000 }).catch(() => undefined);
    await page.goto("/PKG/approvals");
    const card = page.locator('[data-testid="approval-card"]:visible').filter({ hasText: "Synthetic forward for the card" }).first();
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card.getByTestId("approval-forward-title")).toHaveText("Forward");
    await expect(card.getByLabel(/^Subject/)).toHaveValue("Fwd: T-350 plan for Alpha Co");
    await expect(card.getByTestId("approval-forward-note")).toContainText("Attachments are not forwarded.");
    await expect(card.getByTestId("approval-forward-open")).toHaveAttribute("href", `/PKG/inbox/${SMALL}`);
    await expect(card.getByTestId("placeholder-warning")).toHaveCount(0);
  });

  test("(f) phone width (375 px): the list is hidden while a mail is open, the composer is full width under the mail, Send is reachable", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await openMail(page, SMALL);
    await expect(visible(page, "mail-compose-reply")).toBeVisible({ timeout: 30_000 });
    await visible(page, "mail-compose-reply-all").click();
    const panel = visible(page, "mail-compose-panel");
    await expect(panel.getByTestId("mail-compose-sends-as")).toBeVisible({ timeout: 30_000 });
    await visible(page, "mail-compose-forward").click(); // T-354: Forward fits the phone too
    await expect(visible(page, "mail-compose-forward-note")).toBeVisible({ timeout: 30_000 });
    const box = await panel.boundingBox();
    expect(box && box.width, "the composer fills the phone's width").toBeGreaterThan(330);
    expect(box && box.x + box.width, "no horizontal overflow").toBeLessThanOrEqual(375 + 1);
    await panel.getByTestId("mail-compose-send").scrollIntoViewIfNeeded();
    await expect(panel.getByTestId("mail-compose-send")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(376);
  });
});

test.describe("a person who may read the mail but may not send it", () => {
  // The seed's viewer@ has the finance view only, so it cannot even read mail: that would prove "mail not found", not the ROLE gate. For this test only, viewer@ is given the mail view and a mailbox of its own with one mail
  // (so the mail is drawn for it), and both are removed again. The role (viewer) is what withholds the buttons.
  const VCID = "00000000-0000-4000-8000-000000350002";
  const VMSG = "t350-viewer";
  const undo = () =>
    sql(`delete from comms.message_index where connection_id = '${VCID}';
         delete from core.connections where id = '${VCID}';
         update core.memberships set views = array_remove(views, 'comms') where lane_id = 'PKG' and user_id = (select id from auth.users where email = '${VIEWER}');`);
  test.afterAll(undo);

  test("(g) the viewer reads the mail (its subject is drawn) and sees no Reply, no Reply all and nothing that says why", async ({ context, page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop project");
    undo();
    sql(`update core.memberships set views = array_append(views, 'comms') where lane_id = 'PKG' and user_id = (select id from auth.users where email = '${VIEWER}') and not ('comms' = any(views));
         insert into core.connections (id, lane_id, provider, external_account_id, status, features, last_sync_at, owner_user_id)
         select '${VCID}'::uuid, 'PKG', 'google', 't350-viewer@example.test', 'active', '{}', timestamptz '2026-11-30 12:00:00+00', (select id from auth.users where email = '${VIEWER}');
         insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
         values ('PKG', '${VCID}', 'google', '${VMSG}', 't350-viewer-thread', 'alice@alpha.example.test', 'Alice (Alpha Co)', '[{"address":"t350-viewer@example.test"}]', 'T-350 mail the viewer may read', timestamptz '2026-11-30 12:00:00+00', false, false, '{INBOX}', true, 'INBOX');`);
    await signInAs(context, VIEWER);
    await page.goto(`/PKG/inbox/${VMSG}`);
    await settled(page);
    await expect(pane(page).getByText("T-350 mail the viewer may read").first(), "the mail itself is drawn: this is the role gate, not 'mail not found'").toBeVisible({ timeout: 60_000 });
    await expect(visible(page, "mail-compose-reply")).toHaveCount(0);
    await expect(visible(page, "mail-compose-reply-all")).toHaveCount(0);
    await expect(visible(page, "mail-compose-forward")).toHaveCount(0); // T-354: nor Forward
    await expect(visible(page, "mail-compose-panel")).toHaveCount(0);
    await expect(visible(page, "mail-compose-reply-all-note")).toHaveCount(0);
  });
});
