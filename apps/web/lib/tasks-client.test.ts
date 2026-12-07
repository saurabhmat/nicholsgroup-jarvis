import { afterEach, describe, expect, it, vi } from "vitest";
import { snapshot } from "../tests/support/tasks-fixture";
import type { PortalWrite } from "./tasks-portal-schema";
import { FETCH_DEADLINE_MS, fetchSnapshot, fetchUpdates, postPortal, readSnapshot } from "./tasks-client";

const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
afterEach(() => vi.unstubAllGlobals());

describe("the browser's reads (rule 1: each request names its company)", () => {
  it("asks the company's own route, same origin, no-store, with the dashboard", async () => {
    const f = vi.fn(() => json(200, snapshot("AAA")));
    vi.stubGlobal("fetch", f);
    const r = await fetchSnapshot("AAA", "main", false);
    expect(r.status).toBe("ok");
    expect(f).toHaveBeenCalledWith("/api/lanes/AAA/tasks/snapshot?dashboard=main", expect.objectContaining({ credentials: "same-origin", cache: "no-store" }));
    await fetchSnapshot("AAA", null, true);
    expect(String((f.mock.calls as unknown[][])[1]?.[0])).toBe("/api/lanes/AAA/tasks/snapshot?refresh=1");
  });
  it("refuses an answer that names another company, or has the wrong shape", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json(200, snapshot("BBB"))));
    expect((await fetchSnapshot("AAA", null, false)).status).toBe("failed");
    expect(readSnapshot("AAA", { state: "ok" })).toBeNull();
    vi.stubGlobal("fetch", vi.fn(() => json(200, { state: "ok", laneId: "AAA", dashboard: "m", boards: "x", dashboards: [] })));
    expect((await fetchSnapshot("AAA", null, false)).status).toBe("failed");
  });
  it("maps the answers: not connected and 404 are skipped, others fail with a fixed code, a thrown fetch never throws", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json(200, { state: "not_connected" })));
    expect(await fetchSnapshot("AAA", null, false)).toEqual({ status: "skipped", why: "not_connected" });
    vi.stubGlobal("fetch", vi.fn(() => json(404, { error: "not_found" })));
    expect(await fetchSnapshot("AAA", "x", false)).toEqual({ status: "skipped", why: "not_found" });
    vi.stubGlobal("fetch", vi.fn(() => json(401, {})));
    expect(await fetchSnapshot("AAA", null, false)).toEqual({ status: "failed", code: "signed_out" });
    vi.stubGlobal("fetch", vi.fn(() => json(429, {})));
    expect(await fetchSnapshot("AAA", null, false)).toEqual({ status: "failed", code: "rate_limited" });
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("boom"))));
    expect(await fetchSnapshot("AAA", null, false)).toEqual({ status: "failed", code: "network" });
    vi.stubGlobal("fetch", vi.fn(() => json(200, { state: "reconnect_required", dashboards: [] })));
    expect((await fetchSnapshot("AAA", null, false)).status).toBe("reconnect");
    vi.stubGlobal("fetch", vi.fn(() => json(200, { state: "unavailable", kind: "daily_limit", retryAt: null, dashboards: [], budget: {} })));
    expect((await fetchSnapshot("AAA", null, false)).status).toBe("unavailable");
  });
  it("a code that is not a lane code is never requested", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect((await fetchSnapshot("../x", null, false)).status).toBe("failed");
    expect(await fetchUpdates("AAA", "../1")).toEqual({ status: "unavailable" });
    expect(f).not.toHaveBeenCalled();
  });
  it("the comments: plain text from the item's company route", async () => {
    const f = vi.fn(() => json(200, { updates: [{ id: "1", text: "<b>hi</b>", createdAt: "2026-12-07T10:00:00Z", creator: { id: "1", name: "Test User One" }, extra: "x" }, { bad: true }] }));
    vi.stubGlobal("fetch", f);
    const r = await fetchUpdates("AAA", "5000000001");
    expect(r).toEqual({ status: "ok", updates: [{ id: "1", text: "<b>hi</b>", createdAt: "2026-12-07T10:00:00Z", creator: { id: "1", name: "Test User One" } }] });
    expect(String((f.mock.calls as unknown[][])[0]?.[0])).toBe("/api/lanes/AAA/tasks/updates?item=5000000001");
  });
});

