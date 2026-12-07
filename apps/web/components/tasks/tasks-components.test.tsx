// @vitest-environment jsdom
// T-379: the ported Tasks components over a synthetic snapshot: filters, stat cards, expand all, board view, the drawer, links and colours from Monday text, initials avatars, the page's polling, the idle pause and the budget lines.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDGET, NOW, board, boards, item, snapshot, tasksBoard } from "../../tests/support/tasks-fixture";
import { TasksApp } from "./tasks-app";
import BoardView from "./board-view";
import CellEditor from "./cell-editor";
import ItemDrawer from "./item-drawer";
import TasksView from "./tasks-view";
import type { Member } from "@/lib/tasks-view-model";

beforeAll(() => {
  class RO {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal("ResizeObserver", RO);
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
});

const A: Member = { code: "AAA", name: "Company A" };
const actions = { openItem: vi.fn() };
const tb = () => boards().map((b) => tasksBoard(b, "AAA", "Company A"));
const companies = [{ name: "Alpha Co", boards: [{ id: "9000000001", name: "Website Refresh", laneId: "AAA" }, { id: "9000000002", name: "Hiring Plan", laneId: "AAA" }] }];
function view(over: Partial<React.ComponentProps<typeof TasksView>> = {}) {
  return render(<TasksView boards={tb()} companies={companies} members={[A]} ranks={{ "AAA.9000000001": 1 }} ranksMulti={false} taskPriorities={{}} actions={actions} onOpenBoard={() => undefined} now={NOW} {...over} />);
}
const card = (label: string) => screen.getByText(label, { selector: "p" }).closest("button") as HTMLElement;

describe("stat cards and filters", () => {
  it("count overdue, due in 7 days and Critical/High from the data (done tasks are not open)", () => {
    view();
    expect(within(card("Overdue")).getByText("1")).toBeTruthy(); // Draft plan, due Dec 1, working
    expect(within(card("Due in 7 days")).getByText("1")).toBeTruthy(); // Review copy, Dec 10
    expect(within(card("Critical / High")).getByText("2")).toBeTruthy(); // Draft plan (Critical), Interview round (High); the done High task does not count
  });

  it("done means the company's own done labels", () => {
    const b = tb().map((x) => ({ ...x, doneLabels: ["Working on it", "Stuck", "Done"] }));
    view({ boards: b });
    expect(within(card("Overdue")).getByText("0")).toBeTruthy();
  });

  it("clicking a card applies its filter, opens the projects and a second click clears it", () => {
    view();
    fireEvent.click(card("Overdue"));
    expect(screen.getByText("Filter on · click to reset")).toBeTruthy();
    expect(screen.getByText("Draft plan")).toBeTruthy(); // the task title, number prefix hidden
    fireEvent.click(card("Overdue"));
    expect(screen.queryByText("Filter on · click to reset")).toBeNull();
  });

  it("Expand all opens every project and Collapse all closes them", () => {
    view();
    expect(screen.queryByText("Ship it")).toBeNull();
    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.getByText("Ship it")).toBeTruthy();
    expect(screen.getByText("Interview round")).toBeTruthy();
    fireEvent.click(screen.getByText("Collapse all"));
    expect(screen.queryByText("Ship it")).toBeNull();
  });

  it("Hide done leaves out done tasks; Clear all resets", () => {
    view();
    fireEvent.click(screen.getByText("Expand all"));
    fireEvent.click(screen.getByRole("switch", { name: /hide done/i }));
    expect(screen.queryByText("Ship it")).toBeNull();
    expect(screen.getByText("Review copy")).toBeTruthy();
    fireEvent.click(screen.getByText("Clear all"));
    expect(screen.getByText("Ship it")).toBeTruthy();
  });

  it("a filter menu lists the choices and filters (Status: Stuck)", () => {
    view();
    fireEvent.click(screen.getByRole("button", { name: /^Status$/ }));
    fireEvent.click(screen.getByText("Stuck"));
    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.getByText("Interview round")).toBeTruthy();
    expect(screen.queryByText("Review copy")).toBeNull();
  });

  it("ranked projects first, with the rank badge; with ranks of two companies the badge carries the code", () => {
    const { container, rerender } = view();
    const names = [...container.querySelectorAll("tbody tr td:first-child span.truncate")].map((e) => e.textContent);
    expect(names.slice(0, 2)).toEqual(["Website Refresh", "Hiring Plan"]);
    expect(screen.getAllByText("#1").length).toBeGreaterThan(0);
    rerender(<TasksView boards={tb()} companies={companies} members={[A]} ranks={{ "AAA.9000000001": 1 }} ranksMulti taskPriorities={{}} actions={actions} onOpenBoard={() => undefined} now={NOW} />);
    expect(screen.getByTitle("Priority project #1 (AAA)")).toBeTruthy();
  });

  it("is read-only: no archive, rank select, task-priority select or Mark completed control", () => {
    view();
    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^archive/i })).toBeNull();
    expect(screen.queryByTitle(/mark project completed/i)).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("Show archived lists the archived tasks of an open project", () => {
    view();
    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.queryByText("Old role")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: /show archived \(1\)/i }));
    expect(screen.getByText("Old role")).toBeTruthy();
  });

  it("a dashboard without due dates hides the date column, filter and cards", () => {
    const b = tb().map((x) => ({ ...x, roles: { ...x.roles, due: null } }));
    view({ boards: b });
    expect(screen.queryByText("Overdue")).toBeNull();
    expect(screen.queryByText("Due in 7 days")).toBeNull();
    expect(screen.getByText("Critical / High")).toBeTruthy();
  });
});

