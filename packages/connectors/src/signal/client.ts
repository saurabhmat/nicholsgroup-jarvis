// The signed Signal bridge client (T-394; spec 4.3, 6.1). It calls ONLY the relay's read and local-state endpoints: link start and status, contacts, groups, local unlink and health. There is NO send
// here (CLAUDE.md rule 5): `SIGNAL_CLIENT_METHODS` lists every method and a test pins that none writes a message. Sending is the approvals module's writer (T-397).
//   - Every call goes through the guard FIRST (company, enabled, feature, owner, the bridge's address from settings), then reads the company's secrets from the Vault (secrets.ts), then signs
//     (`signRequest` of @nichols/signal-wire) and sends through the shared HTTP client (https only, no redirects, one attempt, a timeout, a size cap, redacted logs).
//   - The answer is parsed by the wire package's schema; anything else is `provider_error` with a fixed text. The relay's own error code (`provider_error_code`) is kept on the error; its words never are.
//   - After a Replace the previous pair is tried once when the relay refuses the signature (the bridge may still hold the old variables for the 30 minutes).
import type { LaneId } from "@nichols/core";
import {
  DEVICE_NAME,
  connectionOnlyRequestSchema,
  contactsAnswerSchema,
  groupsAnswerSchema,
  healthAnswerSchema,
  linkStartAnswerSchema,
  linkStartRequestSchema,
  linkStatusAnswerSchema,
  linkStatusRequestSchema,
  relayErrorSchema,
  signRequest,
  unlinkLocalAnswerSchema,
  type HealthAnswer,
} from "@nichols/signal-wire";
import type { z } from "zod";
import { ConnectorError, isConnectorError } from "../contract/errors";
import { createHttpClient, type HttpClient, type HttpClientOptions } from "../http/client";
import { SIGNAL_BAD_ANSWER_MESSAGE, SIGNAL_MAX_RESPONSE_BYTES, SIGNAL_NO_SECRETS_MESSAGE, SIGNAL_PATHS, SIGNAL_PROVIDER, SIGNAL_TIMEOUT_MS } from "./constants";
import type { GuardedSignalConnection, GuardedSignalLane, SignalGuard, SignalLaneGuard } from "./guard";
import type { SignalSecretStore } from "./secrets";

export type LinkStart = { attemptId: string; linkUri: string; expiresAt: string };
export type LinkStatus = { state: "waiting" | "linked" | "expired" | "failed"; aci?: string; numberHint?: string };
export type SignalContact = { aci: string; name: string | null };
export type SignalGroup = { groupId: string; name: string | null; memberCount: number };

/** Every method of the client. A test pins this list and that none of them sends a message. */
export const SIGNAL_CLIENT_METHODS = ["linkStart", "linkStatus", "contacts", "groups", "unlinkLocal", "health"] as const;

export type SignalClient = {
  /** Starts a link for a PENDING connection of the person; the link URI goes to the caller that draws the QR code and nowhere else. */
  linkStart(laneId: LaneId, conn: unknown, actorUserId: string): Promise<LinkStart>;
  linkStatus(laneId: LaneId, conn: unknown, actorUserId: string, attemptId: string): Promise<LinkStatus>;
  contacts(laneId: LaneId, conn: unknown, actorUserId: string): Promise<SignalContact[]>;
  groups(laneId: LaneId, conn: unknown, actorUserId: string): Promise<SignalGroup[]>;
  /** Removes the account's keys from the bridge's disk (the phone must still remove the device). Idempotent on the bridge. */
  unlinkLocal(laneId: LaneId, conn: unknown, actorUserId: string): Promise<void>;
  /** The company's bridge health: version, age, instance, this company's accounts and queue. */
  health(laneId: LaneId): Promise<HealthAnswer>;
};

