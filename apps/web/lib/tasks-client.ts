// The browser's side of the Tasks page (T-379; docs/specs/tasks-monday.md 10, 12): plain functions over `fetch` to each company's OWN routes, `/api/lanes/<CODE>/tasks/snapshot` and `/tasks/updates`
// (rule 1: every request names its company; the group page never reads one company's boards through another company's route). Same origin, `no-store`. No component and no timer live here.
// The writes of the page are exactly two POSTs, each to the person's OWN company route: `postPortal` below (`/api/lanes/<CODE>/tasks/portal`, the portal's own tables, T-380) and `postEdit`
// (`/api/lanes/<CODE>/tasks/edit`, a Monday edit sent as an INTENT, T-382). Nothing here calls Monday; the browser never sends a Monday value.
// Nothing from an answer is written to browser storage (rule 6). An answer that does not have the expected shape, or that names another company than the one asked, is never used.
import { MONDAY_EDIT_STATUSES, isMondayEditReason, type MondayEditIntent, type MondayEditStatus } from "@nichols/approvals/monday-intent";
import type { PortalWrite } from "./tasks-portal-schema";
import type { TasksEditing, TasksSnapshot, TasksUpdatesAnswer } from "./tasks-types";
import type { CompanyResult } from "./tasks-view-model";

const LANE = /^[A-Z]{1,8}$/;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** What this person may do to Monday in this company, read defensively: anything that is not exactly an allowed, known shape is "no" (the page draws no editor; the server decides again at every save). */
export function readEditing(v: unknown): TasksEditing {
  const e = rec(v);
  const reasons = ["not_owner", "not_live", "policy", "drafts", "not_connected", "unavailable"];
  const allowed = e.allowed === true;
  const reason = typeof e.reason === "string" && reasons.includes(e.reason) ? (e.reason as TasksEditing["reason"]) : null;
  const until = typeof e.unlockedUntil === "string" && !Number.isNaN(new Date(e.unlockedUntil).getTime()) ? e.unlockedUntil : null;
  if (!allowed) return { allowed: false, reason: reason ?? "not_live", unlocked: false, unlockedUntil: null };
  return { allowed: true, reason: null, unlocked: e.unlocked === true && until !== null, unlockedUntil: e.unlocked === true ? until : null };
}

/** The snapshot answer as the page uses it, or null when it is not one (or belongs to another company than `code`). Missing optional fields get safe defaults. */
export function readSnapshot(code: string, body: unknown): TasksSnapshot | null {
  const b = rec(body);
  if (b.state !== "ok" || b.laneId !== code || typeof b.dashboard !== "string" || !Array.isArray(b.boards) || !Array.isArray(b.dashboards)) return null;
  const budget = rec(b.budget);
  const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return {
    ...(b as unknown as TasksSnapshot),
    users: arr(b.users) as TasksSnapshot["users"],
    mondayUser: typeof b.mondayUser === "string" && b.mondayUser !== "" ? b.mondayUser : null,
    ranks: rec(b.ranks) as Record<string, number>,
    // What the server says this person may do (an owner of this company); never guessed here.
    editing: readEditing(b.editing),
    canRank: b.canRank === true,
    canComplete: b.canComplete === true,
    taskPrioritiesSavable: b.taskPrioritiesSavable === true,
    taskPriorities: rec(b.taskPriorities) as Record<string, string>,
    completed: rec(b.completed) as TasksSnapshot["completed"],
    errors: arr(b.errors).filter((e): e is string => typeof e === "string"),
    doneLabels: arr(b.doneLabels).filter((e): e is string => typeof e === "string"),
    archiveLabels: arr(b.archiveLabels).filter((e): e is string => typeof e === "string"),
    showOnCompanyPage: b.showOnCompanyPage !== false,
    stale: b.stale && typeof b.stale === "object" ? (b.stale as TasksSnapshot["stale"]) : null,
    justRefreshed: b.justRefreshed === true,
    budget: {
      budget: num(budget.budget, 0),
      used: typeof budget.used === "number" ? budget.used : null,
      refreshSeconds: Math.max(30, num(budget.refreshSeconds, 60)),
      idlePauseMinutes: Math.max(1, num(budget.idlePauseMinutes, 10)),
      notice: budget.notice === "reduced" || budget.notice === "exhausted" || budget.notice === "daily_limit" ? budget.notice : null,
      resetsAt: typeof budget.resetsAt === "string" ? budget.resetsAt : new Date(Date.now() + 3_600_000).toISOString(),
      refreshAllowedAt: typeof budget.refreshAllowedAt === "string" ? budget.refreshAllowedAt : null,
    },
  };
}

