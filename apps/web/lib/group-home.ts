// Group Home fan-out (T-308, docs/specs/group-view.md 8). THE ONE PLACE where the group view reaches the companies' data. A group file never issues a query: every read is an
// EXISTING per-company loader (the ones company Home uses), called once per member company with that member's lane id, and ONLY through `perLane` below. The members come
// from `loadGroup().members` (this request's own allowed-lane list), never from the URL, a form or storage. Two companies share one database and one user token, so a read
// without a lane filter would return both companies' rows mixed: nothing here may ever take a list of lanes or "group". `tests/group-structure.test.ts` scans this folder and
// `lib/group-home.test.ts` proves, with fake loaders, who is called and with what.
// One company failing never hides or delays another: each member's read is its own promise that never rejects; a failure is that company's `unavailable` (or `no_access`
// when its own check refused), logged with the lane id, the section and an error NAME only.
import { AuthError, type Guards } from "@nichols/core/auth";
import type { LaneSummary } from "@nichols/core/lanes";
import { waitingCount } from "./approvals-count";
import { calendarFor, type CalendarData } from "./calendar-page";
import { parseCalendarQuery, periodFor, ymdOf, type Period, type Ymd } from "./calendar-time";
import { briefingFor, latestBriefing, withSummaryApplied, type BriefingView, type MailSection, type SavedBriefingView } from "./briefing";
import { firstNameFor } from "./first-name";
import { hasFinanceView, homeFinanceFor, type HomeFinanceView } from "./home-finance";
import { guards } from "./guards";
import { isLoadedGroup, type LoadedGroup } from "./group-page";
import { HOME_TZ } from "./home-tz";
import { laneGate, type LaneGate } from "./lane-modules";
import { loadChatLists, type ChatRowView, type ChatSource } from "./teams-chats";
import { teamsSectionFor } from "./teams-connection";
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
  /** T-312: the company Calendar page's own loader. */
  calendarFor: typeof calendarFor;
  /** T-315: the company Messages page's own connect state (`teamsSectionFor` with `messagesStateOf`, as its `messagesState`). */
  teamsChatState: (g: Guards, laneId: string) => Promise<MessagesState>;
  /** T-315: the company Messages page's own chat-list read (`ChatListColumn` calls it). */
  loadChatLists: typeof loadChatLists;
  /** T-315 F2: the deadline of one company's Messages read, in ms (tests inject a short one; the public reader uses `MESSAGES_DEADLINE_MS`). */
  messagesDeadlineMs?: number;
};
// Repeats exactly the two calls of the company Messages page's private `messagesState` (components/messages-page.tsx): `teamsSectionFor(g, laneId, undefined, undefined, { keepEmpty: true })`, then `messagesStateOf`.
const teamsChatState = async (g: Guards, laneId: string): Promise<MessagesState> => messagesStateOf(await teamsSectionFor(g, laneId, undefined, undefined, { keepEmpty: true }));
const realDeps: GroupDeps = { guards, firstNameFor, laneGate, briefingFor, latestBriefing, waitingCount, homeFinanceFor, hasFinanceView, calendarFor, teamsChatState, loadChatLists };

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

// The public readers (`groupFirstName`, `readBriefings`, `readApprovals`, `readFinance`) take ONLY the object `loadGroup()` returned (this request's own access check) and no `deps`: any other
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
};

/**
 * Per company: its module list (`laneGate`), then, when it shows Mail or Calendar, the SAME two reads company Home makes (`briefingFor`, `latestBriefing`) with that company's client,
 * the instant `now` and the shared zone. A company that shows neither is `hidden`; a company whose reads failed (`briefingFor` answers an outage view) is `unavailable`.
 * Returns one promise per company, so a slow company never holds a fast one.
 */
