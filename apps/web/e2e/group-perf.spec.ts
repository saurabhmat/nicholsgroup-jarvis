// T-311 B4 (docs/specs/group-view.md 12, Q-S4): load-time measurement of company Home (/PKG) and group Home (/group). Measurement only, not part of the default runs.
// Run: GROUP_PERF=1 SERVER_TIMING=1 E2E_GROUP_VIEW=1 GROUP_SEED=1 GROUP_PERF_OUT=/abs/file.json E2E_SPECS=e2e/group-perf.spec.ts pnpm e2e:brain --project=desktop
// Per load: the Server-Timing header of the document response (the proxy's spans), TTFB, the end of the response stream, and when each section heading first appears in the DOM (a MutationObserver
// installed before the page script runs). The server's page spans are `[timing]` lines in the run output. LOCAL stack, synthetic data, one core: for comparison only, no target.
import { writeFileSync } from "node:fs";
import { expect, test, type Locator } from "@playwright/test";
import { OWNER, makeSignIn } from "./group-session";

const GROUP_ON = process.env.E2E_GROUP_VIEW === "1";
const signInAs = makeSignIn(process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? ""); // the key is set by scripts/e2e-reset.mjs from the local stack

test.skip(!process.env.GROUP_PERF || !GROUP_ON || process.env.GROUP_SEED !== "1", "measurement run only (GROUP_PERF=1 E2E_GROUP_VIEW=1 GROUP_SEED=1)");
test.setTimeout(600_000);
const RUNS = Number(process.env.GROUP_PERF_RUNS ?? 7);
const ROUTES = [
  { key: "company", path: "/PKG" },
  { key: "group", path: "/group" },
] as const;

test("measure /PKG and /group", async ({ page, context }) => {
  await signInAs(context, OWNER);
  await page.addInitScript(() => {
    const w = window as unknown as { __seen: Record<string, number> };
    w.__seen = {};
    const scan = () => {
      for (const h of document.querySelectorAll("h1, h2")) {
        const t = (h.textContent ?? "").trim().replace(/^Good (morning|afternoon|evening).*/, "greeting");
        if (t && !(t in w.__seen)) w.__seen[t] = Math.round(performance.now());
      }
      // a finished section has no skeleton block left inside main
      if (!("all sections" in w.__seen) && document.querySelector("main") && document.querySelectorAll("main [class*=animate-pulse]").length === 0 && document.querySelectorAll("main h2").length > 2) w.__seen["all sections"] = Math.round(performance.now());
    };
    new MutationObserver(scan).observe(document, { childList: true, subtree: true, characterData: true });
    document.addEventListener("DOMContentLoaded", scan);
  });
  for (const r of ROUTES) await page.goto(r.path); // warm-up (a build compiles nothing, but fills caches and the connection pool)
  await page.waitForTimeout(1500);
  const out: { route: string; run: number; ttfbMs: number; endMs: number; serverTiming: string; seen: Record<string, number>; timedOut: boolean }[] = [];
  for (let run = 0; run < RUNS; run++) {
    for (const r of ROUTES) {
      const res = await page.goto(r.path, { waitUntil: "load" });
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached();
      // A section that never finished is recorded as `timedOut: true` in the JSON (not swallowed: a number from such a run must not be read as a finished page).
      let timedOut = false;
      await page.waitForFunction(() => "all sections" in (window as unknown as { __seen: Record<string, number> }).__seen, undefined, { timeout: 30_000 }).catch(() => {
        timedOut = true;
      });
      const t = await page.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        return { ttfb: n.responseStart, end: n.responseEnd, seen: (window as unknown as { __seen: Record<string, number> }).__seen };
      });
      out.push({ route: r.key, run, ttfbMs: Math.round(t.ttfb), endMs: Math.round(t.end), serverTiming: res?.headers()["server-timing"] ?? "", seen: t.seen, timedOut });
      await page.waitForTimeout(500);
    }
  }
  writeFileSync(process.env.GROUP_PERF_OUT ?? "test-results/group-perf.json", JSON.stringify({ runs: RUNS, results: out }, null, 1));
});

