// T-324 (docs/specs/group-summary.md 10 tests 7 to 14, as far as D-84 allows) in a browser, against the LOCAL stack with the SYNTHETIC two-company fixture of T-311: the model-written paragraph (Part B) on group Home.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 E2E_SPECS=e2e/group-combined.spec.ts pnpm e2e:brain --project=desktop   (and --project=iphone for the 375 px paragraph case).
//   * E2E_GROUP_VIEW=1 and GROUP_SEED=1: the same as e2e/group-home.spec.ts (the group is on; scripts/e2e-reset.mjs loads e2e/fixtures/group-home.sql, which this spec only reads: the saved summaries it names).
// The test server has NO model (scripts/e2e-server.mjs passes no ANTHROPIC_* variable) and must not get one (D-84). So this spec covers everything on the page that needs no model call, with the stored
// paragraphs SEEDED as synthetic rows (e2e/group-combined-rows.ts: inserted as service_role through the table's guard trigger, so each row passes every CHECK). With the AI "not configured" the page
// never mounts the automatic start (no server action is ever called) and a company-owner of both companies sees the admin hint when no paragraph matches.
// NOT covered here, and where it is covered instead (spec 10 tests 7, 11 and 12 are not seen in a browser: D-84):
//   * the run: the claims in every company, the one model call without tools, the output checks, the saves, the caps and the pause: unit tests with the mock provider in
//     apps/web/lib/combined-summary-run.test.ts and packages/modules/briefing/src/domain/combined.test.ts;
//   * the injection cases (hostile text in a summary, in the model's reply): apps/web/lib/combined-injection.test.ts (here only: a stored sentence with markup is drawn as plain text, case 3);
//   * the "could not be prepared" line (it needs the AI set up, so a stored failed set shows the admin hint on this server, case 7): apps/web/components/group-home-combined-summary-b.test.tsx;
//   * the database rules of the table, the guard and RLS in depth: pgTAP (pnpm test:db).
// Every row this spec makes or changes (stored paragraphs, two extra saved summaries, NC's lane policy, the owner's roles) is removed or put back in afterEach and afterAll, so the spec can run twice in one
// database and group-home.spec.ts (which counts proposals and reads policies) sees the seed state: NC policy `none` with no AI categories, PKG `summary`, the owner `owner` in both.
import { expect, request, test, type BrowserContext, type Page } from "@playwright/test";
import { sql } from "../scripts/e2e-sql.mjs";
import { ADMIN, attentionSettled, makeSignIn, openGroup, OWNER, VIEWER } from "./group-session";
import { CLEAN_SQL, COMBO_A, COMBO_B, ENABLE_SQL, INSERT_NEWER_NC_SQL, INSERT_OLDER_PKG_SQL, LINES, NC_SUMMARY, NEWER_NC_SUMMARY, OLDER_PKG_SUMMARY, RESET_SQL, insertCopies, matching, type Copy } from "./group-combined-rows";

const GROUP_ON = process.env.E2E_GROUP_VIEW === "1";
const KEY = process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? ""; // set by scripts/e2e-reset.mjs from the local stack
const signInAs = makeSignIn(KEY);

test.skip(!GROUP_ON || process.env.GROUP_SEED !== "1", "run with E2E_GROUP_VIEW=1 GROUP_SEED=1 (the group is on and the two-company fixture is loaded)");
test.setTimeout(240_000);

const isDesktop = () => test.info().project.name === "desktop";
const onlyDesktop = () => test.skip(!isDesktop(), "content checks run once, on the desktop project");

// Both companies take part (NC's policy `summary` and its AI categories), nothing stored. The spec puts the seed state back in afterAll.
test.beforeAll(() => {
  sql(CLEAN_SQL); // a run that was cut short
  sql(ENABLE_SQL);
});
test.afterAll(() => sql(CLEAN_SQL));
test.afterEach(() => sql(RESET_SQL));

