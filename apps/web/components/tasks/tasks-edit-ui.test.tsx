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
/** The text hash of a comment is computed by the platform's crypto (real time, not the fake clock): wait until `n` requests have gone out, then let the page settle. */
const sent = async (s: { edits: unknown[] }, n: number) => {
  await act(async () => {
    await vi.waitFor(() => expect(s.edits.length).toBe(n), { timeout: 10_000 });
  });
  await flush(30);
};
const saved = (n = 1) => ({ results: Array.from({ length: n }, (_, i) => ({ status: "saved", actionId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, reason: null })), at: new Date().toISOString() });
type Edit = { url: string; body: { intents: Record<string, unknown>[] } };
/** The instant of an answer another server instance cached long ago. */
const OLD = "2026-12-07T11:00:00.000Z";
/**
 * A fake server with a memory: a saved rename / new task / archive is held by "Monday" from then on. GETs answer the snapshot fetched NOW (its `fetchedAt` is the fake clock), or - with `state.stale` - an
 * OLD cached answer without any of the changes (another instance's cache); with `state.hold` a GET waits until `release()`. POSTs to the edit route are recorded and answered by `answer`.
 */
function server(editing: TasksEditing, answer: (e: Edit) => Promise<Response> = (e) => reply(saved(e.body.intents.length)), only?: MondayBoard[]) {
  const edits: Edit[] = [];
  const names = new Map<string, string>();
  const made: { id: string; boardId: string; groupId: string; name: string }[] = [];
  const archived = new Set<string>();
  const state = { editing, stale: false, staleLine: false, hold: false, gets: 0, held: [] as (() => void)[], mondayUser: "Robot User" as string | undefined };
  const release = () => {
    for (const r of state.held.splice(0)) r();
  };
  const f = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") {
      const e = { url: String(url), body: JSON.parse(init.body ?? "null") as Edit["body"] };
      edits.push(e);
      const res = await answer(e);
      const out = (await res.clone().json().catch(() => null)) as { results?: { status: string }[] } | null;
      e.body.intents.forEach((i, n) => {
        if (out?.results?.[n]?.status !== "saved") return;
        if (typeof i.name === "string" && typeof i.itemId === "string") names.set(i.itemId, i.name);
        if (i.kind === "create_item") made.push({ id: `7000${String(made.length)}`, boardId: String(i.boardId), groupId: String(i.groupId), name: String(i.name) });
        if (i.kind === "archive") archived.add(String(i.itemId));
      });
      return res;
    }
    state.gets += 1;
    if (state.hold) await new Promise<void>((r) => state.held.push(r));
    const snap = snapshot("AAA", { editing: state.editing, archiveLabels: ["Archive"], ...(state.mondayUser ? { mondayUser: state.mondayUser } : {}), ...(only ? { boards: only } : {}), fetchedAt: state.stale ? OLD : new Date().toISOString() });
    const boards = state.stale
      ? snap.boards
      : snap.boards.map((b) => ({
          ...b,
          items: [
            ...b.items.filter((i) => !archived.has(i.id)).map((i) => ({ ...i, name: names.get(i.id) ?? i.name })),
            ...made.filter((m) => m.boardId === b.id).map((m) => ({ id: m.id, name: m.name, boardId: b.id, groupId: m.groupId, updatedAt: "2026-12-07T12:00:00Z", values: {}, subitems: [] })),
          ],
          archivedItems: [...b.archivedItems, ...b.items.filter((i) => archived.has(i.id))],
        }));
    return new Response(JSON.stringify({ ...snap, boards, ...(state.staleLine ? { stale: { since: OLD, kind: "transient", retryAt: null } } : {}) }), { status: 200 });
  });
  vi.stubGlobal("fetch", f);
  return { edits, f, state, release };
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

  // In each of these the reread is held back (`state.hold`): what the page shows BEFORE any fresh answer is what the rollback itself did.
  it("a refusal puts the old value back at once and says the fixed sentence", async () => {
    const s = await open(UNLOCKED, () => reply({ results: [{ status: "not_saved", actionId: null, reason: "not_live" }], at: new Date().toISOString() }));
    s.state.hold = true;
    await rename("Ship it", "Nope");
    await flush(10);
    expect(screen.queryByText("Nope")).toBeNull();
    expect(screen.getByLabelText("Rename Ship it")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/^Couldn't save to Monday: /);
    expect(s.state.gets).toBeGreaterThan(0);
  });

  it("'changed in Monday' puts the old value back at once and shows the red banner", async () => {
    const s = await open(UNLOCKED, () => reply({ results: [{ status: "changed_in_monday", actionId: null, reason: "changed_in_monday" }], at: new Date().toISOString() }));
    s.state.hold = true;
    await rename("Ship it", "Mine");
    await flush(10);
    expect(screen.getByRole("alert").textContent).toContain("Changed in Monday since the page loaded. The latest value is shown.");
    expect(screen.queryByText("Mine")).toBeNull();
    expect(screen.getByLabelText("Rename Ship it")).toBeTruthy();
  });

  it("an unknown outcome keeps the typed value (until a fresh answer) and says to check the board", async () => {
    const s = await open(UNLOCKED, () => reply({ results: [{ status: "unknown", actionId: null, reason: "outcome_unknown" }], at: new Date().toISOString() }));
    s.state.hold = true;
    await rename("Ship it", "Maybe");
    await flush(10);
    expect(screen.getByRole("alert").textContent).toContain("Not sure it reached Monday: check the board before doing it again.");
    expect(screen.getByText("Maybe")).toBeTruthy();
  });

  it("a step-up that lapsed meanwhile puts the page back to 'Unlock editing' BEFORE any new answer", async () => {
    const s = await open(UNLOCKED, () => reply({ results: [{ status: "not_saved", actionId: null, reason: "step_up_required" }], at: new Date().toISOString() }));
    s.state.hold = true;
    await rename("Ship it", "Late");
    await flush(10);
    expect(screen.getByText("Unlock editing")).toBeTruthy();
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
    expect(screen.queryByText("Late")).toBeNull();
  });

  it("a network failure with no answer: the SAME request ids are sent once more, then 'not sure' with the fixed sentence; never a stack or a body", async () => {
    const s = await open(UNLOCKED, () => Promise.reject(new TypeError("fetch failed CANARY-NET")));
    s.state.hold = true;
    await rename("Ship it", "Offline");
    await flush(200);
    expect(s.edits).toHaveLength(2);
    expect(s.edits[1]?.body).toEqual(s.edits[0]?.body);
    expect(screen.getByRole("alert").textContent).toBe("Not sure it reached Monday: check the board before doing it again.");
    expect(document.body.textContent).not.toContain("CANARY");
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
    await sent(s, 1);
    const i = s.edits[0]?.body.intents[0] as Record<string, unknown>;
    expect(i).toMatchObject({ kind: "comment", boardId: ONE, itemId: "5000000002", text: "Hello team" });
    expect(String(i.textSha256)).toMatch(/^[0-9a-f]{64}$/);
    expect((screen.getByLabelText("Write an update") as HTMLTextAreaElement).value).toBe("");
  });
  it("keeps the text when the comment did not reach Monday", async () => {
    const s = await open(UNLOCKED, () => reply({ results: [{ status: "not_saved", actionId: null, reason: "not_live" }] }));
    fireEvent.click(screen.getAllByLabelText("Open Ship it")[0] as HTMLElement);
    await flush(10);
    fireEvent.change(screen.getByLabelText("Write an update"), { target: { value: "Keep me" } });
    fireEvent.click(screen.getByLabelText("Post update"));
    await sent(s, 1);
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

// ---------------------------------------------------------------- C1: the page shows Monday's NEW state after a save, never a cached old one
describe("after a save the page waits for a FRESH answer", () => {
  const getsWithAfter = (s: ReturnType<typeof server>) => s.f.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("after="));

  it("the reread asks for an answer fetched no earlier than the server's own end-of-save time", async () => {
    const s = await open(UNLOCKED);
    await rename("Ship it", "Fresh name");
    await flush(10);
    const asked = getsWithAfter(s);
    expect(asked.length).toBeGreaterThan(0);
    const instant = new URL(asked[0] ?? "", "http://x").searchParams.get("after") ?? "";
    expect(Date.parse(instant) - NOW).toBeLessThan(1000); // the server's own end-of-save time (the fake clock), not the browser's later time
    expect(Date.parse(instant)).toBeGreaterThanOrEqual(NOW);
  });

  it("a cached OLD answer does not retire the saved change (no flash back, another read is asked for); a fresh one does", async () => {
    const s = await open(UNLOCKED);
    s.state.stale = true;
    await rename("Ship it", "Fresh name");
    await flush(10);
    expect(screen.getByText("Fresh name")).toBeTruthy();
    const before = s.state.gets;
    await flush(3500); // the wait before the next read
    expect(s.state.gets).toBeGreaterThan(before);
    expect(screen.getByText("Fresh name")).toBeTruthy(); // still the saved value
    s.state.stale = false;
    await flush(6000); // the read at 9 s is a fresh one
    expect(screen.getByText("Fresh name")).toBeTruthy(); // Monday's own answer holds it now
    // The change is no longer laid over answers: a later old answer shows the old text again (which proves the overlay was retired by the fresh one).
    s.state.stale = true;
    await flush(61_000);
    expect(screen.queryByText("Fresh name")).toBeNull();
  });

  it("a new task shows at once as a placeholder (not editable, busy) and stays until a fresh answer holds it", async () => {
    const s = await open(UNLOCKED);
    s.state.hold = true;
    const add = screen.getAllByPlaceholderText("+ Add item")[0] as HTMLInputElement;
    fireEvent.change(add, { target: { value: "Brand new" } });
    fireEvent.keyDown(add, { key: "Enter" });
    await flush(10);
    const row = screen.getByText("Brand new").closest("tr") as HTMLElement;
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByLabelText("Rename Brand new")).toBeNull(); // not editable yet
    s.state.hold = false;
    s.release();
    await flush(10);
    expect(screen.getAllByText("Brand new")).toHaveLength(1);
    expect((screen.getByText("Brand new").closest("tr") as HTMLElement).getAttribute("aria-busy")).toBeNull();
    expect(screen.getByLabelText("Rename Brand new")).toBeTruthy();
  });

  it("with only OLD answers the placeholder stays; a refused new task takes it away with the sentence", async () => {
    const s = await open(UNLOCKED);
    s.state.stale = true;
    const add = screen.getAllByPlaceholderText("+ Add item")[0] as HTMLInputElement;
    fireEvent.change(add, { target: { value: "Stays" } });
    fireEvent.keyDown(add, { key: "Enter" });
    await flush(4000);
    expect(screen.getByText("Stays")).toBeTruthy();
    cleanup();
    const r = await open(UNLOCKED, () => reply({ results: [{ status: "not_saved", actionId: null, reason: "not_live" }], at: new Date().toISOString() }));
    r.state.hold = true;
    const add2 = screen.getAllByPlaceholderText("+ Add item")[0] as HTMLInputElement;
    fireEvent.change(add2, { target: { value: "Refused one" } });
    fireEvent.keyDown(add2, { key: "Enter" });
    await flush(10);
    expect(screen.queryByText("Refused one")).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/^Couldn't save to Monday: /);
  });

  it("an edit nobody confirms is dropped after 10 minutes with one plain line, which goes with the next fresh answer", async () => {
    const s = await open(UNLOCKED);
    s.state.stale = true;
    await rename("Ship it", "Unconfirmed");
    await flush(5 * 60_000);
    expect(screen.getByText("Unconfirmed")).toBeTruthy();
    expect(screen.queryByTestId("last-known")).toBeNull();
    await flush(6 * 60_000);
    expect(screen.queryByText("Unconfirmed")).toBeNull();
    expect(screen.getByTestId("last-known").textContent).toBe("Showing Monday's last known values.");
    s.state.stale = false;
    await flush(121_000); // the timer's next read is fresh
    expect(screen.queryByTestId("last-known")).toBeNull();
  });

  it("an archived task leaves the list at once and stays out until a fresh answer", async () => {
    const s = await open(UNLOCKED, undefined, "/group/projects");
    fireEvent.click(screen.getByText("Expand all"));
    await flush(10);
    s.state.hold = true;
    fireEvent.click(screen.getByLabelText("Select Ship it to archive"));
    fireEvent.click(screen.getByText("Archive", { selector: "button" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Archive task"));
    await flush(10);
    expect(screen.queryByLabelText("Select Ship it to archive")).toBeNull();
  });

  it("an answer that lands DURING a save never shows the old value, and nothing is lost after it", async () => {
    let release: (r: Response) => void = () => undefined;
    const s = await open(UNLOCKED, () => new Promise<Response>((r) => (release = r)));
    await rename("Ship it", "Mid save");
    s.state.stale = true;
    await flush(61_000); // the timer's read lands while the save is out: old data
    expect(screen.getByText("Mid save")).toBeTruthy();
    s.state.stale = false;
    await act(async () => {
      release(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(10);
    });
    await flush(100);
    expect(screen.getByText("Mid save")).toBeTruthy();
  });

  it("two saves ending one after the other cause ONE reread, after the last", async () => {
    const releases: ((r: Response) => void)[] = [];
    const s = await open(UNLOCKED, () => new Promise<Response>((r) => releases.push(r)));
    s.state.hold = true; // count the reads without answering them
    const g0 = s.state.gets;
    await rename("Ship it", "First");
    await rename("Review copy", "Second");
    await flush(10);
    await act(async () => {
      releases[0]?.(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(s.state.gets).toBe(g0); // one save still out: no reread yet
    await act(async () => {
      releases[1]?.(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(s.state.gets).toBe(g0 + 1);
    s.release();
  });

  it("leaving the page during a save changes nothing afterwards (no error, no state set on a gone page)", async () => {
    let release: (r: Response) => void = () => undefined;
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void errors.push(a));
    await open(UNLOCKED, () => new Promise<Response>((r) => (release = r)));
    await rename("Ship it", "Gone");
    cleanup();
    await act(async () => {
      release(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(errors).toEqual([]);
    spy.mockRestore();
  });
});

// ---------------------------------------------------------------- C2: one save of a cell at a time; the newest wanted value is sent from FRESH data
describe("a second edit of the same cell waits for the first", () => {
  const held = () => {
    const releases: ((r: Response) => void)[] = [];
    let n = 0;
    const answer = (e: Edit) => {
      void e;
      n += 1;
      return n === 1 ? new Promise<Response>((r) => releases.push(r)) : reply(saved(e.body.intents.length));
    };
    return { releases, answer };
  };
  const finishFirst = async (releases: ((r: Response) => void)[], body: unknown = saved()) => {
    await act(async () => {
      releases[0]?.(new Response(JSON.stringify(body), { status: 200 }));
      await vi.advanceTimersByTimeAsync(20);
    });
    await flush(20);
  };

  it("the newer value is shown at once, sent after the first is confirmed, with `before` = Monday's own text and a new request id", async () => {
    const h = held();
    const s = await open(UNLOCKED, h.answer);
    await rename("Ship it", "One");
    await rename("One", "Two");
    expect(s.edits).toHaveLength(1);
    expect(screen.getByText("Two")).toBeTruthy();
    await finishFirst(h.releases);
    expect(s.edits).toHaveLength(2);
    const [a, b] = [s.edits[0]?.body.intents[0], s.edits[1]?.body.intents[0]];
    expect(b).toMatchObject({ name: "Two", before: { name: "One" } });
    expect(b?.clientRequestId).not.toBe(a?.clientRequestId);
    expect(screen.getByText("Two")).toBeTruthy();
  });

  it("only the LATEST wanted value is kept: One, Two, Three sends One and then Three", async () => {
    const h = held();
    const s = await open(UNLOCKED, h.answer);
    await rename("Ship it", "One");
    await rename("One", "Two");
    await rename("Two", "Three");
    await finishFirst(h.releases);
    expect(s.edits.map((e) => e.body.intents[0]?.name)).toEqual(["One", "Three"]);
  });

  it("the same value again while the first is out is dropped, and a value that equals what Monday then holds sends nothing", async () => {
    const h = held();
    const s = await open(UNLOCKED, h.answer);
    await rename("Ship it", "One");
    await rename("One", "Two");
    await rename("Two", "One"); // back to the value in flight: the wanted value is now the same as what was saved
    await finishFirst(h.releases);
    expect(s.edits).toHaveLength(1);
    expect(screen.getByText("One")).toBeTruthy();
  });

  it("when the first is refused the newer value goes with it, with the first's sentence", async () => {
    const h = held();
    const s = await open(UNLOCKED, h.answer);
    s.state.hold = true;
    await rename("Ship it", "One");
    await rename("One", "Two");
    await finishFirst(h.releases, { results: [{ status: "not_saved", actionId: null, reason: "not_live" }], at: new Date().toISOString() });
    expect(s.edits).toHaveLength(1);
    expect(screen.queryByText("Two")).toBeNull();
    expect(screen.queryByText("One")).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/^Couldn't save to Monday: /);
  });
});

// ---------------------------------------------------------------- C8: what could not be read is not "switched off"
describe("editing state that could not be read", () => {
  const UNAVAILABLE: TasksEditing = { allowed: false, reason: "unavailable", unlocked: false, unlockedUntil: null };
  it("on the first load it says editing is not available right now, not that it is switched off", async () => {
    await open(UNAVAILABLE);
    expect(screen.getByTestId("view-only").textContent).toBe("Editing is not available right now.");
  });
  it("a later 'unavailable' keeps what the page knew: the editors stay mounted", async () => {
    const s = await open(UNLOCKED);
    s.state.editing = UNAVAILABLE;
    await flush(61_000);
    expect(s.state.gets).toBeGreaterThan(1);
    expect(screen.getAllByLabelText(/^Rename /).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("view-only")).toBeNull();
  });
  it("the page goes back to 'Unlock editing' by itself when the window ends", async () => {
    await open({ ...UNLOCKED, unlockedUntil: new Date(NOW + 5 * 60_000).toISOString() });
    expect(screen.queryByText("Unlock editing")).toBeNull();
    await flush(6 * 60_000);
    expect(screen.getByText("Unlock editing")).toBeTruthy();
    expect(screen.queryByLabelText(/^Rename /)).toBeNull();
  });
});

// ---------------------------------------------------------------- S3: a comment is never posted twice after "not sure"
describe("a comment draft keeps its request id", () => {
  it("Post again with the same text after 'not sure' sends the SAME id; a changed text is a new edit with a new id", async () => {
    const s = await open(UNLOCKED, () => reply({ results: [{ status: "unknown", actionId: null, reason: "outcome_unknown" }], at: new Date().toISOString() }));
    fireEvent.click(screen.getAllByLabelText("Open Ship it")[0] as HTMLElement);
    await flush(10);
    const box = screen.getByLabelText("Write an update") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Same words" } });
    fireEvent.click(screen.getByLabelText("Post update"));
    await sent(s, 1);
    expect((screen.getByLabelText("Write an update") as HTMLTextAreaElement).value).toBe("Same words");
    fireEvent.click(screen.getByLabelText("Post update"));
    await sent(s, 2);
    expect(s.edits).toHaveLength(2);
    expect(s.edits[1]?.body.intents[0]?.clientRequestId).toBe(s.edits[0]?.body.intents[0]?.clientRequestId);
    fireEvent.change(screen.getByLabelText("Write an update"), { target: { value: "Other words" } });
    fireEvent.click(screen.getByLabelText("Post update"));
    await sent(s, 3);
    expect(s.edits).toHaveLength(3);
    expect(s.edits[2]?.body.intents[0]?.clientRequestId).not.toBe(s.edits[0]?.body.intents[0]?.clientRequestId);
  });
});

// ---------------------------------------------------------------- C5: the title, C6: the archive dialog
describe("the drawer title and the archive dialog", () => {
  it("the drawer title is a single-line input (Enter saves, Escape cancels)", async () => {
    const s = await open(UNLOCKED);
    fireEvent.click(screen.getAllByLabelText("Open Ship it")[0] as HTMLElement);
    await flush(10);
    const trigger = screen.getAllByLabelText("Rename").at(0) as HTMLElement;
    fireEvent.click(trigger);
    const field = screen.getAllByLabelText("Rename").at(0) as HTMLElement;
    expect(field.tagName).toBe("INPUT");
    fireEvent.change(field, { target: { value: "Cancelled" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await flush(10);
    expect(s.edits).toEqual([]);
  });
  it("a rename to nothing is refused on the page: nothing is sent", async () => {
    const s = await open(UNLOCKED);
    fireEvent.click(screen.getByLabelText("Rename Ship it"));
    const input = screen.getByLabelText("Rename Ship it");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await flush(10);
    expect(s.edits).toEqual([]);
    expect(screen.getByRole("alert").textContent).toMatch(/^Couldn't save to Monday: /);
  });
  it("Escape closes the archive dialog and puts focus back on the bar's button; Tab stays inside the dialog", async () => {
    await open(UNLOCKED, undefined, "/group/projects");
    fireEvent.click(screen.getByText("Expand all"));
    await flush(10);
    fireEvent.click(screen.getByLabelText("Select Ship it to archive"));
    fireEvent.click(screen.getByText("Archive", { selector: "button" }));
    const dialog = screen.getByRole("alertdialog");
    const buttons = within(dialog).getAllByRole("button");
    (buttons[buttons.length - 1] as HTMLElement).focus();
    fireEvent.keyDown(dialog.parentElement as HTMLElement, { key: "Tab" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(dialog.parentElement as HTMLElement, { key: "Escape" });
    await flush(10);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect((document.activeElement as HTMLElement).textContent).toContain("Archive");
  });
  it("a 504 on one archive chunk: the other chunk is still sent, the page keeps both optimistic and says to check the board", async () => {
    const many = [board(ONE, "Website Refresh", Array.from({ length: 12 }, (_, i) => item(`50000${String(i).padStart(5, "0")}`, ONE, `Task ${String(i).padStart(2, "0")}`, { status: 0 })))];
    let n = 0;
    const s = await open(UNLOCKED, (e) => (n += 1) === 1 ? reply({ error: "gateway" }, 504) : reply(saved(e.body.intents.length)), "/group/projects", many);
    fireEvent.click(screen.getByText("Expand all"));
    await flush(10);
    fireEvent.click(screen.getByLabelText("Select all tasks in this project to archive"));
    fireEvent.click(screen.getByText("Archive", { selector: "button" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Archive 12 tasks"));
    await flush(100);
    expect(s.edits.map((e) => e.body.intents.length)).toEqual([10, 2]);
    expect(screen.getByRole("alert").textContent).toBe("Not sure it reached Monday: check the board before doing it again.");
  });
});

// ---------------------------------------------------------------- second pass: the reread loop backs off and stops; a waiting value needs editing still allowed; placeholders; comment ids
describe("the reread after a save backs off (3, 6, 12, 24, then 30 seconds) and stops when it cannot help", () => {
  const asks = (s: ReturnType<typeof server>) => s.f.mock.calls.filter((c) => (c[1] as { method?: string } | undefined)?.method !== "POST" && String(c[0]).includes("after=")).length;
  it("asks at once, then after 3 s, 9 s, 21 s and 45 s (never every 3 s)", async () => {
    const s = await open(UNLOCKED);
    s.state.stale = true; // old answers only: the overlay keeps waiting
    await rename("Ship it", "Waiting");
    await flush(10);
    expect(asks(s)).toBe(1);
    await flush(3000);
    expect(asks(s)).toBe(2);
    await flush(5000); // 8 s: the next wait is 6 s from the second
    expect(asks(s)).toBe(2);
    await flush(2000);
    expect(asks(s)).toBe(3);
    await flush(11_000); // 21 s
    expect(asks(s)).toBe(4);
    await flush(20_000); // 41 s: the next is at 45 s
    expect(asks(s)).toBe(4);
    await flush(5000);
    expect(asks(s)).toBe(5);
  });
  it("a stale answer (budget, hold) stops it: no further reread, and the normal poll no longer carries `after`", async () => {
    const s = await open(UNLOCKED);
    s.state.stale = true;
    await rename("Ship it", "Waiting");
    await flush(10);
    s.state.staleLine = true;
    await flush(3000); // this reread is answered stale
    const n = asks(s);
    expect(n).toBe(2);
    await flush(50_000);
    expect(asks(s)).toBe(n);
    const before = s.state.gets;
    await flush(15_000); // the normal poll, without `after`
    expect(s.state.gets).toBeGreaterThan(before);
    expect(asks(s)).toBe(n);
    expect(screen.getByText("Waiting")).toBeTruthy(); // the overlay waits for the polling and the cap
  });
  it("an answer that says editing is no longer allowed here stops it too", async () => {
    const s = await open(UNLOCKED);
    s.state.stale = true;
    await rename("Ship it", "Waiting");
    await flush(10);
    s.state.editing = { allowed: false, reason: "not_live", unlocked: false, unlockedUntil: null };
    await flush(3000);
    const n = asks(s);
    await flush(50_000);
    expect(asks(s)).toBe(n);
  });
});

describe("a waiting value is sent only while editing is still allowed and unlocked", () => {
  it("when the confirming answer says the window is over, it is dropped with the page's own line and nothing is sent", async () => {
    const releases: ((r: Response) => void)[] = [];
    let n = 0;
    const s = await open(UNLOCKED, (e) => (n += 1) === 1 ? new Promise<Response>((r) => releases.push(r)) : reply(saved(e.body.intents.length)));
    await rename("Ship it", "One");
    await rename("One", "Two");
    s.state.editing = { allowed: true, reason: null, unlocked: false, unlockedUntil: null };
    await act(async () => {
      releases[0]?.(new Response(JSON.stringify(saved()), { status: 200 }));
      await vi.advanceTimersByTimeAsync(20);
    });
    await flush(100);
    expect(s.edits).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toMatch(/^Couldn't save to Monday: /);
  });
});

describe("a task that is only a placeholder cannot be opened", () => {
  it("no Open button while it is saving, one once Monday's own row is there", async () => {
    const s = await open(UNLOCKED);
    s.state.hold = true;
    const add = screen.getAllByPlaceholderText("+ Add item")[0] as HTMLInputElement;
    fireEvent.change(add, { target: { value: "Brand new" } });
    fireEvent.keyDown(add, { key: "Enter" });
    await flush(10);
    expect(screen.getByText("Brand new")).toBeTruthy();
    expect(screen.queryByLabelText("Open Brand new")).toBeNull();
    s.state.hold = false;
    s.release();
    await flush(10);
    expect(screen.getByLabelText("Open Brand new")).toBeTruthy();
  });
});

describe("a comment keeps its request id only while the outcome is unknown", () => {
  const post = async (s: ReturnType<typeof server>, n: number) => {
    fireEvent.click(screen.getByLabelText("Post update"));
    await act(async () => {
      await vi.waitFor(() => expect(s.edits.length).toBe(n), { timeout: 10_000 });
    });
    await flush(30);
  };
  const idOf = (s: ReturnType<typeof server>, n: number) => s.edits[n]?.body.intents[0]?.clientRequestId;
  const openDrawer = async (answer: (e: Edit) => Promise<Response>) => {
    const s = await open(UNLOCKED, answer);
    fireEvent.click(screen.getAllByLabelText("Open Ship it")[0] as HTMLElement);
    await flush(10);
    return s;
  };
  it("refused, then Post again with the same text: a NEW request id", async () => {
    const s = await openDrawer(() => reply({ results: [{ status: "not_saved", actionId: null, reason: "not_live" }], at: new Date().toISOString() }));
    fireEvent.change(screen.getByLabelText("Write an update"), { target: { value: "Same words" } });
    await post(s, 1);
    await post(s, 2);
    expect(idOf(s, 1)).not.toBe(idOf(s, 0));
  });
  it("saved, then the same words again: a new request id", async () => {
    const s = await openDrawer((e) => reply(saved(e.body.intents.length)));
    fireEvent.change(screen.getByLabelText("Write an update"), { target: { value: "Same words" } });
    await post(s, 1);
    fireEvent.change(screen.getByLabelText("Write an update"), { target: { value: "Same words" } });
    await post(s, 2);
    expect(idOf(s, 1)).not.toBe(idOf(s, 0));
  });
});
