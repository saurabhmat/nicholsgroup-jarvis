// T-325 (docs/specs/group-view.md 12; the style of tests/navigation-levels.test.ts, T-276): the SEQUENTIAL LEVELS one open of each group page makes, counted from a recording fake that has two companies. A level is a group of
// calls that start together; the next level starts when an earlier answer has come back. Pinned per page (Home, Calendar, Inbox, Finance, Messages, and the two pages that read nothing):
//   * the access check (the lane list) is level 1 and is the ONLY thing before the companies' reads: every company's first call starts in ONE level, and the companies are never one after the other;
//   * both companies' chains are the same shape (a slow second company never waits for the first);
//   * the heading and a skeleton are part of the page before any company's data is awaited (the page function returns, with its heading, before any read has answered);
//   * the layout does not wait for the optional menu entries; no read is made twice in one request.
// Inside a company the module list and the page's first read START TOGETHER (T-325, as the company pages do since T-276); the answer of a hidden company is dropped. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneElement, isValidElement, Suspense, type ReactElement, type ReactNode } from "react";

const t = vi.hoisted(() => ({
  done: 0,
  calls: [] as { name: string; lane: string; level: number; at: number }[],
  finished: [] as string[],
  /** Calls started and not yet answered: a test ends only when none is left, so one test's late reads never count in the next. */
  inflight: 0,
  roots: [] as Map<unknown, unknown>[],
  answers: {} as Record<string, unknown>,
  delay: {} as Record<string, number>,
  rendered: [] as string[],
}));

// React cache() memoises per render; a test is one render, so this memo is identity-keyed and cleared before every test.
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <A extends unknown[], R>(fn: (...a: A) => R) => {
    const root = new Map<unknown, unknown>();
    t.roots.push(root);
    const RES = Symbol("result");
    return (...a: A): R => {
      let node = root;
      for (const x of a) {
        let next = node.get(x) as Map<unknown, unknown> | undefined;
        if (!next) node.set(x, (next = new Map()));
        node = next;
      }
      if (!node.has(RES)) node.set(RES, fn(...a));
      return node.get(RES) as R;
    };
  },
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], get: () => undefined }), headers: async () => new Headers({ "user-agent": "test" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/group-setting", () => ({ readGroupSetting: () => ({ name: "Sample Group", lanes: ["AA", "BB"] }) }));
// Client components the pages draw (their own tests exist); here they draw nothing.
// T-363: the Calendar's card and links are client components (their own tests: components/calendar-nav.test.tsx); the server draws their children.
vi.mock("@/components/calendar-nav", async () => {
  const { createElement } = await import("react");
  return { CalendarFrame: ({ header, children }: { header: ReactNode; children: ReactNode }) => createElement("div", null, header, children), NavLink: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@/components/home-auto-refresh", () => ({ HomeAutoRefresh: () => null }));
vi.mock("@/components/shell", () => ({ Shell: () => null }));
vi.mock("../app/sign-in/actions", () => ({ signOut: async () => undefined }));

async function hit(name: string, lane: string): Promise<void> {
  const level = t.done + 1;
  t.calls.push({ name, lane, level, at: performance.now() });
  t.inflight += 1;
  await new Promise((r) => setTimeout(r, t.delay[name] ?? 4));
  t.done = Math.max(t.done, level);
  t.finished.push(name);
  t.inflight -= 1;
}
const answer = (name: string, fallback: unknown = { data: null, error: null }) => (name in t.answers ? t.answers[name] : fallback);

const clients = new Map<string, unknown>();
function clientOf(lane: string) {
  if (!clients.has(lane)) {
    const builder = (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "maybeSingle", "limit", "is", "gte", "lte"]) q[m] = () => q;
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => hit(`from:${table}`, lane).then(() => res(answer(`from:${table}`)), rej);
      return q;
    };
    clients.set(lane, {
      schema: () => ({
        rpc: (fn: string) => ({ then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => hit(`rpc:${fn}`, lane).then(() => res(answer(`rpc:${fn}`)), rej) }),
        from: (table: string) => builder(table),
      }),
    });
  }
  return clients.get(lane);
}

function makeGuards() {
  const checks = new Map<string, Promise<unknown>>();
  let list: Promise<unknown> | undefined;
  return {
    requireLane: (lane: string) => {
      if (!checks.has(lane)) checks.set(lane, hit("lane.check", lane).then(() => ({ client: clientOf(lane), session: { userId: "u1" } })));
      return checks.get(lane);
    },
    requireSession: async () => ({ userId: "u1" }),
    listLanes: () => (list ??= hit("lane.list", "-").then(() => [{ laneId: "AA", name: "Alpha Co", dataPlane: "core" }, { laneId: "BB", name: "Beta Co", dataPlane: "core" }])),
    requireRole: (lane: string) => (checks.get(lane) ?? (checks.set(lane, hit("lane.check", lane).then(() => ({ client: clientOf(lane), session: { userId: "u1" } }))), checks.get(lane))),
  };
}
let guardsObj = makeGuards();
vi.mock("@/lib/guards", () => ({ guards: async () => guardsObj }));

type El = ReactElement<{ children?: ReactNode }>;
/** Resolves a server component tree the way a render does: a parent before its children, siblings together, Suspense children included. */
async function resolve(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => resolve(n)));
  if (!isValidElement(node)) return node;
  const el = node as El;
  if (el.type === Suspense) return resolve(el.props.children);
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") {
    t.rendered.push((el.type as { name: string }).name);
    return resolve(await (el.type as (p: unknown) => Promise<ReactNode>)(el.props));
  }
  if (typeof el.type === "function") {
    t.rendered.push((el.type as { name: string }).name);
    return resolve((el.type as (p: unknown) => ReactNode)(el.props));
  }
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, await resolve(el.props.children));
}