function readNotShown(b: Record<string, unknown>, now: number): CompanyResult | null {
  const dashboards = arr(b.dashboards) as never[];
  if (b.state === "not_connected") return { status: "skipped", why: "not_connected" };
  if (b.state === "reconnect_required") return { status: "reconnect", dashboards };
  if (b.state === "unavailable") {
    const kind = b.kind === "rate_limited" || b.kind === "daily_limit" || b.kind === "budget" ? b.kind : "transient";
    const budget = rec(b.budget);
    return {
      status: "unavailable",
      kind,
      retryAt: typeof b.retryAt === "string" ? b.retryAt : null,
      dashboards,
      budget: {
        budget: typeof budget.budget === "number" ? budget.budget : 0,
        used: typeof budget.used === "number" ? budget.used : null,
        refreshSeconds: typeof budget.refreshSeconds === "number" ? Math.max(30, budget.refreshSeconds) : 60,
        idlePauseMinutes: typeof budget.idlePauseMinutes === "number" ? Math.max(1, budget.idlePauseMinutes) : 10,
        notice: budget.notice === "reduced" || budget.notice === "exhausted" || budget.notice === "daily_limit" ? budget.notice : null,
        resetsAt: typeof budget.resetsAt === "string" ? budget.resetsAt : new Date(now + 3_600_000).toISOString(),
        refreshAllowedAt: typeof budget.refreshAllowedAt === "string" ? budget.refreshAllowedAt : null,
      },
    };
  }
  return null;
}

/** A read that has not answered after this long is given up (the server's own deadline for Monday is 45 s). */
export const FETCH_DEADLINE_MS = 50_000;

