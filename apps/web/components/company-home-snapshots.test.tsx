// @vitest-environment jsdom
// T-308 (spec 9.4 "Rendering", 16 test 22; brief rule 9): SNAPSHOTS of the company Home sections that the group Home shares code with, taken BEFORE any component is split. The
// .snap file next to this test was written by the first run in its own commit and must stay byte-identical: company Home has to render the same HTML after the rows, the
// calendar pieces and the summary card are made reusable. Synthetic data only; no clock (the instant is fixed); no network.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { analyzeDay, notableAhead, parseEvents, summarizeAhead } from "@nichols/briefing/domain";
import type { BriefingView, SavedBriefingView } from "@/lib/briefing";
import { AttentionSection, CalendarSections, LookAhead, StillWaiting, TodayCalendar } from "./home-briefing";
import { AiBriefing } from "./home-ai-briefing";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
afterEach(cleanup);

const now = new Date("2026-11-12T13:00:00Z");
const TZ = "America/New_York";
const html = (c: HTMLElement) => c.innerHTML.replace(/></g, ">\n<");

const G = "c-google";
const M = "c-microsoft";
const sourceOf = { [G]: { provider: "google" as const, account: "owner@first.example.test" }, [M]: { provider: "microsoft" as const, account: "owner@second.example.test" } };
const thread = (over: Record<string, unknown> = {}) => ({
  connectionId: G, threadKey: "t1", messageId: "m1", fromAddress: "dana@acme.example.test", fromName: "Dana Whitfield", subject: "Board deck $1,200", receivedAt: "2026-11-12T10:00:00Z",
  sourceUrl: "https://mail.google.com/mail/u/0/#all/t1", labels: ["INBOX"], isImportant: false, lastIsOwner: false, ownerReplied: false, unreadCount: 1, inboundCount: 1, ...over,
});
const flags = (over: Record<string, unknown> = {}) => ({ vip: false, money: null as "invoice" | null, deadline: false, waitingOnYou: false, ...over });
const rows = [
  { key: `${G}:t1`, kind: "priority" as const, reason: "Priority sender, unread · 3h", flags: flags({ vip: true }), thread: thread(), replyable: true },
  { key: `${M}:t2`, kind: "waiting" as const, reason: "Waiting on your reply · 5h", flags: flags({ waitingOnYou: true, money: "invoice" }), thread: thread({ connectionId: M, threadKey: "t2", messageId: "m2", fromName: null, fromAddress: "ops@vendor.example.test", subject: null, receivedAt: "2026-11-12T08:00:00Z", sourceUrl: "https://outlook.office365.com/owa/?ItemID=ms-2&exvsurl=1&viewmodel=ReadMessageItem", unreadCount: 0 }), replyable: true },
  { key: `${G}:t3`, kind: "unread" as const, reason: "Unread from Sam Lee · 1h", flags: flags({ deadline: true }), thread: thread({ threadKey: "t3", messageId: "m3", fromName: "Sam Lee", fromAddress: "sam@x.example.test", subject: "Contract due Friday", receivedAt: "2026-11-12T12:00:00Z" }), replyable: false },
  { key: `${G}:t4`, kind: "security" as const, reason: "Security alert from Auth · 2h", flags: flags({ security: true }), thread: thread({ threadKey: "t4", messageId: "m4", fromName: "Auth", fromAddress: "noreply@auth.example.test", subject: "New sign-in", receivedAt: "2026-11-12T11:00:00Z" }), replyable: false },
  { key: "failures:ci.example.test", kind: "repeated_failures" as const, reason: "4 failure alerts from ci.example.test", flags: flags(), thread: thread({ threadKey: "t5", messageId: "m5", fromName: "CI", fromAddress: "ci@ci.example.test", subject: "Build failed", receivedAt: "2026-11-12T09:00:00Z" }), count: 4, replyable: false },
];
const mail = (over: Record<string, unknown> = {}) => ({ access: true as const, attention: rows, more: 3, stillWaiting: [] as never[], money: [], mailboxOf: { [G]: "owner@first.example.test", [M]: "owner@second.example.test" }, ...over });
const notes = new Map([[`${G}:m1`, { ref: "r1", what: "Deck", why: "Board meets Friday", next: "Send comments" }]]);
const replies = new Map([[`${G}:m1`, "00000000-0000-4000-8000-0000000000d1"]]);

