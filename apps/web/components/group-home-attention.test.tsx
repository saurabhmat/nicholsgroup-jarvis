// @vitest-environment jsdom
// T-308 (spec 9.4, 9.8, 13.2, 16 tests 7 to 10, 16): the group "Needs your attention" section as it renders. It gets already-started per-company reads; here they are fakes (the loaders'
// own calls are proved in lib/group-home.test.ts). Synthetic names only.
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { AttentionThread, CoverageItem, ThreadRow } from "@nichols/briefing/domain";
import { withSummaryApplied, type BriefingView, type SavedBriefingView } from "@/lib/briefing";
import { type BriefingRead, type LaneResult, type ReplyRights } from "@/lib/group-home";
import { HOME_TZ } from "@/lib/home-tz";
import { GroupAttention } from "./group-home-attention";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
// T-316: the real Reply control (components/reply-action.tsx) with the drawer replaced by a recorder of what it is given (the drawer's own behaviour is tested in reply-drawer.test.tsx).
const drawer = vi.hoisted(() => ({ props: [] as { laneId: string; messageId: string; title?: string }[] }));
vi.mock("./reply-drawer", () => ({ ReplyDrawer: (p: { laneId: string; messageId: string; title?: string }) => (drawer.props.push(p), <div data-testid="reply-drawer-stub">{p.title}</div>) }));
afterEach(() => {
  cleanup();
  drawer.props.length = 0;
});

const NOW = new Date("2026-11-12T13:00:00Z");
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
void HOME_TZ;

let n = 0;
const thread = (over: Partial<ThreadRow> = {}): ThreadRow => ({
  connectionId: "c1", threadKey: `t${String(++n)}`, messageId: `m${String(n)}`, fromAddress: "p@acme.example.test", fromName: "Pat Doe", subject: `Subject ${String(n)}`, receivedAt: "2026-11-12T10:00:00Z", sourceUrl: "https://mail.google.com/x",
  labels: [], isImportant: false, lastIsOwner: false, ownerReplied: false, unreadCount: 1, inboundCount: 1, ...over,
});
const item = (kind: AttentionThread["kind"], over: Partial<ThreadRow> = {}, flags: Partial<AttentionThread["flags"]> = {}): AttentionThread => {
  const t = thread(over);
  return { key: `${t.connectionId}:${t.threadKey}`, kind, flags: { vip: kind === "priority", money: null, deadline: false, waitingOnYou: false, ...flags }, reason: "r", thread: t, replyable: true };
};
const cov = (state: CoverageItem["state"], stream: "mail" | "calendar" = "mail"): CoverageItem => ({ stream, account: "me@x.example.test", connectionId: state === "not_connected" ? null : "c1", provider: "google", status: "active", configured: true, lastSyncAt: null, errorKind: null, state, reason: null });
const brief = (fresh: AttentionThread[], over: Partial<BriefingView> = {}, mailOver: Record<string, unknown> = {}): BriefingView => ({
  viewerTz: HOME_TZ, mail: { access: true, attention: fresh.slice(0, 5), more: Math.max(0, fresh.length - 5), fresh, stillWaiting: [], money: [], mailboxOf: { c1: "me@x.example.test" }, ...mailOver } as BriefingView["mail"],
  coverage: [cov("ok")], coverageLine: "Coverage: Mail me@x.example.test up to date.", calendar: { access: true, today: [], ahead: [], owners: [] }, config: { attention: { fresh_hours: 48 } } as BriefingView["config"], mailboxes: [], ...over,
});
const read = (b: BriefingView, saved: SavedBriefingView | null = null, over: Partial<BriefingRead> = {}): BriefingRead => ({ brief: b, saved, mail: withSummaryApplied(b.mail, saved), calendar: b.calendar, mailShown: true, calendarShown: true, isAdmin: true, ...over });
const ok = (c: { laneId: string; laneName: string }, r: BriefingRead): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state: "ok", value: r });
const bad = (c: { laneId: string; laneName: string }, state: "unavailable" | "no_access" | "hidden"): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state });
// The section is `<Suspense fallback={rows without Reply}>{rows once every company's Reply answer has arrived}</Suspense>` (T-316 review): a client render cannot run the async inner
// component, so it is resolved here. `draw` renders the final rows; `drawFirst` renders what is on the page before the answers arrive.
type Boundary = ReactElement<{ fallback: ReactNode; children: ReactElement<Record<string, unknown>, (p: Record<string, unknown>) => Promise<ReactNode>> }>;
const section = async (results: Promise<LaneResult<BriefingRead>>[]) => (await GroupAttention({ results, now: NOW })) as Boundary;
const draw = async (results: Promise<LaneResult<BriefingRead>>[]) => {
  const inner = (await section(results)).props.children;
  return render(<>{await inner.type(inner.props)}</>);
};
const drawFirst = async (results: Promise<LaneResult<BriefingRead>>[]) => render(<>{(await section(results)).props.fallback}</>);

