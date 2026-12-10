// Group Home merges (T-308 to T-310, docs/specs/group-view.md 9.4, 9.5). PURE functions: they receive results that were already read, company by company, and do no I/O, read
// no clock (the instant is passed in), and call no database. Every output row carries its company ({ laneId, laneName }); nothing here adds a number across companies
// (spec P-7, rule 7): counts stay per company. The order of the input list is the group order (by code) and is the tie-break everywhere below.
import { attentionBand, formatDateTimeIn, sameInvitation, staleDataLine, type AttentionThread, type BriefEvent, type CoverageItem, type DayEvent, type NotableEvent, type SourceTag } from "@nichols/briefing/domain";
import type { CalendarSection, MailSection, SavedBriefingView } from "./briefing";
import type { CalendarAccount, CalendarData, CalendarEvent } from "./calendar-page";
import type { CombinedCopy } from "./combined-summary";
import type { BriefingRead, CombinedLaneRead, GroupChatRow, InboxLaneRead, LaneOutcome, LaneResult } from "./group-home";
import { hasMailView, mailFailed } from "./group-sections";
import type { InboxCursor, InboxRow, MailboxTag } from "./inbox";
import { fieldText, sentencesText } from "./home-text";
import { newsTime } from "./news-time";

/** The company a row belongs to: its code and its display name from the lane record (never from row content). */
export type Company = { laneId: string; laneName: string };

/** The name drawn on a company chip: the lane's name; with the code in parentheses only when another company in the group has the same name (spec 15 item 1). */
export function chipLabel(company: Company, all: readonly Company[]): string {
  return all.some((o) => o.laneId !== company.laneId && o.laneName === company.laneName) ? `${company.laneName} (${company.laneId})` : company.laneName;
}

// ---------------------------------------------------------------------------------------------------------------- Needs your attention

/** One company's mail after its own saved summary was applied, plus its own freshness window (hours). */
export type AttentionLane = Company & { mail: MailSection; freshHours: number };

export type AttentionRowData = Company & {
  /** The company's own ranked item (its key is unique only inside the company). */
  item: AttentionThread;
  /** The mailbox address of the row's connection (shown as "to ..." only when the company reads several mailboxes). */
  mailbox: string | undefined;
  source: SourceTag | undefined;
  showMailbox: boolean;
  /** The company labels its sources by provider (a non-Google mailbox is connected). */
  labelled: boolean;
};

export type AttentionMerged = {
  /** At most `limit` rows, in merged order. */
  rows: AttentionRowData[];
  /** Per company with fresh items that are not shown: how many. */
  moreIn: (Company & { count: number })[];
  /** Per company with "still waiting" (older) items: how many. */
  waitingIn: (Company & { count: number })[];
  /** The companies whose mail was readable (the "across n companies" note). */
  contributing: Company[];
  /** The freshness window when every contributing company has the same one, else null ("each company's attention window"). */
  commonFreshHours: number | null;
};

const receivedMs = (a: AttentionThread): number => {
  const ms = Date.parse(a.thread.receivedAt);
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * Merges the companies' attention lists: band (the SAME bands `rankAttention` uses: `attentionBand`), then the latest inbound message newest first, then the company's place in the
 * group, then the company's own rank, then the key (so the order is total and stable). Shows the first `limit` (company Home's own cap, 5). Companies whose mail is not readable
 * contribute nothing. What the cap leaves out is counted in `moreIn`, per company.
 */
