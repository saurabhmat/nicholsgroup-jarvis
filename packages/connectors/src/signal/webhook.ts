// The inbound Signal webhook (T-395; docs/specs/signal.md 6.2, 7.4, 13): `POST /api/webhooks/signal`, signed by the company's bridge with its `from_bridge` secret. A dedicated handler beside the T-036
// pipeline (the bridge signs with its own scheme: method, path, company, time, nonce and the body's hash, all in @nichols/signal-wire), exactly like the Microsoft one. Steps, each refusing before the next one costs anything:
//   1. POST only (405), JSON only (415)
//   2. the RAW body is read, capped at 256 KB while streaming (413)                -- the signature covers these bytes; nothing is parsed before it verified
//   3. headers, company, time window, nonce shape (a first pass with no secret, so a bad request never costs a Vault read), then the company must be one this deployment serves
//   4. the company's `from_bridge` secrets from the Vault (the current pair and, 30 minutes after a Replace, the previous one) and the signature, constant time; the nonce is recorded only for a valid signature
//   5. the rate limit per company (429)
//   6. the batch: 1 to 50 events (400 otherwise), each event against the wire schema
//   7. the company's active Signal connections and the nonce claim in core.webhook_events (ids and a hash of the nonce, never the body)
//   8. DECIDE PER EVENT what the relay is told. The relay deletes exactly the ids listed in `accepted` and retries everything else for up to 72 hours, so every event must end listed or the whole batch must be
//      refused on purpose. Listed and DROPPED (counted, never stored): an event that fails the wire schema (its id is read from the event itself), an event of a connection that is not an active Signal
//      connection of THIS company (unknown, disconnected, or of another company), and every event when the company's policy does not keep text. Only the rest goes to `core.signal_ingest`, which stores it.
//   9. a database or Vault error answers 503 (the relay retries; ingest is idempotent per message).
// The answer is exactly `{accepted: [...]}` (the relay's schema is strict). The counts per reason go into ONE log line and the `X-Signal-Dropped` header (codes and numbers only).
// Rule 9: this route only writes rows. It sends no Inngest event, starts no AI call, sends nothing and changes no permission. Rule 6: the text is stored only by core.signal_ingest under the company's policy; nothing here keeps, logs or caches it.
import type { LaneId } from "@nichols/core";
import { LIMITS, NonceCache, eventIdSchema, eventSchema, laneCodeSchema, verifyRequest, type RelayErrorCode, type SignalEvent } from "@nichols/signal-wire";
import { connectorLog, type ConnectorLogger } from "../log/index";
import { mediaType, readRawBody } from "../webhooks/body";
import { SignalIngestRefused, SignalStoreError, type SignalIngestStore } from "./ingest-store";
import type { SignalSecretStore } from "./secrets";

/** The path the bridge signs (spec 4.3). Never taken from the request's own URL. */
export const SIGNAL_WEBHOOK_PATH = "/api/webhooks/signal";
/** Requests per company per minute (a batch is at most 50 events; a busy bridge sends a few a minute). Over it: 429, the relay retries. */
export const SIGNAL_WEBHOOK_PER_MINUTE = 120;

/** The relay's status table (services/signal-bridge/src/server.ts): the same codes, the same statuses. */
export const SIGNAL_WEBHOOK_STATUS: Record<RelayErrorCode, number> = {
  missing_header: 401,
  bad_timestamp: 401,
  stale_timestamp: 401,
  bad_nonce: 401,
  replayed_nonce: 401,
  bad_signature: 401,
  unknown_lane: 401,
  body_too_large: 413,
  wrong_lane: 403,
  unknown_connection: 404,
  bad_request: 400,
  not_found: 404,
  busy: 503,
  unavailable: 503,
  internal: 500,
};

export type DropReason = "malformed" | "unknown_connection" | "not_kept" | "inactive" | "rejected";
const REASONS: readonly DropReason[] = ["malformed", "unknown_connection", "not_kept", "inactive", "rejected"];

export interface SignalWebhookDeps {
  /** The companies this deployment serves (the lane router's list). */
  lanes: () => readonly string[];
  /** The Vault reader of `packages/connectors/src/signal/secrets.ts`. */
  secrets: Pick<SignalSecretStore, "read">;
  store: Pick<SignalIngestStore, "activeConnectionIds" | "ingest">;
  /** The cross-instance nonce record (`core.webhook_events`, keyed by the lane and the nonce): ids and a hash only. */
  nonceClaim: (laneId: LaneId, connectionId: string, nonce: string) => Promise<"process" | "duplicate" | "conflict">;
  nonceDone?: (laneId: LaneId, nonce: string, status: "enqueued" | "failed") => Promise<unknown>;
  nonces?: NonceCache;
  log?: ConnectorLogger;
  now?: () => number;
  perMinute?: number;
}

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

