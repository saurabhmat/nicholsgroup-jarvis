// Settings -> Connections, "Monday.com" row (T-378; docs/specs/tasks-monday.md 6.4): who sees it, what it shows, and the three actions behind it.
// Shown only to owner or admin_technical at AAL2, for a company whose `lane_config.monday` section is enabled and that shows the `projects` module. The row shows the state, the Monday user's name and the account
// slug (read with `me`, kept in memory for ten minutes), the times, and never the token, an id of the account or a message of Monday.
// Actions (a thin "use server" file calls them): connect or replace the token (a fresh authenticator step-up within the company's `approvals.step_up_max_age_s`, the value checked with `me`, stored in the Vault
// only after the check passed), Check now (`me` again), local Disconnect. Each answers a fixed sentence. The token is a function argument that is handed to the connector and nowhere else: it is never
// returned, logged, put in an error or kept in a variable that outlives the call.
import { AuthError, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import { isConnectorError } from "@nichols/connectors";
import type { LaneClient } from "@nichols/core/lane-router";
import { MONDAY_ALREADY_CONNECTED_MESSAGE, MONDAY_NOT_SET_UP_MESSAGE, MONDAY_OTHER_USER_MESSAGE } from "@nichols/connectors/monday-settings";
import { loadLaneGate, type LaneGate } from "./lane-modules";

export const MONDAY_ROLES = ["owner", "admin_technical"] as const;
export type MondayRowState = "not_connected" | "connected" | "reconnect_required" | "degraded";
export type MondaySectionView = {
  /** The company's own `monday.enabled` is on. The row is drawn only then. */
  state: MondayRowState;
  connectionId: string | null;
  userName: string | null;
  accountSlug: string | null;
  lastCheckAt: string | null;
  /** The authenticator step-up is fresh now: the form may be shown. Otherwise the row links to /mfa?reauth=1. */
  stepUpFresh: boolean;
  unavailable?: true;
};
type Db = Pick<LaneClient, "schema">;

export type WhoAmI = { userName: string; accountSlug: string | null };
export type MondaySectionDeps = {
  guards: Pick<Guards, "requireRole" | "requireStepUp">;
  gate?: (client: Db, laneId: string) => Promise<LaneGate>;
  /** The company's Monday settings: null when there is no `monday` section. */
  settings: (laneId: LaneId) => Promise<{ enabled: boolean } | null>;
  /** The Monday user for a connection (one counted `me`); throws when it cannot be read. */
  whoAmI: (laneId: LaneId, connectionId: string) => Promise<WhoAmI>;
  now?: () => number;
};

const WHO_TTL_MS = 10 * 60_000;
const FAILED_WHO_TTL_MS = 60_000;
const who = new Map<string, { at: number; value: WhoAmI; failed?: true }>();
export function forgetMondayWho(laneId: string): void {
  for (const k of [...who.keys()]) if (k.startsWith(`${laneId}:`)) who.delete(k);
}
const iso = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** The step-up window of the company: `approvals.step_up_max_age_s` (30 - 900, default 300), read on the server, never from a request. */
export async function stepUpWindowOf(client: Db, laneId: string): Promise<number> {
  try {
    const { data } = await client.schema("core").from("lane_config_current").select("config").eq("lane_id", laneId).maybeSingle();
    const approvals = (data?.config as { approvals?: { step_up_max_age_s?: unknown } } | null | undefined)?.approvals;
    const v = approvals?.step_up_max_age_s;
    return typeof v === "number" && Number.isInteger(v) && v >= 30 && v <= 900 ? v : 300;
  } catch {
    return 300;
  }
}

export async function mondaySectionFor(laneId: string, deps: MondaySectionDeps): Promise<MondaySectionView | null> {
  const now = deps.now ?? Date.now;
  let ctx: Awaited<ReturnType<Guards["requireRole"]>>;
  try {
    ctx = await deps.guards.requireRole(laneId as LaneId, [...MONDAY_ROLES]);
  } catch (e) {
    if (e instanceof AuthError) return null;
    throw e;
  }
  const visible = (await (deps.gate ?? loadLaneGate)(ctx.client, laneId)).visible("projects");
  if (!visible) return null;
  let settings: { enabled: boolean } | null;
  try {
    settings = await deps.settings(laneId as LaneId);
  } catch {
    return null; // an unreadable section fails closed: no row
  }
  if (settings === null || !settings.enabled) return null;
  const { data, error } = await ctx.client.schema("core").from("connections").select("id, status, last_sync_at").eq("lane_id", laneId).eq("provider", "monday").neq("status", "disconnected").order("created_at", { ascending: false }).limit(1);
  const window = await stepUpWindowOf(ctx.client, laneId);
  let stepUpFresh = true;
  try {
    await deps.guards.requireStepUp(window);
  } catch {
    stepUpFresh = false;
  }
  const empty = { connectionId: null, userName: null, accountSlug: null, lastCheckAt: null, stepUpFresh };
  if (error) return { state: "not_connected", ...empty, unavailable: true };
  const row = (data ?? [])[0] as { id?: unknown; status?: unknown; last_sync_at?: unknown } | undefined;
  if (!row || typeof row.id !== "string" || row.status === "pending") return { state: "not_connected", ...empty };
  const state: MondayRowState = row.status === "reconnect_required" ? "reconnect_required" : row.status === "degraded" ? "degraded" : "connected";
  const key = `${laneId}:${row.id}`;
  let who1 = who.get(key);
  if (state !== "reconnect_required" && (!who1 || now() - who1.at > WHO_TTL_MS)) {
    try {
      who1 = { at: now(), value: await deps.whoAmI(laneId as LaneId, row.id) };
      who.set(key, who1);
    } catch {
      /* the row says "connected" without the name; a failed read is not asked again for a minute (the row is drawn on every Settings view) */
      who.set(key, { at: now() - WHO_TTL_MS + FAILED_WHO_TTL_MS, value: { userName: "", accountSlug: null }, failed: true });
      who1 = undefined;
    }
  }
  who1 = who1 && !who1.failed ? who1 : undefined;
  return { state, connectionId: row.id, userName: who1?.value.userName ?? null, accountSlug: who1?.value.accountSlug ?? null, lastCheckAt: who1 ? new Date(who1.at).toISOString() : iso(row.last_sync_at), stepUpFresh };
}

// ---------------------------------------------------------------- the actions
export const MONDAY_ACTION_TEXT = {
  forbidden: "You cannot manage this connection",
  step_up_required: "Confirm with your authenticator code first",
  invalid: "The Monday token does not look right",
  rejected: "Monday refused this token",
  unavailable: "Monday did not answer, try again",
  already_connected: "Monday is already connected for this company",
  not_connected: "Monday is not connected for this company",
  other_user: "This token belongs to a different Monday user. Disconnect first",
  not_set_up: "This company has no Monday settings",
  too_soon: "Checked a moment ago, try again in half a minute",
  daily_limit: "Monday's daily limit is reached, try again after midnight UTC",
  connected: "Monday is connected",
  replaced: "The Monday token was replaced",
  disconnected: "Disconnected. To end the token itself, regenerate it in Monday (Developers, My access tokens)",
  checked: "Monday accepted the token",
} as const;
export type MondayActionCode = keyof typeof MONDAY_ACTION_TEXT;
export type MondayActionResult = { ok: true; code: "connected" | "replaced" | "disconnected" | "checked"; message: string; userName?: string; accountSlug?: string | null } | { ok: false; code: Exclude<MondayActionCode, "connected" | "replaced" | "disconnected" | "checked">; message: string };
const refuse = (code: Exclude<MondayActionCode, "connected" | "replaced" | "disconnected" | "checked">): MondayActionResult => ({ ok: false, code, message: MONDAY_ACTION_TEXT[code] });
const done = (code: "connected" | "replaced" | "disconnected" | "checked", extra: { userName?: string; accountSlug?: string | null } = {}): MondayActionResult => ({ ok: true, code, message: MONDAY_ACTION_TEXT[code], ...extra });

export type MondayActionDeps = {
  guards: () => Promise<Pick<Guards, "requireRole" | "requireStepUp">>;
  gate?: (client: Db, laneId: string) => Promise<LaneGate>;
  connect: (input: { laneId: LaneId; token: string; actorUserId: string; replace: boolean }) => Promise<{ userName: string; accountSlug: string | null }>;
  disconnect: (laneId: LaneId, connectionId: string, actorUserId: string) => Promise<boolean>;
  whoAmI: (laneId: LaneId, connectionId: string) => Promise<WhoAmI>;
  connectionIdOf: (laneId: LaneId) => Promise<string | null>;
  /** Drops the snapshot cache of the company. */
  invalidate: (laneId: LaneId) => void;
  /** The request is from this site (Origin and Sec-Fetch-Site). */
  sameOrigin: () => Promise<boolean>;
  /** Check now: true when this company may check now (at most once per 30 seconds). Optional in tests. */
  takeCheck?: (laneId: LaneId) => boolean;
  /** The company is on the daily hold: Check now does not call Monday. Optional in tests. */
  dailyHeld?: (laneId: LaneId) => boolean;
};

const LANE = /^[A-Z]{1,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TEXT_OF_KIND: Record<string, Exclude<MondayActionCode, "connected" | "replaced" | "disconnected" | "checked"> | undefined> = {
  reconnect_required: "rejected",
  forbidden: "rejected",
  rate_limited: "unavailable",
  transient: "unavailable",
  timeout: "unavailable",
  provider_error: "unavailable",
  connection_unavailable: "unavailable",
};
/** A ConnectorError of the Monday connector as one of our fixed sentences: by its kind, and for the kinds the connect check shares between several refusals by the connector's own fixed message constant. The message is never returned. */
function refusalOf(e: unknown): MondayActionResult {
  if (!isConnectorError(e)) return refuse("unavailable");
  const { kind, message } = e.info;
  if (kind === "invalid_input") return refuse(message === MONDAY_ALREADY_CONNECTED_MESSAGE ? "already_connected" : "invalid");
  if (kind === "not_found") return refuse("not_connected");
  if (kind === "forbidden" && message === MONDAY_OTHER_USER_MESSAGE) return refuse("other_user");
  if (kind === "connection_unavailable" && message === MONDAY_NOT_SET_UP_MESSAGE) return refuse("not_set_up");
  return refuse(TEXT_OF_KIND[kind] ?? "unavailable");
}

export function createMondayActions(deps: MondayActionDeps) {
  async function begin(laneId: string, opts: { stepUp: boolean }): Promise<{ client: Db; userId: string; laneId: LaneId } | MondayActionResult> {
    if (typeof laneId !== "string" || !LANE.test(laneId)) return refuse("forbidden");
    if (!(await deps.sameOrigin())) return refuse("forbidden");
    const g = await deps.guards();
    let ctx: Awaited<ReturnType<Guards["requireRole"]>>;
    try {
      ctx = await g.requireRole(laneId as LaneId, [...MONDAY_ROLES]); // AAL2 and membership inside
    } catch (e) {
      if (e instanceof AuthError) return refuse("forbidden");
      throw e;
    }
    if (!(await (deps.gate ?? loadLaneGate)(ctx.client, laneId)).visible("projects")) return refuse("forbidden");
    if (opts.stepUp) {
      const window = await stepUpWindowOf(ctx.client, laneId);
      try {
        await g.requireStepUp(window);
      } catch (e) {
        if (e instanceof AuthError) return refuse("step_up_required");
        throw e;
      }
    }
    return { client: ctx.client, userId: ctx.session.userId, laneId: laneId as LaneId };
  }
  const guard = async <T>(run: () => Promise<T>): Promise<T | MondayActionResult> => {
    try {
      return await run();
    } catch (e) {
      console.error("[monday-connection] failed:", e instanceof Error ? e.name : typeof e); // the class only, never a message
      return refusalOf(e);
    }
  };
  return {
    /** Connect (replace=false) or replace (replace=true) the token. The token is checked with `me` before anything is stored. */
    async connect(laneId: string, token: unknown, replace: boolean): Promise<MondayActionResult> {
      const ctx = await begin(laneId, { stepUp: true });
      if ("ok" in ctx) return ctx;
      if (typeof token !== "string") return refuse("invalid");
      const r = await guard(() => deps.connect({ laneId: ctx.laneId, token, actorUserId: ctx.userId, replace }));
      if ("ok" in r) return r;
      forgetMondayWho(ctx.laneId);
      deps.invalidate(ctx.laneId);
      return done(replace ? "replaced" : "connected", r);
    },
    async check(laneId: string): Promise<MondayActionResult> {
      const ctx = await begin(laneId, { stepUp: false });
      if ("ok" in ctx) return ctx;
      const id = await guard(() => deps.connectionIdOf(ctx.laneId));
      if (id === null) return refuse("not_connected");
      if (typeof id !== "string") return id;
      if (deps.dailyHeld?.(ctx.laneId)) return refuse("daily_limit");
      if (deps.takeCheck && !deps.takeCheck(ctx.laneId)) return refuse("too_soon");
      const r = await guard(() => deps.whoAmI(ctx.laneId, id));
      if ("ok" in r) return r;
      forgetMondayWho(ctx.laneId);
      return done("checked", r);
    },
    async disconnect(laneId: string, connectionId: unknown): Promise<MondayActionResult> {
      const ctx = await begin(laneId, { stepUp: false });
      if ("ok" in ctx) return ctx;
      if (typeof connectionId !== "string" || !UUID.test(connectionId)) return refuse("not_connected");
      const r = await guard(() => deps.disconnect(ctx.laneId, connectionId, ctx.userId));
      if (typeof r !== "boolean") return r;
      forgetMondayWho(ctx.laneId);
      deps.invalidate(ctx.laneId);
      return done("disconnected");
    },
  };
}