describe("board view", () => {
  it("shows groups with items, filters by search, collapses a group, and opens an item", () => {
    const b = tb()[0] as ReturnType<typeof tb>[number];
    render(<BoardView board={b} actions={actions} />);
    expect(screen.getByText("Active work")).toBeTruthy();
    expect(screen.getByText("1 · Draft plan")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search this board"), { target: { value: "ship" } });
    expect(screen.queryByText("1 · Draft plan")).toBeNull();
    expect(screen.getByText("Ship it")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Open Ship it"));
    expect(actions.openItem).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Active work"));
    expect(screen.queryByText("Ship it")).toBeNull();
    expect(screen.queryByPlaceholderText(/add item/i)).toBeNull();
  });
});

describe("cells: Monday text is data", () => {
  const col = (type: string, extra = {}) => ({ id: "c", title: "C", type, ...extra });
  it("HTML in a cell is drawn as text", () => {
    const { container } = render(<CellEditor col={col("text")} cell={{ text: '<img src=x onerror="alert(1)"><b>bold</b>', value: null }} users={[]} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<b>bold</b>");
  });
  it("links: a safe address is a link with rel and target; javascript: and data: are text only", () => {
    const { container, rerender } = render(<CellEditor col={col("link")} cell={{ text: "x", value: { url: "https://example.test/a", text: "Docs" } }} users={[]} />);
    const a = container.querySelector("a");
    expect(a?.getAttribute("href")).toBe("https://example.test/a");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a?.getAttribute("target")).toBe("_blank");
    for (const url of ["javascript:alert(1)", "data:text/html,x", "vbscript:x"]) {
      rerender(<CellEditor col={col("link")} cell={{ text: "x", value: { url, text: "Click" } }} users={[]} />);
      expect(container.querySelector("a")).toBeNull();
      expect(container.textContent).toContain("Click");
    }
    rerender(<CellEditor col={col("link")} cell={{ text: "x", value: { url: "mailto:a@example.test", text: "Mail" } }} users={[]} />);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("mailto:a@example.test");
  });
  it("colours: a status colour is used only as #rrggbb", () => {
    const labels = [{ index: 0, label: "Odd", color: "red; background:url(javascript:1)" }, { index: 1, label: "Fine", color: "#112233" }];
    const { container, rerender } = render(<CellEditor col={col("status", { labels })} cell={{ text: "Odd", value: { index: 0 } }} users={[]} />);
    expect((container.querySelector("span span") as HTMLElement).style.backgroundColor).toBe("rgb(196, 196, 196)");
    rerender(<CellEditor col={col("status", { labels })} cell={{ text: "Fine", value: { index: 1 } }} users={[]} />);
    expect((container.querySelector("span span") as HTMLElement).style.backgroundColor).toBe("rgb(17, 34, 51)");
  });
  it("people: initials avatars, never an image", () => {
    const { container } = render(<CellEditor col={col("people")} cell={{ text: "Test User One", value: { personsAndTeams: [{ id: 1, kind: "person" }] } }} users={[{ id: "1", name: "Test User One" }]} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("TU")).toBeTruthy();
  });
});

describe("item drawer", () => {
  it("shows the item, its columns and the comments as plain text through the company's own route; no composer", async () => {
    const f = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ updates: [{ id: "1", text: "<script>alert(1)</script> Done soon", createdAt: "2026-12-07T10:00:00Z", creator: { id: "1", name: "Test User One" } }] }), { status: 200 })));
    vi.stubGlobal("fetch", f);
    const b = tb()[0] as ReturnType<typeof tb>[number];
    const it0 = b.items[0] as NonNullable<(typeof b.items)[0]>;
    const onClose = vi.fn();
    const { baseElement } = render(<ItemDrawer item={it0} board={b} parent={null} onClose={onClose} />);
    expect(await screen.findByText(/Done soon/)).toBeTruthy();
    expect(baseElement.querySelector("script")).toBeNull();
    expect(screen.getByText("Updates")).toBeTruthy();
    expect(String((f.mock.calls as unknown[][])[0]?.[0])).toBe("/api/lanes/AAA/tasks/updates?item=5000000001");
    expect(screen.queryByPlaceholderText(/write an update/i)).toBeNull();
    expect(screen.queryByTitle(/post update/i)).toBeNull();
    const open = screen.getByText(/Open in Monday/).closest("a");
    expect(open?.getAttribute("href")).toBe("https://example-co.monday.com/boards/9000000001/pulses/5000000001");
    expect(open?.getAttribute("rel")).toBe("noopener noreferrer");
  });
  it("no Open in Monday link when the board address is not a monday.com host", () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ updates: [] })))));
    const b = { ...(tb()[0] as ReturnType<typeof tb>[number]), url: "https://evil.test/boards/9000000001" };
    render(<ItemDrawer item={b.items[0] as never} board={b} parent={null} onClose={() => undefined} />);
    expect(screen.queryByText(/Open in Monday/)).toBeNull();
  });
});

