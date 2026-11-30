// T-327 and T-328 (app part) in a browser: the group Inbox names each row's mailbox, says how the first screen is made up, and shows one company or one mailbox. WRITTEN, NOT RUN by the builder: the lead runs Playwright once.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/group-inbox-mailboxes.spec.ts pnpm e2e:brain --project=desktop
// Same switches and session helper as group-pages.spec.ts. The fixture (fixtures/group-home.sql) has the owner's mailbox ops@example.test in PKG (3 messages: PKG 1, noreply, 3 ...) and nc-ops@example.test in NC.
// This spec adds a SECOND synthetic Google mailbox to PKG (second@example.test, one message) and removes it again.
import { expect, test } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { OWNER, makeSignIn } from "./group-session";

const GROUP_ON = process.env.E2E_GROUP_VIEW === "1";
const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "");
test.skip(!GROUP_ON || process.env.GROUP_SEED !== "1", "run with E2E_GROUP_VIEW=1 GROUP_SEED=1");
test.setTimeout(240_000);

const PKG2 = "00000000-0000-4000-8000-0000003270a9";
const FOREIGN = "00000000-0000-4000-8000-0000003270ff";

test.describe.configure({ mode: "serial" });
test.beforeAll(() => {
  sql("update core.lanes set enabled = true where code = 'NC';");
  sql(`insert into core.connections (id, lane_id, provider, external_account_id, status, features, last_sync_at, owner_user_id)
       select '${PKG2}'::uuid, 'PKG', 'google', 'second@example.test', 'active', '{}', now(), (select id from auth.users where email = '${OWNER}') on conflict (id) do nothing;`);
  sql(`insert into comms.message_index (lane_id, connection_id, provider, message_id, thread_id, from_address, from_name, to_recipients, subject, received_at, is_read, is_important, labels, is_auth_pass, folder)
       values ('PKG', '${PKG2}', 'google', 'g327-second1', 'g327t-second1', 'sam@acme.example.test', 'Sam', '[{"address":"second@example.test"}]', 'Fixture T-327: second mailbox', now() - interval '10 minutes', false, false, '{INBOX}', true, 'INBOX') on conflict do nothing;`);
});
test.afterAll(() => {
  sql(`delete from comms.message_index where connection_id = '${PKG2}';`);
  sql(`delete from core.connections where id = '${PKG2}';`);
});
test.beforeEach(async ({ context }) => {
  await signInAs(context, OWNER);
});

test("T-327: every row names its mailbox and the line above the list counts the rows drawn per mailbox", async ({ page }) => {
  await page.goto("/group/inbox");
  await expect(page.getByTestId("group-inbox-list")).toBeVisible({ timeout: 60_000 });
  const labels = await page.getByTestId("inbox-source-label").allInnerTexts();
  expect(labels).toContain("Gmail · second@example.test");
  expect(labels).toContain("Gmail · ops@example.test");
  const line = await page.getByTestId("group-inbox-makeup").innerText();
  expect(line).toMatch(/^The \d+ newest across 3 mailboxes: /);
  for (const box of ["ops@example.test", "nc-ops@example.test", "second@example.test"]) expect(line).toContain(box);
  const rows = await page.getByTestId("group-inbox-list").locator("li").count();
  const counts = [...line.matchAll(/\) (\d+)(?:,|$)/g)].reduce((n, m) => n + Number(m[1]), 0);
  expect(counts).toBe(rows);
});

