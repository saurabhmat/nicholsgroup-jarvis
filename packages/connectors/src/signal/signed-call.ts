// The one signed request to the company's Signal bridge (T-394, moved here by T-397 so the read client and the writer sign and send in the same way). It reads the company's secrets from the Vault
// (secrets.ts), signs with `signRequest` of @nichols/signal-wire, sends through the shared HTTP client (https only, no redirects, ONE attempt, a timeout, a size cap, redacted logs) and parses the answer
// with the schema the caller names. The path is given by the caller: this file knows no endpoint, so it can neither read nor send a message by itself. After a Replace the previous secret is tried once when
// the relay refuses the signature (it refuses before it does anything, so the second attempt cannot repeat an action).
import type { LaneId } from "@nichols/core";
import { relayErrorSchema, signRequest } from "@nichols/signal-wire";
import type { z } from "zod";
import { ConnectorError, isConnectorError } from "../contract/errors";
import { createHttpClient, type HttpClient, type HttpClientOptions } from "../http/client";
import { SIGNAL_BAD_ANSWER_MESSAGE, SIGNAL_MAX_RESPONSE_BYTES, SIGNAL_NO_SECRETS_MESSAGE, SIGNAL_PROVIDER, SIGNAL_TIMEOUT_MS } from "./constants";
import type { SignalSecretStore } from "./secrets";

export type SignalCallTarget = { laneId: LaneId; bridge: { url: string }; connectionId?: string };
export type SignalCall = <S extends z.ZodType>(target: SignalCallTarget, method: "GET" | "POST", path: string, payload: unknown, schema: S) => Promise<z.infer<S>>;

export type SignalCallDeps = {
  secrets: Pick<SignalSecretStore, "read">;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  http?: Pick<HttpClientOptions, "logger" | "sleep" | "random">;
};

const relayCode = (body: unknown): string | null => {
  const r = relayErrorSchema.safeParse(body);
  return r.success ? r.data.error : null;
};

export function createSignalCall(deps: SignalCallDeps): SignalCall {
  const now = deps.now ?? Date.now;
  return async function call(target, method, path, payload, schema) {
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
    for (const [i, secret] of candidates.entries()) {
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
  };
}
