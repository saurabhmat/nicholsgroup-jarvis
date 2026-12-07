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
import type { PortalState, TasksSnapshotService } from "./tasks-snapshot";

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
  /** Test hook: the per-person limiter (default: this process's own, in memory). */
  limiter?: { take(key: string): number };
};
const SHARED_LIMITER = createWindowLimiter(TASKS_LIMIT_MAX, TASKS_LIMIT_WINDOW_MS);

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

export function createTasksRoutes(deps: TasksRouteDeps) {
  const gate = deps.gate ?? loadLaneGate;
  const limiter = deps.limiter ?? SHARED_LIMITER;

  async function begin(request: Request, laneId: string): Promise<{ client: Db; userId: string; laneId: LaneId; isOwner: boolean } | Response> {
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
    const wait = limiter.take(`${laneId}:${ctx.session.userId}`);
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
