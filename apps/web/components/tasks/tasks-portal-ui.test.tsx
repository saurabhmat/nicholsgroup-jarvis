// @vitest-environment jsdom
// T-380: the controls of the portal's own data on the Tasks page: the rank select and menu, the "Set priorities" editor, task priority on boards without a Priority column, "Mark completed" and "Reopen" with
// their dialogs, and the page as a whole (optimistic change, rollback, one company at a time in the group, no control for a person who may not change a company's boards). Synthetic ids and names only.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DASHBOARD, NOW, board, boards, item, snapshot, tasksBoard } from "../../tests/support/tasks-fixture";
import { TasksApp } from "./tasks-app";
import type { PortalActions } from "./board-view";
import TasksView from "./tasks-view";
import type { Member } from "@/lib/tasks-view-model";
import type { TasksDashboardView } from "@/lib/tasks-types";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => undefined;
});
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The ids the page held, in any order (R-M1): exactly these and no others. */
const sameIds = (ids: string[]) => expect.toSatisfy((got: unknown) => Array.isArray(got) && got.length === ids.length && ids.every((i) => got.includes(i)));
const ONE = "9000000001";
const TWO = "9000000002";
/** What the fake page "holds" (the boards Monday returned): the editor takes this list when it loads an order and sends it with Save. */
const HELD = [ONE, TWO];
const A: Member = { code: "AAA", name: "Company A" };
const B: Member = { code: "BBB", name: "Company B" };

// ---------------------------------------------------------------- the view with a fake set of writes
function portal(over: Partial<PortalActions> & { rank?: boolean; complete?: boolean; priority?: boolean; order?: string[] } = {}) {
  const { rank = true, complete = true, priority = true, order = [ONE], ...rest } = over;
  const p: PortalActions = {
    ranking: () => order,
    canRank: () => rank,
    canPrioritise: () => priority,
    canComplete: () => complete,
    held: () => HELD,
    setRanks: vi.fn(),
    setTaskPriority: vi.fn(),
    setCompleted: vi.fn(),
    ...rest,
  };
  return p;
}
const companies = [{ name: "Alpha Co", boards: [{ id: ONE, name: "Website Refresh", laneId: "AAA" }, { id: TWO, name: "Hiring Plan", laneId: "AAA" }] }];
function view(p: PortalActions | undefined, over: Partial<React.ComponentProps<typeof TasksView>> = {}) {
  return render(
    <TasksView
      boards={boards().map((b) => tasksBoard(b, "AAA", "Company A"))}
      companies={companies}
      members={[A]}
      ranks={{ [`AAA.${ONE}`]: 1 }}
      ranksMulti={false}
      taskPriorities={{}}
      actions={{ openItem: vi.fn(), ...(p ? { portal: p } : {}) }}
      onOpenBoard={() => undefined}
      now={NOW}
      {...over}
    />,
  );
}

describe("the rank select of a project row", () => {
  it("an owner picks a position for a project; the company's whole new order is sent", () => {
    const p = portal();
    view(p);
    const select = screen.getByLabelText("Priority for Website Refresh") as HTMLSelectElement;
    expect(select.value).toBe("0");
    fireEvent.change(screen.getByLabelText("Priority for Hiring Plan"), { target: { value: "0" } });
    expect(p.setRanks).toHaveBeenLastCalledWith("AAA", [TWO, ONE]);
    fireEvent.change(select, { target: { value: "" } });
    expect(p.setRanks).toHaveBeenLastCalledWith("AAA", []);
  });

  it("a person who may not rank sees the rank badge and no control at all (hidden, not disabled)", () => {
    for (const p of [portal({ rank: false, complete: false, priority: false }), undefined]) {
      cleanup();
      view(p);
      expect(screen.queryByLabelText(/^Priority for /)).toBeNull();
      expect(screen.queryByText("Set priorities")).toBeNull();
      expect(screen.queryByLabelText(/completed$/)).toBeNull();
      expect(screen.getAllByText("#1").length).toBeGreaterThan(0);
    }
  });
});