/** The testids and texts of Part B (T-323): none of them may be on a page that shows no paragraph for a policy or a role (the admin hint is the one Part B line a person who owns both may see, case 6). */
const PART_B_IDS = ["group-combined-paragraph", "group-combined-sentence", "group-combined-label", "group-combined-failed", "group-combined-hint", "combined-summary-status", "combined-summary-updating", "combined-summary-menu-button", "combined-summary-menu"];
const PART_B_TEXTS = ["Written by AI from each company's summary", "The combined summary could not be prepared.", "Updating the combined summary", "Combined summary options", "Regenerate", "Check ANTHROPIC_"];

async function expectNoPartB(page: Page) {
  for (const id of PART_B_IDS) await expect(page.getByTestId(id), id).toHaveCount(0);
  const text = await page.locator("body").innerText();
  for (const s of PART_B_TEXTS) expect(text, s).not.toContain(s);
  await expect(page.getByTestId("group-combined-paragraph").getByRole("heading")).toHaveCount(0);
}

/** Part A, the per-company parts, the chips and the links to each Home, as the T-311 fixture draws them (the same on every page of this spec that has the card). */
async function expectPartA(page: Page) {
  const card = page.getByTestId("group-combined-summary");
  await expect(card.getByTestId("group-summary-across")).toHaveText("Across Nichols Capital and Pub K Group");
  await expect(card.getByTestId("group-priorities")).toBeVisible();
  await expect(card.getByTestId("group-summary-part")).toHaveCount(2);
  expect((await card.getByTestId("company-chip").allInnerTexts()).map((c) => c.trim()).sort()).toEqual(["Nichols Capital", "Nichols Capital", "Pub K Group", "Pub K Group"]);
  await expect(card.getByRole("link", { name: /Full summary on Nichols Capital Home/ })).toHaveAttribute("href", "/NC");
  await expect(card.getByRole("link", { name: /Full summary on Pub K Group Home/ })).toHaveAttribute("href", "/PKG");
}

type Seen = { method: string; url: string; headers: Record<string, string> };
const record = (page: Page): Seen[] => {
  const seen: Seen[] = [];
  page.on("request", (r) => seen.push({ method: r.method(), url: r.url(), headers: r.headers() }));
  return seen;
};
/** No server action (no POST, no Next-Action header), no model host, and every request to the local server. */
function expectNoActionOrModel(seen: readonly Seen[]) {
  expect(seen.length).toBeGreaterThan(5); // positive control: the recorder saw the page load
  expect(seen.filter((r) => r.method !== "GET" && r.method !== "HEAD"), "no POST (no server action)").toEqual([]);
  expect(seen.filter((r) => "next-action" in r.headers), "no request carries a Next-Action header").toEqual([]);
  expect(seen.filter((r) => /anthropic|openai|generativelanguage/i.test(r.url)), "no model host").toEqual([]);
  for (const r of seen.filter((x) => /^https?:/.test(x.url))) expect(new URL(r.url).hostname, r.url).toBe("127.0.0.1");
}

/** The two copies of the matching set. */
const pair = () => matching() as [Copy, Copy];
const LABEL = /^Written by AI from each company's summary at .+; check each company below$/;

