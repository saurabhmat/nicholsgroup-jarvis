import { describe, expect, it } from "vitest";
import { BUDGET, DASHBOARD, NOW, snapshot } from "../tests/support/tasks-fixture";
import { dueAt, FAILED_RETRY_MS, idleLimitMs, isIdle, MAX_TIMER_MS, MAX_WAIT_MS, SKIPPED_RECHECK_MS } from "./tasks-polling";
import type { CompanyResult } from "./tasks-view-model";

const ok = (over = {}, budget = {}): CompanyResult => ({ status: "ok", answer: snapshot("AAA", { ...over, budget: { ...BUDGET, ...budget } }) });

describe("when the page reads again (spec 7.3, 7.4, 7.5)", () => {
  it("uses the company's own refresh_seconds, not a fixed 30 seconds", () => {
    expect(dueAt(ok({}, { refreshSeconds: 60 }), NOW)).toBe(NOW + 60_000);
    expect(dueAt(ok({}, { refreshSeconds: 300 }), NOW)).toBe(NOW + 300_000);
    expect(dueAt(ok({}, { refreshSeconds: 900 }), NOW)).toBe(NOW + 900_000);
  });
  it("waits out a hold the server announced", () => {
    const retry = new Date(NOW + 200_000).toISOString();
    expect(dueAt(ok({ stale: { since: "2026-12-07T11:00:00Z", kind: "rate_limited", retryAt: retry } }, { refreshSeconds: 60 }), NOW)).toBe(NOW + 200_000);
  });
  it("at 100% of the budget or Monday's own daily limit: nothing automatic until the reset", () => {
    const reset = Date.parse(BUDGET.resetsAt) + 1000;
    expect(dueAt(ok({}, { notice: "exhausted" }), NOW)).toBe(reset);
    expect(dueAt(ok({}, { notice: "daily_limit" }), NOW)).toBe(reset);
    expect(dueAt({ status: "unavailable", kind: "budget", retryAt: null, dashboards: [DASHBOARD], budget: BUDGET }, NOW)).toBe(reset);
  });
  it("a browser clock ahead of the reset time still waits (never a read every second at the limit)", () => {
    const late = Date.parse(BUDGET.resetsAt) + 86_400_000; // the browser believes it is a day later
    expect(dueAt(ok({}, { notice: "exhausted" }), late)).toBe(late + SKIPPED_RECHECK_MS);
    expect(dueAt(ok({}, { notice: "daily_limit" }), late)).toBe(late + SKIPPED_RECHECK_MS);
    expect(dueAt({ status: "unavailable", kind: "daily_limit", retryAt: null, dashboards: [DASHBOARD], budget: BUDGET }, late)).toBe(late + SKIPPED_RECHECK_MS);
  });
  it("no wait is longer than MAX_WAIT_MS after the answer (a browser clock that is weeks behind)", () => {
    const far = new Date(NOW + 30 * 86_400_000).toISOString();
    expect(dueAt(ok({}, { notice: "exhausted", resetsAt: far }), NOW)).toBe(NOW + MAX_WAIT_MS);
    expect(dueAt(ok({ stale: { since: "2026-12-07T11:00:00Z", kind: "rate_limited", retryAt: far } }, { refreshSeconds: 60 }), NOW)).toBe(NOW + MAX_WAIT_MS);
    expect(dueAt({ status: "unavailable", kind: "rate_limited", retryAt: far, dashboards: [DASHBOARD], budget: BUDGET }, NOW)).toBe(NOW + MAX_WAIT_MS);
    expect(MAX_WAIT_MS).toBeLessThan(MAX_TIMER_MS);
    expect(MAX_TIMER_MS).toBeLessThan(2 ** 31 - 1);
  });
  it("skipped, failed and reconnect companies are asked rarely", () => {
    expect(dueAt({ status: "skipped", why: "not_connected" }, NOW)).toBe(NOW + SKIPPED_RECHECK_MS);
    expect(dueAt({ status: "failed", code: "network" }, NOW)).toBe(NOW + FAILED_RETRY_MS);
    expect(dueAt({ status: "reconnect", dashboards: [] }, NOW)).toBe(NOW + SKIPPED_RECHECK_MS);
  });
  it("the idle limit is the smallest idle_pause_minutes of the answers (10 minutes before any answer)", () => {
    expect(idleLimitMs([])).toBe(600_000);
    expect(idleLimitMs([ok({}, { idlePauseMinutes: 20 }), ok({}, { idlePauseMinutes: 5 })])).toBe(300_000);
    expect(isIdle(NOW - 599_000, NOW, 600_000)).toBe(false);
    expect(isIdle(NOW - 600_000, NOW, 600_000)).toBe(true);
  });
});
