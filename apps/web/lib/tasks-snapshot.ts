// The Tasks snapshot: Monday's boards of ONE company, read live, kept only in this server's memory (T-378; docs/specs/tasks-monday.md 7, 7.5, 6.3). Nothing is stored: no database row, no file, no log line,
// no Next data cache (the connector's `fetch` is `no-store`), no browser storage (rule 6). Names, values and comments live in the module-level maps below and nowhere else.
//
// Cache keys ALWAYS start with the lane id and the connection id (rule 1): `<lane>:<conn>:users` 10 min, `<lane>:<conn>:<version>:discovery` 5 min, `<lane>:<conn>:subcols:<board>` 10 min,
// `<lane>:<conn>:<version>:<dashboard>` (the snapshot) fresh for `refresh_seconds` (60 by default), kept 15 min only to serve as "stale" while Monday refuses. The settings version is in the key, so a new
// settings version is a new entry; a disconnect or a replaced token drops every entry of the company (`invalidate`). 50 snapshot entries at most per instance (the oldest fetched goes first).
//
// Request shaping: single flight (ten parallel requests, one fetch), at most 5 boards per Monday query (the connector), at most 3 Monday requests in flight per company, a slowed refresh when the
// complexity budget is under 20%, the Refresh button at most once per 30 s per company and dashboard. The daily call budget (spec 7.5): every Monday request is counted in `work.monday_call_days`
// (a refused one too); at 80% the fresh time is 300 s; at 100% no automatic reads (the stale snapshot is shown), Refresh once every 5 minutes up to 110%; Monday's own daily limit holds reads until
// the next midnight UTC (Refresh once every 15 minutes).
//
// The portal tables (ranks, task priorities, completed) are read fresh on every answer through the person's own client (RLS), never cached here.
import type { MondayConfig } from "@nichols/core/lane-config";
import type { LaneBoundConnection } from "@nichols/connectors/monday-reader";
import type { MondayBoard, MondayColumn, MondayUser, RawBoard } from "@nichols/connectors/monday-pure";
import { cleanLine, normalizeBoard, normalizeColumns } from "@nichols/connectors/monday-pure";
import type { BoardsResult, MondayCallStore, MondayReads, MondaySettingsView, ReadOptions } from "@nichols/connectors/monday-reader";
import { isDailyLimit } from "@nichols/connectors/monday-reader";
import { isConnectorError } from "@nichols/connectors";
import { configuredBoardIds, configuredDashboards, dashboardBoardIds, labelOf, resolveDashboards, scannedWorkspaces, type ResolvedDashboard } from "@nichols/connectors/monday-discovery";
import type { LaneId } from "@nichols/core";
import type { TasksBudgetView, TasksDashboardView, TasksEditing, TasksNotShown, TasksSnapshot, TasksStale, TasksUpdatesAnswer } from "./tasks-types";

const MIN = 60_000;
export const USERS_TTL_MS = 10 * MIN;
export const DISCOVERY_TTL_MS = 5 * MIN;
export const SUBCOLS_TTL_MS = 10 * MIN;
export const STALE_KEEP_MS = 15 * MIN;
export const MAX_SNAPSHOT_ENTRIES = 50;
export const MAX_IN_FLIGHT = 3;
export const REFRESH_MIN_MS = 30_000;
export const REDUCED_REFRESH_S = 300;
export const BUDGET_REFRESH_MS = 5 * MIN;
export const DAILY_REFRESH_MS = 15 * MIN;
export const TRANSIENT_HOLD_MS = 30_000;
/** An error nobody expected (a changed answer shape, a bug): treated as transient, with a longer hold so that it is not retried on every poll. */
export const UNEXPECTED_HOLD_MS = 60_000;
/** One snapshot fetch ends after this long; what is finished is served and the rest is marked as a problem. */
export const FETCH_DEADLINE_MS = 45_000;
/**
 * Comments are read on request of one person, so a company-wide ceiling sits on top of the per-person limit of the route (20 a minute): 60 reads of comments a minute per company, per server instance
 * (the in-memory counter is not shared between instances; the daily budget, which is, is the hard stop).
 */
export const UPDATES_LANE_LIMIT = 60;
export const UPDATES_LANE_WINDOW_MS = 60_000;

/** The line a snapshot carries when the check for new boards failed: the board list may then be incomplete (the portal route refuses a ranking save on it, T-380). */
export const DISCOVERY_ERROR = "Couldn't check Monday for new boards";
export type PortalState = { ranks: Record<string, number | null> | null; task_priorities: Record<string, string>; completed: Record<string, string> };
export type SnapshotDeps = {
  reads: MondayReads;
  settings(laneId: LaneId): Promise<MondaySettingsView>;
  connection(laneId: LaneId): Promise<LaneBoundConnection | null>;
  calls: MondayCallStore;
  now?: () => number;
};
/**
 * An entry younger than this is never read again because of `after`, and a dashboard is never read twice within it because of `after` (T-382, second pass). Worst case of the forced reads: at most 4 a minute
 * per dashboard (one per 15 s), only for a person who may edit the company, never in the reduced state, with the budget used up, under a hold, inside a Refresh window or for a locked owner. A save's
 * invalidation adds one normal read per not-fresh entry (the single flight shares it).
 */
