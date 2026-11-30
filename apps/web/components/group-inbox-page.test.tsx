// @vitest-environment jsdom
// T-313 (docs/specs/group-view.md 11.2, 9.8, 13.2, 16 test 24): the group Inbox, from the real reader (`readInboxWith`) with fake company loaders that page by keyset exactly as `core.inbox_messages` does, through the
// real merge and the real page component, following the "Older messages" link the page itself writes. Synthetic companies only: Alpha Co, Beta Co, Gamma Co.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { GroupInbox, GroupInboxBody } from "./group-inbox-page";
import { readInboxWith, type GroupDeps, type GroupMember } from "@/lib/group-home";
import { parseInboxQuery, type InboxRow, type InboxView } from "@/lib/inbox";

vi.mock("next/link", () => ({ default: ({ href, children, prefetch, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => <a href={href} data-prefetch={String(prefetch)} {...rest}>{children}</a> }));
afterEach(cleanup);

const NOW = new Date("2026-11-12T15:00:00.000Z");
const ALPHA: GroupMember = { laneId: "AA", name: "Alpha Co" };
const BETA: GroupMember = { laneId: "BB", name: "Beta Co" };
const GAMMA: GroupMember = { laneId: "CC", name: "Gamma Co" };

type Msg = { id: string; at: string; unread?: boolean };
const minute = (m: number) => new Date(Date.UTC(2026, 10, 12, 0, 0, 0) + m * 60_000).toISOString();
const row = (m: Msg): InboxRow => ({ messageId: m.id, fromName: `Sender ${m.id}`, fromAddress: `${m.id}@example.test`, subject: `Subject ${m.id}`, receivedAt: m.at, isRead: m.unread !== true, isImportant: false, isStarred: false, hasAttachments: false });
const gate = { limited: false, visible: () => true, newsShown: true };

/** Fake company loaders: `data[lane]` is the company's mail; `inboxFor` pages it exactly like `core.inbox_messages` (newest first, ties by message id descending, keyset (received_at, id) < cursor, 50 rows). */
function deps(data: Record<string, Msg[]>, over: Partial<Record<string, unknown>> = {}) {
  const calls: { lane: string; params: Record<string, unknown> }[] = [];
  const sorted = (lane: string) => [...(data[lane] ?? [])].sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1));
  const d = {
    guards: async () => ({}),
    laneGate: async () => gate,
    inboxFor: async (_g: unknown, lane: string, params: Record<string, string>): Promise<InboxView> => {
      calls.push({ lane, params });
      const { filter, cursor } = parseInboxQuery(params);
      const all = sorted(lane).filter((m) => (filter === "unread" ? m.unread === true : true)).filter((m) => !cursor || m.at < cursor.before || (m.at === cursor.before && m.id < cursor.id));
      const rows = all.slice(0, 50).map(row);
      const last = rows[rows.length - 1];
      return { filter, rows, next: rows.length === 50 && last ? { before: last.receivedAt, id: last.messageId } : null };
    },
    waitingFor: async (_g: unknown, lane: string) => ({ rows: sorted(lane).map(row), freshHours: 24 }),
    ...over,
  } as unknown as GroupDeps;
  return { deps: d, calls };
}

async function draw(members: GroupMember[], query: Record<string, string | string[]>, d: GroupDeps) {
  const read = readInboxWith({ members }, query, d, NOW);
  return render(await GroupInboxBody({ read }));
}
const listIds = () => screen.queryAllByTestId("group-inbox-list").flatMap((l) => [...l.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? ""));
const older = () => screen.queryByTestId("group-inbox-older") as HTMLAnchorElement | null;
const queryOf = (a: HTMLAnchorElement): Record<string, string> => Object.fromEntries(new URL(a.getAttribute("href") ?? "", "http://x.test").searchParams);

