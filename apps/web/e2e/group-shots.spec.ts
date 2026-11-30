// T-311 B5: screenshots of group Home for the lead and Saurabh (synthetic data only, local stack). Not part of the default runs.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 GROUP_SHOTS_OUT=/abs/dir E2E_SPECS=e2e/group-shots.spec.ts pnpm e2e:brain --project=desktop
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { OWNER, makeSignIn, openGroup } from "./group-session";

const GROUP_ON = process.env.E2E_GROUP_VIEW === "1";
const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? ""); // the key is set by scripts/e2e-reset.mjs from the local stack

const OUT = process.env.GROUP_SHOTS_OUT ?? "";
test.skip(!GROUP_ON || process.env.GROUP_SEED !== "1" || !OUT, "screenshot run only (E2E_GROUP_VIEW=1 GROUP_SEED=1 GROUP_SHOTS_OUT=dir)");
test.setTimeout(300_000);

async function settleCompany(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached({ timeout: 30_000 });
  await expect(page.getByTestId("page-skeleton")).toHaveCount(0, { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll("main [class*=animate-pulse]").length === 0, undefined, { timeout: 30_000 });
  await page.waitForTimeout(800);
}

test("capture the group Home and company Home for comparison", async ({ browser }) => {
  mkdirSync(OUT, { recursive: true });
  // One fresh browser context per picture: on this one-core machine a single page that loads several full-page pictures in a row can run out of memory ("Target crashed").
  const take = async (name: string, path: string, width: number, height: number, scheme: "light" | "dark") => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, baseURL: "http://127.0.0.1:3100" });
    try {
      await signInAs(context, OWNER);
      const page = await context.newPage();
      if (path === "/group") {
        await openGroup(page);
      } else {
        await page.goto(path);
        await settleCompany(page);
      }
      await page.waitForTimeout(800);
      await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
    } finally {
      await context.close();
    }
  };
  for (const scheme of ["light", "dark"] as const) {
    await take(`group-1440x900-${scheme}`, "/group", 1440, 900, scheme);
    await take(`group-375x812-${scheme}`, "/group", 375, 812, scheme);
  }
  await take("company-PKG-1440x900-light", "/PKG", 1440, 900, "light");
  // T-312, T-315: the group Calendar (week) and the group Messages page, light only.
  await take("group-calendar-1440x900-light", "/group/calendar?view=week", 1440, 900, "light");
  await take("group-calendar-375x812-light", "/group/calendar?view=week", 375, 812, "light");
  // T-313, T-314: the group Inbox and the group Finance page, light only.
  await take("group-inbox-1440x900-light", "/group/inbox", 1440, 900, "light");
  await take("group-inbox-375x812-light", "/group/inbox", 375, 812, "light");
  await take("group-finance-1440x900-light", "/group/finance", 1440, 900, "light");
  await take("group-finance-375x812-light", "/group/finance", 375, 812, "light");
  await take("group-messages-1440x900-light", "/group/messages", 1440, 900, "light");
  await take("group-messages-375x812-light", "/group/messages", 375, 812, "light");
});
