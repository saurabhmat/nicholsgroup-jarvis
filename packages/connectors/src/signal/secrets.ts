// The Signal bridge secrets (T-394; spec 4.3; CLAUDE.md rule 4): the two secrets per company that the portal and the bridge share, kept in the Vault (core.signal_bridge_secrets points at them).
//   - READ: only here, only through the lane router's job client (service_role) and `core.signal_bridge_secrets_read`, the one function that returns a secret. They leave as SecretValues
//     (printing them gives "[redacted]", and the redactor scrubs them from any log by exact match). Never cached: every call reads the Vault.
//   - CREATE / REPLACE / REMOVE / STATUS: through the SIGNED-IN person's own client (the functions check owner or admin_technical at AAL2 themselves). `createSignalSecrets` makes the pair, stores it
//     and returns the two values ONCE, to the one response that shows them; nothing here logs, caches or keeps them.
import type { LaneId } from "@nichols/core";
import { generateSecret } from "@nichols/signal-wire";
import { z } from "zod";
import { ConnectorError } from "../contract/errors";
import { SecretValue } from "../vault/secret";
import type { JobClientFor } from "../vault/tokens";

export type SignalSecretPair = { readonly to: SecretValue; readonly from: SecretValue };
/** `current` always; `previous` only inside the 30 minutes after a Replace. */
export type SignalSecrets = { readonly current: SignalSecretPair; readonly previous: SignalSecretPair | null };

export interface SignalSecretStore {
  /** The company's secrets, or null when none are stored. Throws a ConnectorError when the Vault cannot be read. */
  read(laneId: LaneId): Promise<SignalSecrets | null>;
  /** Forgets the previous pair when its 30 minutes are over; how many secrets went. */
  forgetPrevious(laneId: LaneId): Promise<number>;
}

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
const LANE_ID = /^[A-Z]{1,8}$/;
const SECRET = /^[A-Za-z0-9_-]{43,128}$/;
const rows = z.array(z.object({ direction: z.enum(["to", "from"]), generation: z.enum(["current", "previous"]), secret: z.string().regex(SECRET) }).strict()).max(4);

export function createSignalSecretStore(clientFor: JobClientFor): SignalSecretStore {
  async function rpc(laneId: LaneId, fn: string): Promise<unknown> {
    if (typeof laneId !== "string" || !LANE_ID.test(laneId)) throw new ConnectorError({ kind: "invalid_input", message: "A lane is required" });
    let client: Awaited<ReturnType<JobClientFor>>;
    try {
      client = await clientFor(laneId);
    } catch {
      throw new ConnectorError({ kind: "connection_unavailable", message: "Lane is not available for secret access" });
    }
    try {
      const core = client.schema("core");
      const { data, error } = await (core.rpc.bind(core) as unknown as Rpc)(fn, { p_lane: laneId });
      if (error) throw new Error("unavailable");
      return data;
    } catch {
      // the database's text is never passed on
      throw new ConnectorError({ kind: "transient", message: "The Signal bridge secrets could not be read" });
    }
  }
  return {
    async read(laneId) {
      const parsed = rows.safeParse(await rpc(laneId, "signal_bridge_secrets_read"));
      if (!parsed.success) throw new ConnectorError({ kind: "provider_error", message: "The stored Signal bridge secrets are not valid" });
      const pick = (generation: "current" | "previous"): SignalSecretPair | null => {
        const to = parsed.data.find((r) => r.generation === generation && r.direction === "to");
        const from = parsed.data.find((r) => r.generation === generation && r.direction === "from");
        return to && from ? { to: new SecretValue(to.secret), from: new SecretValue(from.secret) } : null;
      };
      const current = pick("current");
      return current ? { current, previous: pick("previous") } : null;
    },
    async forgetPrevious(laneId) {
      const data = await rpc(laneId, "signal_bridge_secrets_forget_previous");
      if (typeof data !== "number" || !Number.isInteger(data) || data < 0) throw new ConnectorError({ kind: "transient", message: "The Signal bridge secrets could not be read" });
      return data;
    },
  };
}

// ---------------------------------------------------------------- the signed-in person's calls (create, replace, remove, status)
type UserDb = { schema(name: "core"): { rpc: unknown } };
async function userRpc(db: UserDb, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const core = db.schema("core");
  const { data, error } = await (core.rpc as unknown as Rpc).call(core, fn, args);
  if (error) {
    // 42501: not allowed (role, AAL, another company); 22023: the bridge id is not the company's setting. Anything else: unavailable. The database's text is never passed on.
    if (error.code === "42501") throw new ConnectorError({ kind: "forbidden", message: "Not allowed" });
    if (error.code === "22023") throw new ConnectorError({ kind: "invalid_input", message: "The bridge is not set up for this company" });
    throw new ConnectorError({ kind: "transient", message: "The Signal bridge secrets could not be saved" });
  }
  return data;
}

/**
 * Makes a new pair and stores it (`core.signal_bridge_secret_store`: owner or admin_technical at AAL2; the previous pair, if any, stays valid for 30 minutes). The two values are returned ONCE, to the
 * caller that shows them. `bridgeId` is the one in the company's settings (the database refuses another).
 */
export async function createSignalSecrets(db: UserDb, laneId: LaneId, bridgeId: string): Promise<{ to: string; from: string }> {
  if (typeof laneId !== "string" || !LANE_ID.test(laneId)) throw new ConnectorError({ kind: "invalid_input", message: "A lane is required" });
  const to = generateSecret();
  let from = generateSecret();
  while (from === to) from = generateSecret();
  // registered with the redactor, so an accidental log line holding either value is scrubbed
  new SecretValue(to);
  new SecretValue(from);
  await userRpc(db, "signal_bridge_secret_store", { p_lane: laneId, p_bridge_id: bridgeId, p_to: to, p_from: from });
  return { to, from };
}

/** Deletes both pairs (current and previous). How many secrets were forgotten. */
export async function removeSignalSecrets(db: UserDb, laneId: LaneId): Promise<number> {
  const data = await userRpc(db, "signal_bridge_secrets_remove", { p_lane: laneId });
  if (typeof data !== "number") throw new ConnectorError({ kind: "transient", message: "The Signal bridge secrets could not be saved" });
  return data;
}

export type SignalSecretsStatus = { hasSecrets: boolean; createdAt: string | null; previousValidUntil: string | null; bridgeId: string | null };
const statusRow = z.object({ has_secrets: z.boolean(), created_at: z.string().nullable(), previous_valid_until: z.string().nullable(), bridge_id: z.string().nullable() }).strict();
/** Whether secrets exist and since when. Never a value. */
export async function signalSecretsStatus(db: UserDb, laneId: LaneId): Promise<SignalSecretsStatus> {
  const data = await userRpc(db, "signal_bridge_secrets_status", { p_lane: laneId });
  const parsed = statusRow.safeParse(Array.isArray(data) ? data[0] : data);
  if (!parsed.success) throw new ConnectorError({ kind: "provider_error", message: "The Signal bridge secret status is not valid" });
  return { hasSecrets: parsed.data.has_secrets, createdAt: parsed.data.created_at, previousValidUntil: parsed.data.previous_valid_until, bridgeId: parsed.data.bridge_id };
}
