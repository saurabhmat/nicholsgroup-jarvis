// POST /api/lanes/<lane>/texts/bridge (T-394; docs/specs/signal.md 4.3, 9.3): the Signal bridge card's actions, for owner and admin_technical of the company.
//   {action: "create" | "replace" | "remove" | "check"}
// Order, each refusal a fixed code and none an oracle about another company: same site + Origin (403) -> lane id shape (404) -> session at AAL2 in the lane (401/403/404) -> owner or admin_technical
// (403) -> body, at most 1 KB (400) -> the company's Signal settings (503 unreadable, 409 not set up) -> for create, replace and remove a fresh authenticator step-up within the company's window, read on
// the server (403 step_up_required) -> the action.
//   create / replace  the portal makes the pair, stores it in the Vault (the database checks the role again) and answers `{state, to, from}`: the two values appear in THIS answer and nowhere else, and
//                     the answer is `cache-control: no-store`. Create refuses when secrets exist, replace when none exist.
//   remove            deletes both pairs.
//   check             asks the bridge for its health (at most one a few seconds per company) and records the reading.
// A secret is never logged, put in an error, kept in a variable that outlives the call, or returned by any other answer: a later read says only whether secrets exist and when they were created.
import { AuthError, authErrorResponse, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import { isConnectorError } from "@nichols/connectors";
import type { LaneClient } from "@nichols/core/lane-router";
import { stepUpWindowOf } from "./monday-connection";
import { bodyText, sameSite } from "./request-guards";
import { createWindowLimiter } from "./teams-activity";
import type { SignalBridgeCode } from "./signal-action-text";

export const SIGNAL_BRIDGE_ROLES = ["owner", "admin_technical"] as const;
const NO_STORE = { "cache-control": "no-store, private", pragma: "no-cache" } as const;
const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE });
const refuse = (code: SignalBridgeCode, status: number) => json({ error: code }, status);
const LANE = /^[A-Z]{1,8}$/;

export type BridgeCheck = { reachable: boolean; checkedAt: string; programVersion: string | null; programAgeDays: number | null; programState: "ok" | "warn" | "too_old" | null; programCheckOk: boolean | null; instanceOk: boolean | null; queuePending: number | null; droppedTotal: number | null; errorCode: string | null };

export type SignalBridgeDeps = {
  guards: () => Promise<Pick<Guards, "requireLane" | "requireRole" | "requireStepUp">>;
  /** The company's Signal settings: null when there is no `signal` section. Throws when unreadable (fail closed). */
  settings: (laneId: LaneId) => Promise<{ enabled: boolean; bridgeId: string } | null>;
  status: (client: Pick<LaneClient, "schema">, laneId: LaneId) => Promise<{ hasSecrets: boolean }>;
  create: (client: Pick<LaneClient, "schema">, laneId: LaneId, bridgeId: string) => Promise<{ to: string; from: string }>;
  remove: (client: Pick<LaneClient, "schema">, laneId: LaneId) => Promise<number>;
  check: (laneId: LaneId) => Promise<BridgeCheck>;
  /** Remembers the last reading for the card (in memory). */
  remember?: (laneId: LaneId, reading: BridgeCheck) => void;
  forget?: (laneId: LaneId) => void;
  now?: () => number;
};

export function createSignalBridgeRoute(deps: SignalBridgeDeps) {
  const limiter = createWindowLimiter(1, 5_000, deps.now);
  return async function POST(request: Request, laneId: string): Promise<Response> {
    if (!sameSite(request, "POST")) return refuse("forbidden", 403);
    if (typeof laneId !== "string" || !LANE.test(laneId)) return json({ error: "not_found" }, 404);
    try {
      const g = await deps.guards();
      let ctx: Awaited<ReturnType<typeof g.requireRole>>;
      try {
        await g.requireLane(laneId as LaneId);
        ctx = await g.requireRole(laneId as LaneId, [...SIGNAL_BRIDGE_ROLES]); // AAL2 and the role: owner or admin_technical of THIS company
      } catch (e) {
        if (e instanceof AuthError && e.reason === "forbidden") return json({ error: "forbidden" }, 403);
        throw e;
      }
      const text = await bodyText(request, 1024);
      let action: unknown;
      try {
        action = text === null || text === "" ? undefined : (JSON.parse(text) as { action?: unknown }).action;
      } catch {
        action = undefined;
      }
      if (action !== "create" && action !== "replace" && action !== "remove" && action !== "check") return refuse("invalid", 400);
      const settings = await deps.settings(laneId as LaneId);
      if (settings === null || (!settings.enabled && action !== "remove")) return refuse("not_set_up", 409);
      if (action !== "check") {
        try {
          await g.requireStepUp(await stepUpWindowOf(ctx.client, laneId));
        } catch (e) {
          if (e instanceof AuthError && (e.reason === "step_up_required" || e.reason === "forbidden")) return refuse("step_up_required", 403);
          throw e;
        }
      }
      const lane = laneId as LaneId;
      if (action === "check") {
        if (limiter.take(`${laneId}:check`) > 0) return refuse("too_soon", 429);
        const reading = await deps.check(lane);
        deps.remember?.(lane, reading);
        return json({ state: "checked", reading }, 200);
      }
      if (action === "remove") {
        await deps.remove(ctx.client, lane);
        deps.forget?.(lane);
        return json({ state: "removed" }, 200);
      }
      const { hasSecrets } = await deps.status(ctx.client, lane);
      if (action === "create" && hasSecrets) return refuse("secrets_exist", 409);
      if (action === "replace" && !hasSecrets) return refuse("no_secrets", 409);
      const values = await deps.create(ctx.client, lane, settings.bridgeId);
      deps.forget?.(lane);
      // the one answer that holds the two values
      return json({ state: action === "create" ? "created" : "replaced", to: values.to, from: values.from }, 200);
    } catch (e) {
      const res = authErrorResponse(e);
      if (res) return res;
      if (isConnectorError(e) && e.info.kind === "forbidden") return refuse("forbidden", 403);
      console.error("[api/signal-bridge] failed:", e instanceof Error ? e.name : typeof e); // the class only, never a message
      return refuse("unavailable", 503);
    }
  };
}