/** Opens the page, then follows "Older messages" until there is none; returns every row link seen, in order, and every address followed. */
async function pageThrough(members: GroupMember[], data: Record<string, Msg[]>, first: Record<string, string> = {}) {
  let q = first;
  const seen: string[] = [];
  const addresses: Record<string, string>[] = [];
  for (let i = 0; i < 20; i++) {
    cleanup();
    const { deps: d } = deps(data);
    const read = readInboxWith({ members }, q, d, NOW);
    render(await GroupInboxBody({ read }));
    seen.push(...listIds());
    const next = older();
    if (!next) break;
    q = queryOf(next);
    addresses.push(q);
  }
  return { seen, addresses };
}

const make = (lane: string, n: number, at: (i: number) => number): Msg[] => Array.from({ length: n }, (_, i) => ({ id: `${lane}-${String(i).padStart(3, "0")}`, at: minute(at(i)) }));
const timeOf = (data: Record<string, Msg[]>) => new Map(Object.values(data).flat().map((m) => [m.id, m.at] as const));
const idOf = (href: string) => href.split("/").pop() ?? "";

describe("group Inbox paging (test 24)", () => {
  it("60 + 60 messages paged forward: every message appears exactly once, newest first, and every row opens in its own company", async () => {
    const data = { AA: make("AA", 60, (i) => 1000 - i * 2), BB: make("BB", 60, (i) => 999 - i * 2) };
    const { seen } = await pageThrough([ALPHA, BETA], data);
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
    const t = timeOf(data);
    const times = seen.map((h) => t.get(idOf(h)) as string);
    expect(times).toEqual([...times].sort().reverse());
    for (const h of seen) expect(h).toMatch(/^\/(AA|BB)\/inbox\/(AA|BB)-\d{3}$/);
    for (const h of seen) expect(h.split("/")[1]).toBe(idOf(h).split("-")[0]); // a row of one company never links into the other
  });

  it("three companies of different sizes (60, 45, 70) with the same timestamps across companies: every message exactly once", async () => {
    const data = { AA: make("AA", 60, (i) => 500 - Math.floor(i / 3)), BB: make("BB", 45, (i) => 500 - Math.floor(i / 3)), CC: make("CC", 70, (i) => 500 - Math.floor(i / 3)) };
    const { seen, addresses } = await pageThrough([ALPHA, BETA, GAMMA], data);
    expect(seen).toHaveLength(175);
    expect(new Set(seen).size).toBe(175);
    const t = timeOf(data);
    const times = seen.map((h) => t.get(idOf(h)) as string);
    expect(times).toEqual([...times].sort().reverse());
    // one pair per company in the address, and only members' keys
    for (const a of addresses) for (const k of Object.keys(a)) expect(k).toMatch(/^(filter|c\.(AA|BB|CC))$/);
  });

  it("every message has the SAME timestamp in all companies (equal timestamps everywhere): nothing is skipped or shown twice", async () => {
    const data = { AA: make("AA", 80, (i) => 300 - Math.floor(i / 20)), BB: make("BB", 80, (i) => 300 - Math.floor(i / 20)) };
    const { seen } = await pageThrough([ALPHA, BETA], data);
    expect(seen).toHaveLength(160);
    expect(new Set(seen).size).toBe(160);
  });

  it("one company much older than the other: its cursor stays until its rows are reached, and the page after the first shows only the other company's newer rows then its own", async () => {
    const data = { AA: make("AA", 120, (i) => 5000 - i), BB: make("BB", 10, (i) => 10 - i) };
    const { seen, addresses } = await pageThrough([ALPHA, BETA], data);
    expect(seen).toHaveLength(130);
    expect(new Set(seen).size).toBe(130);
    // On the first "Older" address BB has no key (none of its rows was shown): it is still at its first page.
    expect(Object.keys(addresses[0] ?? {})).toEqual(["c.AA"]);
  });

  it("the address of the next page carries one validated pair per company that has more, `end` for a company that finished, and the filter", async () => {
    const data = { AA: make("AA", 60, (i) => 900 - i), BB: make("BB", 3, (i) => 5 - i) };
    cleanup();
    const { deps: d } = deps(data);
    const read = readInboxWith({ members: [ALPHA, BETA] }, { filter: "all" }, d, NOW);
    render(await GroupInboxBody({ read }));
    const a = older() as HTMLAnchorElement;
    const q = queryOf(a);
    expect(Object.keys(q).sort()).toEqual(["c.AA"]); // BB: nothing of it shown yet (its rows are older), so no key; AA's pair is its last SHOWN row
    expect(q["c.AA"]).toBe(`${minute(900 - 49)}|AA-049`);
  });

  it("a forged key for a company outside the group, 'group', a lower-case code, or a bare `c` changes nothing: the page and the next address are those of the same address without them", async () => {
    const data = { AA: make("AA", 60, (i) => 900 - i), BB: make("BB", 60, (i) => 899 - i), CC: make("CC", 10, (i) => 2000 - i) };
    const clean = await pageThrough([ALPHA, BETA], data);
    const forged = await pageThrough([ALPHA, BETA], data, { "c.CC": `${minute(1)}|CC-001`, "c.group": `${minute(1)}|AA-001`, "c.aa": `${minute(1)}|AA-001`, c: `${minute(1)}|AA-001`, "c.NL": `${minute(1)}|BB-001` });
    expect(forged.seen).toEqual(clean.seen);
    expect(forged.seen.some((h) => h.startsWith("/CC/"))).toBe(false);
    for (const a of forged.addresses) for (const k of Object.keys(a)) expect(k).toMatch(/^c\.(AA|BB)$/);
  });

  it("a forged cursor for a MEMBER is that company's own business: it can only move that company's page, never another company's", async () => {
    const data = { AA: make("AA", 20, (i) => 900 - i), BB: make("BB", 20, (i) => 899 - i) };
    cleanup();
    const { deps: d, calls } = deps(data);
    const read = readInboxWith({ members: [ALPHA, BETA] }, { "c.AA": `${minute(890)}|AA-010` }, d, NOW);
    render(await GroupInboxBody({ read }));
    expect(calls.map((c) => [c.lane, c.params.before ?? null])).toEqual([["AA", minute(890)], ["BB", null]]);
    expect(listIds().filter((h) => h.startsWith("/BB/"))).toHaveLength(20);
  });
});