export function readBriefingsWith(group: { readonly members: readonly GroupMember[] }, now: Date, deps: GroupDeps): Promise<LaneResult<BriefingRead>>[] {
  return perLane(group, "briefing", async (laneId): Promise<LaneOutcome<BriefingRead>> => {
    // The module list first: it never throws (an unreadable list means "shows everything"), and it tells a failed company which sections it belongs to.
    const gate = await deps.laneGate(laneId);
    const mailShown = gate.visible("comms");
    const calendarShown = gate.visible("calendar");
    if (!mailShown && !calendarShown) return hiddenLane;
    const shown: ShownParts = { mail: mailShown, calendar: calendarShown };
    try {
      const g = await deps.guards();
      const { client } = await g.requireLane(laneId);
      const [brief, saved, isAdmin] = await Promise.all([
        deps.briefingFor(client, laneId, now, HOME_TZ),
        deps.latestBriefing(client, laneId),
        g.requireRole(laneId, ["owner", "admin_technical"]).then(() => true, () => false),
      ]);
      if (brief.unavailable) return { state: "unavailable", shown };
      return okLane<BriefingRead>({
        brief,
        saved,
        // A partial outage (`unavailable: true` on the mail or calendar part) is kept: the sections say "could not be loaded" for that company.
        mail: mailShown ? withSummaryApplied(brief.mail, saved) : { access: false },
        calendar: calendarShown ? brief.calendar : { access: false },
        mailShown,
        calendarShown,
        isAdmin,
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
    if (!(await deps.laneGate(laneId)).visible("approvals")) return hiddenLane;
    return okLane(await deps.waitingCount(await deps.guards(), laneId));
  });
}

/** Per company: the approvals waiting (see `readApprovalsWith`), for the group `loadGroup()` returned. */
export function readApprovals(group: LoadedGroup): Promise<LaneResult<number>>[] {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readApprovalsWith(group, realDeps);
}

/** One company's finance read: its own figures view (never another company's) and whether the caller may open its Settings (owner or admin_technical there). */
export type FinanceRead = { finance: Exclude<HomeFinanceView, { state: "no_access" }>; isAdmin: boolean };

/**
 * Per company: its own `homeFinanceFor` (the read company Home's finance section makes: `core.home_finance` for THAT lane, from SQL), only when the company's module list shows Finance.
 * A company that hides Finance is `hidden`. A role without the company's finance view is `no_access` (never an outage line: only a holder of the view may be told finance is down, the same
 * `hasFinanceView` rule company Home applies). No figure is ever added across companies, and the group never calls the home_finance SQL for several lanes.
 */
export function readFinanceWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<LaneResult<FinanceRead>>[] {
  return perLane(group, "money", async (laneId) => {
    if (!(await deps.laneGate(laneId)).visible("finance")) return hiddenLane;
    const g = await deps.guards();
    const [finance, isAdmin] = await Promise.all([deps.homeFinanceFor(g, laneId), g.requireRole(laneId, ["owner", "admin_technical"]).then(() => true, () => false)]);
    if (finance.state === "no_access") return noAccessLane;
    if (finance.state === "unavailable" && !(await deps.hasFinanceView(g, laneId))) return noAccessLane;
    return okLane<FinanceRead>({ finance, isAdmin });
  });
}

/** Per company: its own finance read (see `readFinanceWith`), for the group `loadGroup()` returned. */
export function readFinance(group: LoadedGroup): Promise<LaneResult<FinanceRead>>[] {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readFinanceWith(group, realDeps);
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
    if (!(await deps.laneGate(laneId)).visible("calendar")) return hiddenLane;
    return okLane(await deps.calendarFor(await deps.guards(), laneId, period));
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
  | { kind: "not_connected" | "reconnect" | "paused" | "no_chats" | "unavailable" };

/**
 * Per company: the company's own Messages connect state, then, for a connected person with a usable account that reads chats, the SAME chat-list read the company's Messages layout makes
 * (`loadChatLists`, first page, one source per usable account, with that company's client and the person's own id). Live Microsoft Graph reads behind that loader (rule 4); nothing is written or stored
 * (the loader reads the person's own read markers and marks nothing), no subscription is made and no unread mark is kept. A company that hides Messages is `hidden`; a role that cannot connect an own
 * account, or a company without Teams, is `no_access` (no line). A failed list is the company's own state, never an empty list.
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
  if (!(await deps.laneGate(laneId)).visible("messages")) return hiddenLane;
  const g = await deps.guards();
  // This repeats exactly the two calls of the company Messages page's private `messagesState` (`teamsSectionFor` with `keepEmpty`, then `messagesStateOf`); a test compares the two call sites.
  const state = await deps.teamsChatState(g, laneId);
  switch (state.kind) {
    case "no_access":
    case "not_enabled":
      return noAccessLane;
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

// ---------------------------------------------------------------------------------------------------------------- Menu (T-312, T-315)

/** Which of the pages that depend on a company module the group menu offers: Calendar and Messages when at least one member shows the module (its own module list; spec 10.3). */
export type GroupModulesShown = { calendar: boolean; messages: boolean };

/** Per company: the module list (`laneGate`, once per member with that member's lane id), by the fan-out. Never throws: a failed company shows nothing. */
export async function readGroupModulesWith(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps): Promise<GroupModulesShown> {
  const gates = await settled(perLane(group, "modules", async (laneId) => okLane(await deps.laneGate(laneId))));
  const any = (m: "calendar" | "messages") => gates.some((r) => r.state === "ok" && r.value.visible(m));
  return { calendar: any("calendar"), messages: any("messages") };
}

/** The group menu's module-dependent pages (see `readGroupModulesWith`), for the group `loadGroup()` returned. */
export function readGroupModules(group: LoadedGroup): Promise<GroupModulesShown> {
  if (!isLoadedGroup(group)) throw new Error(NOT_LOADED);
  return readGroupModulesWith(group, realDeps);
}
