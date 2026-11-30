// T-311 (docs/specs/group-view.md 16 tests 2, 3, 5, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 21 and the 14 accessibility checks) in a browser, against the LOCAL stack with the SYNTHETIC two-company fixture.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/group-home.spec.ts pnpm e2e:brain --project=desktop   (and --project=iphone for the phone layout test).
//   * E2E_GROUP_VIEW=1: scripts/e2e-server.mjs gives the TEST server GROUP_VIEW_NAME="Sample Group" and ENABLED_LANES=NC,PKG.
//   * GROUP_SEED=1: scripts/e2e-reset.mjs loads e2e/fixtures/group-home.sql after the reset and removes it again at the end of the run (Playwright's global teardown).
// The sessions come from the API (e2e/group-session.ts), not the UI. Where a membership is changed with SQL it is put back in `finally`. Skipped unless both variables are set.
// Tests of 16 that stay unit or component tests by design (not here): 1, 4, 6 (HTTP spec zz-group-http.spec.ts), 10 (a company's reads cannot fail honestly in the local stack; lib/group-home.test.ts and
// components/group-home-*.test.tsx), 19, 20 (lib/group-home.test.ts, tests/group-structure.test.ts), 22 (components/company-home-snapshots.test.tsx).
import { expect, test, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { ADMIN, attentionSettled, makeSignIn, openGroup, OWNER, VIEWER } from "./group-session";

const GROUP_ON = process.env.E2E_GROUP_VIEW === "1";
const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? ""); // the key is set by scripts/e2e-reset.mjs from the local stack

test.skip(!GROUP_ON || process.env.GROUP_SEED !== "1", "run with E2E_GROUP_VIEW=1 GROUP_SEED=1 (the group is on and the two-company fixture is loaded)");
test.setTimeout(240_000);

// The fixture enables NC (the test server lists NC,PKG). zz-group-http.spec.ts switches NC off again when its group tests end, and Playwright runs a project's files before the next project's, so the iphone
// project would otherwise start with NC disabled: enable it for this file's tests (idempotent; group-home-down.sql puts it back at the end of the run).
test.beforeAll(() => sql("update core.lanes set enabled = true where code = 'NC';"));

const isDesktop = () => test.info().project.name === "desktop";
const onlyDesktop = () => test.skip(!isDesktop(), "content checks run once, on the desktop project");

/** A check in the LOCAL database: runs a `select count(*)` and fails the test (the psql call throws) when the count is not `want`. */
const sqlCheck = (query: string, want: number) => sql(`do $$ begin if (${query}) <> ${String(want)} then raise exception 'expected ${String(want)} from: ${query.replace(/'/g, "''")}'; end if; end $$;`);

/** Visible text of an element (innerText: what a person reads). */
const textOf = (page: Page, testid: string) => page.getByTestId(testid).innerText();

