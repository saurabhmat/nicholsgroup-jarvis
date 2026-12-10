// Settings -> Connections, the two Signal cards (T-394; docs/specs/signal.md 9.3): who sees them and what they show.
//   "Signal bridge"  owner and admin_technical at AAL2, for a company that has a `signal` section: the bridge's id and address from settings, whether secrets exist and since when, the last Check now (in
//                    memory, ten minutes), and whether a fresh authenticator step-up is on (Create, Replace and Remove need one). Never a secret: a reload shows only "Secrets created" and when.
//   "Your Signal"    the people in the company's `link_roles` (and anyone who still has a connection of their own): ONLY their own connection (the row's owner branch of RLS), the account limit, the link
//                    button. An owner or admin_technical who is not the connection's owner sees health only (the count of connections and how many need attention, through
//                    `core.signal_connections_health`): no account id, no number hint, no name of another person.
// Everything fails closed: an unreadable settings section draws no card; an unreadable status draws the card as unavailable. The page reads; the actions are the routes in lib/signal-*-api.ts.
import { AuthError, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { signalVariableNames } from "@nichols/connectors/signal-pure";
import { SIGNAL_BRIDGE_ROLES, type BridgeCheck } from "./signal-bridge-api";
import { stepUpWindowOf } from "./monday-connection";

type Db = Pick<LaneClient, "schema">;
export type SignalSettingsLite = { enabled: boolean; linkRoles: readonly ("owner" | "admin_technical" | "viewer")[]; maxAccounts: number; bridgeId: string; bridgeUrl: string; features: readonly string[]; /** `signal.show_in_group` (default true when absent). */ showInGroup?: boolean; /** T-402: `signal.show_in_company` (default true when absent): false shows one line on the company's own page instead of the conversations. */ showInCompany?: boolean };

// ---------------------------------------------------------------- the last Check now (in memory, ten minutes; the database keeps the reading too)
const CHECK_TTL_MS = 10 * 60_000;
const checks = new Map<string, { at: number; reading: BridgeCheck }>();
export const rememberBridgeCheck = (laneId: string, reading: BridgeCheck, now: number = Date.now()): void => void checks.set(laneId, { at: now, reading });
export const forgetBridgeCheck = (laneId: string): void => void checks.delete(laneId);
function lastCheck(laneId: string, now: number): BridgeCheck | null {
  const c = checks.get(laneId);
  return c && now - c.at <= CHECK_TTL_MS ? c.reading : null;
}

// ---------------------------------------------------------------- the bridge card
export type SignalBridgePhase = "not_set_up" | "no_secrets" | "secrets_created";
export type SignalBridgeView = {
  laneId: string;
  phase: SignalBridgePhase;
  bridgeId: string;
  /** The https address from settings (an address is not a secret). */
  bridgeUrl: string;
  createdAt: string | null;
  /** Until when the previous pair is still accepted after a Replace. */
  previousValidUntil: string | null;
  stepUpFresh: boolean;
  /** The last Check now, with the program's age worked out (null: none in the last ten minutes). */
  reading: BridgeCheck | null;
  variables: { to: string; from: string; lanes: string };
  unavailable?: true;
};
export type SignalBridgeDeps = {
  guards: Pick<Guards, "requireRole" | "requireStepUp">;
  settings: (laneId: LaneId) => Promise<SignalSettingsLite | null>;
  status: (client: Db, laneId: LaneId) => Promise<{ hasSecrets: boolean; createdAt: string | null; previousValidUntil: string | null }>;
  now?: () => number;
};

export async function signalBridgeFor(laneId: string, deps: SignalBridgeDeps): Promise<SignalBridgeView | null> {
  const now = (deps.now ?? Date.now)();
  let ctx: Awaited<ReturnType<Guards["requireRole"]>>;
  try {
    ctx = await deps.guards.requireRole(laneId as LaneId, [...SIGNAL_BRIDGE_ROLES]);
  } catch (e) {
    if (e instanceof AuthError) return null;
    throw e;
  }
  let settings: SignalSettingsLite | null;
  try {
    settings = await deps.settings(laneId as LaneId);
  } catch {
    return null; // an unreadable section fails closed: no card
  }
  if (settings === null) return null;
  const base = { laneId, bridgeId: settings.bridgeId, bridgeUrl: settings.bridgeUrl, variables: signalVariableNames(laneId), createdAt: null, previousValidUntil: null, reading: null };
  let stepUpFresh = true;
  try {
    await deps.guards.requireStepUp(await stepUpWindowOf(ctx.client, laneId));
  } catch {
    stepUpFresh = false;
  }
  if (!settings.enabled) return { ...base, phase: "not_set_up", stepUpFresh };
  let st: Awaited<ReturnType<SignalBridgeDeps["status"]>>;
  try {
    st = await deps.status(ctx.client, laneId as LaneId);
  } catch {
    return { ...base, phase: "no_secrets", stepUpFresh, unavailable: true };
  }
  const reading = lastCheck(laneId, now);
  return { ...base, phase: st.hasSecrets ? "secrets_created" : "no_secrets", createdAt: st.createdAt, previousValidUntil: st.previousValidUntil, stepUpFresh, reading };
}

// ---------------------------------------------------------------- "Your Signal"
export type SignalConnectionRow = { id: string; state: "linked" | "unlinked_from_phone" | "needs_attention"; numberHint: string | null; linkedAt: string | null };
export type YourSignalView = {
  laneId: string;
  /** The person may link (their role is in `link_roles`). */
  mayLink: boolean;
  /** The company's own `enabled` flag: false = "Signal is paused for this company". */
  paused: boolean;
  /** The person's OWN connections (never another person's). */
  mine: SignalConnectionRow[];
  maxAccounts: number;
  atLimit: boolean;
  stepUpFresh: boolean;
  /** Owner and admin_technical: how many connections the company has and how many need attention. Counts only: no id, no hint, no owner. */
  health: { total: number; needAttention: number } | null;
  unavailable?: true;
};
export type YourSignalDeps = {
  guards: Pick<Guards, "requireLane" | "requireRole" | "requireStepUp">;
  settings: (laneId: LaneId) => Promise<SignalSettingsLite | null>;
  now?: () => number;
};

const iso = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

export async function yourSignalFor(laneId: string, deps: YourSignalDeps): Promise<YourSignalView | null> {
  let ctx: Awaited<ReturnType<Guards["requireLane"]>>;
  try {
    ctx = await deps.guards.requireLane(laneId as LaneId);
  } catch (e) {
    if (e instanceof AuthError) return null;
    throw e;
  }
  let settings: SignalSettingsLite | null;
  try {
    settings = await deps.settings(laneId as LaneId);
  } catch {
    return null;
  }
  if (settings === null) return null;
  let mayLink = false;
  try {
    await deps.guards.requireRole(laneId as LaneId, [...settings.linkRoles]);
    mayLink = true;
  } catch (e) {
    if (!(e instanceof AuthError)) throw e;
  }
  let admin = false;
  try {
    await deps.guards.requireRole(laneId as LaneId, [...SIGNAL_BRIDGE_ROLES]);
    admin = true;
  } catch (e) {
    if (!(e instanceof AuthError)) throw e;
  }
  const client: Db = ctx.client;
  const empty = { laneId, mayLink, paused: !settings.enabled, mine: [] as SignalConnectionRow[], maxAccounts: settings.maxAccounts, atLimit: false, stepUpFresh: false, health: null };
  // the person's own rows only: the owner branch of the connections policy (RLS), and the filter says so too
  const { data, error } = await client
    .schema("core")
    .from("connections")
    .select("id, status, signal_number_hint, features_checked_at, created_at")
    .eq("lane_id", laneId)
    .eq("provider", "signal")
    .eq("owner_user_id", ctx.session.userId)
    .not("status", "in", "(pending,disconnected)")
    .order("created_at", { ascending: true });
  if (error) return { ...empty, unavailable: true };
  const mine: SignalConnectionRow[] = (Array.isArray(data) ? data : []).flatMap((r: { id?: unknown; status?: unknown; signal_number_hint?: unknown; features_checked_at?: unknown; created_at?: unknown }) =>
    typeof r.id === "string"
      ? [{ id: r.id, state: r.status === "reconnect_required" ? ("unlinked_from_phone" as const) : r.status === "degraded" ? ("needs_attention" as const) : ("linked" as const), numberHint: typeof r.signal_number_hint === "string" && /^[0-9]{2}$/.test(r.signal_number_hint) ? r.signal_number_hint : null, linkedAt: iso(r.created_at) }]
      : [],
  );
  if (!mayLink && !admin && mine.length === 0) return null;
  let stepUpFresh = false;
  if (mayLink) {
    try {
      await deps.guards.requireStepUp(await stepUpWindowOf(client, laneId));
      stepUpFresh = true;
    } catch {
      stepUpFresh = false;
    }
  }
  let health: YourSignalView["health"] = null;
  if (admin) {
    const rows = await client.schema("core").rpc("signal_connections_health", { p_lane: laneId });
    if (!rows.error && Array.isArray(rows.data)) {
      const live = (rows.data as { status?: unknown }[]).filter((r) => r.status !== "pending" && r.status !== "disconnected");
      health = { total: live.length, needAttention: live.filter((r) => r.status === "reconnect_required" || r.status === "degraded").length };
    }
  }
  return { ...empty, mine, atLimit: mine.length >= settings.maxAccounts, stepUpFresh, health };
}