/** Fixed window per company, in this instance only (the signature and the database dedupe do not depend on it). */
function createLimiter(perMinute: number, now: () => number) {
  const windows = new Map<string, { start: number; n: number }>();
  return (key: string): boolean => {
    const t = now();
    const w = windows.get(key);
    if (!w || t - w.start >= 60_000) {
      if (windows.size > 256) windows.clear();
      windows.set(key, { start: t, n: 1 });
      return true;
    }
    w.n += 1;
    return w.n <= perMinute;
  };
}

/** The event's own checks that the database repeats: its id starts with the connection's id and ends with its kind. */
function consistent(e: SignalEvent): boolean {
  return e.event_id.startsWith(`${e.connection_id}:`) && e.event_id.endsWith(`:${e.kind}`);
}

export function createSignalWebhook(deps: SignalWebhookDeps): (request: Request) => Promise<Response> {
  const baseLog = deps.log ?? connectorLog;
  const log = baseLog.child({ provider: "signal" });
  const now = deps.now ?? Date.now;
  const nonces = deps.nonces ?? new NonceCache();
  const allow = createLimiter(deps.perMinute ?? SIGNAL_WEBHOOK_PER_MINUTE, now);

  const refuse = (code: RelayErrorCode, outcome: string, laneId?: LaneId): Response => {
    const status = SIGNAL_WEBHOOK_STATUS[code];
    (laneId ? log.child({ laneId }) : log)[status >= 500 ? "error" : "warn"]("signal.webhook.refused", { outcome, code });
    return reply(status, { error: code });
  };

  return async function handle(request: Request): Promise<Response> {
    if (request.method !== "POST") return reply(405, { error: "method_not_allowed" }, { allow: "POST" });
    if (mediaType(request.headers.get("content-type")) !== "application/json") return reply(415, { error: "unsupported_media_type" });

    const read = await readRawBody(request, LIMITS.bodyMaxBytes);
    if (!read.ok) return read.reason === "too_large" ? refuse("body_too_large", "too_large") : refuse("bad_request", "unreadable");
    const body = read.bytes;
    const headers = Object.fromEntries(request.headers.entries());
    const at = now();

    // First pass, no secret: header shape, time window and nonce shape are refused with their own codes before anything is read from the Vault.
    const first = verifyRequest({ method: "POST", path: SIGNAL_WEBHOOK_PATH, headers, body, secretsForLane: () => undefined, nonces, now: at });
    if (first.ok || first.code !== "unknown_lane") return refuse(first.ok ? "internal" : first.code, "pre_check");

    const lane = request.headers.get("x-signal-lane") ?? "";
    if (!laneCodeSchema.safeParse(lane).success || !deps.lanes().includes(lane)) return refuse("unknown_lane", "lane_not_served");
    const laneId = lane as LaneId;

    let secrets: Awaited<ReturnType<SignalSecretStore["read"]>>;
    try {
      secrets = await deps.secrets.read(laneId);
    } catch {
      return refuse("unavailable", "vault_unavailable", laneId);
    }
    if (secrets === null) return refuse("unavailable", "no_secrets", laneId); // not set up yet: the bridge retries (503), nothing is dropped
    const keys = [secrets.current.from.reveal(), ...(secrets.previous ? [secrets.previous.from.reveal()] : [])];
    const verdict = verifyRequest({ method: "POST", path: SIGNAL_WEBHOOK_PATH, headers, body, secretsForLane: (l) => (l === lane ? keys : undefined), nonces, now: at });
    if (!verdict.ok) return refuse(verdict.code, "signature", laneId);

    const clog = log.child({ laneId });
    if (!allow(lane)) {
      clog.warn("signal.webhook.refused", { outcome: "rate_limited", code: "rate_limited" });
      return reply(429, { error: "rate_limited" });
    }

    // The batch. A body that is not `{events: [1..50 items]}` is refused as a whole, on purpose: the relay drops it (4xx) and counts it.
    let batch: unknown[];
    try {
      const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      const keys = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : [];
      const events = keys.length === 1 && keys[0] === "events" ? (parsed as { events: unknown }).events : null;
      if (!Array.isArray(events) || events.length < 1 || events.length > LIMITS.batchMax) throw new Error("shape");
      batch = events;
    } catch {
      return refuse("bad_request", "bad_batch", laneId);
    }

    // Every event ends listed or the batch is refused: an event whose own id cannot be read cannot be listed, so one such event refuses the whole batch.
    const dropped: Record<DropReason, number> = { malformed: 0, unknown_connection: 0, not_kept: 0, inactive: 0, rejected: 0 };
    const listed = new Set<string>();
    const order: string[] = []; // the batch's own ids, in its order: the answer lists them in that order
    const valid: SignalEvent[] = [];
    for (const raw of batch) {
      const parsed = eventSchema.safeParse(raw);
      if (parsed.success && consistent(parsed.data)) {
        valid.push(parsed.data);
        order.push(parsed.data.event_id);
        continue;
      }
      const id = raw !== null && typeof raw === "object" ? eventIdSchema.safeParse((raw as { event_id?: unknown }).event_id) : null;
      if (!id?.success) return refuse("bad_request", "event_without_id", laneId);
      listed.add(id.data);
      order.push(id.data);
      dropped.malformed += 1;
    }

    try {
      const active = new Set(await deps.store.activeConnectionIds(laneId));
      // Cross-instance replay record: the nonce, per company, through the connection table's own claim. Ids and a hash of the nonce are stored; never the body.
      const anchor = [...active].sort()[0];
      const nonce = request.headers.get("x-signal-nonce") ?? "";
      let claimed = false;
      if (anchor !== undefined) {
        const claim = await deps.nonceClaim(laneId, anchor, nonce);
        if (claim !== "process") return refuse("replayed_nonce", "replayed_nonce_shared", laneId);
        claimed = true;
      }

      const groups = new Map<string, SignalEvent[]>();
      for (const e of valid) {
        if (!active.has(e.connection_id)) {
          listed.add(e.event_id);
          dropped.unknown_connection += 1;
          continue;
        }
        const g = groups.get(e.connection_id) ?? [];
        g.push(e);
        groups.set(e.connection_id, g);
      }
      const done = async (status: "enqueued" | "failed") => {
        if (!claimed) return;
        try {
          await deps.nonceDone?.(laneId, nonce, status);
        } catch {
          /* the record is only a replay guard */
        }
      };
      try {
        for (const [connectionId, events] of groups) {
          const r = await ingestGroup(deps.store, laneId, connectionId, events);
          for (const id of r.accepted) listed.add(id);
          for (const reason of REASONS) dropped[reason] += r.dropped[reason];
        }
      } catch (e) {
        await done("failed");
        throw e;
      }
      await done("enqueued");
    } catch {
      return refuse("unavailable", "store_unavailable", laneId);
    }

    const counts = Object.fromEntries(REASONS.map((r) => [r, dropped[r]]));
    clog.info("signal.webhook.done", { outcome: "ok", events: batch.length, accepted: listed.size, ...counts });
    const header = REASONS.filter((r) => dropped[r] > 0).map((r) => `${r}=${String(dropped[r])}`).join(",");
    const accepted = [...new Set(order)].filter((id) => listed.has(id));
    return reply(200, { accepted }, header ? { "x-signal-dropped": header } : {});
  };
}

