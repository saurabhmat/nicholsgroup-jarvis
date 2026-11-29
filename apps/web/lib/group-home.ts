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
import { briefingFor, latestBriefing, withSummaryApplied, type BriefingView, type MailSection, type SavedBriefingView } from "./briefing";
import { firstNameFor } from "./first-name";
import { hasFinanceView, homeFinanceFor, type HomeFinanceView } from "./home-finance";
import { guards } from "./guards";
import { isLoadedGroup, type LoadedGroup } from "./group-page";
import { HOME_TZ } from "./home-tz";
import { laneGate, type LaneGate } from "./lane-modules";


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
};
const realDeps: GroupDeps = { guards, firstNameFor, laneGate, briefingFor, latestBriefing, waitingCount, homeFinanceFor, hasFinanceView };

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

/** What one company's mail, calendar and saved summary reads gave (read ONCE per company; the attention list, Today, Next 7 days and the summaries all use it). */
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
