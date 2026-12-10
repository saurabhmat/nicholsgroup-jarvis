// @vitest-environment jsdom
// T-401: the group's ONE Messages page: the list (mail, Teams, Signal merged newest first, each row with its source label and company chip, the source and company filters, the lines of the old pages once each, nothing
// opened from an address value that no read returned) and the pane (a Teams chat or a Signal conversation opened by query, only when the reads returned it). Synthetic data only.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({ usePathname: () => "/group/messages", useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
  default: ({ href, children, prefetch, scroll, ...rest }: { href: string; children: ReactNode; prefetch?: boolean; scroll?: boolean } & Record<string, unknown>) => (
    <a href={href} data-prefetch={String(prefetch)} data-scroll={String(scroll)} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("./selectable-row-link", () => ({ SelectableRowLink: ({ href, children, className }: { href: string; children: ReactNode; className: string }) => <a href={href} className={className}>{children}</a> }));
vi.mock("./chat-side-pane", () => ({ MessagesPaneAlone: (p: { laneId: string; conn: string; chatKey: string; backHref: string }) => <div data-testid="teams-pane" data-lane={p.laneId} data-conn={p.conn} data-chat={p.chatKey} data-back={p.backHref} /> }));
vi.mock("./signal/signal-group-pane", () => ({ SignalGroupPane: (p: { laneId: string; conversationId: string; listHref: string; openHref: string }) => <div data-testid="signal-pane" data-lane={p.laneId} data-conv={p.conversationId} data-back={p.listHref} data-open={p.openHref} /> }));
import { GroupMessagesAll, type MessagesReads } from "./group-messages-all";
import { GroupMessagesPane } from "./group-messages-pane";
import type { InboxRead, LaneResult, MessagesRead, SignalRead } from "@/lib/group-home";

afterEach(cleanup);
const S1 = "00000000-0000-4000-8000-0000000401a1";
const S2 = "00000000-0000-4000-8000-0000000401a2";
const NOW = new Date("2026-12-10T15:00:00Z");
const BOX = "00000000-0000-4000-8000-0000000401b1";
const mailRow = (id: string, at: string, over: Record<string, unknown> = {}) => ({ messageId: id, fromName: "Pat Sender", fromAddress: "pat@example.test", subject: "Quarterly note", receivedAt: at, isRead: false, isImportant: false, isStarred: false, hasAttachments: false, connectionId: BOX, ...over });
const inbox = (lanes: [string, string, unknown][]): InboxRead => ({
  filter: "all",
  waiting: false,
  pageSize: 50,
  now: NOW,
  company: null,
  given: {},
  results: lanes.map(([laneId, laneName, value]) => Promise.resolve({ laneId, laneName, ...(value === null ? { state: "hidden" } : { state: "ok", value }) }) as Promise<LaneResult<never>>),
});
const list = (rows: unknown[], next: unknown = null) => ({ kind: "list", since: null, view: { filter: "all", rows, next, mailboxes: [{ connectionId: BOX, provider: "google", account: "ops@alpha.example.test" }] } });
const chat = (key: string, at: string, over: Record<string, unknown> = {}) => ({ key, conn: "conn-1", account: "Work", accountName: "Work account", at, ord: 0, title: "Team room", preview: "see you", time: "Dec 9", external: false, ...over });
const teams = (laneId: string, laneName: string, value: MessagesRead | null): Promise<LaneResult<MessagesRead>> => Promise.resolve({ laneId, laneName, ...(value === null ? { state: "hidden" } : { state: "ok", value }) } as LaneResult<MessagesRead>);
const sig = (laneId: string, laneName: string, rows: SignalRead["rows"], unreachable = false): Promise<LaneResult<SignalRead>> => Promise.resolve({ laneId, laneName, state: "ok", value: { rows, unreachable } });
const srow = (id: string, title: string, at: string, over: Record<string, unknown> = {}) => ({ id, group: false, title, at, time: "9:50 AM", unread: false, preview: "hello", ...over });

const reads = (): MessagesReads => ({
  inbox: inbox([["AA", "Alpha Co", list([mailRow("m1", "2026-12-10T14:00:00Z")], { before: "2026-12-01T00:00:00Z", id: "m0" })], ["BB", "Beta Co", null]]),
  teams: [teams("AA", "Alpha Co", { kind: "chats", rows: [chat("k1", "2026-12-10T13:00:00Z")], notes: [], more: false }), teams("BB", "Beta Co", null)],
  signal: [sig("AA", "Alpha Co", [srow(S1, "Ann Example", "2026-12-10T14:30:00Z", { unread: true }), srow(S2, "", "2026-12-09T10:00:00Z")]), sig("BB", "Beta Co", [srow("00000000-0000-4000-8000-0000000401a9", "Beta Friend", "2026-12-10T12:00:00Z")])],
});
const draw = async (r: MessagesReads, query: Record<string, string> = {}) => render(await GroupMessagesAll({ reads: r, query }));
const rowsOf = () => screen.getAllByTestId("group-message-row");

describe("the one list", () => {
  it("merges mail, Teams chats and Signal conversations newest first, each row with its source label, its company chip and the read's own company", async () => {
    await draw(reads());
    const rows = rowsOf();
    expect(rows.map((r) => r.getAttribute("data-source"))).toEqual(["signal", "email", "teams", "signal", "signal"]);
    expect(rows.map((r) => within(r).getByTestId("group-message-source").textContent)).toEqual(["Signal", "Email · ops@alpha.example.test", "Teams", "Signal", "Signal"]);
    expect(rows.map((r) => within(r).getByTestId("message-company-chip").textContent)).toEqual(["Alpha Co", "Alpha Co", "Alpha Co", "Beta Co", "Alpha Co"]);
    expect(within(rows[1] as HTMLElement).getByText("Pat Sender", { exact: false })).toBeTruthy();
    expect(rows[4]?.textContent).toContain("Unknown contact");
    expect(within(rows[0] as HTMLElement).getByTestId("group-message-unread")).toBeTruthy();
  });

  it("every row opens where its source opens: a mail at its own path (the read's company), a Teams chat by conn and chat, a Signal conversation by id and company", async () => {
    await draw(reads());
    const hrefs = rowsOf().map((r) => within(r).getByRole("link").getAttribute("href"));
    expect(hrefs).toEqual([`/group/messages?signal=${S1}&signal_company=AA`, "/group/messages/AA/m1", "/group/messages?conn=conn-1&chat=k1", `/group/messages?signal=00000000-0000-4000-8000-0000000401a9&signal_company=BB`, `/group/messages?signal=${S2}&signal_company=AA`]);
  });

  it("the Teams account is named only when the person has more than one account", async () => {
    await draw(reads());
    expect(screen.getAllByTestId("group-message-source").map((e) => e.textContent)).not.toContain("Teams · Work");
    cleanup();
    const two = reads();
    two.teams = [teams("AA", "Alpha Co", { kind: "chats", rows: [chat("k1", "2026-12-10T13:00:00Z"), chat("k2", "2026-12-10T11:00:00Z", { conn: "conn-2", account: "Other" })] as never, notes: [], more: false })];
    await draw(two);
    expect(screen.getAllByTestId("group-message-source").map((e) => e.textContent)).toEqual(expect.arrayContaining(["Teams · Work", "Teams · Other"]));
  });

  it("the source filter offers only the sources that have rows, and narrows the list; the company filter likewise; an unknown value is ignored", async () => {
    await draw(reads(), { source: "teams" });
    expect(rowsOf()).toHaveLength(1);
    expect(screen.getAllByTestId("group-messages-source-choice").map((e) => e.textContent)).toEqual(["Email", "Teams", "Signal"]);
    cleanup();
    const noTeams = reads();
    noTeams.teams = [teams("AA", "Alpha Co", null)];
    await draw(noTeams, { source: "teams" }); // Teams has no rows here: the choice does not hold
    expect(rowsOf()).toHaveLength(4);
    expect(screen.getAllByTestId("group-messages-source-choice").map((e) => e.textContent)).toEqual(["Email", "Signal"]);
    cleanup();
    await draw(reads(), { company: "BB" });
    expect(rowsOf()).toHaveLength(1);
    cleanup();
    await draw(reads(), { company: "ZZ", source: "evil<script>" });
    expect(rowsOf()).toHaveLength(5);
    expect(document.body.innerHTML).not.toContain("evil");
  });

  it("the lines of the old pages appear once each, with a link to that company's own page; more mail is one link to the group Mail page", async () => {
    const r = reads();
    r.inbox = inbox([["AA", "Alpha Co", list([mailRow("m1", "2026-12-10T14:00:00Z")], { before: "x", id: "y" })], ["BB", "Beta Co", { kind: "list", since: null, view: { filter: "all", rows: [], next: null, unavailable: true } }]]);
    r.teams = [teams("AA", "Alpha Co", { kind: "not_connected" }), teams("BB", "Beta Co", { kind: "chats", rows: [], notes: [{ label: "Work", kind: "reconnect" }], more: true })];
    r.signal = [sig("AA", "Alpha Co", [], true), sig("BB", "Beta Co", [])];
    await draw(r);
    const notes = screen.getAllByTestId("group-lane-notice").map((n) => n.textContent);
    expect(notes.filter((t) => t?.includes("Mail could not be loaded"))).toHaveLength(1);
    expect(notes.filter((t) => t?.includes("Teams is not connected"))).toHaveLength(1);
    expect(notes.filter((t) => t?.includes("your Teams sign-in expired"))).toHaveLength(1);
    expect(notes.filter((t) => t?.includes("more chats than are shown"))).toHaveLength(1);
    expect(notes.filter((t) => t?.includes("Signal bridge cannot be reached"))).toHaveLength(1);
    expect(screen.getByTestId("group-messages-more-mail").getAttribute("href")).toBe("/group/inbox");
    expect(within(screen.getAllByTestId("group-lane-notice")[0] as HTMLElement).getByRole("link").getAttribute("href")).toMatch(/^\/(AA|BB)\/(inbox|messages|texts)$/);
  });

  it("titles and previews are text, never markup or links; nothing hidden is drawn; all hidden: one empty state", async () => {
    const r = reads();
    r.signal = [sig("AA", "Alpha Co", [srow(S1, "<a href=https://evil.example.test>x</a>", "2026-12-10T14:30:00Z", { preview: "javascript:alert(1)" })])];
    await draw(r);
    for (const a of Array.from(document.querySelectorAll("a"))) expect(a.getAttribute("href")).toMatch(/^\/(group|AA|BB)/);
    expect(document.body.textContent).toContain("<a href=https://evil.example.test>x</a>");
    cleanup();
    await draw({ inbox: inbox([["AA", "Alpha Co", null]]), teams: [teams("AA", "Alpha Co", null)], signal: [Promise.resolve({ laneId: "AA", laneName: "Alpha Co", state: "hidden" } as LaneResult<SignalRead>)] });
    expect(screen.getByText("No messages to show")).toBeTruthy();
  });
});

describe("the pane: a Teams chat or a Signal conversation opened by query", () => {
  const pane = async (query: Record<string, string>) => render(await GroupMessagesPane({ teams: reads().teams, signal: reads().signal, query }));

  it("a Teams pair that one returned chat has opens that chat for the ROW's company", async () => {
    await pane({ conn: "conn-1", chat: "k1", source: "teams" });
    const p = screen.getByTestId("teams-pane");
    expect([p.getAttribute("data-lane"), p.getAttribute("data-conn"), p.getAttribute("data-chat")]).toEqual(["AA", "conn-1", "k1"]);
    expect(p.getAttribute("data-back")).toBe("/group/messages?source=teams");
  });

  it("a Signal pair that one returned conversation has opens it; the company is the row's, the address only names it", async () => {
    await pane({ signal: S1, signal_company: "AA" });
    expect(screen.getByTestId("signal-pane").getAttribute("data-lane")).toBe("AA");
    expect(screen.getByTestId("signal-pane").getAttribute("data-open")).toBe(`/group/messages?signal=${S1}&signal_company=AA`);
  });

  it("nothing opens from a value no read returned: another company's pairing, an unknown id or chat, an array, a lone half", async () => {
    for (const query of [{ signal: S1, signal_company: "BB" }, { signal: "00000000-0000-4000-8000-000000000000", signal_company: "AA" }, { conn: "conn-9", chat: "k1" }, { conn: "conn-1", chat: "zz" }, { signal: S1 }, { conn: "conn-1" }]) {
      const { unmount } = await pane(query as unknown as Record<string, string>);
      expect(screen.queryByTestId("teams-pane"), JSON.stringify(query)).toBeNull();
      expect(screen.queryByTestId("signal-pane"), JSON.stringify(query)).toBeNull();
      expect(screen.getByTestId("group-messages-pane-missing")).toBeTruthy();
      unmount();
    }
  });
});
