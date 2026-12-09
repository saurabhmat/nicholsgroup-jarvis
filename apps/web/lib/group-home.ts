// Group Home fan-out (T-308, docs/specs/group-view.md 8). THE ONE PLACE where the group view reaches the companies' data. A group file never issues a query: every read is an
// EXISTING per-company loader (the ones company Home uses), called once per member company with that member's lane id, and ONLY through `perLane` below. The members come
// from `loadGroup().members` (this request's own allowed-lane list), never from the URL, a form or storage. Two companies share one database and one user token, so a read
// without a lane filter would return both companies' rows mixed: nothing here may ever take a list of lanes or "group". `tests/group-structure.test.ts` scans this folder and
// `lib/group-home.test.ts` proves, with fake loaders, who is called and with what.
// One company failing never hides or delays another: each member's read is its own promise that never rejects; a failure is that company's `unavailable` (or `no_access`
// when its own check refused), logged with the lane id, the section and an error NAME only.
import { AuthError, type Guards } from "@nichols/core/auth";
import type { LaneModule } from "@nichols/core/lane-config";
import type { LaneSummary } from "@nichols/core/lanes";
import { waitingCount } from "./approvals-count";
import { calendarFor, type CalendarData } from "./calendar-page";
import { parseCalendarQuery, periodFor, ymdOf, type Period, type Ymd } from "./calendar-time";
import { briefingFor, latestBriefing, withSummaryApplied, type BriefingView, type MailSection, type SavedBriefingView } from "./briefing";
import { combinedEligible, latestCombined, type CombinedCopy } from "./combined-summary";
import { firstNameFor } from "./first-name";
import { parsePeriod, financeOverviewFor, financePnlFor, type FinanceOverview, type FinancePeriod, type FinancePnl } from "./finance-page";
import { hasFinanceView, homeFinanceFor, type HomeFinanceView } from "./home-finance";
import { homeFinanceDetailFor, type HomeFinanceDetail } from "./home-finance-detail";
import { inboxFor, isWaitingView, mailboxesFor, mailboxIdOf, PAGE_SIZE, parseInboxQuery, waitingFor, type InboxCursor, type InboxFilter, type InboxView, type MailboxTag, type WaitingView } from "./inbox";
import type { NavKey } from "@nichols/ui";
import { guards } from "./guards";
import { choiceHolds, COMPANY_KEY, CURSOR_END, cursorKeyOf, MAILBOX_KEY } from "./group-merge";
import { isLoadedGroup, type LoadedGroup } from "./group-page";
import { HOME_TZ } from "./home-tz";
import { emailWriteAllowed, laneGate, type LaneGate } from "./lane-modules";
import { microsoftReplyableFor } from "./reply-microsoft-live";
import { loadChatLists, type ChatRowView, type ChatSource } from "./teams-chats";
import { teamsSectionFor } from "./teams-connection";
import { signalGroupFor } from "./signal-texts-real";
import type { GroupSignalRead } from "./signal-texts";
import { messagesStateOf, type MessagesState } from "./teams-messages";


/** The per-company loaders the group Home uses, by name, so a test can replace each with a fake. The real ones are the loaders company Home calls. */
export type GroupDeps = {
  guards: () => Promise<Guards>;
  firstNameFor: (g: Pick<Guards, "requireLane">, laneId: string) => Promise<string | undefined>;
  laneGate: (laneId: string) => Promise<LaneGate>;
  briefingFor: typeof briefingFor;
  latestBriefing: typeof latestBriefing;
  waitingCount: typeof waitingCount;
  homeFinanceFor: typeof homeFinanceFor;
  hasFinanceView: typeof hasFinanceView;
  /** T-313: the company Inbox page's own two list loaders. */
  inboxFor: typeof inboxFor;
  waitingFor: typeof waitingFor;
  /** T-327: the caller's own mailboxes of one company (Coverage), for the chips of a company whose list was not read because another company was chosen. */
  mailboxesFor: typeof mailboxesFor;
  /** T-314: the company Finance page's own other three reads (`homeFinanceFor` is above). */
  homeFinanceDetailFor: typeof homeFinanceDetailFor;
  financePnlFor: typeof financePnlFor;
  financeOverviewFor: typeof financeOverviewFor;
  /** T-316: company Home's two Reply answers (lib/lane-modules `emailWriteAllowed`; the Microsoft reply check, lib/reply-microsoft-live `microsoftReplyableFor`). Reads only. */
  emailWriteAllowed: (client: unknown, laneId: string) => Promise<boolean>;
  microsoftReplyable: (laneId: string, sourceOf: Readonly<Record<string, { provider: string }>> | undefined) => Promise<ReadonlySet<string>>;
  /** T-312: the company Calendar page's own loader. */
  calendarFor: typeof calendarFor;
  /** T-315: the company Messages page's own connect state (`teamsSectionFor` with `messagesStateOf`, as its `messagesState`). */
  teamsChatState: (g: Guards, laneId: string) => Promise<MessagesState>;
  /** T-315: the company Messages page's own chat-list read (`ChatListColumn` calls it). */
  loadChatLists: typeof loadChatLists;
  /** T-322: the combined summary's two per-company reads (lib/combined-summary): the eligibility rule the run uses, and this company's own stored copy. Reads only. */
  combinedEligible: typeof combinedEligible;
  latestCombined: typeof latestCombined;
  /** T-396: the company Messages page's own Signal conversation list (lib/signal-texts, database only): null when the company is silent there. */
  signalGroup: (laneId: string) => Promise<GroupSignalRead | null>;
  /** T-315 F2: the deadline of one company's Messages read, in ms (tests inject a short one; the public reader uses `MESSAGES_DEADLINE_MS`). */
  messagesDeadlineMs?: number;
};
// Repeats exactly the two calls of the company Messages page's private `messagesState` (components/messages-page.tsx): `teamsSectionFor(g, laneId, undefined, undefined, { keepEmpty: true })`, then `messagesStateOf`.
const teamsChatState = async (g: Guards, laneId: string): Promise<MessagesState> => messagesStateOf(await teamsSectionFor(g, laneId, undefined, undefined, { keepEmpty: true }));
// T-316: this file never holds the approvals module's own dependencies: the Microsoft reply check comes ready-made (a read) from lib/reply-microsoft-live.
const realDeps: GroupDeps = { emailWriteAllowed, microsoftReplyable: microsoftReplyableFor, guards, firstNameFor, laneGate, briefingFor, latestBriefing, waitingCount, homeFinanceFor, hasFinanceView, inboxFor, waitingFor, mailboxesFor, homeFinanceDetailFor, financePnlFor, financeOverviewFor, calendarFor, teamsChatState, loadChatLists, combinedEligible, latestCombined, signalGroup: signalGroupFor };