export function mergeAttention(lanes: readonly AttentionLane[], limit = 5): AttentionMerged {
  type Candidate = { lane: AttentionLane; place: number; rank: number; item: AttentionThread; band: number };
  const candidates: Candidate[] = [];
  const contributing: AttentionLane[] = [];
  const waiting: (Company & { count: number })[] = [];
  lanes.forEach((lane, place) => {
    const mail = lane.mail;
    if (!mail.access) return;
    contributing.push(lane);
    (mail.fresh ?? mail.attention).forEach((item, rank) => candidates.push({ lane, place, rank, item, band: attentionBand(item) }));
    if (mail.stillWaiting.length > 0) waiting.push({ laneId: lane.laneId, laneName: lane.laneName, count: mail.stillWaiting.length });
  });
  candidates.sort((a, b) => a.band - b.band || receivedMs(b.item) - receivedMs(a.item) || a.place - b.place || a.rank - b.rank || a.item.key.localeCompare(b.item.key));
  const shown = candidates.slice(0, Math.max(0, limit));
  const rows = shown.map(({ lane, item }): AttentionRowData => {
    const mail = lane.mail;
    const connectionId = item.thread.connectionId;
    const mailboxOf = mail.access ? mail.mailboxOf : {};
    return {
      laneId: lane.laneId,
      laneName: lane.laneName,
      item,
      mailbox: mailboxOf[connectionId],
      source: mail.access ? mail.sourceOf?.[connectionId] : undefined,
      showMailbox: new Set(Object.values(mailboxOf)).size > 1,
      labelled: mail.access && mail.sourceOf !== undefined,
    };
  });
  const moreIn = lanes.flatMap((lane) => {
    const total = lane.mail.access ? (lane.mail.fresh ?? lane.mail.attention).length : 0;
    const count = total - shown.filter((s) => s.lane.laneId === lane.laneId).length;
    return count > 0 ? [{ laneId: lane.laneId, laneName: lane.laneName, count }] : [];
  });
  const hours = new Set(contributing.map((l) => l.freshHours));
  return {
    rows,
    moreIn,
    waitingIn: waiting,
    contributing: contributing.map(({ laneId, laneName }) => ({ laneId, laneName })),
    commonFreshHours: hours.size === 1 ? ([...hours][0] ?? null) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------- Today and the next 7 days

/** One company's calendar section (its own accounts only). Only readable sections (`access: true`) contribute. */
export type CalendarLane = Company & { calendar: CalendarSection };

/**
 * The group's calendar day, `YYYY-MM-DD`, of an event in the given zone: where a company's Calendar page for that day is (`?view=day&date=`). All-day events use their own date.
 * Pure: the zone is an argument.
 */
export function dayKeyIn(e: { startAt: string; allDay: boolean; startDate: string | null }, tz: string): string {
  if (e.allDay && e.startDate) return e.startDate;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(e.startAt));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

type Placed<E> = { event: E; companies: Company[]; place: number };

/**
 * Draws the same invitation seen in several companies' calendars ONCE, with every company that has it (spec P-6; the rule is the one `analyzeDay` uses inside a company, `sameInvitation`:
 * same title and times, and not two different meeting links). The first company in the group is the row's primary (its event, links and context are shown). Two events of the SAME company
 * are never merged here (that company already de-duplicated its own day).
 *
 * The result does not depend on the order of the companies (only which company is primary does). Events WITH a meeting link are grouped first: the same title, times and link is one row.
 * An event WITHOUT a link is compatible with every group of the same title and times: it joins the one such group when there is exactly one; when there are two or more (different links) it is
 * ambiguous and stays a row of its own (it is not guessed into one of them); when there is none, such events of different companies form a row among themselves. (Three companies: A has link X,
 * B none, C link Y gives A, B and C as three rows; whatever the order.)
 */
/** What the invitation rule reads of an event (`sameInvitation` compares the title, the two times and the meeting link only). */
type InvitationFields = Pick<BriefEvent, "title" | "startAt" | "endAt" | "meetingUrl">;
const same = (a: InvitationFields, b: InvitationFields): boolean => sameInvitation(a as unknown as BriefEvent, b as unknown as BriefEvent);
function collapseInvitations<E extends InvitationFields>(lanes: readonly (Company & { events: readonly E[] })[]): Placed<E>[] {
  type Entry = { event: E; company: Company; place: number };
  const clusters: { entries: Entry[]; linked: boolean }[] = [];
  const holds = (c: { entries: Entry[] }, laneId: string) => c.entries.some((x) => x.company.laneId === laneId);
  const entries: Entry[] = lanes.flatMap((lane, place) => lane.events.map((event): Entry => ({ event, company: { laneId: lane.laneId, laneName: lane.laneName }, place })));
  // 1. Events with a meeting link: the same invitation (title, times, link) of different companies is one cluster.
  for (const e of entries.filter((x) => Boolean(x.event.meetingUrl))) {
    const twin = clusters.find((c) => c.linked && !holds(c, e.company.laneId) && same((c.entries[0] as Entry).event, e.event));
    if (twin) twin.entries.push(e);
    else clusters.push({ entries: [e], linked: true });
  }
  const linked = clusters.slice();
  // 2. Events without a link: one compatible linked cluster = join it; two or more = ambiguous, alone; none = join a cluster of link-less events of other companies, or start one.
  for (const e of entries.filter((x) => !x.event.meetingUrl)) {
    const compatible = linked.filter((c) => same((c.entries[0] as Entry).event, e.event));
    if (compatible.length === 1 && !holds(compatible[0] as { entries: Entry[] }, e.company.laneId)) (compatible[0] as { entries: Entry[] }).entries.push(e);
    else if (compatible.length > 0) clusters.push({ entries: [e], linked: true }); // ambiguous (or the company already holds the one group): a row of its own, never joined by later link-less events
    else {
      const twin = clusters.find((c) => !c.linked && !holds(c, e.company.laneId) && same((c.entries[0] as Entry).event, e.event));
      if (twin) twin.entries.push(e);
      else clusters.push({ entries: [e], linked: false });
    }
  }
  return clusters
    .map((c): Placed<E> => {
      const sorted = [...c.entries].sort((a, b) => a.place - b.place);
      return { event: (sorted[0] as Entry).event, companies: sorted.map((x) => x.company), place: (sorted[0] as Entry).place };
    })
    .sort((a, b) => a.place - b.place);
}

/**
 * An unparsable time sorts as 0 (the way `receivedMs` treats an unparsable received time), so one bad row cannot make a comparison return NaN and leave the order undefined. Defensive only: the
 * events come from `parseEvents` (packages/modules/briefing, called by `briefingFor`), which DROPS any row whose start or end does not parse and rewrites the rest as ISO strings, so an
 * unparsable `startAt` never reaches `dayKeyIn` or `formatTimeIn` (whose `new Date(...)` would throw a RangeError). Company Home has the same upstream validation.
 */
const finiteMs = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};
const startMs = (e: { startAt: string }) => finiteMs(e.startAt);
const endMs = (e: { endAt: string }) => finiteMs(e.endAt);

export type TodayRowData = {
  event: DayEvent;
  /** Every company that has this event, in group order; the first is the primary. */
  companies: Company[];
  /** Companies with a DIFFERENT timed meeting that overlaps this one and share no company with it ("Overlaps a {Company} meeting"). */
  overlapsWith: Company[];
};

/**
 * Today across the companies: all of each company's `today` events (already without declined events and de-duplicated inside the company); the same invitation in several companies is one
 * row with each company's chip; sorted all-day first, then start, then end, then the primary company's place in the group, then the event key. A timed event that overlaps a timed event of
 * another company (not the same invitation, no company in common) is flagged with that company. The overlap test is `analyzeDay`'s: start before the other's end and end after its start; all-day
 * events are not compared. Clashes inside one company keep that company's own flag.
 */
export function mergeToday(lanes: readonly CalendarLane[]): TodayRowData[] {
  const placed = collapseInvitations(lanes.map((l) => ({ laneId: l.laneId, laneName: l.laneName, events: l.calendar.access ? l.calendar.today : [] })));
  placed.sort((a, b) => Number(b.event.allDay) - Number(a.event.allDay) || startMs(a.event) - startMs(b.event) || endMs(a.event) - endMs(b.event) || a.place - b.place || a.event.key.localeCompare(b.event.key));
  return placed.map((r): TodayRowData => {
    const overlapsWith: Company[] = [];
    if (!r.event.allDay) {
      for (const o of placed) {
        if (o === r || o.event.allDay) continue;
        if (o.companies.some((c) => r.companies.some((x) => x.laneId === c.laneId))) continue;
        if (startMs(o.event) < endMs(r.event) && endMs(o.event) > startMs(r.event)) for (const c of o.companies) if (!overlapsWith.some((x) => x.laneId === c.laneId)) overlapsWith.push(c);
      }
    }
    overlapsWith.sort((a, b) => lanes.findIndex((l) => l.laneId === a.laneId) - lanes.findIndex((l) => l.laneId === b.laneId));
    return { event: r.event, companies: r.companies, overlapsWith };
  });
}

export type AheadMerged = {
  /** At most `limit` events, by start. */
  rows: { event: NotableEvent; companies: Company[] }[];
  /** Per company: its own notable events that are not shown. */
  moreIn: (Company & { count: number })[];
  /** Per company, its own meeting count for the header line. Never added up (spec P-7). */
  perCompany: (Company & { meetings: number; clashes: number })[];
};

/** The next 7 days across the companies: each company's own notable events, the same invitation drawn once with its companies, sorted by start (then all-day, then the primary's place), the first `limit` (8) shown. */
export function mergeAhead(lanes: readonly CalendarLane[], limit = 8): AheadMerged {
  const placed = collapseInvitations(lanes.map((l) => ({ laneId: l.laneId, laneName: l.laneName, events: l.calendar.access ? l.calendar.ahead : [] })));
  placed.sort((a, b) => startMs(a.event) - startMs(b.event) || Number(b.event.allDay) - Number(a.event.allDay) || a.place - b.place || a.event.key.localeCompare(b.event.key));
  const shown = placed.slice(0, Math.max(0, limit));
  const moreIn = lanes.flatMap((l) => {
    const count = placed.filter((p) => p.companies.some((c) => c.laneId === l.laneId)).length - shown.filter((p) => p.companies.some((c) => c.laneId === l.laneId)).length;
    return count > 0 ? [{ laneId: l.laneId, laneName: l.laneName, count }] : [];
  });
  const perCompany = lanes.flatMap((l) => (l.calendar.access && l.calendar.aheadSummary ? [{ laneId: l.laneId, laneName: l.laneName, ...l.calendar.aheadSummary }] : []));
  return { rows: shown.map((p) => ({ event: p.event, companies: p.companies })), moreIn, perCompany };
}

// ---------------------------------------------------------------------------------------------------------------- Today at a glance (T-318, docs/specs/group-summary.md 5)

/** One company as the combined summary takes it: its read worked (`ok`) or its mail could not be read (`failed_read`), with its own saved summary and coverage. */
export type SummaryLane = Company & { state: "ok" | "failed_read"; saved: SavedBriefingView | null; coverage: CoverageItem[] };

/**
 * The companies the combined card includes, in group order: exactly those the per-company card drew in version 1 (the person holds the mail view, or the mail read failed). A company where
 * the person lacks the mail view, that hides Mail or that refused is absent and unnamed. Pure: reads nothing.
 */
export function summaryLanesOf(results: readonly LaneResult<BriefingRead>[]): SummaryLane[] {
  const out: SummaryLane[] = [];
  for (const r of results) {
    if (mailFailed(r)) out.push({ laneId: r.laneId, laneName: r.laneName, state: "failed_read", saved: null, coverage: [] });
    else if (r.state === "ok" && hasMailView(r.value)) out.push({ laneId: r.laneId, laneName: r.laneName, state: "ok", saved: r.value.saved, coverage: r.value.brief.coverage });
  }
  return out;
}

export const SUMMARY_PRIORITIES_MAX = 5;
const PRIORITIES_PER_COMPANY = 3; // ranks 1 to 3 of each company are considered (spec 5.3); a duplicate or a dropped item does not bring in a fourth
const LINES_SHOWN = 2; // saved lines, the unit company Home uses too (the model writes one sentence per line); lines are never re-split into sentences

export type MergedPriority = { key: string; text: string; /** One company's reason; null on a row that stands for more than one company. */ reason: string | null; /** The first company is the one whose text is drawn; more than one only for equal texts. */ companies: Company[] };
export type MergedLine = { key: string; text: string };
export type CompanyStatus = {
  /** "Summary at {time}" (never for a failed summary). */
  summaryAt: string | null;
  partial: boolean;
  /** "A newer attempt at {time} could not be prepared; this is the last good summary." */
  failedLine: string | null;
  /** The company's stale-data line, prefixed with the company name. */
  staleLine: string | null;
};
export type CompanyPart = { company: Company; lines: MergedLine[]; more: MergedLine[]; status: CompanyStatus };
export type WithoutText = { company: Company; kind: "none" | "failed" | "unreadable" };
export type MergedSummary = {
  priorities: MergedPriority[];
  /** Companies with a summary, in group order. */
  parts: CompanyPart[];
  /** Companies without text, in group order (drawn after the parts). */
  without: WithoutText[];
  /** The companies with text, for the subtitle. */
  across: Company[];
};

const sameText = (t: string): string => t.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Merges the companies' already-saved summaries by rules, no model: priorities round-robin by rank in group order (at most 5; equal texts are drawn once with every company that has them),
 * the first two lines per company and the rest as "more", a status per company, and the companies without text listed after. Pure: the instant and the zone are arguments. No output item joins the
 * text of two companies: every priority, line and status line is one company's (a duplicate priority carries the first company's text).
 */