// ---------------------------------------------------------------------------------------------------- the paragraph, the owner of both companies
test.describe("combined paragraph: the owner of Nichols Capital and Pub K Group", () => {
  test.beforeEach(async ({ context }) => {
    onlyDesktop();
    await signInAs(context, OWNER);
  });

  test("the card shows 'Across Nichols Capital and Pub K Group', the stored sentences and the label, with each company's part, chips and links directly below", async ({ page }) => {
    sql(insertCopies(matching()));
    await openGroup(page);
    const box = page.getByTestId("group-combined-paragraph");
    await expect(box).toBeVisible();
    await expect(box.getByRole("heading", { level: 3 })).toHaveText("Across Nichols Capital and Pub K Group");
    await expect(box.getByTestId("group-combined-sentence")).toHaveText(LINES);
    await expect(box.getByTestId("group-combined-label")).toHaveText(LABEL);
    await expectPartA(page);
    // Part A is directly below: the paragraph, then the priorities, then the two parts, in that order inside the one card
    const y = async (testid: string) => (await page.getByTestId(testid).first().boundingBox())?.y ?? Number.NaN;
    const ys = [await y("group-combined-paragraph"), await y("group-priorities"), await y("group-summary-part")];
    expect([...ys].sort((a, b) => a - b), `paragraph, priorities, parts: ${ys.join(", ")}`).toEqual(ys);
    expect(await page.getByTestId("group-combined-summary").getByTestId("group-combined-paragraph").count()).toBe(1);
    // the AI is not set up on the test server: no Regenerate menu, no hint next to a paragraph that is shown (decision 9 of T-323)
    await expect(page.getByTestId("combined-summary-menu-button")).toHaveCount(0);
    await expect(page.getByTestId("group-combined-hint")).toHaveCount(0);
  });

  test("a plain load and a reload make no server action call and no request to a model host; every request goes to the local server", async ({ page }) => {
    sql(insertCopies(matching()));
    const seen = record(page);
    await openGroup(page);
    await expect(page.getByTestId("group-combined-paragraph")).toBeVisible();
    await page.waitForTimeout(5_000); // a few seconds after the load: nothing may start by itself
    expectNoActionOrModel(seen);
    const loaded = seen.length;
    await page.reload();
    await attentionSettled(page);
    await page.getByTestId("group-attention").waitFor({ state: "visible", timeout: 60_000 });
    await expect(page.getByTestId("group-combined-paragraph")).toBeVisible();
    await page.waitForTimeout(5_000);
    expect(seen.length).toBeGreaterThan(loaded); // positive control: the reload was recorded too
    expectNoActionOrModel(seen);
  });

  test("a stored sentence with markup is drawn as text: the characters are there, no img and no link exist in the paragraph, no script runs", async ({ page }) => {
    const lines = ["<img src=x onerror=alert(1)>", "[link](https://example.test)"];
    let dialogs = 0;
    page.on("dialog", (d) => {
      dialogs += 1;
      void d.dismiss();
    });
    sql(insertCopies(matching({ lines })));
    await openGroup(page);
    const box = page.getByTestId("group-combined-paragraph");
    await expect(box.getByTestId("group-combined-sentence")).toHaveText(lines);
    await expect(box.locator("img")).toHaveCount(0);
    await expect(box.locator("a")).toHaveCount(0);
    await expect(box.locator("[onerror]")).toHaveCount(0);
    expect(dialogs, "no alert").toBe(0);
  });

  test("a company's policy set to 'none' (then 'status') hides the paragraph and every Part B line on the next load; Part A stays; the policy back shows it again", async ({ page }) => {
    sql(insertCopies(matching()));
    await openGroup(page);
    await expect(page.getByTestId("group-combined-paragraph")).toBeVisible();
    for (const policy of ["none", "status"]) {
      sql(`update core.lane_policies set cross_lane_summary_allowed = '${policy}' where lane_id = 'NC';`);
      const seen = record(page);
      await openGroup(page);
      await page.waitForTimeout(3_000);
      await expectNoPartB(page);
      await expectPartA(page);
      expectNoActionOrModel(seen);
    }
    sql("update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'NC';");
    await openGroup(page);
    await expect(page.getByTestId("group-combined-paragraph").getByTestId("group-combined-sentence")).toHaveText(LINES);
  });

  test("a company summary newer than the paragraph hides it; with no model the automatic start is not mounted and no action is called, and the admin hint shows; removing the newer summary brings the paragraph back", async ({ page }) => {
    sql(insertCopies(matching()));
    sql(INSERT_NEWER_NC_SQL);
    const seen = record(page);
    await openGroup(page);
    await page.waitForTimeout(3_000);
    await expect(page.getByTestId("group-combined-paragraph")).toHaveCount(0);
    await expect(page.getByTestId("group-combined-label")).toHaveCount(0);
    await expect(page.getByTestId("combined-summary-status")).toHaveCount(0); // the automatic start is not mounted: the AI is not set up
    await expect(page.getByTestId("combined-summary-updating")).toHaveCount(0);
    await expect(page.getByTestId("group-combined-hint")).toBeVisible(); // what "model not configured" shows for an owner of both companies
    await expect(page.getByTestId("group-combined-hint")).toContainText(/^Check ANTHROPIC_/);
    await expect(page.getByTestId("group-combined-summary")).toContainText("Fixture newer summary for Nichols Capital"); // positive control: the page reads the newer summary
    expectNoActionOrModel(seen);
    sql(`begin; set local session_replication_role = replica; delete from brief.briefings where id = '${NEWER_NC_SUMMARY}'; commit;`); // only the newer summary goes; the stored paragraph stays
    await openGroup(page);
    await expect(page.getByTestId("group-combined-paragraph").getByTestId("group-combined-sentence")).toHaveText(LINES);
    await expect(page.getByTestId("group-combined-hint")).toHaveCount(0);
  });

  test("a stored failed set that matches shows no paragraph and no code text, and Part A stays", async ({ page }) => {
    sql(insertCopies(matching({ status: "failed", notes: ["lines_ungrounded"] })));
    const seen = record(page);
    await openGroup(page);
    await page.waitForTimeout(3_000);
    await expect(page.getByTestId("group-combined-paragraph")).toHaveCount(0);
    // With the AI set up the card says, muted, "The combined summary could not be prepared." (group-combined-failed). The test server has no model, so the card shows the admin hint instead
    // (the failed line is drawn only when the AI is set up: apps/web/components/group-home-combined-summary-b.test.tsx covers it). Exactly one of the two, never both.
    const note = page.getByTestId("group-combined-failed").or(page.getByTestId("group-combined-hint"));
    await expect(note).toHaveCount(1);
    if ((await page.getByTestId("group-combined-failed").count()) === 1) await expect(page.getByTestId("group-combined-failed")).toHaveText("The combined summary could not be prepared.");
    const text = await page.locator("body").innerText();
    for (const code of ["lines_ungrounded", "ungrounded", "notes"]) expect(text, code).not.toContain(code);
    await expectPartA(page);
    expectNoActionOrModel(seen);
  });

  for (const [name, setup] of [
    ["only one company's copy is stored", () => sql(insertCopies([pair()[0]]))],
    ["the copies have different combo ids", () => sql(insertCopies([pair()[0], { ...pair()[1], combo: COMBO_B }]))],
    ["the copies' source summaries differ (one copy was written from an older Pub K Group summary)", () => sql(INSERT_OLDER_PKG_SQL + "\n" + insertCopies([pair()[0], { ...pair()[1], sources: [NC_SUMMARY, OLDER_PKG_SUMMARY] }]))],
  ] as const) {
    test(`no paragraph when ${name}`, async ({ page }) => {
      setup();
      await openGroup(page);
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId("group-combined-paragraph")).toHaveCount(0);
      await expect(page.getByTestId("group-combined-sentence")).toHaveCount(0);
      await expect(page.getByTestId("group-combined-label")).toHaveCount(0);
      expect(await page.locator("body").innerText()).not.toContain("Written by AI from each company's summary");
      await expectPartA(page);
    });
  }

  test("no paragraph when the stored set expired (written 25 hours ago, expired an hour ago)", async ({ page }) => {
    sql(insertCopies(matching({ agoMinutes: 25 * 60, expiresInMinutes: -60 })));
    await openGroup(page);
    await page.waitForTimeout(2_000);
    await expect(page.getByTestId("group-combined-paragraph")).toHaveCount(0);
    await expect(page.getByTestId("group-combined-label")).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain("Written by AI from each company's summary");
    await expectPartA(page);
  });
});

