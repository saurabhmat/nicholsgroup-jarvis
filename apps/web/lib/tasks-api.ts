// The two read routes of the Tasks page (T-378; docs/specs/tasks-monday.md 10):
//   GET /api/lanes/<lane>/tasks/snapshot?dashboard=<id>[&refresh=1]   the boards of one dashboard of the company, read live from Monday (cached in memory, lib/tasks-snapshot.ts)
//   GET /api/lanes/<lane>/tasks/updates?item=<id>                      the newest comments of one item, as plain text
// Order, each refusal a fixed JSON answer (none says why a company or a board is unknown):
//   same site (Sec-Fetch-Site) 403 -> lane id shape 404 -> session at AAL2 and membership (401 / 403 / 404) -> 20 requests a minute per person (429) -> the `projects` module is shown for the company (404)
//   -> the person holds the `projects` view of the company (404) -> the query is exactly the parameters this route takes (400) -> `monday.enabled`, a dashboard the person may see (owners-only
//   dashboards: owners; else 404), an item on a visible board (404) -> the snapshot service. `{ state: "not_connected" }` is a normal answer (200).
// The company comes from the URL and is checked against the signed-in person's membership; no answer names a board or a person that the settings do not list for this company.
// `cache-control: no-store` on every answer. Monday's own error text never reaches an answer, a log line or an audit row (only a fixed word or the class of an error).
import { MONDAY_EDIT_STATUSES, isMondayEditReason, type MondayEditResult } from "@nichols/approvals/monday-intent";
import type { MondayEditingFacts, MondayEditInput } from "@nichols/approvals/server";
import { AuthError, authErrorResponse, type Guards, type VerifiedSession } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { loadLaneGate, type LaneGate } from "./lane-modules";
import { createWindowLimiter } from "./teams-activity";
import { bodyText, ownOrigin, sameSite as sameSiteHeader } from "./request-guards";
import { editingOf, EDITING_UNREADABLE, editingOff } from "./tasks-editing";
import { editBodySchema, MAX_EDIT_BODY_BYTES } from "./tasks-edit-schema";
import { MAX_PORTAL_BODY_BYTES, portalBodySchema, type PortalWrite } from "./tasks-portal-schema";
import { DISCOVERY_ERROR, type PortalState, type TasksSnapshotService } from "./tasks-snapshot";
import type { TasksEditing, TasksSnapshot } from "./tasks-types";