describe("the Set priorities editor", () => {
  const open = (p: PortalActions) => {
    view(p);
    fireEvent.click(screen.getByText("Set priorities"));
    return screen.getByRole("dialog");
  };

  it("adds a project from the other projects, moves it up, saves the order to the company's route", () => {
    const p = portal();
    const d = open(p);
    expect(within(d).getByText("Other projects · drag up or click to add")).toBeTruthy();
    expect((within(d).getByText("Save").closest("button") as HTMLButtonElement).disabled).toBe(true); // nothing changed
    fireEvent.click(within(d).getByText("Hiring Plan"));
    expect(within(d).getByText("Unsaved changes")).toBeTruthy();
    fireEvent.click(within(d).getAllByLabelText("Move up")[1] as HTMLElement);
    fireEvent.click(within(d).getByText("Save"));
    expect(p.setRanks).toHaveBeenCalledWith("AAA", [TWO, ONE], HELD);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves down, to the top, by the position select, removes and clears; Cancel saves nothing", () => {
    const p = portal({ order: [ONE, TWO] });
    const d = open(p);
    fireEvent.click(within(d).getAllByLabelText("Move down")[0] as HTMLElement);
    fireEvent.click(within(d).getAllByLabelText("Move to top")[1] as HTMLElement);
    fireEvent.change(within(d).getByLabelText("Position of Hiring Plan"), { target: { value: "1" } });
    fireEvent.click(within(d).getAllByLabelText("Remove from priorities")[0] as HTMLElement);
    fireEvent.click(within(d).getByText("Cancel"));
    expect(p.setRanks).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByText("Set priorities"));
    const again = screen.getByRole("dialog");
    fireEvent.click(within(again).getByText("Clear all"));
    fireEvent.click(within(again).getByText("Save"));
    expect(p.setRanks).toHaveBeenCalledWith("AAA", [], HELD);
  });

  it("is not offered to a person who may rank no company on this page", () => {
    view(portal({ rank: false }));
    expect(screen.queryByText("Set priorities")).toBeNull();
  });
});