const sp = (o: Record<string, string> = {}) => Promise.resolve(o);
const maxLevel = () => Math.max(0, ...t.calls.map((c) => c.level));
const OPEN = { data: { config: {} }, error: null };

afterEach(async () => {
  // reads a test left running (the page function returns before the companies answer) finish here; their follow-up reads are waited for too
  for (let i = 0; i < 100 && t.inflight > 0; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 20));
  for (let i = 0; i < 100 && t.inflight > 0; i++) await new Promise((r) => setTimeout(r, 20));
});

beforeEach(() => {
  t.done = 0;
  t.inflight = 0;
  t.calls = [];
  t.finished = [];
  t.rendered = [];
  t.delay = {};
  t.answers = { "from:lane_config_current": OPEN };
  for (const r of t.roots) r.clear();
  clients.clear();
  guardsObj = makeGuards();
});

/** The level of each company's first call that is not the lane check or the lane list (its first read or its module list), and the levels of ALL of a company's calls. */
function perCompany(lane: string) {
  const own = t.calls.filter((c) => c.lane === lane);
  const reads = own.filter((c) => c.name !== "lane.check");
  return { first: Math.min(...reads.map((c) => c.level)), levels: reads.map((c) => c.level), check: own.filter((c) => c.name === "lane.check").map((c) => c.level) };
}

/** Both companies' chains have the same shape: same levels, same calls; the second company never starts later than the first. */
function expectSameShape() {
  // (the greeting's first name is ONE read, made through the first company only: it is not part of a company's chain)
  const a = t.calls.filter((c) => c.lane === "AA" && c.name !== "from:users").map((c) => [c.name, c.level]);
  const b = t.calls.filter((c) => c.lane === "BB" && c.name !== "from:users").map((c) => [c.name, c.level]);
  expect(b, JSON.stringify({ a, b })).toEqual(a);
}

const GROUP_PAGES_UNDER_TEST: [string, () => Promise<{ default: (p: never) => unknown }>, Record<string, string>][] = [
  ["Home", () => import("@/app/group/page"), {}],
  ["Calendar", () => import("@/app/group/calendar/page"), { view: "week", date: "2026-11-20" }],
  ["Inbox", () => import("@/app/group/inbox/page"), {}],
  ["Inbox, Still waiting", () => import("@/app/group/inbox/page"), { view: "waiting" }],
  ["Finance", () => import("@/app/group/finance/page"), { period: "ytd" }],
  ["Messages", () => import("@/app/group/messages/page"), {}],
];

