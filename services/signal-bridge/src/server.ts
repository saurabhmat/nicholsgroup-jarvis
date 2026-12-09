// The relay's HTTP server on `node:http` (spec 4.3, 6.1). Every /v1/* request is checked (size, headers, company, window,
// signature, nonce) before anything else happens; `GET /healthz` is the only unsigned path and gives no details. No Host
// check here: the platform's health check comes with its own Host header (the local-Host rule is for requests TO signal-cli).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { LIMITS, NonceCache, verifyRequest, type RelayErrorCode } from "@nichols/signal-wire";
import type { Scheduler } from "./clock";
import type { Config } from "./config";
import type { Logger } from "./log";
import { Relay, RelayError } from "./relay";

const STATUS: Record<RelayErrorCode, number> = {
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

export type ServerOptions = {
  config: Config;
  relay: Relay;
  clock: Scheduler;
  log: Logger;
  /** the answer of GET /healthz: true = 200 ok, false = 503 */
  healthy: () => Promise<boolean>;
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
  res.end(text);
}
const fail = (res: ServerResponse, code: RelayErrorCode, status = STATUS[code]): void => sendJson(res, status, { error: code });

/** Reads at most `max` bytes; `null` when the body is larger (the rest is not read). */
function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: Buffer | null): void => {
      if (done) return;
      done = true;
      resolve(v);
    };
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        chunks.length = 0;
        finish(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => finish(Buffer.concat(chunks)));
    req.on("error", () => finish(null));
    req.on("close", () => finish(Buffer.concat(chunks)));
  });
}

export function createRelayServer(o: ServerOptions): Server {
  const nonces = new NonceCache();
  const secretsFor = (lane: string): readonly string[] | undefined => {
    const s = o.config.lanes.get(lane);
    return s === undefined ? undefined : [s.toBridge];
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    if (path === "/healthz") {
      if (req.method !== "GET") return fail(res, "not_found");
      let ok = false;
      try {
        ok = await o.healthy();
      } catch {
        ok = false;
      }
      res.writeHead(ok ? 200 : 503, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
      res.end(ok ? "ok" : "unavailable");
      return;
    }
    if (!path.startsWith("/v1/")) return fail(res, "not_found");

    const body = await readBody(req, LIMITS.bodyMaxBytes);
    if (body === null) {
      res.setHeader("Connection", "close");
      return fail(res, "body_too_large");
    }
    const v = verifyRequest({
      method: req.method ?? "",
      path,
      headers: req.headers,
      body,
      secretsForLane: secretsFor,
      nonces,
      now: o.clock.now(),
    });
    if (!v.ok) {
      o.log.warn("request_refused", { code: v.code });
      return fail(res, v.code, v.code === "busy" ? 503 : undefined);
    }
    const lane = v.lane;
    try {
      let parsed: unknown = undefined;
      if (req.method === "POST") {
        try {
          parsed = body.length === 0 ? undefined : JSON.parse(body.toString("utf8"));
        } catch {
          throw new RelayError(400, "bad_request");
        }
      } else if (body.length !== 0) {
        throw new RelayError(400, "bad_request");
      }
      const route = `${req.method} ${path}`;
      let answer: unknown;
      switch (route) {
        case "POST /v1/link/start":
          answer = await o.relay.linkStart(lane, parsed);
          break;
        case "POST /v1/link/status":
          answer = o.relay.linkStatus(lane, parsed);
          break;
        case "POST /v1/send":
          answer = await o.relay.send(lane, parsed);
          break;
        case "POST /v1/sent/lookup":
          answer = o.relay.sentLookup(lane, parsed);
          break;
        case "POST /v1/contacts":
          answer = await o.relay.contacts(lane, parsed);
          break;
        case "POST /v1/groups":
          answer = await o.relay.groups(lane, parsed);
          break;
        case "POST /v1/unlink-local":
          answer = await o.relay.unlinkLocal(lane, parsed);
          break;
        case "GET /v1/health":
          answer = await o.relay.health(lane);
          break;
        default:
          throw new RelayError(404, "not_found");
      }
      sendJson(res, 200, answer);
    } catch (e) {
      if (e instanceof RelayError) return fail(res, e.code, e.status);
      o.log.error("request_failed", { lane });
      fail(res, "internal");
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) fail(res, "internal");
      else res.destroy();
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 20_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 50;
  return server;
}
