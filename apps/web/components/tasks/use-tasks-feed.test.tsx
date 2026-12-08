// @vitest-environment jsdom
// T-379 review fixes: the feed hook over a fake `fetchSnapshot` and fake timers. A failed read after a good one waits before it asks again (S-H1), one read at a time per company (S-L5),
// each company's answer lands when it arrives (C-M1), Refresh and "Just refreshed" reset (C-M2, C-M3), the dashboard list survives a switch and failed reads (C-M5), nothing is left behind on unmount.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDGET, DASHBOARD, NOW, snapshot } from "../../tests/support/tasks-fixture";
import { FAILED_RETRY_MS, SKIPPED_RECHECK_MS } from "@/lib/tasks-polling";
import type { CompanyResult, Member } from "@/lib/tasks-view-model";
import type { PortalResult } from "@/lib/tasks-client";
import type { PortalWrite } from "@/lib/tasks-portal-schema";
import { useTasksFeed } from "./use-tasks-feed";

const mocks = vi.hoisted(() => ({ fetchSnapshot: vi.fn(), postPortal: vi.fn() }));
vi.mock("@/lib/tasks-client", () => ({ fetchSnapshot: mocks.fetchSnapshot, postPortal: mocks.postPortal }));

const A: Member = { code: "AAA", name: "Company A" };
const B: Member = { code: "BBB", name: "Company B" };
const ok = (code: string, over: Parameters<typeof snapshot>[1] = {}): CompanyResult => ({ status: "ok", answer: snapshot(code, { ...over, budget: { ...BUDGET, refreshSeconds: 60, ...(over.budget ?? {}) } }) });
const failed = (code: "signed_out" | "network" | "unavailable" = "network"): CompanyResult => ({ status: "failed", code });
const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const deferred = () => {
  let resolve: (r: CompanyResult) => void = () => undefined;
  const promise = new Promise<CompanyResult>((r) => (resolve = r));
  return { promise, resolve };
};
const calls = () => mocks.fetchSnapshot.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
  mocks.fetchSnapshot.mockReset();
  mocks.postPortal.mockReset();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a failed read after a good one (S-H1)", () => {
  it("waits FAILED_RETRY_MS before it asks again, and the page keeps the good answer", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(ok("AAA")).mockResolvedValueOnce(failed("network")).mockResolvedValue(failed("network"));
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    expect(calls()).toBe(1);
    await flush(60_000); // the timer: refresh_seconds -> the second read, which fails
    expect(calls()).toBe(2);
    expect(result.current.results.AAA?.status).toBe("ok");
    await flush(5_000);
    expect(calls()).toBe(2);
    await flush(25_000); // +30 s: still nothing (the loop was once per second)
    expect(calls()).toBe(2);
    expect(result.current.results.AAA?.status).toBe("ok");
    await flush(31_000); // +61 s
    expect(calls()).toBe(3);
    expect(FAILED_RETRY_MS).toBe(60_000);
  });

  it("a session that ended is asked again only after SKIPPED_RECHECK_MS", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(ok("AAA")).mockResolvedValue(failed("signed_out"));
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    await flush(60_000);
    expect(calls()).toBe(2);
    await flush(SKIPPED_RECHECK_MS - 5_000); // the 10-minute idle limit is not reached yet
    expect(calls()).toBe(2);
    // 401/403: the person may no longer open the company, so its boards and the kept dashboard list leave the page.
    expect(result.current.results.AAA).toEqual({ status: "failed", code: "signed_out" });
    expect(result.current.dashboards).toEqual([]);
    await flush(10_000);
    expect(calls()).toBe(3);
  });

  it("good, failed, good: the normal refresh_seconds interval is back", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(ok("AAA")).mockResolvedValueOnce(failed("unavailable")).mockResolvedValue(ok("AAA"));
    renderHook(() => useTasksFeed([A], null));
    await flush(10);
    await flush(60_000);
    expect(calls()).toBe(2);
    await flush(61_000); // the retry wait is over: a good answer
    expect(calls()).toBe(3);
    await flush(55_000);
    expect(calls()).toBe(3);
    await flush(10_000); // refresh_seconds (60 s) after the good answer
    expect(calls()).toBe(4);
  });
});