const NO_STORE = { "cache-control": "no-store" } as const;
const json = (body: unknown, status: number, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
const LANE = /^[A-Z]{1,8}$/;
const DASHBOARD = /^[a-z0-9-]{1,40}$/;
const ITEM = /^[1-9][0-9]{0,19}$/;
export const TASKS_LIMIT_MAX = 20;
export const TASKS_LIMIT_WINDOW_MS = 60_000;
/**
 * T-382: the Monday edits of one person in one company, per minute (its own bucket, so a polling page never uses up a person's edits and an edit never uses up the page's reads). A person tabbing through
 * cells makes a few edits a minute; 120 leaves room for a quick pass down a column and still bounds a runaway tab: each request is a handful of Monday calls and every one is counted against the
 * company's daily budget (spec 7.5). An archive of ten tasks is ONE request here (the editors send chunks of ten).
 */
export const EDIT_LIMIT_MAX = 120;
/** The function's time limit for the edit route (see the route file) and how much of it an archive request may use before it stops starting new actions (the rest answer "not saved", nothing proposed). */
export const EDIT_MAX_DURATION_S = 120;
export const EDIT_BUDGET_MS = 90_000;

type Db = Pick<LaneClient, "schema">;
type Rpc = { schema(n: string): { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> } };
export type TasksRouteDeps = {
  guards: () => Promise<Pick<Guards, "requireLane">>;
  service: Pick<TasksSnapshotService, "snapshot" | "updates" | "invalidateAnswers">;
  gate?: (client: Db, laneId: string) => Promise<LaneGate>;
  /** Test hook: the per-person limiter of the read routes (default: this process's own, in memory). */
  limiter?: { take(key: string): number };
  /**
   * T-382: the company's Monday editing facts (`mondayEditingFacts` of `@nichols/approvals/wire`), for the snapshot's `editing`. Absent: editing is off. Read per request, never cached with the snapshot.
   */
  facts?: (laneId: LaneId) => Promise<MondayEditingFacts>;
  /** T-382: the ONE user step of a Monday edit (`runMondayEdit`; only the edit route file passes it, lint and a scan test). Absent: the route answers 503. */
  runEdit?: (input: MondayEditInput) => Promise<MondayEditResult>;
  /** Test hook: the per-person limiter of the Monday edits (own counter). */
  editLimiter?: { take(key: string): number };
  /** Test hook: the server clock (ms). */
  now?: () => number;
  /** Test hook: the per-person limiter of the portal writes (own counter, same numbers, so a polling page never uses up a person's writes). */
  portalLimiter?: { take(key: string): number };
};
const SHARED_LIMITER = createWindowLimiter(TASKS_LIMIT_MAX, TASKS_LIMIT_WINDOW_MS);
const PORTAL_LIMITER = createWindowLimiter(TASKS_LIMIT_MAX, TASKS_LIMIT_WINDOW_MS);
const EDIT_LIMITER = createWindowLimiter(EDIT_LIMIT_MAX, TASKS_LIMIT_WINDOW_MS);
/** The `after` query value: an ISO instant (digits, T, Z, colon, dot, plus, minus only; at most 40 characters). */
const AFTER = /^[0-9TZ:.+-]{10,40}$/;
const AFTER_MAX_AGE_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The user's own (RLS) `core` rpc of a lane client, as the approvals module takes it. */
function coreRpcOf(client: Db): MondayEditInput["rpc"] {
  const core = (client as unknown as { schema(s: "core"): { rpc: unknown } }).schema("core");
  return (core.rpc as MondayEditInput["rpc"]).bind(core);
}
/** One action's result as the route passes it on: only the fixed codes (a status of the list, a UUID or null, a reason of the list), never anything else the approvals step returned. */
function cleanResult(r: unknown): { status: MondayEditResult["status"]; actionId: string | null; reason: string | null } {
  const x = typeof r === "object" && r !== null ? (r as Record<string, unknown>) : {};
  const status = (MONDAY_EDIT_STATUSES as readonly unknown[]).includes(x.status) ? (x.status as MondayEditResult["status"]) : "unknown";
  const actionId = typeof x.actionId === "string" && UUID.test(x.actionId) ? x.actionId : null;
  const reason = x.reason === null || x.reason === undefined ? null : isMondayEditReason(x.reason) ? x.reason : "refused";
  return { status, actionId, reason: status === "saved" ? null : (reason ?? (status === "unknown" ? "outcome_unknown" : "refused")) };
}

function sameSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site === null || site === "same-origin";
}

/** The query as a map when every parameter is one of `allowed` and appears once; else null. */
function query(request: Request, allowed: readonly string[]): URLSearchParams | null {
  const q = new URL(request.url).searchParams;
  for (const k of new Set(q.keys())) if (!allowed.includes(k) || q.getAll(k).length !== 1) return null;
  return q;
}

/** The portal tables of the dashboard, read under the PERSON's own RLS (never the service role). Throws on any failure (the snapshot shows a fixed line). */
export function portalReader(client: Db, laneId: string) {
  return async (args: { dashboardId: string; boardIds: string[]; itemBoardIds: string[] }): Promise<PortalState> => {
    const { data, error } = await (client as unknown as Rpc).schema("core").rpc("tasks_portal_state", { p_lane: laneId, p_dashboard: args.dashboardId, p_board_ids: args.boardIds, p_item_board_ids: args.itemBoardIds });
    if (error || typeof data !== "object" || data === null) throw new Error("portal state");
    const d = data as { ranks?: unknown; task_priorities?: unknown; completed?: unknown };
    const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
    const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(obj(v)).filter((e): e is [string, string] => typeof e[1] === "string"));
    return {
      ranks: d.ranks === null || d.ranks === undefined ? null : (Object.fromEntries(Object.entries(obj(d.ranks)).map(([k, v]) => [k, typeof v === "number" ? v : null])) as Record<string, number | null>),
      task_priorities: strings(d.task_priorities),
      completed: strings(d.completed),
    };
  };
}