/** A member company as the group sections carry it: its code and display name from the lane record (never from row content). */
export type GroupMember = Pick<LaneSummary, "laneId" | "name">;

/** Which parts a company shows (its own module list), kept even when its read failed, so a failure line is drawn only in a section that company belongs to. */
export type ShownParts = { mail: boolean; calendar: boolean };

/** What one company's read answered, before the company is attached. `unavailable` may say which parts the company shows; without it nothing is known and every section may say so. */
export type LaneOutcome<T> = { state: "ok"; value: T } | { state: "unavailable"; shown?: ShownParts } | { state: "no_access" | "hidden" };

/** One company's result: always says which company it belongs to. `hidden`: the company's own module list hides the part; `no_access`: its role or check gives nothing. */
export type LaneResult<T> = { laneId: string; laneName: string } & LaneOutcome<T>;

/** Lane codes are upper-case letters (the router, the database and ENABLED_LANES); anything else is never passed to a loader. */
export const LANE_CODE = /^[A-Z]{1,8}$/;

export const hiddenLane = { state: "hidden" } as const;
export const noAccessLane = { state: "no_access" } as const;
export const okLane = <T>(value: T): LaneOutcome<T> => ({ state: "ok", value });

const errorKind = (e: unknown): string => (e instanceof Error ? e.constructor.name : typeof e);

/** The one log line of a failed company read: the lane id, the section and the error NAME only (never a message, subject, name or figure). */
function logUnavailable(laneId: string, section: string, e: unknown): void {
  console.warn("[group] section unavailable", { laneId, section, error: errorKind(e) });
}

/**
 * Runs `read` once for each member company, in parallel, with that member's lane id and nothing else. Returns one promise per member, in member order; none of them rejects.
 * A member whose code is not a plain lane code is not read at all. `section` names the part of the page, for the log line only.
 */
export function perLane<T>(group: { readonly members: readonly GroupMember[] }, section: string, read: (laneId: string) => Promise<LaneOutcome<T>>): Promise<LaneResult<T>>[] {
  return group.members.map(async (m): Promise<LaneResult<T>> => {
    const { laneId, name: laneName } = m;
    if (typeof laneId !== "string" || !LANE_CODE.test(laneId)) return { laneId: String(laneId), laneName, state: "unavailable" };
    try {
      const out = await read(laneId);
      // The company is attached AFTER the reader's answer, so an answer can never change which company a result belongs to.
      return { ...out, laneId, laneName } as LaneResult<T>;
    } catch (e) {
      // Only the lane id, the section and the error NAME (never a message, subject, name or figure).
      logUnavailable(laneId, section, e);
      return { laneId, laneName, state: e instanceof AuthError ? "no_access" : "unavailable" };
    }
  });
}

/** Waits for every company's answer (they never reject): for the merged lists, which need all members. */
export function settled<T>(results: readonly Promise<LaneResult<T>>[]): Promise<LaneResult<T>[]> {
  return Promise.all(results);
}

/**
 * T-325: starts a company's first read BESIDE its module gate, as the company pages do since T-276 (their read starts with the gate, not after it): the gate is the module list (`laneGate`, shared
 * with the menu through the request's cache) and the read is whatever the section needs first. The caller awaits the gate first and drops the read's answer when the company hides the module, so a
 * hidden company is still never drawn; a failure of a read nobody uses is swallowed here (it can never be an unhandled rejection), and a failure of a read that IS used reaches the caller when it awaits `read`.
 * Only SQL reads are started this way: an external call (Teams) still waits for the gate.
 */
