// The Monday READ client (T-378; spec 6.1, 6.5, 7.5): POST of one fixed query text (`./queries.ts`) to `/v2`, for a named lane and connection. Same freshness rules as the other connectors:
//   - the guard runs FIRST (a refused call reads no token and sends no request);
//   - the token is read from the Vault for this one call (`getToken`), set as the `Authorization` header and never kept;
//   - no automatic retry of any kind; every request is counted through `opts.meter` (a refused request counts too, spec 7.5);
//   - every failure leaves as a ConnectorError with a FIXED message, the code Monday gave (a short identifier), the HTTP status and `retry_after_seconds`; Monday's message text is never used;
//   - an error inside an HTTP 200 body is classified too (`errors[].extensions.code`); a partial answer (`data` next to `errors`) is returned with its error codes so that the reader can attribute them per board.
// A 401 (or a token Monday calls invalid) marks the connection `reconnect_required` through the shared recorder; a 403 on a request that is not about one board does the same (spec 6.5).
import type { LaneId } from "@nichols/core";
import { ConnectorError, isConnectorError, toConnectorError } from "../contract/errors";
import { assertLaneBound } from "../contract/lane-bound";
import { isProviderApiError, type ApiErrorSink } from "../error-log/sink";
import type { HttpClientOptions } from "../http/client";
import type { ConnectorLogger } from "../log/index";
import type { OnReconnectRequired } from "../quickbooks/reconnect";
import type { SecretValue } from "../vault/secret";
import type { TokenVault } from "../vault/tokens";
import { MONDAY_API_PATH, MONDAY_API_VERSION, MONDAY_MESSAGES } from "./constants";
import { MONDAY_UNREADABLE_CODE, firstFatal, isDailyLimit, parseMondayErrors, safeCode, secondsToMidnightUtc, waitSeconds, type MondayErrorItem } from "./errors";
import type { GuardedMondayConnection, MondayGuard } from "./guard";
import { createMondayHttp, type MondayFetchCapture } from "./http";
import { MONDAY_QUERIES, type MondayOperation } from "./queries";

export type MondayAnswer = { data: Record<string, unknown>; errors: readonly MondayErrorItem[] };
export type MondayCallOptions = {
  signal?: AbortSignal;
  /** Called once for every request sent, before it goes out (the caller counts calls against the daily budget). */
  meter?: () => void;
  /** The error belongs to one board or item: a 403 is then a per-board refusal and does NOT end the connection. */
  scoped?: boolean;
};

export interface MondayApi<Op extends string = MondayOperation> {
  query(laneId: LaneId, conn: unknown, op: Op, variables: Record<string, unknown>, opts?: MondayCallOptions): Promise<MondayAnswer>;
  /**
   * The connect flow's check (spec 6.4): `me` with a token that is not stored yet, so there is no connection to guard. The value is used for this one request only; a failure is classified like any other
   * (fixed message) and recorded nowhere (there is no connection row to record it on).
   */
  checkToken(laneId: LaneId, token: SecretValue, opts?: Pick<MondayCallOptions, "signal" | "meter">): Promise<MondayAnswer>;
}

export type MondayApiDeps<Op extends string = MondayOperation> = {
  guard: MondayGuard;
  vault: Pick<TokenVault, "getToken">;
  logger?: ConnectorLogger;
  errors?: ApiErrorSink;
  onReconnectRequired?: OnReconnectRequired;
  /** Test hook: extra HTTP client options (a clock). It can never replace the base URL. */
  httpOptions?: Partial<Pick<HttpClientOptions, "timeoutMs" | "now" | "sleep">>;
  /** Test hook: the `fetch` under the 429 wrapper (default: the global one, which tests intercept with MSW). */
  fetch?: typeof fetch;
  now?: () => number;
};

const fail = (kind: ConnectorError["info"]["kind"], message: string, extra: { http_status?: number | null; code?: string | null; retry?: number | null } = {}) =>
  new ConnectorError({ kind, message, endpoint: MONDAY_API_PATH, http_status: extra.http_status ?? null, provider_error_code: extra.code ?? null, retry_after_seconds: extra.retry ?? null });