describe("one read at a time per company (S-L5)", () => {
  it("a focus read while the timer's read is still running makes no second request", async () => {
    const slow = deferred();
    mocks.fetchSnapshot.mockResolvedValueOnce(ok("AAA")).mockReturnValueOnce(slow.promise);
    renderHook(() => useTasksFeed([A], null));
    await flush(10);
    await flush(60_000);
    expect(calls()).toBe(2); // the timer's read is in flight
    await flush(35_000); // past the 30 s focus gap
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush(10);
    expect(calls()).toBe(2);
    await act(async () => slow.resolve(ok("AAA")));
    await flush(10);
    expect(calls()).toBe(2);
  });

  it("a Refresh runs beside a read in flight, and its answer wins over the older read", async () => {
    const slow = deferred();
    mocks.fetchSnapshot.mockResolvedValueOnce(ok("AAA", { fetchedAt: "2026-12-07T11:00:00.000Z" })).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(ok("AAA", { fetchedAt: "2026-12-07T12:01:00.000Z" }));
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    await flush(60_000);
    act(() => result.current.refresh());
    await flush(10);
    expect(calls()).toBe(3);
    expect((result.current.results.AAA as Extract<CompanyResult, { status: "ok" }>).answer.fetchedAt).toBe("2026-12-07T12:01:00.000Z");
    await act(async () => slow.resolve(ok("AAA", { fetchedAt: "2026-12-07T10:00:00.000Z" })));
    expect((result.current.results.AAA as Extract<CompanyResult, { status: "ok" }>).answer.fetchedAt).toBe("2026-12-07T12:01:00.000Z"); // the older read does not overwrite it
  });
});

describe("each company's answer lands when it arrives (C-M1)", () => {
  it("one company that never answers does not hold the other: its answer is shown and loading ends", async () => {
    mocks.fetchSnapshot.mockImplementation((code: string) => (code === "AAA" ? Promise.resolve(ok("AAA")) : new Promise(() => undefined)));
    const { result } = renderHook(() => useTasksFeed([A, B], null));
    expect(result.current.loading).toBe(true);
    await flush(10);
    expect(result.current.results.AAA?.status).toBe("ok");
    expect(result.current.results.BBB).toBeUndefined();
    expect(result.current.loading).toBe(false);
  });

  it("the first answering company's default wins and the others are read again for it", async () => {
    const two = { ...DASHBOARD, id: "two", name: "Two" };
    mocks.fetchSnapshot.mockImplementation((code: string, d: string | null) => {
      if (code === "AAA") return Promise.resolve(ok("AAA", { dashboard: "two", dashboards: [DASHBOARD, two] }));
      return Promise.resolve(ok("BBB", { dashboard: d ?? "main", dashboards: [DASHBOARD, two] }));
    });
    const { result } = renderHook(() => useTasksFeed([A, B], null));
    await flush(10);
    expect(result.current.chosen).toBe("two");
    expect(mocks.fetchSnapshot.mock.calls.filter((c) => c[0] === "BBB").map((c) => c[1])).toEqual([null, "two"]);
    expect((result.current.results.BBB as Extract<CompanyResult, { status: "ok" }>).answer.dashboard).toBe("two");
  });

  it("a dashboard no company has: the default is shown (the asked one is dropped)", async () => {
    mocks.fetchSnapshot.mockImplementation((_c: string, d: string | null) => Promise.resolve(d === "nope" ? ({ status: "skipped", why: "not_found" } as const) : ok("AAA")));
    const { result } = renderHook(() => useTasksFeed([A], "nope"));
    await flush(10);
    expect(result.current.chosen).toBe("main");
    expect(result.current.results.AAA?.status).toBe("ok");
    expect(mocks.fetchSnapshot.mock.calls.map((c) => c[1])).toEqual(["nope", null]);
  });
});

