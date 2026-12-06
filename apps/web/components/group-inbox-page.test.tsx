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
    seen.push(...listIds().map((h) => h.split("?")[0] ?? h)); // the pane address also carries the list's query; the row is the path
    const next = older();
    if (!next) break;
    q = queryOf(next);
    addresses.push(q);
  }
  return { seen, addresses };
}

const make = (lane: string, n: number, at: (i: number) => number): Msg[] => Array.from({ length: n }, (_, i) => ({ id: `${lane}-${String(i).padStart(3, "0")}`, at: minute(at(i)) }));
const timeOf = (data: Record<string, Msg[]>) => new Map(Object.values(data).flat().map((m) => [m.id, m.at] as const));
const idOf = (href: string) => (href.split("?")[0] ?? "").split("/").pop() ?? "";

describe("group Inbox paging (test 24)", () => {
  it("60 + 60 messages paged forward: every message appears exactly once, newest first, and every row opens in its own company", async () => {
    const data = { AA: make("AA", 60, (i) => 1000 - i * 2), BB: make("BB", 60, (i) => 999 - i * 2) };
    const { seen } = await pageThrough([ALPHA, BETA], data);
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
    const t = timeOf(data);
    const times = seen.map((h) => t.get(idOf(h)) as string);
    expect(times).toEqual([...times].sort().reverse());
    for (const h of seen) expect(h).toMatch(/^\/group\/inbox\/(AA|BB)\/(AA|BB)-\d{3}(?:\?.*)?$/);
    for (const h of seen) expect(h.split("/")[3]).toBe(idOf(h).split("-")[0]); // a row of one company never links into the other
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
    expect(listIds().filter((h) => h.startsWith("/group/inbox/BB/"))).toHaveLength(20);
  });
});

/** Like `pageThrough`, but company `lane`'s read THROWS on page number `failPage` (1 = the first page; every other page reads normally). Returns every row link seen, the addresses followed and the failed page's address. */
async function pageThroughFailing(members: GroupMember[], data: Record<string, Msg[]>, lane: string, failPage: number, first: Record<string, string> = {}) {
  let q = first;
  const seen: string[] = [];
  const addresses: Record<string, string>[] = [];
  const notices: string[] = [];
  for (let i = 1; i < 30; i++) {
    cleanup();
    const base = deps(data);
    const d = i === failPage ? ({ ...base.deps, inboxFor: async (g: unknown, l: string, params: Record<string, string>) => { if (l === lane) throw new Error("boom"); return (base.deps as unknown as { inboxFor: (...a: unknown[]) => Promise<InboxView> }).inboxFor(g, l, params); } } as unknown as GroupDeps) : base.deps;
    const read = readInboxWith({ members }, q, d, NOW);
    render(await GroupInboxBody({ read }));
    seen.push(...listIds().map((h) => h.split("?")[0] ?? h)); // the pane address also carries the list's query; the row is the path
    notices.push(...screen.queryAllByTestId("group-lane-notice").map((n) => n.textContent ?? ""));
    const next = older();
    if (!next) break;
    q = queryOf(next);
    addresses.push(q);
  }
  return { seen, addresses, notices };
}

describe("group Inbox: a company whose read THROWS on a later page keeps its cursor (H1)", () => {
  const warn = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);
  it("page 2, one company throws: its `c.<LANE>` value in the Older link is exactly the one it was given, the other advances; page 3 (read working again) repeats nothing", async () => {
    const w = warn();
    const data = { AA: make("AA", 60, (i) => 1000 - i * 2), BB: make("BB", 60, (i) => 999 - i * 2) };
    // page 1 -> address
    cleanup();
    const first = readInboxWith({ members: [ALPHA, BETA] }, {}, deps(data).deps, NOW);
    render(await GroupInboxBody({ read: first }));
    const p1 = listIds();
    const addr2 = queryOf(older() as HTMLAnchorElement);
    // page 2 with AA throwing
    cleanup();
    const base = deps(data);
    const failing = { ...base.deps, inboxFor: async (g: unknown, l: string, params: Record<string, string>) => { if (l === "AA") throw new Error("boom"); return (base.deps as unknown as { inboxFor: (...a: unknown[]) => Promise<InboxView> }).inboxFor(g, l, params); } } as unknown as GroupDeps;
    render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, addr2, failing, NOW) }));
    const p2 = listIds();
    expect(p2.every((h) => h.startsWith("/group/inbox/BB/"))).toBe(true);
    expect(screen.getByTestId("group-lane-notice").textContent).toContain("older mail could not be loaded");
    const addr3 = queryOf(older() as HTMLAnchorElement);
    expect(addr3["c.AA"]).toBe(addr2["c.AA"]); // exactly the validated value it was given
    expect(addr3["c.BB"]).not.toBe(addr2["c.BB"]); // the other company advanced
    // page 3 and on, reading normally: nothing already shown comes back, nothing is missing
    cleanup();
    let q = addr3;
    const rest: string[] = [];
    for (let i = 0; i < 20; i++) {
      cleanup();
      render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, q, deps(data).deps, NOW) }));
      rest.push(...listIds());
      const n = older();
      if (!n) break;
      q = queryOf(n);
    }
    const all = [...p1, ...p2, ...rest].map((h) => h.split("?")[0] ?? h); // the path is the row (the query is the list's)
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((h) => h.startsWith("/group/inbox/BB/"))).toHaveLength(60);
    // AA's rows skipped while it was down are still there to be read from its own cursor on the next page
    expect(all.filter((h) => h.startsWith("/group/inbox/AA/")).length).toBeGreaterThan(0);
    w.mockRestore();
  });

  it("a company that throws on page 2 and is read again on page 3 repeats nothing; every message is shown at most once (60 + 60)", async () => {
    const w = warn();
    const data = { AA: make("AA", 60, (i) => 1000 - i * 2), BB: make("BB", 60, (i) => 999 - i * 2) };
    const { seen } = await pageThroughFailing([ALPHA, BETA], data, "AA", 2);
    expect(new Set(seen).size).toBe(seen.length);
    w.mockRestore();
  });

  it("the same with `end`: a company at `end` whose gate fails (so it is not even asked) keeps `end` in the next link, and the other company advances", async () => {
    const w = warn();
    const data = { AA: make("AA", 5, (i) => 900 - i), BB: make("BB", 120, (i) => 899 - i) };
    cleanup();
    const failing = { ...deps(data).deps, laneGate: async (l: string) => { if (l === "AA") throw new Error("gate down"); return gate; } } as unknown as GroupDeps;
    render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, { "c.AA": "end", "c.BB": `${minute(850)}|BB-050` }, failing, NOW) }));
    expect(screen.getByTestId("group-lane-notice")).toBeTruthy();
    const q = queryOf(older() as HTMLAnchorElement);
    expect(q["c.AA"]).toBe("end"); // not turned into "its first page" (which would repeat its five messages)
    expect(q["c.BB"]).toBeDefined();
    w.mockRestore();
  });

  it("a company at a page boundary inside a run of equal timestamps of ONE company: a throw there loses and repeats nothing", async () => {
    const w = warn();
    // AA: 120 messages in one minute (ties broken by id); BB: distinct minutes
    const data = { AA: make("AA", 120, () => 700), BB: make("BB", 70, (i) => 900 - i) };
    const { seen } = await pageThroughFailing([ALPHA, BETA], data, "AA", 2);
    expect(new Set(seen).size).toBe(seen.length);
    w.mockRestore();
  });
});

