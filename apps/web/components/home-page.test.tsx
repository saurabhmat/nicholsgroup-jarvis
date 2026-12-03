// @vitest-environment jsdom
// T-230 B / T-234 part 1 / T-237 part C / T-345: the Home grid. Desktop: attention 2/3 | Today then GovCon news 1/3, Projects; the phone
// reorders the same DOM with CSS `order` (attention, Today, news, projects). Home draws no QuickBooks figure and starts no finance read (T-345, D-102 (a)).
// The phone-only setup banner has a reserved slot while it loads.
// Data comes from lib (mocked here); only structure is checked.
import { cloneElement, isValidElement, Suspense, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { HomeView } from "@/lib/home";

const m = vi.hoisted(() => ({ jobFailures: null as unknown, briefCoverage: [] as unknown[], financeView: false, financeViewReads: 0, detailReads: 0, owner: false, mail: { access: false } as { access: boolean; attention?: unknown[]; more?: number; money?: unknown[]; mailboxOf?: Record<string, string>; sourceOf?: Record<string, { provider: string }> }, gateHold: null as Promise<void> | null, spans: [] as string[], financeReads: 0, replyChecks: [] as unknown[], replyFails: false, coverage: { items: [], unavailable: false } as unknown, view: null as unknown, progress: null as unknown, detail: { state: "no_access" } as unknown, userName: undefined as string | undefined, cookieTz: undefined as string | undefined, briefingTz: [] as string[], freshHours: 48, finance: { state: "not_connected", asOf: null, lastSyncAt: null, connectionStatus: null, cash: { reason: null, total: null, asOf: null, accounts: [], unmapped: 0 }, ar: { reason: null, over30: null, invoices: 0, unmapped: 0 }, pnl: { reason: null, income: null, expenses: null, net: null, start: null, end: null, method: null, partial: false, asOf: null } } as unknown }));
// T-276: React cache() memoises per render; a test is one render, so it is memoised here by argument identity and cleared before every test.
const memo = vi.hoisted(() => ({ roots: [] as Map<unknown, unknown>[] }));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <A extends unknown[], R>(fn: (...a: A) => R) => {
    const root = new Map<unknown, unknown>();
    memo.roots.push(root);
    const RES = Symbol("r");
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
vi.mock("@/lib/lane-page", () => ({ loadLane: async () => ({ laneId: "PKG", name: "Pub K Group", lanes: [], userId: "u1" }) }));
vi.mock("@/lib/guards", () => ({ guards: async () => ({ requireLane: async () => ({ client: {}, session: { userId: "u1" } }), requireRole: async (_l: string, roles: string[]) => { if (m.owner && roles.includes("owner")) return { client: {}, session: { userId: "u1" } }; throw new Error("not admin"); } }) }));
vi.mock("@/app/[laneId]/briefing-actions", () => ({ ensureFreshBriefing: async () => ({ started: false, gate: "not_stale" }), regenerateBriefing: async () => ({ started: false, gate: "not_stale" }), briefingRunState: async () => null }));
vi.mock("@/lib/briefing-setup", () => ({ aiSetupFailure: () => null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "tz" && m.cookieTz ? { value: m.cookieTz } : undefined) }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/lib/briefing", async (orig) => ({
  ...(await orig<typeof import("@/lib/briefing")>()),
  briefingFor: async (_c: unknown, _l: string, _n: Date, tz: string) => (m.briefingTz.push(tz), { viewerTz: "America/New_York", coverage: m.briefCoverage, coverageLine: "Coverage: test.", calendar: { access: false }, mail: m.mail.access ? { attention: [], more: 0, stillWaiting: [], money: [], mailboxOf: {}, ...m.mail } : { access: false }, config: { attention: { fresh_hours: m.freshHours } }, mailboxes: [] }),
}));
vi.mock("@/lib/coverage", async (orig) => ({ ...(await orig<typeof import("@/lib/coverage")>()), coverageFor: async () => m.coverage }));
vi.mock("@/lib/job-failures", async (orig) => ({ ...(await orig<typeof import("@/lib/job-failures")>()), jobFailureBannerFor: async () => m.jobFailures }));
vi.mock("@/lib/timed", () => ({ timed: async <T,>(n: string, f: () => Promise<T>) => (m.spans.push(n), f()) }));
vi.mock("@/lib/onboarding-progress", () => ({
  onboardingFor: async () => m.progress,
}));
vi.mock("@/lib/first-name", async (orig) => ({ ...(await orig<typeof import("@/lib/first-name")>()), firstNameFor: async () => m.userName }));
vi.mock("@/lib/lane-modules", async (orig) => {
  const actual = await orig<typeof import("@/lib/lane-modules")>();
  return { ...actual, laneGate: async (laneId: string) => (await m.gateHold, actual.laneGate(laneId)) };
});
vi.mock("@/lib/reply-microsoft-rows", () => ({
  replyableMicrosoftConnections: async (_d: unknown, _l: string, sourceOf: unknown) => {
    m.replyChecks.push(sourceOf);
    if (m.replyFails) throw new Error("down");
    return new Set<string>(["c-ms"]);
  },
}));
vi.mock("@/lib/home-finance", async (orig) => ({ ...(await orig<typeof import("@/lib/home-finance")>()), homeFinanceFor: async () => (m.financeReads++, m.finance), hasFinanceView: async () => (m.financeViewReads++, m.financeView) }));
vi.mock("@/lib/home-finance-detail", async (orig) => ({ ...(await orig<typeof import("@/lib/home-finance-detail")>()), homeFinanceDetailFor: async () => (m.detailReads++, m.detail) }));
vi.mock("@/lib/home", async (orig) => ({ ...(await orig<typeof import("@/lib/home")>()), homeFor: async () => m.view }));