test.describe("group Home for the owner (member of NC, PKG and the separate-plane NL)", () => {
  test.beforeEach(async ({ context }) => {
    onlyDesktop();
    await signInAs(context, OWNER);
  });

  // ---- 16 test 2
  test("2: the group is the first item of the company list, above Nichols Capital and Pub K Group; choosing it opens /group", async ({ page }) => {
    await page.goto("/PKG");
    const switcher = page.locator("[data-slot=lane-switcher]").first();
    await switcher.locator("summary").click();
    const names = await switcher.locator("ul a").allInnerTexts();
    expect(names.map((n) => n.trim())).toEqual(["Sample Group", "Nichols Capital", "Pub K Group"]);
    await switcher.locator("ul a", { hasText: "Sample Group" }).click();
    await expect(page).toHaveURL(/\/group$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  });

  // ---- 16 test 5
  test("5: no NL name, row, count or link anywhere on the page, in the menu or in the company list", async ({ page }) => {
    await openGroup(page);
    const html = await page.content();
    for (const hidden of ["Nichols Law", "/NL", ">NL<", "Personal", "Ask Pub K", "Pub K Institute"]) expect(html, hidden).not.toContain(hidden);
    await page.locator("[data-slot=lane-switcher]").first().locator("summary").click();
    expect(await page.locator("[data-slot=lane-switcher]").first().locator("ul a").allInnerTexts()).toEqual(["Sample Group", "Nichols Capital", "Pub K Group"]);
    expect((await page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))).filter((h) => /^\/(NL|P|APK|PKI)(\/|$)/.test(h))).toEqual([]);
  });

  // ---- 16 test 7
  test("7: at most 5 attention rows, ordered by band then newest then company; each row has its company chip; 'N more in {Company}' per company with unshown items", async ({ page }) => {
    await openGroup(page);
    const rows = page.getByTestId("attention-item");
    await expect(rows).toHaveCount(5);
    const subjects = await rows.getByTestId("attention-subject").allInnerTexts();
    expect(subjects.map((s) => s.replace(/\s+/g, " ").trim().split(":")[0] + ":")).toEqual(["Fixture NC 1:", "Fixture PKG 1:", "Fixture NC 2:", "Fixture PKG 3:", "Fixture NC 3:"]);
    const chips = await rows.getByTestId("attention-lane-chip").allInnerTexts();
    expect(chips.map((c) => c.trim())).toEqual(["Nichols Capital", "Pub K Group", "Nichols Capital", "Pub K Group", "Nichols Capital"]);
    const more = await page.getByTestId("group-more-in").evaluateAll((as) => as.map((a) => ({ text: (a.textContent ?? "").replace(/\s+/g, " ").trim(), href: a.getAttribute("href") })));
    expect(more).toEqual([
      { text: "1 more in Nichols Capital →", href: "/NC/inbox" },
      { text: "2 more in Pub K Group →", href: "/PKG/inbox" },
    ]);
    expect(await textOf(page, "group-attention-slot")).toContain("Top 5 across 2 companies from the last 2 days");
  });

  // ---- 16 test 8
  test("8: the PKG thread PKG's summary marks 'no reply needed' is not listed, and the next item moves up", async ({ page }) => {
    await openGroup(page);
    const text = await textOf(page, "group-attention");
    expect(text).not.toContain("Fixture PKG noreply");
    expect(text).toContain("Fixture NC 3"); // would be the 6th without the removal
    // the removed thread is not counted in "N more" either: PKG has 5 threads, one removed, two shown in the list's top 5, two more
    expect(text).toContain("2 more in Pub K Group");
  });

  // ---- 16 test 11
  test("11: the same invitation in both calendars is one row with both chips; two different overlapping meetings each name the other company", async ({ page }) => {
    await openGroup(page);
    const today = page.getByTestId("group-today");
    const shared = today.getByTestId("calendar-event").filter({ hasText: "Fixture shared board sync" });
    await expect(shared).toHaveCount(1);
    expect((await shared.getByTestId("event-company-chip").allInnerTexts()).map((c) => c.trim()).sort()).toEqual(["Nichols Capital", "Pub K Group"]);
    const pkg = today.getByTestId("calendar-event").filter({ hasText: "Fixture PKG pricing call" });
    const nc = today.getByTestId("calendar-event").filter({ hasText: "Fixture NC lender call" });
    await expect(pkg.getByTestId("event-overlaps")).toContainText("Overlaps a Nichols Capital meeting");
    await expect(nc.getByTestId("event-overlaps")).toContainText("Overlaps a Pub K Group meeting");
    await expect(shared.getByTestId("event-overlaps")).toHaveCount(0);
  });

  // ---- 16 test 12
  test("12: Next 7 days gives the meetings per company and no total; the shared invitation is one row", async ({ page }) => {
    await openGroup(page);
    const summary = (await textOf(page, "group-ahead-summary")).replace(/\s+/g, " ").trim();
    expect(summary).toMatch(/Nichols Capital 3 meetings/);
    expect(summary).toMatch(/Pub K Group 3 meetings/);
    expect(summary).not.toMatch(/total|\b6 meetings|\ball\b/i);
    const ahead = page.getByTestId("group-ahead");
    const sharedRow = ahead.locator("li").filter({ hasText: "Fixture shared later review" });
    await expect(sharedRow).toHaveCount(1);
    expect((await sharedRow.getByTestId("event-company-chip").allInnerTexts()).map((c) => c.trim()).sort()).toEqual(["Nichols Capital", "Pub K Group"]);
  });

  // ---- 16 test 13 (with the network check)
  test("13: ONE card 'Today at a glance' across both companies (chips, names, links to each Home), no Regenerate control, and no request to a briefing action, a model host or any POST / Next-Action from /group", async ({ page }) => {
    const seen: { method: string; url: string; headers: Record<string, string> }[] = [];
    page.on("request", (r) => seen.push({ method: r.method(), url: r.url(), headers: r.headers() }));
    await openGroup(page);
    await page.waitForTimeout(5_000); // a few seconds after the load: nothing may start by itself
    await expect(page.getByRole("heading", { level: 2, name: "Today at a glance" })).toBeVisible();
    await expect(page.getByTestId("group-combined-summary")).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 2, name: /summary$/ })).toHaveCount(0); // no per-company summary cards
    await expect(page.getByTestId("group-summary-across")).toHaveText("Across Nichols Capital and Pub K Group");
    const card = page.getByTestId("group-combined-summary");
    await expect(card.getByTestId("company-chip").first()).toBeVisible();
    expect((await card.getByTestId("company-chip").allInnerTexts()).map((c) => c.trim()).sort()).toEqual(["Nichols Capital", "Nichols Capital", "Pub K Group", "Pub K Group"]); // the shared priority carries both chips
    await expect(card.getByTestId("group-summary-part")).toHaveCount(2);
    for (const name of ["Nichols Capital", "Pub K Group"]) {
      await expect(card.getByRole("heading", { level: 3, name })).toBeVisible();
      await expect(card.getByRole("link", { name: `Full summary on ${name} Home` })).toBeVisible();
    }
    await expect(card.getByRole("link", { name: /Full summary on Nichols Capital Home/ })).toHaveAttribute("href", "/NC");
    await expect(card.getByRole("link", { name: /Full summary on Pub K Group Home/ })).toHaveAttribute("href", "/PKG");
    await expect(page.getByRole("button", { name: /regenerate|run now|prepare|refresh summary|ask jarvis/i })).toHaveCount(0);
    expect(seen.length).toBeGreaterThan(5);
    // T-316: loading the page (and waiting) sends nothing that writes: the only POST a group page can lead to is a reply request after the person clicked Reply (test 22 below).
    expect(seen.filter((r) => r.method !== "GET" && r.method !== "HEAD"), "no POST (no server action) on load of /group").toEqual([]);
    expect(seen.filter((r) => "next-action" in r.headers), "no request carries a Next-Action header").toEqual([]);
    expect(seen.filter((r) => /briefing|anthropic|openai|api\.anthropic|generativelanguage/i.test(r.url)), "no briefing action or model host").toEqual([]);
    for (const r of seen.filter((x) => /^https?:/.test(x.url))) expect(new URL(r.url).hostname, r.url).toBe("127.0.0.1"); // every request goes to the local server (no model or other external host)
  });

  // ---- T-316 (Reply on a row, in the row's own company). Local fixture: PKG's policy (seed) allows an email write, NC's (seed default) allows none, and the owner owns the mailbox in both; so the owner sees Reply on
  // PKG rows and on no NC row. To make that independent of the seed, this describe sets both policies itself and puts them back in afterAll (synthetic data, LOCAL database only).
  test.describe("T-316: Reply on a row", () => {
    test.beforeAll(() => sql("update core.lane_policies set write_actions_allowed = '{}' where lane_id = 'NC'; update core.lane_policies set write_actions_allowed = array['email_draft','email_send','calendar','monday','notion']::text[] where lane_id = 'PKG';"));
    test.afterAll(() => sql("update core.lane_policies set write_actions_allowed = '{}' where lane_id = 'NC'; update core.lane_policies set write_actions_allowed = array['email_draft','email_send','calendar','monday','notion']::text[] where lane_id = 'PKG';")); // the seed's own values (supabase/core/supabase/seed.sql)

    test("22: Reply shows on the rows of the company that allows it (PKG) and on no row of the one that does not (NC), with nothing that says why", async ({ page }) => {
      await openGroup(page);
      const rows = page.getByTestId("attention-item");
      await expect(rows).toHaveCount(5);
      for (const row of await rows.all()) {
        const lane = await row.getAttribute("data-lane");
        await expect(row.getByTestId("attention-reply"), String(lane)).toHaveCount(lane === "PKG" ? 1 : 0);
        if (lane === "NC") await expect(row).not.toContainText(/reply/i);
      }
    });

    // What the LOCAL stack can show: the fixture's mailbox is a synthetic connection with no Google account behind it, so the server refuses to prepare a proposal for it
    // ("An email can only be sent from the connected mailbox", 400). The test therefore proves the path, not a created proposal: the drawer opens for the row's own company, every
    // request goes to that company's route with the message id and nothing else, the server decides, and no proposal appears in ANY company. A created proposal is covered with a fake
    // server in components/reply-drawer.test.tsx and lib/reply-route-lanes.test.ts; a real one needs a real connected mailbox (the PR note says how to check it by hand).
    test("22: Reply opens the drawer titled with the mailbox and the company; only that company's route is called, only after the click; the server decides, and nothing is created in the other company or sent", async ({ page }) => {
      const seen: { method: string; url: string; body: string | null }[] = [];
      const answers: { url: string; status: number; action: string | undefined }[] = [];
      page.on("request", (r) => seen.push({ method: r.method(), url: r.url(), body: r.postData() }));
      page.on("response", (r) => {
        if (r.request().method() === "POST") answers.push({ url: r.url(), status: r.status(), action: (JSON.parse(r.request().postData() ?? "{}") as { action?: string }).action });
      });
      await openGroup(page);
      await page.waitForTimeout(3_000);
      expect(seen.filter((r) => r.method !== "GET" && r.method !== "HEAD"), "no POST before the click").toEqual([]);
      sqlCheck("select count(*) from act.proposed_actions where id <> '00000000-0000-4000-8000-0000003110d1'", 0);
      const row = page.getByTestId("attention-item").filter({ hasText: "Fixture PKG 1" });
      await row.getByTestId("attention-reply").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Reply from ops@example.test in Pub K Group");
      await expect(page.getByTestId("sends-as")).toContainText("ops@example.test");
      await expect(dialog.getByRole("link", { name: "Full thread" })).toHaveAttribute("href", "/PKG/inbox/g311-pkg1");
      await page.getByTestId("reply-body").fill("Synthetic reply text.");
      await page.getByTestId("reply-save").click();
      await expect.poll(() => answers.filter((a) => a.action === "propose_reply").length).toBe(1);
      const writes = seen.filter((r) => r.method !== "GET" && r.method !== "HEAD");
      for (const w of writes) {
        expect(w.method).toBe("POST");
        expect(new URL(w.url).pathname, w.url).toBe("/api/lanes/PKG/approvals"); // the row's own company, never NC
        expect(["reply_context", "draft_reply", "propose_reply"], String(w.body)).toContain((JSON.parse(w.body ?? "{}") as { action?: string }).action);
      }
      expect(writes.filter((w) => (JSON.parse(w.body ?? "{}") as { action?: string }).action === "propose_reply")).toHaveLength(1);
      expect(JSON.parse(writes.find((w) => (JSON.parse(w.body ?? "{}") as { action?: string }).action === "propose_reply")?.body ?? "{}")).toMatchObject({ action: "propose_reply", messageId: "g311-pkg1", bodyText: "Synthetic reply text." });
      expect(JSON.stringify(writes.map((w) => w.body))).not.toMatch(/approve|connectionId|laneId|g311-nc/);
      // the server's answer for the synthetic mailbox: refused, with the fixed sentence (never a silent success)
      expect(answers.find((a) => a.action === "propose_reply")?.status).toBe(400);
      await expect(dialog.getByRole("alert")).toHaveText("An email can only be sent from the connected mailbox.");
      // nothing was created anywhere (the fixture's own proposal is the only row), and nothing is approved, executing or executed
      sqlCheck("select count(*) from act.proposed_actions where id <> '00000000-0000-4000-8000-0000003110d1'", 0);
      sqlCheck("select count(*) from act.proposed_actions where lane_id = 'NC'", 0);
      sqlCheck("select count(*) from act.proposed_actions where status::text in ('executing','executed','verified','approved')", 0);
    });

    test("22: an address with ?reply={message id} opens no drawer on the group page and requests nothing (a link cannot start a message read)", async ({ page }) => {
      const posts: string[] = [];
      page.on("request", (r) => {
        if (r.method() !== "GET" && r.method() !== "HEAD") posts.push(`${r.method()} ${r.url()}`);
      });
      await page.goto("/group?reply=g311-pkg1");
      await expect(page.getByTestId("attention-item").first()).toBeVisible();
      await expect(page.getByTestId("attention-item").filter({ hasText: "Fixture PKG 1" }).getByTestId("attention-reply")).toBeVisible(); // the control is there; it waits for a click
      await page.waitForTimeout(3_000);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(posts).toEqual([]);
    });
  });

  // ---- 16 test 14
  test("14: Money by company has one row (Pub K Group) with Cash labelled 'book balance', an 'As of' per figure, the caption, and no total row", async ({ page }) => {
    await openGroup(page);
    const money = page.getByTestId("group-money");
    await expect(money).toBeVisible();
    const rows = money.getByTestId("money-row");
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAttribute("data-lane", "PKG");
    await expect(rows).toContainText("Pub K Group");
    await expect(money.getByRole("columnheader", { name: "Cash (book balance)" })).toBeVisible();
    const cash = rows.getByTestId("money-cash");
    await expect(cash).toContainText("$48,250.00");
    await expect(cash).toContainText(/As of /);
    await expect(rows.getByTestId("money-ar30")).toContainText(/As of /);
    await expect(money.getByTestId("money-caption")).toHaveText("By company. Not a group total. Only companies whose finance you can see are listed.");
    expect(await money.locator("tbody").innerText(), "no total row").not.toMatch(/total/i);
    expect(await money.locator("tbody tr").count()).toBe(1);
    expect(await money.innerText()).not.toContain("Nichols Capital"); // NC has no QuickBooks and hides finance: nothing is drawn for it
  });

  // ---- 16 test 16
  test("16: Open on a PKG row goes to /PKG/inbox/{id}; with the PKG membership removed meanwhile the same URL answers the 404 page", async ({ page }) => {
    await openGroup(page);
    const row = page.getByTestId("attention-item").filter({ hasText: "Fixture PKG 1:" });
    const open = row.getByTestId("attention-open");
    await expect(open).toHaveAttribute("aria-label", /^Open in Pub K Group: Fixture PKG 1:/);
    await open.click();
    await expect(page).toHaveURL(/\/PKG\/inbox\/[^/?#]+$/);
    const url = new URL(page.url());
    expect(decodeURIComponent(url.pathname)).toContain("g311-pkg1");
    const ok = await page.goto(url.pathname);
    expect(ok?.status()).toBe(200);
    try {
      sql("delete from core.memberships where lane_id = 'PKG' and user_id = (select id from auth.users where email = 'owner@example.test');");
      const res = await page.goto(url.pathname);
      expect(res?.status(), "after losing the PKG membership the stale link answers 404").toBe(404);
    } finally {
      sql("insert into core.memberships (user_id, lane_id, role) select id, 'PKG', 'owner' from auth.users where email = 'owner@example.test' on conflict do nothing;");
    }
    expect((await page.goto(url.pathname))?.status()).toBe(200);
  });

  // ---- 16 test 17
  test("17: with the NC membership removed, the next render of /group (a reload runs the same server check the 5-minute router.refresh() does) redirects to /", async ({ page }) => {
    await openGroup(page);
    try {
      sql("delete from core.memberships where lane_id = 'NC' and user_id = (select id from auth.users where email = 'owner@example.test');");
      await page.reload();
      await expect(page).not.toHaveURL(/\/group/, { timeout: 30_000 });
      await expect(page).toHaveURL(/\/PKG$/, { timeout: 30_000 }); // the group sends the person to "/", which sends a one-company person to that company
    } finally {
      sql("insert into core.memberships (user_id, lane_id, role) select id, 'NC', 'owner' from auth.users where email = 'owner@example.test' on conflict do nothing;");
    }
    await page.goto("/group");
    await attentionSettled(page);
    await expect(page.getByTestId("group-attention")).toBeVisible({ timeout: 30_000 });
  });

  // ---- 16 test 21
  test("21: on a group page the side menu shows only group pages; the company switcher keeps the page when the company has it, otherwise opens its Home", async ({ page }) => {
    await page.goto("/group");
    const menu = page.getByRole("navigation", { name: "Main" });
    const links = (await menu.getByRole("link").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    expect(links).toEqual(expect.arrayContaining(["Home", "Contacts"]));
    for (const forbidden of ["Approvals", "Projects", "Settings", "Claude"]) expect(links, forbidden).not.toContain(forbidden); // Inbox, Calendar, Finance and Messages are group pages (T-312 to T-315)
    for (const l of await menu.getByRole("link").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))) expect(l, l).toMatch(/^\/group(\/|$)/);
    await page.goto("/group/contacts");
    await page.locator("[data-slot=lane-switcher]").first().locator("summary").click();
    const hrefs = await page.locator("[data-slot=lane-switcher]").first().locator("ul a").evaluateAll((as) => as.map((a) => ({ name: (a.textContent ?? "").trim(), href: a.getAttribute("href") })));
    expect(hrefs.find((h) => h.name === "Pub K Group")?.href).toBe("/PKG/contacts");
    // The other half (a company that lacks the group page opens its Home) has no case here: the group's pages are Home and Contacts, and Contacts belongs to no module, so every company
    // (NC with limit_to_enabled_modules included) has it. It is the company side's rule (requireModule, lib/lane-modules.ts) and is tested there.
    expect(hrefs.find((h) => h.name === "Nichols Capital")?.href).toBe("/NC/contacts");
    await page.goto("/group");
    await page.locator("[data-slot=lane-switcher]").first().locator("summary").click();
    expect(await page.locator("[data-slot=lane-switcher]").first().locator("ul a").evaluateAll((as) => as.map((a) => a.getAttribute("href")))).toEqual(["/group", "/NC", "/PKG"]);
  });
});

