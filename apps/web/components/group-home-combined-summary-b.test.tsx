// @vitest-environment jsdom
// T-323 (docs/specs/group-summary.md 6.6 - 6.8, 10 tests 7 - 12): Part B on the combined card: the model-written paragraph, its states, the automatic start and the Regenerate menu, with FAKE actions
// (nothing here calls a model, a database or a server). Part A's own tests are in group-home-combined-summary.test.tsx and are not edited. Synthetic names only.
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedBriefingView } from "@/lib/briefing";
import type { CombinedCopy } from "@/lib/combined-summary";
import type { BriefingRead, CombinedLaneRead, LaneResult } from "@/lib/group-home";

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
const acts = vi.hoisted(() => ({ ensure: vi.fn(), regen: vi.fn(), state: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/app/group/combined-summary-actions", () => ({
  ensureCombinedSummary: (...a: unknown[]) => acts.ensure(...a),
  regenerateCombinedSummary: (...a: unknown[]) => acts.regen(...a),
  combinedSummaryState: (...a: unknown[]) => acts.state(...a),
}));
import { CombinedSummaryMenu } from "./combined-summary-menu";
import { GroupCombinedSummary } from "./group-home-combined-summary";

const NOW = new Date("2026-11-12T13:00:00Z");
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const CC = { laneId: "CC", laneName: "Gamma Co" };
const ID = { AA: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", CC: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } as const;
const COMBO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
type L = keyof typeof ID;
const idle = { eligible: true, running: false, gate: null, failed: false, configured: true, hint: null };

const saved = (lines: string[]): SavedBriefingView => ({
  id: "b", status: "ready", trigger: "manual", preparedAt: "2026-11-12T12:00:00Z", windowFrom: "2026-11-11T12:00:00Z", windowTo: "2026-11-12T12:00:00Z", lastFailedAt: null, lastRunAt: null, refs: [],
  content: { lines, attention: [], deadlines: [], priorities: [{ text: "Renew lease", reason: "Due Friday", refs: [] }], replies: [], moreReplies: [], notes: [] },
});
const read = (s: SavedBriefingView | null): BriefingRead => ({ brief: { coverage: [] } as unknown as BriefingRead["brief"], saved: s, mail: { access: true, attention: [], more: 0, fresh: [], stillWaiting: [], money: [], mailboxOf: {} }, calendar: { access: false }, mailShown: true, calendarShown: true, isAdmin: true });
const part = (c: typeof AA): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state: "ok", value: read(saved([`${c.laneName} one.`])) });
const copy = (over: Partial<CombinedCopy> = {}, lanes: L[] = ["AA", "BB"]): CombinedCopy => ({
  comboId: COMBO, lanes, sourceIds: lanes.map((l) => ID[l]), status: "ready", lines: ["Both companies have open items.", "Payroll runs Friday."], notes: [], preparedAt: "2026-11-12T12:30:00Z", ...over,
});
const q = (c: typeof AA, laneId: L, c2: CombinedCopy | null): Promise<LaneResult<CombinedLaneRead>> => Promise.resolve({ ...c, state: "ok", value: { qualifies: true, summaryId: ID[laneId], summaryAt: laneId === "AA" ? "2026-11-12T12:00:00Z" : "2026-11-12T11:00:00Z", copy: c2 } });
const notQ = (c: typeof AA): Promise<LaneResult<CombinedLaneRead>> => Promise.resolve({ ...c, state: "ok", value: { qualifies: false } });
const down = (c: typeof AA): Promise<LaneResult<CombinedLaneRead>> => Promise.resolve({ ...c, state: "unavailable" } as LaneResult<CombinedLaneRead>);
const good = () => [q(AA, "AA", copy()), q(BB, "BB", copy())];
/**
 * What the server does with the card's async server components (Part B's two boundaries): call each one and put its answer in its place, down the whole tree. The client components
 * (the menu, the auto component) are not async and are left for the browser renderer. `skipAsync`: leave an async component out (what the page shows while its Part B is still pending).
 */