describe("Refresh and Just refreshed (C-M2, C-M3)", () => {
  it("switching dashboard while a Refresh is running enables Refresh again once the new dashboard has loaded", async () => {
    const slow = deferred();
    mocks.fetchSnapshot.mockResolvedValueOnce(ok("AAA")).mockReturnValueOnce(slow.promise).mockResolvedValue(ok("AAA", { dashboard: "two" }));
    const { result, rerender } = renderHook(({ asked }: { asked: string | null }) => useTasksFeed([A], asked), { initialProps: { asked: null as string | null } });
    await flush(10);
    act(() => result.current.refresh());
    expect(result.current.refreshing).toBe(true);
    rerender({ asked: "two" });
    await flush(10);
    expect(result.current.refreshing).toBe(false);
    expect(result.current.loading).toBe(false);
    await act(async () => slow.resolve(ok("AAA")));
    expect(result.current.refreshing).toBe(false);
  });

  it("Just refreshed shows after a Refresh answered from the cache and clears on the next ordinary read", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(ok("AAA")).mockResolvedValueOnce(ok("AAA", { justRefreshed: true })).mockResolvedValue(ok("AAA"));
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    act(() => result.current.refresh());
    await flush(10);
    expect(result.current.justRefreshed).toBe(true);
    await flush(61_000); // the timer's read
    expect(result.current.justRefreshed).toBe(false);
  });
});

describe("the dashboard list (C-M5)", () => {
  const two = { ...DASHBOARD, id: "two", name: "Two" };
  it("stays while a new dashboard loads and when every read fails; goes when the members change", async () => {
    let fail = false;
    mocks.fetchSnapshot.mockImplementation(() => (fail ? Promise.resolve(failed("network")) : Promise.resolve(ok("AAA", { dashboards: [DASHBOARD, two] }))));
    const { result, rerender } = renderHook(({ asked, members }: { asked: string | null; members: Member[] }) => useTasksFeed(members, asked), { initialProps: { asked: null as string | null, members: [A] } });
    await flush(10);
    expect(result.current.dashboards.map((d) => d.id)).toEqual(["main", "two"]);
    fail = true;
    rerender({ asked: "two", members: [A] });
    expect(result.current.results).toEqual({}); // nothing yet for the new dashboard
    expect(result.current.dashboards.map((d) => d.id)).toEqual(["main", "two"]); // still listed while it loads
    await flush(10);
    expect(result.current.results.AAA?.status).toBe("failed");
    expect(result.current.dashboards.map((d) => d.id)).toEqual(["main", "two"]); // and when every read failed
    rerender({ asked: "two", members: [B] });
    expect(result.current.dashboards).toEqual([]);
  });
});

describe("leaves nothing behind", () => {
  it("unmount: no timers, and every listener added is removed", async () => {
    mocks.fetchSnapshot.mockResolvedValue(ok("AAA"));
    const add = vi.spyOn(window, "addEventListener");
    const addDoc = vi.spyOn(document, "addEventListener");
    const rm = vi.spyOn(window, "removeEventListener");
    const rmDoc = vi.spyOn(document, "removeEventListener");
    const { unmount } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    const names = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => String(c[0])).sort();
    expect(names(rm)).toEqual(names(add));
    expect(names(rmDoc)).toEqual(names(addDoc));
    expect(names(add).length).toBeGreaterThan(5);
    add.mockRestore();
    addDoc.mockRestore();
    rm.mockRestore();
    rmDoc.mockRestore();
  });
});

describe("the second security pass", () => {
  const atLimit = (resetsAt: string): CompanyResult => ok("AAA", { budget: { ...BUDGET, notice: "exhausted", resetsAt } });

  it("a reset time far beyond what one timer may wait (a browser clock that is weeks behind): no read at all, never a read of everything", async () => {
    mocks.fetchSnapshot.mockResolvedValue(atLimit(new Date(NOW + 30 * 86_400_000).toISOString()));
    renderHook(() => useTasksFeed([A], null));
    await flush(10);
    expect(calls()).toBe(1);
    await flush(60_000);
    await flush(240_000); // five minutes in all, below the idle limit
    expect(calls()).toBe(1);
  });

  it("one Refresh press is one Refresh read per company: the follow-up read for the default dashboard is an ordinary one", async () => {
    let gone = false;
    mocks.fetchSnapshot.mockImplementation((_c: string, d: string | null) => Promise.resolve(gone && d === "main" ? ({ status: "skipped", why: "not_found" } as const) : ok("AAA")));
    const { result } = renderHook(() => useTasksFeed([A], "main"));
    await flush(10);
    gone = true; // the dashboard was removed from the settings while the page was open
    mocks.fetchSnapshot.mockClear();
    act(() => result.current.refresh());
    await flush(10);
    expect(mocks.fetchSnapshot.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["main", true],
      [null, false],
    ]);
    expect(result.current.refreshing).toBe(false);
  });

  it("the first touch after a pause does not read a company that is at 100% of its budget", async () => {
    mocks.fetchSnapshot.mockResolvedValue(atLimit(new Date(NOW + 3_600_000).toISOString()));
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    expect(calls()).toBe(1);
    await flush(11 * 60_000); // away for longer than idle_pause_minutes
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.paused).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    await flush(10);
    expect(result.current.paused).toBe(false);
    expect(calls()).toBe(1);
  });
});