function beside<R>(deps: GroupDeps, laneId: string, start: () => Promise<R>): { gate: Promise<LaneGate>; read: Promise<R> } {
  const gate = deps.laneGate(laneId);
  const read = start();
  read.catch(() => undefined);
  return { gate, read };
}
const shows = async (gate: Promise<LaneGate>, module: LaneModule): Promise<boolean> => (await gate).visible(module);

/**
 * The greeting's first name: the person's own profile row, read through the FIRST member's lane check (the same row whichever company is asked). One read, one member, through
 * `perLane`. Undefined when it cannot be read: the greeting then has no name.
 */
export async function groupFirstNameWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<string | undefined> {
  const first = group.members.slice(0, 1);
  const [result] = await settled(
    perLane({ members: first }, "greeting", async (laneId) => {
      const name = await deps.firstNameFor(await deps.guards(), laneId);
      return okLane(name);
    }),
  );
  return result?.state === "ok" ? result.value : undefined;
}

// The public readers (`groupFirstName`, `readBriefings`, `readApprovals`) take ONLY the object `loadGroup()` returned (this request's own access check) and no `deps`: any other
// value (a hand-built `{ members }`, a spread copy, `group.lanes`) is refused with an error that names no company. A throw, never an empty list: failing closed and loudly. The `...With`
// forms take the dependencies and exist for the fake-loader test only (no other group file may name them: FANOUT_ONLY_IDENTIFIERS).
const NOT_LOADED = "group readers take the object loadGroup() returned";

/** The greeting's first name (see `groupFirstNameWith`), for the group `loadGroup()` returned. */
export async function groupFirstName(group: LoadedGroup): Promise<string | undefined> {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return groupFirstNameWith(group, realDeps);
}

/** What one company's mail, calendar and saved summary reads gave (read ONCE per company; the attention list, Today, Next 7 days and the combined summary card all use it). */
export type BriefingRead = {
  /** The company's own briefing view: its mail, calendar, coverage and config, for the caller's own accounts in that company. */
  brief: BriefingView;
  /** The company's latest saved summary (null: none yet, or unreadable). */
  saved: SavedBriefingView | null;
  /** The mail section after that company's own summary removed its "no reply needed" items; no access when the company hides Mail. */
  mail: MailSection;
  /** The calendar section; no access when the company hides Calendar. */
  calendar: BriefingView["calendar"];
  /** The company shows Mail (and so its summary). */
  mailShown: boolean;
  calendarShown: boolean;
  /** The caller is owner or admin_technical in THIS company (company Settings opens for them: the "no mailbox connected" line links there). */
  isAdmin: boolean;
  /**
   * T-316: whether company Home would draw Reply for this person in this company, and for which Microsoft connections. Started after the company's reads answered and awaited only by the
   * attention rows (no other section waits for it); it never rejects (a failure means no Reply). The same answers as company Home: owner or admin_technical (`isAdmin`), the lane policy allows
   * an email write (asked only when the company limits itself, as Home does), and the Microsoft reply check for that company's own Microsoft rows.
   */
  reply?: Promise<ReplyRights>;
};

/** What the Reply control needs for one company (see `BriefingRead.reply`). */
export type ReplyRights = { canReply: boolean; microsoft: ReadonlySet<string> };
const NO_REPLY: ReplyRights = { canReply: false, microsoft: new Set<string>() };

/**
 * Per company: its module list (`laneGate`), then, when it shows Mail or Calendar, the SAME two reads company Home makes (`briefingFor`, `latestBriefing`) with that company's client,
 * the instant `now` and the shared zone. A company that shows neither is `hidden`; a company whose reads failed (`briefingFor` answers an outage view) is `unavailable`.
 * Returns one promise per company, so a slow company never holds a fast one.
 */
export function readBriefingsWith(group: { readonly members: readonly GroupMember[] }, now: Date, deps: GroupDeps): Promise<LaneResult<BriefingRead>>[] {
  return perLane(group, "briefing", async (laneId): Promise<LaneOutcome<BriefingRead>> => {
    // The module list (never throws: an unreadable list means "shows everything") and the company's reads start together (T-325); the list tells a failed company which sections it belongs to.
    const { gate: gateP, read } = beside(deps, laneId, async () => {
      const g = await deps.guards();
      const { client } = await g.requireLane(laneId);
      const [brief, saved, isAdmin] = await Promise.all([
        deps.briefingFor(client, laneId, now, HOME_TZ),
        deps.latestBriefing(client, laneId),
        g.requireRole(laneId, ["owner", "admin_technical"]).then(() => true, () => false),
      ]);
      return { brief, saved, isAdmin, client };
    });
    const gate = await gateP;
    const mailShown = gate.visible("comms");
    const calendarShown = gate.visible("calendar");
    if (!mailShown && !calendarShown) return hiddenLane;
    const shown: ShownParts = { mail: mailShown, calendar: calendarShown };
    try {
      const { brief, saved, isAdmin, client } = await read;
      if (brief.unavailable) return { state: "unavailable", shown };
      const mailOpen = mailShown && brief.mail.access;
      const reply: Promise<ReplyRights> =
        mailOpen && isAdmin
          ? (async () => {
              if ((await gateP).limited && !(await deps.emailWriteAllowed(client, laneId))) return NO_REPLY;
              const sourceOf = brief.mail.access ? brief.mail.sourceOf : undefined;
              const microsoft = Object.values(sourceOf ?? {}).some((t) => t.provider === "microsoft") ? await deps.microsoftReplyable(laneId, sourceOf).catch((): ReadonlySet<string> => new Set<string>()) : new Set<string>();
              return { canReply: true, microsoft };
            })().catch(() => NO_REPLY)
          : Promise.resolve(NO_REPLY);
      return okLane<BriefingRead>({
        brief,
        saved,
        // A partial outage (`unavailable: true` on the mail or calendar part) is kept: the sections say "could not be loaded" for that company.
        mail: mailShown ? withSummaryApplied(brief.mail, saved) : { access: false },
        calendar: calendarShown ? brief.calendar : { access: false },
        mailShown,
        calendarShown,
        isAdmin,
        reply,
      });
    } catch (e) {
      if (e instanceof AuthError) throw e; // refused: no_access, no line
      logUnavailable(laneId, "briefing", e);
      return { state: "unavailable", shown };
    }
  });
}