async function resolveServer(node: ReactNode, skipAsync = false): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => resolveServer(n, skipAsync)));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return skipAsync ? null : resolveServer(await (el.type as (p: unknown) => Promise<ReactNode>)(el.props), skipAsync);
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...(await Promise.all(Children.toArray(el.props.children).map((c) => resolveServer(c, skipAsync)))));
}
const card = async (combined: Promise<LaneResult<CombinedLaneRead>>[] | undefined, parts = [part(AA), part(BB)]) => resolveServer(await GroupCombinedSummary({ results: parts, now: NOW, combined }));
const draw = async (combined: Promise<LaneResult<CombinedLaneRead>>[] | undefined, parts = [part(AA), part(BB)]) => render(await card(combined, parts));
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Every string only Part B can put on the card. */
const PART_B = /Written by AI|Updating the combined summary|could not be prepared|Try again later|Regenerate|Combined summary options|Across Alpha Co and Beta Co\s*Both/;

let day = 0;
beforeEach(() => {
  vi.useFakeTimers();
  // the auto component keeps a module-level 10-minute guard: every test starts at a time far from the last one
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 12, 13, 0, 0) + (day += 1) * 86_400_000));
  nav.refresh.mockReset();
  acts.ensure.mockReset().mockResolvedValue({ kind: "started" });
  acts.regen.mockReset().mockResolvedValue({ kind: "started" });
  acts.state.mockReset().mockResolvedValue(idle);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Part B: a matching paragraph (spec 10 test 7, after the refresh)", () => {
  it("shows 'Across {companies}', each sentence as its own element, the D-83 label with the earliest summary time, and Part A under it, unchanged", async () => {
    await draw(good());
    const box = screen.getByTestId("group-combined-paragraph");
    expect(within(box).getByRole("heading", { level: 3 }).textContent).toBe("Across Alpha Co and Beta Co");
    expect(within(box).getAllByTestId("group-combined-sentence").map((p) => [p.tagName, p.textContent])).toEqual([["P", "Both companies have open items."], ["P", "Payroll runs Friday."]]);
    expect(screen.getByTestId("group-combined-label").textContent).toBe("Written by AI from each company's summary at 6:00 AM; check each company below"); // the EARLIEST summary (11:00 UTC), in the portal's zone
    // Part A is always drawn, below the paragraph
    const a = screen.getByTestId("group-priorities");
    expect(box.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByTestId("group-summary-part")).toHaveLength(2);
    expect(screen.getByTestId("group-summary-across").textContent).toBe("Across Alpha Co and Beta Co");
  });

  it("a plain reload with a matching paragraph makes NO action call from the page: the auto component is not mounted and nothing starts", async () => {
    await draw(good());
    await advance(60_000);
    expect(screen.queryByTestId("combined-summary-status")).toBeNull();
    expect(acts.ensure).not.toHaveBeenCalled();
    expect(acts.regen).not.toHaveBeenCalled();
    expect(acts.state).toHaveBeenCalledTimes(1); // the card's own server-side read, once; the client calls none
    expect(nav.refresh).not.toHaveBeenCalled();
  });

  it("the paragraph is drawn as TEXT: markup and a markdown link in a sentence create no element", async () => {
    const lines = ["<img src=x onerror=alert(1)> Open items.", "See [the report](https://evil.example.test/x) and <script>alert(2)</script>."];
    await draw([q(AA, "AA", copy({ lines })), q(BB, "BB", copy({ lines }))]);
    const box = screen.getByTestId("group-combined-paragraph");
    expect(box.querySelectorAll("img, script, a, iframe, svg, form").length).toBe(0);
    expect(box.textContent).toContain("<img src=x onerror=alert(1)> Open items.");
    expect(box.textContent).toContain("[the report](https://evil.example.test/x)");
    expect(document.querySelector("a[href*='evil']")).toBeNull();
    expect(document.querySelector("[onerror]")).toBeNull();
  });

  it("three companies: the heading names all of them with commas and 'and'", async () => {
    const c = () => copy({}, ["AA", "BB", "CC"]);
    await draw([q(AA, "AA", c()), q(BB, "BB", c()), q(CC, "CC", c())], [part(AA), part(BB), part(CC)]);
    expect(screen.getByTestId("group-combined-paragraph").querySelector("h3")?.textContent).toBe("Across Alpha Co, Beta Co and Gamma Co");
  });
});