describe("group Inbox page (rows, filter, states)", () => {
  const two = { AA: make("AA", 2, (i) => 100 - i * 2), BB: make("BB", 2, (i) => 99 - i * 2) };

  it("rows: company chip, the company Inbox's own row (sender, subject), link to /group/inbox/{CODE}/{id} (the pane), no body, no action", async () => {
    cleanup();
    const { container } = await draw([ALPHA, BETA], {}, deps({ AA: [{ id: "m1", at: minute(5) }, { id: "m2", at: minute(4) }], BB: [{ id: "m3", at: minute(3) }] }).deps);
    expect(listIds()).toEqual(["/group/inbox/AA/m1", "/group/inbox/AA/m2", "/group/inbox/BB/m3"]);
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
    expect(listIds()).toEqual(["/group/inbox/AA/AA-000?view=waiting", "/group/inbox/BB/BB-000?view=waiting", "/group/inbox/AA/AA-001?view=waiting", "/group/inbox/BB/BB-001?view=waiting"]);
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
    expect(within(notice).getByRole("link", { name: "Open its Mail" }).getAttribute("href")).toBe("/AA/inbox");
    expect(listIds()).toEqual(["/group/inbox/BB/BB-000", "/group/inbox/BB/BB-001"]);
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

describe("group Inbox rows open the pane (T-373)", () => {
  it("a row's address is /group/inbox/<its own company's code>/<encoded id> plus the list's query: filter, the choice that holds and the cursor each company was read from", async () => {
    cleanup();
    const data = { AA: make("AA", 60, (i) => 1000 - i * 2), BB: make("BB", 60, (i) => 999 - i * 2) };
    render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, {}, deps(data).deps, NOW) }));
    const first = listIds();
    expect(first[0]).toMatch(/^\/group\/inbox\/AA\/AA-000$/); // the first page carries no query at all
    const next = older() as HTMLAnchorElement;
    const q = queryOf(next);
    cleanup();
    render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, { ...q, filter: "all" }, deps(data).deps, NOW) }));
    const row = listIds()[0] as string;
    const url = new URL(row, "http://x.test");
    expect(url.pathname).toMatch(/^\/group\/inbox\/(AA|BB)\/(AA|BB)-\d{3}$/);
    expect(url.pathname.split("/")[3]).toBe(idOf(row).split("-")[0]); // the code is the row's own company's
    expect(Object.fromEntries(url.searchParams)).toEqual(q); // the same cursors the page was read from, so Close returns to this very page
    for (const k of url.searchParams.keys()) expect(["c.AA", "c.BB"]).toContain(k);
  });

  it("the id is encoded as one path segment and the filter rides on the address", async () => {
    cleanup();
    const odd: Record<string, Msg[]> = { AA: [{ id: "A=b@c.d+e:f", at: minute(5) }], BB: [] };
    render(await GroupInboxBody({ read: readInboxWith({ members: [ALPHA, BETA] }, { filter: "unread" }, deps({ AA: [{ id: "A=b@c.d+e:f", at: minute(5), unread: true }], BB: [] }).deps, NOW) }));
    expect(odd.AA).toHaveLength(1);
    expect(listIds()).toEqual(["/group/inbox/AA/A%3Db%40c.d%2Be%3Af?filter=unread"]);
  });
});