// ---------------------------------------------------------------------------------------------------------------- T-325 acceptance 6: CLIENT navigation
// A click on the menu entry from the page before (Home -> page), not a page load: the time until the new page's heading is in the DOM, and the time until its last section has arrived (no skeleton left in <main>),
// for Home, Calendar, Inbox and Finance in the group and in one company (/PKG/...), 5 runs each after a warm-up round. WRITTEN, NOT RUN by the builder; the lead runs it once, with SERVER_TIMING=1.
// Run: GROUP_PERF=1 SERVER_TIMING=1 E2E_GROUP_VIEW=1 GROUP_SEED=1 GROUP_PERF_NAV_OUT=/abs/file.json E2E_SPECS=e2e/group-perf.spec.ts pnpm e2e:brain --project=desktop
// Reading the numbers: a group page is compared with the same page in the company; the target is "not slower than the company page by more than the second company's own read time" (no number was given).
const NAV_RUNS = Number(process.env.GROUP_PERF_NAV_RUNS ?? 5);
const SCOPES = [
  { key: "company", base: "/PKG" },
  { key: "group", base: "/group" },
] as const;
const NAV_PAGES = [
  { key: "home", segment: "", heading: /^(Good (morning|afternoon|evening)|Home)/ },
  { key: "calendar", segment: "calendar", heading: /^Calendar/ },
  { key: "inbox", segment: "inbox", heading: /^Mail/ },
  { key: "finance", segment: "finance", heading: /^Finance/ },
] as const;

/** T-346: Mail sits under the "Messages" disclosure, closed on every other page; open it first (before a measurement is armed: the opening click must not count). */
async function openMessagesGroup(menu: Locator): Promise<void> {
  const details = menu.locator("details[data-slot=nav-group]");
  if ((await details.count()) > 0 && !(await details.evaluate((e) => (e as HTMLDetailsElement).open))) await details.locator("summary").click();
}

test("measure client navigation: menu click to heading and to the last section (group and one company)", async ({ page, context }) => {
  await signInAs(context, OWNER);
  const out: { scope: string; page: string; run: number; headingMs: number | null; lastSectionMs: number | null }[] = [];
  const href = (base: string, segment: string) => (segment === "" ? base : `${base}/${segment}`);
  const menu = () => page.getByRole("navigation", { name: "Main" });

  /** Clicks the menu entry for `to` and returns when its heading and its last section appeared, in ms from the click (measured in the page). */
  async function click(base: string, to: (typeof NAV_PAGES)[number]) {
    if (to.key === "inbox") await openMessagesGroup(menu());
    await page.evaluate(
      ({ heading }) => {
        const w = window as unknown as { __nav: { t0: number; heading: number | null; last: number | null; stop: () => void } };
        const re = new RegExp(heading.source, heading.flags);
        const state = { t0: 0, heading: null as number | null, last: null as number | null, stop: () => obs.disconnect() };
        const check = () => {
          const now = performance.now() - state.t0;
          const h1 = [...document.querySelectorAll("main h1")].some((h) => re.test((h.textContent ?? "").trim()));
          if (state.heading === null && h1) state.heading = Math.round(now);
          const skeletons = document.querySelectorAll("main [class*=animate-pulse]").length;
          if (state.heading !== null && state.last === null && skeletons === 0) state.last = Math.round(now);
        };
        const obs = new MutationObserver(check);
        obs.observe(document, { childList: true, subtree: true, characterData: true });
        state.t0 = performance.now();
        w.__nav = state;
      },
      { heading: { source: to.heading.source, flags: to.heading.flags } },
    );
    await menu().locator(`a[href="${href(base, to.segment)}"]`).click();
    await page.waitForFunction(() => (window as unknown as { __nav: { last: number | null } }).__nav.last !== null, undefined, { timeout: 60_000 }).catch(() => undefined);
    return page.evaluate(() => {
      const s = (window as unknown as { __nav: { heading: number | null; last: number | null; stop: () => void } }).__nav;
      s.stop();
      return { headingMs: s.heading, lastSectionMs: s.last };
    });
  }

  for (const scope of SCOPES) {
    await page.goto(scope.base);
    await expect(menu().locator(`a[href="${href(scope.base, "finance")}"]`)).toBeVisible({ timeout: 30_000 }); // the optional entries have joined (T-325)
    // warm-up round: every page once (fills caches, connection pool, route chunks)
    for (const p of NAV_PAGES) {
      await click(scope.base, p);
      await click(scope.base, NAV_PAGES[0]);
    }
    for (const p of NAV_PAGES.slice(1)) {
      for (let run = 0; run < NAV_RUNS; run++) {
        await click(scope.base, NAV_PAGES[0]); // always from Home, by a click
        await page.waitForTimeout(400);
        const r = await click(scope.base, p);
        out.push({ scope: scope.key, page: p.key, run, ...r });
      }
    }
    // Home itself, from the page before it (Calendar)
    for (let run = 0; run < NAV_RUNS; run++) {
      await click(scope.base, NAV_PAGES[1]);
      await page.waitForTimeout(400);
      const r = await click(scope.base, NAV_PAGES[0]);
      out.push({ scope: scope.key, page: "home", run, ...r });
    }
  }
  writeFileSync(process.env.GROUP_PERF_NAV_OUT ?? "test-results/group-perf-nav.json", JSON.stringify({ runs: NAV_RUNS, results: out }, null, 1));
});