import { HomePage } from "./home-page";
import { toHomeFinance } from "@/lib/home-finance";
import { toHomeFinanceDetail } from "@/lib/home-finance-detail";

const okRow = {
  state: "ok", as_of: "2026-11-11T20:00:00Z", last_sync_at: "2026-11-11T19:55:00Z", connection_status: "active",
  cash_reason: null, cash_total: 1314.66, cash_as_of: "2026-11-10T20:00:00Z", cash_accounts: [], cash_unmapped: 0,
  ar_reason: null, ar_over_30: 160.25, ar_invoices: 3, ar_unmapped: 0,
  pnl_reason: null, pnl_income: 500, pnl_expenses: 200, pnl_net: 300, pnl_start: "2026-11-01", pnl_end: "2026-11-11", pnl_method: "accrual", pnl_partial: false, pnl_as_of: "2026-11-11T20:00:00Z",
};
const allFeeds = [{ provider: "quickbooks", status: "active" }, { provider: "stripe", status: "active" }, { provider: "ghl", status: "active" }];

const view = (over: Partial<HomeView> = {}): HomeView => ({ calendar: "not_connected", meetings: [], upcoming: [], feeds: [], unreadImportant: null, attention: [], ...over });

type El = ReactElement<{ children?: ReactNode; fallback?: ReactNode; actions?: ReactNode; title?: ReactNode }>;
/** Server components are async functions, which a client render cannot run: resolve them (and their Suspense children) up front. Fallbacks are collected. */
async function resolve(node: ReactNode, fallbacks: ReactNode[]): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((n) => resolve(n, fallbacks)));
  if (!isValidElement(node)) return node;
  const el = node as El;
  if (el.type === Suspense) {
    fallbacks.push(el.props.fallback);
    return resolve(el.props.children, fallbacks);
  }
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") {
    return resolve(await (el.type as (p: unknown) => Promise<ReactNode>)(el.props), fallbacks);
  }
  // PageHeader's `actions` is a prop, not children: resolve it too (the status dot lives there).
  const actions = el.props.actions;
  const title = el.props.title;
  const extra = actions === undefined && title === undefined ? undefined : { ...(actions === undefined ? {} : { actions: await resolve(actions, fallbacks) }), ...(title === undefined ? {} : { title: await resolve(title, fallbacks) }) };
  if (el.props.children === undefined) return extra ? cloneElement(el, extra) : el;
  return cloneElement(el, extra, await resolve(el.props.children, fallbacks));
}

