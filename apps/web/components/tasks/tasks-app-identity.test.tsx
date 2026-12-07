// @vitest-environment jsdom
// T-379 review (C-L1): the merged view is rebuilt when the answers change, not when the 30-second clock moves, so board objects keep their identity and the row memos hold.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOW, snapshot } from "../../tests/support/tasks-fixture";
import type { MergedTasks } from "@/lib/tasks-view-model";
import { TasksApp } from "./tasks-app";

const seen = vi.hoisted(() => ({ merged: [] as unknown[], nows: [] as number[] }));
vi.mock("./tasks-main", () => ({
  default: ({ merged, feed }: { merged: unknown; feed: { now: number } }) => {
    seen.merged.push(merged);
    seen.nows.push(feed.now);
    return null;
  },
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TasksApp", () => {
  it("keeps the merged boards (same objects) when only the clock moves", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(snapshot("AAA"))))));
    window.history.replaceState(null, "", "/group/projects");
    render(<TasksApp members={[{ code: "AAA", name: "Company A" }]} groupName="Test Group" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const a = seen.merged.at(-1) as MergedTasks;
    expect(a.boards.length).toBeGreaterThan(0);
    const clock = seen.nows.at(-1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000); // the clock ticks; the next read is at 60 s
    });
    expect(seen.nows.at(-1)).not.toBe(clock);
    const b = seen.merged.at(-1) as MergedTasks;
    expect(b).toBe(a);
    expect(b.boards[0]).toBe(a.boards[0]);
  });
});
