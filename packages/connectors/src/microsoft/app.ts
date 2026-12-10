// A company's own Microsoft apps (T-403, D-129; docs/specs/microsoft.md 5.1). A company MAY name its own Entra app for mail and calendar (`microsoft.app_client_id`) and for Teams
// (`teams.app_client_id`): a public Application ID in the company's settings. Its client secret is a token and lives in the Vault only (`core.microsoft_app_secrets`).
//   - RESOLVE (`createAppResolver`): the one place that decides which app a call uses. No own app named = the portal's app from the server environment, exactly as before. An own app named =
//     that Application ID and THAT company's secret from the Vault; a missing secret refuses with `OWN_APP_NO_SECRET_MESSAGE`; there is NEVER a fall back to the portal's app, and a settings or Vault
//     read that fails refuses too (it is not read as "no own app"). The redirect address stays the portal's (both apps register it).
//   - READ the secret: only here, only through the lane router's job client (service_role) and `core.microsoft_app_secret_read`, the one function that returns it. It leaves as a SecretValue (printing
//     gives "[redacted]"; the redactor scrubs it from any log by exact match). Never cached: every call reads the Vault for the company asked about.
//   - STORE and STATUS: through the SIGNED-IN person's own client (the functions check owner or admin_technical at AAL2 themselves). Nothing here logs, caches or returns a value.
import type { LaneId } from "@nichols/core";
import { z } from "zod";
import { ConnectorError } from "../contract/errors";
import { SecretValue } from "../vault/secret";
import type { JobClientFor } from "../vault/tokens";

export type MicrosoftAppKind = "microsoft" | "teams";
export const MICROSOFT_APP_KINDS: readonly MicrosoftAppKind[] = ["microsoft", "teams"];

/** The one sentence shown when a company names its own app and no secret is stored. Fixed; carries nothing from the company. */
export const OWN_APP_NO_SECRET_MESSAGE = "This company's Microsoft app has no secret yet. An administrator enters it in Settings.";

