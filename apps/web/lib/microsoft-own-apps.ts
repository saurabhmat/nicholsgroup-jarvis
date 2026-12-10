// Settings -> Connections, the card "This company's Microsoft apps" (T-403, D-129; docs/specs/microsoft.md 5.1): who sees it, what it shows, and the action behind its form.
// Shown ONLY to owner or admin_technical at AAL2 and ONLY when the company's settings name an app of its own (`microsoft.app_client_id`, `teams.app_client_id`): everyone else, and every company that uses the
// portal's apps, sees nothing. Per app it shows the Application ID (public) and "Secret stored on <date>" or "No secret yet". The secret is entered or replaced behind a fresh authenticator step-up (the
// company's approvals window, no option, like the Monday token form) and goes from the form to the Vault through the database's own function; it is never returned, shown, logged, put in an error or an audit row.
import { AuthError, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { isConnectorError } from "@nichols/connectors";
import { MICROSOFT_APP_TEXT, type MicrosoftAppTextCode } from "./microsoft-app-text";
import { stepUpWindowOf } from "./monday-connection";

export const OWN_APP_ROLES = ["owner", "admin_technical"] as const;
export type OwnAppKind = "microsoft" | "teams";
const KINDS: readonly OwnAppKind[] = ["microsoft", "teams"];
export const OWN_APP_LABEL: Record<OwnAppKind, string> = { microsoft: "Mail and calendar app", teams: "Teams app" };
type Db = Pick<LaneClient, "schema">;

export type OwnAppRow = { kind: OwnAppKind; label: string; applicationId: string; secretSetAt: string | null };
export type OwnAppsView = {
  laneId: string;
  apps: OwnAppRow[];
  /** The authenticator step-up is fresh now: the form may be shown. Otherwise the card links to /mfa?reauth=1. */
  stepUpFresh: boolean;
  /** The stored/not-stored status could not be read: the rows say "Status unavailable". */
  unavailable?: true;
};

export type OwnAppsDeps = {
  guards: Pick<Guards, "requireRole" | "requireStepUp">;
  /** The Application IDs the company's settings name (null = none for that app). Throws when a settings section cannot be read. */
  apps: (laneId: LaneId) => Promise<{ microsoft: string | null; teams: string | null }>;
  status: (client: Db, laneId: LaneId) => Promise<Record<OwnAppKind, { isSet: boolean; setAt: string | null }>>;
};

export async function ownAppsSectionFor(laneId: string, deps: OwnAppsDeps): Promise<OwnAppsView | null> {
  let ctx: Awaited<ReturnType<Guards["requireRole"]>>;
  try {
    ctx = await deps.guards.requireRole(laneId as LaneId, [...OWN_APP_ROLES]); // AAL2 and membership inside
  } catch (e) {
    if (e instanceof AuthError) return null;
    throw e;
  }
  let named: Awaited<ReturnType<OwnAppsDeps["apps"]>>;
  try {
    named = await deps.apps(laneId as LaneId);
  } catch {
    return null; // an unreadable section fails closed: no card
  }
  const kinds = KINDS.filter((k) => named[k] !== null);
  if (kinds.length === 0) return null; // the company uses the portal's apps: nothing to show
  const window = await stepUpWindowOf(ctx.client, laneId);
  let stepUpFresh = true;
  try {
    await deps.guards.requireStepUp(window);
  } catch {
    stepUpFresh = false;
  }
  let status: Awaited<ReturnType<OwnAppsDeps["status"]>> | null = null;
  try {
    status = await deps.status(ctx.client, laneId as LaneId);
  } catch {
    status = null;
  }
  const apps = kinds.map((k) => ({ kind: k, label: OWN_APP_LABEL[k], applicationId: named[k] as string, secretSetAt: status?.[k].isSet ? status[k].setAt : null }));
  return { laneId, apps, stepUpFresh, ...(status === null ? { unavailable: true as const } : {}) };
}

// ---------------------------------------------------------------- the action
export { MICROSOFT_APP_TEXT, type MicrosoftAppTextCode };
export type OwnAppActionResult = { ok: true; code: "saved"; message: string } | { ok: false; code: Exclude<MicrosoftAppTextCode, "saved">; message: string };
const refuse = (code: Exclude<MicrosoftAppTextCode, "saved">): OwnAppActionResult => ({ ok: false, code, message: MICROSOFT_APP_TEXT[code] });

export type OwnAppActionDeps = {
  guards: () => Promise<Pick<Guards, "requireRole" | "requireStepUp">>;
  apps: OwnAppsDeps["apps"];
  /** The shape rule of the value (the database repeats it). Pure. */
  isShape: (v: unknown) => v is string;
  store: (client: Db, laneId: LaneId, kind: OwnAppKind, secret: string) => Promise<void>;
  /** The request is from this site (Origin and Sec-Fetch-Site). */
  sameOrigin: () => Promise<boolean>;
};

const LANE = /^[A-Z]{1,8}$/;

export function createOwnAppActions(deps: OwnAppActionDeps) {
  return {
    /**
     * Enters or replaces the secret of one of the company's own apps. The value is a function argument handed to the store and nowhere else: never returned, logged, put in an error or kept in a variable that
     * outlives the call. Refusals are fixed sentences chosen by code.
     */
    async save(laneId: string, kind: unknown, secret: unknown): Promise<OwnAppActionResult> {
      if (typeof laneId !== "string" || !LANE.test(laneId)) return refuse("forbidden");
      if (!(await deps.sameOrigin())) return refuse("forbidden");
      const g = await deps.guards();
      let ctx: Awaited<ReturnType<Guards["requireRole"]>>;
      try {
        ctx = await g.requireRole(laneId as LaneId, [...OWN_APP_ROLES]); // AAL2 and membership inside
      } catch (e) {
        if (e instanceof AuthError) return refuse("forbidden");
        throw e;
      }
      const window = await stepUpWindowOf(ctx.client, laneId);
      try {
        await g.requireStepUp(window);
      } catch (e) {
        if (e instanceof AuthError) return refuse("step_up_required");
        throw e;
      }
      if (kind !== "microsoft" && kind !== "teams") return refuse("invalid");
      if (!deps.isShape(secret)) return refuse("invalid");
      try {
        const named = await deps.apps(laneId as LaneId);
        if (named[kind] === null) return refuse("not_set_up");
        await deps.store(ctx.client, laneId as LaneId, kind, secret);
      } catch (e) {
        console.error("[microsoft-own-apps] failed:", e instanceof Error ? e.name : typeof e); // the class only, never a message
        if (isConnectorError(e) && e.info.kind === "forbidden") return refuse("forbidden");
        if (isConnectorError(e) && e.info.kind === "invalid_input") return refuse("not_set_up");
        return refuse("unavailable");
      }
      return { ok: true, code: "saved", message: MICROSOFT_APP_TEXT.saved };
    },
  };
}
