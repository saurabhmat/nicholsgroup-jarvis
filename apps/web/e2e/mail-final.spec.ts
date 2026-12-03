// T-355: the final browser pass of the Mail reading pane (spec docs/specs/interface-round-2.md 3.8 and 3.10). LOCAL stack only, synthetic rows only.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/mail-final.spec.ts pnpm e2e:brain --project=desktop
// What this file adds to e2e/mail-pane.spec.ts (acceptance 1 to 5 and 15) and e2e/mail-compose.spec.ts (6, 8, 14, the step-up return, the phone layout):
//   - axe (WCAG 2 A and AA), light and dark, at desktop and at 375 px: the list, an open mail, and the composer in Reply all and in Forward;
//   - acceptance 12 made definite: a mailbox that HAS the send permission, in a company where approvals are not live (the local seed), shows the fixed line and Send cannot be pressed, in all three modes;
//   - what the server sends without a browser: the list rows are ordinary links and a hard load of a mail holds its header and the list.
// What the browser CANNOT show here, and where it is proven instead (the verification table in .agent/pr/T-355.md): there is no mail provider on the local stack and sending is not live for the local company, so no case
// sends, and no case creates a proposal (a proposal row cannot be removed by a test's cleanup: act.proposed_actions references core.connections with ON DELETE RESTRICT). Acceptance 7, 9, 10, 11 and 13 are proven by the
// route, module and fake-provider tests (apps/web/lib/forward-flow.test.ts, reply-all-route.test.ts, packages/modules/approvals email-reply-all.test.ts and email-forward.test.ts, the writers' tests in packages/connectors).
// Lessons (T-349): Next keeps the previous route's slot in the page, hidden: look only at VISIBLE elements; wait until nothing is streaming.
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { OWNER, makeSignIn } from "./group-session";

const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");
test.setTimeout(240_000);

const CID = "00000000-0000-4000-8000-000000355001";
const BOX = "t355@example.test";
const MAIL = "t355-plan";
const SUBJECT = "T-355 plan for Alpha Co";
const COUNT = 12; // filler rows
const NOT_LIVE = "Approvals are not live for this company yet."; // the approvals module's fixed text (NOT_LIVE_MESSAGE)
const AXE = readFileSync(path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js"), "utf8");

const cleanup = () =>
  sql(`delete from comms.message_index where connection_id = '${CID}';
       delete from core.connections where id = '${CID}';`);

/** Fails (psql raises) if any proposal exists for this file's mailbox: no browser case may create one. */
const noProposalOfThisMailbox = (): void =>
  sql(`do $$ begin if exists (select 1 from act.proposed_actions where connection_id = '${CID}') then raise exception 'T-355: a browser case created a proposal'; end if; end $$;`);

test.describe.configure({ mode: "serial" });
test.beforeAll(() => {
  cleanup();
  // The mailbox HAS the send permission (gmail_compose) and the local company's policy allows email_send, so the capability's answer is "not live" (approvals_live is false in the seed), not "not enabled": the cases below pin that exact line.
  // (The seed's `approvals.allowed_mailboxes` names another mailbox; nothing in the code reads that setting today: T-358.)
  sql(`insert into core.connections (id, lane_id, provider, external_account_id, status, features, last_sync_at, owner_user_id)
       select '${CID}'::uuid, 'PKG', 'google', '${BOX}', 'active', '{"gmail_compose": true}', timestamptz '2026-11-30 12:00:00+00', (select id from auth.users where email = '${OWNER}');
       insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, cc_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
       values ('PKG', '${CID}', 'google', '${MAIL}', 't355-thread', 'alice@alpha.example.test', 'Alice (Alpha Co)', '[{"address":"${BOX}"},{"address":"bob@beta.example.test"}]', '[{"address":"carol@alpha.example.test"}]',
               '${SUBJECT}', timestamptz '2026-11-30 12:00:00+00', false, true, '{INBOX}', true, 'INBOX');
       insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
       select 'PKG', '${CID}', 'google', 't355-f' || lpad(g::text, 2, '0'), 't355-ft-' || lpad(g::text, 2, '0'), 'ann@alpha.example.test', 'Ann (Alpha Co)', '[{"address":"${BOX}"}]',
              'T-355 filler ' || lpad(g::text, 2, '0'), timestamptz '2026-11-30 10:00:00+00' - (g || ' minutes')::interval, g % 2 = 0, false, '{INBOX}', true, 'INBOX'
       from generate_series(1, ${COUNT}) g;`);
});
test.afterAll(() => {
  // The rows are removed even when the check fails. If a proposal really exists, the cleanup fails too (the proposals table refuses the deletion of its connection): the local database then needs a reset (`pnpm e2e:brain` does one).
  try {
    noProposalOfThisMailbox();
  } finally {
    cleanup();
  }
});
test.beforeEach(async ({ context }, info) => {
  test.skip(info.project.name !== "desktop", "desktop project (the phone width is a viewport of 375 px)");
  await signInAs(context, OWNER);
});

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelector('template[id^="B:"]') === null && document.querySelector('div[hidden][id^="S:"]') === null, undefined, { timeout: 60_000 });
}
const listUl = (page: Page) => page.locator('[data-testid="inbox-list"]:visible');
const pane = (page: Page) => page.locator('[data-testid="inbox-reader-pane"]:visible');
const visible = (page: Page, testId: string) => page.locator(`[data-testid="${testId}"]:visible`);
async function openList(page: Page): Promise<void> {
  await page.goto("/PKG/inbox");
  await expect(listUl(page).locator("li").first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
}
async function openMail(page: Page): Promise<void> {
  await page.goto(`/PKG/inbox/${MAIL}`);
  await expect(pane(page).getByTestId("mail-pane").first()).toBeVisible({ timeout: 60_000 });
  await expect(pane(page).getByText(SUBJECT).first()).toBeVisible({ timeout: 60_000 });
  await settled(page);
}
async function openComposer(page: Page, mode: "reply" | "reply-all" | "forward") {
  await expect(visible(page, `mail-compose-${mode}`)).toBeVisible({ timeout: 30_000 });
  await visible(page, `mail-compose-${mode}`).click();
  const panel = visible(page, "mail-compose-panel");
  await expect(panel.getByTestId("mail-compose-sends-as")).toContainText(`Sends as ${BOX}`, { timeout: 30_000 });
  return panel;
}

/** axe on the whole page (WCAG 2 A/AA), as e2e/shell.spec.ts; fails with the rule ids and the first nodes. */
async function expectNoAxeViolations(page: Page, what: string): Promise<void> {
  await page.addScriptTag({ content: AXE });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: unknown) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }> } }).axe;
    const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target) }));
  });
  expect(violations, what).toEqual([]);
}
const setTheme = (page: Page, theme: "light" | "dark") => page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
async function axeBothThemes(page: Page, what: string): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    await expectNoAxeViolations(page, `${what}, ${theme}`);
  }
  await setTheme(page, "light");
}