/** Per company: the briefing reads (see `readBriefingsWith`), for the group `loadGroup()` returned. */
export function readBriefings(group: LoadedGroup, now: Date): Promise<LaneResult<BriefingRead>>[] {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readBriefingsWith(group, now, realDeps);
}

/**
 * Per company: how many approvals wait for the caller there (`waitingCount`, the read company Home's banner makes), only when the company's module list shows Approvals. A company that
 * hides Approvals is `hidden`; the count is 0 when the caller may see none or the read failed (company Home draws nothing then, and so does the group). One promise per company: each
 * company's line streams on its own.
 */
export function readApprovalsWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<LaneResult<number>>[] {
  return perLane(group, "approvals", async (laneId) => {
    const { gate, read } = beside(deps, laneId, async () => deps.waitingCount(await deps.guards(), laneId));
    if (!(await shows(gate, "approvals"))) return hiddenLane;
    return okLane(await read);
  });
}

/** Per company: the approvals waiting (see `readApprovalsWith`), for the group `loadGroup()` returned. */
export function readApprovals(group: LoadedGroup): Promise<LaneResult<number>>[] {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readApprovalsWith(group, realDeps);
}

// ---------------------------------------------------------------------------------------------------------------- Calendar (T-312)

/** The only parts of the address a group page reads. Never a lane, a connection or an account. */
type CalendarQuery = Readonly<Record<string, string | string[] | undefined>>;

/** The page's period (validated by the company page's own parser), the day it is anchored on and one promise per company. */
export type CalendarRead = { today: Ymd; period: Period; results: Promise<LaneResult<CalendarData>>[] };

/**
 * Per company: its own Calendar page read (`calendarFor`, the loader the company page calls) for the same period, once per member with that member's lane id, only when the company's module
 * list shows Calendar (otherwise `hidden`). From the address ONLY `view` and `date` are taken, and `parseCalendarQuery` (the company page's parser) validates them. A refused company is `no_access`
 * (no line); a role without a calendar is an ok value whose state is `no_access` (the company page says so too). The loader never throws for an outage: it answers `unavailable`.
 */
export function readCalendarsWith(group: { readonly members: readonly GroupMember[] }, query: CalendarQuery, deps: GroupDeps, now: Date = new Date()): CalendarRead {
  const today = ymdOf(now.getTime());
  const q = parseCalendarQuery({ view: query.view, date: query.date }, today);
  const period = periodFor(q.view, q.date);
  const results = perLane(group, "calendar", async (laneId): Promise<LaneOutcome<CalendarData>> => {
    const { gate, read } = beside(deps, laneId, async () => deps.calendarFor(await deps.guards(), laneId, period));
    if (!(await shows(gate, "calendar"))) return hiddenLane;
    return okLane(await read);
  });
  return { today, period, results };
}

/** Per company: the Calendar reads (see `readCalendarsWith`), for the group `loadGroup()` returned and the page's own address. */
export function readCalendars(group: LoadedGroup, query: CalendarQuery): CalendarRead {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readCalendarsWith(group, query, realDeps);
}

// ---------------------------------------------------------------------------------------------------------------- Messages (T-315)

/** One chat as the group list keeps it: no unread mark (the group view has none), nothing the page does not draw. The company is the result's, never the row's. */
export type GroupChatRow = Pick<ChatRowView, "key" | "conn" | "account" | "accountName" | "at" | "ord" | "title" | "preview" | "time" | "external">;

/** One company's Messages answer. Only `chats` has rows; every other kind is a line that leads to that company's own Messages page. */
export type MessagesRead =
  | { kind: "chats"; rows: GroupChatRow[]; /** Accounts that did not answer, by label. */ notes: { label: string; kind: "reconnect" | "busy" | "unreachable" }[]; /** The company's own page has more chats than this first page. */ more: boolean }
  | { kind: "not_connected" | "reconnect" | "paused" | "no_chats" | "unavailable" | "not_set_up" };