// ---------------------------------------------------------------- the page: feed, polling, idle pause, budget lines
type Reply = { status?: number; body: unknown };
function server(replies: () => Record<string, Reply>) {
  const calls: string[] = [];
  const f = vi.fn((url: string) => {
    calls.push(String(url));
    const code = /lanes\/([A-Z]+)\//.exec(String(url))?.[1] ?? "";
    const r = replies()[code] ?? { status: 404, body: {} };
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200 }));
  });
  vi.stubGlobal("fetch", f);
  return { calls, f };
}
const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const setVisibility = (v: "visible" | "hidden") => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });

describe("the page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    setVisibility("visible");
    window.history.replaceState(null, "", "/group/projects");
  });
  afterEach(() => setVisibility("visible"));

  it("group: asks each member's own route, shows both companies' boards with chips, skips a company without Monday silently", async () => {
    const s = server(() => ({ AAA: { body: snapshot("AAA") }, BBB: { body: snapshot("BBB", { boards: [board("9000000011", "Other board", [item("5000000011", "9000000011", "Beta task", { status: 0, priority: 0 })], { company: "Beta Co" })] }) }, CCC: { body: { state: "not_connected" } } }));
    render(<TasksApp members={[A, { code: "BBB", name: "Company B" }, { code: "CCC", name: "Company C" }]} groupName="Test Group" />);
    await flush(10);
    expect(s.calls.filter((c) => c.includes("/AAA/")).length).toBeGreaterThan(0);
    expect(s.calls.some((c) => c.includes("/BBB/tasks/snapshot"))).toBe(true);
    expect(s.calls.some((c) => c.includes("/CCC/tasks/snapshot"))).toBe(true);
    expect(screen.getAllByText("Website Refresh").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Other board").length).toBeGreaterThan(0);
    expect(screen.getAllByText("BBB").length).toBeGreaterThan(0); // the company chip
    expect(screen.queryByText(/Company C/)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Test Group")).toBeTruthy(); // breadcrumb
  });

  it("group: with no connected company, the one line of spec 12", async () => {
    server(() => ({ AAA: { body: { state: "not_connected" } } }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByText("No Monday boards are connected in Test Group.")).toBeTruthy();
  });

  it("one company failing makes one amber line naming it; the other still shows", async () => {
    server(() => ({ AAA: { body: snapshot("AAA") }, BBB: { status: 500, body: {} } }));
    render(<TasksApp members={[A, { code: "BBB", name: "Company B" }]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getAllByText("Website Refresh").length).toBeGreaterThan(0);
    expect(screen.getByRole("status").textContent).toContain("Company B: The boards could not be loaded");
  });

  it("polls every refresh_seconds of the answer (not 30 s), only while visible, and again on focus", async () => {
    const s = server(() => ({ AAA: { body: snapshot("AAA", { budget: { ...BUDGET, refreshSeconds: 120 } }) } }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    const first = s.calls.length;
    await flush(60_000);
    expect(s.calls.length).toBe(first); // 30 s and 60 s: nothing
    await flush(61_000);
    expect(s.calls.length).toBe(first + 1);
    // hidden: the timer fires but nothing is read
    setVisibility("hidden");
    await flush(130_000);
    expect(s.calls.length).toBe(first + 1);
    // visible again: one read at once
    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flush(10);
    expect(s.calls.length).toBe(first + 2);
    // focus within 30 s: nothing; after 30 s: one
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush(10);
    expect(s.calls.length).toBe(first + 2);
    await flush(31_000);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush(10);
    expect(s.calls.length).toBe(first + 3);
  });

  it("pauses after idle_pause_minutes, says so, and the first touch reads again", async () => {
    const s = server(() => ({ AAA: { body: snapshot("AAA", { budget: { ...BUDGET, refreshSeconds: 60, idlePauseMinutes: 5 } }) } }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    const first = s.calls.length;
    for (let i = 0; i < 7; i++) await flush(60_000);
    expect(screen.getAllByText("Paused. Click anywhere to refresh.").length).toBeGreaterThan(0);
    const during = s.calls.length;
    for (let i = 0; i < 10; i++) await flush(60_000);
    expect(s.calls.length).toBe(during); // paused: no reads
    expect(during).toBeGreaterThanOrEqual(first);
    await act(async () => {
      window.dispatchEvent(new Event("pointerdown"));
    });
    await flush(10);
    expect(s.calls.length).toBe(during + 1);
    expect(screen.queryByText("Paused. Click anywhere to refresh.")).toBeNull();
  });

  it("at 100% of the budget: no automatic reads, the line and the last snapshot; Refresh still asks", async () => {
    const s = server(() => ({ AAA: { body: snapshot("AAA", { budget: { ...BUDGET, notice: "exhausted" } }) } }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    const first = s.calls.length;
    expect(screen.getByRole("status").textContent).toContain("Today's Monday allowance for the portal is used. It resets at midnight UTC.");
    await flush(30 * 60_000);
    expect(s.calls.length).toBe(first);
    fireEvent.click(screen.getByRole("button", { name: /^refresh$/i }));
    await flush(10);
    expect(s.calls.length).toBe(first + 1);
    expect(s.calls.at(-1)).toContain("refresh=1");
  });

  it("at 80% the page says it refreshes less often; Monday's own daily limit has its own line", async () => {
    server(() => ({ AAA: { body: snapshot("AAA", { budget: { ...BUDGET, notice: "reduced", refreshSeconds: 300 } }) } }));
    const { unmount } = render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByRole("status").textContent).toContain("Refreshing less often today (Monday's daily allowance)");
    unmount();
    server(() => ({ AAA: { body: snapshot("AAA", { budget: { ...BUDGET, notice: "daily_limit" } }) } }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByRole("status").textContent).toContain("Monday's daily limit for this account is reached. It resets at midnight UTC.");
  });

  it("the address is kept with replaceState; selecting a board puts CODE.boardId in the group address; a foreign code in the address is ignored", async () => {
    server(() => ({ AAA: { body: snapshot("AAA") } }));
    window.history.replaceState(null, "", "/group/projects?board=ZZZ.9000000001&dashboard=main");
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Main Dashboard");
    fireEvent.click(screen.getByLabelText("Open board Website Refresh"));
    expect(window.location.pathname).toBe("/group/projects");
    expect(window.location.search).toBe("?dashboard=main&board=AAA.9000000001");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Website Refresh");
    const link = screen.getByText(/Open in Monday/).closest("a");
    expect(link?.getAttribute("href")).toBe("https://example-co.monday.com/boards/9000000001");
  });

  it("company page: the same components for one company; show_on_company_page false is the one line with the link to the group page", async () => {
    server(() => ({ AAA: { body: snapshot("AAA", { showOnCompanyPage: false }) } }));
    window.history.replaceState(null, "", "/AAA/projects");
    render(<TasksApp members={[A]} groupName={null} groupLink="Test Group" />);
    await flush(10);
    expect(screen.getByText(/The Monday boards of Company A are shown on the/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Test Group" }).getAttribute("href")).toBe("/group/projects");
  });
});
