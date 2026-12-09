// POST and GET /api/lanes/<lane>/texts/link (T-394; docs/specs/signal.md 9.3): a person links, polls, cancels and ends their OWN Signal connection in the company.
//   POST {action: "start"}                          a pending connection owned by the person, then the bridge's link address: `{state:"started", connection_id, attempt_id, link_uri, expires_at}`
//   POST {action: "cancel" | "disconnect", connection_id}
//   GET  ?connection=<uuid>&attempt=<uuid>          one poll (the page asks every 2 seconds for at most 3 minutes): `{state: waiting | linked | expired | failed, number_hint?}`
// Order, each refusal a fixed code and none an oracle about another company or person: same site (+ Origin for POST) (403) -> lane id shape (404) -> session at AAL2 in the lane (401/403/404) -> the
// company's Signal settings (503 unreadable, 409 not set up) -> start and poll: the company's `link_roles` (403) -> start: a fresh authenticator step-up within the company's window, read on the server
// (403 step_up_required) -> the connector, which checks the connection is THIS company's and THIS person's (404 otherwise: the same answer as an unknown id).
// The link address is in the answer of `start` and in no other answer, log line, audit row or error; the page draws it as a QR picture in the browser. Poll answers carry the last two digits of the
// number at most; the account id never leaves the server. `cache-control: no-store` everywhere.
import { AuthError, authErrorResponse, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import { isConnectorError } from "@nichols/connectors";
import { stepUpWindowOf } from "./monday-connection";
import { bodyText, sameSite } from "./request-guards";
import { createWindowLimiter } from "./teams-activity";
import type { SignalLinkCode } from "./signal-action-text";

const NO_STORE = { "cache-control": "no-store, private", pragma: "no-cache" } as const;
const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE });
const refuse = (code: SignalLinkCode, status: number) => json({ error: code }, status);
const LANE = /^[A-Z]{1,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type SignalLinkDeps = {
  guards: () => Promise<Pick<Guards, "requireLane" | "requireRole" | "requireStepUp">>;
  /** The company's Signal settings: null when there is no `signal` section. Throws when unreadable (fail closed). */
  settings: (laneId: LaneId) => Promise<{ enabled: boolean; linkRoles: readonly ("owner" | "admin_technical" | "viewer")[] } | null>;
  start: (laneId: LaneId, userId: string) => Promise<{ connectionId: string; attemptId: string; linkUri: string; expiresAt: string }>;
  poll: (laneId: LaneId, userId: string, connectionId: string, attemptId: string) => Promise<{ state: "waiting" | "linked" | "expired" | "failed"; numberHint?: string }>;
  cancel: (laneId: LaneId, userId: string, connectionId: string) => Promise<void>;
  disconnect: (laneId: LaneId, userId: string, connectionId: string) => Promise<void>;
  /** Called after a link finished or a disconnect (the Settings view is read again by the page). Optional. */
  now?: () => number;
};

/** A ConnectorError as one of our fixed codes, by kind and by the connector's own fixed message (never its words). */
function codeOf(e: unknown): { code: SignalLinkCode; status: number } {
  if (!isConnectorError(e)) return { code: "unavailable", status: 503 };
  const { kind, message } = e.info;
  if (kind === "not_found" || kind === "lane_mismatch") return { code: "not_found", status: 404 };
  if (kind === "forbidden") {
    if (message.includes("as many Signal accounts")) return { code: "limit", status: 409 };
    if (message.includes("already connected to another company")) return { code: "account_in_use", status: 409 };
    return { code: "forbidden", status: 403 };
  }
  if (kind === "connection_unavailable") return message.includes("secrets are not created") ? { code: "no_secrets", status: 409 } : { code: "not_set_up", status: 409 };
  if (kind === "reconnect_required") return { code: "not_found", status: 404 };
  if (kind === "transient" || kind === "timeout" || kind === "rate_limited") return { code: "bridge_unreachable", status: 503 };
  return { code: "unavailable", status: 503 };
}

export function createSignalLinkRoutes(deps: SignalLinkDeps) {
  const startLimiter = createWindowLimiter(5, 60_000, deps.now);
  const pollLimiter = createWindowLimiter(60, 60_000, deps.now);

  /** The common front: lane shape, session and lane, settings. Returns the context or a Response. */
  async function begin(laneId: string, opts: { roles: boolean; enabled: boolean }) {
    if (typeof laneId !== "string" || !LANE.test(laneId)) return json({ error: "not_found" }, 404);
    const g = await deps.guards();
    let ctx: Awaited<ReturnType<typeof g.requireLane>>;
    try {
      ctx = await g.requireLane(laneId as LaneId); // session at AAL2 and membership of THIS company
    } catch (e) {
      if (e instanceof AuthError && e.reason === "forbidden") return json({ error: "not_found" }, 404);
      throw e;
    }
    const settings = await deps.settings(laneId as LaneId);
    if (settings === null || (opts.enabled && !settings.enabled)) return refuse("not_set_up", 409); // a paused company can still be left (disconnect, cancel)
    if (opts.roles) {
      try {
        await g.requireRole(laneId as LaneId, [...settings.linkRoles]); // the company's link roles
      } catch (e) {
        if (e instanceof AuthError && e.reason === "forbidden") return refuse("forbidden", 403);
        throw e;
      }
    }
    return { g, ctx, lane: laneId as LaneId };
  }
  const fail = (e: unknown): Response => {
    const res = authErrorResponse(e);
    if (res) return res;
    const { code, status } = codeOf(e);
    console.error("[api/signal-link] failed:", e instanceof Error ? e.name : typeof e, code); // the class and our own code only, never a message
    return refuse(code, status);
  };

  return {
    async POST(request: Request, laneId: string): Promise<Response> {
      if (!sameSite(request, "POST")) return refuse("forbidden", 403);
      try {
        const text = await bodyText(request, 1024);
        let body: { action?: unknown; connection_id?: unknown } = {};
        try {
          body = text === null || text === "" ? {} : (JSON.parse(text) as typeof body);
        } catch {
          return refuse("invalid", 400);
        }
        const action = body.action;
        if (action !== "start" && action !== "cancel" && action !== "disconnect") return refuse("invalid", 400);
        const front = await begin(laneId, { roles: action === "start", enabled: action === "start" });
        if (front instanceof Response) return front;
        const { g, ctx, lane } = front;
        const userId = ctx.session.userId;
        if (action === "start") {
          try {
            await g.requireStepUp(await stepUpWindowOf(ctx.client, laneId));
          } catch (e) {
            if (e instanceof AuthError && (e.reason === "step_up_required" || e.reason === "forbidden")) return refuse("step_up_required", 403);
            throw e;
          }
          if (startLimiter.take(`${laneId}:${userId}`) > 0) return refuse("too_soon", 429);
          const started = await deps.start(lane, userId);
          return json({ state: "started", connection_id: started.connectionId, attempt_id: started.attemptId, link_uri: started.linkUri, expires_at: started.expiresAt }, 200);
        }
        if (typeof body.connection_id !== "string" || !UUID.test(body.connection_id)) return refuse("not_found", 404);
        if (action === "cancel") {
          await deps.cancel(lane, userId, body.connection_id);
          return json({ state: "cancelled" }, 200);
        }
        await deps.disconnect(lane, userId, body.connection_id);
        return json({ state: "disconnected" }, 200);
      } catch (e) {
        return fail(e);
      }
    },

    async GET(request: Request, laneId: string): Promise<Response> {
      if (!sameSite(request, "GET")) return refuse("forbidden", 403);
      try {
        const url = new URL(request.url);
        const connection = url.searchParams.get("connection") ?? "";
        const attempt = url.searchParams.get("attempt") ?? "";
        const front = await begin(laneId, { roles: true, enabled: true });
        if (front instanceof Response) return front;
        if (!UUID.test(connection) || !UUID.test(attempt)) return refuse("not_found", 404);
        if (pollLimiter.take(`${laneId}:${front.ctx.session.userId}`) > 0) return refuse("too_soon", 429);
        const r = await deps.poll(front.lane, front.ctx.session.userId, connection, attempt);
        return json({ state: r.state, ...(r.numberHint ? { number_hint: r.numberHint } : {}) }, 200);
      } catch (e) {
        return fail(e);
      }
    },
  };
}
