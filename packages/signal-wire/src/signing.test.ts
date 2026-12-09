import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { HEADERS, NONCE_TTL_MS, NonceCache, SECRET_MIN_LENGTH, WINDOW_MS, canonicalString, generateNonce, generateSecret, signRequest, verifyRequest } from "./signing";

const NOW = 1_800_000_000_000;
const LANE = "ALPHA";
const secretA = generateSecret();
const secretB = generateSecret();
const BODY = JSON.stringify({ connection_id: "11111111-1111-4111-8111-111111111111" });

const lower = (h: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
function signed(over: { secret?: string; now?: number; nonce?: string; lane?: string; body?: string; path?: string; method?: string } = {}) {
  const body = over.body ?? BODY;
  const headers = signRequest({ secret: over.secret ?? secretA, method: over.method ?? "POST", path: over.path ?? "/v1/contacts", lane: over.lane ?? LANE, body, now: over.now ?? NOW, nonce: over.nonce });
  return { headers: lower(headers), body };
}
const verify = (req: { headers: Record<string, string | string[] | undefined>; body: string }, over: { nonces?: NonceCache; now?: number; secrets?: readonly string[]; path?: string; method?: string } = {}) =>
  verifyRequest({
    method: over.method ?? "POST",
    path: over.path ?? "/v1/contacts",
    headers: req.headers,
    body: req.body,
    secretsForLane: (lane) => (lane === LANE ? (over.secrets ?? [secretA]) : undefined),
    nonces: over.nonces ?? new NonceCache(),
    now: over.now ?? NOW,
  });

describe("signing", () => {
  it("generates 32-byte base64url secrets and 16-byte nonces", () => {
    expect(Buffer.from(generateSecret(), "base64url")).toHaveLength(32);
    expect(Buffer.from(generateNonce(), "base64url")).toHaveLength(16);
    expect(generateSecret().length).toBeGreaterThanOrEqual(SECRET_MIN_LENGTH);
  });

  it("accepts a correctly signed request and returns the lane", () => {
    expect(verify(signed())).toEqual({ ok: true, lane: LANE });
  });

  it("the canonical string is method, path, lane, timestamp, nonce and the body hash", () => {
    const c = canonicalString({ method: "post", path: "/v1/send", lane: LANE, timestamp: "5", nonce: "n", body: "" });
    expect(c.split("\n")).toEqual(["POST", "/v1/send", LANE, "5", "n", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"]);
  });

  it("refuses a request without one of the four headers (missing_header)", () => {
    for (const name of Object.values(HEADERS)) {
      const req = signed();
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k !== name));
      expect(verify({ ...req, headers })).toEqual({ ok: false, code: "missing_header" });
    }
  });

  it("refuses a signature made with another company's secret (bad_signature)", () => {
    expect(verify(signed({ secret: secretB }))).toEqual({ ok: false, code: "bad_signature" });
  });

  it("refuses a lane the relay has no secrets for (unknown_lane)", () => {
    expect(verify(signed({ lane: "OTHER" }))).toEqual({ ok: false, code: "unknown_lane" });
    const req = signed();
    req.headers[HEADERS.lane] = "bad lane!";
    expect(verify(req)).toEqual({ ok: false, code: "unknown_lane" });
  });

  it("a signature for lane A does not pass when the lane header says B (the lane is signed)", () => {
    const req = signed();
    req.headers[HEADERS.lane] = "OTHER";
    expect(verify(req, { secrets: [secretA] }).ok).toBe(false);
  });

  it("refuses a request older than 60 s and one more than 60 s ahead (stale_timestamp), accepts the edge", () => {
    expect(verify(signed({ now: NOW - WINDOW_MS - 1 }))).toEqual({ ok: false, code: "stale_timestamp" });
    expect(verify(signed({ now: NOW + WINDOW_MS + 1 }))).toEqual({ ok: false, code: "stale_timestamp" });
    expect(verify(signed({ now: NOW - WINDOW_MS })).ok).toBe(true);
    expect(verify(signed({ now: NOW + WINDOW_MS })).ok).toBe(true);
  });

  it("refuses a timestamp that is not digits (bad_timestamp)", () => {
    for (const bad of ["abc", "-5", "1.5", "", "1e12", "99999999999999999999"]) {
      const req = signed();
      req.headers[HEADERS.timestamp] = bad;
      expect(verify(req)).toEqual({ ok: false, code: "bad_timestamp" });
    }
  });

  it("refuses a nonce of the wrong shape (bad_nonce)", () => {
    expect(verify(signed({ nonce: "short" }))).toEqual({ ok: false, code: "bad_nonce" });
    expect(verify(signed({ nonce: "a".repeat(40) }))).toEqual({ ok: false, code: "bad_nonce" });
  });

  it("refuses a repeated nonce (replayed_nonce) and accepts it again after 120 s", () => {
    const nonces = new NonceCache();
    const nonce = generateNonce();
    expect(verify(signed({ nonce }), { nonces }).ok).toBe(true);
    expect(verify(signed({ nonce }), { nonces })).toEqual({ ok: false, code: "replayed_nonce" });
    // 121 s later the nonce is forgotten, but the same timestamp is now outside the window, so a replay still fails
    expect(verify(signed({ nonce }), { nonces, now: NOW + NONCE_TTL_MS + 1 })).toEqual({ ok: false, code: "stale_timestamp" });
    expect(verify(signed({ nonce, now: NOW + NONCE_TTL_MS + 1 }), { nonces, now: NOW + NONCE_TTL_MS + 1 }).ok).toBe(true);
  });

  it("the same nonce in two companies is two nonces", () => {
    const nonces = new NonceCache();
    const nonce = generateNonce();
    const other = generateSecret();
    expect(verify(signed({ nonce }), { nonces }).ok).toBe(true);
    const r = verifyRequest({ method: "POST", path: "/v1/contacts", headers: signed({ nonce, lane: "BETA", secret: other }).headers, body: BODY, secretsForLane: (l) => (l === "BETA" ? [other] : undefined), nonces, now: NOW });
    expect(r.ok).toBe(true);
  });

  it("does not record the nonce of a request whose signature failed (an unsigned sender cannot fill the cache)", () => {
    const nonces = new NonceCache();
    for (let i = 0; i < 20; i += 1) verify(signed({ secret: secretB }), { nonces });
    expect(nonces.size).toBe(0);
  });

  it("a full nonce cache refuses new nonces (busy) instead of evicting", () => {
    const nonces = new NonceCache(NONCE_TTL_MS, 2);
    expect(verify(signed(), { nonces }).ok).toBe(true);
    expect(verify(signed(), { nonces }).ok).toBe(true);
    expect(verify(signed(), { nonces })).toEqual({ ok: false, code: "busy" });
  });

  it("refuses a changed body, path or method (bad_signature)", () => {
    expect(verify({ ...signed(), body: `${BODY} ` })).toEqual({ ok: false, code: "bad_signature" });
    expect(verify(signed(), { path: "/v1/groups" })).toEqual({ ok: false, code: "bad_signature" });
    expect(verify(signed(), { method: "GET" })).toEqual({ ok: false, code: "bad_signature" });
  });

  it("refuses a malformed signature without comparing (bad_signature): not hex, wrong length, upper case", () => {
    for (const bad of ["zz", "ab", "A".repeat(64), "0".repeat(63)]) {
      const req = signed();
      req.headers[HEADERS.signature] = bad;
      expect(verify(req)).toEqual({ ok: false, code: "bad_signature" });
    }
  });

  it("refuses a body over 256 KB before anything else (body_too_large)", () => {
    const big = "x".repeat(256 * 1024 + 1);
    expect(verify(signed({ body: big }))).toEqual({ ok: false, code: "body_too_large" });
    expect(verify({ headers: {}, body: big })).toEqual({ ok: false, code: "body_too_large" });
    expect(verify(signed({ body: "x".repeat(256 * 1024) })).ok).toBe(true);
  });

  it("accepts the old secret during a rotation and the new one, and refuses a third", () => {
    const next = generateSecret();
    expect(verify(signed({ secret: secretA }), { secrets: [next, secretA] }).ok).toBe(true);
    expect(verify(signed({ secret: next }), { secrets: [next, secretA] }).ok).toBe(true);
    expect(verify(signed({ secret: secretB }), { secrets: [next, secretA] }).ok).toBe(false);
  });

  it("refuses to sign with a short secret or a bad lane, with a code and not the secret in the message", () => {
    const weak = randomBytes(4).toString("hex");
    let message = "";
    try {
      signRequest({ secret: weak, method: "POST", path: "/v1/x", lane: LANE, body: "" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe("signal_wire: secret_too_short");
    expect(message).not.toContain(weak);
    expect(() => signRequest({ secret: secretA, method: "POST", path: "/v1/x", lane: "a b", body: "" })).toThrow("signal_wire: bad_lane");
  });

  it("an empty body (health) signs and verifies", () => {
    const body = "";
    const headers = lower(signRequest({ secret: secretA, method: "GET", path: "/v1/health", lane: LANE, body, now: NOW }));
    expect(verify({ headers, body }, { path: "/v1/health", method: "GET" }).ok).toBe(true);
  });

  it("refusals never contain the secret, the signature or the body", () => {
    const req = signed({ secret: secretB });
    const result = JSON.stringify(verify(req));
    expect(result).not.toContain(secretA);
    expect(result).not.toContain(secretB);
    expect(result).not.toContain(req.headers[HEADERS.signature]);
    expect(result).not.toContain("connection_id");
  });
});