describe("Part B: the automatic start (spec 10 tests 7, 10)", () => {
  it("both qualify, both summaries saved, no paragraph: the auto component is mounted, asks the server ONCE, shows the updating line, polls, refreshes once, and never asks again on a re-render or a refresh", async () => {
    const { rerender } = await draw([q(AA, "AA", null), q(BB, "BB", null)]);
    expect(screen.getByTestId("combined-summary-status")).toBeTruthy();
    await flush();
    expect(acts.ensure).toHaveBeenCalledTimes(1);
    expect(acts.ensure).toHaveBeenCalledWith(); // no argument: nothing from the client
    expect(screen.getByTestId("combined-summary-updating").textContent).toContain("Updating the combined summary…");
    expect(screen.queryByTestId("group-combined-paragraph")).toBeNull();
    expect(screen.getAllByTestId("group-summary-part")).toHaveLength(2); // Part A stays
    acts.state.mockResolvedValue({ ...idle, running: true });
    await advance(12_000);
    expect(nav.refresh).not.toHaveBeenCalled();
    acts.state.mockResolvedValue(idle);
    await advance(12_000);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("combined-summary-updating")).toBeNull();
    rerender(await card([q(AA, "AA", null), q(BB, "BB", null)]));
    await advance(60_000);
    expect(acts.ensure).toHaveBeenCalledTimes(1);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("an answer that is already final refreshes at once; a refusal, nothing or an error leave the page alone with no line", async () => {
    for (const [answer, refreshes] of [[{ kind: "ready" }, 1], [{ kind: "failed" }, 1], [{ kind: "refused", gate: "cooldown" }, 0], [{ kind: "nothing" }, 0], [{ kind: "unavailable" }, 0], [{ kind: "not_configured" }, 0]] as const) {
      cleanup();
      vi.setSystemTime(new Date(Date.now() + 3_600_000));
      nav.refresh.mockReset();
      acts.ensure.mockReset().mockResolvedValue(answer);
      await draw([q(AA, "AA", null), q(BB, "BB", null)]);
      await flush();
      expect(nav.refresh, JSON.stringify(answer)).toHaveBeenCalledTimes(refreshes);
      expect(screen.queryByTestId("combined-summary-updating")).toBeNull();
      expect(document.body.textContent).not.toMatch(/Updating the combined summary|could not be prepared/);
    }
  });

  it("a failing ask (the server action throws) is not an error on the page", async () => {
    acts.ensure.mockRejectedValue(new Error("down"));
    await draw([q(AA, "AA", null), q(BB, "BB", null)]);
    await flush();
    expect(document.body.textContent).not.toMatch(/down|Updating the combined summary/);
  });

  it("a run the server already saw open is polled, not started again", async () => {
    acts.state.mockResolvedValue({ ...idle, running: true });
    await draw([q(AA, "AA", null), q(BB, "BB", null)]);
    await flush();
    expect(acts.ensure).not.toHaveBeenCalled();
    expect(screen.getByTestId("combined-summary-updating")).toBeTruthy();
    acts.state.mockResolvedValue(idle);
    await advance(12_000);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("the poll stops after three minutes (no refresh, no line)", async () => {
    acts.state.mockResolvedValue({ ...idle, running: true });
    await draw([q(AA, "AA", null), q(BB, "BB", null)]);
    await flush();
    await advance(3 * 60_000 + 12_000);
    expect(screen.queryByTestId("combined-summary-updating")).toBeNull();
    expect(nav.refresh).not.toHaveBeenCalled();
    const calls = acts.state.mock.calls.length;
    await advance(60_000);
    expect(acts.state.mock.calls.length).toBe(calls);
  });

  it("test 10: a stored paragraph whose source is no longer the latest summary is hidden, and a new run starts", async () => {
    const old = copy({ sourceIds: [ID.AA, "99999999-9999-4999-8999-999999999999"] });
    await draw([q(AA, "AA", old), q(BB, "BB", old)]);
    expect(screen.queryByTestId("group-combined-paragraph")).toBeNull();
    expect(document.body.textContent).not.toContain("Both companies have open items.");
    await flush();
    expect(acts.ensure).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("group-summary-part")).toHaveLength(2);
  });
});

describe("Part B: nothing to say (spec 10 tests 8, 9): Part A only, no line, no call", () => {
  const partAOnly = async (combined: Promise<LaneResult<CombinedLaneRead>>[]) => {
    const { container } = await draw(combined);
    await advance(60_000);
    expect(document.body.textContent).not.toMatch(PART_B);
    expect(screen.queryByTestId("combined-summary-status")).toBeNull();
    expect(container.querySelectorAll("button").length).toBe(0);
    expect(acts.ensure).not.toHaveBeenCalled();
    expect(acts.regen).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("group-summary-part")).toHaveLength(2); // Part A is there
  };
  it("test 8: one company's policy is not `summary` (it does not qualify): nothing, the server's state is not even asked", async () => {
    await partAOnly([q(AA, "AA", null), notQ(BB)]);
    expect(acts.state).not.toHaveBeenCalled();
  });
  it("test 9: a viewer in one company (it does not qualify): nothing", async () => {
    await partAOnly([notQ(AA), q(BB, "BB", null)]);
    expect(acts.state).not.toHaveBeenCalled();
  });
  it("neither qualifies, or a read is unknown: nothing", async () => {
    await partAOnly([notQ(AA), notQ(BB)]);
    cleanup();
    await partAOnly([q(AA, "AA", null), down(BB)]);
  });
  it("the server says the person is not an owner of two companies: nothing, whatever the reads said", async () => {
    acts.state.mockResolvedValue({ ...idle, eligible: false });
    await partAOnly([q(AA, "AA", null), q(BB, "BB", null)]);
  });
  it("a card with no Part B input (Part A alone) asks nothing", async () => {
    await draw(undefined);
    expect(acts.state).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(PART_B);
  });
  it("a stored paragraph is not shown when only one company qualifies now", async () => {
    await draw([q(AA, "AA", copy()), notQ(BB)]);
    expect(screen.queryByTestId("group-combined-paragraph")).toBeNull();
  });
});

describe("Part B: the other states of the table in spec 6.8", () => {
  it("the last run failed: the muted line, no code, no start in a loop; Regenerate is still there", async () => {
    const failed = copy({ status: "failed", lines: [], notes: ["timeout"] });
    await draw([q(AA, "AA", failed), q(BB, "BB", failed)]);
    await flush();
    expect(screen.getByTestId("group-combined-failed").textContent).toBe("The combined summary could not be prepared.");
    expect(document.body.textContent).not.toMatch(/timeout|output_invalid|provider_error/);
    expect(screen.queryByTestId("group-combined-paragraph")).toBeNull();
    expect(screen.queryByTestId("combined-summary-status")).toBeNull();
    expect(acts.ensure).not.toHaveBeenCalled();
    expect(screen.getByTestId("combined-summary-regenerate")).toBeTruthy();
    expect(screen.getAllByTestId("group-summary-part")).toHaveLength(2);
  });

  it("the model is not set up: the admin hint (an owner is an admin), Part A, no menu, nothing started", async () => {
    acts.state.mockResolvedValue({ ...idle, configured: false, hint: "Ask your administrator to set ANTHROPIC_API_KEY." });
    await draw([q(AA, "AA", null), q(BB, "BB", null)]);
    await flush();
    expect(screen.getByTestId("group-combined-hint").textContent).toBe("Ask your administrator to set ANTHROPIC_API_KEY.");
    expect(screen.queryByTestId("combined-summary-regenerate")).toBeNull();
    expect(screen.queryByTestId("combined-summary-status")).toBeNull();
    expect(acts.ensure).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("group-summary-part")).toHaveLength(2);
  });

  it("the model is not set up and no hint comes with it: no line at all", async () => {
    acts.state.mockResolvedValue({ ...idle, configured: false, hint: null });
    await draw([q(AA, "AA", null), q(BB, "BB", null)]);
    expect(document.querySelector("[data-testid='group-combined-hint']")).toBeNull();
    expect(document.body.textContent).not.toMatch(PART_B);
  });
});