const AFTER_FLOOR_MS = 15_000;
export type SnapshotRequest = {
  laneId: LaneId;
  /** The requested dashboard id, or null for the default one. */
  dashboardId: string | null;
  refresh: boolean;
  /** The person is an owner of this company (owners-only dashboards, `canComplete`). */
  isOwner: boolean;
  /**
   * What THIS person may do to Monday in this company (T-382; computed by the route per person, never cached with the snapshot: `lib/tasks-editing.ts`). Left out, editing is off (`not_live` for an
   * owner, `not_owner` for anyone else), which is what every caller that only needs the boards passes implicitly.
   */
  editing?: TasksEditing;
  /**
   * T-382 (C1): the answer must have been fetched no earlier than this instant (epoch ms; the route validates, clamps and only passes it for a person who may edit this company). A cached entry older than
   * this is read again through the normal path (the single flight still applies), except that an entry younger than 15 seconds is never read again because of it (a floor against a loop), and it is ignored
   * in the reduced state, with the budget used up, under a hold, inside a Refresh window (it is not a Refresh: it never touches the Refresh clock or the discovery cache). The answer's `fetchedAt` is the instant
   * its read STARTED; an answer that started before `after` is read again once more (same guards and floor).
   */
  after?: number;
  /** The portal tables, read through the person's own client (RLS). A failure is shown as a fixed line and the defaults are used. */
  portal(args: { dashboardId: string; boardIds: string[]; itemBoardIds: string[] }): Promise<PortalState>;
};
export type SnapshotOutcome = { status: 200; body: TasksSnapshot | TasksNotShown } | { status: 404; reason: "not_enabled" | "dashboard_not_found" };
export type UpdatesOutcome = { status: 200; body: TasksUpdatesAnswer | TasksNotShown } | { status: 404; reason: "not_enabled" | "item_not_found" };

type Fetched = {
  at: number;
  dashboard: ResolvedDashboard;
  boards: MondayBoard[];
  errors: string[];
  /** The complexity budget was under 20% when this was read: the fresh time doubles until `slowUntil`. */
  slowUntil: number;
  /** The company's generation when the read STARTED: a read that started before a save's invalidation is never cached. */
  gen: number;
  /** A save of the company happened after this was read: not fresh, still usable as a stale answer within `STALE_KEEP_MS`. */
  invalidated?: boolean;
};
type Entry<T> = { at: number; value: T };

class Gate {
  private active = 0;
  private waiters: (() => void)[] = [];
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_IN_FLIGHT) await new Promise<void>((resolve) => this.waiters.push(resolve));
    else this.active += 1;
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}
type LaneState = {
  gate: Gate;
  /** Reads wait until this time (a rate limit or a failed read). */
  holdUntil: number;
  holdKind: "rate_limited" | "transient" | null;
  /** Monday's own daily limit: no read before this time. */
  dailyUntil: number;
  lastDailyRefresh: number;
  lastBudgetRefresh: number;
  lastRefresh: Map<string, number>;
  maxBefore: number;
  /** Times of the comment reads of the last minute. */
  updatesHits: number[];
  /** Check now (Settings): the last time one was allowed. */
  lastCheck: number;
};

const nextMidnightUtc = (now: number): number => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};
const iso = (ms: number): string => new Date(ms).toISOString();

export function visibleDashboards<T extends { ownersOnly: boolean }>(list: readonly T[], isOwner: boolean): T[] {
  return list.filter((d) => isOwner || !d.ownersOnly);
}
const dashboardView = (d: ResolvedDashboard): TasksDashboardView => ({
  id: d.id,
  name: d.name,
  icon: d.icon,
  noDueDates: d.noDueDates,
  allColumns: d.allColumns,
  ownersOnly: d.ownersOnly,
  sections: d.sections.map((s) => ({ title: s.title, companies: s.companies.map((c) => ({ name: c.name, boards: c.boards.map((b) => ({ id: b.id, name: b.name })) })) })),
});

/** The dashboard was in the settings but is no longer among the resolved ones (the settings changed during the fetch). */
class DashboardGone extends Error {}
type ErrInfo = { kind?: string; retry_after_seconds?: number | null; provider_error_code?: string | null };
const infoOf = (e: unknown): ErrInfo | null => (isConnectorError(e) ? e.info : null);