test.describe("one person, one company (viewer@) and a person whose NC role has no mail view (admin-technical@)", () => {
  test.beforeEach(() => onlyDesktop());

  // ---- 16 test 3
  test("3: a person who can open only PKG has no group entry, and /group sends them away", async ({ page, context }) => {
    await signInAs(context, VIEWER);
    await page.goto("/PKG");
    expect(await page.content()).not.toContain("Sample Group");
    expect(await page.locator("a[href='/group']").count()).toBe(0);
    await page.goto("/group");
    await expect(page).toHaveURL(/\/PKG$/, { timeout: 30_000 }); // "/" sends a one-company person to that company's Home
  });

  // ---- 16 test 9
  test("9: when the NC role has no mail view there is no NC attention row and no NC mail line; the PKG mail of the same person shows", async ({ page, context }) => {
    await signInAs(context, ADMIN);
    await openGroup(page);
    const section = await textOf(page, "group-attention-slot");
    expect(section).toContain("Fixture admin PKG"); // positive control: the person's own PKG mail is there
    expect(section).not.toContain("Fixture admin NC");
    expect(section).not.toContain("Nichols Capital");
    await expect(page.getByTestId("group-attention").getByTestId("group-no-mailbox")).toHaveCount(0);
    await expect(page.getByTestId("group-lane-unavailable")).toHaveCount(0);
    expect(await textOf(page, "group-calendar-slot")).not.toContain("Nichols Capital");
  });

  // ---- 16 test 15
  test("15: a person without the finance view in PKG (and none in NC) sees no Money by company and no text that says finance exists", async ({ page, context }) => {
    // viewer@ is seeded with the `finance` view in PKG. For this test only it loses it and also becomes a viewer in NC (no finance view there either): a member of both companies with no finance view.
    // (admin-technical@ cannot be used: its NC role holds the finance view, and a role that cannot read lane_config sees NC's modules as unlimited, so NC would be drawn as "Connect QuickBooks".)
    try {
      sql(`update core.memberships set views = '{}' where lane_id = 'PKG' and user_id = (select id from auth.users where email = '${VIEWER}');
insert into core.memberships (user_id, lane_id, role, views) select id, 'NC', 'viewer', '{}' from auth.users where email = '${VIEWER}' on conflict do nothing;`);
      await signInAs(context, VIEWER);
      await openGroup(page);
      await expect(page.getByTestId("group-money")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: /money/i })).toHaveCount(0);
      const main = await page.locator("main").innerText();
      expect(main).not.toMatch(/money|finance|quickbooks|book balance|cash/i);
    } finally {
      sql(`delete from core.memberships where lane_id = 'NC' and user_id = (select id from auth.users where email = '${VIEWER}');
update core.memberships set views = '{finance}' where lane_id = 'PKG' and user_id = (select id from auth.users where email = '${VIEWER}');`);
    }
  });
});