describe("the editor, review fixes", () => {
  const open = (p: PortalActions, props: Partial<React.ComponentProps<typeof TasksView>> = {}) => {
    const r = view(p, props);
    fireEvent.click(screen.getByText("Set priorities"));
    return { ...r, dialog: screen.getByRole("dialog") };
  };

  it("C-M3: a board that leaves the page while the editor is open leaves the list, the positions and what Save sends", () => {
    const p = portal({ order: [ONE] });
    const { rerender, dialog } = open(p);
    fireEvent.click(within(dialog).getByText("Hiring Plan")); // the copy now holds both
    expect(within(dialog).getAllByLabelText(/^Position of /)).toHaveLength(2);
    rerender(
      <TasksView
        boards={boards().map((b) => tasksBoard(b, "AAA", "Company A"))}
        companies={[{ name: "Alpha Co", boards: [{ id: TWO, name: "Hiring Plan", laneId: "AAA" }] }]}
        members={[A]}
        ranks={{}}
        ranksMulti={false}
        taskPriorities={{}}
        actions={{ openItem: vi.fn(), portal: p }}
        onOpenBoard={() => undefined}
        now={NOW}
      />,
    );
    const d = screen.getByRole("dialog");
    expect(within(d).getAllByLabelText(/^Position of /)).toHaveLength(1);
    expect((within(d).getByLabelText("Position of Hiring Plan") as HTMLSelectElement).options).toHaveLength(1);
    fireEvent.click(within(d).getByText("Save"));
    expect(p.setRanks).toHaveBeenCalledWith("AAA", [TWO], HELD);
  });

  it("R-M1: Save sends the boards the page held when the order was loaded, not the ones it holds at Save (a board that became readable meanwhile keeps its saved rank)", () => {
    // At open the page holds only ONE (TWO could not be read from Monday that minute, so its saved rank is not in the ranking the editor loads).
    let now = [ONE];
    const p = portal({ order: [ONE], held: () => now });
    view(p);
    fireEvent.click(screen.getByText("Set priorities"));
    const d = screen.getByRole("dialog");
    now = [ONE, TWO]; // a later read returned TWO: the page holds it now, the editor's order was made without it
    fireEvent.click(within(d).getAllByLabelText("Remove from priorities")[0] as HTMLElement);
    fireEvent.click(within(d).getByText("Save"));
    expect(p.setRanks).toHaveBeenCalledTimes(1);
    expect(p.setRanks).toHaveBeenCalledWith("AAA", [], [ONE]);
  });

  describe("R-M2: the editor never changes company by itself", () => {
    const BA2 = "9100000001";
    const BB2 = "9100000002";
    const two = [
      { name: "Alpha Co", boards: [{ id: ONE, name: "Website Refresh", laneId: "AAA" }, { id: TWO, name: "Hiring Plan", laneId: "AAA" }] },
      { name: "Beta Co", boards: [{ id: BA2, name: "Beta One", laneId: "BBB" }, { id: BB2, name: "Beta Two", laneId: "BBB" }] },
    ];
    const orders: Record<string, string[]> = { AAA: [ONE], BBB: [BA2] };
    const mk = (rankable: string[]) => {
      const p = portal({ ranking: (l: string) => orders[l] ?? [], canRank: (l: string) => rankable.includes(l) });
      const el = (pp: PortalActions) => (
        <TasksView
          boards={boards().map((b) => tasksBoard(b, "AAA", "Company A"))}
          companies={two}
          members={[A, B]}
          ranks={{}}
          ranksMulti
          taskPriorities={{}}
          actions={{ openItem: vi.fn(), portal: pp }}
          onOpenBoard={() => undefined}
          now={NOW}
        />
      );
      return { p, el, ...render(el(p)) };
    };

    it("the company it was opened for stops being rankable: it stays on it, says so, Save is disabled and nothing is sent to the other company", () => {
      const m = mk(["AAA", "BBB"]);
      fireEvent.click(screen.getByText("Set priorities"));
      const group = within(screen.getByRole("dialog")).getByRole("group", { name: "Company" });
      fireEvent.click(within(group).getByText("Company B"));
      fireEvent.click(within(screen.getByRole("dialog")).getByText("Beta Two")); // an unsaved change for B
      const p2 = portal({ ranking: (l: string) => orders[l] ?? [], canRank: (l: string) => l === "AAA" });
      m.rerender(m.el(p2));
      const d = screen.getByRole("dialog");
      expect(within(d).getByText("Priorities for Company B cannot be changed right now.")).toBeTruthy();
      expect(within(d).queryByText("Website Refresh")).toBeNull(); // not company A's list
      const save = within(d).getByText("Save").closest("button") as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      fireEvent.click(save);
      expect(p2.setRanks).not.toHaveBeenCalled();
      expect(m.p.setRanks).not.toHaveBeenCalled();
    });

    it("the toggle still works: picking the company that is rankable loads its own order, and an order loaded for B is never posted to A", () => {
      const m = mk(["AAA", "BBB"]);
      fireEvent.click(screen.getByText("Set priorities"));
      fireEvent.click(within(within(screen.getByRole("dialog")).getByRole("group", { name: "Company" })).getByText("Company B"));
      fireEvent.click(within(screen.getByRole("dialog")).getByText("Beta Two"));
      const p2 = portal({ ranking: (l: string) => orders[l] ?? [], canRank: (l: string) => l === "AAA" });
      m.rerender(m.el(p2));
      expect(within(screen.getByRole("dialog")).getByText("Priorities for Company B cannot be changed right now.")).toBeTruthy();
      // the toggle is gone with one rankable company, so pick A by closing and opening again: a fresh open loads A's order
      fireEvent.click(within(screen.getByRole("dialog")).getByText("Cancel"));
      fireEvent.click(screen.getByText("Set priorities"));
      const d = screen.getByRole("dialog");
      expect(within(d).queryByText(/cannot be changed right now/)).toBeNull();
      expect(within(d).getByText("Website Refresh")).toBeTruthy();
      expect(within(d).queryByText("Beta Two")).toBeNull();
      fireEvent.click(within(d).getByText("Hiring Plan"));
      fireEvent.click(within(d).getByText("Save"));
      expect(p2.setRanks).toHaveBeenCalledTimes(1);
      expect(p2.setRanks).toHaveBeenCalledWith("AAA", [ONE, TWO], HELD);
    });

    it("with two rankable companies the toggle reloads that company's saved order each time", () => {
      mk(["AAA", "BBB"]);
      fireEvent.click(screen.getByText("Set priorities"));
      const d = screen.getByRole("dialog");
      const group = within(d).getByRole("group", { name: "Company" });
      fireEvent.click(within(group).getByText("Company B"));
      expect(within(d).getByText("Beta One")).toBeTruthy();
      fireEvent.click(within(group).getByText("Company A"));
      expect(within(d).getByText("Website Refresh")).toBeTruthy();
      expect(within(d).queryByText(/cannot be changed right now/)).toBeNull();
    });
  });

  it("drag by pointer: grab a grip, move past the other row, release: the row moved; pointercancel ends the drag without a change", () => {
    const p = portal({ order: [ONE, TWO] });
    const { dialog } = open(p);
    const grips = () => within(dialog).getAllByTitle("Drag to reorder");
    fireEvent.pointerDown(grips()[0] as HTMLElement);
    fireEvent(window, new MouseEvent("pointermove", { clientY: 10 })); // below every row's middle (jsdom rows have no height)
    fireEvent(window, new MouseEvent("pointerup"));
    fireEvent.click(within(dialog).getByText("Save"));
    expect(p.setRanks).toHaveBeenCalledWith("AAA", [TWO, ONE], HELD);

    cleanup();
    const q = portal({ order: [ONE, TWO] });
    const second = open(q);
    fireEvent.pointerDown(within(second.dialog).getAllByTitle("Drag to reorder")[0] as HTMLElement);
    fireEvent(window, new MouseEvent("pointermove", { clientY: 10 }));
    fireEvent(window, new Event("pointercancel"));
    fireEvent(window, new MouseEvent("pointerup")); // nothing is dragged any more
    expect((within(second.dialog).getByText("Save").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect(within(second.dialog).queryByText("Unsaved changes")).toBeNull();
  });

  it("a double click on Save sends one request", () => {
    const p = portal();
    const { dialog } = open(p);
    fireEvent.click(within(dialog).getByText("Hiring Plan"));
    const save = within(dialog).getByText("Save").closest("button") as HTMLButtonElement;
    fireEvent.click(save);
    fireEvent.click(save);
    expect(p.setRanks).toHaveBeenCalledTimes(1);
  });

  it("50 ranked projects are sent as 50, and a 51st cannot be added", () => {
    const ids = Array.from({ length: 51 }, (_, i) => String(9300000000 + i + 1));
    const many = ids.map((id) => board(id, `Project ${id}`, [item(String(Number(id) + 1), id, "T", { status: 0 })]));
    const p = portal({ order: ids.slice(0, 50) });
    const { dialog } = open(p, { boards: many.map((b) => tasksBoard(b, "AAA", "Company A")), companies: [{ name: "Alpha Co", boards: ids.map((id) => ({ id, name: `Project ${id}`, laneId: "AAA" })) }], ranks: {} });
    fireEvent.click(within(dialog).getByText(`Project ${ids[50] as string}`));
    expect(within(dialog).queryByText("Unsaved changes")).toBeNull(); // nothing was added
    fireEvent.click(within(dialog).getAllByLabelText("Move to top")[3] as HTMLElement);
    fireEvent.click(within(dialog).getByText("Save"));
    const sent = (p.setRanks as unknown as { mock: { calls: [string, string[]][] } }).mock.calls[0]?.[1] ?? [];
    expect(sent).toHaveLength(50);
    expect(sent).not.toContain(ids[50]);
  }, 60_000); // renders 51 boards in jsdom: slow on a loaded machine
});

describe("Mark completed", () => {
  it("asks first; the project's name is drawn as text; Cancel does nothing and Mark completed sends the company and the board", () => {
    const p = portal();
    const evil = board(ONE, "<b>Bold</b> plan", [item("5000000001", ONE, "Task", { status: 0 })]);
    const { container } = view(p, { boards: [tasksBoard(evil, "AAA", "Company A")], companies: [{ name: "Alpha Co", boards: [{ id: ONE, name: "<b>Bold</b> plan", laneId: "AAA" }] }] });
    fireEvent.click(screen.getByLabelText("Mark <b>Bold</b> plan completed"));
    const d = screen.getByRole("alertdialog");
    expect(d.textContent).toContain("Mark “<b>Bold</b> plan” as completed?");
    expect(d.querySelector("b")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    fireEvent.click(within(d).getByText("Cancel"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(p.setCompleted).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Mark <b>Bold</b> plan completed"));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Mark completed"));
    expect(p.setCompleted).toHaveBeenCalledWith("AAA", ONE, true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("C-L4: Escape closes the dialog from the confirm button, and focus goes back to the button that opened it", () => {
    const p = portal();
    view(p);
    const trigger = screen.getByLabelText("Mark Website Refresh completed");
    trigger.focus();
    fireEvent.click(trigger);
    const confirm = within(screen.getByRole("alertdialog")).getByText("Mark completed").closest("button") as HTMLElement;
    confirm.focus();
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(p.setCompleted).not.toHaveBeenCalled();
  });

  it("only the company the person owns gets the button", () => {
    view(portal({ complete: false }));
    expect(screen.queryByLabelText(/completed$/)).toBeNull();
  });
});

describe("task priority on a board without a Priority column", () => {
  const without = () => {
    const b = board(ONE, "Website Refresh", [item("5000000001", ONE, "Draft plan", { status: 0 })], { roles: { status: "status", priority: null, owner: "person", due: "date" }, columns: [{ id: "status", title: "Status", type: "status", labels: [{ index: 0, label: "Working on it", color: "#fdab3d" }] }] });
    return tasksBoard(b, "AAA", "Company A");
  };
  const props = { boards: [without()], companies: [{ name: "Alpha Co", boards: [{ id: ONE, name: "Website Refresh", laneId: "AAA" }] }] };

  it("an owner picks one of the four words; the board and the item are sent", () => {
    const p = portal();
    view(p, props);
    fireEvent.click(screen.getByText("Expand all"));
    const select = screen.getByLabelText("Task priority") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["", "Critical", "High", "Medium", "Low"]);
    fireEvent.change(select, { target: { value: "High" } });
    expect(p.setTaskPriority).toHaveBeenCalledWith(expect.objectContaining({ id: ONE, laneId: "AAA" }), expect.objectContaining({ id: "5000000001" }), "High");
    fireEvent.change(select, { target: { value: "" } });
    expect(p.setTaskPriority).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), null);
  });

  it("a person who may not change this company sees the priority as a label, with no select", () => {
    view(portal({ priority: false }), { ...props, taskPriorities: { "AAA.5000000001": "Critical" } });
    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.queryByLabelText("Task priority")).toBeNull();
    expect(screen.getAllByText("Critical").length).toBeGreaterThan(0);
  });

  it("a board WITH a Priority column keeps its own cell: no portal select", () => {
    const p = portal();
    view(p);
    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.queryByLabelText("Task priority")).toBeNull();
  });
});

// ---------------------------------------------------------------- the page
const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const dashFor = (names: [string, string][]): TasksDashboardView => ({ ...DASHBOARD, sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: names.map(([id, name]) => ({ id, name })) }] }] });
const BA = "9100000001";
const BB = "9100000002";
const answers = (rights: { AAA: boolean; BBB: boolean }, state: { ranks?: Record<string, Record<string, number>>; completed?: Record<string, Record<string, { completedAt: string }>> } = {}) => ({
  AAA: snapshot("AAA", { ranks: state.ranks?.AAA ?? { [ONE]: 1 }, completed: state.completed?.AAA ?? {}, canRank: rights.AAA, canComplete: rights.AAA, taskPrioritiesSavable: rights.AAA }),
  BBB: snapshot("BBB", {
    dashboards: [dashFor([[BA, "Beta One"], [BB, "Beta Two"]])],
    boards: [board(BA, "Beta One", [item("6000000001", BA, "B task", { status: 0 })], { company: "Beta Co" }), board(BB, "Beta Two", [item("6000000002", BB, "B task two", { status: 0 })], { company: "Beta Co" })],
    ranks: state.ranks?.BBB ?? {},
    ranksAreDefault: false,
    completed: state.completed?.BBB ?? {},
    canRank: rights.BBB,
    canComplete: rights.BBB,
    taskPrioritiesSavable: rights.BBB,
  }),
});
/** A fake server: GETs are answered from `data()`, POSTs are recorded and answered by `post`. */
function server(data: () => Record<string, unknown>, post: (url: string, body: unknown) => Promise<Response> = () => reply({ ok: true })) {
  const posts: { url: string; body: unknown }[] = [];
  const f = vi.fn((url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") {
      const body = JSON.parse(init.body ?? "null") as unknown;
      posts.push({ url: String(url), body });
      return post(String(url), body);
    }
    const code = /lanes\/([A-Z]+)\//.exec(String(url))?.[1] ?? "";
    return reply(data()[code] ?? {}, data()[code] ? 200 : 404);
  });
  vi.stubGlobal("fetch", f);
  return { posts, f };
}

