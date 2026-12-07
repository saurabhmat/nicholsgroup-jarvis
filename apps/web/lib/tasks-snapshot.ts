// The Tasks snapshot: Monday's boards of ONE company, read live, kept only in this server's memory (T-378; docs/specs/tasks-monday.md 7, 7.5, 6.3). Nothing is stored: no database row, no file, no log line,
// no Next data cache (the connector's `fetch` is `no-store`), no browser storage (rule 6). Names, values and comments live in the module-level maps below and nowhere else.
//
// Cache keys ALWAYS start with the company and the connection (rule 1): `users:<lane>:<conn>` 10 min, `discovery:<lane>:<conn>:<version>` 5 min, `subcols:<lane>:<conn>:<board>` 10 min,
// `snapshot:<lane>:<conn>:<version>:<dashboard>` fresh for `refresh_seconds` (60 by default), kept 15 min only to serve as "stale" while Monday refuses. The settings version is in the key, so a new settings
// version is a new entry; a disconnect or a replaced token drops every entry of the company (`invalidate`). 50 snapshot entries at most per instance (oldest unused first).
//
// Request shaping: single flight (ten parallel requests, one fetch), at most 5 boards per Monday query (the connector), at most 3 Monday requests in flight per company, a slowed refresh when the
// complexity budget is under 20%, the Refresh button at most once per 30 s per company and dashboard. The daily call budget (spec 7.5): every Monday request is counted in `work.monday_call_days`
// (a refused one too); at 80% the fresh time is 300 s; at 100% no automatic reads (the stale snapshot is shown), Refresh once every 5 minutes up to 110%; Monday's own daily limit holds reads until
// the next midnight UTC (Refresh once every 15 minutes).
//
// The portal tables (ranks, task priorities, completed) are read fresh on every answer through the person's own client (RLS), never cached here.
import type { MondayConfig } from "@nichols/core/lane-config";
import type { LaneBoundConnection } from "@nichols/connectors/monday-reader";
import type { MondayBoard, MondayColumn, MondayUser } from "@nichols/connectors/monday-pure";
import { normalizeBoard, normalizeColumns } from "@nichols/connectors/monday-pure";
import type { BoardsResult, MondayCallStore, MondayReads, MondaySettingsView } from "@nichols/connectors/monday-reader";
import { configuredBoardIds, configuredDashboards, dashboardBoardIds, labelOf, resolveDashboards, scannedWorkspaces, type ResolvedDashboard } from "@nichols/connectors/monday-discovery";
import type { LaneId } from "@nichols/core";
import type { TasksBudgetView, TasksDashboardView, TasksNotShown, TasksSnapshot, TasksStale, TasksUpdatesAnswer } from "./tasks-types";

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