// ---------------------------------------------------------------------------------------------------- the people who must never see it
test.describe("combined paragraph: people who are not the owner of every company", () => {
  test.beforeEach(() => {
    onlyDesktop();
    sql(insertCopies(matching())); // the owner's matching set is stored; each case below changes WHO is looking or what they may do
  });

  // Fixture users: owner@ owns NC and PKG (the set above is theirs). The two cases below change the OWNER's own roles and put them back in afterEach (RESET_SQL), so the stored set is real and matches.
  test("an owner of Nichols Capital who is only a viewer in Pub K Group sees no paragraph and no Part B line, and no action is called", async ({ page, context }) => {
    sql("update core.memberships set role = 'viewer' where lane_id = 'PKG' and user_id = (select id from auth.users where email = 'owner@example.test');");
    await signInAs(context, OWNER);
    const seen = record(page);
    await openGroup(page);
    await page.waitForTimeout(3_000);
    await expectNoPartB(page);
    expectNoActionOrModel(seen);
  });

  test("an owner whose role in Nichols Capital has no mail view (finance_operator) sees no paragraph and no Part B line, and no action is called", async ({ page, context }) => {
    sql("update core.memberships set role = 'finance_operator', views = '{}' where lane_id = 'NC' and user_id = (select id from auth.users where email = 'owner@example.test');");
    await signInAs(context, OWNER);
    const seen = record(page);
    await openGroup(page);
    await page.waitForTimeout(3_000);
    await expectNoPartB(page);
    expectNoActionOrModel(seen);
  });

  // admin-technical@: admin_technical in PKG and finance_operator in NC (no mail view there), so they are not owner in either company and have a group entry; nothing can be stored for them (the guard needs an owner).
  test("the fixture's admin-technical person (a mailbox in both, no mail view in Nichols Capital) sees no paragraph and no Part B line, and no action is called", async ({ page, context }) => {
    await signInAs(context, ADMIN);
    const seen = record(page);
    await openGroup(page);
    await page.waitForTimeout(3_000);
    await expectNoPartB(page);
    expectNoActionOrModel(seen);
  });

  // viewer@: Pub K Group only, so no group entry at all (group-home.spec.ts test 3 covers the redirect; one assertion here).
  test("a person with one company only has no group page and no Part B text", async ({ page, context }) => {
    await signInAs(context, VIEWER);
    await page.goto("/group");
    await expect(page).toHaveURL(/\/PKG$/, { timeout: 30_000 });
    expect(await page.locator("body").innerText()).not.toContain("Written by AI from each company's summary");
  });
});

