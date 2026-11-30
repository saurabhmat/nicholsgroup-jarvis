// @vitest-environment jsdom
// T-323: the automatic start, on its own: once per page load (also under React strict mode and after a remount inside ten minutes), nothing but the updating line, no argument to the server.
import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
const acts = vi.hoisted(() => ({ ensure: vi.fn(), state: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/app/group/combined-summary-actions", () => ({ ensureCombinedSummary: (...a: unknown[]) => acts.ensure(...a), combinedSummaryState: (...a: unknown[]) => acts.state(...a) }));
import { CombinedSummaryAuto } from "./combined-summary-auto";

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let t = Date.UTC(2027, 0, 1);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime((t += 7 * 86_400_000));
  nav.refresh.mockReset();
  acts.ensure.mockReset().mockResolvedValue({ kind: "started" });
  acts.state.mockReset().mockResolvedValue({ eligible: true, running: true, gate: null, configured: true, hint: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CombinedSummaryAuto", () => {
  it("asks once under React strict mode (the effect runs twice), with no argument, and renders only the updating line", async () => {
    const { container } = render(
      <StrictMode>
        <CombinedSummaryAuto running={false} />
      </StrictMode>,
    );
    await flush();
    expect(acts.ensure).toHaveBeenCalledTimes(1);
    expect(acts.ensure).toHaveBeenCalledWith();
    expect(container.textContent).toBe("Updating the combined summary…");
    expect(container.querySelectorAll("button, a, input, form").length).toBe(0);
  });

  it("renders nothing visible before the server answers and after an answer that starts nothing", async () => {
    acts.ensure.mockResolvedValue({ kind: "nothing" });
    const { container } = render(<CombinedSummaryAuto running={false} />);
    expect(container.textContent).toBe("");
    await flush();
    expect(container.textContent).toBe("");
    expect(screen.getByTestId("combined-summary-status").className).toContain("empty:hidden");
  });

  it("a remount within ten minutes (a client navigation back) does not ask again; after ten minutes it does", async () => {
    render(<CombinedSummaryAuto running={false} />);
    await flush();
    cleanup();
    await advance(5 * 60_000);
    render(<CombinedSummaryAuto running={false} />);
    await flush();
    expect(acts.ensure).toHaveBeenCalledTimes(1);
    cleanup();
    await advance(6 * 60_000);
    render(<CombinedSummaryAuto running={false} />);
    await flush();
    expect(acts.ensure).toHaveBeenCalledTimes(2);
  });

  it("leaving the page stops the poll (no call after unmount)", async () => {
    render(<CombinedSummaryAuto running={false} />);
    await flush();
    cleanup();
    await advance(60_000);
    expect(acts.state).not.toHaveBeenCalled();
    expect(nav.refresh).not.toHaveBeenCalled();
  });

  it("a state read that fails ends the poll quietly", async () => {
    acts.state.mockRejectedValue(new Error("x"));
    const { container } = render(<CombinedSummaryAuto running={false} />);
    await flush();
    await advance(12_000);
    expect(container.textContent).toBe("");
    expect(nav.refresh).not.toHaveBeenCalled();
  });

  it("ensure resolves after unmount: no interval, no refresh, no state read", async () => {
    let answer: (v: unknown) => void = () => undefined;
    acts.ensure.mockReturnValue(new Promise((r) => (answer = r)));
    const { unmount } = render(<CombinedSummaryAuto running={false} />);
    await flush();
    unmount();
    answer({ kind: "started" });
    await flush();
    await advance(60_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(acts.state).not.toHaveBeenCalled();
    expect(nav.refresh).not.toHaveBeenCalled();
    // a final answer after unmount refreshes nothing either
    acts.ensure.mockReturnValue(new Promise((r) => (answer = r)));
    await advance(11 * 60_000); // past the ten-minute guard of a remount
    const again = render(<CombinedSummaryAuto running={false} />);
    await flush();
    again.unmount();
    answer({ kind: "ready" });
    await flush();
    expect(nav.refresh).not.toHaveBeenCalled();
  });

  it("under React strict mode with a run already open (running): the poll survives the double effect, polls, and refreshes once when the run ends", async () => {
    const { container } = render(
      <StrictMode>
        <CombinedSummaryAuto running />
      </StrictMode>,
    );
    await flush();
    expect(acts.ensure).not.toHaveBeenCalled(); // a run is open: nothing is started
    expect(container.textContent).toBe("Updating the combined summary…");
    expect(vi.getTimerCount()).toBe(1); // ONE interval, not none and not two
    await advance(12_000);
    expect(acts.state).toHaveBeenCalledTimes(1);
    expect(nav.refresh).not.toHaveBeenCalled(); // still running
    acts.state.mockResolvedValue({ eligible: true, running: false, gate: null, configured: true, hint: null });
    await advance(12_000);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("");
  });

  it("under React strict mode a start that is answered `started` polls once (one interval)", async () => {
    render(
      <StrictMode>
        <CombinedSummaryAuto running={false} />
      </StrictMode>,
    );
    await flush();
    expect(acts.ensure).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
  });
});