export function mergeSummaries(lanes: readonly SummaryLane[], now: Date, tz: string): MergedSummary {
  const companies: Company[] = lanes.map(({ laneId, laneName }) => ({ laneId, laneName }));
  const usable = (l: SummaryLane): SavedBriefingView | null => (l.state === "ok" && l.saved && l.saved.status !== "failed" ? l.saved : null);
  // Priorities, per company, after the display rules (a text with a masked placeholder is dropped).
  const own = lanes.map((l) => {
    const saved = usable(l);
    const list = saved ? saved.content.priorities.flatMap((p) => {
      const text = fieldText(p.text, tz);
      return text ? [{ text, reason: fieldText(p.reason, tz) }] : [];
    }) : [];
    return list;
  });
  const priorities: MergedPriority[] = [];
  for (let rank = 0; rank < PRIORITIES_PER_COMPANY; rank++) {
    lanes.forEach((l, i) => {
      const p = own[i]?.[rank];
      if (!p) return;
      const company = companies[i] as Company;
      const twin = priorities.find((x) => sameText(x.text) === sameText(p.text));
      if (twin) {
        if (!twin.companies.some((c) => c.laneId === company.laneId)) {
          twin.companies.push(company);
          twin.reason = null; // the reason is ONE company's wording: a row that stands for two companies shows none, so no company's chip sits next to another company's reason
        }
        return;
      }
      if (priorities.length >= SUMMARY_PRIORITIES_MAX) return;
      priorities.push({ key: `${l.laneId}:p${String(rank + 1)}`, text: p.text, reason: p.reason, companies: [company] });
    });
  }
  const parts: CompanyPart[] = [];
  const without: WithoutText[] = [];
  lanes.forEach((l, i) => {
    const company = companies[i] as Company;
    if (l.state === "failed_read") return void without.push({ company, kind: "unreadable" });
    if (!l.saved) return void without.push({ company, kind: "none" });
    const saved = usable(l);
    if (!saved) return void without.push({ company, kind: "failed" });
    const all = saved.content.lines.flatMap((t, idx) => {
      const text = sentencesText(t, tz);
      return text ? [{ key: `${l.laneId}:line${String(idx)}`, text }] : [];
    });
    const stale = staleDataLine(l.coverage, now, saved.preparedAt);
    parts.push({
      company,
      lines: all.slice(0, LINES_SHOWN),
      more: all.slice(LINES_SHOWN),
      status: {
        summaryAt: `Summary at ${newsTime(saved.preparedAt, tz, now)}`,
        partial: saved.status === "partial",
        failedLine: saved.lastFailedAt ? `A newer attempt at ${formatDateTimeIn(saved.lastFailedAt, tz)} could not be prepared; this is the last good summary.` : null,
        staleLine: stale ? `${chipLabel(company, companies)}: ${stale}` : null,
      },
    });
  });
  return { priorities, parts, without, across: parts.map((p) => p.company) };
}

