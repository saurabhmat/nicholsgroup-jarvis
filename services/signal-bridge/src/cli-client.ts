// The relay's only way to signal-cli (spec 6.3). Over 127.0.0.1 only (the host is a constant; only the port can be set, and
// only tests do), every request with `Host: 127.0.0.1:7583` and `Content-Type: application/json` (signal-cli answers 421 and
// 415 otherwise). The method allow-list is here: a method that is not in it, or a parameter that is not listed for it, is
// refused BEFORE any request is made, so registering, unregistering, deleting an account, profile changes and the like are
// impossible from this code. Errors carry codes only; signal-cli's own error text can echo numbers and is never kept.
import { request, type IncomingMessage } from "node:http";

export const CLI_HOST = "127.0.0.1";
export const CLI_PORT = 7583;
export const CLI_HOST_HEADER = `${CLI_HOST}:${CLI_PORT}`;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** method -> the parameter names it may carry (nothing else is passed on) */
const ALLOWED: Readonly<Record<string, readonly string[]>> = Object.freeze({
  startLink: [],
  finishLink: ["deviceLinkUri", "deviceName"],
  send: ["account", "recipient", "groupId", "message"],
  listContacts: ["account"],
  listGroups: ["account"],
  listAccounts: [],
  version: [],
  deleteLocalAccountData: ["account", "ignoreRegistered"],
});
export const ALLOWED_METHODS: readonly string[] = Object.freeze(Object.keys(ALLOWED));

export type CliErrorCode = "refused" | "timeout" | "unreachable" | "http" | "rpc" | "malformed";
export class CliError extends Error {
  /** true when the request may have reached signal-cli (so a send may have gone out); false when it certainly did not */
  constructor(
    readonly code: CliErrorCode,
    readonly maybeDelivered: boolean,
    readonly rpcCode?: number,
  ) {
    super(`signal-cli: ${code}`);
    this.name = "CliError";
  }
}

export type CliClientOptions = { port?: number; timeoutMs?: number };

type Raw = { status: number; body: string };

export class CliClient {
  private readonly port: number;
  private readonly timeoutMs: number;
  private nextId = 1;

  constructor(options: CliClientOptions = {}) {
    this.port = options.port ?? CLI_PORT;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** One JSON-RPC call. `timeoutMs` overrides the default for this call (finishLink waits for the phone). */
  async rpc(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    this.checkAllowed(method, params);
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", method, params, id });
    const raw = await this.http("POST", "/api/v1/rpc", body, timeoutMs ?? this.timeoutMs);
    if (raw.status !== 200) throw new CliError("http", true);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.body);
    } catch {
      throw new CliError("malformed", true);
    }
    if (typeof parsed !== "object" || parsed === null) throw new CliError("malformed", true);
    const o = parsed as Record<string, unknown>;
    if (o["error"] !== undefined && o["error"] !== null) {
      const code = typeof (o["error"] as Record<string, unknown>)["code"] === "number" ? ((o["error"] as { code: number }).code) : undefined;
      throw new CliError("rpc", true, code);
    }
    if (!("result" in o)) throw new CliError("malformed", true);
    return o["result"];
  }

  /** `GET /api/v1/check`: true when signal-cli answers 200. */
  async check(timeoutMs = 2_000): Promise<boolean> {
    try {
      const raw = await this.http("GET", "/api/v1/check", undefined, timeoutMs);
      return raw.status === 200;
    } catch {
      return false;
    }
  }

  /** `GET /api/v1/events` (the stream T-391 reads): returns the open response; the caller closes it. */
  openEvents(lastEventId: string | null, signal?: AbortSignal): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const req = request(
        { host: CLI_HOST, port: this.port, path: "/api/v1/events", method: "GET", headers: { Host: CLI_HOST_HEADER, ...(lastEventId === null ? {} : { "Last-Event-ID": lastEventId }) } },
        (res) => (res.statusCode === 200 ? resolve(res) : (res.destroy(), reject(new CliError("http", true)))),
      );
      req.on("error", () => reject(new CliError("unreachable", false)));
      signal?.addEventListener("abort", () => req.destroy(), { once: true });
      req.end();
    });
  }

  private checkAllowed(method: string, params: Record<string, unknown>): void {
    const allowedParams = Object.hasOwn(ALLOWED, method) ? ALLOWED[method] : undefined;
    if (allowedParams === undefined) throw new CliError("refused", false);
    for (const key of Object.keys(params)) if (!allowedParams.includes(key)) throw new CliError("refused", false);
    if (method === "send") {
      const { account, recipient, groupId, message } = params;
      const oneRecipient = Array.isArray(recipient) && recipient.length === 1 && typeof recipient[0] === "string" && recipient[0] !== "";
      if (typeof account !== "string" || typeof message !== "string" || message === "") throw new CliError("refused", false);
      if (oneRecipient === (groupId !== undefined)) throw new CliError("refused", false); // exactly one of the two
      if (groupId !== undefined && (typeof groupId !== "string" || groupId === "")) throw new CliError("refused", false);
      if (recipient !== undefined && !oneRecipient) throw new CliError("refused", false);
    }
    if (method === "deleteLocalAccountData" && params["ignoreRegistered"] !== undefined && params["ignoreRegistered"] !== true) throw new CliError("refused", false);
  }

  private http(method: "GET" | "POST", path: string, body: string | undefined, timeoutMs: number): Promise<Raw> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const headers: Record<string, string> = { Host: CLI_HOST_HEADER };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = String(Buffer.byteLength(body));
      } else if (method === "POST") {
        headers["Content-Type"] = "application/json";
      }
      const req = request({ host: CLI_HOST, port: this.port, path, method, headers }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_RESPONSE_BYTES) {
            settle(() => reject(new CliError("malformed", true)));
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => settle(() => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") })));
        res.on("error", () => settle(() => reject(new CliError("unreachable", true))));
      });
      const timer = setTimeout(() => {
        settle(() => reject(new CliError("timeout", true)));
        req.destroy();
      }, timeoutMs);
      timer.unref();
      req.on("error", (e: NodeJS.ErrnoException) => settle(() => reject(new CliError("unreachable", e.code !== "ECONNREFUSED"))));
      if (body !== undefined) req.write(body);
      req.end();
    });
  }
}