describe("Part B: Regenerate and the gates (spec 10 test 12)", () => {
  const open = async () => {
    await draw(good());
    fireEvent.click(screen.getByTestId("combined-summary-menu-button"));
    await flush();
  };
  it("the menu holds Regenerate, closed until opened (aria-expanded), enabled when nothing is known", async () => {
    await draw(good());
    const btn = screen.getByTestId("combined-summary-menu-button");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("combined-summary-menu").hasAttribute("hidden")).toBe(true);
    fireEvent.click(btn);
    await flush();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("combined-summary-regenerate").getAttribute("aria-disabled")).toBe("false");
  });

  it.each(["cap_reached", "rate_limited", "cooldown"] as const)("the database refuses (%s): 'Try again later', never an error; Regenerate is disabled and a second press asks nothing", async (gate) => {
    acts.regen.mockResolvedValue({ kind: "refused", gate });
    await open();
    fireEvent.click(screen.getByTestId("combined-summary-regenerate"));
    await flush();
    expect(acts.regen).toHaveBeenCalledTimes(1);
    expect(acts.regen).toHaveBeenCalledWith();
    const item = screen.getByTestId("combined-summary-regenerate");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("combined-summary-regenerate-reason").textContent).toBe("Try again later");
    expect(document.body.textContent).not.toMatch(new RegExp(`${gate}|error|failed`, "i"));
    fireEvent.click(item);
    await flush();
    expect(acts.regen).toHaveBeenCalledTimes(1);
  });

  it("a pause this process already knows of at render time: Regenerate is disabled before it is pressed", async () => {
    acts.state.mockResolvedValue({ ...idle, gate: "rate_limited" });
    await draw(good());
    expect(screen.getByTestId("combined-summary-regenerate").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("combined-summary-regenerate-reason").textContent).toBe("Try again later");
    fireEvent.click(screen.getByTestId("combined-summary-regenerate"));
    await flush();
    expect(acts.regen).not.toHaveBeenCalled();
  });

  it("a started run: the menu closes, 'Updating the combined summary…' shows, it polls and refreshes once; a run the page started itself keeps Regenerate waiting", async () => {
    await open();
    fireEvent.click(screen.getByTestId("combined-summary-regenerate"));
    await flush();
    expect(acts.regen).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("combined-summary-menu-status").textContent).toBe("Updating the combined summary…");
    acts.state.mockResolvedValue({ ...idle, running: true });
    await advance(12_000);
    expect(nav.refresh).not.toHaveBeenCalled();
    acts.state.mockResolvedValue(idle);
    await advance(12_000);
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("an answer of nothing or unavailable never shows a reason or an error code", async () => {
    acts.regen.mockResolvedValue({ kind: "nothing" });
    await open();
    fireEvent.click(screen.getByTestId("combined-summary-regenerate"));
    await flush();
    expect(screen.getByTestId("combined-summary-regenerate-reason").textContent).toBe("Try again later");
    cleanup();
    acts.regen.mockReset().mockResolvedValue({ kind: "unavailable" });
    await open();
    fireEvent.click(screen.getByTestId("combined-summary-regenerate"));
    await flush();
    expect(screen.getByTestId("combined-summary-menu-status").textContent).toBe("The combined summary could not be started. Try again in a minute.");
  });

  it("Escape closes the menu and returns focus to the trigger", async () => {
    await open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("combined-summary-menu-button").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(screen.getByTestId("combined-summary-menu-button"));
  });
});