export type PortalState = { ranks: Record<string, number | null> | null; task_priorities: Record<string, string>; completed: Record<string, string> };
export type SnapshotDeps = {
  reads: MondayReads;
  settings(laneId: LaneId): Promise<MondaySettingsView>;
  connection(laneId: LaneId): Promise<LaneBoundConnection | null>;
  calls: MondayCallStore;
  now?: () => number;
};
export type SnapshotRequest = {
  laneId: LaneId;
  /** The requested dashboard id, or null for the default one. */
  dashboardId: string | null;
  refresh: boolean;
  /** The person is an owner of this company (owners-only dashboards, `canComplete`). */
  isOwner: boolean;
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

export function createTasksSnapshot(deps: SnapshotDeps) {
  const now = deps.now ?? Date.now;
  const users = new Map<string, Entry<{ users: MondayUser[]; slug: string | null }>>();
  const discovery = new Map<string, Entry<ResolvedDashboard[]>>();
  const subcols = new Map<string, Entry<MondayColumn[]>>();
  const snapshots = new Map<string, Fetched>();
  const inflight = new Map<string, Promise<Fetched>>();
  const lanes = new Map<string, LaneState>();

  const lane = (laneId: string): LaneState => {
    let s = lanes.get(laneId);
    if (!s) lanes.set(laneId, (s = { gate: new Gate(), holdUntil: 0, holdKind: null, dailyUntil: 0, lastDailyRefresh: 0, lastBudgetRefresh: 0, lastRefresh: new Map(), maxBefore: 1 }));
    return s;
  };
  const prefix = (laneId: string, connId: string) => `${laneId}:${connId}:`;

  /** Drops every entry of the company (its connection was disconnected or its token replaced) or of one connection. */
  function invalidate(laneId: LaneId, connectionId?: string): void {
    const p = connectionId ? prefix(laneId, connectionId) : `${laneId}:`;
    for (const m of [users, discovery, subcols, snapshots] as Map<string, unknown>[]) for (const k of [...m.keys()]) if (k.startsWith(p)) m.delete(k);
    lanes.delete(laneId);
  }
  function reset(): void {
    users.clear();
    discovery.clear();
    subcols.clear();
    snapshots.clear();
    inflight.clear();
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
        await deps.calls.add(laneId, part).catch(() => undefined); // best effort: the next fetch counts again
      }
    }
  }

  async function usersFor(laneId: LaneId, conn: LaneBoundConnection, st: LaneState, meter: () => void, errors: string[]): Promise<{ users: MondayUser[]; slug: string | null }> {
    const key = `${prefix(laneId, conn.id)}users`;
    const hit = users.get(key);
    if (hit && now() - hit.at < USERS_TTL_MS) return hit.value;
    let slug: string | null = hit?.value.slug ?? null;
    try {
      const me = await st.gate.run(() => deps.reads.me(laneId, conn, { meter }));
      slug = me.slug;
    } catch (e) {
      if (isFatal(e)) throw e;
      if (!slug) errors.push("The Monday account could not be read, so board links are missing");
    }
    let list: MondayUser[] = hit?.value.users ?? [];
    try {
      list = await st.gate.run(() => deps.reads.users(laneId, conn, { meter }));
    } catch (e) {
      if (isFatal(e)) throw e;
      errors.push("The list of Monday users could not be loaded");
    }
    const value = { users: list, slug };
    users.set(key, { at: now(), value });
    return value;
  }

  async function dashboardsFor(laneId: LaneId, conn: LaneBoundConnection, st: LaneState, cfg: { monday: MondayConfig; version: number }, meter: () => void, errors: string[], bypass: boolean): Promise<ResolvedDashboard[]> {
    const key = `${prefix(laneId, conn.id)}${String(cfg.version)}:discovery`;
    const hit = discovery.get(key);
    if (!bypass && hit && now() - hit.at < DISCOVERY_TTL_MS) return hit.value;
    const s = cfg.monday;
    try {
      const scan = scannedWorkspaces(s).length > 0 ? await st.gate.run(() => deps.reads.discover(laneId, conn, scannedWorkspaces(s), { meter })) : { folders: [], boards: [] };
      const names = new Map(scan.boards.map((b) => [b.id, b.name]));
      const rest = configuredBoardIds(s).filter((id) => !names.has(id));
      if (rest.length > 0) for (const b of await st.gate.run(() => deps.reads.boardNames(laneId, conn, rest, { meter }))) names.set(b.id, b.name);
      const value = resolveDashboards(s, scan, names);
      discovery.set(key, { at: now(), value });
      return value;
    } catch (e) {
      if (isFatal(e)) throw e;
      // The configured list is used, with a warning (spec 5.2).
      errors.push("Couldn't check Monday for new boards");
      return hit?.value ?? configuredDashboards(s);
    }
  }

  async function subitemColumnsFor(laneId: LaneId, conn: LaneBoundConnection, st: LaneState, boardId: string, meter: () => void): Promise<MondayColumn[]> {
    const key = `${prefix(laneId, conn.id)}subcols:${boardId}`;
    const hit = subcols.get(key);
    if (hit && now() - hit.at < SUBCOLS_TTL_MS) return hit.value;
    const value = normalizeColumns(await st.gate.run(() => deps.reads.subitemColumns(laneId, conn, boardId, { meter })));
    subcols.set(key, { at: now(), value });
    return value;
  }

  /** A failure that ends the whole fetch (the connection or the account), as against a problem of one board or of an optional read. */
  const isFatal = (e: unknown): boolean => {
    const kind = (e as { info?: { kind?: string } } | null)?.info?.kind;
    return kind === "reconnect_required" || kind === "rate_limited" || kind === "transient" || kind === "timeout" || kind === "connection_unavailable" || kind === "lane_mismatch";
  };

  async function fetchDashboard(laneId: LaneId, conn: LaneBoundConnection, cfg: { monday: MondayConfig; version: number }, dashboardId: string, refresh: boolean): Promise<Fetched> {
    const st = lane(laneId);
    return counted(laneId, async (meter) => {
      const errors: string[] = [];
      const { slug } = await usersFor(laneId, conn, st, meter, errors);
      const all = await dashboardsFor(laneId, conn, st, cfg, meter, errors, refresh);
      const dashboard = all.find((d) => d.id === dashboardId);
      if (!dashboard) throw Object.assign(new Error("dashboard gone"), { info: { kind: "not_found" } });
      const ids = dashboardBoardIds(dashboard);
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += 5) chunks.push(ids.slice(i, i + 5));
      const results: BoardsResult[] = await Promise.all(chunks.map((c) => st.gate.run(() => deps.reads.boards(laneId, conn, c, { meter }))));
      const boards: MondayBoard[] = [];
      let slowUntil = 0;
      const raw = new Map<string, BoardsResult["boards"] extends Map<string, infer V> ? V : never>();
      const problems = new Map<string, "not_found" | "forbidden">();
      const truncated = new Set<string>();
      for (const r of results) {
        for (const [id, b] of r.boards) raw.set(id, b);
        for (const [id, p] of r.problems) problems.set(id, p);
        for (const id of r.truncated) truncated.add(id);
        if (r.complexity?.after != null && r.complexity.before != null) {
          st.maxBefore = Math.max(st.maxBefore, r.complexity.before);
          if (r.complexity.after / st.maxBefore < 0.2) slowUntil = Math.max(slowUntil, now() + (r.complexity.resetInSeconds ?? 60) * 1000);
        }
      }
      const cfgDash = cfg.monday.dashboards.find((d) => d.id === dashboardId);
      for (const id of ids) {
        const label = labelOf(dashboard, id);
        const name = label?.project ?? id;
        const b = raw.get(id);
        if (!b) {
          // gone: dropped without an error (as the source); refused to the token's user: an amber line
          if (problems.get(id) === "forbidden") errors.push(`${name}: the Monday user of this connection cannot see this board`);
          continue;
        }
        const linked = b.columns.map((c) => (c.type === "subtasks" ? c : null)).find((c) => c !== null);
        let subColumns: MondayColumn[] = [];
        if (linked) {
          const sb = normalizeColumns([linked])[0]?.subitemsBoardId;
          if (sb) {
            try {
              subColumns = await subitemColumnsFor(laneId, conn, st, sb, meter);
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
      }
      return { at: now(), dashboard, boards, errors, slowUntil };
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
    const isFresh = entry !== undefined && t0 - entry.at < freshMs;
    const notice: TasksBudgetView["notice"] = dailyHeld ? "daily_limit" : exhausted ? "exhausted" : reduced ? "reduced" : null;

    // Refresh: the button reads now, within its own limits.
    let wantFetch = false;
    let justRefreshed = false;
    let refreshAllowedAt: number | null = null;
    if (req.refresh) {
      const lastKey = `${dashboardId}`;
      const last = st.lastRefresh.get(lastKey) ?? 0;
      if (t0 - last < REFRESH_MIN_MS && entry) justRefreshed = true;
      else if (dailyHeld) {
        if (t0 - st.lastDailyRefresh >= DAILY_REFRESH_MS) wantFetch = true;
        else refreshAllowedAt = st.lastDailyRefresh + DAILY_REFRESH_MS;
      } else if (exhausted) {
        if (used !== null && used < Math.floor(budget * 1.1) && t0 - st.lastBudgetRefresh >= BUDGET_REFRESH_MS) wantFetch = true;
        else refreshAllowedAt = st.lastBudgetRefresh + BUDGET_REFRESH_MS;
      } else if (st.holdUntil > t0) refreshAllowedAt = st.holdUntil;
      else wantFetch = true;
    }
    if (!wantFetch && !isFresh && !exhausted && !dailyHeld && st.holdUntil <= t0) wantFetch = true;

    let stale: TasksStale | null = null;
    let fetched: Fetched | undefined = entry;
    if (wantFetch) {
      if (req.refresh) {
        st.lastRefresh.set(`${dashboardId}`, t0);
        if (dailyHeld) st.lastDailyRefresh = t0;
        else if (exhausted) st.lastBudgetRefresh = t0;
      }
      try {
        fetched = await singleFlight(key, () => fetchDashboard(laneId, conn, { monday: cfg, version: view.version }, dashboardId, req.refresh));
        snapshots.set(key, fetched);
        bound();
        st.holdUntil = 0;
        st.holdKind = null;
        st.dailyUntil = 0;
      } catch (e) {
        const info = (e as { info?: { kind?: string; retry_after_seconds?: number | null; provider_error_code?: string | null } } | null)?.info;
        const kind = info?.kind;
        if (kind === "reconnect_required") {
          if (!entry || t0 - entry.at > STALE_KEEP_MS) return { status: 200, body: { state: "reconnect_required", dashboards: visible.map(dashboardView) } };
          stale = { since: iso(entry.at), kind: "reconnect_required", retryAt: null };
        } else if (kind === "rate_limited" && info?.provider_error_code === "DAILY_LIMIT_EXCEEDED") {
          st.dailyUntil = nextMidnightUtc(now());
          stale = { since: iso(entry?.at ?? t0), kind: "daily_limit", retryAt: iso(st.dailyUntil) };
        } else if (kind === "rate_limited") {
          st.holdUntil = now() + Math.max(60, info?.retry_after_seconds ?? 60) * 1000;
          st.holdKind = "rate_limited";
          stale = { since: iso(entry?.at ?? t0), kind: "rate_limited", retryAt: iso(st.holdUntil) };
        } else if (kind === "transient" || kind === "timeout" || kind === "connection_unavailable") {
          st.holdUntil = now() + TRANSIENT_HOLD_MS;
          st.holdKind = "transient";
          stale = { since: iso(entry?.at ?? t0), kind: "transient", retryAt: iso(st.holdUntil) };
        } else if (kind === "not_found") {
          return { status: 404, reason: "dashboard_not_found" };
        } else throw e;
        fetched = entry && t0 - entry.at <= STALE_KEEP_MS ? entry : undefined;
        if (!fetched) {
          const k = stale.kind === "reconnect_required" ? "transient" : stale.kind;
          return { status: 200, body: { state: "unavailable", kind: k, retryAt: stale.retryAt, dashboards: visible.map(dashboardView), budget: budgetView(cfg, used, baseRefresh, notice, refreshAllowedAt, now()) } };
        }
      }
    } else if (!isFresh) {
      // Served without asking Monday: a hold (rate limit, daily limit, failed read) or the daily budget is used up.
      if (!entry || t0 - entry.at > STALE_KEEP_MS) {
        const kind: "rate_limited" | "daily_limit" | "transient" | "budget" = dailyHeld ? "daily_limit" : exhausted ? "budget" : st.holdKind ?? "transient";
        const retryAt = dailyHeld ? st.dailyUntil : exhausted ? nextMidnightUtc(t0) : st.holdUntil || null;
        return { status: 200, body: { state: "unavailable", kind, retryAt: retryAt ? iso(retryAt) : null, dashboards: visible.map(dashboardView), budget: budgetView(cfg, used, baseRefresh, notice, refreshAllowedAt, t0) } };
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
    try {
      portal = await req.portal({ dashboardId, boardIds, itemBoardIds });
    } catch {
      errors.push("Project priorities could not be read");
    }
    const cfgDash = cfg.dashboards.find((d) => d.id === dashboardId);
    const ranksAreDefault = portal.ranks === null;
    const ranks: Record<string, number> = {};
    if (portal.ranks === null) (cfgDash?.default_ranks ?? []).filter((id) => boardIds.includes(id)).forEach((id, i) => void (ranks[id] = i + 1));
    else for (const [id, r] of Object.entries(portal.ranks)) if (typeof r === "number" && boardIds.includes(id)) ranks[id] = r;
    const completed: Record<string, { completedAt: string }> = {};
    for (const [id, at] of Object.entries(portal.completed)) if (boardIds.includes(id)) completed[id] = { completedAt: String(at) };
    const knownUsers = users.get(`${prefix(laneId, conn.id)}users`)?.value.users ?? [];
    const tNow = now();
    return {
      status: 200,
      body: {
        state: "ok",
        laneId,
        dashboards: visible.map((d) => dashboardView(all.length ? (fetched?.dashboard.id === d.id ? fetched.dashboard : d) : d)),
        dashboard: dashboardId,
        boards: fetched.boards,
        users: knownUsers,
        ranks,
        ranksAreDefault,
        taskPriorities: Object.fromEntries(Object.entries(portal.task_priorities).filter(([, v]) => typeof v === "string")),
        completed,
        // Reads only in this task: the portal tables are written by the next task (T-380) and Monday by T-381/T-382.
        ranksSavable: false,
        taskPrioritiesSavable: false,
        completedSavable: false,
        editing: { allowed: false, reason: req.isOwner ? "not_live" : "not_owner", unlocked: false, unlockedUntil: null },
        canComplete: req.isOwner,
        errors,
        fetchedAt: iso(fetched.at),
        stale,
        justRefreshed,
        budget: budgetView(cfg, used, baseRefresh, notice, refreshAllowedAt, tNow),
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
    if (st.dailyUntil > t0) return { status: 200, body: { state: "unavailable", kind: "daily_limit", retryAt: iso(st.dailyUntil), dashboards: visible.map(dashboardView), budget: budgetView(cfg, null, cfg.refresh_seconds, "daily_limit", null, t0) } };
    try {
      return await counted(laneId, async (meter) => {
        // The item must sit on a board of this company's visible dashboards (a subitem: its parent's board). The token can read more than the settings list; nothing else is shown.
        const places = await st.gate.run(() => deps.reads.itemPlaces(laneId, conn, [req.itemId], { meter }));
        const place = places[0];
        const boardId = place ? (place.parentBoardId ?? place.boardId) : null;
        if (!place || boardId === null) return { status: 404, reason: "item_not_found" } as const;
        const errs: string[] = [];
        const dashboards = await dashboardsFor(laneId, conn, st, { monday: cfg, version: view.version }, meter, errs, false);
        const allowed = !cfg.hidden_board_ids.includes(boardId) && visibleDashboards(dashboards, req.isOwner).some((d) => dashboardBoardIds(d).includes(boardId));
        if (!allowed) return { status: 404, reason: "item_not_found" } as const;
        const list = await st.gate.run(() => deps.reads.updates(laneId, conn, req.itemId, { meter }));
        return { status: 200, body: { updates: list } } as const;
      });
    } catch (e) {
      const info = (e as { info?: { kind?: string; provider_error_code?: string | null } } | null)?.info;
      if (info?.kind === "rate_limited") {
        if (info.provider_error_code === "DAILY_LIMIT_EXCEEDED") st.dailyUntil = nextMidnightUtc(now());
        return { status: 200, body: { state: "unavailable", kind: info.provider_error_code === "DAILY_LIMIT_EXCEEDED" ? "daily_limit" : "rate_limited", retryAt: null, dashboards: visible.map(dashboardView), budget: budgetView(cfg, null, cfg.refresh_seconds, null, null, now()) } };
      }
      if (info?.kind === "reconnect_required") return { status: 200, body: { state: "reconnect_required", dashboards: visible.map(dashboardView) } };
      if (info?.kind === "transient" || info?.kind === "timeout" || info?.kind === "connection_unavailable") return { status: 200, body: { state: "unavailable", kind: "transient", retryAt: null, dashboards: visible.map(dashboardView), budget: budgetView(cfg, null, cfg.refresh_seconds, null, null, now()) } };
      throw e;
    }
  }

  return { snapshot, updates, invalidate, reset, _sizes: () => ({ users: users.size, discovery: discovery.size, subcols: subcols.size, snapshots: snapshots.size }), _keys: () => [...users.keys(), ...discovery.keys(), ...subcols.keys(), ...snapshots.keys()] };
}
export type TasksSnapshotService = ReturnType<typeof createTasksSnapshot>;
