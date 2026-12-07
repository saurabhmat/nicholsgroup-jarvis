// The HTTP client for Monday (T-378; spec 6.1 `http.ts`): the shared connector client with the Monday host allow-list in front, ONE exact path (`/v2`), POST only, and a closed table of query texts. The
// host check runs when the client is built, before any token is read or request is made, so a base URL or a path from data can never move a Monday token anywhere else.
//   - `retry: false` and `maxRetries: 0`: a read is never retried by the client (every request counts against Monday's daily allowance, and the page waits for `retryAt`, spec 7.4, 7.5).
//   - A 429 body is read by `monday429Fetch` (below) only to learn the code and the wait times (`retry_in_seconds`, `Retry-After`, `RateLimit`); the answer handed on is a bodyless 429 with the largest wait as `Retry-After`.
//   - Monday's `Authorization` header carries the personal token as is (no `Bearer`); it is set here from a SecretValue and appears in no log, error, URL or prompt.
import { ConnectorError } from "../contract/errors";
import { createHttpClient, type HttpClient, type HttpClientOptions } from "../http/client";
import { MONDAY_API_BASE, MONDAY_API_PATH, MONDAY_MAX_RESPONSE_BYTES, MONDAY_PROVIDER, MONDAY_TIMEOUT_MS } from "./constants";
import { parseMondayErrors, safeCode, waitSeconds } from "./errors";

export type MondayFetchCapture = { code: string | null; retryIn: number | null; daily: boolean; /** The `Retry-After` and `RateLimit` headers of the last response of any status (a rate error can sit in a 200 answer). */ retryAfterHeader?: string | null; rateLimitHeader?: string | null };

/** `fetch` wrapped so that a 429's body and headers are folded into a bodyless 429 with `Retry-After`, and the code is recorded in `capture` (one capture per request). */
export function monday429Fetch(capture: MondayFetchCapture, inner?: typeof fetch): typeof fetch {
  // `no-store`: nothing of Monday (names, values, comments) may enter Next's data cache (rule 6, spec 7.2).
  const base: typeof fetch = inner ?? ((input, init) => globalThis.fetch(input, { ...init, cache: "no-store" } as RequestInit));
  return async (input, init) => {
    const res = await base(input, init);
    capture.retryAfterHeader = res.headers.get("retry-after");
    capture.rateLimitHeader = res.headers.get("ratelimit");
    if (res.status !== 429) return res;
    let body: unknown = null;
    try {
      const text = (await res.text()).slice(0, 65_536);
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    const items = parseMondayErrors(body);
    const first = items[0];
    capture.code = first?.code ?? (typeof (body as { error_code?: unknown } | null)?.error_code === "string" ? safeCode((body as { error_code: string }).error_code) : null);
    capture.daily = items.some((i) => i.class === "daily");
    capture.retryIn = items.reduce<number | null>((m, i) => (i.retryIn === null ? m : m === null ? i.retryIn : Math.max(m, i.retryIn)), null);
    const wait = waitSeconds({ retryIn: [capture.retryIn], retryAfterHeader: res.headers.get("retry-after"), rateLimitHeader: res.headers.get("ratelimit") });
    return new Response(null, { status: 429, headers: { "retry-after": String(wait) } });
  };
}

/** The base URL is the constant Monday host (not an option: a base URL from data can never reach this client). The returned client sends POST to `/v2` only. */
export function createMondayHttp(options: Omit<HttpClientOptions, "provider" | "errorCode" | "baseUrl" | "maxRetries" | "fetch">, capture: MondayFetchCapture, inner?: typeof fetch): HttpClient {
  const client = createHttpClient({
    ...options,
    baseUrl: MONDAY_API_BASE,
    provider: MONDAY_PROVIDER,
    maxRetries: 0,
    timeoutMs: options.timeoutMs ?? MONDAY_TIMEOUT_MS,
    maxResponseBytes: options.maxResponseBytes ?? MONDAY_MAX_RESPONSE_BYTES,
    fetch: monday429Fetch(capture, inner),
    errorCode: (body) => parseMondayErrors(body)[0]?.code,
  });
  return {
    request(req) {
      if (req.method !== "POST" || req.path !== MONDAY_API_PATH) throw new ConnectorError({ kind: "invalid_input", message: "Path is not an allowed Monday path" });
      return client.request(req);
    },
  };
}