// ---------------------------------------------------------------------------------------------------- 16 test 18 and the layout at 375 px (desktop and iphone projects)
test.describe("phone layout at 375 px", () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test("18: order approvals, the combined card, attention, Today, Next 7 days, money; every chip inside the screen and not cut; no sideways scroll", async ({ page, context }) => {
    await signInAs(context, OWNER);
    await openGroup(page);
    const top = async (testid: string) => (await page.getByTestId(testid).first().boundingBox())?.y ?? Number.NaN;
    const order = ["group-approvals-line", "group-combined-summary", "group-attention", "group-today", "group-ahead", "group-money"];
    const ys = [];
    for (const id of order) ys.push(await top(id));
    for (const y of ys) expect(Number.isNaN(y)).toBe(false);
    expect([...ys].sort((a, b) => a - b), `visual order of ${order.join(", ")}: ${ys.join(", ")}`).toEqual(ys);
    // DOM order agrees with the visual order (CSS order): the approvals line, the combined card, the attention card, Today, Next 7 days, Money
    const domOrder = await page.evaluate(() => {
      const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
      const els = ["group-approvals-line", "group-combined-summary", "group-attention", "group-today", "group-ahead", "group-money"].map(q);
      return els.map((e) => (e ? Array.prototype.indexOf.call(document.querySelectorAll("*"), e) : -1));
    });
    expect(domOrder.every((i) => i > -1), `every block exists: ${domOrder.join(", ")}`).toBe(true);
    expect([...domOrder].sort((a, b) => a - b), `DOM order is the phone order (approvals, the combined card, attention, Today, Next 7 days, money): ${domOrder.join(", ")}`).toEqual(domOrder);
    // chips fully inside the viewport and not clipped
    const boxes = await page.evaluate(() =>
      [...document.querySelectorAll("[data-testid=attention-lane-chip], [data-testid=event-company-chip], [data-testid=attention-chip]")].map((e) => {
        const r = e.getBoundingClientRect();
        return { text: (e.textContent ?? "").trim(), left: r.left, right: r.right, clipped: e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1, hidden: r.width === 0 };
      }),
    );
    expect(boxes.length).toBeGreaterThanOrEqual(8);
    for (const b of boxes.filter((x) => !x.hidden)) {
      expect(b.left, `${b.text} left`).toBeGreaterThanOrEqual(0);
      expect(b.right, `${b.text} right`).toBeLessThanOrEqual(375);
      expect(b.clipped, `${b.text} clipped`).toBe(false);
    }
    const overflow = await page.evaluate(() => {
      const w = window.innerWidth;
      const wide = [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > w + 0.5 && getComputedStyle(e).position !== "fixed").map((e) => `${e.tagName.toLowerCase()}[${e.getAttribute("data-testid") ?? e.className.toString().slice(0, 40)}] right=${Math.round(e.getBoundingClientRect().right)}`);
      return { scrollWidth: document.documentElement.scrollWidth, innerWidth: w, wide: wide.slice(0, 12) };
    });
    expect(overflow.scrollWidth, `no horizontal scroll: ${JSON.stringify(overflow)}`).toBeLessThanOrEqual(overflow.innerWidth);
    // all five attention rows on a phone
    await expect(page.getByTestId("attention-item")).toHaveCount(5);
    // the combined card is not folded; each "More from {Company}" is (a native details, closed)
    // the fixture gives Pub K Group three lines: two show, the third is under its "More", and Nichols Capital (one line) has none
    const more = page.getByTestId("group-summary-more");
    await expect(more).toHaveCount(1);
    expect(await more.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    await expect(more.locator("summary")).toHaveText("More from Pub K Group");
    await expect(page.getByText("Fixture third line for Pub K Group.")).toBeHidden();
    await more.locator("summary").click();
    await expect(page.getByText("Fixture third line for Pub K Group.")).toBeVisible();
  });
});