describe("the page: optimistic change, rollback, one company at a time", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(NOW);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    window.history.replaceState(null, "", "/group/projects");
  });

  it("an owner's new ranking shows at once in the table and the sidebar, and is posted to that company's own route", async () => {
    const s = server(() => answers({ AAA: true, BBB: false }));
    render(<TasksApp members={[A]} groupName={null} />);
    await flush(10);
    fireEvent.change(screen.getByLabelText("Priority for Hiring Plan"), { target: { value: "0" } });
    expect((screen.getByLabelText("Priority for Hiring Plan") as HTMLSelectElement).value).toBe("0");
    expect((screen.getByLabelText("Priority for Website Refresh") as HTMLSelectElement).value).toBe("1");
    await flush(10);
    expect(s.posts).toEqual([{ url: "/api/lanes/AAA/tasks/portal", body: { action: "set_ranks", dashboard: "main", order: [TWO, ONE], known: sameIds([ONE, TWO]) } }]);
  });

  it("a refusal puts the old ranking back and shows one fixed line", async () => {
    server(() => answers({ AAA: true, BBB: false }), () => reply({ error: "not_saved" }, 502));
    render(<TasksApp members={[A]} groupName={null} />);
    await flush(10);
    fireEvent.change(screen.getByLabelText("Priority for Hiring Plan"), { target: { value: "0" } });
    await flush(10);
    expect((screen.getByLabelText("Priority for Hiring Plan") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Priority for Website Refresh") as HTMLSelectElement).value).toBe("0");
    expect(screen.getByRole("alert").textContent).toContain("Couldn't save project priorities: try again");
    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("completing a project moves it to the Completed list at once and takes it off the ranking; Reopen on its board brings it back", async () => {
    const s = server(() => answers({ AAA: true, BBB: false }));
    render(<TasksApp members={[A]} groupName={null} />);
    await flush(10);
    fireEvent.click(screen.getByLabelText("Mark Website Refresh completed"));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Mark completed"));
    const nav = screen.getByRole("navigation", { name: "Dashboards" });
    expect(within(nav).getByText("Completed")).toBeTruthy();
    expect(screen.queryByLabelText("Priority for Website Refresh")).toBeNull();
    expect(within(nav).queryByText("Priorities")).toBeNull();
    await flush(10);
    expect(s.posts[0]?.body).toEqual({ action: "set_project_completed", dashboard: "main", boardId: ONE, completed: true });
  });

  it("a completed board shows its banner; the owner can Reopen it, a person who may not sees the banner without the button", async () => {
    window.history.replaceState(null, "", `/group/projects?board=AAA.${ONE}`);
    const done = { completed: { AAA: { [ONE]: { completedAt: "2026-12-05T10:00:00.000Z" } } } };
    const s = server(() => answers({ AAA: true, BBB: false }, done));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByText("Completed", { selector: "strong" })).toBeTruthy();
    fireEvent.click(screen.getByText("Reopen"));
    expect(screen.queryByText("Completed", { selector: "strong" })).toBeNull();
    await flush(10);
    expect(s.posts[0]?.body).toEqual({ action: "set_project_completed", dashboard: "main", boardId: ONE, completed: false });
    cleanup();
    server(() => answers({ AAA: false, BBB: false }, done));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByText("Completed", { selector: "strong" })).toBeTruthy();
    expect(screen.queryByText("Reopen")).toBeNull();
  });

  it("the board's header has the rank menu for an owner and only the badge for anyone else", async () => {
    window.history.replaceState(null, "", `/group/projects?board=AAA.${ONE}`);
    const s = server(() => answers({ AAA: true, BBB: false }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    fireEvent.click(screen.getByTitle("Change project priority"));
    const menu = screen.getByRole("dialog");
    expect(within(menu).getByText("Priority for")).toBeTruthy();
    fireEvent.click(within(menu).getByText("Remove from priorities"));
    await flush(10);
    expect(s.posts[0]?.body).toEqual({ action: "set_ranks", dashboard: "main", order: [], known: sameIds([ONE, TWO]) });
    cleanup();
    server(() => answers({ AAA: false, BBB: false }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.queryByTitle("Change project priority")).toBeNull();
    expect(screen.getAllByText("#1").length).toBeGreaterThan(0);
  });

  it("in the group the editor ranks one company at a time: a toggle, and each save goes to that company's own route with only its boards", async () => {
    const s = server(() => answers({ AAA: true, BBB: true }));
    render(<TasksApp members={[A, B]} groupName="Test Group" />);
    await flush(10);
    fireEvent.click(screen.getByText("Set priorities"));
    const d = screen.getByRole("dialog");
    const group = within(d).getByRole("group", { name: "Company" });
    expect(within(group).getByText("Company A")).toBeTruthy();
    // company A first: its projects only
    expect(within(d).queryByText("Beta One")).toBeNull();
    fireEvent.click(within(d).getByText("Hiring Plan"));
    // switching to B shows B's projects and drops what was edited for A (one company at a time)
    fireEvent.click(within(group).getByText("Company B"));
    expect(within(d).queryByText("Hiring Plan")).toBeNull();
    fireEvent.click(within(d).getByText("Beta Two"));
    fireEvent.click(within(d).getByText("Beta One"));
    fireEvent.click(within(d).getByText("Save"));
    await flush(10);
    expect(s.posts).toEqual([{ url: "/api/lanes/BBB/tasks/portal", body: { action: "set_ranks", dashboard: "main", order: [BB, BA], known: sameIds([BA, BB]) } }]);
  });

  it("in the group a person who owns only one company gets the editor for that company alone (no toggle) and no control for the other", async () => {
    server(() => answers({ AAA: true, BBB: false }));
    render(<TasksApp members={[A, B]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByLabelText("Priority for Website Refresh")).toBeTruthy();
    expect(screen.queryByLabelText("Priority for Beta One")).toBeNull();
    fireEvent.click(screen.getByText("Set priorities"));
    const d = screen.getByRole("dialog");
    expect(within(d).queryByRole("group", { name: "Company" })).toBeNull();
    expect(within(d).queryByText("Beta One")).toBeNull();
    expect(screen.queryByLabelText("Mark Beta One completed")).toBeNull();
    expect(screen.getByLabelText("Mark Website Refresh completed")).toBeTruthy();
  });

  it("S-M2: when the portal tables could not be read the answer offers no control and says so", async () => {
    const a = answers({ AAA: false, BBB: false });
    server(() => ({ AAA: { ...a.AAA, errors: ["Project priorities could not be read"] }, BBB: a.BBB }));
    render(<TasksApp members={[A]} groupName="Test Group" />);
    await flush(10);
    expect(screen.getByRole("status").textContent).toContain("Project priorities could not be read");
    expect(screen.queryByText("Set priorities")).toBeNull();
    expect(screen.queryByLabelText(/^Priority for /)).toBeNull();
    expect(screen.queryByLabelText(/completed$/)).toBeNull();
  });

  it("C-M2: a session that ended and a connection that needs a new token are not reported as 'only an owner'", async () => {
    server(() => answers({ AAA: true, BBB: false }), () => reply({ error: "x" }, 401));
    render(<TasksApp members={[A]} groupName={null} />);
    await flush(10);
    fireEvent.change(screen.getByLabelText("Priority for Hiring Plan"), { target: { value: "0" } });
    await flush(10);
    expect(screen.getByRole("alert").textContent).toContain("Your session ended. Sign in again.");
    cleanup();
    server(() => answers({ AAA: true, BBB: false }), () => reply({ error: "reconnect_required" }, 503));
    render(<TasksApp members={[A]} groupName={null} />);
    await flush(10);
    fireEvent.change(screen.getByLabelText("Priority for Hiring Plan"), { target: { value: "0" } });
    await flush(10);
    expect(screen.getByRole("alert").textContent).toContain("Monday needs a new token: an owner replaces it in Settings.");
  });

  it("a person who owns no company sees the ranks and no control", async () => {
    server(() => answers({ AAA: false, BBB: false }));
    render(<TasksApp members={[A, B]} groupName="Test Group" />);
    await flush(10);
    expect(screen.queryByText("Set priorities")).toBeNull();
    expect(screen.queryByLabelText(/^Priority for /)).toBeNull();
    expect(screen.queryByLabelText(/completed$/)).toBeNull();
    expect(screen.getAllByText("#1").length).toBeGreaterThan(0);
  });
});