async function draw() {
  for (const r of memo.roots) r.clear(); // each draw is one render (one request): nothing is shared between two draws in a test
  const fallbacks: ReactNode[] = [];
  render(<>{await resolve(await HomePage({ params: Promise.resolve({ laneId: "PKG" }) }), fallbacks)}</>);
  return fallbacks;
}
const defaultFinance = m.finance;
const defaultDetail = m.detail;
// The greeting follows the clock (T-240): fix it at 9:00 AM Eastern so the tests do not depend on when they run.
beforeEach(() => {
  for (const r of memo.roots) r.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-11T14:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  m.finance = defaultFinance;
  m.detail = defaultDetail;
  m.userName = undefined;
  m.cookieTz = undefined;
  m.briefingTz = [];
  m.freshHours = 48;
  m.progress = null;
  m.owner = false;
  m.financeView = false;
  m.mail = { access: false };
  m.coverage = { items: [], unavailable: false };
  m.briefCoverage = [];
  m.jobFailures = null;
  m.gateHold = null;
  m.financeReads = 0;
  m.financeViewReads = 0;
  m.detailReads = 0;
  m.replyChecks = [];
  m.replyFails = false;
});

describe("Home display zone (T-237 polish)", () => {
  it("reads and shows everything in America/New_York even when the browser reports another zone (the cookie is not used on Home)", async () => {
    m.cookieTz = "Asia/Tokyo";
    m.view = view();
    await draw();
    expect(m.briefingTz.length).toBeGreaterThan(0);
    expect(new Set(m.briefingTz)).toEqual(new Set(["America/New_York"]));
  });
});