describe("rows from both companies, each with its company", () => {
  it("at most 5 rows, band first, then newest, then company order; each row has its company chip as text and links into its OWN company", async () => {
    const a = [item("unread", { subject: "A unread", receivedAt: "2026-11-12T11:00:00Z" }), item("waiting", { subject: "A waiting", receivedAt: "2026-11-12T09:00:00Z" })];
    const b = [item("priority", { subject: "B vip", receivedAt: "2026-11-12T06:00:00Z" }), item("unread", { subject: "B unread newer", receivedAt: "2026-11-12T12:00:00Z" }), item("unread", { subject: "B unread older", receivedAt: "2026-11-12T07:00:00Z" }), item("unread", { subject: "B unread oldest", receivedAt: "2026-11-12T05:00:00Z" })];
    await draw([ok(AA, read(brief(a))), ok(BB, read(brief(b)))]);
    const rows = screen.getAllByTestId("attention-item");
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => within(r).getByTestId("attention-subject").textContent)).toEqual(["B vip", "A waiting", "B unread newer", "A unread", "B unread older"]);
    expect(rows.map((r) => within(r).getByTestId("attention-lane-chip").textContent)).toEqual(["Beta Co", "Alpha Co", "Beta Co", "Alpha Co", "Beta Co"]);
    expect(rows.map((r) => r.getAttribute("data-lane"))).toEqual(["BB", "AA", "BB", "AA", "BB"]);
    const opens = rows.map((r) => within(r).getByTestId("attention-open"));
    expect(opens.map((o) => o.getAttribute("href")?.split("/")[1])).toEqual(["BB", "AA", "BB", "AA", "BB"]);
    expect(opens[0]?.getAttribute("aria-label")).toBe("Open in Beta Co: B vip");
    expect(opens[0]?.textContent).toBe("Open");
    expect(screen.getByText("Top 5 across 2 companies from the last 2 days")).toBeTruthy();
  });

  it("the sender line of a group row is its own containing block (the screen-reader-only 'from' span cannot widen the page sideways on a phone)", async () => {
    await draw([ok(AA, read(brief([item("unread", { subject: "A row" })])))]);
    const line = screen.getByTestId("attention-sender").parentElement as HTMLElement;
    expect(line.className).toContain("truncate");
    expect(line.className).toContain("relative");
  });

  it("no Reply, no write control, no group total, one h2 'Needs your attention'", async () => {
    await draw([ok(AA, read(brief([item("priority"), item("unread")]))), ok(BB, read(brief([item("unread")])))]);
    expect(screen.queryByText("Reply")).toBeNull();
    expect(screen.queryByTestId("attention-reply-unavailable")).toBeNull();
    expect(document.querySelectorAll("button, form, input")).toHaveLength(0);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Needs your attention"]);
    expect(document.body.textContent).not.toMatch(/\btotal\b/i);
  });

  it("'N more in Company' and 'N older waiting in Company' per company with the links into that company's Inbox", async () => {
    const a = Array.from({ length: 6 }, (_, i) => item("priority", { receivedAt: `2026-11-12T0${String(i + 1)}:00:00Z` }));
    const b = [item("unread")];
    await draw([ok(AA, read(brief(a, {}, { stillWaiting: [item("waiting"), item("waiting")] }))), ok(BB, read(brief(b, {}, { stillWaiting: [item("waiting")] })))]);
    expect(screen.getAllByTestId("group-more-in").map((l) => [l.textContent?.replace(/\s+/g, " ").trim(), l.getAttribute("href")])).toEqual([["1 more in Alpha Co →", "/AA/inbox"], ["1 more in Beta Co →", "/BB/inbox"]]);
    expect(screen.getAllByTestId("group-waiting-in").map((l) => [l.textContent?.replace(/\s+/g, " ").trim(), l.getAttribute("href")])).toEqual([["2 older waiting in Alpha Co →", "/AA/inbox?view=waiting"], ["1 older waiting in Beta Co →", "/BB/inbox?view=waiting"]]);
  });

  it("each row carries only its own company's summary note", async () => {
    const a = item("unread", { subject: "A row", connectionId: "c1", messageId: "same-id" });
    const b = item("unread", { subject: "B row", connectionId: "c1", messageId: "same-id" });
    const savedA = { id: "s", status: "ready", trigger: "manual", preparedAt: "2026-11-12T12:00:00Z", windowFrom: "", windowTo: "", lastFailedAt: null, lastRunAt: null, refs: [{ ref: "r1", connectionId: "c1", messageId: "same-id", threadKey: a.thread.threadKey }], content: { lines: [], attention: [{ ref: "r1", what: "w", why: "Alpha-only note", next: "n" }], deadlines: [], priorities: [], replies: [], moreReplies: [], notes: [] } } as unknown as SavedBriefingView;
    await draw([ok(AA, read(brief([a]), savedA)), ok(BB, read(brief([b])))]);
    const rows = screen.getAllByTestId("attention-item");
    const byLane = Object.fromEntries(rows.map((r) => [r.getAttribute("data-lane"), r]));
    expect(within(byLane.AA as HTMLElement).getByTestId("attention-note").textContent).toContain("Alpha-only note");
    expect(within(byLane.BB as HTMLElement).queryByTestId("attention-note")).toBeNull();
  });

  it("two companies with the same display name: the code is added in parentheses, only then", async () => {
    await draw([ok(AA, read(brief([item("unread")]))), ok({ laneId: "DD", laneName: "Alpha Co" }, read(brief([item("unread")])))]);
    expect(screen.getAllByTestId("attention-lane-chip").map((c) => c.textContent).sort()).toEqual(["Alpha Co (AA)", "Alpha Co (DD)"]);
  });
});