/**
 * Per company: the company's own Messages connect state, then, for a connected person with a usable account that reads chats, the SAME chat-list read the company's Messages layout makes
 * (`loadChatLists`, first page, one source per usable account, with that company's client and the person's own id). Live Microsoft Graph reads behind that loader (rule 4); nothing is written or stored
 * (the loader reads the person's own read markers and marks nothing), no subscription is made and no unread mark is kept. A company that hides Messages is `hidden`; a role that cannot connect an own
 * account is `no_access` (no line); a company whose Teams is not switched on is `not_set_up` (one line, T-386). A failed list is the company's own state, never an empty list.
 */
export function readMessagesWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<LaneResult<MessagesRead>>[] {
  return perLane(group, "messages", (laneId) => withDeadline(readOneMessages(laneId, deps), deps.messagesDeadlineMs ?? MESSAGES_DEADLINE_MS));
}

/** T-315 F2: how long one company's Messages read may take before that company shows "could not be loaded" (a Graph call may take 12 s, the fallback path about 36 s). Not applied to the SQL readers (bounded by the statement timeout). */
export const MESSAGES_DEADLINE_MS = 8000;

/** The error a read that outran its deadline fails with; the log line carries its name (`Timeout`) only. */
class Timeout extends Error {}

/** `work`, or a `Timeout` rejection after `ms`. The timer is cleared when `work` finishes first; a late result or rejection of `work` is dropped (never an unhandled rejection). */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Timeout("deadline")), ms);
  });
  work.catch(() => undefined); // a rejection after the deadline is swallowed here; the race below handles the one before it
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function readOneMessages(laneId: string, deps: GroupDeps): Promise<LaneOutcome<MessagesRead>> {
  // The connect state is a SQL read and starts beside the module gate (T-325, as the company page does); the Microsoft Graph chat-list read below still waits for both: nothing external is called for a company that hides Messages.
  // This repeats exactly the two calls of the company Messages page's private `messagesState` (`teamsSectionFor` with `keepEmpty`, then `messagesStateOf`); a test compares the two call sites.
  const { gate, read } = beside(deps, laneId, async () => {
    const g = await deps.guards();
    return { g, state: await deps.teamsChatState(g, laneId) };
  });
  if (!(await shows(gate, "messages"))) return hiddenLane;
  const { g, state } = await read;
  switch (state.kind) {
    case "no_access":
      return noAccessLane;
    case "not_enabled":
      // T-386: the company lists Teams in its menu but Teams is not switched on there: said in one line, so a company is never silently missing from the group list.
      return okLane<MessagesRead>({ kind: "not_set_up" });
    case "unavailable":
      return okLane<MessagesRead>({ kind: "unavailable" });
    case "paused":
      return okLane<MessagesRead>({ kind: "paused" });
    case "not_connected":
      return okLane<MessagesRead>({ kind: "not_connected" });
    case "reconnect":
      return okLane<MessagesRead>({ kind: "reconnect" });
    case "connected": {
      if (!state.laneFeatures.includes("chat_read")) return okLane<MessagesRead>({ kind: "no_chats" });
      // Every usable account that reads chats gets its label on its rows, whatever the number of accounts (the group list always says which account a chat is in).
      const sources: ChatSource[] = state.accounts.flatMap((a, ord) => (a.usable && a.has.includes("chat_read") ? [{ connectionId: a.connectionId, label: a.label, account: a.account, ord }] : []));
      if (sources.length === 0) return okLane<MessagesRead>({ kind: "no_chats" });
      const { client, session } = await g.requireLane(laneId as Parameters<Guards["requireLane"]>[0]);
      const view = await deps.loadChatLists({ laneId, userId: session.userId, client }, sources, { selectedKey: null, selectedConn: null });
      if (view.kind !== "ok") return okLane<MessagesRead>({ kind: view.kind === "reconnect" ? "reconnect" : "unavailable" });
      return okLane<MessagesRead>({
        kind: "chats",
        rows: view.rows.map(({ key, conn, account, accountName, at, ord, title, preview, time, external }) => ({ key, conn, account, accountName, at, ord, title, preview, time, external })),
        notes: (view.notes ?? []).map((n) => ({ label: n.label, kind: n.kind })),
        more: view.moreCursor !== null,
      });
    }
  }
}

/** Per company: the chat lists (see `readMessagesWith`), for the group `loadGroup()` returned. */
export function readMessages(group: LoadedGroup): Promise<LaneResult<MessagesRead>>[] {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readMessagesWith(group, realDeps);
}

// ---------------------------------------------------------------------------------------------------------------- Signal (T-396)

/** One company's Signal answer for the group Messages list: the person's own conversations (an id, a cleaned title, a time, a one-line preview; never a message body beyond the 120-character preview). */
export type SignalRead = GroupSignalRead;

/**
 * Per company: the person's OWN Signal conversations, the SAME read the company's Messages page makes (`signalGroupFor`: database only, through the person's own session; row security answers nothing to anyone else).
 * A company with no `signal` section, not enabled, not shown in the group, whose policy does not keep text, or where the person has no connection of their own is `hidden` (silent). The bridge is never called.
 */
export function readSignalWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<LaneResult<SignalRead>>[] {
  return perLane(group, "signal", async (laneId) => {
    const read = await deps.signalGroup(laneId);
    return read === null ? hiddenLane : okLane<SignalRead>(read);
  });
}