describe("Home layout (T-234 part 1)", () => {
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("desktop order: attention | calendar and news (right column), Projects; the grid items are placed explicitly from md (rows as T-345 1.3)", async () => {
    m.view = view({ feeds: allFeeds as HomeView["feeds"] });
    await draw();
    const grid = screen.getByTestId("home-grid");
    expect(grid.className).toMatch(/md:grid-cols-3/);
    expect(grid.className).toContain("md:grid-rows-[auto_auto_auto_1fr_auto]");
    const attentionSlot = screen.getByTestId("home-attention-slot");
    const calendarSlot = screen.getByTestId("home-calendar-slot");
    const newsSlot = screen.getByTestId("home-news-slot");
    const projectsSlot = screen.getByTestId("home-projects-slot");
    // DOM = desktop reading order
    const order = [attentionSlot, calendarSlot, newsSlot, projectsSlot];
    order.forEach((el, i) => {
      const prev = order[i - 1];
      if (prev) expect(follows(prev, el)).toBe(true);
    });
    expect(attentionSlot.className).toMatch(/md:col-span-2/);
    expect(attentionSlot.className).toMatch(/md:row-span-3/);
    expect(attentionSlot.className).toMatch(/md:row-start-2/);
    expect(calendarSlot.className).toMatch(/md:col-start-3/);
    expect(calendarSlot.className).toMatch(/md:row-start-2/);
    expect(newsSlot.className).toMatch(/md:col-start-3/);
    expect(newsSlot.className).toMatch(/md:row-start-3/);
    expect(projectsSlot.className).toMatch(/md:row-start-5/);
    // No empty band: the news and Tasks slots hide when empty, as the alerts slot does.
    expect(newsSlot.className).toMatch(/empty:hidden/);
    expect(projectsSlot.className).toMatch(/empty:hidden/);
    expect(within(attentionSlot).getByRole("region", { name: "Needs your attention" })).toBeTruthy();
    const today = within(calendarSlot).getByRole("region", { name: "Today's calendar" });
    // T-237 part E: the visible heading is "Today" with an "Eastern time" note; the region keeps its accessible name.
    expect(within(today).getByRole("heading", { name: "Today" })).toBeTruthy();
    expect(within(today).getByText("Eastern time")).toBeTruthy();
    const next7 = within(calendarSlot).getByTestId("next-7-days");
    expect(today.contains(next7)).toBe(true); // the footer row of the Today card
    expect(next7.getAttribute("data-open")).toBe("false"); // collapsed by default
    expect(within(newsSlot).getByRole("region", { name: "GovCon news" })).toBeTruthy(); // slim "off" card here too
    expect(newsSlot.textContent).toContain("GovCon news is off");
    expect(within(projectsSlot).getByRole("region", { name: "Tasks at a glance" })).toBeTruthy();
  });

  it("phone order by CSS `order` classes on the one DOM: attention, Today, news, Tasks", async () => {
    m.view = view({ feeds: allFeeds as HomeView["feeds"] });
    await draw();
    const ord = (id: string) => Number(/(?:^|\s)order-(\d)(?:\s|$)/.exec(screen.getByTestId(id).className)?.[1] ?? "0");
    const ids = ["home-attention-slot", "home-calendar-slot", "home-news-slot", "home-projects-slot"];
    expect(ids.map(ord)).toEqual([1, 2, 3, 4]);
    for (const id of ids) expect(screen.getByTestId(id).className).toMatch(/md:order-none/);
    // the removed slots are not there at all
    expect(screen.queryByTestId("home-kpi-slot")).toBeNull();
    expect(screen.queryByTestId("home-finance-slot")).toBeNull();
    // nothing is rendered twice
    expect(screen.getAllByRole("region", { name: "Needs your attention" })).toHaveLength(1);
  });

  it("T-345: Home shows no QuickBooks figure and starts no finance read, whatever the finance reads would answer", async () => {
    // Synthetic rows that WOULD draw tiles and a Finance section if Home still read them.
    const synthetic = { ...okRow, cash_total: 12345.67, ar_over_30: 2345.67, pnl_net: 45.67 };
    m.finance = toHomeFinance([synthetic]);
    m.detail = toHomeFinanceDetail([{ state: "ok", as_of: "2026-11-11T20:00:00Z", bills_due_14_total: 345.67, bills_due_14_count: 2, aging: [], oldest: [], unmapped_invoices: 0, unmapped_bills: 0 }]);
    m.view = view({ feeds: allFeeds as HomeView["feeds"] });
    m.owner = true;
    await draw();
    for (const id of ["kpi-tile", "qb-strip", "kpi-connect", "home-kpis", "home-finance", "home-kpi-slot", "home-finance-slot"]) expect(screen.queryAllByTestId(id), id).toHaveLength(0);
    const text = document.body.textContent ?? "";
    for (const amount of ["12345.67", "12,345.67", "2345.67", "2,345.67", "345.67", "45.67"]) expect(text, amount).not.toContain(amount);
    for (const words of [/book balance/i, /Key figures/, /QuickBooks is not connected/, /Connect it to see cash/]) expect(text).not.toMatch(words);
    expect([m.financeReads, m.detailReads, m.financeViewReads]).toEqual([0, 0, 0]);
    // an outage never starts the finance-view check from Home either
    cleanup();
    m.finance = { state: "unavailable" };
    m.detail = { state: "unavailable" };
    await draw();
    expect([m.financeReads, m.detailReads, m.financeViewReads]).toEqual([0, 0, 0]);
    expect(m.spans).not.toContain("load.home_finance");
    expect(m.spans).not.toContain("load.home_finance_detail");
  });

  it("T-240: the section note says 'Top 5 from the last 2 days' (the configured window), never 'metadata only'", async () => {
    m.view = view();
    await draw();
    const region = screen.getByRole("region", { name: "Needs your attention" });
    expect(region.textContent).toContain("Top 5 from the last 2 days");
    expect(document.body.textContent).not.toMatch(/metadata only/i);
    cleanup();
    m.freshHours = 72;
    await draw();
    expect(screen.getByRole("region", { name: "Needs your attention" }).textContent).toContain("Top 5 from the last 3 days");
    cleanup();
    m.freshHours = 12;
    await draw();
    expect(screen.getByRole("region", { name: "Needs your attention" }).textContent).toContain("Top 5 from the last 12 hours");
  });

  it("T-240: the greeting follows Eastern time of day, not the server's or viewer's zone", async () => {
    m.view = view();
    vi.setSystemTime(new Date("2026-11-11T18:00:00Z")); // 1:00 PM Eastern
    await draw();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Good afternoon");
    cleanup();
    vi.setSystemTime(new Date("2026-11-11T22:00:00Z")); // 5:00 PM Eastern
    m.userName = "Dana";
    await draw();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Good evening, Dana");
  });

  it("the heading says 'Good morning' with the profile's first name when there is one, else plain 'Good morning'", async () => {
    m.view = view();
    await draw();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Good morning");
    cleanup();
    m.userName = "Dana";
    await draw();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Good morning, Dana");
    expect(screen.getByRole("link", { name: "Ask Jarvis" })).toBeTruthy();
  });

  it("the briefing, Money and Coverage cards are gone from Home; the briefing's summary lives inside 'Needs your attention'", async () => {
    m.view = view();
    await draw();
    expect(screen.queryByRole("region", { name: "Today's briefing" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Money" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Coverage" })).toBeNull();
    expect(screen.queryByTestId("coverage-strip")).toBeNull();
    expect(screen.queryByTestId("coverage-line")).toBeNull();
    const attention = screen.getByRole("region", { name: "Needs your attention" });
    expect(within(attention).getByTestId("ai-briefing")).toBeTruthy();
  });

  it("the header sync status shows when a source is connected, inside the header, linking to Settings -> Connections; nothing with no source", async () => {
    m.view = view();
    await draw();
    expect(screen.queryByTestId("coverage-dot")).toBeNull(); // no source connected: nothing in the header
    cleanup();
    m.coverage = { items: [{ stream: "mail", account: "a@pubk.test", connectionId: "c", provider: "google", status: "active", configured: true, lastSyncAt: null, errorKind: null, state: "stale", reason: "Not synced yet." }], unavailable: false };
    await draw();
    const dot = screen.getByTestId("coverage-dot");
    expect(dot.closest("header")).toBeTruthy();
    expect(dot.getAttribute("href")).toBe("/PKG/settings#connections");
    expect(dot.textContent).toContain("Mail not synced yet");
    expect(dot.getAttribute("aria-label")).toMatch(/Mail not synced yet/);
    expect(screen.queryByTestId("home-sync-now")).toBeNull(); // not owner or admin in this mock
  });

  it("T-238 E: the failed-function banner shows on Home when the loader returns items (owner/admin only; null for everyone else), and not otherwise", async () => {
    m.view = view();
    await draw();
    expect(screen.queryByTestId("job-failure-banner")).toBeNull();
    cleanup();
    m.jobFailures = [{ functionId: "conn-sync.mail", name: "Mail sync", failures: 3, since: "2026-11-13T14:15:00Z", detail: null }];
    await draw();
    expect(screen.getByTestId("job-failure-banner").textContent).toMatch(/Mail sync has failed 3 times in a row since .* ET\./);
    expect(screen.getByTestId("job-failure-settings-link").getAttribute("href")).toBe("/PKG/settings#connections");
  });

  it("T-238 F: one plain line in the summary card when mail data is older than 24 hours, none when fresh", async () => {
    const src = (stream: string, lastSyncAt: string) => ({ stream, account: `${stream}@pubk.test`, connectionId: `c-${stream}`, provider: "google", status: "active", configured: true, lastSyncAt, errorKind: null, state: "ok", reason: null });
    m.view = view();
    m.briefCoverage = [src("mail", new Date(Date.now() - 5 * 60_000).toISOString()), src("calendar", new Date(Date.now() - 5 * 60_000).toISOString())];
    await draw();
    expect(screen.queryByTestId("stale-data-line")).toBeNull();
    cleanup();
    m.briefCoverage = [src("mail", new Date(Date.now() - 26 * 3_600_000).toISOString()), src("calendar", new Date(Date.now() - 5 * 60_000).toISOString())];
    await draw();
    expect(screen.getAllByTestId("stale-data-line")).toHaveLength(1);
    expect(screen.getByTestId("stale-data-line").textContent).toMatch(/^Mail was last synced 26 hours ago, so this summary may miss newer email\.$/);
    expect(screen.getByTestId("stale-data-line").closest("[data-testid=ai-briefing]")).toBeTruthy();
  });

  it("cards use the shared card look: 12px radius token, subtle shadow", async () => {
    m.view = view();
    await draw();
    for (const el of [screen.getByRole("region", { name: "Needs your attention" }), screen.getByRole("region", { name: "GovCon news" })]) {
      expect(el.className).toMatch(/rounded-card/);
      expect(el.className).toMatch(/shadow-card/);
    }
  });

  it("the setup banner's Suspense slot is reserved while it loads (phone only) and the banner has the same height", async () => {
    m.view = view();
    m.progress = { done: 2, total: 10 };
    const fallbacks = await draw();
    const slot = fallbacks.map((f) => (isValidElement(f) ? (f as ReactElement<{ "data-testid"?: string; className?: string }>) : null)).find((f) => f?.props["data-testid"] === "setup-banner-slot");
    expect(slot?.props.className).toMatch(/md:hidden/);
    expect(slot?.props.className).toMatch(/h-\[3\.25rem\]/);
    expect(screen.getByTestId("onboarding-banner").className).toMatch(/h-\[3\.25rem\]/);
  });

  it("the streaming fallback of the cards has the same grid as the page (2/3 + 1/3, no KPI bar, two slim blocks)", async () => {
    m.view = view();
    const fallbacks = await draw();
    cleanup();
    const skeleton = fallbacks.find((f) => isValidElement(f) && (f.type as { name?: string }).name === "HomeSkeleton");
    expect(skeleton).toBeTruthy();
    render(<>{skeleton}</>);
    const root = screen.getByTestId("card-skeleton");
    expect(root.querySelector(".lg\\:grid-cols-5")).toBeNull();
    expect(screen.queryByTestId("kpi-skeleton")).toBeNull();
    expect(root.querySelectorAll(".h-10")).toHaveLength(0);
    expect(root.querySelectorAll(".lg\\:grid-cols-3")).toHaveLength(1);
    const row3 = screen.getByTestId("news-skeleton-row");
    expect(row3.className).toMatch(/\bmd:grid-cols-2\b/);
    expect(row3.className).not.toMatch(/lg:grid-cols-3/);
    expect([...row3.children].every((c) => /\bh-12\b/.test(c.className))).toBe(true);
  });
});