test.describe("phone layout: comparison (information only)", () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test("company Home at 375 px: whether the page already scrolls sideways without the group view", async ({ page, context }) => {
    await signInAs(context, OWNER);
    await page.goto("/PKG");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached({ timeout: 30_000 });
    await page.waitForFunction(() => document.querySelectorAll("main [class*=animate-pulse]").length === 0, undefined, { timeout: 30_000 });
    const m = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
    console.log(`[group-home.spec] company Home /PKG at 375 px: scrollWidth ${String(m.scrollWidth)}, innerWidth ${String(m.innerWidth)}`);
    test.info().annotations.push({ type: "company-home-375", description: JSON.stringify(m) });
  });
});

// ---------------------------------------------------------------------------------------------------- spec 14: accessibility
test.describe("accessibility of /group (spec 14)", () => {
  test.beforeEach(async ({ context }) => {
    onlyDesktop();
    await signInAs(context, OWNER);
  });

  test("exactly one h1; headings in order and named as the spec says", async ({ page }) => {
    await openGroup(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    const levels = await page.evaluate(() => [...document.querySelectorAll("h1, h2, h3, h4")].filter((h) => (h as HTMLElement).offsetParent !== null || getComputedStyle(h).position === "fixed").map((h) => ({ level: Number(h.tagName[1]), text: (h.textContent ?? "").trim() })));
    expect(levels[0]?.level).toBe(1);
    for (let i = 1; i < levels.length; i++) expect((levels[i] as { level: number }).level - (levels[i - 1] as { level: number }).level, `${levels[i - 1]?.text} -> ${levels[i]?.text}`).toBeLessThanOrEqual(1);
    const h2 = levels.filter((l) => l.level === 2).map((l) => l.text);
    for (const want of ["Needs your attention", "Today", "Next 7 days", "Today at a glance", "Money by company"]) expect(h2, want).toContain(want);
  });

  test("every company chip has text; every Open link is named 'Open in {Company}...'", async ({ page }) => {
    await openGroup(page);
    for (const id of ["attention-lane-chip", "event-company-chip"]) {
      const texts = await page.getByTestId(id).evaluateAll((es) => es.map((e) => (e.textContent ?? "").trim()));
      expect(texts.length, id).toBeGreaterThan(0);
      for (const t of texts) expect(t, id).toMatch(/^(Nichols Capital|Pub K Group)$/);
    }
    const names = await page.getByTestId("attention-open").evaluateAll((es) => es.map((e) => e.getAttribute("aria-label") ?? ""));
    expect(names).toHaveLength(5);
    for (const n of names) expect(n).toMatch(/^Open in (Nichols Capital|Pub K Group): /);
    for (const link of await page.getByTestId("attention-open").all()) await expect(link).toHaveAccessibleName(/^Open in (Nichols Capital|Pub K Group): /);
  });

  test("keyboard: Tab visits every link of the page in DOM order, and the focus is visible on each", async ({ page }) => {
    await openGroup(page);
    const expected = await page.evaluate(() => {
      const main = document.querySelector("main") as HTMLElement;
      const sel = 'a[href], button:not([disabled]), summary, input, select, textarea, [tabindex]:not([tabindex="-1"])';
      return [...main.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }).map((e) => (e.getAttribute("href") ?? e.getAttribute("data-testid") ?? e.tagName) + "|" + (e.getAttribute("aria-label") ?? (e.textContent ?? "").trim().slice(0, 30)));
    });
    expect(expected.length).toBeGreaterThan(10);
    // What each of those elements looks like while NOT focused (outline and box-shadow, the element and its ::after): a focus ring must DIFFER from it (a permanent shadow is not a focus indicator).
    await page.evaluate(() => {
      const main = document.querySelector("main") as HTMLElement;
      const sel = 'a[href], button:not([disabled]), summary, input, select, textarea, [tabindex]:not([tabindex="-1"])';
      const els = [...main.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; });
      const sig = (e: Element) => [getComputedStyle(e), getComputedStyle(e, "::after")].map((s) => [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow].join("/")).join("|");
      const w = window as unknown as { __focusables: Element[]; __unfocused: string[] };
      w.__focusables = els;
      w.__unfocused = els.map(sig);
    });
    await page.evaluate(() => { (document.querySelector("main") as HTMLElement).setAttribute("tabindex", "-1"); (document.querySelector("main") as HTMLElement).focus(); });
    const visited: { key: string; visible: boolean }[] = [];
    for (let i = 0; i < expected.length + 25; i++) {
      await page.keyboard.press("Tab");
      const read = () => page.evaluate(() => {
        const e = document.activeElement as HTMLElement | null;
        if (!e || !e.closest("main") || e === e.closest("main")) return null;
        const own = getComputedStyle(e);
        const after = getComputedStyle(e, "::after");
        const shows = (s: CSSStyleDeclaration) => (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 && s.outlineColor !== "rgba(0, 0, 0, 0)") || (s.boxShadow !== "none" && s.boxShadow !== "");
        const sig = [own, after].map((s) => [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow].join("/")).join("|");
        const w = window as unknown as { __focusables: Element[]; __unfocused: string[] };
        const before = w.__unfocused[w.__focusables.indexOf(e)];
        // Something is drawn AND it differs from the element's own look when it is not focused.
        return { key: (e.getAttribute("href") ?? e.getAttribute("data-testid") ?? e.tagName) + "|" + (e.getAttribute("aria-label") ?? (e.textContent ?? "").trim().slice(0, 30)), visible: (shows(own) || shows(after)) && sig !== before };
      });
      let info = await read();
      // A focus ring may be transitioning in: give it a moment before calling it missing.
      for (let t = 0; info !== null && !info.visible && t < 8; t++) { await page.waitForTimeout(50); info = await read(); }
      if (info === null) { if (visited.length >= expected.length) break; continue; }
      visited.push(info);
    }
    expect(visited.map((v) => v.key)).toEqual(expected);
    expect(visited.filter((v) => !v.visible).map((v) => v.key), "elements with no visible focus indicator").toEqual([]);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`chip text contrast is at least 4.5:1 in ${scheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await openGroup(page);
      const ratios = await page.evaluate(() => {
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
        const SENTINEL = "#fe01fd";
        const rgba = (css: string): [number, number, number, number] => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = SENTINEL; ctx.fillStyle = css; // an unparsable value leaves the sentinel: that is a failure of this check, never a silent black
          if (ctx.fillStyle === SENTINEL) throw new Error(`the colour "${css}" does not parse`);
          ctx.globalCompositeOperation = "copy";
          ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0] as number, d[1] as number, d[2] as number, (d[3] as number) / 255];
        };
        const lum = (c: number[]) => { const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0] as number) + 0.7152 * f(c[1] as number) + 0.0722 * f(c[2] as number); };
        const over = (top: [number, number, number, number], under: [number, number, number, number]): [number, number, number, number] => [0, 1, 2].map((i) => (top[i] as number) * top[3] + (under[i] as number) * (1 - top[3])).concat([1]) as [number, number, number, number];
        const backdrop = (el: Element): [number, number, number, number] => {
          const chain: Element[] = [];
          for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
          // The browser's own canvas colour, then every ancestor's background from <html> down to the chip, each blended ONCE (body is in the chain; it is not counted a second time).
          let bg: [number, number, number, number] = rgba(scheme() === "dark" ? "#000" : "#fff");
          for (const e of chain.reverse()) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) bg = over(c, bg); }
          return bg;
        };
        function scheme() { return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; }
        return [...document.querySelectorAll("[data-testid=attention-lane-chip], [data-testid=event-company-chip]")].map((el) => {
          const bg = backdrop(el);
          const fg = over(rgba(getComputedStyle(el).color), bg);
          const [l1, l2] = [lum(fg), lum(bg)];
          return { text: (el.textContent ?? "").trim(), testid: el.getAttribute("data-testid"), ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05), fg: fg.slice(0, 3).map(Math.round), bg: bg.slice(0, 3).map(Math.round) };
        });
      });
      expect(ratios.length).toBeGreaterThan(8);
      for (const r of ratios) expect(r.ratio, `${scheme}: ${r.testid} "${r.text}" fg ${r.fg.join(",")} on bg ${r.bg.join(",")}`).toBeGreaterThanOrEqual(4.5);
    });
  }
});