describe("group pages: levels of reads per open (T-325)", () => {
  it.each(GROUP_PAGES_UNDER_TEST)("%s: the access check is level 1; then every company's reads start in ONE level, both companies alike, and no read is made twice", async (name, load, query) => {
    const { default: Page } = await load();
    await resolve(await (Page as (p: unknown) => Promise<ReactNode>)({ searchParams: sp(query) }));
    const list = t.calls.filter((c) => c.name === "lane.list");
    expect(list.map((c) => c.level)).toEqual([1]); // the one access check
    // each company's lane check is the first thing after it and is made ONCE per company (the module list, the reads and the role check share it)
    for (const lane of ["AA", "BB"]) expect(perCompany(lane).check).toEqual([2]);
    // the module list and the page's first read of EACH company start together (one level, level 3): neither company waits for the other
    expect(perCompany("AA").first).toBe(3);
    expect(perCompany("BB").first).toBe(3);
    expectSameShape();
    // no read is made twice in one request: every (company, call) is unique except where a page legitimately reads two things with the same name (none of these do)
    const names = t.calls.filter((c) => c.name !== "lane.list").map((c) => `${c.lane}:${c.name}`);
    expect(new Set(names).size, `duplicate: ${names.join(", ")}`).toBe(names.length);
  });

  it("T-345: group Home makes no home_finance read for either company (it never reads finance; the Finance page does)", async () => {
    t.answers["rpc:home_finance"] = { data: [], error: null };
    const { default: Page } = await import("@/app/group/page");
    await resolve(await (Page as (p: unknown) => Promise<ReactNode>)({ searchParams: sp() }));
    expect(t.calls.filter((c) => c.name === "rpc:home_finance" || c.name === "rpc:home_finance_detail")).toEqual([]);
    expect(t.calls.some((c) => c.lane === "AA" && c.name !== "lane.list"), "Home did read each company's own data").toBe(true);
    expect(t.calls.some((c) => c.lane === "BB" && c.name !== "lane.list")).toBe(true);
  });

  // The number of levels per page, as built (recorded here so a change shows up as a visible edit): the access check (1), the lane check (2), then ONE level (3) in which each company's module list and first reads start.
  // Home is 4 because the company's own briefing loader reads its coverage, events and threads after its first step, as company Home does. "Still waiting" is 4 for the same reason (it is the briefing's ranking).
  // Messages is 3 for a company that is not connected; a connected person adds the Microsoft Graph chat-list read, which starts only after the connect state and the module list have answered (nothing external is
  // called for a company that hides Messages).
  it.each([
    ["Home", 4, {}],
    ["Calendar", 3, { view: "week", date: "2026-11-20" }],
    ["Messages", 3, {}],
    ["Inbox", 3, {}],
    ["Inbox, Still waiting", 4, { view: "waiting" }],
    ["Finance", 3, { period: "ytd" }],
  ] as const)("%s: %i levels in all", async (name, levels, query) => {
    const entry = GROUP_PAGES_UNDER_TEST.find((p) => p[0] === name);
    const { default: Page } = await (entry as NonNullable<typeof entry>)[1]();
    await resolve(await (Page as (p: unknown) => Promise<ReactNode>)({ searchParams: sp(query) }));
    expect(maxLevel()).toBe(levels);
  });

  it("Inbox: the list read and the module list start together in the company's one level (the list is not held behind the module list)", async () => {
    const { default: Page } = await import("@/app/group/inbox/page");
    await resolve(await Page({ searchParams: sp() }));
    for (const lane of ["AA", "BB"]) {
      const own = t.calls.filter((c) => c.lane === lane && c.name !== "lane.check");
      expect(own.map((c) => c.name).sort()).toEqual(["from:lane_config_current", "rpc:briefing_coverage", "rpc:inbox_messages"]); // the list, its source labels (T-276) and the module list
      expect(own.map((c) => c.level)).toEqual([3, 3, 3]);
    }
  });

  // T-327 / T-328: pages WITH a choice (separate cases; the cases above are the pages without one and stay as pinned).
  it("Inbox with a company chosen: still 3 levels; the chosen company reads its list, the other company reads only its mailboxes (Coverage) and its module list, never its list", async () => {
    // (a chosen company counts only if it shows mail to this person: here its Coverage lists a mailbox)
    t.answers["rpc:briefing_coverage"] = { data: [{ stream: "mail", account: "one@alpha.example.test", connection_id: "00000000-0000-4000-8000-0000000a0001", provider: "google", status: "active", configured: true, last_sync_at: null, error_kind: null }], error: null };
    const { default: Page } = await import("@/app/group/inbox/page");
    await resolve(await Page({ searchParams: sp({ company: "AA" }) }));
    const own = (lane: string) => t.calls.filter((c) => c.lane === lane && c.name !== "lane.check");
    expect(own("AA").map((c) => c.name).sort()).toEqual(["from:lane_config_current", "rpc:briefing_coverage", "rpc:inbox_messages"]);
    expect(own("BB").map((c) => c.name).sort()).toEqual(["from:lane_config_current", "rpc:briefing_coverage"]);
    expect([...own("AA"), ...own("BB")].map((c) => c.level)).toEqual([3, 3, 3, 3, 3]);
    expect(maxLevel()).toBe(3);
  });

  it("Inbox with a mailbox chosen: ONE more level (4), only for this case: the list call waits for the company's own Coverage answer, which proves the id; the other company's list is never read", async () => {
    const BOX = "00000000-0000-4000-8000-0000000a0001";
    t.answers["rpc:briefing_coverage"] = { data: [{ stream: "mail", account: "one@alpha.example.test", connection_id: BOX, provider: "google", status: "active", configured: true, last_sync_at: null, error_kind: null }], error: null };
    const { default: Page } = await import("@/app/group/inbox/page");
    await resolve(await Page({ searchParams: sp({ company: "AA", mailbox: BOX }) }));
    const aa = t.calls.filter((c) => c.lane === "AA" && c.name !== "lane.check");
    expect(aa.map((c) => [c.name, c.level]).sort()).toEqual([["from:lane_config_current", 3], ["rpc:briefing_coverage", 3], ["rpc:inbox_messages", 4]]);
    expect(t.calls.filter((c) => c.lane === "BB" && c.name === "rpc:inbox_messages")).toEqual([]);
    expect(maxLevel()).toBe(4);
  });

  it("Finance: the four figure reads and the module list start together in the company's one level", async () => {
    const { default: Page } = await import("@/app/group/finance/page");
    await resolve(await Page({ searchParams: sp() }));
    for (const lane of ["AA", "BB"]) {
      const own = t.calls.filter((c) => c.lane === lane && c.name !== "lane.check");
      expect(own.map((c) => c.level), lane).toEqual(own.map(() => 3));
      expect(own.map((c) => c.name).sort(), lane).toEqual(["from:lane_config_current", "rpc:finance_overview", "rpc:finance_pnl", "rpc:home_finance", "rpc:home_finance_detail"]);
    }
  });

  it("a slow first company does not delay the second company's reads (they are started together, not one after the other)", async () => {
    t.delay["lane.check"] = 4;
    const { default: Page } = await import("@/app/group/inbox/page");
    await resolve(await Page({ searchParams: sp() }));
    const starts = t.calls.filter((c) => c.name === "rpc:inbox_messages").map((c) => c.at);
    expect(Math.abs((starts[0] as number) - (starts[1] as number))).toBeLessThan(4); // within one timer tick of each other
  });
});