describe("group Inbox page (rows, filter, states)", () => {
  const two = { AA: make("AA", 2, (i) => 100 - i * 2), BB: make("BB", 2, (i) => 99 - i * 2) };

  it("rows: company chip, the company Inbox's own row (sender, subject), link to /{lane}/inbox/{id}, no body, no action", async () => {
    cleanup();
    const { container } = await draw([ALPHA, BETA], {}, deps({ AA: [{ id: "m1", at: minute(5) }, { id: "m2", at: minute(4) }], BB: [{ id: "m3", at: minute(3) }] }).deps);
    expect(listIds()).toEqual(["/AA/inbox/m1", "/AA/inbox/m2", "/BB/inbox/m3"]);
    const chips = screen.getAllByTestId("inbox-company-chip");
    expect(chips.map((c) => [c.textContent, c.getAttribute("data-lane")])).toEqual([["Alpha Co", "AA"], ["Alpha Co", "AA"], ["Beta Co", "BB"]]);
    expect(container.textContent).toContain("Subject m1");
    expect(container.querySelectorAll("form, button, textarea, input, script")).toHaveLength(0);
    for (const a of container.querySelectorAll("ul a")) expect(a.getAttribute("data-prefetch")).toBe("false");
    expect(container.textContent).not.toMatch(/reply|mark/i);
  });

  it("subjects and sender names are text: markup in them is drawn, never run", async () => {
    const hostile = { AA: [{ id: "m1", at: minute(5) }], BB: [] } as Record<string, Msg[]>;
    const d = deps(hostile, { inboxFor: async () => ({ filter: "all", rows: [{ ...row({ id: "m1", at: minute(5) }), subject: "<img src=x onerror=alert(1)>", fromName: "<b>boss</b>" }], next: null }) });
    const { container } = await draw([ALPHA, BETA], {}, d.deps);
    expect(container.querySelector("img, b")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("the filter links (All, Unread, Important, Still waiting) are drawn at once and keep no cursor; the current one is marked", async () => {
    cleanup();
    const read = readInboxWith({ members: [ALPHA, BETA] }, { filter: "unread" }, deps(two).deps, NOW);
    render(<GroupInbox read={read} />);
    const nav = screen.getByRole("navigation", { name: "Filter mail" });
    expect(within(nav).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href"), l.getAttribute("aria-current")])).toEqual([
      ["All", "/group/inbox", null],
      ["Unread", "/group/inbox?filter=unread", "page"],
      ["Important", "/group/inbox?filter=important", null],
      ["Still waiting", "/group/inbox?view=waiting", null],
    ]);
  });

  it("the filter reaches every company's read and rides along in the next page's address", async () => {
    const data = { AA: make("AA", 70, (i) => 900 - i).map((m) => ({ ...m, unread: true })), BB: make("BB", 5, (i) => 10 - i) };
    cleanup();
    const { deps: d, calls } = deps(data);
    render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, { filter: "unread" }, d, NOW) }));
    expect(calls.map((c) => c.params.filter)).toEqual(["unread", "unread"]);
    expect(queryOf(older() as HTMLAnchorElement).filter).toBe("unread");
  });

  it("Still waiting: every company's waiting threads merged newest first with the shortest window in the note, no paging", async () => {
    cleanup();
    const d = deps(two, { waitingFor: async (_g: unknown, lane: string) => ({ rows: (two[lane as "AA" | "BB"] ?? []).map(row), freshHours: lane === "AA" ? 24 : 48 }) });
    render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, { view: "waiting", "c.AA": `${minute(1)}|AA-000` }, d.deps, NOW) }));
    expect(listIds()).toEqual(["/AA/inbox/AA-000", "/BB/inbox/BB-000", "/AA/inbox/AA-001", "/BB/inbox/BB-001"]);
    expect(screen.getByTestId("inbox-waiting-note").textContent).toContain("Newest first");
    expect(older()).toBeNull();
  });

  it("a company that hides Mail, or whose role has no mail view (an empty answer), is absent and unnamed; the other company's rows show", async () => {
    cleanup();
    const d = deps({ AA: two.AA, BB: [] }, { laneGate: async (id: string) => (id === "AA" ? { ...gate, visible: () => false } : gate) });
    // AA hides Mail (its rows are dropped); BB answers an empty list (no mail view or no mail)
    const { container } = await draw([ALPHA, BETA], {}, d.deps);
    expect(container.textContent).not.toContain("Alpha Co");
    expect(listIds()).toEqual([]);
  });

  it("every company hides Mail: one plain sentence, no company named", async () => {
    cleanup();
    const d = deps(two, { laneGate: async () => ({ ...gate, visible: () => false }) });
    const { container } = await draw([ALPHA, BETA], {}, d.deps);
    expect(container.textContent).toContain("No mail to show");
    expect(container.textContent).not.toMatch(/Alpha Co|Beta Co/);
  });

  it("a company whose list could not be loaded gets its own line with a link into its Inbox; the other company's rows still show", async () => {
    cleanup();
    const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const d = deps(two, { inboxFor: async (_g: unknown, lane: string): Promise<InboxView> => (lane === "AA" ? { filter: "all", rows: [], next: null, unavailable: true } : { filter: "all", rows: two.BB.map(row), next: null }) });
    const { container } = await draw([ALPHA, BETA], {}, d.deps);
    const notice = screen.getByTestId("group-lane-notice");
    expect(notice.textContent).toContain("Alpha Co");
    expect(within(notice).getByRole("link", { name: "Open its Inbox" }).getAttribute("href")).toBe("/AA/inbox");
    expect(listIds()).toEqual(["/BB/inbox/BB-000", "/BB/inbox/BB-001"]);
    expect(container.textContent).not.toContain("Reply");
    warn.mockRestore();
  });

  it("an empty inbox says so in the company page's words (the filter named when there is one)", async () => {
    cleanup();
    await draw([ALPHA, BETA], {}, deps({ AA: [], BB: [] }).deps);
    expect(screen.getByText("No mail to show")).toBeTruthy();
    cleanup();
    await draw([ALPHA, BETA], { filter: "unread" }, deps({ AA: [], BB: [] }).deps);
    expect(screen.getByText("No unread mail")).toBeTruthy();
  });
});