test("T-327: a company chip shows only that company", async ({ page }) => {
  await page.goto("/group/inbox");
  await expect(page.getByTestId("group-inbox-list")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("group-inbox-company-chip").filter({ hasText: "Pub K Group" }).click();
  await expect(page).toHaveURL(/\/group\/inbox\?company=PKG$/);
  const chips = await page.getByTestId("inbox-company-chip").allInnerTexts();
  expect(chips.length).toBeGreaterThan(0);
  expect(new Set(chips)).toEqual(new Set(["Pub K Group"]));
  await expect(page.getByTestId("group-inbox-company-chips").getByRole("link", { name: "Pub K Group" })).toHaveAttribute("aria-current", "page");
});

test("T-328: a mailbox chip shows only that mailbox; the choice survives the filter tabs", async ({ page }) => {
  await page.goto("/group/inbox?company=PKG");
  await page.getByTestId("group-inbox-mailbox-chip").filter({ hasText: "second@example.test" }).click();
  await expect(page).toHaveURL(new RegExp(`company=PKG&mailbox=${PKG2}$`));
  await expect(page.getByTestId("group-inbox-list").locator("li")).toHaveCount(1);
  await expect(page.getByTestId("inbox-source-label")).toHaveText("Gmail · second@example.test");
  // control: no row of the company's OTHER mailbox is drawn, and every drawn row names the chosen mailbox
  expect((await page.getByTestId("inbox-source-label").allInnerTexts()).every((t) => t === "Gmail · second@example.test")).toBe(true);
  expect(await page.getByTestId("group-inbox-list").innerText()).not.toContain("ops@example.test");
  await expect(page.getByTestId("group-inbox-list").locator("a[href*='g327-second1']")).toHaveCount(1);
  await page.getByRole("navigation", { name: "Filter mail" }).getByRole("link", { name: "Unread" }).click();
  await expect(page).toHaveURL(new RegExp(`filter=unread&company=PKG&mailbox=${PKG2}$`));
});

test("T-328: a connection id that is not the caller's own mailbox of that company changes nothing and is not echoed", async ({ page }) => {
  // Next's own page data (in `page.content()`) repeats the address's query string, so the page is not searched as text: what counts is that no link and no data- attribute carries the value,
  // that the visible text does not, and that no mailbox chip is current.
  const state = async () => ({
    list: await page.getByTestId("group-inbox-list").innerText(),
    rows: await page.getByTestId("group-inbox-list").locator("li").count(),
  });
  const echoes = (value: string) =>
    page.evaluate((v) => {
      const hits: string[] = [];
      for (const el of document.querySelectorAll("body *:not(script)")) for (const a of el.attributes) if ((a.name === "href" || a.name.startsWith("data-")) && a.value.includes(v)) hits.push(`${el.tagName}[${a.name}]`);
      return hits;
    }, value);
  const baseline: Record<string, { list: string; rows: number }> = {};
  for (const company of ["PKG", "NC"]) {
    await page.goto(`/group/inbox?company=${company}`);
    await expect(page.getByTestId("group-inbox-list")).toBeVisible({ timeout: 60_000 });
    baseline[company] = await state();
  }
  const cases: { company: string; q: string; value: string }[] = [
    { company: "PKG", q: `company=PKG&mailbox=${FOREIGN}`, value: FOREIGN },
    { company: "NC", q: `company=NC&mailbox=${PKG2}`, value: PKG2 }, // a mailbox of ANOTHER company: with NC chosen only NC's mailbox chips are drawn, so nothing on the page may carry this id
    { company: "PKG", q: "company=PKG&mailbox=not-a-uuid", value: "not-a-uuid" },
  ];
  for (const c of cases) {
    await page.goto(`/group/inbox?${c.q}`);
    await expect(page.getByTestId("group-inbox-list")).toBeVisible({ timeout: 60_000 });
    expect(await echoes(c.value), c.q).toEqual([]);
    for (const v of [FOREIGN, "not-a-uuid", c.value]) expect(await page.locator("main").innerText(), c.q).not.toContain(v);
    for (const chip of await page.getByTestId("group-inbox-mailbox-chip").all()) await expect(chip, c.q).not.toHaveAttribute("aria-current", "page");
    const now = await state();
    expect(now.rows, c.q).toBe((baseline[c.company] as { rows: number }).rows);
    expect(now.list, c.q).toBe((baseline[c.company] as { list: string }).list);
  }
});