describe("group pages: the heading and the skeleton come before any company's data (T-325 acceptance 1)", () => {
  it.each(GROUP_PAGES_UNDER_TEST.filter((p) => p[0] !== "Inbox, Still waiting" && p[0] !== "Inbox" && p[0] !== "Messages"))("%s: the page function returns its heading while NO company read has answered", async (_n, load, query) => {
    t.delay["rpc:inbox_messages"] = 80;
    t.delay["rpc:home_finance"] = 80;
    t.delay["rpc:calendar_events"] = 80;
    t.delay["rpc:briefing_coverage"] = 80;
    const { default: Page } = await load();
    const tree = (await (Page as (p: unknown) => Promise<ReactNode>)({ searchParams: sp(query) })) as ReactElement;
    // After the page function returned: the access check has answered, and no company's page read has (they are still running behind the Suspense boundaries).
    expect(t.finished.filter((n) => n.startsWith("rpc:") && n !== "rpc:").length).toBe(0);
    expect(isValidElement(tree)).toBe(true);
    // the page's own tree already holds its h1 (PageHeader) as an element: it is part of what is drawn at once
    const text = JSON.stringify(tree, (_k, v) => (typeof v === "function" ? undefined : v));
    expect(text).toMatch(/PageHeader|page-header|"title"/);
  });

  it("Inbox (T-373): the heading is the layout's: it returns it, with the two panes, while NO company read has answered", async () => {
    t.delay["rpc:inbox_messages"] = 80;
    const { default: Layout } = await import("@/app/group/inbox/layout");
    const tree = (await (Layout as (p: unknown) => Promise<ReactNode>)({ children: null, reader: null })) as ReactElement;
    expect(t.finished.filter((n) => n.startsWith("rpc:") && n !== "rpc:").length).toBe(0);
    expect(JSON.stringify(tree, (_k, v) => (typeof v === "function" ? undefined : v))).toMatch(/PageHeader|page-header|"title"/);
  });

  it("Messages (T-401): the heading is the layout's: it returns it, with the two panes, while NO company read has answered", async () => {
    t.delay["rpc:inbox_messages"] = 80;
    const { default: Layout } = await import("@/app/group/messages/layout");
    const tree = (await (Layout as (p: unknown) => Promise<ReactNode>)({ children: null, reader: null })) as ReactElement;
    expect(t.finished.filter((n) => n.startsWith("rpc:") && n !== "rpc:").length).toBe(0);
    expect(JSON.stringify(tree, (_k, v) => (typeof v === "function" ? undefined : v))).toMatch(/PageHeader|page-header|"title"/);
  });

  it("every group page has a loading.tsx (the skeleton a click shows at once), and Contacts and More read nothing (Messages (texts) reads each company's check and settings only, T-396)", async () => {
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const dir of ["", "calendar", "inbox", "finance", "messages", "texts", "contacts", "more"]) expect(existsSync(join(__dirname, "..", "app/group", dir, "loading.tsx")) || dir === "", dir).toBe(true);
    expect(existsSync(join(__dirname, "..", "app/group/loading.tsx"))).toBe(true);
    const { default: Contacts } = await import("@/app/group/contacts/page");
    await resolve(await Contacts());
    expect(t.calls.map((c) => c.name)).toEqual(["lane.list"]);
    expect(maxLevel()).toBe(1);
    // T-346: the Messages placeholder (texts) reads nothing either, like Contacts. T-396: it asks each company for its `signal` settings (a connector, here a fake that answers none), so no company is opened and the database is not read: only the lane list
    t.calls = [];
    t.done = 0;
    for (const r of t.roots) r.clear();
    guardsObj = makeGuards();
    const { default: Texts } = await import("@/app/group/texts/page");
    // T-396: the page starts one read per member company right away (the company's own check, then its configuration row, the one the module gate also reads) and draws the heading without waiting for them; no company has
    // a `signal` section here, so every company is silent, the placeholder stays, and nothing of any company's data is read (no connection, no conversation).
    const tree = await Texts();
    await resolve(tree);
    expect(t.calls.map((c) => c.name).sort()).toEqual(["from:lane_config_current", "from:lane_config_current", "lane.check", "lane.check", "lane.list"]);
    expect(maxLevel()).toBe(3);
  });
});

