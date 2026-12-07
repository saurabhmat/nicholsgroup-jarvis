// The two read routes of the Tasks page (T-378; docs/specs/tasks-monday.md 10):
//   GET /api/lanes/<lane>/tasks/snapshot?dashboard=<id>[&refresh=1]   the boards of one dashboard of the company, read live from Monday (cached in memory, lib/tasks-snapshot.ts)
//   GET /api/lanes/<lane>/tasks/updates?item=<id>                      the newest comments of one item, as plain text
// Order, each refusal a fixed JSON answer (none says why a company or a board is unknown):
//   same site (Sec-Fetch-Site) 403 -> lane id shape 404 -> session at AAL2 and membership (401 / 403 / 404) -> 20 requests a minute per person (429) -> the `projects` module is shown for the company (404)
//   -> the person holds the `projects` view of the company (404) -> the query is exactly the parameters this route takes (400) -> `monday.enabled`, a dashboard the person may see (owners-only
//   dashboards: owners; else 404), an item on a visible board (404) -> the snapshot service. `{ state: "not_connected" }` is a normal answer (200).
// The company comes from the URL and is checked against the signed-in person's membership; no answer names a board or a person that the settings do not list for this company.
// `cache-control: no-store` on every answer. Monday's own error text never reaches an answer, a log line or an audit row (only a fixed word or the class of an error).
import { AuthError, authErrorResponse, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { loadLaneGate, type LaneGate } from "./lane-modules";
import { createWindowLimiter } from "./teams-activity";
import { bodyText, ownOrigin, sameSite as sameSiteHeader } from "./request-guards";
import { MAX_PORTAL_BODY_BYTES, portalBodySchema, type PortalWrite } from "./tasks-portal-schema";
import { DISCOVERY_ERROR, type PortalState, type TasksSnapshotService } from "./tasks-snapshot";
import type { TasksSnapshot } from "./tasks-types";

const NO_STORE = { "cache-control": "no-store" } as const;
const json = (body: unknown, status: number, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
const LANE = /^[A-Z]{1,8}$/;
const DASHBOARD = /^[a-z0-9-]{1,40}$/;
const ITEM = /^[1-9][0-9]{0,19}$/;
export const TASKS_LIMIT_MAX = 20;
export const TASKS_LIMIT_WINDOW_MS = 60_000;

type Db = Pick<LaneClient, "schema">;
type Rpc = { schema(n: string): { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> } };
export type TasksRouteDeps = {
  guards: () => Promise<Pick<Guards, "requireLane">>;
  service: Pick<TasksSnapshotService, "snapshot" | "updates">;
  gate?: (client: Db, laneId: string) => Promise<LaneGate>;
  /** Test hook: the per-person limiter of the read routes (default: this process's own, in memory). */
  limiter?: { take(key: string): number };
  /** Test hook: the per-person limiter of the portal writes (own counter, same numbers, so a polling page never uses up a person's writes). */
  portalLimiter?: { take(key: string): number };
};
const SHARED_LIMITER = createWindowLimiter(TASKS_LIMIT_MAX, TASKS_LIMIT_WINDOW_MS);
const PORTAL_LIMITER = createWindowLimiter(TASKS_LIMIT_MAX, TASKS_LIMIT_WINDOW_MS);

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

  async function begin(request: Request, laneId: string, limit: { take(key: string): number } = limiter): Promise<{ client: Db; userId: string; laneId: LaneId; isOwner: boolean } | Response> {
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
    return { client: ctx.client, userId: ctx.session.userId, laneId: laneId as LaneId, isOwner: !owner.error && owner.data === true };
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
        const q = query(request, ["dashboard", "refresh"]);
        if (!q) return json({ error: "bad_request" }, 400);
        const dashboard = q.get("dashboard");
        const refresh = q.get("refresh");
        if ((dashboard !== null && !DASHBOARD.test(dashboard)) || (refresh !== null && refresh !== "1")) return json({ error: "bad_request" }, 400);
        const out = await deps.service.snapshot({ laneId: ctx.laneId, dashboardId: dashboard, refresh: refresh === "1", isOwner: ctx.isOwner, portal: portalReader(ctx.client, ctx.laneId) });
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