/** Per company: the person's own Signal conversations (see `readSignalWith`), for the group `loadGroup()` returned. */
export function readSignal(group: LoadedGroup): Promise<LaneResult<SignalRead>>[] {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readSignalWith(group, realDeps);
}

// ---------------------------------------------------------------------------------------------------------------- Inbox (T-313)

/** The address of a group page that reads parts of it (Inbox: `filter`, `view`, one cursor per member company `c.<CODE>`; Finance: `period`). Nothing else is looked at. */
type PageQuery = Readonly<Record<string, string | string[] | undefined>>;

/**
 * What one company's Inbox read gave: its own page of the list (or of "Still waiting"), and the cursor it was read from. A company whose cursor said it has no older mail is not read: `ended` (its list is not asked for, but its own Coverage is, like a company that was not chosen: it shows mail only if that lists a mailbox of the caller).
 * `other` (T-327): another company was chosen on the page, so this one's list was NOT read; only its own mailboxes (Coverage) were asked, for the chips.
 */
export type InboxLaneRead = { kind: "ended"; mailboxes: MailboxTag[] | undefined } | { kind: "list"; view: InboxView; since: InboxCursor | null } | { kind: "waiting"; view: WaitingView } | { kind: "other"; mailboxes: MailboxTag[] | undefined };

/** The page's filter and view (validated by the company Inbox page's own parser) and one promise per company. */
export type InboxRead = {
  filter: InboxFilter;
  waiting: boolean;
  /** The company page's own page size: the merged page shows this many rows. */
  pageSize: number;
  now: Date;
  /** T-327: the company the address chose, as a MEMBER's own code found by looking the address value up among `members` (never the address value itself); null: all companies. The page uses it only if `choiceHolds` says that company's read answered. */
  company: string | null;
  /** The validated cursor each company was GIVEN (a position, `end`, or none), kept whatever its read does: a company whose read fails keeps it in the next link. Never taken from the address at draw time. */
  given: Readonly<Record<string, InboxCursor | typeof CURSOR_END | null>>;
  results: Promise<LaneResult<InboxLaneRead>>[];
};

/**
 * One company's cursor from its address value: `<before>|<id>`, checked by the company Inbox page's own rules (`parseInboxQuery`: a real date and a message id of the allowed characters), or
 * `end`. Anything else (missing, repeated, malformed) is no cursor: the company's first page.
 */
export function laneCursorOf(raw: unknown): InboxCursor | typeof CURSOR_END | null {
  if (typeof raw !== "string") return null;
  if (raw === CURSOR_END) return CURSOR_END;
  const bar = raw.indexOf("|");
  if (bar < 0) return null;
  return parseInboxQuery({ before: raw.slice(0, bar), bid: raw.slice(bar + 1) }).cursor;
}

/**
 * Per company: its own Inbox page read (`inboxFor`, or `waitingFor` for `?view=waiting`; the loaders the company page calls), once per member with that member's lane id and that member's OWN cursor, only
 * when the company's module list shows Mail (otherwise `hidden`). The address is read for `filter`, `view`, the cursor keys, `company` and `mailbox`. The key looked up for a company's cursor is built from THAT MEMBER's
 * code (the members come from the access check): a key for any other code is never looked at. `company` is only LOOKED UP among the members (an unknown, repeated or malformed value is "all companies"); with one
 * chosen, the other companies' lists are NOT read (only their own mailboxes, for the chips) unless the chosen company turns out to show no mail to this person, when the choice is dropped and every company is read.
 * `mailbox` is shape-checked, given to the chosen company's loader ONLY, and used there only if it is one of the caller's own mailboxes of that company. Each value is validated by the company
 * cursor's own parser before a loader sees it, and a company's cursor is only ever passed to that company's read. No message body is read (the loaders return list metadata).
 */