describe("the company's own summary only removes (spec 16 test 8)", () => {
  it("a thread the company's summary marks 'no reply needed' is not in the list and the next item moves up; the other company is untouched", async () => {
    const drop = item("unread", { subject: "Already handled", receivedAt: "2026-11-12T12:30:00Z", messageId: "mh", connectionId: "c1" });
    const next = item("unread", { subject: "Next in line", receivedAt: "2026-11-12T08:00:00Z" });
    const other = item("unread", { subject: "Other company", receivedAt: "2026-11-12T12:30:00Z", messageId: "mh", connectionId: "c1" });
    const saved = { id: "s", status: "ready", trigger: "manual", preparedAt: "2026-11-12T12:40:00Z", windowFrom: "", windowTo: "", lastFailedAt: null, lastRunAt: null, refs: [{ ref: "r1", connectionId: "c1", messageId: "mh", threadKey: drop.thread.threadKey }], content: { lines: [], attention: [{ ref: "r1", what: "w", why: "y", next: "n", needsReply: false }], deadlines: [], priorities: [], replies: [], moreReplies: [], notes: [] } } as unknown as SavedBriefingView;
    await draw([ok(AA, read(brief([drop, next]), saved)), ok(BB, read(brief([other])))]);
    const subjects = screen.getAllByTestId("attention-subject").map((s) => s.textContent);
    expect(subjects).toEqual(["Other company", "Next in line"]);
  });
});

