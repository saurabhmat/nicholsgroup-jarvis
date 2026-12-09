// The two small routes behind the Signal Messages page (T-396; docs/specs/signal.md 9.1), each for the SIGNED-IN person's OWN Signal rows in the company:
//   GET  /api/lanes/<lane>/texts/updates?since=<stamp>&conv=<id>   has anything changed since the page was drawn? `{changed, cursor}` and NOTHING else: no name, no text, no id of a message. DATABASE ONLY: the bridge
//        is never called (a test pins that this file imports no connector). 12 a minute per person.
//   POST /api/lanes/<lane>/texts/read   {conversation, readThrough}   opening a conversation moves the portal's own read marker forward (`core.signal_mark_read`; Signal's own read state is never touched).
// Order, each refusal a fixed code and none an oracle about another company or person: same site (+ Origin for POST) (403) -> lane id shape (404) -> session at AAL2 and membership of THIS company (401/403/404)
// -> the person's allowance (429) -> the database, under the person's own session (row security: the owner of the connection, nobody else; an unknown, another person's and another company's conversation
// all give the same 404). `cache-control: no-store` everywhere: the cursor changes with the content of the person's conversations.
import { AuthError, authErrorResponse, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { bodyText, sameSite } from "./request-guards";
import { createWindowLimiter } from "./teams-activity";
import { isConversationId, readConversations, readMessages, stampOf } from "./signal-texts";
import { SIGNAL_PAGE_SIZE, SIGNAL_UPDATES_LIMIT, SIGNAL_UPDATES_WINDOW_MS } from "./signal-texts-text";

const NO_STORE = { "cache-control": "no-store, private" } as const;
const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE });
const LANE = /^[A-Z]{1,8}$/;
type Db = Pick<LaneClient, "schema">;
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;

export type SignalTextsRouteDeps = {
  guards: () => Promise<Pick<Guards, "requireLane">>;
  now?: () => number;
};

export function createSignalTextsRoutes(deps: SignalTextsRouteDeps) {
  const updatesLimiter = createWindowLimiter(SIGNAL_UPDATES_LIMIT, SIGNAL_UPDATES_WINDOW_MS, deps.now);
  const readLimiter = createWindowLimiter(60, 60_000, deps.now);

  async function front(laneId: string) {
    if (typeof laneId !== "string" || !LANE.test(laneId)) return json({ error: "not_found" }, 404);
    const g = await deps.guards();
    try {
      return await g.requireLane(laneId as LaneId); // session at AAL2 and membership of THIS company
    } catch (e) {
      if (e instanceof AuthError && e.reason === "forbidden") return json({ error: "not_found" }, 404);
      throw e;
    }
  }
  const fail = (e: unknown): Response => {
    const res = authErrorResponse(e);
    if (res) return res;
    console.error("[api/signal-texts] failed:", e instanceof Error ? e.name : typeof e); // the class only, never a message
    return json({ error: "unavailable" }, 503);
  };

  return {
    async updates(request: Request, laneId: string): Promise<Response> {
      if (!sameSite(request, "GET")) return json({ error: "forbidden" }, 403);
      try {
        const ctx = await front(laneId);
        if (ctx instanceof Response) return ctx;
        if (updatesLimiter.take(`${laneId}:${ctx.session.userId}`) > 0) return json({ error: "too_soon" }, 429);
        const url = new URL(request.url);
        const since = url.searchParams.get("since") ?? "";
        const convParam = url.searchParams.get("conv");
        const conv = convParam !== null && isConversationId(convParam) ? convParam : null;
        const client = ctx.client as Db;
        const nowMs = (deps.now ?? Date.now)();
        const [list, open] = await Promise.all([readConversations(client, laneId, nowMs), conv === null ? Promise.resolve(null) : readMessages(client, laneId, conv, SIGNAL_PAGE_SIZE)]);
        // the page computes its cursor from the same two reads: a conversation that is not the person's own gives no messages, so it counts as none
        const cursor = stampOf(list, list.some((c) => c.id === conv) && open !== null ? open.messages : []);
        return json({ changed: since !== cursor, cursor }, 200);
      } catch (e) {
        return fail(e);
      }
    },

    async read(request: Request, laneId: string): Promise<Response> {
      if (!sameSite(request, "POST")) return json({ error: "forbidden" }, 403);
      try {
        const text = await bodyText(request, 512);
        let body: { conversation?: unknown; readThrough?: unknown } = {};
        try {
          body = text === null || text === "" ? {} : (JSON.parse(text) as typeof body);
        } catch {
          return json({ error: "invalid" }, 400);
        }
        if (!isConversationId(body.conversation) || typeof body.readThrough !== "string" || Number.isNaN(Date.parse(body.readThrough))) return json({ error: "invalid" }, 400);
        const ctx = await front(laneId);
        if (ctx instanceof Response) return ctx;
        if (readLimiter.take(`${laneId}:${ctx.session.userId}`) > 0) return json({ error: "too_soon" }, 429);
        const core = (ctx.client as Db).schema("core");
        const { error } = await (core.rpc.bind(core) as unknown as Rpc)("signal_mark_read", { p_lane: laneId, p_conversation: body.conversation, p_read_through: new Date(Date.parse(body.readThrough)).toISOString() });
        if (error) {
          if (error.code === "P0002") return json({ error: "not_found" }, 404); // not the person's own conversation: the same answer as an unknown one
          if (error.code === "22023") return json({ error: "invalid" }, 400);
          return json({ error: "unavailable" }, 503);
        }
        return json({ ok: true }, 200);
      } catch (e) {
        return fail(e);
      }
    },
  };
}