describe("the deadline of a read (C-M1)", () => {
  const hanging = () =>
    vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise<Response>((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));

  it("a request that never answers is a failed read with code network after FETCH_DEADLINE_MS, not before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.stubGlobal("fetch", hanging());
      let settled: unknown = null;
      void fetchSnapshot("AAA", null, false).then((r) => (settled = r));
      await vi.advanceTimersByTimeAsync(FETCH_DEADLINE_MS - 1_000);
      expect(settled).toBeNull();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(settled).toEqual({ status: "failed", code: "network" });
      expect(FETCH_DEADLINE_MS).toBe(50_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the caller's own signal still stops the read, and the deadline timer is cleared when the answer comes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.stubGlobal("fetch", hanging());
      const own = new AbortController();
      const p = fetchSnapshot("AAA", null, false, own.signal);
      own.abort();
      expect(await p).toEqual({ status: "failed", code: "network" });
      expect(vi.getTimerCount()).toBe(0);
      vi.stubGlobal("fetch", vi.fn(() => json(200, snapshot("AAA"))));
      expect((await fetchSnapshot("AAA", null, false)).status).toBe("ok");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("T-380: the one write of the page", () => {
  const W: PortalWrite = { action: "set_ranks", dashboard: "main", order: ["9000000001"], known: ["9000000001"] };
  it("is a POST of JSON to the named company's own portal route, same origin, no-store", async () => {
    const f = vi.fn(() => json(200, { ok: true }));
    vi.stubGlobal("fetch", f);
    expect(await postPortal("AAA", W)).toEqual({ ok: true });
    expect(f).toHaveBeenCalledWith("/api/lanes/AAA/tasks/portal", expect.objectContaining({ method: "POST", credentials: "same-origin", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(W) }));
  });
  it("refuses a company code that is not a code before any request (no path from other text)", async () => {
    const f = vi.fn(() => json(200, {}));
    vi.stubGlobal("fetch", f);
    for (const bad of ["aaa", "../x", "AAA/../BBB", "AAA?x=1", "", "AAAAAAAAA"]) expect(await postPortal(bad, W)).toEqual({ ok: false, reason: "failed" });
    expect(f).not.toHaveBeenCalled();
  });
  it("maps the answers to fixed reasons, reading the route's own word only from a closed list, and never throws (C-M2)", async () => {
    const cases: [number, unknown, string][] = [
      [401, { error: "unauthorized" }, "signed_out"],
      [403, { error: "not_owner" }, "not_owner"],
      [403, { error: "mfa_required" }, "mfa_required"],
      [403, { error: "forbidden" }, "failed"], // cross-site: not a statement about the person
      [403, { error: "something else, ids 9000000001" }, "failed"],
      [404, { error: "not_found" }, "not_found"],
      [429, { error: "rate_limited" }, "rate_limited"],
      [503, { error: "not_connected" }, "not_connected"],
      [503, { error: "reconnect_required" }, "reconnect_required"],
      [503, { error: "unavailable" }, "unavailable"],
      [503, { error: "made up" }, "unavailable"],
      [502, { error: "not_saved" }, "failed"],
      [500, { error: "x" }, "failed"],
      [413, { error: "too_large" }, "failed"],
    ];
    for (const [status, body, reason] of cases) {
      vi.stubGlobal("fetch", vi.fn(() => json(status, body)));
      expect(await postPortal("AAA", W), `${String(status)} ${JSON.stringify(body)}`).toEqual({ ok: false, reason });
    }
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("not json", { status: 503 }))));
    expect(await postPortal("AAA", W)).toEqual({ ok: false, reason: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    expect(await postPortal("AAA", W)).toEqual({ ok: false, reason: "failed" });
  });
  it("what the server says about the person is read as given: no flag in the answer means no right", () => {
    const bare = { ...snapshot("AAA") } as Record<string, unknown>;
    delete bare.canRank;
    delete bare.canComplete;
    delete bare.taskPrioritiesSavable;
    const r = readSnapshot("AAA", bare);
    expect(r).toMatchObject({ canRank: false, canComplete: false, taskPrioritiesSavable: false });
    expect(readSnapshot("AAA", { ...snapshot("AAA"), canRank: "yes" })?.canRank).toBe(false);
    expect(readSnapshot("AAA", { ...snapshot("AAA"), canRank: true })?.canRank).toBe(true);
  });
});
