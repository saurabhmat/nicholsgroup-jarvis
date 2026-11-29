// T-311 B5: screenshots of group Home for the lead and Saurabh (synthetic data only, local stack). Not part of the default runs.
// Run: E2E_GROUP_VIEW=1 GROUP_SEED=1 GROUP_SHOTS_OUT=/abs/dir E2E_SPECS=e2e/group-shots.spec.ts pnpm e2e:brain --project=desktop
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { GROUP_ON, OWNER, openGroup, signInAs } from "./group-session";

const OUT = process.env.GROUP_SHOTS_OUT ?? "";
test.skip(!GROUP_ON || process.env.GROUP_SEED !== "1" || !OUT, "screenshot run only (E2E_GROUP_VIEW=1 GROUP_SEED=1 GROUP_SHOTS_OUT=dir)");
test.setTimeout(300_000);

async function settleCompany(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached({ timeout: 30_000 });
  await expect(page.getByTestId("page-skeleton")).toHaveCount(0, { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll("main [class*=animate-pulse]").length === 0, undefined, { timeout: 30_000 });
  await page.waitForTimeout(800);
}

test("capture the group Home and company Home for comparison", async ({ page, context }) => {
  mkdirSync(OUT, { recursive: true });
  await signInAs(context, OWNER);
  const shot = (name: string) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const s of [{ key: "1440x900", width: 1440, height: 900 }, { key: "375x812", width: 375, height: 812 }]) {
      await page.setViewportSize({ width: s.width, height: s.height });
      await openGroup(page);
      await page.waitForTimeout(800);
      await shot(`group-${s.key}-${scheme}`);
    }
  }
  // the folded summaries opened on the phone, for the chevron
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 375, height: 812 });
  await openGroup(page);
  for (const card of await page.getByTestId("group-summary").all()) await card.locator("summary").click();
  await page.waitForTimeout(500);
  await shot("group-375x812-light-summaries-open");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/PKG");
  await settleCompany(page);
  await shot("company-PKG-1440x900-light");
});