// ---------------------------------------------------------------------------------------------------------------- Group Calendar (T-312, docs/specs/group-view.md 11.1)

/** One company's Calendar answer for the period (the existing `calendarFor` value), with the company it belongs to. Only companies that were read (not hidden, not refused) are given. */
export type CalendarDataLane = Company & { data: CalendarData };

/** An event as the group draws it: the first company's own event (its links, time, account), with every company that has the same invitation. */
export type MergedCalendarEvent = CalendarEvent & { companies: Company[] };

export type CalendarNotice = Company & { kind: "not_connected" | "unavailable" };

export type CalendarMerged = {
  /** Every company's events, the same invitation once; keys carry the company code (unique across the group). */
  events: MergedCalendarEvent[];
  /** The legend: each connected company with its own accounts (never another company's). */
  legend: (Company & { accounts: CalendarAccount[] })[];
  /** Every account of the legend in one list, each with its own colour (an index into the page's palette) across the whole group. */
  accounts: CalendarAccount[];
  /** Companies with no calendar to draw, and why. */
  notices: CalendarNotice[];
  /** Companies whose events were cut at `EVENT_CAP` ("more than shown"), per company. */
  truncated: Company[];
};

/**
 * The companies' calendars as one: events of every connected company (each already capped at EVENT_CAP and de-duplicated inside its company by `calendarFor`), the same invitation seen in two
 * companies drawn once with both companies (`collapseInvitations`, the rule of Home's Today), sorted by start, then the company's place in the group, then the key. The legend is grouped by
 * company and every account gets its own colour across the group (colours are distinct for up to 6 accounts and then repeat, as on the company page). A company that is not connected or could not be read is a notice; a company whose role has no calendar (`no_access`) is silent, as a hidden one (spec 13.2 test 2). Pure: no I/O, no clock, no sum.
 */