// ---------------------------------------------------------------------------------------------------- isolation at the API (spec 10 test 14, the read the page itself makes)
/** The access token of the browser context's session cookie (@supabase/ssr: `sb-127-auth-token`, "base64-" + base64url JSON, in chunks of .0, .1 when long). */
async function accessToken(context: BrowserContext): Promise<string> {
  const cookies = (await context.cookies()).filter((c) => c.name === "sb-127-auth-token" || c.name.startsWith("sb-127-auth-token."));
  const whole = cookies.find((c) => c.name === "sb-127-auth-token");
  const value = whole ? whole.value : cookies.sort((a, b) => Number(a.name.split(".")[1]) - Number(b.name.split(".")[1])).map((c) => c.value).join("");
  expect(value.startsWith("base64-"), "the session cookie is there").toBe(true);
  return (JSON.parse(Buffer.from(value.slice("base64-".length), "base64url").toString("utf8")) as { access_token: string }).access_token;
}

/** `core.combined_summary_latest(p_lane)` through the local PostgREST with the person's own session (what the page's own read does). */
async function latestCopy(context: BrowserContext, lane: string): Promise<{ status: number; rows: { combo_id: string; lanes: string[]; status: string }[] }> {
  const api = await request.newContext({ baseURL: "http://127.0.0.1:54321/rest/v1/" });
  try {
    const res = await api.post("rpc/combined_summary_latest", {
      headers: { apikey: KEY, authorization: `Bearer ${await accessToken(context)}`, "content-profile": "core", "content-type": "application/json" },
      data: { p_lane: lane },
    });
    return { status: res.status(), rows: res.ok() ? ((await res.json()) as { combo_id: string; lanes: string[]; status: string }[]) : [] };
  } finally {
    await api.dispose();
  }
}

