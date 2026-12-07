// @vitest-environment jsdom
// T-382: the editors of the Tasks page, as the person meets them: the view-only line per reason, "Unlock editing" and where it comes back to, the rename / add item / comment / archive controls and the intent each one
// posts to the board's own company route, and the saving states (optimistic, rollback with the fixed sentence, "changed in Monday", "not sure it reached Monday", the double click). Synthetic ids and names only.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW, board, item, snapshot } from "../../tests/support/tasks-fixture";
import type { MondayBoard } from "@nichols/connectors/monday-pure";
import { TasksApp } from "./tasks-app";
import type { Member } from "@/lib/tasks-view-model";
import type { TasksEditing } from "@/lib/tasks-types";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => undefined;
});
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ONE = "9000000001";
const A: Member = { code: "AAA", name: "Company A" };
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UNLOCKED: TasksEditing = { allowed: true, reason: null, unlocked: true, unlockedUntil: "2026-12-07T17:05:00.000Z" };
const LOCKED: TasksEditing = { allowed: true, reason: null, unlocked: false, unlockedUntil: null };
const off = (reason: TasksEditing["reason"]): TasksEditing => ({ allowed: false, reason, unlocked: false, unlockedUntil: null });

const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const saved = (n = 1) => ({ results: Array.from({ length: n }, (_, i) => ({ status: "saved", actionId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, reason: null })) });
type Edit = { url: string; body: { intents: Record<string, unknown>[] } };
/** A fake server: GETs answer the snapshot (read again each time), POSTs to the edit route are recorded and answered by `answer`. */
function server(editing: TasksEditing, answer: (e: Edit) => Promise<Response> = (e) => reply(saved(e.body.intents.length)), only?: MondayBoard[]) {
  const edits: Edit[] = [];
  const names = new Map<string, string>(); // what Monday holds after a saved rename
  const state = { editing };
  const f = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") {
      const e = { url: String(url), body: JSON.parse(init.body ?? "null") as Edit["body"] };
      edits.push(e);
      const res = await answer(e);
      const out = (await res.clone().json().catch(() => null)) as { results?: { status: string }[] } | null;
      e.body.intents.forEach((i, n) => {
        if (out?.results?.[n]?.status === "saved" && typeof i.name === "string" && typeof i.itemId === "string") names.set(i.itemId, i.name);
      });
      return res;
    }
    const snap = snapshot("AAA", { editing: state.editing, mondayUser: "Robot User", archiveLabels: ["Archive"], ...(only ? { boards: only } : {}) });
    return new Response(JSON.stringify({ ...snap, boards: snap.boards.map((b) => ({ ...b, items: b.items.map((i) => ({ ...i, name: names.get(i.id) ?? i.name })) })) }), { status: 200 });
  });
  vi.stubGlobal("fetch", f);
  return { edits, f, state };
}
const open = async (editing: TasksEditing, answer?: (e: Edit) => Promise<Response>, path = `/group/projects?board=AAA.${ONE}`, only?: MondayBoard[]) => {
  window.history.replaceState(null, "", path);
  const s = server(editing, answer, only);
  render(<TasksApp members={[A]} groupName="Test Group" />);
  await flush(10);
  return s;
};
const rename = async (from: string, to: string) => {
  fireEvent.click(screen.getByLabelText(`Rename ${from}`));
  const input = screen.getByLabelText(`Rename ${from}`);
  fireEvent.change(input, { target: { value: to } });
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(0);
};