type GroupResult = { accepted: string[]; dropped: Record<DropReason, number> };

/**
 * One connection's events through `core.signal_ingest`. The database refuses a whole batch for one bad event, so a refusal falls back to one event at a time: the bad ones are dropped (listed, counted),
 * the others are stored. When EVERY single attempt fails with a store error the database is down: that is thrown (503), nothing is dropped.
 */
async function ingestGroup(store: Pick<SignalIngestStore, "ingest">, laneId: LaneId, connectionId: string, events: SignalEvent[]): Promise<GroupResult> {
  const none = (): Record<DropReason, number> => ({ malformed: 0, unknown_connection: 0, not_kept: 0, inactive: 0, rejected: 0 });
  const ids = events.map((e) => e.event_id);
  try {
    const r = await store.ingest(laneId, connectionId, events);
    if (r.status === "not_kept") return { accepted: ids, dropped: { ...none(), not_kept: events.length } };
    const back = new Set(r.accepted);
    return { accepted: ids.filter((id) => back.has(id)), dropped: none() };
  } catch (e) {
    if (e instanceof SignalIngestRefused && e.reason === "inactive") return { accepted: ids, dropped: { ...none(), inactive: events.length } };
    if (events.length === 1) {
      if (e instanceof SignalIngestRefused) return { accepted: ids, dropped: { ...none(), malformed: 1 } };
      throw e;
    }
  }
  const out: GroupResult = { accepted: [], dropped: none() };
  let storeErrors = 0;
  for (const event of events) {
    try {
      const r = await store.ingest(laneId, connectionId, [event]);
      out.accepted.push(event.event_id);
      if (r.status === "not_kept") out.dropped.not_kept += 1;
    } catch (e) {
      if (e instanceof SignalIngestRefused) {
        out.accepted.push(event.event_id);
        out.dropped[e.reason === "inactive" ? "inactive" : "malformed"] += 1;
      } else if (e instanceof SignalStoreError) {
        storeErrors += 1;
        out.accepted.push(event.event_id);
        out.dropped.rejected += 1;
      } else throw e;
    }
  }
  if (storeErrors === events.length) throw new SignalStoreError();
  return out;
}