/** The READ client: the closed table of query texts (`./queries.ts`). It cannot be given another table. */
export function createMondayApi(deps: MondayApiDeps<MondayOperation>): MondayApi<MondayOperation> {
  return createMondayApiFor(deps, MONDAY_QUERIES);
}

/**
 * The factory over a closed table of request texts. A RESTRICTED NAME (lint + write-boundary.test.ts): only this file and the write client (`./write-client.ts`, which passes the mutation table) may name it, so
 * there is exactly one way to build a client that can write. A name outside the table is refused before the guard and any token read. The texts are fixed constants: nothing from data ever becomes
 * query text, only variables.
 */
export function createMondayApiFor<Op extends string>(deps: MondayApiDeps<Op>, tableOf: Readonly<Record<Op, string>>): MondayApi<Op> {
  const table = tableOf as Readonly<Record<string, string>>;
  const now = deps.now ?? Date.now;

  /** The ConnectorError for a classified error item (fixed message). */
  function toError(item: MondayErrorItem, httpStatus: number | null, wait: number, scoped: boolean): ConnectorError {
    const code = item.code;
    switch (item.class) {
      case "auth":
        return fail("reconnect_required", MONDAY_MESSAGES.reconnect_required, { http_status: httpStatus ?? 401, code });
      case "denied":
        // Not about one board: the token's user may not use the API at all (or the token was cut back): the connection needs attention.
        return scoped ? fail("forbidden", MONDAY_MESSAGES.forbidden, { http_status: 403, code }) : fail("reconnect_required", MONDAY_MESSAGES.reconnect_required, { http_status: 403, code });
      case "not_found":
        return fail("not_found", MONDAY_MESSAGES.not_found, { http_status: httpStatus ?? 404, code });
      case "daily":
        return fail("rate_limited", MONDAY_MESSAGES.daily_limit, { http_status: httpStatus ?? 200, code: code ?? "DAILY_LIMIT_EXCEEDED", retry: secondsToMidnightUtc(now()) });
      case "rate":
        return fail("rate_limited", MONDAY_MESSAGES.rate_limited, { http_status: httpStatus ?? 200, code, retry: wait });
      case "complexity":
        return fail("provider_error", MONDAY_MESSAGES.complexity, { http_status: httpStatus ?? 200, code });
      case "transient":
        return fail("transient", MONDAY_MESSAGES.transient, { http_status: httpStatus ?? 200, code });
      case "version":
      default:
        return fail("provider_error", MONDAY_MESSAGES.provider_error, { http_status: httpStatus ?? 200, code });
    }
  }

  /** One request with a token in hand. `g` is the guarded connection (errors are recorded on it), or null for the connect check. */
  async function run(laneId: LaneId, g: GuardedMondayConnection | null, token: SecretValue, op: string, variables: Record<string, unknown>, opts: MondayCallOptions): Promise<MondayAnswer> {
    {
      const text = Object.hasOwn(table, op) ? table[op] : undefined;
      if (text === undefined) throw new ConnectorError({ kind: "invalid_input", message: "This Monday operation is not allowed" });
      const capture: MondayFetchCapture = { code: null, retryIn: null, daily: false };
      const http = createMondayHttp(
        { ...deps.httpOptions, laneId, ...(g ? { connectionId: g.conn.id } : {}), ...(deps.logger ? { logger: deps.logger } : {}) },
        capture,
        deps.fetch,
      );
      const record = async (e: ConnectorError) => {
        const info = e.toJSON();
        if (g && isProviderApiError(info)) await deps.errors?.record(laneId, g.conn, info);
      };
      let error: ConnectorError | null = null;
      let body: unknown;
      let status = 200;
      try {
        if (opts.signal?.aborted) throw fail("timeout", MONDAY_MESSAGES.transient); // the fetch was stopped: nothing is sent and nothing is counted
        opts.meter?.();
        const res = await http.request<unknown>({
          method: "POST",
          path: MONDAY_API_PATH,
          headers: { "api-version": MONDAY_API_VERSION, authorization: token.reveal() },
          body: { query: text, variables },
          retry: false,
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
        body = res.data;
        status = res.status;
      } catch (e) {
        if (!isConnectorError(e)) throw toConnectorError(e);
        const info = e.info;
        const code = safeCode(info.provider_error_code) ?? capture.code;
        const st = info.http_status;
        if (st === 401 || st === 403) error = fail("reconnect_required", MONDAY_MESSAGES.reconnect_required, { http_status: st, code });
        else if (st === 429) {
          const wait = waitSeconds({ retryIn: [info.retry_after_seconds, capture.retryIn] });
          error = capture.daily || isDailyLimit(code)
            ? fail("rate_limited", MONDAY_MESSAGES.daily_limit, { http_status: 429, code: code ?? "DAILY_LIMIT_EXCEEDED", retry: secondsToMidnightUtc(now()) })
            : fail("rate_limited", MONDAY_MESSAGES.rate_limited, { http_status: 429, code, retry: wait });
        } else if (info.kind === "transient" || info.kind === "timeout" || (st !== null && st >= 500)) error = fail("transient", MONDAY_MESSAGES.transient, { http_status: st, code });
        else if (st === null && info.kind === "invalid_input") throw e; // our own refusal (a header the client would not send), nothing reached Monday
        else if (st === 404) error = fail("not_found", MONDAY_MESSAGES.not_found, { http_status: st, code });
        // A success status whose body could not be read (not JSON, empty, too large): Monday may have applied a write. Its own code, so a writer never reads it as a refusal (T-381 A1).
        else if (st !== null && st >= 200 && st < 300) error = fail("provider_error", MONDAY_MESSAGES.provider_error, { http_status: st, code: MONDAY_UNREADABLE_CODE });
        else error = fail("provider_error", MONDAY_MESSAGES.provider_error, { http_status: st, code });
      }
      if (error === null) {
        // HTTP 200 (or another success status): look inside the body.
        const items = parseMondayErrors(body);
        const data = typeof body === "object" && body !== null && typeof (body as { data?: unknown }).data === "object" && (body as { data?: unknown }).data !== null ? ((body as { data: Record<string, unknown> }).data) : {};
        if (typeof body !== "object" || body === null) error = fail("provider_error", MONDAY_MESSAGES.provider_error, { http_status: status, code: MONDAY_UNREADABLE_CODE });
        else if (items.length > 0) {
          const fatal = firstFatal(items);
          const hasData = Object.values(data).some((v) => v !== null && v !== undefined);
          if (fatal) error = toError(fatal, status, waitSeconds({ retryIn: items.map((i) => i.retryIn), retryAfterHeader: capture.retryAfterHeader ?? null, rateLimitHeader: capture.rateLimitHeader ?? null }), opts.scoped === true);
          else if (!hasData) error = toError(items[0] as MondayErrorItem, status, 0, opts.scoped === true);
        }
        if (error === null) return { data, errors: items };
      }
      if (g && error.info.kind === "reconnect_required") await deps.onReconnectRequired?.(laneId, g.conn, error.info);
      await record(error);
      throw error;
    }
  }

  return {
    async query(laneId, conn, op, variables, opts = {}) {
      if (typeof op !== "string" || !Object.hasOwn(table, op)) throw new ConnectorError({ kind: "invalid_input", message: "This Monday operation is not allowed" });
      assertLaneBound(laneId, conn);
      const g = await deps.guard(laneId, conn); // before any token read
      const token = await deps.vault.getToken(laneId, g.conn);
      return run(laneId, g, token, op, variables, opts);
    },
    async checkToken(laneId, token, opts = {}) {
      return run(laneId, null, token, "me", {}, opts);
    },
  };
}
