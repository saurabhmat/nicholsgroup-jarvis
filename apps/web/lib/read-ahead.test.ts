// T-365: the read-ahead's intent timer (120 ms, cancel on leave, at once on focus or touch) and its cap (3 in flight).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIntent, createReadAhead, HOLD_MS, INTENT_MS, MAX_IN_FLIGHT } from "./read-ahead";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createIntent", () => {
  it("acts after 120 ms of rest, not before", () => {
    const act = vi.fn();
    const i = createIntent(act);
    i.enter();
    vi.advanceTimersByTime(INTENT_MS - 1);
    expect(act).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(act).toHaveBeenCalledTimes(1);
    expect(INTENT_MS).toBe(120);
  });
  it("leaving cancels it", () => {
    const act = vi.fn();
    const i = createIntent(act);
    i.enter();
    vi.advanceTimersByTime(100);
    i.leave();
    vi.advanceTimersByTime(500);
    expect(act).not.toHaveBeenCalled();
  });
  it("focus or touch acts at once (and cancels a pending rest)", () => {
    const act = vi.fn();
    const i = createIntent(act);
    i.enter();
    i.now();
    expect(act).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    expect(act).toHaveBeenCalledTimes(1);
  });
});

describe("createReadAhead", () => {
  it("at most 3 in flight; a place frees after the hold; the same mail asking again does not take another", () => {
    const r = createReadAhead();
    expect(MAX_IN_FLIGHT).toBe(3);
    expect(r.start("a")).toBe(true);
    expect(r.start("a")).toBe(true);
    expect(r.inFlight()).toBe(1);
    expect(r.start("b")).toBe(true);
    expect(r.start("c")).toBe(true);
    expect(r.start("d")).toBe(false);
    expect(r.inFlight()).toBe(3);
    vi.advanceTimersByTime(HOLD_MS);
    expect(r.inFlight()).toBe(0);
    expect(r.start("d")).toBe(true);
  });
});