export function mergeCalendars(lanes: readonly CalendarDataLane[]): CalendarMerged {
  const connected = lanes.flatMap((l) => (l.data.state === "connected" ? [{ laneId: l.laneId, laneName: l.laneName, events: l.data.events.map((e) => ({ ...e, key: `${l.laneId}:${e.key}` })), accounts: l.data.accounts, truncated: l.data.truncated }] : []));
  const placed = collapseInvitations(connected);
  placed.sort((a, b) => startMs(a.event) - startMs(b.event) || a.place - b.place || a.event.key.localeCompare(b.event.key));
  let colour = 0;
  const legend = connected.flatMap((l) => (l.accounts.length > 0 ? [{ laneId: l.laneId, laneName: l.laneName, accounts: l.accounts.map((a): CalendarAccount => ({ ...a, colour: colour++ })) }] : []));
  const notices = lanes.flatMap((l): CalendarNotice[] => (l.data.state === "not_connected" || l.data.state === "unavailable" ? [{ laneId: l.laneId, laneName: l.laneName, kind: l.data.state }] : []));
  return {
    events: placed.map((p) => ({ ...p.event, companies: p.companies })),
    legend,
    accounts: legend.flatMap((l) => l.accounts),
    notices,
    truncated: connected.filter((l) => l.truncated).map(({ laneId, laneName }) => ({ laneId, laneName })),
  };
}

// ---------------------------------------------------------------------------------------------------------------- Group Messages (T-315, docs/specs/group-view.md 11.4)

export type ChatLane = Company & { rows: readonly GroupChatRow[] };
export type MergedChat = { company: Company; row: GroupChatRow };

/**
 * The companies' chat lists as one, newest first by Microsoft's time of the newest message; a chat with no preview time sorts last. Ties: the company's place in the group, then the account's
 * order, then the chat key (a total order). A row is an (account, chat) pair of ONE company and keeps that company; two companies' chats are never joined. Pure: nothing is read, counted or stored.
 */
export function mergeChats(lanes: readonly ChatLane[]): MergedChat[] {
  const at = (r: GroupChatRow): number => {
    const ms = r.at === null ? Number.NaN : Date.parse(r.at);
    return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
  };
  const all = lanes.flatMap((l, place) => l.rows.map((row) => ({ company: { laneId: l.laneId, laneName: l.laneName }, row, place, ms: at(row) })));
  all.sort((a, b) => (a.ms === b.ms ? 0 : b.ms > a.ms ? 1 : -1) || a.place - b.place || a.row.ord - b.row.ord || a.row.key.localeCompare(b.row.key));
  return all.map(({ company, row }) => ({ company, row }));
}

// ---------------------------------------------------------------------------------------------------------------- Inbox (T-313)

/** One company's Inbox page as the merge takes it: the rows of its own page (newest first, its own order), the cursor it was read from and the cursor of its next page. */
export type InboxLane = Company & {
  rows: readonly InboxRow[];
  /** The company's cursor for this page (null: its first page). */
  since: InboxCursor | null;
  /** The company's own next-page cursor (null: it has no older mail). */
  next: InboxCursor | null;
  /** The read failed: nothing was seen, so the company's cursor must stay where it was (it is not "finished"). */
  failed?: true;
  /** The company's cursor said it has no older mail: it was not read. */
  ended?: true;
};