// ---------------------------------------------------------------- T-380: writes into the portal's own tables, shown at once and put back on a refusal

describe("writes into the portal's own tables (T-380)", () => {
  const ONE = "9000000001";
  const TWO = "9000000002";
  const ITEM = "5000000001";
  const answerOf = (r: CompanyResult | undefined) => (r?.status === "ok" ? r.answer : null);
  const base = (over: Parameters<typeof snapshot>[1] = {}) => ok("AAA", { ranks: { [ONE]: 1 }, ranksAreDefault: false, canRank: true, canComplete: true, taskPrioritiesSavable: true, ...over });
  const deferredPost = () => {
    let resolve: (r: PortalResult) => void = () => undefined;
    const promise = new Promise<PortalResult>((r) => (resolve = r));
    return { promise, resolve };
  };
  const RANKS: PortalWrite = { action: "set_ranks", dashboard: "main", order: [TWO, ONE], known: [TWO, ONE] };
  const PRIO: PortalWrite = { action: "set_task_priority", dashboard: "main", boardId: ONE, itemId: ITEM, priority: "High" };
  const COMPLETE: PortalWrite = { action: "set_project_completed", dashboard: "main", boardId: ONE, completed: true };
  const cases: [string, PortalWrite, (a: NonNullable<ReturnType<typeof answerOf>>) => unknown, unknown, unknown][] = [
    ["set_ranks", RANKS, (a) => a.ranks, { [TWO]: 1, [ONE]: 2 }, { [ONE]: 1 }],
    ["set_task_priority", PRIO, (a) => a.taskPriorities, { [ITEM]: "High" }, {}],
    ["set_project_completed", COMPLETE, (a) => [Object.keys(a.completed), a.ranks], [[ONE], {}], [[], { [ONE]: 1 }]],
  ];

  it.each(cases)("%s: the page shows the change before the server has answered", async (_n, w, pick, after) => {
    mocks.fetchSnapshot.mockResolvedValue(base());
    const post = deferredPost();
    mocks.postPortal.mockReturnValue(post.promise);
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    act(() => result.current.write("AAA", w));
    expect(pick(answerOf(result.current.results.AAA) as never)).toEqual(after);
    expect(result.current.saving).toBe(true);
    await flush(0);
    expect(mocks.postPortal).toHaveBeenCalledWith("AAA", w);
    await act(async () => post.resolve({ ok: true }));
    expect(result.current.saving).toBe(false);
  });

  it.each(cases)("%s: a refusal puts the old value back and shows one fixed line", async (_n, w, pick, _after, before) => {
    mocks.fetchSnapshot.mockResolvedValue(base());
    const post = deferredPost();
    mocks.postPortal.mockReturnValue(post.promise);
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    act(() => result.current.write("AAA", w));
    expect(pick(answerOf(result.current.results.AAA) as never)).not.toEqual(before);
    await act(async () => post.resolve({ ok: false, reason: "not_owner" }));
    expect(pick(answerOf(result.current.results.AAA) as never)).toEqual(before);
    expect(result.current.saveError).toMatch(/^Couldn't (save project priorities|save the task priority|update the project): only an owner of this company can change it$/);
    expect(result.current.saving).toBe(false);
    act(() => result.current.dismissSaveError());
    expect(result.current.saveError).toBeNull();
  });

  it("a request that fails (the network, a timeout) is put back the same way, with its own fixed words", async () => {
    mocks.fetchSnapshot.mockResolvedValue(base());
    mocks.postPortal.mockResolvedValue({ ok: false, reason: "failed" });
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    act(() => result.current.write("AAA", RANKS));
    await flush(0);
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [ONE]: 1 });
    expect(result.current.saveError).toBe("Couldn't save project priorities: try again");
  });

  it("an answer that lands while the write is in flight never shows the old value, and a read that began before the write ended never takes the write off the page; the next read does", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(base());
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    const post = deferredPost();
    mocks.postPortal.mockReturnValue(post.promise);
    const newRanks = { [TWO]: 1, [ONE]: 2 };
    const seen = () => answerOf(result.current.results.AAA)?.ranks;
    act(() => result.current.write("AAA", RANKS));
    expect(seen()).toEqual(newRanks);

    // read 2 started while the write is in flight and answers with the OLD ranking: no flash of the old value
    const r2 = deferred();
    mocks.fetchSnapshot.mockReturnValueOnce(r2.promise);
    act(() => result.current.refresh());
    await act(async () => r2.resolve(base()));
    expect(seen()).toEqual(newRanks);

    // read 3 starts, then the write is saved, then read 3 answers with the OLD ranking (it began before the write ended): still the new value
    const r3 = deferred();
    mocks.fetchSnapshot.mockReturnValueOnce(r3.promise);
    act(() => result.current.refresh());
    await act(async () => post.resolve({ ok: true }));
    expect(seen()).toEqual(newRanks);
    await act(async () => r3.resolve(base()));
    expect(seen()).toEqual(newRanks);

    // the read that is asked for right after read 3 ended began after the write ended: the server's own answer replaces the laid-over write
    mocks.fetchSnapshot.mockResolvedValue(base({ ranks: newRanks }));
    await flush(5);
    expect(calls()).toBe(4);
    expect(seen()).toEqual(newRanks);
    // ... and the write is gone from the page: when somebody else changes the ranking, that is what shows (nothing is lost, nothing is stuck)
    mocks.fetchSnapshot.mockResolvedValue(base({ ranks: { [ONE]: 1, [TWO]: 2 } }));
    await act(async () => {
      result.current.refresh();
    });
    await flush(10);
    expect(seen()).toEqual({ [ONE]: 1, [TWO]: 2 });
  });

  it("a saved write is asked for at once when no read is running, and stays on the page until that read lands", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(base());
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    expect(calls()).toBe(1);
    mocks.postPortal.mockResolvedValue({ ok: true });
    const read = deferred();
    mocks.fetchSnapshot.mockReturnValueOnce(read.promise);
    act(() => result.current.write("AAA", RANKS));
    await flush(0);
    expect(calls()).toBe(2); // the read for the saved write
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [TWO]: 1, [ONE]: 2 });
    await act(async () => read.resolve(base({ ranks: { [TWO]: 1, [ONE]: 2 } })));
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [TWO]: 1, [ONE]: 2 });
  });

  it("each write goes to the company it names, and a write for one company never changes another's answer (rule 1)", async () => {
    mocks.fetchSnapshot.mockImplementation((code: string) => Promise.resolve(ok(code, { ranks: { [ONE]: 1 }, canRank: true })));
    mocks.postPortal.mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useTasksFeed([A, B], null));
    await flush(10);
    act(() => result.current.write("BBB", RANKS));
    await flush(0);
    expect(answerOf(result.current.results.BBB)?.ranks).toEqual({ [TWO]: 1, [ONE]: 2 });
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [ONE]: 1 });
    expect(mocks.postPortal.mock.calls.map((c) => c[0])).toEqual(["BBB"]);
  });

  it("a write for a dashboard that is not the one shown changes nothing on the page", async () => {
    mocks.fetchSnapshot.mockResolvedValue(base());
    mocks.postPortal.mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    act(() => result.current.write("AAA", { ...RANKS, dashboard: "other" }));
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [ONE]: 1 });
  });

  // ---- review fixes

  it("C-M1: a company's second write is not sent before the first has answered, and the page ends on the second", async () => {
    mocks.fetchSnapshot.mockResolvedValue(base());
    const first = deferredPost();
    const second = deferredPost();
    mocks.postPortal.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    const w1: PortalWrite = { action: "set_ranks", dashboard: "main", order: [TWO, ONE], known: [TWO, ONE] };
    const w2: PortalWrite = { action: "set_ranks", dashboard: "main", order: [ONE], known: [ONE] };
    act(() => result.current.write("AAA", w1));
    act(() => result.current.write("AAA", w2));
    await flush(0);
    expect(mocks.postPortal).toHaveBeenCalledTimes(1);
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [ONE]: 1 }); // the page shows the second
    await act(async () => first.resolve({ ok: true }));
    expect(mocks.postPortal).toHaveBeenCalledTimes(2);
    expect(mocks.postPortal).toHaveBeenLastCalledWith("AAA", w2);
    await act(async () => second.resolve({ ok: true }));
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [ONE]: 1 });
  });

  it("C-M1: when the first write fails the second still goes, and only the first is put back", async () => {
    mocks.fetchSnapshot.mockResolvedValue(base());
    const first = deferredPost();
    mocks.postPortal.mockReturnValueOnce(first.promise).mockReturnValueOnce(new Promise(() => undefined));
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    act(() => result.current.write("AAA", RANKS));
    act(() => result.current.write("AAA", COMPLETE));
    await act(async () => first.resolve({ ok: false, reason: "failed" }));
    await flush(0);
    expect(mocks.postPortal).toHaveBeenCalledTimes(2);
    expect(Object.keys(answerOf(result.current.results.AAA)?.completed ?? {})).toEqual([ONE]);
    expect(result.current.saveError).toBe("Couldn't save project priorities: try again");
  });

  it("C-M1: AAA's writes never wait for BBB's", async () => {
    mocks.fetchSnapshot.mockImplementation((code: string) => Promise.resolve(ok(code, { ranks: { [ONE]: 1 }, canRank: true })));
    const slow = deferredPost();
    mocks.postPortal.mockImplementation((code: string) => (code === "BBB" ? slow.promise : Promise.resolve({ ok: true })));
    const { result } = renderHook(() => useTasksFeed([A, B], null));
    await flush(10);
    act(() => result.current.write("BBB", RANKS));
    act(() => result.current.write("AAA", RANKS));
    await flush(0);
    expect(mocks.postPortal.mock.calls.map((c) => c[0])).toEqual(["BBB", "AAA"]);
  });

  it("a write for AAA stays laid over AAA while BBB's own answer lands", async () => {
    mocks.fetchSnapshot.mockImplementation((code: string) => Promise.resolve(ok(code, { ranks: { [ONE]: 1 }, canRank: true })));
    mocks.postPortal.mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useTasksFeed([A, B], null));
    await flush(10);
    act(() => result.current.write("AAA", RANKS));
    const late = deferred();
    mocks.fetchSnapshot.mockReturnValueOnce(late.promise);
    act(() => result.current.refresh());
    await act(async () => late.resolve(ok("AAA", { ranks: { [ONE]: 1 } })));
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [TWO]: 1, [ONE]: 2 });
    expect(answerOf(result.current.results.BBB)?.ranks).toEqual({ [ONE]: 1 });
  });

  it("S-L2: a saved write does not ask for a read while the company waits after a failed read; the write stays on the page, and the timer's read takes it off", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(base()).mockResolvedValueOnce(failed("network")).mockResolvedValue(base({ ranks: { [TWO]: 1, [ONE]: 2 } }));
    mocks.postPortal.mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    await flush(60_000); // the timer read fails: the company now waits FAILED_RETRY_MS
    expect(calls()).toBe(2);
    act(() => result.current.write("AAA", RANKS));
    await flush(10);
    expect(calls()).toBe(2); // no read of its own
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [TWO]: 1, [ONE]: 2 });
    await flush(FAILED_RETRY_MS + 1_000);
    expect(calls()).toBe(3);
    expect(answerOf(result.current.results.AAA)?.ranks).toEqual({ [TWO]: 1, [ONE]: 2 });
  });

  it("C-L1: leaving the page during a write changes no state and asks for no read; a read that was waiting to follow the write is not started", async () => {
    mocks.fetchSnapshot.mockResolvedValueOnce(base());
    const post = deferredPost();
    mocks.postPortal.mockReturnValue(post.promise);
    const { result, unmount } = renderHook(() => useTasksFeed([A], null));
    await flush(10);
    act(() => result.current.write("AAA", RANKS));
    await flush(0);
    unmount();
    const before = calls();
    await act(async () => post.resolve({ ok: false, reason: "failed" }));
    await flush(10);
    expect(calls()).toBe(before);
    // the timer armed for the follow-up read is cleared on unmount
    expect(vi.getTimerCount()).toBe(0);
  });
});