/** The write as a call of one `core.tasks_*` function, and what it needs from the live dashboard (checked by the route before this is used). */
function portalCall(write: PortalWrite, laneId: string, liveBoardIds: readonly string[]): { fn: string; args: Record<string, unknown> } {
  switch (write.action) {
    case "set_ranks":
      return { fn: "tasks_save_ranks", args: { p_lane: laneId, p_dashboard: write.dashboard, p_board_ids: [...liveBoardIds], p_order: write.order } };
    case "set_task_priority":
      return { fn: "tasks_set_task_priority", args: { p_lane: laneId, p_board_id: write.boardId, p_item_id: write.itemId, p_priority: write.priority } };
    case "set_project_completed":
      return { fn: "tasks_set_completed", args: { p_lane: laneId, p_dashboard: write.dashboard, p_board_id: write.boardId, p_completed: write.completed } };
  }
}

export function createTasksRoutes(deps: TasksRouteDeps) {
  const gate = deps.gate ?? loadLaneGate;
  const limiter = deps.limiter ?? SHARED_LIMITER;
  const portalLimiter = deps.portalLimiter ?? PORTAL_LIMITER;
  const editLimiter = deps.editLimiter ?? EDIT_LIMITER;
  const clock = deps.now ?? Date.now;

  async function begin(request: Request, laneId: string, limit: { take(key: string): number } = limiter): Promise<{ client: Db; userId: string; session: VerifiedSession; laneId: LaneId; isOwner: boolean } | Response> {
    if (!sameSite(request)) return json({ error: "forbidden" }, 403);
    if (!LANE.test(laneId)) return json({ error: "not_found" }, 404);
    const g = await deps.guards();
    let ctx: Awaited<ReturnType<Guards["requireLane"]>>;
    try {
      ctx = await g.requireLane(laneId as LaneId); // session at AAL2 and membership
    } catch (e) {
      if (e instanceof AuthError && e.reason === "forbidden") return json({ error: "not_found" }, 404);
      throw e;
    }
    const wait = limit.take(`${laneId}:${ctx.session.userId}`);
    if (wait > 0) return json({ error: "rate_limited", seconds: wait }, 429, { "retry-after": String(wait) });
    if (!(await gate(ctx.client, laneId)).visible("projects")) return json({ error: "not_found" }, 404);
    const rpc = (ctx.client as unknown as Rpc).schema("core");
    const views = await rpc.rpc("allowed_lanes", { p_uid: ctx.session.userId, p_view: "projects" });
    if (views.error || !Array.isArray(views.data) || !views.data.includes(laneId)) return json({ error: "not_found" }, 404);
    const owner = await rpc.rpc("has_lane_role", { p_uid: ctx.session.userId, p_lane: laneId, p_roles: ["owner"] });
    return { client: ctx.client, userId: ctx.session.userId, session: ctx.session, laneId: laneId as LaneId, isOwner: !owner.error && owner.data === true };
  }

  /**
   * What this person may do to Monday here (T-382; spec 6.3, 9.5): never read for a person who is not an owner (the first gate), never guessed when the facts cannot be read (editing is then "switched off").
   * Only decides what the page draws; the database decides again at every save.
   */
  async function editingFor(ctx: { laneId: LaneId; isOwner: boolean; session: VerifiedSession }): Promise<TasksEditing> {
    if (!ctx.isOwner || !deps.facts) return editingOff(ctx.isOwner);
    try {
      return editingOf(await deps.facts(ctx.laneId), true, ctx.session.mfaVerifiedAt, clock());
    } catch {
      return EDITING_UNREADABLE;
    }
  }

  const guarded = async (run: () => Promise<Response>): Promise<Response> => {
    try {
      return await run();
    } catch (e) {
      const res = authErrorResponse(e);
      if (res) return res;
      console.error("[api/tasks] unavailable:", e instanceof Error ? e.name : typeof e); // the class only, never a message (it could carry Monday text)
      return json({ error: "unavailable" }, 503);
    }
  };

  return {
    snapshot: (request: Request, laneId: string): Promise<Response> =>
      guarded(async () => {
        const ctx = await begin(request, laneId);
        if (ctx instanceof Response) return ctx;
        const q = query(request, ["dashboard", "refresh", "after"]);
        if (!q) return json({ error: "bad_request" }, 400);
        const dashboard = q.get("dashboard");
        const refresh = q.get("refresh");
        const afterRaw = q.get("after");
        if ((dashboard !== null && !DASHBOARD.test(dashboard)) || (refresh !== null && refresh !== "1") || (afterRaw !== null && !AFTER.test(afterRaw))) return json({ error: "bad_request" }, 400);
        const editing = await editingFor(ctx);
        // `after` (T-382 C1): "an answer fetched no earlier than this instant". Honoured ONLY for a person who may edit this company AND has unlocked editing (a locked owner cannot have saved anything); clamped to now; ignored when older than 10 minutes or not a real instant. Never an error.
        let after: number | undefined;
        if (afterRaw !== null && editing.allowed && editing.unlocked) {
          const t = Date.parse(afterRaw);
          const nowMs = clock();
          if (Number.isFinite(t) && nowMs - Math.min(t, nowMs) <= AFTER_MAX_AGE_MS) after = Math.min(t, nowMs);
        }
        const out = await deps.service.snapshot({ laneId: ctx.laneId, dashboardId: dashboard, refresh: refresh === "1", isOwner: ctx.isOwner, editing, ...(after !== undefined ? { after } : {}), portal: portalReader(ctx.client, ctx.laneId) });
        return out.status === 200 ? json(out.body, 200) : json({ error: "not_found" }, 404);
      }),
    /**
     * POST /api/lanes/<lane>/tasks/portal (T-380): the three writes into the portal's OWN tables. Order: same site (403) -> JSON content type (415) -> the guards of the read routes (session at AAL2, membership,
     * rate limit of its own, `projects` module and view; 401 / 403 / 404 / 429) -> owner of THIS company (403, decided here from the database, never from the body) -> the body (413 / 400) -> the company's
     * snapshot service answers the live dashboard (not_enabled or an owners-only dashboard that is not there: 404; Monday not answering: 503) -> every id of the body is on that dashboard in the LIVE list
     * (and for a task priority: the item is on that board in the current snapshot and the board has no Priority column) -> one `core.tasks_*` call with the PERSON's own client (RLS and the function repeat
     * the owner, lane and AAL2 checks). No Monday call is made here beyond what the snapshot service does for its own cache. The portal state is not cached, so the next snapshot read already shows the write.
     */
    portal: (request: Request, laneId: string): Promise<Response> =>
      guarded(async () => {
        // Same site as the read routes (`Sec-Fetch-Site` absent or same-origin; a request without the header is accepted: only non-browser callers send none, and a browser always sends it), and when an
        // `Origin` header is present it must be this request's own origin (the check of the Messages composer, lib/request-guards.ts). A cross-site form cannot send the JSON type below without a preflight.
        const origin = request.headers.get("origin");
        if (!sameSiteHeader(request, "GET") || (origin !== null && origin !== ownOrigin(request))) return json({ error: "forbidden" }, 403);
        if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) return json({ error: "unsupported" }, 415);
        const ctx = await begin(request, laneId, portalLimiter);
        if (ctx instanceof Response) return ctx;
        if (!ctx.isOwner) return json({ error: "not_owner" }, 403);
        const text = await bodyText(request, MAX_PORTAL_BODY_BYTES);
        if (text === null) return json({ error: "too_large" }, 413);
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          return json({ error: "bad_request" }, 400);
        }
        const parsed = portalBodySchema.safeParse(raw);
        if (!parsed.success) return json({ error: "bad_request" }, 400);
        const write = parsed.data;
        if (write.action === "set_ranks" && (new Set(write.order).size !== write.order.length || new Set(write.known).size !== write.known.length)) return json({ error: "bad_request" }, 400);

        // The live list: the company's own snapshot service (cached; a cold cache is read through it, which keeps its daily budget and holds). Never the body's word.
        const out = await deps.service.snapshot({ laneId: ctx.laneId, dashboardId: write.dashboard, refresh: false, isOwner: true, portal: () => Promise.resolve({ ranks: null, task_priorities: {}, completed: {} }) });
        if (out.status !== 200) return json({ error: "not_found" }, 404);
        if (out.body.state !== "ok") return json({ error: out.body.state === "not_connected" || out.body.state === "reconnect_required" ? out.body.state : "unavailable" }, 503);
        const snap: TasksSnapshot = out.body;
        const live = snap.dashboards.find((d) => d.id === write.dashboard);
        if (!live) return json({ error: "not_found" }, 404);
        const liveIds = live.sections.flatMap((s) => s.companies.flatMap((c) => c.boards.map((b) => b.id)));
        const onDashboard = new Set(liveIds);
        if (write.action === "set_ranks") {
          if (!write.order.every((b) => onDashboard.has(b))) return json({ error: "not_found" }, 404);
        } else {
          if (!onDashboard.has(write.boardId)) return json({ error: "not_found" }, 404);
          if (write.action === "set_task_priority") {
            const board = snap.boards.find((b) => b.id === write.boardId);
            if (!board || !board.items.some((i) => i.id === write.itemId)) return json({ error: "not_found" }, 404);
            if (board.roles.priority !== null) return json({ error: "bad_request" }, 400); // a board with a Priority column keeps its priority in Monday
          }
        }

        // The database nulls the rank of every board of the dashboard that is not in the order sent. A board the owner's page did not hold (Monday did not return it, or a failed discovery left it out) is not in
        // the editor's ranking, so a save would silently wipe its saved rank. The body therefore says which boards the page held (`known`; this route's own snapshot may be newer than what the owner saw, so it
        // is not used for this). The saved ranking is read with the person's own client: the save is refused (503 unavailable, "try again in a minute") when a board with a saved rank is in neither `order`
        // nor `known`, or when this snapshot's own board check failed, or when the portal state cannot be read. Only boards on the live list are covered: rank rows of boards hidden in settings, no longer
        // discovered or moved to another dashboard are dropped by the database's documented behaviour. (Completing a project is safe without this: the database closes the gap from the STORED ranks.)
        if (write.action === "set_ranks") {
          const saved = await (ctx.client as unknown as Rpc).schema("core").rpc("tasks_portal_state", { p_lane: ctx.laneId, p_dashboard: write.dashboard, p_board_ids: liveIds, p_item_board_ids: [] });
          const d = saved.data as { ranks?: unknown } | null;
          if (saved.error || typeof d !== "object" || d === null) return json({ error: "unavailable" }, 503);
          const have = new Set(write.known); // the boards the page held when the order was made (not this route's newer snapshot): only those are the owner's to leave out
          const ranked = d.ranks !== null && typeof d.ranks === "object" ? Object.entries(d.ranks as Record<string, unknown>).filter(([, r]) => typeof r === "number") : [];
          const wiped = ranked.some(([id]) => !write.order.includes(id) && !have.has(id));
          if (wiped || snap.errors.includes(DISCOVERY_ERROR)) return json({ error: "unavailable" }, 503);
        }

        const call = portalCall(write, ctx.laneId, liveIds);
        const res = await (ctx.client as unknown as Rpc).schema("core").rpc(call.fn, call.args);
        if (res.error) {
          console.error("[api/tasks] portal write refused:", write.action); // the action word only (no id, no message)
          return json({ error: "not_saved" }, 502);
        }
        return json({ ok: true }, 200);
      }),
    /**
     * POST /api/lanes/<lane>/tasks/edit (T-382): a Monday edit, "the person's click is the approval". Order, each refusal a fixed JSON answer: same site + JSON content type + `Origin` equal to this request's own
     * origin when present (403 / 415) -> lane id shape (404) -> session at AAL2 and membership (401 / 403 / 404) -> 120 edits a minute per person and company, a bucket of its own (429) -> module `projects` visible
     * and the `projects` view (404) -> the body (413 / 400): ONE intent, or up to 10 archive intents of one board -> `runEdit` (`runMondayEdit`) once per action, one after the other, with the company from the URL
     * and the person's `userId`, `email` and `rpc` from THIS session (never the body: a key the schema does not list is a refusal). Every gate of spec 9.5 (owner, live, policy, drafts, connection, the step-up
     * window, the board guard, the column) is enforced by `runMondayEdit`, the database and the writer, not here. This route makes no Monday call and writes nothing itself. Each answer carries only the fixed status
     * and reason codes and the action's id. Nothing from the body (names, values, comment text) reaches a log or an error.
     */
    edit: (request: Request, laneId: string): Promise<Response> =>
      guarded(async () => {
        // A POST must carry an `Origin` equal to this request's own origin (like the Teams send route): a missing one is refused.
        if (!sameSiteHeader(request, "POST")) return json({ error: "forbidden" }, 403);
        if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) return json({ error: "unsupported" }, 415);
        const run = deps.runEdit;
        if (!run) return json({ error: "unavailable" }, 503);
        const ctx = await begin(request, laneId, editLimiter);
        if (ctx instanceof Response) return ctx;
        const text = await bodyText(request, MAX_EDIT_BODY_BYTES);
        if (text === null) return json({ error: "too_large" }, 413);
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          return json({ error: "bad_request" }, 400);
        }
        const parsed = editBodySchema.safeParse(raw);
        if (!parsed.success) return json({ error: "bad_request" }, 400);
        const email = ctx.session.email;
        if (typeof email !== "string" || email === "") return json({ error: "unavailable" }, 503);
        // The limiter counts ACTIONS: `begin` took one token for the request, one more per further intent. A batch that does not fit is refused whole, before any work.
        for (let i = 1; i < parsed.data.intents.length; i += 1) {
          const wait = editLimiter.take(`${laneId}:${ctx.session.userId}`);
          if (wait > 0) return json({ error: "rate_limited", seconds: wait }, 429, { "retry-after": String(wait) });
        }
        // A locked session (the step-up window is over) is answered for every action with NO Monday read and nothing proposed; the database decides again at approve.
        if (deps.facts) {
          let locked = false;
          try {
            // `isOwner` of THIS person: a non-owner is `not_owner` here, never a hint about the company's gates (the database refuses them at the proposal).
            const e = editingOf(await deps.facts(ctx.laneId), ctx.isOwner, ctx.session.mfaVerifiedAt, clock());
            locked = e.allowed && !e.unlocked;
          } catch {
            // The facts cannot be read: nothing is proposed and Monday is not asked (no read, no write); every action is "not saved, unavailable".
            return json({ results: parsed.data.intents.map(() => ({ status: "not_saved", actionId: null, reason: "unavailable" })), at: new Date(clock()).toISOString() }, 200);
          }
          if (locked) return json({ results: parsed.data.intents.map(() => ({ status: "not_saved", actionId: null, reason: "step_up_required" })), at: new Date(clock()).toISOString() }, 200);
        }
        const rpc = coreRpcOf(ctx.client);
        const started = clock();
        const results: ReturnType<typeof cleanResult>[] = [];
        for (const intent of parsed.data.intents) {
          // An archive of many tasks stops starting new actions near the function's limit: the rest were never proposed, so "not saved" is true for them.
          if (results.length > 0 && clock() - started > EDIT_BUDGET_MS) {
            results.push({ status: "not_saved", actionId: null, reason: "unavailable" });
            continue;
          }
          try {
            results.push(cleanResult(await run({ laneId: ctx.laneId, userId: ctx.userId, email, rpc, intent })));
          } catch (e) {
            // The step may have reached Monday before it threw: an UNKNOWN outcome (the person checks the board), never a retry. The class only, never a message (it could carry a name or a comment).
            console.error("[api/tasks] edit ended unknown:", e instanceof Error ? e.name : typeof e);
            results.push({ status: "unknown", actionId: null, reason: "outcome_unknown" });
          }
        }
        // The company's cached answers are dropped after any action that changed, or may have changed, Monday (spec 7.2): the next read goes to Monday.
        if (results.some((r) => r.status === "saved" || r.status === "unknown")) deps.service.invalidateAnswers(ctx.laneId);
        return json({ results, at: new Date(clock()).toISOString() }, 200);
      }),
    updates: (request: Request, laneId: string): Promise<Response> =>
      guarded(async () => {
        const ctx = await begin(request, laneId);
        if (ctx instanceof Response) return ctx;
        const q = query(request, ["item"]);
        const item = q?.get("item") ?? null;
        if (!q || item === null || !ITEM.test(item)) return json({ error: "bad_request" }, 400);
        const out = await deps.service.updates({ laneId: ctx.laneId, itemId: item, isOwner: ctx.isOwner });
        return out.status === 200 ? json(out.body, 200) : json({ error: "not_found" }, 404);
      }),
  };
}