/** The address key of one company's Inbox cursor. The code is ALWAYS a member's: the reader builds the key from each member of the access check and never takes a code from the address. */
export const cursorKeyOf = (laneId: string): string => `c.${laneId}`;
/** The cursor value that says a company has no older mail than the page before. */
export const CURSOR_END = "end";

/** What one company's cursor is in the NEXT page's address: a position, "the end" (no older mail), or nothing (its first page, still unseen). */
export type NextCursor = InboxCursor | "end" | null;

export type MergedInboxRow = { company: Company; row: InboxRow };
export type InboxMerged = {
  /** At most `limit` rows, newest first. */
  rows: MergedInboxRow[];
  /** Per company, the cursor its next page starts from. A cursor moves only past the company's OWN shown rows. */
  next: { laneId: string; cursor: NextCursor }[];
  /** Some company has older mail than this page shows. */
  more: boolean;
};

const rowMs = (r: InboxRow): number => {
  const ms = Date.parse(r.receivedAt);
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * Merges the companies' Inbox pages: newest first, ties by the company's place in the group, then the row's place in its own company's list (that list is already ordered by time and message id by
 * the company's SQL, and a company's rows are never re-ordered here, so its shown rows are always a prefix of its page). Shows the first `limit` (the company page's own page size, 50). A company's next cursor
 * advances only past ITS shown rows: all of its page shown -> its own next cursor (or the end); some of it shown -> the last row shown; none shown -> where it was. Paging forward therefore shows every
 * message exactly once. Pure: no read, no clock.
 */
export function mergeInbox(lanes: readonly InboxLane[], limit: number): InboxMerged {
  type Candidate = { place: number; index: number; row: InboxRow };
  const candidates: Candidate[] = lanes.flatMap((lane, place) => lane.rows.map((row, index) => ({ place, index, row })));
  candidates.sort((a, b) => rowMs(b.row) - rowMs(a.row) || a.place - b.place || a.index - b.index);
  const shown = candidates.slice(0, Math.max(0, limit));
  const shownIn = lanes.map((_, place) => shown.filter((s) => s.place === place).length);
  let more = false;
  const next = lanes.map((lane, place): { laneId: string; cursor: NextCursor } => {
    const n = shownIn[place] ?? 0;
    if (lane.ended) return { laneId: lane.laneId, cursor: "end" };
    if (lane.failed) {
      // Its cursor stays where it was. A company already being paged (it has a cursor) may have older mail: the "older" link stays so the list never ends silently; a first page that failed has nothing to page from.
      if (lane.since !== null) more = true;
      return { laneId: lane.laneId, cursor: lane.since };
    }
    let cursor: NextCursor;
    if (n < lane.rows.length) {
      if (n === 0) cursor = lane.since;
      else {
        const last = lane.rows[n - 1] as InboxRow;
        cursor = { before: last.receivedAt, id: last.messageId };
      }
    } else cursor = lane.next ?? "end";
    if (cursor !== "end") more = true;
    return { laneId: lane.laneId, cursor };
  });
  return {
    rows: shown.map(({ place, row }) => ({ company: { laneId: (lanes[place] as InboxLane).laneId, laneName: (lanes[place] as InboxLane).laneName }, row })),
    next,
    more,
  };
}

/** T-327, T-328: the address keys of the chosen company (a member's code, looked up) and mailbox (a connection id, looked up among the caller's own mailboxes of that company). Written only here and by the page from looked-up values. */
export const COMPANY_KEY = "company";
export const MAILBOX_KEY = "mailbox";

/**
 * T-327: the company the address chose is used only if its read answered with mail the person can see: the read failed (its own notice is shown), or it listed rows or mailboxes. A company that hides Mail, was
 * refused, or has neither a row nor a mailbox for this person (no mail view, nothing connected) means "all companies": the choice is dropped and never echoed.
 */
export function choiceHolds(out: LaneOutcome<InboxLaneRead>): boolean {
  if (out.state === "unavailable") return true;
  if (out.state !== "ok") return false;
  const v = out.value;
  // An ended company (its older mail is used up) holds only by its own Coverage, like any company: a role without the mail view lists no mailbox and shows nothing.
  if (v.kind === "ended") return (v.mailboxes?.length ?? 0) > 0;
  if (v.kind === "list") return v.view.unavailable === true || v.view.rows.length > 0 || (v.view.mailboxes?.length ?? 0) > 0;
  return false;
}

/** The address of one group Inbox state: only values the page has already looked up (a member's code, a mailbox id from the company's own Coverage list, a validated filter and cursors). */
export function inboxAddress(base: string, a: { filter?: string; company?: string | null; mailbox?: string | null; cursors?: readonly { laneId: string; value: string }[] }): string {
  const q = new URLSearchParams();
  if (a.filter && a.filter !== "all") q.set("filter", a.filter);
  if (a.company) {
    q.set(COMPANY_KEY, a.company);
    if (a.mailbox) q.set(MAILBOX_KEY, a.mailbox);
  }
  for (const c of a.cursors ?? []) q.set(cursorKeyOf(c.laneId), c.value);
  const text = q.toString();
  return text === "" ? base : `${base}?${text}`;
}

const PANE_FILTERS = new Set(["unread", "important"]);
const PANE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A cursor value as the list writes it: `end`, or `<ISO time>|<message id>` (the id's characters are the company route's). Shape only: the list itself checks it again with the company Inbox page's own rules. */
const PANE_CURSOR = /^\d{4}-\d{2}-\d{2}T[0-9:.]{1,16}(?:Z|[+-]\d{2}:\d{2})\|[A-Za-z0-9_=@.+:-]{1,512}$/;

/**
 * T-373: the group list's query as it rides on the reading pane's address (`?filter=&view=&company=&mailbox=&c.<CODE>=`), REBUILT from accepted values only (never copied through): `view` only as `waiting`, `filter` only
 * as `unread` / `important`, `company` only when it is exactly the code of a member (and then, `mailbox` only as a plain uuid), and a cursor key only for a MEMBER's code (built with `cursorKeyOf`) with a value of the
 * cursor's own shape. "Still waiting" carries nothing else (it has no paging and no choice). Pure. Returns the text after `?` ("" when there is none).
 */
export function paneListQuery(address: Record<string, string | string[] | undefined>, members: readonly string[]): string {
  const one = (v: string | string[] | undefined): string | undefined => (typeof v === "string" ? v : undefined);
  if (one(address.view) === "waiting") return "view=waiting";
  const filter = one(address.filter);
  const asked = one(address[COMPANY_KEY]);
  const company = asked !== undefined ? members.find((m) => m === asked) : undefined;
  const box = one(address[MAILBOX_KEY]);
  const cursors = members.flatMap((laneId) => {
    const v = one(address[cursorKeyOf(laneId)]);
    return v !== undefined && (v === CURSOR_END || (PANE_CURSOR.test(v) && !Number.isNaN(Date.parse(v.slice(0, v.indexOf("|")))))) ? [{ laneId, value: v }] : [];
  });
  return inboxAddress("", { filter: filter !== undefined && PANE_FILTERS.has(filter) ? filter : "all", company: company ?? null, mailbox: company !== undefined && box !== undefined && PANE_UUID.test(box) ? box.toLowerCase() : null, cursors }).replace(/^\?/, "");
}

/** T-373: the address of one mail in the group pane: `<base>/<CODE>/<encoded id>` plus the list's query. `laneId` is a member's own code (the row's company), never an address value. */
export const groupMailHref = (base: string, laneId: string, messageId: string, query: string): string => `${base}/${laneId}/${encodeURIComponent(messageId)}${query === "" ? "" : `?${query}`}`;

/** One company's mailboxes and the rows of its shown list, as the make-up line takes them. */
export type MakeUpLane = Company & { mailboxes: readonly MailboxTag[] };
export type MakeUp = { shown: number; mailboxes: number; parts: { connectionId: string; account: string; company: Company; count: number }[]; /** Rows drawn from a connection that Coverage does not list (a disconnected mailbox) in a company that lists others. */ unlisted: number };

/**
 * T-327: how the rows ON THE SCREEN split over the mailboxes (no read of its own): the rows drawn, the number of mailboxes, and per mailbox its rows (most first; ties in group order, then address).
 * A row of a company that lists mailboxes but not the row's own connection counts as `unlisted` ("from a mailbox that is no longer connected"), so the numbers still add up to the rows drawn.
 * Null when it cannot be said exactly: fewer than two mailboxes, or a drawn row of a company with NO listed mailbox (its Coverage failed or lists none: nothing is known, rows stay unlabelled), or a row
 * claiming another company's mailbox.
 */
export function makeUpOf(rows: readonly MergedInboxRow[], lanes: readonly MakeUpLane[]): MakeUp | null {
  const known = new Map<string, { account: string; company: Company; place: number }>();
  lanes.forEach((l, place) => {
    for (const m of l.mailboxes) known.set(m.connectionId, { account: m.account, company: { laneId: l.laneId, laneName: l.laneName }, place });
  });
  if (known.size < 2) return null;
  const counts = new Map<string, number>();
  const withMailboxes = new Set(lanes.filter((l) => l.mailboxes.length > 0).map((l) => l.laneId));
  let unlisted = 0;
  for (const { company, row } of rows) {
    const mb = row.connectionId ? known.get(row.connectionId) : undefined;
    if (mb && row.connectionId) {
      if (mb.company.laneId !== company.laneId) return null;
      counts.set(row.connectionId, (counts.get(row.connectionId) ?? 0) + 1);
    } else if (withMailboxes.has(company.laneId)) unlisted += 1;
    else return null; // Coverage failure (or none listed) for this company: nothing is known, so no line
  }
  const parts = [...known.entries()]
    .map(([connectionId, m]) => ({ connectionId, account: m.account, company: m.company, count: counts.get(connectionId) ?? 0, place: m.place }))
    .sort((a, b) => b.count - a.count || a.place - b.place || a.account.localeCompare(b.account) || a.connectionId.localeCompare(b.connectionId))
    .map(({ connectionId, account, company, count }) => ({ connectionId, account, company, count }));
  return { shown: rows.length, mailboxes: known.size, parts, unlisted };
}

// ---------------------------------------------------------------------------------------------------------------- Combined paragraph (T-322)

/**
 * What the card may draw of the model-written paragraph (spec 6.3, 6.8). `show` carries the sentences, the companies it covers (names from the lane records) and the EARLIEST summary time of the
 * summaries it was written from. The other three carry nothing: `none` (nothing stored, or fewer than two companies qualify, or a read is unknown), `stale` (a copy exists but does not match
 * this render) and `failed` (the newest matching set is a failed one).
 */
export type CombinedPick = { state: "show"; lines: string[]; companies: Company[]; summaryAt: string } | { state: "none" | "stale" | "failed" };

/** "Alpha Co", "Alpha Co and Beta Co", "Alpha Co, Beta Co and Gamma Co" (T-323: the heading of the paragraph). */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] as string}`;
}

/** The time under the paragraph, in the wording company Home's summary uses ("today 9:12 AM"). */
export const paragraphTime = (iso: string, tz: string, now: Date): string => newsTime(iso, tz, now);

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Whether a paragraph may be shown, from each member company's own answer. Nothing in SQL ties the copies of one paragraph together (each company holds its own row), so ALL of these must hold,
 * compared element by element: at least two companies qualify on this render; each qualifying company returned a copy; every copy has the SAME `combo_id`, the SAME `lanes` and the SAME
 * `source_briefing_ids`; `lanes` is exactly the sorted set of the companies qualifying now (not a subset, not a superset); each company's source id is its CURRENT latest summary; every copy is
 * `ready`; every copy holds identical lines. A mismatch is `stale`; a matching set with a failed copy is `failed`; an unreadable or unknown company (`unavailable`) is `none`. Pure.
 */
export function pickCombined(results: readonly LaneResult<CombinedLaneRead>[]): CombinedPick {
  const none = { state: "none" } as const;
  const stale = { state: "stale" } as const;
  if (new Set(results.map((r) => r.laneId)).size !== results.length) return none;
  // A company whose read failed is unknown: it may or may not qualify, so no paragraph is judged on this render.
  if (results.some((r) => r.state === "unavailable")) return none;
  const qual = results.flatMap((r) => (r.state === "ok" && r.value.qualifies ? [{ r, v: r.value }] : [])).sort((a, b) => (a.r.laneId < b.r.laneId ? -1 : a.r.laneId > b.r.laneId ? 1 : 0));
  if (qual.length < 2) return none;
  const copies = qual.map((q) => q.v.copy);
  if (copies.every((c) => c === null)) return none;
  const have = copies.filter((c): c is CombinedCopy => c !== null);
  if (have.length !== copies.length) return stale; // a missing copy
  const first = have[0] as CombinedCopy;
  const lanes = qual.map((q) => q.r.laneId);
  const current = qual.map((q) => q.v.summaryId);
  const matches = have.every((c) => c.comboId === first.comboId && sameList(c.lanes, first.lanes) && sameList(c.sourceIds, first.sourceIds));
  if (!matches || !sameList(first.lanes, lanes) || !sameList(first.sourceIds, current)) return stale;
  if (have.some((c) => c.status !== "ready")) return { state: "failed" };
  if (!have.every((c) => sameList(c.lines, first.lines)) || first.lines.length === 0) return stale;
  return {
    state: "show",
    lines: [...first.lines],
    companies: qual.map((q) => ({ laneId: q.r.laneId, laneName: q.r.laneName })),
    summaryAt: qual.map((q) => q.v.summaryAt).reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)),
  };
}

// ---------------------------------------------------------------------------------------------------------------- One Messages list (T-401)

/** What opens when a row is chosen: a mail (the path `/group/messages/<CODE>/<id>`), a Teams chat (`conn` + `chat`) or a Signal conversation (`signal` + the row's company). */
export type MessageOpen = { kind: "email"; messageId: string } | { kind: "teams"; conn: string; chat: string } | { kind: "signal"; id: string };
/** One row of the one list: where it came from (`source`, `sourceLabel`), whose it is (`company`: the READ's own, never the row's), and the parts the three sources have in common. */
export type MessageItem = {
  source: "email" | "teams" | "signal";
  sourceLabel: string;
  company: Company;
  title: string;
  preview: string;
  /** ISO time used for the order only (null: no time, sorts last). */
  at: string | null;
  /** The time as the row shows it. */
  when: string;
  unread: boolean;
  open: MessageOpen;
};

/** The three sources as ONE list, newest first. Ties keep the order given (email, Teams, Signal, then the company's place in the group). Pure: nothing is read, counted or stored. */
export function mergeMessageItems(items: readonly MessageItem[]): MessageItem[] {
  const ms = (i: MessageItem): number => {
    const t = i.at === null ? Number.NaN : Date.parse(i.at);
    return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
  };
  return items
    .map((item, index) => ({ item, index, t: ms(item) }))
    .sort((a, b) => (a.t === b.t ? a.index - b.index : b.t > a.t ? 1 : -1))
    .map((x) => x.item);
}