test.describe("combined paragraph: the read at the API", () => {
  test.beforeEach(() => {
    onlyDesktop();
    sql(insertCopies(matching()));
  });

  test("a person who is not the owner reads nothing of the owner's stored set (the owner's own call is the positive control)", async ({ context }) => {
    await signInAs(context, OWNER);
    for (const lane of ["NC", "PKG"]) {
      const own = await latestCopy(context, lane);
      expect(own.status, `owner ${lane}`).toBe(200);
      expect(own.rows.map((r) => ({ combo: r.combo_id, lanes: r.lanes, status: r.status })), `owner ${lane}`).toEqual([{ combo: COMBO_A, lanes: ["NC", "PKG"], status: "ready" }]);
    }
    await signInAs(context, ADMIN);
    for (const lane of ["NC", "PKG"]) expect(await latestCopy(context, lane), `admin-technical ${lane}`).toEqual({ status: 200, rows: [] });
    await signInAs(context, VIEWER);
    expect(await latestCopy(context, "PKG"), "viewer PKG").toEqual({ status: 200, rows: [] });
  });
});

// ---------------------------------------------------------------------------------------------------- 375 px
test.describe("combined paragraph at 375 px", () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test("the paragraph is inside the screen, the page does not scroll sideways, and the sections keep their order", async ({ page, context }) => {
    sql(insertCopies(matching()));
    await signInAs(context, OWNER);
    await openGroup(page);
    const box = page.getByTestId("group-combined-paragraph");
    await expect(box).toBeVisible();
    await expect(box.getByTestId("group-combined-label")).toHaveText(LABEL);
    for (const id of ["group-combined-paragraph", "group-combined-label"]) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b?.x ?? -1, `${id} left`).toBeGreaterThanOrEqual(0);
      expect((b?.x ?? 999) + (b?.width ?? 999), `${id} right`).toBeLessThanOrEqual(375);
    }
    const overflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
    expect(overflow.scrollWidth, `no horizontal scroll: ${JSON.stringify(overflow)}`).toBeLessThanOrEqual(overflow.innerWidth);
    // the order group-home.spec.ts test 18 expects: approvals, the combined card, attention, Today, Next 7 days, money; and inside the card the paragraph comes before Part A
    const order = ["group-approvals-line", "group-combined-summary", "group-attention", "group-today", "group-ahead", "group-money"];
    const ys: number[] = [];
    for (const id of order) ys.push((await page.getByTestId(id).first().boundingBox())?.y ?? Number.NaN);
    for (const y of ys) expect(Number.isNaN(y)).toBe(false);
    expect([...ys].sort((a, b) => a - b), `visual order of ${order.join(", ")}: ${ys.join(", ")}`).toEqual(ys);
    const inside = await page.evaluate(() => {
      const idx = (id: string) => {
        const e = document.querySelector(`[data-testid="${id}"]`);
        return e ? Array.prototype.indexOf.call(document.querySelectorAll("*"), e) : -1;
      };
      return ["group-combined-summary", "group-combined-paragraph", "group-priorities", "group-summary-part", "group-attention"].map(idx);
    });
    expect(inside.every((i) => i > -1), `every block exists: ${inside.join(", ")}`).toBe(true);
    expect([...inside].sort((a, b) => a - b), `DOM order: ${inside.join(", ")}`).toEqual(inside);
  });
});