export function readInboxWith(group: { readonly members: readonly GroupMember[] }, query: PageQuery, deps: GroupDeps, now: Date = new Date()): InboxRead {
  const filter = parseInboxQuery({ filter: query.filter }).filter;
  const waiting = isWaitingView({ view: query.view });
  // "Still waiting" has no paging: the cursors are not looked at, and no company or mailbox is chosen.
  const givenOf = (laneId: string) => (waiting ? null : laneCursorOf(query[cursorKeyOf(laneId)]));
  const givenAll: Record<string, InboxCursor | typeof CURSOR_END | null> = {};
  for (const m of group.members) if (typeof m.laneId === "string" && LANE_CODE.test(m.laneId)) givenAll[m.laneId] = givenOf(m.laneId);
  const wanted = query[COMPANY_KEY];
  const company = waiting || typeof wanted !== "string" ? undefined : group.members.find((m) => typeof m.laneId === "string" && LANE_CODE.test(m.laneId) && m.laneId === wanted);
  const mailbox = company ? mailboxIdOf(query[MAILBOX_KEY]) : undefined;
  let chosenHolds!: (v: boolean) => void;
  const chosenHoldsP = new Promise<boolean>((r) => (chosenHolds = r));
  const readLane = async (laneId: string, box: string | undefined): Promise<LaneOutcome<InboxLaneRead>> => {
    const given = givenAll[laneId] ?? null;
    if (given === CURSOR_END) {
      // The module gate comes first: an `end` cursor never makes a company that hides Mail count as drawn. The company's own Coverage runs beside it (through its own guards and client), so an ended
      // company shows mail exactly when it lists a mailbox of the caller; a refusal is `no_access` (AuthError), any other failure is "no mailbox known" (fail closed, no notice).
      const { gate, read } = beside(deps, laneId, async (): Promise<InboxLaneRead> => {
        try {
          return { kind: "ended", mailboxes: await deps.mailboxesFor(await deps.guards(), laneId) };
        } catch (e) {
          if (e instanceof AuthError) throw e;
          return { kind: "ended", mailboxes: undefined };
        }
      });
      if (!(await shows(gate, "comms"))) return hiddenLane;
      return okLane(await read);
    }
    const { gate, read } = beside(deps, laneId, async (): Promise<InboxLaneRead> => {
      const g = await deps.guards();
      if (waiting) return { kind: "waiting", view: await deps.waitingFor(g, laneId, now) };
      // The loader parses its own address; it is given only this company's validated cursor (and, for the chosen company, the shape-checked mailbox id, which it checks against Coverage). `allSources`: every row names its mailbox.
      return { kind: "list", since: given, view: await deps.inboxFor(g, laneId, { filter, ...(given ? { before: given.before, bid: given.id } : {}), ...(box ? { mailbox: box } : {}) }, { allSources: true }) };
    });
    if (!(await shows(gate, "comms"))) return hiddenLane;
    return okLane(await read);
  };
  const results = perLane(group, "inbox", async (laneId): Promise<LaneOutcome<InboxLaneRead>> => {
    if (!company) return readLane(laneId, undefined);
    if (laneId === company.laneId) {
      try {
        const out = await readLane(laneId, mailbox);
        chosenHolds(choiceHolds(out));
        return out;
      } catch (e) {
        chosenHolds(!(e instanceof AuthError));
        throw e;
      }
    }
    // Another company while one is chosen: not read, unless the choice does not hold (then the page shows all companies). Its mailboxes start beside the gate, for the chips.
    const { gate, read } = beside(deps, laneId, async (): Promise<InboxLaneRead> => ({ kind: "other", mailboxes: await deps.mailboxesFor(await deps.guards(), laneId) }));
    if (!(await chosenHoldsP)) return readLane(laneId, undefined);
    if (!(await shows(gate, "comms"))) return hiddenLane;
    return okLane(await read);
  });
  return { filter, waiting, pageSize: PAGE_SIZE, now, company: company?.laneId ?? null, given: givenAll, results };
}

/** Per company: the Inbox reads (see `readInboxWith`), for the group `loadGroup()` returned and the page's own address. */
export function readInbox(group: LoadedGroup, query: PageQuery): InboxRead {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readInboxWith(group, query, realDeps);
}

// ---------------------------------------------------------------------------------------------------------------- Finance overview (T-314)

/** One company's Overview figures: the four reads the company Finance page makes (the same shape as its `FinanceData`). */
export type FinanceOverviewRead = { finance: HomeFinanceView; detail: HomeFinanceDetail; pnl: FinancePnl; overview: FinanceOverview };

/** The page's period (validated by the company Finance page's own parser) and one promise per company. */
export type FinancePageRead = { period: FinancePeriod; results: Promise<LaneResult<FinanceOverviewRead>>[] };

/**
 * Per company: the four reads of the company Finance page (`homeFinanceFor`, `homeFinanceDetailFor`, `financePnlFor`, `financeOverviewFor`, each with that company's lane id, the period for the P&L), started
 * together beside the module gate, and the company page's outage rule (an outage is shown only to a holder of that company's finance view, `hasFinanceView`). A company that hides Finance is `hidden`; a role
 * without the finance view is `no_access`: absent and unnamed. From the address only `period` is taken. No figure is added across companies and no query is made for several lanes.
 */
export function readFinancePageWith(group: { readonly members: readonly GroupMember[] }, query: PageQuery, deps: GroupDeps): FinancePageRead {
  const period = parsePeriod(query.period);
  const results = perLane(group, "finance", async (laneId): Promise<LaneOutcome<FinanceOverviewRead>> => {
    const { gate, read } = beside(deps, laneId, async () => {
      const g = await deps.guards();
      const [finance, detail, pnl, overview] = await Promise.all([deps.homeFinanceFor(g, laneId), deps.homeFinanceDetailFor(g, laneId), deps.financePnlFor(g, laneId, period), deps.financeOverviewFor(g, laneId)]);
      return { g, data: { finance, detail, pnl, overview } };
    });
    if (!(await shows(gate, "finance"))) return hiddenLane;
    const { g, data } = await read;
    if (data.finance.state === "no_access") return noAccessLane;
    // The company page's rule: an outage is shown only to a caller who holds the finance view (the check runs only during an outage).
    if ([data.finance, data.detail, data.pnl, data.overview].some((v) => v.state === "unavailable") && !(await deps.hasFinanceView(g, laneId))) return noAccessLane;
    return okLane<FinanceOverviewRead>(data);
  });
  return { period, results };
}

/** Per company: the Finance overview reads (see `readFinancePageWith`), for the group `loadGroup()` returned and the page's own address. */
export function readFinancePage(group: LoadedGroup, query: PageQuery): FinancePageRead {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readFinancePageWith(group, query, realDeps);
}