export type SignalClientDeps = {
  guard: SignalGuard;
  laneGuard: SignalLaneGuard;
  secrets: Pick<SignalSecretStore, "read">;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  http?: Pick<HttpClientOptions, "logger" | "sleep" | "random">;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const relayCode = (body: unknown): string | null => {
  const r = relayErrorSchema.safeParse(body);
  return r.success ? r.data.error : null;
};

export function createSignalClient(deps: SignalClientDeps): SignalClient {
  const now = deps.now ?? Date.now;

  async function call<S extends z.ZodType>(target: { laneId: LaneId; bridge: { url: string }; connectionId?: string }, method: "GET" | "POST", path: string, payload: unknown, schema: S): Promise<z.infer<S>> {
    const secrets = await deps.secrets.read(target.laneId);
    if (secrets === null) throw new ConnectorError({ kind: "connection_unavailable", message: SIGNAL_NO_SECRETS_MESSAGE });
    const http: HttpClient = createHttpClient({
      ...deps.http,
      provider: SIGNAL_PROVIDER,
      baseUrl: target.bridge.url,
      laneId: target.laneId,
      ...(target.connectionId ? { connectionId: target.connectionId } : {}),
      maxRetries: 0,
      timeoutMs: deps.timeoutMs ?? SIGNAL_TIMEOUT_MS,
      maxResponseBytes: SIGNAL_MAX_RESPONSE_BYTES,
      errorCode: relayCode,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      now,
    });
    const body = payload === null ? "" : JSON.stringify(payload);
    const candidates = secrets.previous ? [secrets.current.to, secrets.previous.to] : [secrets.current.to];
    for (let i = 0; i < candidates.length; i += 1) {
      const secret = candidates[i]!;
      try {
        const headers: Record<string, string> = { ...signRequest({ secret: secret.reveal(), method, path, lane: target.laneId, body, now: now() }) };
        if (payload !== null) headers["content-type"] = "application/json";
        const res = await http.request({ method, path, ...(payload === null ? {} : { body }), headers, retry: false });
        const parsed = schema.safeParse(res.data);
        if (!parsed.success) throw new ConnectorError({ kind: "provider_error", message: SIGNAL_BAD_ANSWER_MESSAGE, endpoint: path });
        return parsed.data;
      } catch (e) {
        if (i < candidates.length - 1 && isConnectorError(e) && e.info.provider_error_code === "bad_signature") continue; // the bridge may still hold the old pair
        throw e;
      }
    }
    throw new ConnectorError({ kind: "provider_error", message: SIGNAL_BAD_ANSWER_MESSAGE });
  }

  const forConnection = async (laneId: LaneId, conn: unknown, req: Parameters<SignalGuard>[2]): Promise<{ g: GuardedSignalConnection; t: { laneId: LaneId; bridge: { url: string }; connectionId: string } }> => {
    const g = await deps.guard(laneId, conn, req);
    return { g, t: { laneId, bridge: g.bridge, connectionId: g.conn.id } };
  };

  return {
    async linkStart(laneId, conn, actorUserId) {
      const { g, t } = await forConnection(laneId, conn, { feature: "read", actorUserId, allowPending: true });
      const body = linkStartRequestSchema.parse({ connection_id: g.conn.id, device_name: DEVICE_NAME });
      const a = await call(t, "POST", SIGNAL_PATHS.linkStart, body, linkStartAnswerSchema);
      return { attemptId: a.attempt_id, linkUri: a.link_uri, expiresAt: a.expires_at };
    },
    async linkStatus(laneId, conn, actorUserId, attemptId) {
      if (typeof attemptId !== "string" || !UUID.test(attemptId)) throw new ConnectorError({ kind: "invalid_input", message: "A link attempt id is required" });
      const { g, t } = await forConnection(laneId, conn, { feature: "read", actorUserId, allowPending: true });
      const body = linkStatusRequestSchema.parse({ connection_id: g.conn.id, attempt_id: attemptId });
      const a = await call(t, "POST", SIGNAL_PATHS.linkStatus, body, linkStatusAnswerSchema);
      return { state: a.state, ...(a.aci ? { aci: a.aci } : {}), ...(a.number_hint ? { numberHint: a.number_hint } : {}) };
    },
    async contacts(laneId, conn, actorUserId) {
      const { g, t } = await forConnection(laneId, conn, { feature: "read", actorUserId });
      const a = await call(t, "POST", SIGNAL_PATHS.contacts, connectionOnlyRequestSchema.parse({ connection_id: g.conn.id }), contactsAnswerSchema);
      return a.map((c) => ({ aci: c.aci, name: c.name }));
    },
    async groups(laneId, conn, actorUserId) {
      const { g, t } = await forConnection(laneId, conn, { feature: "read", actorUserId });
      const a = await call(t, "POST", SIGNAL_PATHS.groups, connectionOnlyRequestSchema.parse({ connection_id: g.conn.id }), groupsAnswerSchema);
      return a.map((x) => ({ groupId: x.group_id, name: x.name, memberCount: x.member_count }));
    },
    async unlinkLocal(laneId, conn, actorUserId) {
      const { g, t } = await forConnection(laneId, conn, { actorUserId, forDisconnect: true });
      await call(t, "POST", SIGNAL_PATHS.unlinkLocal, connectionOnlyRequestSchema.parse({ connection_id: g.conn.id }), unlinkLocalAnswerSchema);
    },
    async health(laneId) {
      const g: GuardedSignalLane = await deps.laneGuard(laneId);
      return call({ laneId, bridge: g.bridge }, "GET", SIGNAL_PATHS.health, null, healthAnswerSchema);
    },
  };
}