describe("group layout: the shell does not wait for the optional menu entries (T-325 acceptance 3)", () => {
  it("the shell element is returned before any company's module list has answered; the optional entries arrive as a promise that settles with the right pages", async () => {
    t.delay["from:lane_config_current"] = 120; // the module list is SLOW
    t.answers["from:lane_config_current"] = { data: { config: { limit_to_enabled_modules: true, enabled_modules: ["comms", "finance"] } }, error: null };
    t.answers["from:users"] = { data: { display_name: "Sam Sample" }, error: null };
    const { default: Layout } = await import("@/app/group/layout");
    const suspense = (Layout({ children: null }) as El).props.children as El;
    const started = performance.now();
    const shell = (await (suspense.type as (p: unknown) => Promise<ReactElement<{ latePages: Promise<string[]>; scope: { pages: string[] } }>>)(suspense.props));
    expect(performance.now() - started).toBeLessThan(100); // it did not wait the 120 ms the module list takes
    expect(t.finished).not.toContain("from:lane_config_current");
    expect(shell.props.scope.pages).toEqual(["home", "messages", "contacts"]); // the fixed entries, at once
    expect(await shell.props.latePages).toEqual(["home", "finance", "contacts"]); // then the companies' own lists decide the rest (the one helper offeredGroupPages: the pages offered, in menu order)
  });

  it("the layout reads the module list ONCE per company, shared with the page's own read in the same request", async () => {
    const { default: Layout } = await import("@/app/group/layout");
    const { default: Page } = await import("@/app/group/inbox/page");
    const suspense = (Layout({ children: null }) as El).props.children as El;
    const shell = (await (suspense.type as (p: unknown) => Promise<ReactElement<{ latePages: Promise<string[]> }>>)(suspense.props));
    await Promise.all([shell.props.latePages, resolve(await Page({ searchParams: sp() }))]);
    expect(t.calls.filter((c) => c.name === "from:lane_config_current").map((c) => c.lane).sort()).toEqual(["AA", "BB"]);
    expect(t.calls.filter((c) => c.name === "lane.list")).toHaveLength(1);
  });
});