describe("what each state shows (spec 9.8)", () => {
  it("one company unavailable: its line once, in its own words; the other company's rows show; no error text in the other company's rows", async () => {
    await draw([bad(AA, "unavailable"), ok(BB, read(brief([item("unread", { subject: "B row" })])))]);
    expect(screen.getAllByTestId("group-lane-unavailable").map((e) => e.textContent)).toEqual(["Alpha Co: could not be loaded. Reload in a minute."]);
    expect(screen.getAllByTestId("attention-item")).toHaveLength(1);
    expect(within(screen.getByTestId("attention-item")).queryByText(/could not be loaded/)).toBeNull();
    expect(screen.getByText("Top 5 across 1 company from the last 2 days")).toBeTruthy();
  });

  it("a company hidden, refused or with no mail view contributes nothing and no line (the person must not learn what they cannot see)", async () => {
    await draw([bad(AA, "hidden"), bad(BB, "no_access"), ok({ laneId: "CC", laneName: "Gamma Co" }, read(brief([], {}), null, { mail: { access: false }, mailShown: true })), ok({ laneId: "DD", laneName: "Delta Co" }, read(brief([item("unread")]), null, { mailShown: false }))]);
    expect(screen.queryByText(/Alpha Co|Beta Co|Gamma Co|Delta Co/)).toBeNull();
    expect(screen.queryByTestId("attention-item")).toBeNull();
    expect(screen.queryByTestId("group-lane-notice")).toBeNull();
  });

  it("no mailbox connected: 'Company: no mailbox connected', a link to that company's Settings for an admin, plain text otherwise; the other company's rows show", async () => {
    const none = brief([], { coverage: [cov("not_connected")] });
    await draw([ok(AA, read(none, null, { isAdmin: true })), ok(BB, read(none, null, { isAdmin: false })), ok({ laneId: "CC", laneName: "Gamma Co" }, read(brief([item("unread", { subject: "C row" })])))]);
    const notices = screen.getAllByTestId("group-no-mailbox");
    expect(notices.map((e) => e.textContent)).toEqual(["Alpha Co: no mailbox connected", "Beta Co: no mailbox connected"]);
    expect(within(notices[0] as HTMLElement).getByRole("link").getAttribute("href")).toBe("/AA/settings");
    expect(within(notices[1] as HTMLElement).queryByRole("link")).toBeNull();
    expect(screen.getAllByTestId("attention-item")).toHaveLength(1);
  });

  it("EVERY contributing company has no mailbox: only the 'no mailbox connected' lines, no 'Nothing new needs you' and no 'No mail to show'; with one company that has a mailbox the sentence stays", async () => {
    const none = brief([], { coverage: [cov("not_connected")] });
    await draw([ok(AA, read(none, null, { isAdmin: true })), ok(BB, read(none, null, { isAdmin: false }))]);
    expect(screen.getAllByTestId("group-no-mailbox")).toHaveLength(2);
    expect(screen.queryByText(/Nothing new needs you|No mail to show/)).toBeNull();
    cleanup();
    await draw([ok(AA, read(none, null, { isAdmin: true })), ok(BB, read(brief([])))]);
    expect(screen.getAllByTestId("group-no-mailbox")).toHaveLength(1);
    expect(screen.getByText(/Nothing new needs you in the mail that was read/)).toBeTruthy();
  });

  it("a mailbox that needs reconnecting: the company's own Coverage line, prefixed with its name, linking to its Settings (admin)", async () => {
    const b = brief([item("unread")], { coverage: [cov("error")], coverageLine: "Coverage: Mail me@x.example.test: error." });
    await draw([ok(AA, read(b, null, { isAdmin: true })), ok(BB, read(brief([])))]);
    const notice = screen.getByTestId("group-reconnect");
    expect(notice.textContent).toBe("Alpha Co: Coverage: Mail me@x.example.test: error.");
    expect(within(notice).getByRole("link").getAttribute("href")).toBe("/AA/settings");
    expect(screen.getAllByTestId("attention-item")).toHaveLength(1);
  });

  it("every company readable but nothing needs attention: the existing empty text, no chips", async () => {
    await draw([ok(AA, read(brief([]))), ok(BB, read(brief([])))]);
    expect(screen.getByText(/Nothing new needs you in the mail that was read/)).toBeTruthy();
    expect(screen.queryByTestId("attention-lane-chip")).toBeNull();
  });

  it("different freshness windows: 'from each company's attention window'", async () => {
    await draw([ok(AA, read(brief([item("unread")], { config: { attention: { fresh_hours: 24 } } as BriefingView["config"] }))), ok(BB, read(brief([item("unread")])))]);
    expect(screen.getByText("Top 5 across 2 companies from each company's attention window")).toBeTruthy();
  });

  it("subjects are drawn as text, never as markup", async () => {
    await draw([ok(AA, read(brief([item("unread", { subject: "<img src=x onerror=alert(1)>" })]))), ok(BB, read(brief([])))]);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByTestId("attention-subject").textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("nothing crosses over: the rendered section never names a company that was not passed in", async () => {
    await draw([ok(AA, read(brief([item("unread")]))), ok(BB, read(brief([item("unread")])))]);
    expect(document.body.textContent).not.toMatch(/Gamma|\/CC/);
    expect([...document.querySelectorAll("a")].every((a) => /^\/(AA|BB)\//.test(a.getAttribute("href") ?? ""))).toBe(true);
  });
});

describe("partial outages and failed companies (review item 1)", () => {
  const down = (c: { laneId: string; laneName: string }, shown?: { mail: boolean; calendar: boolean }): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state: "unavailable", ...(shown ? { shown } : {}) });
  const partial = (c: { laneId: string; laneName: string }) => ok(c, read(brief([], { mail: { access: false, unavailable: true } }), null, { mail: { access: false, unavailable: true } }));

  it("one company with a mail partial outage + one fine: the line for the failed one, the other's rows complete, no empty sentence", async () => {
    await draw([partial(AA), ok(BB, read(brief([item("unread", { subject: "B row" })])))]);
    expect(screen.getAllByTestId("group-lane-unavailable").map((e) => e.textContent)).toEqual(["Alpha Co: could not be loaded. Reload in a minute."]);
    expect(screen.getAllByTestId("attention-item")).toHaveLength(1);
    expect(screen.queryByText(/No mail to show/)).toBeNull();
  });
  it("the ONLY mail company in partial outage: its line, and neither 'No mail to show' nor 'Nothing new needs you'", async () => {
    await draw([partial(AA), bad(BB, "no_access")]);
    expect(screen.getAllByTestId("group-lane-unavailable")).toHaveLength(1);
    expect(screen.queryByText(/No mail to show|No company shows mail|Nothing new needs you/)).toBeNull();
  });
  it("every company failing (whole read, partial, nothing known): one line each, no empty sentence", async () => {
    await draw([down(AA, { mail: true, calendar: true }), partial(BB), down({ laneId: "CC", laneName: "Gamma Co" })]);
    expect(screen.getAllByTestId("group-lane-unavailable").map((e) => e.textContent)).toEqual(["Alpha Co: could not be loaded. Reload in a minute.", "Beta Co: could not be loaded. Reload in a minute.", "Gamma Co: could not be loaded. Reload in a minute."]);
    expect(screen.queryByText(/No mail to show|Nothing new needs you/)).toBeNull();
  });
  it("a company that does not show mail gets no mail line when its whole read failed; a readable company with nothing to say next to a failed one shows no 'Nothing new' sentence", async () => {
    await draw([down(AA, { mail: false, calendar: true }), ok(BB, read(brief([])))]);
    expect(screen.queryByTestId("group-lane-unavailable")).toBeNull();
    expect(screen.getByText(/Nothing new needs you/)).toBeTruthy();
    cleanup();
    await draw([partial(AA), ok(BB, read(brief([])))]);
    expect(screen.queryByText(/Nothing new needs you/)).toBeNull();
  });
  it("all five rows show on a phone (no max-md:hidden on the group page)", async () => {
    await draw([ok(AA, read(brief(Array.from({ length: 6 }, (_, i) => item("priority", { receivedAt: `2026-11-12T0${String(i + 1)}:00:00Z` }))))), ok(BB, read(brief([])))]);
    expect(screen.getAllByTestId("attention-item")).toHaveLength(5);
    for (const li of screen.getAllByTestId("attention-item")) expect(li.className).not.toContain("max-md:hidden");
  });
});

describe("spec 13.2 test 2 and review item 12: only a company and a stream the person can see", () => {
  it("a person without the mail view in company B (mail not readable, module list says mail, a coverage error on its calendar) sees no row, no line and no name of B for mail", async () => {
    const noMail = read(brief([], { mail: { access: false }, coverage: [cov("error", "calendar")], coverageLine: "Coverage: calendar error." }), null, { mail: { access: false } });
    await draw([ok(AA, read(brief([item("unread", { subject: "A row" })]))), ok(BB, noMail)]);
    expect(screen.getAllByTestId("attention-item")).toHaveLength(1);
    expect(screen.queryByText(/Beta Co/)).toBeNull();
    expect(screen.queryByTestId("group-reconnect")).toBeNull();
    expect(screen.queryByTestId("group-no-mailbox")).toBeNull();
  });
  it("a calendar-only coverage error in a company whose mail is fine produces no mail line", async () => {
    await draw([ok(AA, read(brief([item("unread")], { coverage: [cov("ok"), cov("error", "calendar")] }))), ok(BB, read(brief([])))]);
    expect(screen.queryByTestId("group-reconnect")).toBeNull();
  });
});

// T-316: Reply on a group row is company Home's control, acting in the row's own company.
describe("Reply on a row, in the row's own company (T-316)", () => {
  it("the rows are on the page before any company's Reply answer has arrived: Open only, no Reply, no note (the section does not wait for the check)", async () => {
    const never = new Promise<ReplyRights>(() => undefined);
    const a = item("priority", { subject: "Alpha one", messageId: "ma1", threadKey: "ta1" });
    const b = item("priority", { subject: "Beta one", messageId: "mb1", threadKey: "tb1" });
    const results = [ok(AA, read(brief([a]), null, { reply: never })), ok(BB, read(brief([b]), null, { reply: Promise.resolve({ canReply: true, microsoft: new Set<string>() }) }))];
    await drawFirst(results); // returns although AA's answer never arrives
    expect(screen.getAllByTestId("attention-item")).toHaveLength(2);
    expect(screen.queryByTestId("attention-reply")).toBeNull(); // not even BB's: the first drawing is the fail-closed one
    expect(screen.queryByTestId("attention-reply-unavailable")).toBeNull();
    expect(screen.getAllByTestId("attention-open")).toHaveLength(2);
  });

  const yes = (microsoft: string[] = []): Promise<ReplyRights> => Promise.resolve({ canReply: true, microsoft: new Set(microsoft) });
  const no = (): Promise<ReplyRights> => Promise.resolve({ canReply: false, microsoft: new Set<string>() });
  const withReply = (b: BriefingView, reply: Promise<ReplyRights> | undefined, over: Partial<BriefingRead> = {}) => read(b, null, { ...(reply ? { reply } : {}), ...over });

  it("a company where the person can reply: its rows have Reply; a company where they cannot: its rows have Open only and nothing says why", async () => {
    await draw([ok(AA, withReply(brief([item("unread", { subject: "A row" })]), yes())), ok(BB, withReply(brief([item("unread", { subject: "B row" })]), no()))]);
    const rows = Object.fromEntries(screen.getAllByTestId("attention-item").map((r) => [r.getAttribute("data-lane"), r]));
    expect(within(rows.AA as HTMLElement).getByTestId("attention-reply").textContent).toBe("Reply");
    expect(within(rows.BB as HTMLElement).queryByTestId("attention-reply")).toBeNull();
    expect(within(rows.BB as HTMLElement).queryByText(/reply/i)).toBeNull();
    expect(within(rows.BB as HTMLElement).queryByTestId("attention-reply-unavailable")).toBeNull();
    expect(within(rows.BB as HTMLElement).getByTestId("attention-open")).toBeTruthy();
    expect(document.querySelectorAll("button")).toHaveLength(1);
  });

  it("no answer (a company read from before) or a refused answer: no Reply anywhere, fail closed", async () => {
    await draw([ok(AA, withReply(brief([item("unread")]), undefined)), ok(BB, withReply(brief([item("unread")]), no()))]);
    expect(screen.queryByText("Reply")).toBeNull();
    expect(document.querySelectorAll("button")).toHaveLength(0);
  });

  it("clicking Reply on a row opens the drawer with THAT row's own lane and message, titled 'Reply from {mailbox} in {Company}'; the other company's drawer is never opened", async () => {
    const a = item("unread", { subject: "A row", messageId: "msg-a", connectionId: "c1" });
    const b = item("unread", { subject: "B row", messageId: "msg-b", connectionId: "c1" });
    await draw([ok(AA, withReply(brief([a], {}, { mailboxOf: { c1: "a@alpha.example.test" } }), yes())), ok(BB, withReply(brief([b], {}, { mailboxOf: { c1: "b@beta.example.test" } }), yes()))]);
    const rows = Object.fromEntries(screen.getAllByTestId("attention-item").map((r) => [r.getAttribute("data-lane"), r]));
    fireEvent.click(within(rows.BB as HTMLElement).getByTestId("attention-reply"));
    expect(drawer.props).toEqual([{ laneId: "BB", messageId: "msg-b", title: "Reply from b@beta.example.test in Beta Co", onClose: expect.any(Function), restored: false }]);
    expect(screen.getByTestId("reply-drawer-stub").textContent).toBe("Reply from b@beta.example.test in Beta Co");
    cleanup();
    drawer.props.length = 0;
    await draw([ok(AA, withReply(brief([a], {}, { mailboxOf: { c1: "a@alpha.example.test" } }), yes())), ok(BB, withReply(brief([b], {}, { mailboxOf: { c1: "b@beta.example.test" } }), yes()))]);
    const rows2 = Object.fromEntries(screen.getAllByTestId("attention-item").map((r) => [r.getAttribute("data-lane"), r]));
    fireEvent.click(within(rows2.AA as HTMLElement).getByTestId("attention-reply"));
    expect(drawer.props.map((p) => [p.laneId, p.messageId, p.title])).toEqual([["AA", "msg-a", "Reply from a@alpha.example.test in Alpha Co"]]);
  });

  it("the same invitation in two companies (same connection id and message id in each): each row replies in its own company", async () => {
    const mk = (s: string) => item("unread", { subject: "Invitation", messageId: "same-msg", connectionId: "same-conn", threadKey: s });
    await draw([ok(AA, withReply(brief([mk("ta")], {}, { mailboxOf: { "same-conn": "a@alpha.example.test" } }), yes())), ok(BB, withReply(brief([mk("tb")], {}, { mailboxOf: { "same-conn": "b@beta.example.test" } }), yes()))]);
    for (const row of screen.getAllByTestId("attention-item")) fireEvent.click(within(row).getByTestId("attention-reply"));
    expect(drawer.props.map((p) => [p.laneId, p.messageId]).sort()).toEqual([["AA", "same-msg"], ["BB", "same-msg"]]);
    expect(drawer.props.find((p) => p.laneId === "AA")?.title).toBe("Reply from a@alpha.example.test in Alpha Co");
    expect(drawer.props.find((p) => p.laneId === "BB")?.title).toBe("Reply from b@beta.example.test in Beta Co");
  });

  it("two companies with the same name: the title uses the chip's label (the code is added)", async () => {
    await draw([ok(AA, withReply(brief([item("unread")], {}, { mailboxOf: { c1: "a@x.example.test" } }), yes())), ok({ laneId: "DD", laneName: "Alpha Co" }, withReply(brief([item("unread")]), no()))]);
    fireEvent.click(screen.getByTestId("attention-reply"));
    expect(drawer.props[0]?.title).toBe("Reply from a@x.example.test in Alpha Co (AA)");
  });

  it("a row of a Microsoft mailbox: Reply only when that company's own Microsoft check named its connection; otherwise the fixed 'not available' line, as on company Home", async () => {
    const m = (over: Partial<ThreadRow>) => item("unread", { connectionId: "ms1", ...over });
    const sourceOf = { ms1: { provider: "microsoft", account: "a@ms.example.test" } };
    await draw([ok(AA, withReply(brief([m({ subject: "ok" })], {}, { sourceOf, mailboxOf: { ms1: "a@ms.example.test" } }), yes(["ms1"]))), ok(BB, withReply(brief([m({ subject: "not granted" })], {}, { sourceOf, mailboxOf: { ms1: "b@ms.example.test" } }), yes([])))]);
    const rows = Object.fromEntries(screen.getAllByTestId("attention-item").map((r) => [r.getAttribute("data-lane"), r]));
    expect(within(rows.AA as HTMLElement).queryByTestId("attention-reply")).not.toBeNull();
    expect(within(rows.BB as HTMLElement).queryByTestId("attention-reply")).toBeNull();
    expect(within(rows.BB as HTMLElement).queryByTestId("attention-reply-unavailable")).not.toBeNull();
  });

  it("nothing is sent or proposed by drawing the list: no fetch", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    await draw([ok(AA, withReply(brief([item("unread")]), yes())), ok(BB, withReply(brief([item("unread")]), yes()))]);
    expect(f).not.toHaveBeenCalled();
    f.mockRestore();
  });
});