const LANE_ID = /^[A-Z]{1,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const bad = (m: string) => new ConnectorError({ kind: "invalid_input", message: m });
const assertLane = (laneId: unknown): void => {
  if (typeof laneId !== "string" || !LANE_ID.test(laneId)) throw bad("A lane is required");
};
const assertKind = (kind: unknown): void => {
  if (kind !== "microsoft" && kind !== "teams") throw bad("An app kind is required");
};

// ---------------------------------------------------------------- the resolver
export type ResolvedApp = { clientId: string; clientSecret: SecretValue; redirectUri: string };

export type AppResolverDeps = {
  kind: MicrosoftAppKind;
  /** The company's own Application ID from its settings, or undefined when the settings name none. A failing read throws (never read as "none"). */
  appClientId: (laneId: LaneId) => Promise<string | undefined>;
  /** The company's own secret (kind-specific), or null when none is stored. */
  secret: (laneId: LaneId, kind: MicrosoftAppKind) => Promise<SecretValue | null>;
  /** The portal's app, read from the server environment at call time (fails closed naming missing variables, never printing values). Used only when the company names no app. */
  portal: () => { clientId: string; clientSecret: SecretValue; redirectUri: string };
};

/** The full app of a company (id, secret, redirect) for the code exchange and the token refresh. */
export function createAppResolver(deps: AppResolverDeps): (laneId: LaneId) => Promise<ResolvedApp> {
  return async (laneId) => {
    assertLane(laneId);
    const own = await deps.appClientId(laneId);
    if (own === undefined) return deps.portal();
    if (!UUID.test(own)) throw new ConnectorError({ kind: "connection_unavailable", message: "The company's Microsoft app is not valid" });
    const secret = await deps.secret(laneId, deps.kind);
    if (secret === null) throw new ConnectorError({ kind: "connection_unavailable", message: OWN_APP_NO_SECRET_MESSAGE });
    return { clientId: own, clientSecret: secret, redirectUri: deps.portal().redirectUri };
  };
}

// ---------------------------------------------------------------- the Vault read (service role)
export interface MicrosoftAppSecretReader {
  /** The company's own app secret, or null when none is stored. Throws a ConnectorError when the Vault cannot be read. */
  read(laneId: LaneId, kind: MicrosoftAppKind): Promise<SecretValue | null>;
}

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
// Entra secrets are printable characters without spaces; the database enforces 1 to 256. A stored value that is not is refused rather than used.
const SECRET = /^[^\s\u0000-\u001f\u007f]{1,256}$/;

export function createMicrosoftAppSecretReader(clientFor: JobClientFor): MicrosoftAppSecretReader {
  return {
    async read(laneId, kind) {
      assertLane(laneId);
      assertKind(kind);
      let data: unknown;
      try {
        const client = await clientFor(laneId);
        const core = client.schema("core");
        const res = await (core.rpc.bind(core) as unknown as Rpc)("microsoft_app_secret_read", { p_lane: laneId, p_kind: kind });
        if (res.error) throw new Error("unavailable");
        data = res.data;
      } catch {
        // the database's text is never passed on
        throw new ConnectorError({ kind: "transient", message: "The company's Microsoft app secret could not be read" });
      }
      if (data === null || data === undefined) return null;
      if (typeof data !== "string" || !SECRET.test(data)) throw new ConnectorError({ kind: "provider_error", message: "The stored Microsoft app secret is not valid" });
      return new SecretValue(data);
    },
  };
}

// ---------------------------------------------------------------- the signed-in person's calls (store, status)
type UserDb = { schema(name: "core"): { rpc: unknown } };
async function userRpc(db: UserDb, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const core = db.schema("core");
  const { data, error } = await (core.rpc as unknown as Rpc).call(core, fn, args);
  if (error) {
    // 42501: not allowed (role, AAL, another company); 22023: the value or kind is not valid, or the settings name no app. Anything else: unavailable. The database's text is never passed on.
    if (error.code === "42501") throw new ConnectorError({ kind: "forbidden", message: "Not allowed" });
    if (error.code === "22023") throw new ConnectorError({ kind: "invalid_input", message: "The Microsoft app secret was not accepted" });
    throw new ConnectorError({ kind: "transient", message: "The Microsoft app secret could not be saved" });
  }
  return data;
}

/** The shape check the Settings form and the database share: 1 to 256 characters, no space or control character. Pure; never echoes the value. */
export const isAppSecretShape = (v: unknown): v is string => typeof v === "string" && SECRET.test(v);

/**
 * Stores or replaces the secret of the company's own app (`core.microsoft_app_secret_store`: owner or admin_technical at AAL2; the company's settings must name an app for the kind). The value goes
 * to the database as a bind parameter and nowhere else; nothing is returned.
 */
export async function storeMicrosoftAppSecret(db: UserDb, laneId: LaneId, kind: MicrosoftAppKind, secret: string): Promise<void> {
  assertLane(laneId);
  assertKind(kind);
  if (!isAppSecretShape(secret)) throw bad("The Microsoft app secret does not look right");
  new SecretValue(secret); // registered with the redactor, so an accidental log line holding it is scrubbed
  await userRpc(db, "microsoft_app_secret_store", { p_lane: laneId, p_kind: kind, p_secret: secret });
}

export type MicrosoftAppSecretStatus = Record<MicrosoftAppKind, { isSet: boolean; setAt: string | null }>;
const statusRow = z.object({ kind: z.enum(["microsoft", "teams"]), is_set: z.boolean(), set_at: z.string().nullable() }).strict();
/** Whether each own-app secret is stored and since when. Never a value. */
export async function microsoftAppSecretsStatus(db: UserDb, laneId: LaneId): Promise<MicrosoftAppSecretStatus> {
  assertLane(laneId);
  const data = await userRpc(db, "microsoft_app_secrets_status", { p_lane: laneId });
  const parsed = z.array(statusRow).max(2).safeParse(data);
  if (!parsed.success) throw new ConnectorError({ kind: "provider_error", message: "The Microsoft app secret status is not valid" });
  const out: MicrosoftAppSecretStatus = { microsoft: { isSet: false, setAt: null }, teams: { isSet: false, setAt: null } };
  for (const r of parsed.data) out[r.kind] = { isSet: r.is_set, setAt: r.set_at };
  return out;
}
