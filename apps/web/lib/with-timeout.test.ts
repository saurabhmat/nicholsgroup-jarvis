// T-360: the time limit helper. Fake timers only (no real waits).
import { afterEach, describe, expect, it, vi } from "vitest";
import { withTimeout } from "./with-timeout";

afterEach(() => vi.useRealTimers());

describe("withTimeout", () => {
  it("a step that finishes in time gives its value and leaves no timer behind", async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve("done"), 1000, "late")).resolves.toBe("done");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a step that is too slow gives the caller's value at the limit", async () => {
    vi.useFakeTimers();
    const slow = new Promise<string>((r) => setTimeout(() => r("never seen"), 5000));
    const out = withTimeout(slow, 1000, "late");
    await vi.advanceTimersByTimeAsync(1000);
    await expect(out).resolves.toBe("late");
  });

  it("a step that fails before the limit rejects with its own error", async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.reject(new Error("boom")), 1000, "late")).rejects.toThrow("boom");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a step that fails after the limit is swallowed (no unhandled rejection)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const seen: unknown[] = [];
    const on = (e: unknown) => seen.push(e);
    process.on("unhandledRejection", on);
    const late = new Promise<string>((_r, rej) => setTimeout(() => rej(new Error("late failure")), 3000));
    const out = withTimeout(late, 1000, null);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(out).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    await new Promise<void>((r) => setImmediate(r));
    process.off("unhandledRejection", on);
    expect(seen).toEqual([]);
  });
});