export function createTasksSnapshot(deps: SnapshotDeps) {
  const now = deps.now ?? Date.now;
  const users = new Map<string, Entry<{ users: MondayUser[]; slug: string | null; mondayUser: string | null }>>();
  const discovery = new Map<string, Entry<ResolvedDashboard[]>>();
  const subcols = new Map<string, Entry<MondayColumn[]>>();
  const snapshots = new Map<string, Fetched>();
  const inflight = new Map<string, Promise<Fetched>>();
  /** Per company: increased by every invalidation of its answers (T-382). */
  const gens = new Map<string, number>();
  /** The last time a read of this key was forced by `after`. */
  const lastForced = new Map<string, number>();
  const lanes = new Map<string, LaneState>();

  const lane = (laneId: string): LaneState => {
    let s = lanes.get(laneId);
    if (!s) lanes.set(laneId, (s = { gate: new Gate(), holdUntil: 0, holdKind: null, dailyUntil: 0, lastDailyRefresh: 0, lastBudgetRefresh: 0, lastRefresh: new Map(), maxBefore: 1, updatesHits: [], lastCheck: 0 }));
    return s;
  };
  const prefix = (laneId: string, connId: string) => `${laneId}:${connId}:`;

  /** Drops every entry of the company (its connection was disconnected or its token replaced) or of one connection. */
  function invalidate(laneId: LaneId, connectionId?: string): void {
    const p = connectionId ? prefix(laneId, connectionId) : `${laneId}:`;
    for (const m of [users, discovery, subcols, snapshots] as Map<string, unknown>[]) for (const k of [...m.keys()]) if (k.startsWith(p)) m.delete(k);
    lanes.delete(laneId);
  }
  /**
   * Marks the company's cached boards as older than a save (T-382, spec 7.2: after any Monday write of the company): not fresh any more, but KEPT, so that with the budget used up or a hold on (writes are never
   * blocked by either) the next viewer still gets the last snapshot, marked stale. A read that started before this call is not stored when it ends (the generation). Holds, budget state and the user list stay.
   * All of the company's dashboards: which ones hold the board is not known to the route.
   */
  function invalidateAnswers(laneId: LaneId): void {
    const p = `${laneId}:`;
    gens.set(laneId, (gens.get(laneId) ?? 0) + 1);
    for (const [k, v] of snapshots) if (k.startsWith(p)) v.invalidated = true;
  }
  function reset(): void {
    users.clear();
    discovery.clear();
    subcols.clear();
    snapshots.clear();
    inflight.clear();
    gens.clear();
    lastForced.clear();
    lanes.clear();
  }

  function bound() {
    while (snapshots.size > MAX_SNAPSHOT_ENTRIES) {
      let oldest: string | null = null;
      for (const [k, v] of snapshots) if (oldest === null || v.at < (snapshots.get(oldest) as Fetched).at) oldest = k;
      if (oldest === null) break;
      snapshots.delete(oldest);
    }
  }

  /** The reads of one fetch, counted: every Monday request goes through `meter` (a refused one too). */
  async function counted<T>(laneId: LaneId, work: (meter: () => void) => Promise<T>): Promise<T> {
    let n = 0;
    try {
      return await work(() => void (n += 1));
    } finally {
      let left = n;
      while (left > 0) {
        const part = Math.min(left, 1000);
        left -= part;
        await deps.calls.add(laneId, part).catch(() => undefined); // best effort: a count that fails to save is lost (the budget may run a little low)
      }
    }
  }

  /** What every read of ONE fetch shares: the meter, the abort signal (deadline, or a refusal that ends the fetch) and the gate that starts no request once the fetch is stopped. */
  type Io = { opts: ReadOptions; run: <T>(fn: () => Promise<T>) => Promise<T>; stopped: () => unknown };
  function makeIo(st: LaneState, meter: () => void, ac: AbortController): Io {
    let stopped: unknown = null;
    return {
      opts: { meter, signal: ac.signal },
      stopped: () => stopped,
      run: (fn) =>
        st.gate.run(async () => {
          if (stopped) throw stopped; // after a rate, daily or reconnect refusal no further request of this fetch is started
          try {
            return await fn();
          } catch (e) {
            const kind = infoOf(e)?.kind;
            if ((kind === "rate_limited" || kind === "reconnect_required") && !stopped) {
              stopped = e;
              ac.abort();
            }
            throw e;
          }
        }),
    };
  }

  async function usersFor(laneId: LaneId, conn: LaneBoundConnection, io: Io, errors: string[]): Promise<{ users: MondayUser[]; slug: string | null; mondayUser: string | null }> {
    const key = `${prefix(laneId, conn.id)}users`;
    const hit = users.get(key);
    if (hit && now() - hit.at < USERS_TTL_MS) return hit.value;
    let slug: string | null = hit?.value.slug ?? null;
    let mondayUser: string | null = hit?.value.mondayUser ?? null;
    let failed = false;
    try {
      const me = await io.run(() => deps.reads.me(laneId, conn, io.opts));
      slug = me.slug;
      mondayUser = typeof me.userName === "string" && me.userName !== "" ? cleanLine(me.userName, 100) : null;
    } catch (e) {
      if (isFatal(e)) throw e;
      failed = true;
      if (!slug) errors.push("The Monday account could not be read, so board links are missing");
    }
    let list: MondayUser[] = hit?.value.users ?? [];
    try {
      list = await io.run(() => deps.reads.users(laneId, conn, io.opts));
    } catch (e) {
      if (isFatal(e)) throw e;
      failed = true;
      errors.push("The list of Monday users could not be loaded");
    }
    const value = { users: list, slug, mondayUser };
    // A failed read is not kept for ten minutes: the next fetch asks again (an older entry stays as the fallback until then).
    if (!failed) users.set(key, { at: now(), value });
    return value;
  }

  async function dashboardsFor(laneId: LaneId, conn: LaneBoundConnection, io: Io, cfg: { monday: MondayConfig; version: number }, errors: string[], bypass: boolean): Promise<ResolvedDashboard[]> {
    const key = `${prefix(laneId, conn.id)}${String(cfg.version)}:discovery`;
    const hit = discovery.get(key);
    if (!bypass && hit && now() - hit.at < DISCOVERY_TTL_MS) return hit.value;
    const s = cfg.monday;
    try {
      const scan = scannedWorkspaces(s).length > 0 ? await io.run(() => deps.reads.discover(laneId, conn, scannedWorkspaces(s), io.opts)) : { folders: [], boards: [] };
      const names = new Map(scan.boards.map((b) => [b.id, b.name]));
      const rest = configuredBoardIds(s).filter((id) => !names.has(id));
      if (rest.length > 0) for (const b of await io.run(() => deps.reads.boardNames(laneId, conn, rest, io.opts))) names.set(b.id, b.name);
      const value = resolveDashboards(s, scan, names);
      discovery.set(key, { at: now(), value });
      return value;
    } catch (e) {
      if (isFatal(e)) throw e;
      // The configured list is used, with a warning (spec 5.2).
      errors.push(DISCOVERY_ERROR);
      return hit?.value ?? configuredDashboards(s);
    }
  }

  async function subitemColumnsFor(laneId: LaneId, conn: LaneBoundConnection, io: Io, boardId: string): Promise<MondayColumn[]> {
    const key = `${prefix(laneId, conn.id)}subcols:${boardId}`;
    const hit = subcols.get(key);
    if (hit && now() - hit.at < SUBCOLS_TTL_MS) return hit.value;
    const value = normalizeColumns(await io.run(() => deps.reads.subitemColumns(laneId, conn, boardId, io.opts)));
    subcols.set(key, { at: now(), value });
    return value;
  }

  /** A failure that ends the whole fetch (the connection or the account), as against a problem of one board or of an optional read. */
  const isFatal = (e: unknown): boolean => {
    const kind = infoOf(e)?.kind;
    return kind === "reconnect_required" || kind === "rate_limited" || kind === "transient" || kind === "timeout" || kind === "connection_unavailable" || kind === "lane_mismatch";
  };

  async function fetchDashboard(laneId: LaneId, conn: LaneBoundConnection, cfg: { monday: MondayConfig; version: number }, dashboardId: string, refresh: boolean): Promise<Fetched> {
    const st = lane(laneId);
    // The answer's time is when the read STARTED (it can only be older than what it shows, never newer), and the generation of the company at that moment.
    const startedAt = now();
    const gen = gens.get(laneId) ?? 0;
    return counted(laneId, async (meter) => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), FETCH_DEADLINE_MS);
      const io = makeIo(st, meter, ac);
      try {
        const errors: string[] = [];
        const { slug } = await usersFor(laneId, conn, io, errors);
        const all = await dashboardsFor(laneId, conn, io, cfg, errors, refresh);
        const dashboard = all.find((d) => d.id === dashboardId);
        if (!dashboard) throw new DashboardGone();
        const ids = dashboardBoardIds(dashboard);
        const chunks: string[][] = [];
        for (let i = 0; i < ids.length; i += 5) chunks.push(ids.slice(i, i + 5));
        // Every chunk is awaited to its end (nothing is left running while the count is written); after a rate, daily or reconnect refusal the others start no request.
        const settled = await Promise.allSettled(chunks.map((c) => io.run(() => deps.reads.boards(laneId, conn, c, io.opts))));
        const refusal = io.stopped();
        if (refusal) throw refusal;
        const results: BoardsResult[] = [];
        const lost = new Set<string>();
        settled.forEach((r, i) => {
          if (r.status === "fulfilled") results.push(r.value);
          else for (const id of chunks[i] ?? []) lost.add(id);
        });
        if (results.length === 0 && settled.length > 0) throw (settled[0] as PromiseRejectedResult).reason;
        const boards: MondayBoard[] = [];
        let slowUntil = 0;
        const raw = new Map<string, RawBoard>();
        const problems = new Map<string, "not_found" | "forbidden" | "unreadable">();
        const truncated = new Set<string>();
        const dropped = new Map<string, number>();
        for (const r of results) {
          for (const [id, b] of r.boards) raw.set(id, b);
          for (const [id, p] of r.problems) problems.set(id, p);
          for (const id of r.truncated) truncated.add(id);
          for (const [id, n] of r.dropped) dropped.set(id, n);
          if (r.complexity?.after != null && r.complexity.before != null) {
            st.maxBefore = Math.max(st.maxBefore, r.complexity.before);
            if (r.complexity.after / st.maxBefore < 0.2) slowUntil = Math.max(slowUntil, now() + (r.complexity.resetInSeconds ?? 60) * 1000);
          }
        }
        for (const id of lost) problems.set(id, "unreadable"); // a chunk that failed (or ran into the deadline) while others finished: its boards are a problem, not the dashboard
        const cfgDash = cfg.monday.dashboards.find((d) => d.id === dashboardId);
        for (const id of ids) {
          const label = labelOf(dashboard, id);
          const name = label?.project ?? id;
          const b = raw.get(id);
          if (!b) {
            // gone: dropped without an error (as the source); refused to the token's user or unreadable: an amber line
            if (problems.get(id) === "forbidden") errors.push(`${name}: the Monday user of this connection cannot see this board`);
            else if (problems.get(id) === "unreadable") errors.push(`${name}: could not be read from Monday just now`);
            continue;
          }
          const linked = b.columns.find((c) => c.type === "subtasks");
          let subColumns: MondayColumn[] = [];
          if (linked) {
            const sb = normalizeColumns([linked])[0]?.subitemsBoardId;
            if (sb) {
              try {
                subColumns = await subitemColumnsFor(laneId, conn, io, sb);
              } catch (e) {
                if (isFatal(e)) throw e;
                errors.push(`${name}: the subitem columns could not be loaded`);
              }
            }
          }
          boards.push(
            normalizeBoard(b, {
              company: label?.company ?? "",
              slug,
              archiveLabels: cfg.monday.archive_labels,
              skippedGroupTitles: cfg.monday.skipped_group_titles,
              noDueDates: cfgDash?.no_due_dates ?? dashboard.noDueDates,
              subitemColumns: subColumns,
            }),
          );
          if (truncated.has(id)) errors.push(`${name}: only the first items are shown`);
          const left = dropped.get(id) ?? 0;
          if (left > 0) errors.push(`${name}: ${String(left)} ${left === 1 ? "item" : "items"} could not be read and ${left === 1 ? "is" : "are"} left out`);
        }
        return { at: startedAt, dashboard, boards, errors, slowUntil, gen };
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /** One fetch per key at a time; everyone who asks meanwhile shares it. */
  function singleFlight(key: string, run: () => Promise<Fetched>): Promise<Fetched> {
    const running = inflight.get(key);
    if (running) return running;
    const p = run().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  type Failure = { kind: "reconnect_required" } | { kind: "not_found" } | { kind: "rate_limited" | "daily_limit" | "transient"; retryAt: number };
  /** Records the hold an error calls for and says what to serve. Anything that is not a known kind is treated as transient with a 60 s hold (never a bare 503 without a hold). */
  function noteFailure(st: LaneState, e: unknown): Failure {
    const info = infoOf(e);
    const t = now();
    if (e instanceof DashboardGone) return { kind: "not_found" };
    if (info?.kind === "reconnect_required") return { kind: "reconnect_required" };
    if (info?.kind === "not_found") return { kind: "not_found" };
    if (info?.kind === "rate_limited" && isDailyLimit(info.provider_error_code)) {
      st.dailyUntil = nextMidnightUtc(t);
      st.lastDailyRefresh = t; // the hold begins now: Refresh waits 15 minutes from here
      return { kind: "daily_limit", retryAt: st.dailyUntil };
    }
    if (info?.kind === "rate_limited") {
      st.holdUntil = t + Math.max(60, info.retry_after_seconds ?? 60) * 1000;
      st.holdKind = "rate_limited";
      return { kind: "rate_limited", retryAt: st.holdUntil };
    }
    const known = info?.kind === "transient" || info?.kind === "timeout" || info?.kind === "connection_unavailable";
    st.holdUntil = t + (known ? TRANSIENT_HOLD_MS : UNEXPECTED_HOLD_MS);
    st.holdKind = "transient";
    return { kind: "transient", retryAt: st.holdUntil };
  }

  /** When the Refresh button may read again in the state the company is in now (null = it may now). Never in the past. */
  function refreshAllowedAtOf(st: LaneState, t: number, exhausted: boolean, used: number | null, budget: number): number | null {
    let at: number | null = null;
    if (st.dailyUntil > t) at = st.lastDailyRefresh + DAILY_REFRESH_MS;
    else if (exhausted) at = used !== null && used >= Math.floor(budget * 1.1) ? nextMidnightUtc(t) : st.lastBudgetRefresh + BUDGET_REFRESH_MS;
    else if (st.holdUntil > t) at = st.holdUntil;
    return at !== null && at > t ? at : null;
  }

  function budgetView(cfg: MondayConfig, used: number | null, refreshSeconds: number, notice: TasksBudgetView["notice"], refreshAllowedAt: number | null, t: number): TasksBudgetView {
    return {
      budget: cfg.daily_call_budget,
      used,
      refreshSeconds,
      idlePauseMinutes: cfg.idle_pause_minutes,
      notice,
      resetsAt: iso(nextMidnightUtc(t)),
      refreshAllowedAt: refreshAllowedAt !== null && refreshAllowedAt > t ? iso(refreshAllowedAt) : null,
    };
  }

  async function snapshot(req: SnapshotRequest): Promise<SnapshotOutcome> {
    const { laneId } = req;
    const t0 = now();
    const view = await deps.settings(laneId);
    const cfg = view.monday;
    if (cfg === null || !cfg.enabled) return { status: 404, reason: "not_enabled" };
    const all = configuredDashboards(cfg);
    const visible = visibleDashboards(all, req.isOwner);
    const dashboardId = req.dashboardId ?? (cfg.default_dashboard && visible.some((d) => d.id === cfg.default_dashboard) ? cfg.default_dashboard : visible[0]?.id);
    if (!dashboardId || !visible.some((d) => d.id === dashboardId)) return { status: 404, reason: "dashboard_not_found" };
    const conn = await deps.connection(laneId);
    if (!conn) return { status: 200, body: { state: "not_connected" } };
    if (conn.status === "reconnect_required") return { status: 200, body: { state: "reconnect_required", dashboards: visible.map(dashboardView) } };

    const st = lane(laneId);
    // The daily budget (spec 7.5). A counter that cannot be read is shown as unknown and does not stop a read.
    let used: number | null = null;
    try {
      used = await deps.calls.today(laneId);
    } catch {
      used = null;
    }
    const budget = cfg.daily_call_budget;
    const exhausted = used !== null && used >= budget;
    const reduced = used !== null && used >= Math.floor(budget * 0.8);
    const dailyHeld = st.dailyUntil > t0;
    const baseRefresh = reduced ? Math.max(cfg.refresh_seconds, REDUCED_REFRESH_S) : cfg.refresh_seconds;
    const key = `${prefix(laneId, conn.id)}${String(view.version)}:${dashboardId}`;
    const entry = snapshots.get(key);
    const freshMs = baseRefresh * 1000 * (entry && entry.slowUntil > t0 ? 2 : 1);
    const isFresh = entry !== undefined && entry.invalidated !== true && t0 - entry.at < freshMs;
    const notice: TasksBudgetView["notice"] = dailyHeld ? "daily_limit" : exhausted ? "exhausted" : reduced ? "reduced" : null;

    // Refresh: the button reads now, within its own limits.
    let wantFetch = false;
    let justRefreshed = false;
    if (req.refresh) {
      const last = st.lastRefresh.get(dashboardId) ?? 0;
      if (t0 - last < REFRESH_MIN_MS && entry) justRefreshed = true;
      else if (dailyHeld) wantFetch = t0 - st.lastDailyRefresh >= DAILY_REFRESH_MS;
      else if (exhausted) wantFetch = used !== null && used < Math.floor(budget * 1.1) && t0 - st.lastBudgetRefresh >= BUDGET_REFRESH_MS;
      else wantFetch = st.holdUntil <= t0;
    }
    if (!wantFetch && !isFresh && !exhausted && !dailyHeld && st.holdUntil <= t0) wantFetch = true;
    // `after` (T-382): a cached answer from before the person's save is not good enough, unless it is younger than the floor. It is not a Refresh, and it is ignored inside a Refresh window, in the reduced
    // state, with the budget used up, under a hold. (The route passes it only for a person whose editing is allowed AND unlocked.)
    const afterAllowed = req.after !== undefined && !justRefreshed && !reduced && !exhausted && !dailyHeld && st.holdUntil <= t0;
    let forcedOnly = false;
    if (!wantFetch && afterAllowed && req.after !== undefined && entry !== undefined && entry.at < req.after && t0 - entry.at >= AFTER_FLOOR_MS) {
      wantFetch = true;
      forcedOnly = true;
    }
    const asRefresh = req.refresh && !forcedOnly;

    let stale: TasksStale | null = null;
    let fetched: Fetched | undefined = entry;
    if (wantFetch) {
      if (forcedOnly) lastForced.set(key, t0);
      if (asRefresh) {
        st.lastRefresh.set(dashboardId, t0);
        if (dailyHeld) st.lastDailyRefresh = t0;
        else if (exhausted) st.lastBudgetRefresh = t0;
      }
      try {
        fetched = await singleFlight(key, () => fetchDashboard(laneId, conn, { monday: cfg, version: view.version }, dashboardId, asRefresh));
        // The flight this call joined may have started before `after`: read again once (the same guards; never twice within the floor).
        if (afterAllowed && req.after !== undefined && fetched.at < req.after && now() - (lastForced.get(key) ?? 0) >= AFTER_FLOOR_MS) {
          lastForced.set(key, now());
          fetched = await singleFlight(key, () => fetchDashboard(laneId, conn, { monday: cfg, version: view.version }, dashboardId, false));
        }
        // A read that started before a save's invalidation is answered to its callers (with its true start time) but never cached.
        if (fetched.gen === (gens.get(laneId) ?? 0)) {
          snapshots.set(key, fetched);
          bound();
        }
        st.holdUntil = 0;
        st.holdKind = null;
        st.dailyUntil = 0;
      } catch (e) {
        const failure = noteFailure(st, e);
        if (failure.kind === "not_found") return { status: 404, reason: "dashboard_not_found" };
        const usable = entry !== undefined && t0 - entry.at <= STALE_KEEP_MS;
        if (failure.kind === "reconnect_required") {
          if (!usable) return { status: 200, body: { state: "reconnect_required", dashboards: visible.map(dashboardView) } };
          stale = { since: iso(entry.at), kind: "reconnect_required", retryAt: null };
        } else {
          if (!usable) return { status: 200, body: { state: "unavailable", kind: failure.kind, retryAt: iso(failure.retryAt), dashboards: visible.map(dashboardView), budget: budgetView(cfg, used, baseRefresh, notice, refreshAllowedAtOf(st, now(), exhausted, used, budget), now()) } };
          stale = { since: iso(entry.at), kind: failure.kind, retryAt: iso(failure.retryAt) };
        }
        fetched = entry;
      }
    } else if (!isFresh) {
      // Served without asking Monday: a hold (rate limit, daily limit, failed read) or the daily budget is used up.
      if (!entry || t0 - entry.at > STALE_KEEP_MS) {
        const kind: "rate_limited" | "daily_limit" | "transient" | "budget" = dailyHeld ? "daily_limit" : exhausted ? "budget" : st.holdKind ?? "transient";
        const retryAt = dailyHeld ? st.dailyUntil : exhausted ? nextMidnightUtc(t0) : st.holdUntil || null;
        return { status: 200, body: { state: "unavailable", kind, retryAt: retryAt ? iso(retryAt) : null, dashboards: visible.map(dashboardView), budget: budgetView(cfg, used, baseRefresh, notice, refreshAllowedAtOf(st, t0, exhausted, used, budget), t0) } };
      }
      stale = dailyHeld
        ? { since: iso(entry.at), kind: "daily_limit", retryAt: iso(st.dailyUntil) }
        : exhausted
          ? { since: iso(entry.at), kind: "budget", retryAt: iso(nextMidnightUtc(t0)) }
          : { since: iso(entry.at), kind: st.holdKind ?? "transient", retryAt: st.holdUntil ? iso(st.holdUntil) : null };
    }
    if (!fetched) return { status: 404, reason: "dashboard_not_found" };

    // The portal tables, fresh and through the person's own client.
    const boardIds = fetched.boards.map((b) => b.id);
    const itemBoardIds = fetched.boards.filter((b) => b.roles.priority === null).map((b) => b.id);
    const errors = [...fetched.errors];
    let portal: PortalState = { ranks: null, task_priorities: {}, completed: {} };
    // When the portal tables cannot be read the answer shows the defaults, which are NOT what is saved: nothing may then be changed from this answer (every `can*` and `*Savable` flag is off).
    let portalOk = true;
    try {
      portal = await req.portal({ dashboardId, boardIds, itemBoardIds });
    } catch {
      portalOk = false;
      errors.push("Project priorities could not be read");
    }
    const mayChange = req.isOwner && portalOk;
    const cfgDash = cfg.dashboards.find((d) => d.id === dashboardId);
    const ranksAreDefault = portal.ranks === null;
    const completed: Record<string, { completedAt: string }> = {};
    for (const [id, at] of Object.entries(portal.completed)) if (boardIds.includes(id)) completed[id] = { completedAt: String(at) };
    // Ranks of a project that is completed are never shown (the database closes the gap in a saved ranking; the settings' default order is closed here, so "#1, #3" never appears).
    const ranks: Record<string, number> = {};
    if (portal.ranks === null) (cfgDash?.default_ranks ?? []).filter((id) => boardIds.includes(id) && !(id in completed)).forEach((id, i) => void (ranks[id] = i + 1));
    else for (const [id, r] of Object.entries(portal.ranks)) if (typeof r === "number" && boardIds.includes(id) && !(id in completed)) ranks[id] = r;
    const knownUsers = users.get(`${prefix(laneId, conn.id)}users`)?.value.users ?? [];
    const mondayUser = users.get(`${prefix(laneId, conn.id)}users`)?.value.mondayUser ?? null;
    const tNow = now();
    return {
      status: 200,
      body: {
        state: "ok",
        laneId,
        dashboards: visible.map((d) => dashboardView(fetched?.dashboard.id === d.id ? fetched.dashboard : d)),
        dashboard: dashboardId,
        boards: fetched.boards,
        users: knownUsers,
        ...(req.editing?.allowed === true ? { mondayUser } : {}),
        ranks,
        ranksAreDefault,
        taskPriorities: Object.fromEntries(Object.entries(portal.task_priorities).filter(([, v]) => typeof v === "string")),
        completed,
        // The portal's own tables (ranks, task priorities, completed marks) are written by an owner of this company (spec 8; the server decides, the page never guesses). Monday is written by T-381/T-382.
        ranksSavable: mayChange,
        taskPrioritiesSavable: mayChange,
        completedSavable: mayChange,
        canRank: mayChange,
        editing: req.editing ?? { allowed: false, reason: req.isOwner ? "not_live" : "not_owner", unlocked: false, unlockedUntil: null },
        canComplete: mayChange,
        doneLabels: [...cfg.done_labels],
        archiveLabels: [...cfg.archive_labels],
        showOnCompanyPage: cfg.show_on_company_page,
        errors,
        fetchedAt: iso(fetched.at),
        stale,
        justRefreshed,
        budget: budgetView(cfg, used, baseRefresh, notice, refreshAllowedAtOf(st, tNow, exhausted, used, budget), tNow),
      },
    };
  }

  async function updates(req: { laneId: LaneId; itemId: string; isOwner: boolean }): Promise<UpdatesOutcome> {
    const { laneId } = req;
    const view = await deps.settings(laneId);
    const cfg = view.monday;
    if (cfg === null || !cfg.enabled) return { status: 404, reason: "not_enabled" };
    const conn = await deps.connection(laneId);
    if (!conn) return { status: 200, body: { state: "not_connected" } };
    const st = lane(laneId);
    const t0 = now();
    const visible = visibleDashboards(configuredDashboards(cfg), req.isOwner);
    const unavailable = (kind: "rate_limited" | "daily_limit" | "transient" | "budget", retryAt: number | null, used: number | null): UpdatesOutcome => ({
      status: 200,
      body: { state: "unavailable", kind, retryAt: retryAt === null ? null : iso(retryAt), dashboards: visible.map(dashboardView), budget: budgetView(cfg, used, cfg.refresh_seconds, kind === "daily_limit" ? "daily_limit" : kind === "budget" ? "exhausted" : null, null, now()) },
    });
    // Before any Monday call: the same stops as the snapshot. At or over the company's daily budget there is no read at all (comments get no 110% allowance), and a hold stays a hold.
    if (st.dailyUntil > t0) return unavailable("daily_limit", st.dailyUntil, null);
    let used: number | null = null;
    try {
      used = await deps.calls.today(laneId);
    } catch {
      used = null;
    }
    if (used !== null && used >= cfg.daily_call_budget) return unavailable("budget", nextMidnightUtc(t0), used);
    if (st.holdUntil > t0) return unavailable(st.holdKind ?? "transient", st.holdUntil, used);
    st.updatesHits = st.updatesHits.filter((x) => t0 - x < UPDATES_LANE_WINDOW_MS);
    if (st.updatesHits.length >= UPDATES_LANE_LIMIT) return unavailable("rate_limited", (st.updatesHits[0] as number) + UPDATES_LANE_WINDOW_MS, used);
    st.updatesHits.push(t0);
    try {
      return await counted(laneId, async (meter) => {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), FETCH_DEADLINE_MS);
        const io = makeIo(st, meter, ac);
        try {
          // The item must sit on a board of this company's visible dashboards (a subitem: its parent's board). The token can read more than the settings list; nothing else is shown.
          const places = await io.run(() => deps.reads.itemPlaces(laneId, conn, [req.itemId], io.opts));
          const place = places[0];
          const boardId = place ? (place.parentBoardId ?? place.boardId) : null;
          if (!place || boardId === null) return { status: 404, reason: "item_not_found" } as const;
          const dashboards = await dashboardsFor(laneId, conn, io, { monday: cfg, version: view.version }, [], false);
          const allowed = !cfg.hidden_board_ids.includes(boardId) && visibleDashboards(dashboards, req.isOwner).some((d) => dashboardBoardIds(d).includes(boardId));
          if (!allowed) return { status: 404, reason: "item_not_found" } as const;
          const list = await io.run(() => deps.reads.updates(laneId, conn, req.itemId, io.opts));
          return { status: 200, body: { updates: list } } as const;
        } finally {
          clearTimeout(timer);
        }
      });
    } catch (e) {
      const failure = noteFailure(st, e);
      if (failure.kind === "reconnect_required") return { status: 200, body: { state: "reconnect_required", dashboards: visible.map(dashboardView) } };
      if (failure.kind === "not_found") return { status: 404, reason: "item_not_found" };
      return unavailable(failure.kind, failure.retryAt, used);
    }
  }

  /** Whether Monday's own daily limit holds reads for the company now (Check now is refused meanwhile). */
  const dailyHeld = (laneId: string): boolean => (lanes.get(laneId)?.dailyUntil ?? 0) > now();
  /** Check now (Settings): at most once per 30 seconds per company; true when this one may go ahead. */
  function takeCheck(laneId: string): boolean {
    const st = lane(laneId);
    const t = now();
    if (t - st.lastCheck < REFRESH_MIN_MS) return false;
    st.lastCheck = t;
    return true;
  }

  return { snapshot, updates, invalidate, invalidateAnswers, reset, dailyHeld, takeCheck, _sizes: () => ({ users: users.size, discovery: discovery.size, subcols: subcols.size, snapshots: snapshots.size }), _keys: () => [...users.keys(), ...discovery.keys(), ...subcols.keys(), ...snapshots.keys()] };
}
export type TasksSnapshotService = ReturnType<typeof createTasksSnapshot>;
