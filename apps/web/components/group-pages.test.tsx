// @vitest-environment jsdom
// T-307 (spec 10.4, 11.5, 16 tests 2, 4, 21): the group pages as they render. Each page awaits loadGroup (mocked here: the access check itself is tests/group-page.test.ts).
// Synthetic names only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

const loadGroup = vi.fn();
// `isLoadedGroup` is the real check's stand-in here (the real one is proved in lib/group-home.test.ts): these tests pass their own GROUP object, which stands for what loadGroup returned.
vi.mock("@/lib/group-page", () => ({ loadGroup: () => loadGroup(), isLoadedGroup: () => true }));
const firstNameFor = vi.fn();
vi.mock("@/lib/first-name", () => ({ firstNameFor: (...a: unknown[]) => firstNameFor(...a) }));
vi.mock("@/lib/guards", () => ({ guards: async () => ({ marker: "guards" }) }));
// The page starts one read per member through readBriefings (proved in lib/group-home.test.ts); here it answers "nothing readable" for every member.
const readBriefings = vi.fn();
const readApprovals = vi.fn();
const readCalendars = vi.fn();
const readMessages = vi.fn();
const readSignal = vi.fn();
const readGroupModules = vi.fn();
const readInbox = vi.fn();
const readFinancePage = vi.fn();
vi.mock("@/lib/group-home", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/group-home")>()),
  readBriefings: (...a: unknown[]) => readBriefings(...a),
  readApprovals: (...a: unknown[]) => readApprovals(...a),
  readCalendars: (...a: unknown[]) => readCalendars(...a),
  readMessages: (...a: unknown[]) => readMessages(...a),
  readSignal: (...a: unknown[]) => readSignal(...a),
  readGroupModules: (...a: unknown[]) => readGroupModules(...a),
  readInbox: (...a: unknown[]) => readInbox(...a),
  readFinancePage: (...a: unknown[]) => readFinancePage(...a),
}));
// T-312 / T-315: the two new sections are async server components, tested on their own (group-calendar-page.test.tsx, group-messages-page.test.tsx); here a stub records what each was given.
const calendarProps = vi.fn();
const messagesProps = vi.fn();
vi.mock("@/components/group-calendar-page", () => ({ GroupCalendar: (p: { read: unknown }) => (calendarProps(p), <section data-testid="stub-calendar" aria-label="Calendar" />) }));
vi.mock("@/components/group-messages-all", () => ({ GroupMessagesAll: (p: { reads: unknown; query: unknown }) => (messagesProps(p), <section data-testid="stub-messages" aria-label="Messages" />) }));
// The sections are async server components; here a stub records what each was given (each is tested on its own: group-home-*.test.tsx).
// T-313 / T-314: the Inbox and Finance bodies are async server components, tested on their own (group-inbox-page.test.tsx, group-finance-page.test.tsx); here a stub records what each was given.
const inboxProps = vi.fn();
const financeProps = vi.fn();
vi.mock("@/components/group-inbox-page", () => ({ GroupInbox: (p: { read: unknown }) => (inboxProps(p), <section data-testid="stub-inbox" aria-label="Mail" />) }));
vi.mock("@/components/group-finance-page", () => ({ GroupFinanceBody: (p: { read: unknown }) => (financeProps(p), <section data-testid="stub-finance" aria-label="Finance by company" />) }));
const attentionProps = vi.fn();
vi.mock("@/components/group-home-attention", () => ({ GroupAttention: (p: { results: unknown[] }) => (attentionProps(p), <section data-testid="stub-attention" aria-label="Needs your attention" />) }));
const stubSections = { calendar: vi.fn(), approvals: vi.fn() };
vi.mock("@/components/group-home-combined-summary", () => ({ GroupCombinedSummary: () => <section data-testid="stub-summary" aria-label="Today at a glance" /> }));
vi.mock("@/components/group-home-calendar", () => ({ GroupToday: () => <section data-testid="stub-today" aria-label="Today" />, GroupAhead: () => <section data-testid="stub-ahead" aria-label="Next 7 days" /> }));
vi.mock("@/components/group-home-approvals", () => ({ GroupApprovalLine: (p: { result: unknown }) => (stubSections.approvals(p), <span data-testid="stub-approval-line" />) }));
const greetingProps = vi.fn();
vi.mock("@/components/group-greeting", async (importActual) => {
  const actual = await importActual<typeof import("@/components/group-greeting")>();
  // The page renders the greeting behind Suspense (an async server component); here a stub records what it was given. The real one is tested below.
  return { ...actual, GroupGreeting: (p: { group?: { members: { laneId: string }[] } }) => (greetingProps(p), <span data-testid="greeting">Good morning, Sam</span>) };
});
vi.mock("@/components/home-auto-refresh", () => ({ HomeAutoRefresh: () => <span data-testid="auto-refresh" /> }));
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => <span data-testid="theme" /> }));
vi.mock("@/components/sign-out-form", () => ({ SignOutForm: ({ children }: { children: ReactNode }) => <form data-testid="sign-out">{children}</form> }));
vi.mock("../app/sign-in/actions", () => ({ signOut: async () => undefined }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const AA = { laneId: "AA", name: "Alpha Co", dataPlane: "core" as const };
const BB = { laneId: "BB", name: "Beta Co", dataPlane: "core" as const };
const GROUP = { name: "Sample Group", members: [AA, BB], lanes: [AA, BB], userId: "u1" };

afterEach(cleanup);
beforeEach(() => {
  loadGroup.mockReset().mockResolvedValue(GROUP);
  firstNameFor.mockReset().mockResolvedValue("Sam");
  readApprovals.mockReset().mockImplementation((g: { members: { laneId: string; name: string }[] }) => g.members.map((m) => Promise.resolve({ laneId: m.laneId, laneName: m.name, state: "ok", value: 1 })));
  greetingProps.mockClear();
  attentionProps.mockClear();
  calendarProps.mockClear();
  messagesProps.mockClear();
  readGroupModules.mockReset().mockResolvedValue({ inbox: true, calendar: true, finance: true, messages: true });
  readInbox.mockReset().mockReturnValue({ filter: "all", waiting: false, pageSize: 50, now: new Date(), results: [] });
  readFinancePage.mockReset().mockReturnValue({ period: "mtd", results: [] });
  inboxProps.mockClear();
  financeProps.mockClear();
  readCalendars.mockReset().mockReturnValue({ today: "2026-11-12", period: { view: "week", date: "2026-11-12", days: [] }, results: [] });
  readMessages.mockReset().mockReturnValue([]);
  readSignal.mockReset().mockReturnValue([]);
  readBriefings.mockReset().mockImplementation((g: { members: { laneId: string; name: string }[] }) => g.members.map((m) => Promise.resolve({ laneId: m.laneId, laneName: m.name, state: "hidden" })));
});

// The first import of the page pulls in the whole Home graph: about 5 s on a cold transform cache on a one-core machine, which is the default limit of a test. It is paid here, with its own limit.
beforeAll(async () => {
  await import("../app/group/page");
}, 60_000);

describe("group Home", () => {
  it("shows the date and the group's name, one h1 with the greeting, and the refresh, then the merged sections", async () => {
    const { default: Page } = await import("../app/group/page");
    const { container } = render(await Page());
    expect(container.querySelector('[data-slot="page-eyebrow"]')?.textContent).toMatch(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2} · Sample Group$/);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Good morning, Sam");
    expect(screen.getByTestId("auto-refresh")).toBeTruthy();
    expect(screen.getByTestId("stub-attention")).toBeTruthy();
    expect(screen.getByTestId("stub-today")).toBeTruthy();
    expect(screen.getByTestId("stub-ahead")).toBeTruthy();
    expect(screen.getAllByTestId("stub-approval-line")).toHaveLength(2); // one boundary per company
    expect(attentionProps.mock.calls[0]?.[0].results).toHaveLength(2); // one read per member
    expect(readBriefings).toHaveBeenCalledTimes(1);
    expect(readBriefings.mock.calls[0]?.[0]).toBe(GROUP); // the members come from loadGroup, nothing else
    expect(readApprovals.mock.calls[0]?.[0]).toBe(GROUP);
    expect(container.querySelector('[aria-label="Money by company"]')).toBeNull(); // T-345: no money section on group Home
    expect(container.querySelector('[data-testid="group-money-slot"]')).toBeNull();
    expect(screen.getAllByTestId("stub-summary")).toHaveLength(1); // ONE combined card (T-319), no per-company summary cards
    expect(loadGroup).toHaveBeenCalled(); // the page re-checks access itself
  });

  it("phone order (one DOM, CSS order): approvals, the combined card, attention, Today and Next 7 days; the section ids and test ids carry no company", async () => {
    const { default: Page } = await import("../app/group/page");
    const { container } = render(await Page());
    const orderOf = (id: string) => /(?:^|\s)order-(\d)(?:\s|$)/.exec(container.querySelector(`[data-testid="${id}"]`)?.className ?? "")?.[1];
    // The combined card sits at the top of the attention slot (one DOM), so on a phone it comes before attention, Today, Next 7 days.
    expect(["group-attention-slot", "group-calendar-slot"].map(orderOf)).toEqual(["2", "3"]);
    expect(container.querySelector('[data-testid="group-summaries-slot"]')).toBeNull();
    const dom = [...container.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid"));
    expect(dom.indexOf("group-approvals")).toBeLessThan(dom.indexOf("group-home-grid"));
    expect(dom.indexOf("stub-summary")).toBeLessThan(dom.indexOf("stub-attention"));
    expect(container.innerHTML).not.toMatch(/data-testid="[^"]*group-[a-z]*-[A-Z]{1,8}"/);
  });

  it("gives the greeting the object loadGroup returned (it reads through the first member only)", async () => {
    const { default: Page } = await import("../app/group/page");
    render(await Page());
    expect(greetingProps.mock.calls[0]?.[0].group).toBe(GROUP);
  });

  it("a refused group (loadGroup redirects) renders nothing", async () => {
    loadGroup.mockRejectedValue(new Error("REDIRECT /"));
    const { default: Page } = await import("../app/group/page");
    await expect(Page()).rejects.toThrow("REDIRECT /");
  });
});

describe("GroupGreeting", () => {
  const NOW = new Date("2026-11-30T15:00:00Z");
  it("draws the first name in the italic accent element, as company Home does, read through the first member's lane", async () => {
    const { GroupGreeting } = await vi.importActual<typeof import("@/components/group-greeting")>("@/components/group-greeting");
    const { container } = render(await GroupGreeting({ group: GROUP, now: NOW }));
    const em = container.querySelector('em[data-slot="accent"]');
    expect(em?.textContent).toBe("Sam");
    expect(em?.className).toContain("italic");
    expect(container.textContent).toBe("Good morning, Sam");
    expect(firstNameFor).toHaveBeenCalledTimes(1);
    expect(firstNameFor).toHaveBeenCalledWith({ marker: "guards" }, "AA");
  });
  it("no name readable, or no member: just the greeting, no accent element", async () => {
    const { GroupGreeting } = await vi.importActual<typeof import("@/components/group-greeting")>("@/components/group-greeting");
    firstNameFor.mockResolvedValue(undefined);
    const a = render(await GroupGreeting({ group: GROUP, now: NOW }));
    expect(a.container.textContent).toBe("Good morning");
    expect(a.container.querySelector("em")).toBeNull();
    a.unmount();
    const b = render(await GroupGreeting({ group: { ...GROUP, members: [] }, now: NOW }));
    expect(b.container.textContent).toBe("Good morning");
  });
});

describe("group Contacts", () => {
  it("is the same placeholder a company shows, under the group's name", async () => {
    const { default: Page } = await import("../app/group/contacts/page");
    const { container } = render(await Page());
    expect(container.querySelector('[data-slot="page-eyebrow"]')?.textContent).toBe("Sample Group");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Contacts");
    expect(container.textContent).toContain("Contacts are not set up yet");
    expect(loadGroup).toHaveBeenCalled();
  });
});

describe("group More (iPhone)", () => {
  it("lists Finance and Contacts (Mail, Teams, Messages and Calendar are covered by a tab), then 'Open a company' with one link per member, then theme and sign-out", async () => {
    const { default: Page } = await import("../app/group/more/page");
    const { container } = render(await Page());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("More");
    const links = screen.getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Finance", "/group/finance"],
      ["Contacts", "/group/contacts"],
      ["Alpha Co", "/AA"],
      ["Beta Co", "/BB"],
    ]);
    expect(within(container).getByRole("heading", { level: 2 }).textContent).toBe("Open a company");
    expect(screen.getByRole("list", { name: "Group pages" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Open a company" })).toBeTruthy();
    expect(screen.getByTestId("theme")).toBeTruthy();
    expect(screen.getByTestId("sign-out")).toBeTruthy();
  });

  it("Teams is never a More row (T-346: the Messages tab covers Mail, Teams and Messages), whether or not a member shows it", async () => {
    readGroupModules.mockResolvedValue({ inbox: true, calendar: true, finance: true, messages: false });
    const { default: Page } = await import("../app/group/more/page");
    render(await Page());
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/group/finance", "/group/contacts", "/AA", "/BB"]);
  });

  it("links only to companies the group check returned (a person with a third company outside the group sees no link to it)", async () => {
    loadGroup.mockResolvedValue({ ...GROUP, members: [AA, BB], lanes: [AA, BB, { laneId: "CC", name: "Gamma Co", dataPlane: "core" }] });
    const { default: Page } = await import("../app/group/more/page");
    render(await Page());
    expect(screen.queryByText("Gamma Co")).toBeNull();
  });
});

describe("group Calendar page (T-312)", () => {
  it("passes the address's view and date to the reader, nothing else of the request, with the verified group; draws the header and the calendar", async () => {
    const { default: Page } = await import("../app/group/calendar/page");
    const { container } = render(await Page({ searchParams: Promise.resolve({ view: "month", date: "2026-11-12", lane: "CC" }) }));
    expect(loadGroup).toHaveBeenCalled();
    expect(readCalendars).toHaveBeenCalledTimes(1);
    expect(readCalendars.mock.calls[0]?.[0]).toBe(GROUP);
    expect(readCalendars.mock.calls[0]).toHaveLength(2);
    expect(container.querySelector('[data-slot="page-eyebrow"]')?.textContent).toBe("Sample Group");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Calendar");
    expect(calendarProps).toHaveBeenCalledTimes(1);
  });
});

describe("group Messages placeholder (T-346, D-109 (a))", () => {
  it("is the same placeholder every company shows: the header, the 'not set up yet' card, no company read, access re-checked", async () => {
    const { default: Page } = await import("../app/group/texts/page");
    const { container } = render(await Page());
    expect(loadGroup).toHaveBeenCalled();
    expect(container.querySelector('[data-slot="page-eyebrow"]')?.textContent).toBe("Sample Group");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Messages");
    // T-396: the page starts the Signal read (database only) and draws the list inside Suspense; with no company showing Signal the body is the placeholder.
    expect(readSignal).toHaveBeenCalledTimes(1);
    expect(readSignal.mock.calls[0]).toEqual([GROUP]);
    expect(readMessages).not.toHaveBeenCalled();
    expect(readBriefings).not.toHaveBeenCalled();
    const { GroupSignal } = await import("./group-signal-page");
    const { container: body } = render(await GroupSignal({ results: [] }));
    expect(body.textContent).toContain("Messages are not set up yet");
    expect(body.textContent).toContain("Messages from a phone number, such as WhatsApp, will appear here once one is connected.");
  });
});

describe("group Messages page (T-315, T-401: the one list of mail, Teams and Signal)", () => {
  it("starts the three reads once for the verified group (Inbox with no address at all), takes only the address's query, and draws the list (the header is the layout's)", async () => {
    const { default: Page } = await import("../app/group/messages/page");
    expect(Page.length).toBe(1); // one prop, `searchParams` (source, company and the open item, each looked up); never a lane
    render(await Page({ searchParams: Promise.resolve({ source: "teams" }) }));
    expect(readMessages).toHaveBeenCalledTimes(1);
    expect(readMessages.mock.calls[0]).toEqual([GROUP]);
    expect(readSignal).toHaveBeenCalledTimes(1);
    expect(readSignal.mock.calls[0]).toEqual([GROUP]);
    expect(readInbox).toHaveBeenCalledTimes(1);
    expect(readInbox.mock.calls[0]).toEqual([GROUP, {}]); // the first page of every company's Inbox: nothing of the address goes into the mail read
    expect(messagesProps).toHaveBeenCalledTimes(1);
    expect(messagesProps.mock.calls[0]?.[0].query).toEqual({ source: "teams" });
  });
});

describe("group Inbox page (T-313)", () => {
  it("passes the address and the verified group to the reader, with no extra argument; draws the list (the header is the layout's, T-373)", async () => {
    const { default: Page } = await import("../app/group/inbox/page");
    const query = { filter: "unread", "c.AA": "x|y" };
    render(await Page({ searchParams: Promise.resolve(query) }));
    expect(loadGroup).toHaveBeenCalled();
    expect(readInbox).toHaveBeenCalledTimes(1);
    expect(readInbox.mock.calls[0]?.[0]).toBe(GROUP);
    expect(readInbox.mock.calls[0]).toHaveLength(2);
    expect(inboxProps).toHaveBeenCalledTimes(1);
  });
});

describe("group Finance page (T-314)", () => {
  it("passes the address and the verified group to the reader, with no extra argument; draws the header and the columns", async () => {
    const { default: Page } = await import("../app/group/finance/page");
    const { container } = render(await Page({ searchParams: Promise.resolve({ period: "ytd" }) }));
    expect(readFinancePage).toHaveBeenCalledTimes(1);
    expect(readFinancePage.mock.calls[0]?.[0]).toBe(GROUP);
    expect(readFinancePage.mock.calls[0]).toHaveLength(2);
    expect(container.querySelector('[data-slot="page-eyebrow"]')?.textContent).toBe("Sample Group");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Finance");
    expect(financeProps).toHaveBeenCalledTimes(1);
  });
});