for (const width of [1280, 375] as const) {
  const phone = width === 375;
  const at = phone ? "375 px (phone)" : "desktop";
  test.describe(`the final pass at ${at}`, () => {
    test.use({ viewport: { width, height: phone ? 812 : 900 } });

    test(`axe, light and dark: the list with no mail open (${at})`, async ({ page }) => {
      await openList(page);
      await axeBothThemes(page, "the list");
      expect(await page.evaluate(() => document.documentElement.scrollWidth), "no sideways scroll").toBeLessThanOrEqual(width + 1);
    });

    test(`axe, light and dark: a mail open in the pane (${at})`, async ({ page }) => {
      await openMail(page);
      await expect(visible(page, "mail-compose-reply")).toBeVisible({ timeout: 30_000 });
      await axeBothThemes(page, "an open mail");
      expect(await page.evaluate(() => document.documentElement.scrollWidth), "no sideways scroll").toBeLessThanOrEqual(width + 1);
    });

    test(`axe, light and dark: the composer in Reply all and in Forward (${at})`, async ({ page }) => {
      await openMail(page);
      const replyAll = await openComposer(page, "reply-all");
      // acceptance 6 at this width: To is the sender and the other recipient, Cc is carol, the sending mailbox is in neither
      const chips = async (field: "to" | "cc") => (await replyAll.getByTestId(`mail-compose-${field}`).locator('[data-testid$="-chip"]').allTextContents()).map((t) => t.replace("×", "").trim());
      await expect(replyAll.getByTestId("mail-compose-to").locator('[data-testid$="-chip"]')).toHaveCount(2);
      expect(await chips("to")).toEqual(["alice@alpha.example.test", "bob@beta.example.test"]);
      expect(await chips("cc")).toEqual(["carol@alpha.example.test"]);
      await axeBothThemes(page, "the composer in Reply all");
      const forward = await openComposer(page, "forward");
      await expect(forward).toHaveAttribute("data-mode", "forward");
      await expect(forward.getByTestId("mail-compose-forward-note")).toBeVisible({ timeout: 30_000 });
      await axeBothThemes(page, "the composer in Forward");
      expect(await page.evaluate(() => document.documentElement.scrollWidth), "no sideways scroll").toBeLessThanOrEqual(width + 1);
    });

    test(`12: approvals are not live for the local company: the composer says so and Send cannot be pressed, in Reply, Reply all and Forward (${at})`, async ({ page }) => {
      await openMail(page);
      for (const mode of ["reply", "reply-all", "forward"] as const) {
        const panel = await openComposer(page, mode);
        await expect(panel.getByTestId("mail-compose-disabled-reason"), mode).toHaveText(NOT_LIVE);
        await panel.getByTestId("mail-compose-body").fill("Synthetic text that is never sent");
        const send = panel.getByTestId("mail-compose-send");
        await send.scrollIntoViewIfNeeded();
        await expect(send, mode).toBeDisabled();
        await panel.getByTestId("mail-compose-body").press("Control+Enter"); // no keyboard shortcut sends
        await expect(panel.getByTestId("mail-compose-result")).toHaveCount(0);
      }
      noProposalOfThisMailbox(); // typing and the disabled Send made no proposal
    });
  });
}