describe("the automatic summary controls (T-235 part 1)", () => {
  it("shown to the owner who has mail access; hidden without mail access (no auto-run without sources) and for a non-owner", async () => {
    m.view = view();
    m.owner = true;
    m.mail = { access: true };
    await draw();
    expect(screen.getByTestId("briefing-menu-button")).toBeTruthy();
    cleanup();
    m.mail = { access: false };
    await draw();
    expect(screen.queryByTestId("briefing-menu-button")).toBeNull();
    cleanup();
    m.owner = false;
    m.mail = { access: true };
    await draw();
    expect(screen.queryByTestId("briefing-menu-button")).toBeNull();
  });
});

describe("faster navigation (T-276)", () => {
  it("the header is returned once the lane check has answered: the module list is not awaited there", async () => {
    m.view = view();
    m.gateHold = new Promise<void>(() => undefined); // the module list never answers
    const page = await Promise.race([HomePage({ params: Promise.resolve({ laneId: "PKG" }) }), new Promise<"slow">((r) => setTimeout(() => r("slow"), 300))]);
    expect(page).not.toBe("slow");
  });

  it("the Microsoft reply check starts for an owner with a Microsoft row, never for Google-only rows, and a failed check leaves the rows drawn without Microsoft Reply", async () => {
    m.view = view();
    m.owner = true;
    m.mail = { access: true, sourceOf: { "c-g": { provider: "google" } } };
    await draw();
    expect(m.replyChecks).toEqual([]);
    cleanup();
    m.mail = { access: true, sourceOf: { "c-ms": { provider: "microsoft" }, "c-g": { provider: "google" } } };
    await draw();
    expect(m.replyChecks).toHaveLength(1);
    expect(m.spans).toContain("load.microsoft_reply"); // T-276: a timing span, so a hosted measurement shows it
    cleanup();
    m.replyChecks = [];
    m.replyFails = true;
    await draw();
    expect(m.replyChecks).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Needs your attention" })).toBeTruthy();
    cleanup();
    m.replyChecks = [];
    m.owner = false; // a viewer who cannot reply has nothing to check
    await draw();
    expect(m.replyChecks).toEqual([]);
  });
});