/** Reads one company's snapshot for `dashboard` (null = the company's default). `refresh` is the Refresh button (the server bounds it). Never throws. */
export async function fetchSnapshot(code: string, dashboard: string | null, refresh: boolean, signal?: AbortSignal, now: () => number = Date.now, after?: string): Promise<CompanyResult> {
  if (!LANE.test(code)) return { status: "failed", code: "unavailable" };
  const q = new URLSearchParams();
  if (dashboard !== null) q.set("dashboard", dashboard);
  if (refresh) q.set("refresh", "1");
  // T-382: the answer must have been fetched no earlier than this server instant (the end of the person's last save); the server honours it only for a person who may edit.
  if (after !== undefined && /^[0-9TZ:.+-]{10,40}$/.test(after)) q.set("after", after);
  const qs = q.toString();
  // The caller's signal and our own deadline, joined by hand (`AbortSignal.any` is not everywhere); a deadline is a failed read with code `network`.
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (signal?.aborted) ac.abort();
  signal?.addEventListener("abort", onAbort);
  const timer = setTimeout(() => ac.abort(), FETCH_DEADLINE_MS);
  try {
    const res = await fetch(`/api/lanes/${encodeURIComponent(code)}/tasks/snapshot${qs ? `?${qs}` : ""}`, { credentials: "same-origin", cache: "no-store", signal: ac.signal });
    if (res.status === 404) return { status: "skipped", why: "not_found" };
    if (res.status === 401 || res.status === 403) return { status: "failed", code: "signed_out" };
    if (res.status === 429) return { status: "failed", code: "rate_limited" };
    if (!res.ok) return { status: "failed", code: "unavailable" };
    const body: unknown = await res.json();
    const snap = readSnapshot(code, body);
    if (snap) return { status: "ok", answer: snap };
    return readNotShown(rec(body), now()) ?? { status: "failed", code: "unavailable" };
  } catch {
    return { status: "failed", code: "network" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export type UpdatesResult = { status: "ok"; updates: TasksUpdatesAnswer["updates"] } | { status: "none" } | { status: "unavailable" };

/** The newest comments of one item, from the item's own company (plain text; the route reads `text_body` only). Never throws. */
export async function fetchUpdates(code: string, itemId: string, signal?: AbortSignal): Promise<UpdatesResult> {
  if (!LANE.test(code) || !/^[1-9][0-9]{0,19}$/.test(itemId)) return { status: "unavailable" };
  try {
    const res = await fetch(`/api/lanes/${encodeURIComponent(code)}/tasks/updates?item=${encodeURIComponent(itemId)}`, { credentials: "same-origin", cache: "no-store", ...(signal ? { signal } : {}) });
    if (res.status === 404) return { status: "none" };
    if (!res.ok) return { status: "unavailable" };
    const b = rec(await res.json());
    if (!Array.isArray(b.updates)) return { status: "unavailable" };
    const updates = b.updates.flatMap((u) => {
      const x = rec(u);
      if (typeof x.id !== "string" || typeof x.text !== "string") return [];
      const c = rec(x.creator);
      return [{ id: x.id, text: x.text, createdAt: typeof x.createdAt === "string" ? x.createdAt : "", creator: typeof c.name === "string" && typeof c.id === "string" ? { id: c.id, name: c.name } : null }];
    });
    return { status: "ok", updates };
  } catch {
    return { status: "unavailable" };
  }
}

/** Why a write was not saved (the page shows one fixed line per kind; nothing from the answer is shown). */
export type PortalReason = "not_owner" | "signed_out" | "mfa_required" | "not_found" | "unavailable" | "not_connected" | "reconnect_required" | "rate_limited" | "failed";
export type PortalResult = { ok: true } | { ok: false; reason: PortalReason };

/** The fixed `error` word of an answer, only when it is one of the route's own words (anything else is read as no word). */
async function wordOf(res: Response): Promise<string | null> {
  try {
    const b: unknown = await res.json();
    const e = typeof b === "object" && b !== null ? (b as { error?: unknown }).error : null;
    return typeof e === "string" && ["not_owner", "mfa_required", "not_connected", "reconnect_required", "unavailable"].includes(e) ? e : null;
  } catch {
    return null;
  }
}

/** A write is given up after this long. */
export const PORTAL_DEADLINE_MS = 30_000;

/**
 * The only request of the Tasks page that is not a GET (T-380): one POST to this company's own `/tasks/portal` route (rule 1: a board is written only through its own company's route). The code is checked
 * here (`^[A-Z]{1,8}$`) and the path is built from it and a fixed word, nothing else. Never throws.
 */
export async function postPortal(code: string, write: PortalWrite, signal?: AbortSignal): Promise<PortalResult> {
  if (!LANE.test(code)) return { ok: false, reason: "failed" };
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (signal?.aborted) ac.abort();
  signal?.addEventListener("abort", onAbort);
  const timer = setTimeout(() => ac.abort(), PORTAL_DEADLINE_MS);
  try {
    const res = await fetch(`/api/lanes/${encodeURIComponent(code)}/tasks/portal`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(write),
      signal: ac.signal,
    });
    if (res.ok) return { ok: true };
    if (res.status === 401) return { ok: false, reason: "signed_out" };
    if (res.status === 403) {
      const w = await wordOf(res);
      return { ok: false, reason: w === "not_owner" || w === "mfa_required" ? w : "failed" };
    }
    if (res.status === 404) return { ok: false, reason: "not_found" };
    if (res.status === 429) return { ok: false, reason: "rate_limited" };
    if (res.status === 503) {
      const w = await wordOf(res);
      return { ok: false, reason: w === "not_connected" || w === "reconnect_required" ? w : "unavailable" };
    }
    return { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** What the edit route said about one action: the fixed status and reason codes (nothing else is read from an answer). */
export type EditOutcome = { status: MondayEditStatus; reason: string | null };
/** Why a request got no per-action answer. `unknown`: it may have reached Monday (a lost answer, a time-out, a 5xx after the work began). The others: nothing was proposed. */
export type EditFailure = "signed_out" | "rate_limited" | "not_found" | "unavailable" | "failed" | "unknown";
/** `at`: the server's own time when the request ended (ISO), or null: a read fetched no earlier than it carries the saved change. */
export type EditResult = { ok: true; results: EditOutcome[]; at: string | null } | { ok: false; kind: EditFailure };

/** A request is given up after this long: just over the route's own limit (`EDIT_MAX_DURATION_S`, 120 s). */
export const EDIT_DEADLINE_MS = 125_000;

/**
 * The second write of the page (T-382): one POST to this company's own `/tasks/edit` route with one intent, or up to 50 archive intents of one board (the editors send chunks of 10). The code is checked
 * here (`^[A-Z]{1,8}$`) and the path is built from it and a fixed word, nothing else (rule 1: an edit is sent only to the route of the board's own company). Every intent was made with the schema of
 * `@nichols/approvals/monday-intent`. When the browser gets no answer at all (the connection broke before one arrived) the SAME request, with the same request ids, is sent once more: the database answers
 * a repeat of a request id with the existing action, never a second change. A time-out is not repeated. Never throws.
 */
export async function postEdit(code: string, intents: readonly MondayEditIntent[], signal?: AbortSignal): Promise<EditResult> {
  if (!LANE.test(code) || intents.length === 0) return { ok: false, kind: "failed" };
  const body = JSON.stringify({ intents });
  const once = async (): Promise<EditResult | "lost"> => {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    if (signal?.aborted) ac.abort();
    signal?.addEventListener("abort", onAbort);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, EDIT_DEADLINE_MS);
    try {
      const res = await fetch(`/api/lanes/${encodeURIComponent(code)}/tasks/edit`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body,
        signal: ac.signal,
      });
      if (res.status === 401 || res.status === 403) return { ok: false, kind: "signed_out" };
      if (res.status === 404) return { ok: false, kind: "not_found" };
      if (res.status === 429) return { ok: false, kind: "rate_limited" };
      if (res.status === 503) return { ok: false, kind: "unavailable" };
      if (!res.ok) return { ok: false, kind: res.status >= 500 ? "unknown" : "failed" };
      const b = rec(await res.json());
      const list = arr(b.results);
      if (list.length !== intents.length) return { ok: false, kind: "unknown" };
      const results = list.map((r): EditOutcome => {
        const x = rec(r);
        const status = (MONDAY_EDIT_STATUSES as readonly unknown[]).includes(x.status) ? (x.status as MondayEditStatus) : "unknown";
        return { status, reason: isMondayEditReason(x.reason) ? x.reason : null };
      });
      const at = typeof b.at === "string" && !Number.isNaN(Date.parse(b.at)) ? new Date(b.at).toISOString() : null;
      return { ok: true, results, at };
    } catch {
      return timedOut || signal?.aborted ? { ok: false, kind: "unknown" } : "lost";
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  };
  const first = await once();
  if (first !== "lost") return first;
  const second = await once();
  return second === "lost" ? { ok: false, kind: "unknown" } : second;
}
