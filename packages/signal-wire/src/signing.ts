// Portal <-> relay authentication (docs/specs/signal.md 4.3).
//   signature = HMAC-SHA256(secret, method \n path \n lane \n timestamp \n nonce \n sha256(body)), hex
//   headers: X-Signal-Signature, X-Signal-Lane, X-Signal-Timestamp (ms), X-Signal-Nonce (16 random bytes, base64url)
// Accepted within +-60 s; each nonce once (kept 120 s); compared in constant time; bodies at most 256 KB.
// Errors carry codes only: no secret, signature, body or number is ever put into a result or a thrown message.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { LIMITS, type RelayErrorCode } from "./schemas";

export const HEADERS = {
  signature: "x-signal-signature",
  lane: "x-signal-lane",
  timestamp: "x-signal-timestamp",
  nonce: "x-signal-nonce",
} as const;

/** the window either side of the receiver's clock */
export const WINDOW_MS = 60_000;
/** how long a nonce is remembered (twice the window, so a replay at the edge of the window is still caught) */
export const NONCE_TTL_MS = 120_000;
/** a secret is 32 random bytes, base64url (43 characters); anything shorter is refused */
export const SECRET_MIN_LENGTH = 32;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
const LANE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SIG_RE = /^[0-9a-f]{64}$/;

export type SignalAuthHeaders = {
  "X-Signal-Signature": string;
  "X-Signal-Lane": string;
  "X-Signal-Timestamp": string;
  "X-Signal-Nonce": string;
};

/** A new secret: 32 random bytes as base64url. Printed once by `relay pair`, then only in the Vault and the bridge file. */
export function generateSecret(): string {
  return randomBytes(32).toString("base64url");
}
export function generateNonce(): string {
  return randomBytes(16).toString("base64url");
}

const bodyBytes = (body: string | Uint8Array): Buffer => (typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body));

export function canonicalString(input: { method: string; path: string; lane: string; timestamp: string; nonce: string; body: string | Uint8Array }): string {
  const bodyHash = createHash("sha256").update(bodyBytes(input.body)).digest("hex");
  return [input.method.toUpperCase(), input.path, input.lane, input.timestamp, input.nonce, bodyHash].join("\n");
}

export function computeSignature(secret: string, canonical: string): string {
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

/** Signs one request. `now` and `nonce` are injectable for tests. */
export function signRequest(input: {
  secret: string;
  method: string;
  path: string;
  lane: string;
  body: string | Uint8Array;
  now?: number;
  nonce?: string;
}): SignalAuthHeaders {
  if (input.secret.length < SECRET_MIN_LENGTH) throw new Error("signal_wire: secret_too_short");
  if (!LANE_RE.test(input.lane)) throw new Error("signal_wire: bad_lane");
  const timestamp = String(input.now ?? Date.now());
  const nonce = input.nonce ?? generateNonce();
  const signature = computeSignature(input.secret, canonicalString({ ...input, timestamp, nonce }));
  return { "X-Signal-Signature": signature, "X-Signal-Lane": input.lane, "X-Signal-Timestamp": timestamp, "X-Signal-Nonce": nonce };
}

/**
 * Nonces seen in the last NONCE_TTL_MS. A nonce is recorded only AFTER its signature verified, so an unsigned sender
 * cannot fill the cache. Keyed by lane + nonce. At `max` live entries a new nonce is refused (`busy`), not evicted:
 * evicting would let a replay through.
 */
export class NonceCache {
  private readonly seen = new Map<string, number>();
  constructor(
    private readonly ttlMs: number = NONCE_TTL_MS,
    private readonly max: number = 10_000,
  ) {}

  /** "ok" (recorded), "replayed", or "full" */
  check(lane: string, nonce: string, now: number): "ok" | "replayed" | "full" {
    this.sweep(now);
    const key = `${lane}\n${nonce}`;
    if (this.seen.has(key)) return "replayed";
    if (this.seen.size >= this.max) return "full";
    this.seen.set(key, now + this.ttlMs);
    return "ok";
  }

  get size(): number {
    return this.seen.size;
  }

  private sweep(now: number): void {
    for (const [key, expires] of this.seen) {
      if (expires <= now) this.seen.delete(key);
      else break; // entries are inserted in time order, so the first live one ends the sweep
    }
  }
}

export type VerifyInput = {
  method: string;
  /** the URL path without a query string */
  path: string;
  /** header values by lower-case name (as node:http gives them) */
  headers: Record<string, string | string[] | undefined>;
  body: string | Uint8Array;
  /** the secrets valid for a company: the current one, and the previous one for 10 minutes after a rotation */
  secretsForLane: (lane: string) => readonly string[] | undefined;
  nonces: NonceCache;
  now?: number;
};
export type VerifyResult = { ok: true; lane: string } | { ok: false; code: RelayErrorCode };

const one = (v: string | string[] | undefined): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * Checks a request in this order, each refusal with its own code and none reading further than it must:
 * body size, headers, lane, timestamp window, nonce shape, signature (constant time, against every valid secret of
 * the company), and last the nonce replay check (recorded only for a valid signature).
 */
export function verifyRequest(input: VerifyInput): VerifyResult {
  const now = input.now ?? Date.now();
  const body = bodyBytes(input.body);
  if (body.length > LIMITS.bodyMaxBytes) return { ok: false, code: "body_too_large" };

  const signature = one(input.headers[HEADERS.signature]);
  const lane = one(input.headers[HEADERS.lane]);
  const timestamp = one(input.headers[HEADERS.timestamp]);
  const nonce = one(input.headers[HEADERS.nonce]);
  if (signature === undefined || lane === undefined || timestamp === undefined || nonce === undefined) return { ok: false, code: "missing_header" };

  if (!LANE_RE.test(lane)) return { ok: false, code: "unknown_lane" };
  if (!/^[0-9]{1,16}$/.test(timestamp)) return { ok: false, code: "bad_timestamp" };
  const ts = Number(timestamp);
  if (!Number.isSafeInteger(ts)) return { ok: false, code: "bad_timestamp" };
  if (Math.abs(now - ts) > WINDOW_MS) return { ok: false, code: "stale_timestamp" };
  if (!NONCE_RE.test(nonce)) return { ok: false, code: "bad_nonce" };

  const secrets = input.secretsForLane(lane);
  if (secrets === undefined || secrets.length === 0) return { ok: false, code: "unknown_lane" };
  if (!SIG_RE.test(signature)) return { ok: false, code: "bad_signature" };

  const canonical = canonicalString({ method: input.method, path: input.path, lane, timestamp, nonce, body });
  const given = Buffer.from(signature, "hex");
  let match = false;
  for (const secret of secrets) {
    const expected = Buffer.from(computeSignature(secret, canonical), "hex");
    // equal length by construction (64 hex characters each side); no early exit on a match so the time does not tell which secret matched
    if (expected.length === given.length && timingSafeEqual(expected, given)) match = true;
  }
  if (!match) return { ok: false, code: "bad_signature" };

  const seen = input.nonces.check(lane, nonce, now);
  if (seen === "replayed") return { ok: false, code: "replayed_nonce" };
  if (seen === "full") return { ok: false, code: "busy" };
  return { ok: true, lane };
}