// ---------------------------------------------------------------------------------------------------------------- Combined summary (T-322)

/**
 * What one company answered about the combined paragraph. `qualifies: false` carries NO detail (not why, not a name, not a time): a company that is not owned, whose policy is not `summary`,
 * whose categories narrowed, whose summary is missing or failed, or whose read failed contributes only this. A qualifying company gives the id and time of its current latest summary and its own
 * stored copy of the newest paragraph (null: none, or unreadable).
 */
export type CombinedLaneRead = { qualifies: false } | { qualifies: true; summaryId: string; summaryAt: string; copy: CombinedCopy | null };

/**
 * Per company: `combinedEligible` (the rule the combined run uses; one call per member, through that company's own `requireRole` and client) and, for a qualifying company, `latestCombined`
 * with that SAME client (one call per member). Reads only; no model, no claim, no write. `pickCombined` (lib/group-merge) decides, purely, whether a paragraph may be shown.
 */
export function readCombinedWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<LaneResult<CombinedLaneRead>>[] {
  return perLane(group, "combined", async (laneId): Promise<LaneOutcome<CombinedLaneRead>> => {
    const g = await deps.guards();
    const e = await deps.combinedEligible(g, laneId);
    if (!e) return okLane<CombinedLaneRead>({ qualifies: false });
    const copy = await deps.latestCombined(e.client, laneId);
    return okLane<CombinedLaneRead>({ qualifies: true, summaryId: e.source.id, summaryAt: e.source.preparedAt, copy });
  });
}

/** Per company: the combined summary reads (see `readCombinedWith`), for the group `loadGroup()` returned. */
export function readCombined(group: LoadedGroup): Promise<LaneResult<CombinedLaneRead>>[] {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readCombinedWith(group, realDeps);
}

// ---------------------------------------------------------------------------------------------------------------- Menu (T-312, T-315)

/** Which of the pages that depend on a company module the group menu offers: each when at least one member shows the module (its own module list; spec 10.3). Inbox is the mail module (`comms`). */
export type GroupModulesShown = { inbox: boolean; calendar: boolean; finance: boolean; messages: boolean; projects: boolean };

/**
 * Whether a member company counts for the Tasks page and its menu entry (T-379, one rule for both): its module list shows `projects` and its Monday settings are enabled OR unknown to this person
 * (a person who is not an owner cannot read `lane_config`: the company's own route then decides). Known and not enabled, or known and absent, does not count.
 */
export const countsForTasks = (gate: { visible: (m: LaneModule) => boolean; monday?: { enabled: boolean } | null }): boolean => gate.visible("projects") && (gate.monday == null || gate.monday.enabled);

/** Per company: the module list (`laneGate`, once per member with that member's lane id), by the fan-out. Never throws: a failed company shows nothing. */
export async function readGroupModulesWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<GroupModulesShown> {
  const gates = await settled(perLane(group, "modules", async (laneId) => okLane(await deps.laneGate(laneId))));
  const any = (m: LaneModule) => gates.some((r) => r.state === "ok" && r.value.visible(m));
  // T-379: Tasks is offered by the same rule as the page (`countsForTasks`): `projects` shown and Monday enabled or unknown to this person (a page that finds no boards says so).
  const tasks = gates.some((r) => r.state === "ok" && countsForTasks(r.value));
  return { inbox: any("comms"), calendar: any("calendar"), finance: any("finance"), messages: any("messages"), projects: tasks };
}

/** A member company the group Tasks page asks (T-379): its code and display name only. */
export type TasksMember = { code: string; name: string };

/**
 * The member companies the group Tasks page reads (spec 12): those whose module list shows `projects` and whose settings do not say "no Monday" (enabled, or unknown to this person: the company's own route decides).
 * Reads the module list only (`laneGate`, which carries the Monday facts of the same settings row): no Monday call, no connector. Never throws.
 */
export async function readGroupTasksWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<TasksMember[]> {
  const gates = await settled(perLane(group, "tasks", async (laneId) => okLane(await deps.laneGate(laneId))));
  return gates.flatMap((r) => (r.state === "ok" && countsForTasks(r.value) ? [{ code: r.laneId, name: r.laneName }] : []));
}

/** The group pages to offer: every page of `pages` except those that need a company module no member shows (Inbox: mail; Calendar; Finance; Messages). One rule for the menu (layout) and the More page. */
export function offeredGroupPages(pages: readonly NavKey[], shown: GroupModulesShown): NavKey[] {
  return pages.filter((key) => (key === "inbox" ? shown.inbox : key === "calendar" ? shown.calendar : key === "finance" ? shown.finance : key === "messages" ? shown.messages : key === "projects" ? shown.projects : true));
}

/** The member companies the group Tasks page reads (see `readGroupTasksWith`), for the group `loadGroup()` returned. */
export function readGroupTasks(group: LoadedGroup): Promise<TasksMember[]> {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readGroupTasksWith(group, realDeps);
}

/** The group menu's module-dependent pages (see `readGroupModulesWith`), for the group `loadGroup()` returned. */
export function readGroupModules(group: LoadedGroup): Promise<GroupModulesShown> {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readGroupModulesWith(group, realDeps);
}