describe("company Home: attention rows (before the row is made reusable)", () => {
  it("a Google-only list, with notes, a Reply proposal and the owner's controls", () => {
    const { container } = render(<AttentionSection laneId="AA" now={now} mail={mail()} notes={notes} replies={replies} canReply />);
    expect(html(container)).toMatchSnapshot();
  });
  it("a labelled list with a Microsoft row, the Microsoft reply check answered and not", () => {
    const labelled = mail({ sourceOf });
    const a = render(<AttentionSection laneId="AA" now={now} mail={labelled} canReply microsoftReply={new Set([M])} />);
    expect(html(a.container)).toMatchSnapshot();
    a.unmount();
    const b = render(<AttentionSection laneId="AA" now={now} mail={labelled} canReply microsoftReply={new Set<string>()} />);
    expect(html(b.container)).toMatchSnapshot();
  });
  it("read-only viewer, several mailboxes, still waiting, no more", () => {
    const { container } = render(<AttentionSection laneId="BB" now={now} mail={mail({ more: 0, stillWaiting: [rows[0], rows[1]] })} />);
    expect(html(container)).toMatchSnapshot();
  });
  it("empty list, no access, unavailable", () => {
    const empty = render(<AttentionSection laneId="AA" now={now} mail={mail({ attention: [], more: 0, stillWaiting: [rows[0]] })} />);
    expect(html(empty.container)).toMatchSnapshot();
    empty.unmount();
    const none = render(<AttentionSection laneId="AA" now={now} mail={{ access: false }} />);
    expect(html(none.container)).toMatchSnapshot();
    none.unmount();
    const out = render(<AttentionSection laneId="AA" now={now} mail={{ access: false, unavailable: true }} />);
    expect(html(out.container)).toMatchSnapshot();
  });
  it("StillWaiting", () => {
    const { container } = render(<StillWaiting laneId="AA" count={2} />);
    expect(html(container)).toMatchSnapshot();
  });
});

describe("company Home: Today, Next 7 days (before any helper is exported or split)", () => {
  const owners = new Set(["owner@first.example.test"]);
  const internal = new Set(["first.example.test"]);
  const events = parseEvents([
    { calendar_id: "primary", event_id: "a", title: "Board prep", start_at: "2026-11-12T14:00:00Z", end_at: "2026-11-12T15:00:00Z", timezone: "America/Los_Angeles", online_meeting_url: "https://meet.example.test/a", source_url: "https://calendar.example.test/a", attendees: [{ email: "owner@first.example.test", response: "needs_action" }, { email: "dana@acme.example.test", name: "Dana Whitfield" }] },
    { calendar_id: "primary", event_id: "b", title: "Overlap", start_at: "2026-11-12T14:30:00Z", end_at: "2026-11-12T15:30:00Z", attendees: [], connection_id: M },
    { calendar_id: "primary", event_id: "c", title: "Company holiday", all_day: true, start_date: "2026-11-12", end_date: "2026-11-13", start_at: "2026-11-12T05:00:00Z", end_at: "2026-11-13T05:00:00Z", attendees: [] },
  ]);
  const later = parseEvents([
    { calendar_id: "primary", event_id: "l1", title: "Vendor call", start_at: "2026-11-16T15:00:00Z", end_at: "2026-11-16T16:00:00Z", online_meeting_url: "https://meet.example.test/l", attendees: [{ email: "owner@first.example.test", response: "needs_action" }, { email: "v@vendor.example.test" }] },
    { calendar_id: "primary", event_id: "l2", title: "Holiday", all_day: true, start_date: "2026-11-19", end_date: "2026-11-20", start_at: "2026-11-19T05:00:00Z", end_at: "2026-11-20T05:00:00Z", attendees: [] },
  ]);
  const calendar = { access: true as const, today: analyzeDay(events, owners, internal), ahead: notableAhead(later, owners, internal), owners: [...owners], aheadSummary: summarizeAhead(later, owners) };
  const view = (c: BriefingView["calendar"]): BriefingView => ({ viewerTz: TZ, mail: { access: false }, coverage: [], coverageLine: "", calendar: c, config: {} as BriefingView["config"], mailboxes: [] });

  it("Today and the look-ahead with sources, then without", () => {
    const a = render(<TodayCalendar calendar={{ ...calendar, sourceOf }} tz={TZ} now={now} />);
    expect(html(a.container)).toMatchSnapshot();
    a.unmount();
    const b = render(<TodayCalendar calendar={calendar} tz={TZ} now={now} />);
    expect(html(b.container)).toMatchSnapshot();
    b.unmount();
    const c = render(<LookAhead events={calendar.ahead} tz={TZ} sources={sourceOf} />);
    expect(html(c.container)).toMatchSnapshot();
    c.unmount();
    const d = render(<LookAhead events={[]} tz={TZ} />);
    expect(html(d.container)).toMatchSnapshot();
  });
  it("the whole Today card, and its empty, no-access and outage states", () => {
    const a = render(<CalendarSections view={view(calendar)} now={now} />);
    expect(html(a.container)).toMatchSnapshot();
    a.unmount();
    const b = render(<CalendarSections view={view({ access: true, today: [], ahead: [], owners: [] })} now={now} />);
    expect(html(b.container)).toMatchSnapshot();
    b.unmount();
    const c = render(<CalendarSections view={view({ access: false })} now={now} />);
    expect(html(c.container)).toMatchSnapshot();
    c.unmount();
    const d = render(<CalendarSections view={view({ access: false, unavailable: true })} now={now} />);
    expect(html(d.container)).toMatchSnapshot();
  });
});