test("without a browser: the served HTML of the list holds each row as an ordinary link, and a hard load of a mail holds its header and the list", async ({ context }) => {
  // The page streams its sections (Suspense), so it is NOT claimed to work with JavaScript switched off: a browser without JavaScript keeps showing the loading placeholders (see the next case).
  // What is true, and what a shared link, a reader tool or a slow phone gets first: one HTML document from the server that holds the rows as <a href> and the mail's header as text.
  const list = await context.request.get("/PKG/inbox");
  expect(list.ok()).toBe(true);
  const listHtml = await list.text();
  const hrefs = [...listHtml.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => (m[1] ?? "").replace(/&amp;/g, "&"));
  expect(hrefs.filter((h) => h.split("?")[0] === `/PKG/inbox/${MAIL}`).length, "the mail's row is a plain link").toBeGreaterThanOrEqual(1);
  for (let g = 1; g <= COUNT; g += 1) expect(hrefs.some((h) => h.split("?")[0] === `/PKG/inbox/t355-f${String(g).padStart(2, "0")}`), `filler ${g} is a plain link`).toBe(true);
  expect(listHtml).toContain("Select a mail to read it.");

  const mail = await context.request.get(`/PKG/inbox/${MAIL}`);
  expect(mail.ok()).toBe(true);
  const mailHtml = await mail.text();
  expect(mailHtml).toContain(SUBJECT);
  expect(mailHtml).toContain("Alice (Alpha Co)");
  const mailHrefs = [...mailHtml.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => (m[1] ?? "").replace(/&amp;/g, "&"));
  expect(mailHrefs.some((h) => h.split("?")[0] === "/PKG/inbox/t355-f01"), "the list is in the same document").toBe(true);
  expect(mailHrefs.some((h) => h.split("?")[0] === "/PKG/inbox"), "the way back to the list is a plain link").toBe(true);
});

test("JavaScript switched off: the rows and the mail's header are in the document and no Send is offered (the streamed sections are NOT shown: not claimed)", async ({ browser, context, baseURL }) => {
  const cookies = await context.cookies();
  const noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 }, baseURL });
  try {
    await noJs.addCookies(cookies);
    const page = await noJs.newPage();
    await page.goto("/PKG/inbox", { waitUntil: "load" });
    const listRows = await page.locator('[data-testid="inbox-list"] li').count();
    const listVisible = listRows > 0 && (await page.locator('[data-testid="inbox-list"] li').first().isVisible());
    await page.goto(`/PKG/inbox/${MAIL}`, { waitUntil: "load" });
    const subjectInDom = await page.getByText(SUBJECT).count();
    const subjectVisible = subjectInDom > 0 && (await page.getByText(SUBJECT).first().isVisible());
    const sendButtons = await page.locator('[data-testid="mail-compose-send"]:visible').count();
    // Measured on Dec 3, 2026: the rows and the subject are in the document, and neither is VISIBLE (React shows a streamed section only when its script runs). Whether they are visible is recorded, not asserted:
    // the page is not claimed to work without JavaScript (the same as the Finance page, e2e/finance-basis.spec.ts), and a later change that makes them visible must not fail this case.
    test.info().annotations.push({ type: "no-js", description: JSON.stringify({ listRows, listVisible, subjectInDom, subjectVisible, sendButtons }) });
    expect(listRows, "the rows are in the document").toBeGreaterThan(0);
    expect(subjectInDom, "the mail's subject is in the document").toBeGreaterThan(0);
    expect(sendButtons, "Send needs JavaScript: no Send without it").toBe(0);
  } finally {
    await noJs.close();
  }
});