describe("T-323 review: Part A does not wait for Part B", () => {
  it("the card is returned while a company's `combined` read never resolves: Part A is all there, Part B is not drawn (its boundaries are still pending)", async () => {
    const never = new Promise<LaneResult<CombinedLaneRead>>(() => undefined);
    const tree = await Promise.race([GroupCombinedSummary({ results: [part(AA), part(BB)], now: NOW, combined: [q(AA, "AA", null), never] }), new Promise<"waited">((r) => setTimeout(() => r("waited"), 1000))]);
    // (fake timers are on: advance them so the race's timer could fire if the card waited)
    expect(tree).not.toBe("waited");
    const pending = await resolveServer(tree as ReactNode, true); // every async boundary left out, as the page shows it before Part B is known
    render(pending);
    expect(screen.getByTestId("group-priorities")).toBeTruthy();
    expect(screen.getAllByTestId("group-summary-part")).toHaveLength(2);
    expect(screen.getByTestId("group-summary-across").textContent).toBe("Across Alpha Co and Beta Co");
    expect(document.body.textContent).not.toMatch(PART_B);
    expect(acts.state).not.toHaveBeenCalled();
    expect(acts.ensure).not.toHaveBeenCalled();
  });

  it("Part B sits in its own empty-fallback Suspense boundaries, above Part A in the DOM", async () => {
    const tree = (await GroupCombinedSummary({ results: [part(AA), part(BB)], now: NOW, combined: good() })) as ReactElement<{ children?: ReactNode }>;
    const kids = Children.toArray(tree.props.children) as ReactElement<{ fallback?: unknown; children?: ReactNode }>[];
    const boundaries: ReactElement<{ fallback?: unknown }>[] = [];
    const find = (n: ReactNode) => {
      if (Array.isArray(n)) return n.forEach(find);
      if (!isValidElement(n)) return;
      const e = n as ReactElement<{ fallback?: unknown; children?: ReactNode }>;
      if (typeof e.type === "symbol" && String(e.type).includes("suspense")) boundaries.push(e);
      Children.forEach(e.props.children, find);
    };
    kids.forEach(find);
    expect(boundaries.length).toBeGreaterThanOrEqual(2);
    for (const b of boundaries) expect(b.props.fallback).toBeNull();
    await draw(good());
    const para = screen.getByTestId("group-combined-paragraph");
    expect(para.compareDocumentPosition(screen.getByTestId("group-priorities")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("T-323 review: Regenerate recovers without a full reload", () => {
  const menu = (gate: boolean) => <CombinedSummaryMenu gate={gate} />;
  const item = () => screen.getByTestId("combined-summary-regenerate");
  const openMenu = async () => {
    fireEvent.click(screen.getByTestId("combined-summary-menu-button"));
    await flush();
  };

  it("refused once ('Try again later'), then a later open with no gate reported: enabled again", async () => {
    acts.regen.mockResolvedValue({ kind: "refused", gate: "cooldown" });
    render(menu(false));
    await openMenu();
    fireEvent.click(item());
    await flush();
    expect(item().getAttribute("aria-disabled")).toBe("true");
    // the pause is over: the state read on the next open says there is no gate now
    acts.state.mockResolvedValue(idle);
    fireEvent.click(screen.getByTestId("combined-summary-menu-button")); // close
    await openMenu();
    expect(item().getAttribute("aria-disabled")).toBe("false");
    expect(screen.queryByTestId("combined-summary-regenerate-reason")).toBeNull();
  });

  it("a gate reported on open disables it, and the same read later without it enables it again", async () => {
    render(menu(false));
    acts.state.mockResolvedValue({ ...idle, gate: "cap_reached" });
    await openMenu();
    expect(item().getAttribute("aria-disabled")).toBe("true");
    acts.state.mockResolvedValue(idle);
    fireEvent.click(screen.getByTestId("combined-summary-menu-button"));
    await openMenu();
    expect(item().getAttribute("aria-disabled")).toBe("false");
  });

  it("a new `gate` prop (after router.refresh()) is followed in both directions", async () => {
    const { rerender } = render(menu(true));
    expect(item().getAttribute("aria-disabled")).toBe("true");
    rerender(menu(false));
    expect(item().getAttribute("aria-disabled")).toBe("false");
    rerender(menu(true));
    expect(item().getAttribute("aria-disabled")).toBe("true");
  });

  it("a Regenerate that answers after the menu is gone starts no poll and refreshes nothing", async () => {
    let answer: (v: unknown) => void = () => undefined;
    acts.regen.mockReturnValue(new Promise((r) => (answer = r)));
    const { unmount } = render(menu(false));
    await openMenu();
    fireEvent.click(item());
    await flush();
    unmount();
    answer({ kind: "started" });
    await flush();
    acts.state.mockClear();
    await advance(60_000);
    expect(acts.state).not.toHaveBeenCalled();
    expect(nav.refresh).not.toHaveBeenCalled();
    // and a final answer after unmount does not refresh either
    cleanup();
    acts.regen.mockReturnValue(new Promise((r) => (answer = r)));
    const second = render(menu(false));
    await openMenu();
    fireEvent.click(item());
    await flush();
    second.unmount();
    answer({ kind: "ready" });
    await flush();
    expect(nav.refresh).not.toHaveBeenCalled();
  });
});
