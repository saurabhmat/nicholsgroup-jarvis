import { describe, expect, it } from "vitest";
import { BUDGET, DASHBOARD, NOW, snapshot } from "../tests/support/tasks-fixture";
import { dueAt, FAILED_RETRY_MS, idleLimitMs, isIdle, SKIPPED_RECHECK_MS } from "./tasks-polling";
import type { CompanyResult } from "./tasks-view-model";

const ok = (over = {}, budget = {}): CompanyResult => ({ status: "ok", answer: snapshot("AAA", { ...over, budget: { ...BUDGET, ...budget } }), receivedAt: NOW });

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