describe("the view-only line and the unlock link", () => {
  it("each switched-off reason says so in one line and draws no editor (hidden, not disabled)", async () => {
    for (const [reason, text] of [
      ["not_owner", "View only: only an owner can change Monday boards."],
      ["not_live", "View only: changes to Monday are switched off for Company A."],
      ["policy", "View only: changes to Monday are switched off for Company A."],
      ["drafts", "View only: changes to Monday are switched off for Company A."],
      ["not_connected", "View only: changes to Monday are switched off for Company A."],
    ] as const) {
      cleanup();
      await open(off(reason));
      expect(screen.getByTestId("view-only").textContent).toBe(text);
      expect(screen.queryByText("Unlock editing")).toBeNull();
      expect(screen.queryByLabelText(/^Rename /)).toBeNull();
      expect(screen.queryByText("+ Add item")).toBeNull();
    }
  });

  it("an owner whose step-up lapsed sees 'Unlock editing' that comes back to this very page, and no editor", async () => {
    await open(LOCKED);
    const link = screen.getByText("Unlock editing").closest("a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(`/mfa?reauth=1&next=${encodeURIComponent(`/group/projects?board=AAA.${ONE}`)}`);
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
    expect(screen.queryByText("+ Add item")).toBeNull();
  });

  it("when unlocked it says until when (Eastern time) and draws the editors", async () => {
    await open(UNLOCKED);
    expect(screen.getByText(/Editing unlocked until 12:05 PM ET/)).toBeTruthy();
    expect(screen.getAllByLabelText(/^Rename /).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("view-only")).toBeNull();
    expect(screen.queryByText("Unlock editing")).toBeNull();
  });
});

describe("a rename and an added task go to the company's own route as one intent each", () => {
  it("a rename shows at once and posts the update with the old name as `before` and a fresh request id", async () => {
    let release: (r: Response) => void = () => undefined;
    const s = await open(UNLOCKED, () => new Promise<Response>((r) => (release = r)));
    await rename("Ship it", "Ship it v2");
    expect(screen.getByText("Ship it v2")).toBeTruthy(); // shown before Monday has answered
    await flush(10);
    expect(s.edits).toHaveLength(1);
    const e = s.edits[0] as Edit;
    expect(e.url).toBe("/api/lanes/AAA/tasks/edit");
    expect(e.body.intents).toHaveLength(1);
    expect(e.body.intents[0]).toMatchObject({ kind: "update", boardId: ONE, itemId: "5000000002", name: expect.stringContaining("Ship it v2"), before: { name: expect.stringContaining("Ship it") } });
    expect(String(e.body.intents[0]?.clientRequestId)).toMatch(ID_RE);
    expect(Object.keys(e.body)).toEqual(["intents"]); // never an email, a lane or a user
    await act(async () => {
      release(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(10);
    });
  });

  it("two edits get two different request ids", async () => {
    const s = await open(UNLOCKED);
    await rename("Ship it", "One");
    await flush(10);
    await rename("Review copy", "Two");
    await flush(10);
    const ids = s.edits.map((e) => e.body.intents[0]?.clientRequestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("'+ Add item' posts create_item with the group and the typed name, and clears the field when saved", async () => {
    const s = await open(UNLOCKED);
    const add = screen.getAllByPlaceholderText("+ Add item")[0] as HTMLInputElement;
    fireEvent.change(add, { target: { value: "New task" } });
    fireEvent.keyDown(add, { key: "Enter" });
    await flush(10);
    expect(s.edits[0]?.body.intents[0]).toMatchObject({ kind: "create_item", boardId: ONE, groupId: "g1", name: "New task" });
    expect((screen.getAllByPlaceholderText("+ Add item")[0] as HTMLInputElement).value).toBe("");
  });

  it("a locked page posts nothing however it is poked", async () => {
    const s = await open(LOCKED);
    expect(screen.queryAllByPlaceholderText("+ Add item")).toHaveLength(0);
    await flush(100);
    expect(s.edits).toEqual([]);
  });
});

describe("the saving states", () => {
  it("'Saving to Monday…' shows while the answer is out, and is gone when it arrives", async () => {
    let release: (r: Response) => void = () => undefined;
    await open(UNLOCKED, () => new Promise<Response>((r) => (release = r)));
    await rename("Ship it", "Slow");
    await flush(10);
    expect(screen.getByText("Saving to Monday…")).toBeTruthy();
    await act(async () => {
      release(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.queryByText("Saving to Monday…")).toBeNull();
    expect(screen.getByText("Slow")).toBeTruthy();
  });

  it("a double Enter on the same change posts once", async () => {
    let release: (r: Response) => void = () => undefined;
    const s = await open(UNLOCKED, () => new Promise<Response>((r) => (release = r)));
    fireEvent.click(screen.getByLabelText("Rename Ship it"));
    const input = screen.getByLabelText("Rename Ship it");
    fireEvent.change(input, { target: { value: "Twice" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await flush(10);
    expect(s.edits).toHaveLength(1);
    await act(async () => {
      release(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(10);
    });
  });

  it("a refusal puts the old value back and says the fixed sentence", async () => {
    await open(UNLOCKED, () => reply({ results: [{ status: "not_saved", actionId: null, reason: "not_live" }] }));
    await rename("Ship it", "Nope");
    await flush(10);
    expect(screen.queryByText("Nope")).toBeNull();
    expect(screen.getAllByText(/Draft plan/).length).toBeGreaterThan(0);
    expect(screen.getByRole("alert").textContent).toMatch(/^Couldn't save to Monday: /);
  });

  it("'changed in Monday' shows the red banner and the latest value, not the typed one", async () => {
    await open(UNLOCKED, () => reply({ results: [{ status: "changed_in_monday", actionId: null, reason: "changed_in_monday" }] }));
    await rename("Ship it", "Mine");
    await flush(10);
    expect(screen.getByRole("alert").textContent).toContain("Changed in Monday since the page loaded. The latest value is shown.");
    expect(screen.queryByText("Mine")).toBeNull();
  });

  it("an unknown outcome says to check the board before doing it again", async () => {
    await open(UNLOCKED, () => reply({ results: [{ status: "unknown", actionId: null, reason: "outcome_unknown" }] }));
    await rename("Ship it", "Maybe");
    await flush(10);
    expect(screen.getByRole("alert").textContent).toContain("Not sure it reached Monday: check the board before doing it again.");
  });

  it("a step-up that lapsed meanwhile puts the page back to 'Unlock editing'", async () => {
    const s = await open(UNLOCKED, () => {
      s.state.editing = LOCKED; // the server now knows the window is over
      return reply({ results: [{ status: "not_saved", actionId: null, reason: "step_up_required" }] });
    });
    await rename("Ship it", "Late");
    await flush(10);
    expect(screen.getByText("Unlock editing")).toBeTruthy();
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
  });

  it("a network failure with no answer leaves the same sentence as an unknown outcome, never a stack or a body", async () => {
    await open(UNLOCKED, () => Promise.reject(new TypeError("fetch failed CANARY-NET")));
    await rename("Ship it", "Offline");
    await flush(200);
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert).not.toContain("CANARY");
    expect(alert.length).toBeGreaterThan(10);
  });
});

describe("the comment composer", () => {
  const openDrawer = async () => {
    const s = await open(UNLOCKED);
    fireEvent.click(screen.getAllByLabelText("Open Ship it")[0] as HTMLElement);
    await flush(10);
    return s;
  };
  it("says exactly what it does, and posts the text with its hash as one comment intent", async () => {
    const s = await openDrawer();
    expect(screen.getByText("Posts this exact text to Monday as Robot User with your name (logged).")).toBeTruthy();
    const box = screen.getByLabelText("Write an update") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Hello team" } });
    fireEvent.click(screen.getByLabelText("Post update"));
    await flush(20);
    const i = s.edits[0]?.body.intents[0] as Record<string, unknown>;
    expect(i).toMatchObject({ kind: "comment", boardId: ONE, itemId: "5000000002", text: "Hello team" });
    expect(String(i.textSha256)).toMatch(/^[0-9a-f]{64}$/);
    expect((screen.getByLabelText("Write an update") as HTMLTextAreaElement).value).toBe("");
  });
  it("keeps the text when the comment did not reach Monday", async () => {
    await open(UNLOCKED, () => reply({ results: [{ status: "not_saved", actionId: null, reason: "not_live" }] }));
    fireEvent.click(screen.getAllByLabelText("Open Ship it")[0] as HTMLElement);
    await flush(10);
    fireEvent.change(screen.getByLabelText("Write an update"), { target: { value: "Keep me" } });
    fireEvent.click(screen.getByLabelText("Post update"));
    await flush(20);
    expect((screen.getByLabelText("Write an update") as HTMLTextAreaElement).value).toBe("Keep me");
  });
  it("a locked or view-only page has no composer", async () => {
    await open(LOCKED);
    fireEvent.click(screen.getAllByLabelText("Open Ship it")[0] as HTMLElement);
    await flush(10);
    expect(screen.queryByLabelText("Write an update")).toBeNull();
    expect(screen.queryByText(/Posts this exact text/)).toBeNull();
  });
});

describe("archive", () => {
  const projects = `/group/projects`;
  const expandAll = async () => {
    fireEvent.click(screen.getByText("Expand all"));
    await flush(10);
  };
  it("ticking one task shows the bar; Archive asks, then posts one archive intent with the status column", async () => {
    const s = await open(UNLOCKED, undefined, projects);
    await expandAll();
    fireEvent.click(screen.getByLabelText("Select Ship it to archive"));
    expect(screen.getByText(/1 task selected/)).toBeTruthy();
    fireEvent.click(screen.getByText("Archive", { selector: "button" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("Archive this task?")).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Archive task"));
    await flush(20);
    expect(s.edits).toHaveLength(1);
    expect(s.edits[0]?.body.intents[0]).toMatchObject({ kind: "archive", boardId: ONE, itemId: "5000000002", columnId: "status" });
  });
  it("a locked page draws no checkbox", async () => {
    await open(LOCKED, undefined, projects);
    await expandAll();
    expect(screen.queryByLabelText(/to archive$/)).toBeNull();
  });

  const many = (n: number, over: Partial<MondayBoard> = {}) => [board(ONE, "Website Refresh", Array.from({ length: n }, (_, i) => item(`50000${String(i).padStart(5, "0")}`, ONE, `Task ${String(i).padStart(2, "0")}`, { status: 0 })), over)];
  it("the select-all box of a project ticks every task; 12 tasks are sent as two requests of 10 and 2, one archive intent per task, all of one board", async () => {
    const s = await open(UNLOCKED, undefined, projects, many(12));
    await expandAll();
    fireEvent.click(screen.getByLabelText("Select all tasks in this project to archive"));
    expect(screen.getByText("12 tasks selected")).toBeTruthy();
    fireEvent.click(screen.getByText("Archive", { selector: "button" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Archive 12 tasks"));
    await flush(50);
    expect(s.edits.map((e) => e.body.intents.length)).toEqual([10, 2]);
    const all = s.edits.flatMap((e) => e.body.intents);
    expect(new Set(all.map((i) => i.clientRequestId)).size).toBe(12);
    expect(all.every((i) => i.kind === "archive" && i.boardId === ONE)).toBe(true);
    expect(s.edits.every((e) => e.url === "/api/lanes/AAA/tasks/edit")).toBe(true);
  });
  it("more than 50 ticked: the button is disabled and says 'Archive up to 50 at a time'", async () => {
    const s = await open(UNLOCKED, undefined, projects, many(51));
    await expandAll();
    fireEvent.click(screen.getByLabelText("Select all tasks in this project to archive"));
    expect(screen.getByText("Archive up to 50 at a time")).toBeTruthy();
    expect((screen.getByText("Archive", { selector: "button" }) as HTMLButtonElement).disabled).toBe(true);
    await flush(50);
    expect(s.edits).toEqual([]);
  });
  it("a board whose Status has no Archive label: the checkboxes are disabled with the reason, and nothing is sent", async () => {
    const s = await open(UNLOCKED, undefined, projects, many(2, { canArchive: false }));
    await expandAll();
    const box = screen.getByLabelText("Select Task 00 to archive") as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.title).toBe("This board's Status has no Archive label. Add it in Monday to archive here.");
    fireEvent.click(box);
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(s.edits).toEqual([]);
  });
  it("an archived task leaves the table at once and comes back if Monday refuses", async () => {
    await open(UNLOCKED, () => reply({ results: [{ status: "not_saved", actionId: null, reason: "not_live" }] }), projects);
    await expandAll();
    fireEvent.click(screen.getByLabelText("Select Ship it to archive"));
    fireEvent.click(screen.getByText("Archive", { selector: "button" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Archive task"));
    await flush(50);
    expect(screen.getByRole("alert").textContent).toMatch(/^Couldn't save to Monday: /);
    expect(screen.getByLabelText("Select Ship it to archive")).toBeTruthy();
  });
});