describe("company Home: the summary card (before it takes a title)", () => {
  const ref = { ref: "r1", connectionId: G, messageId: "m1", threadKey: "t1", mailbox: "owner@first.example.test", fromAddress: "dana@acme.example.test", fromName: "Dana", subject: "Renewal", receivedAt: "2026-11-11T10:00:00Z", sourceUrl: "https://mail.google.com/x", reason: "r", kind: "waiting" };
  const saved = (status: SavedBriefingView["status"] = "ready", over: Partial<SavedBriefingView> = {}): SavedBriefingView => ({
    id: "b1", status, trigger: "manual", preparedAt: "2026-11-12T12:00:00Z", windowFrom: "2026-11-11T12:00:00Z", windowTo: "2026-11-12T12:00:00Z", lastFailedAt: null, lastRunAt: null, refs: [ref],
    content: { lines: ["First sentence.", "Second sentence.", "Third line.", "Fourth line."], attention: [], deadlines: [], priorities: [{ text: "Confirm renewal", reason: "Due Friday", refs: [] }, { text: "Review plan", reason: "x", refs: [] }], replies: [], moreReplies: [], notes: [] },
    ...over,
  });
  const base = { laneId: "AA", fallbackLines: ["Rule-based: 2 unread."], tz: TZ, now };
  it("ready with controls, partial with a stale line, failed, none, none with a failure code", () => {
    const cases: [string, React.ReactElement][] = [
      ["ready", <AiBriefing key="a" {...base} brief={saved()} controls={<span data-testid="controls">controls</span>} />],
      ["partial stale", <AiBriefing key="b" {...base} brief={saved("partial")} staleLine="Mail was last synced 26 hours ago, so this summary may miss newer email." />],
      ["failed", <AiBriefing key="c" {...base} brief={saved("failed")} failure="timeout" />],
      ["last failed", <AiBriefing key="d" {...base} brief={saved("ready", { lastFailedAt: "2026-11-12T12:30:00Z" })} />],
      ["none", <AiBriefing key="e" {...base} brief={null} fallbackLines={[]} />],
      ["none with fallback", <AiBriefing key="f" {...base} brief={null} />],
    ];
    for (const [name, el] of cases) {
      const r = render(el);
      expect(html(r.container), name).toMatchSnapshot(name);
      r.unmount();
    }
  });
});
