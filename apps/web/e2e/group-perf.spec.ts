// T-311 B4 (docs/specs/group-view.md 12, Q-S4): load-time measurement of company Home (/PKG) and group Home (/group). Measurement only, not part of the default runs.
// Run: GROUP_PERF=1 SERVER_TIMING=1 E2E_GROUP_VIEW=1 GROUP_SEED=1 GROUP_PERF_OUT=/abs/file.json E2E_SPECS=e2e/group-perf.spec.ts pnpm e2e:brain --project=desktop
// Per load: the Server-Timing header of the document response (the proxy's spans), TTFB, the end of the response stream, and when each section heading first appears in the DOM (a MutationObserver
// installed before the page script runs). The server's page spans are `[timing]` lines in the run output. LOCAL stack, synthetic data, one core: for comparison only, no target.
import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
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
