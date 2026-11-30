// T-326: a prefetch must not read the clock. With runtime prefetching Next prerenders with searchParams and headers() resolved; only `connection()` stays pending. So the company Calendar's
// read (calendarData, started by the route page) must not reach `new Date()` before connection() has answered. Same style as group-pages-prefetch.test.ts: a gate we hold, a clock spy.
import { describe, expect, it, vi } from "vitest";

let release: () => void = () => undefined;
vi.mock("next/server", () => ({ connection: () => new Promise<void>((resolve) => (release = resolve)) }));
vi.mock("next/headers", () => ({ headers: () => Promise.resolve({ get: () => "test" }) }));
vi.mock("@/lib/guards", () => ({ guards: () => Promise.resolve({}) }));
vi.mock("@/lib/lane-page", () => ({ loadLane: () => Promise.resolve({ laneId: "AA", name: "Alpha Co" }) }));
vi.mock("@/lib/calendar-page", () => ({ calendarFor: () => Promise.resolve({ state: "ok", accounts: [], events: [] }) }));

describe("company Calendar: the clock is read only at request time", () => {
  it("nothing reads the clock while connection() is pending; it is read after it answers", async () => {
    const clock = vi.spyOn(Date.prototype, "getTime");
    const { startCalendar } = await import("@/components/calendar-page");
    clock.mockClear();
    const now = vi.spyOn(globalThis, "Date");
    startCalendar(Promise.resolve({ laneId: "AA" }), Promise.resolve({}));
    await new Promise((r) => setTimeout(r, 30));
    expect(now).not.toHaveBeenCalled();
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(now).toHaveBeenCalled();
    now.mockRestore();
    clock.mockRestore();
  });

  it("source: calendarData awaits connection() before the first clock read", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(__dirname, "..", "components/calendar-page.tsx"), "utf8");
    const body = src.slice(src.indexOf("const calendarData"));
    expect(body.indexOf("await connection()")).toBeGreaterThan(-1);
    expect(body.indexOf("await connection()")).toBeLessThan(body.indexOf("new Date().getTime()"));
  });
});