describe("Microsoft Reply after the check (T-276 review)", () => {
  it("a successful check lets the Microsoft row reply; a failed check leaves the fixed note (fail closed)", async () => {
    const row = { key: "c-ms:ms-1", kind: "priority" as const, reason: "Priority sender, unread", flags: { vip: true, money: null, deadline: false, waitingOnYou: false }, replyable: true, thread: { threadKey: "t1", fromAddress: "dana@acme.example.test", fromName: "Dana", subject: "Board deck", receivedAt: "2026-11-11T13:00:00Z", labels: ["INBOX"], isImportant: false, lastIsOwner: false, ownerReplied: false, unreadCount: 1, inboundCount: 1, connectionId: "c-ms", messageId: "ms-1", sourceUrl: null } };
    m.view = view();
    m.owner = true;
    m.mail = { access: true, attention: [row], more: 0, sourceOf: { "c-ms": { provider: "microsoft", account: "a@pubk.test" } } } as typeof m.mail;
    await draw();
    expect(screen.getByTestId("attention-reply")).toBeTruthy();
    expect(screen.queryByTestId("attention-reply-unavailable")).toBeNull();
    cleanup();
    m.replyFails = true;
    await draw();
    expect(screen.queryByTestId("attention-reply")).toBeNull();
    expect(screen.getByTestId("attention-reply-unavailable")).toBeTruthy();
  });
});
