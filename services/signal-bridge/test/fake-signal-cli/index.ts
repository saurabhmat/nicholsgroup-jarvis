// A fake signal-cli daemon for tests (T-389; docs/specs/signal.md 16). It speaks what `signal-cli daemon --http` speaks
// (checked against man/signal-cli-jsonrpc.5.adoc and the daemon's source, Dec 9, 2026):
//   POST /api/v1/rpc     one JSON-RPC request; 200 with the answer, 201 with no body for a notification; 405 not POST,
//                        415 not application/json, 421 a Host header that is not the bound host, localhost, 127.0.0.1, ::1
//   GET  /api/v1/events  Server-Sent Events: `id:<start time>-<n>`, `event:receive`, `data:<one line of JSON>`; the last
//                        1000 events are kept; `Last-Event-ID` resumes (an unknown id sends every kept event); keep-alive
//                        is a line holding only ":"; optional `?account=` (unknown account: 400). Without `?account=` a
//                        stream carries the accounts known WHEN IT OPENED and never one linked later (signal-cli 0.14.11,
//                        HttpServerHandler.handleEventsEndpoint fixes the managers at the request; read Dec 10, 2026)
//   GET  /api/v1/check   200 when running
// Methods: startLink, finishLink, send, listContacts, listGroups, listAccounts, version, and deleteLocalAccountData (the
// local data removal of spec 6.1). Any other method is recorded in `calls` and answered -32601, so a test can assert that
// the relay never reached it. Everything here is synthetic: numbers +15550100.., made-up UUIDs, "Alpha Co", "Test Person".
// Not real: the JSON-RPC error codes and texts the fake uses for an unlinked account and for faults are made up (the
// documentation does not list them); the relay must not depend on their exact values.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

type Socket = IncomingMessage["socket"];

export type FakeContact = { number: string | null; uuid: string | null; name: string; unregistered?: boolean };
export type FakeGroup = { id: string; name: string; members: { number: string | null; uuid: string | null }[] };
export type FakeAccount = { number: string | null; aci: string; contacts: FakeContact[]; groups: FakeGroup[] };

export type RecordedCall = { method: string; params: Record<string, unknown>; account: string | undefined };
export type SendResultType = "SUCCESS" | "NETWORK_FAILURE" | "UNREGISTERED_FAILURE" | "IDENTITY_FAILURE" | "RATE_LIMIT_FAILURE" | "INVALID_PRE_KEY_FAILURE";

/** The switches. All can be changed while the fake runs (`fake.switches.x = ...`). */
export type Switches = {
  /** answer of `version` */
  version: string;
  /** status of GET /api/v1/check (200 = running) */
  checkStatus: number;
  /** methods that never answer: "before" does nothing first, "after" does its work and then never answers (a send that went out and timed out) */
  hang: Partial<Record<string, "before" | "after">>;
  /** a delay in ms before the answer, per method */
  delayMs: Partial<Record<string, number>>;
  /** methods answered with a JSON-RPC error */
  errors: Partial<Record<string, { code: number; message: string }>>;
  /** result type for every recipient of a `send` */
  sendResult: SendResultType;
  /** `finishLink` behaviour: "wait" holds until completeLink() or failLink(); "auto" links at once with the next prepared account */
  linkMode: "wait" | "auto";
  /** answer HTTP 500 for every RPC (a broken daemon) */
  rpcHttpStatus: number | null;
  /** the SSE stream sends a keep-alive line this often (ms); 0 = never */
  keepAliveMs: number;
};

const defaults = (): Switches => ({ version: "0.14.11", checkStatus: 200, hang: {}, delayMs: {}, errors: {}, sendResult: "SUCCESS", linkMode: "wait", rpcHttpStatus: null, keepAliveMs: 15_000 });

const MAX_EVENTS = 1000;
const OK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

type PendingLink = { uri: string; resolve: (v: { number: string | null; aci: string }) => void; reject: (e: Error) => void; deviceName?: string };
type StoredEvent = { seq: number; account: string; data: string };
type SseClient = { res: ServerResponse; accounts: Set<string> | null; timer: NodeJS.Timeout | null };

export class FakeSignalCli {
  readonly switches: Switches = defaults();
  /** every RPC request that reached the fake, in order (including refused and unknown methods) */
  readonly calls: RecordedCall[] = [];
  /** every message `send` accepted: what was sent where (text included, since the fake is synthetic) */
  readonly sent: { account: string; recipient: string[] | null; groupId: string | null; message: string; timestamp: number }[] = [];
  /** every GET /api/v1/events request's Last-Event-ID header (null = none) */
  readonly eventRequests: { lastEventId: string | null; account: string | null }[] = [];

  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly accounts = new Map<string, FakeAccount>();
  private readonly unlinked = new Set<string>();
  private readonly prepared: FakeAccount[] = [];
  private readonly links = new Map<string, PendingLink>();
  private events: StoredEvent[] = [];
  private seq = 1;
  private idPrefix = `${Date.now()}-`;
  private readonly clients = new Set<SseClient>();
  private linkCounter = 0;
  private clock = 1_800_000_000_000;

  /** `http://127.0.0.1:<port>` */
  get url(): string {
    const addr = this.server?.address();
    if (!addr || typeof addr === "string") throw new Error("fake signal-cli is not started");
    return `http://127.0.0.1:${addr.port}`;
  }

  async start(port = 0): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve) => this.server?.listen(port, "127.0.0.1", resolve));
    return this;
  }

  async stop(): Promise<void> {
    for (const c of this.clients) this.closeClient(c);
    for (const s of this.sockets) s.destroy();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // ---- test controls ----

  /** A linked account the daemon already knows (as after a restart of the relay). */
  addAccount(account: Partial<FakeAccount> & { aci: string }): FakeAccount {
    const full: FakeAccount = { number: account.number ?? null, aci: account.aci, contacts: account.contacts ?? [], groups: account.groups ?? [] };
    this.accounts.set(full.aci, full);
    return full;
  }

  /** The account the next successful link ends with (auto mode takes it at once, wait mode on completeLink()). */
  prepareLink(account: Partial<FakeAccount> & { aci: string }): void {
    this.prepared.push({ number: account.number ?? null, aci: account.aci, contacts: account.contacts ?? [], groups: account.groups ?? [] });
  }

  /** the link URIs handed out by startLink and not yet finished */
  get pendingLinks(): string[] {
    return [...this.links.keys()];
  }

  /** The person scanned the code: the waiting finishLink returns. */
  completeLink(uri: string): FakeAccount {
    const link = this.links.get(uri);
    const account = this.prepared.shift();
    if (!link || !account) throw new Error("no pending link or no prepared account");
    this.links.delete(uri);
    this.accounts.set(account.aci, account);
    link.resolve({ number: account.number, aci: account.aci });
    return account;
  }

  /** The code expired or the phone refused: the waiting finishLink answers with an error. */
  failLink(uri: string): void {
    const link = this.links.get(uri);
    if (!link) throw new Error("no pending link");
    this.links.delete(uri);
    link.reject(new Error("link failed"));
  }

  /** The phone removed the device: from now every request for the account fails and listAccounts no longer lists it. */
  unlink(accountId: string): void {
    const a = this.find(accountId);
    if (a) this.unlinked.add(a.aci);
  }

  isUnlinked(accountId: string): boolean {
    const a = this.find(accountId);
    return a ? this.unlinked.has(a.aci) : false;
  }

  hasAccount(accountId: string): boolean {
    return this.find(accountId) !== undefined;
  }

  /** Puts one `receive` event on the stream (and in the 1000-event memory) for the account. `envelope` is the envelope object. */
  emitReceive(accountId: string, envelope: Record<string, unknown>): string {
    const a = this.find(accountId);
    if (!a) throw new Error("unknown account");
    const notification = { jsonrpc: "2.0", method: "receive", params: { envelope, account: a.number ?? a.aci } };
    return this.emitRaw(a.aci, JSON.stringify(notification));
  }

  /** The same with a payload that is not JSON-RPC at all (a robustness test for the relay). */
  emitRaw(accountAci: string, data: string): string {
    const event: StoredEvent = { seq: this.seq, account: accountAci, data: data.replace(/[\r\n]+/g, " ") };
    this.seq += 1;
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    for (const c of this.clients) if (c.accounts === null || c.accounts.has(accountAci)) this.send(c, event);
    return `${this.idPrefix}${event.seq}`;
  }

  /** Cuts every open event stream (the relay must reconnect with Last-Event-ID). */
  dropStreams(): void {
    for (const c of [...this.clients]) this.closeClient(c);
  }

  /**
   * Daemon restart: the memory is gone and event ids from before no longer match. Accounts stay (they are files).
   * `keepEvents` models "an id signal-cli does not know while it still holds events": the kept events stay, their ids are new,
   * so a client that reconnects with an old id gets every kept event again (as signal-cli does for an unknown id).
   */
  restartDaemon(opts: { keepEvents?: boolean } = {}): void {
    this.dropStreams();
    if (opts.keepEvents !== true) this.events = [];
    if (opts.keepEvents !== true) this.seq = 1;
    this.idPrefix = `${Date.now() + 1}-`;
  }

  get streamCount(): number {
    return this.clients.size;
  }
  get bufferedEvents(): number {
    return this.events.length;
  }

  callsOf(method: string): RecordedCall[] {
    return this.calls.filter((c) => c.method === method);
  }
  resetCalls(): void {
    this.calls.length = 0;
  }

  // ---- internals ----

  private find(id: string): FakeAccount | undefined {
    const wanted = id.toLowerCase();
    for (const a of this.accounts.values()) if (a.aci.toLowerCase() === wanted || a.number === id) return a;
    return undefined;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://placeholder.test");
    if (!this.hostAllowed(req)) return end(res, 421);
    if (url.pathname === "/api/v1/rpc") return this.handleRpc(req, res);
    if (url.pathname === "/api/v1/events") return this.handleEvents(req, res, url);
    if (url.pathname === "/api/v1/check") return req.method === "GET" ? end(res, this.switches.checkStatus) : end(res, 405);
    return end(res, 404);
  }

  private hostAllowed(req: IncomingMessage): boolean {
    const host = req.headers.host;
    if (!host) return false;
    const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0] ?? "";
    return OK_HOSTS.has(name.toLowerCase());
  }

  private async handleRpc(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") return end(res, 405);
    if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return end(res, 415);
    const raw = await readBody(req);
    if (this.switches.rpcHttpStatus !== null) return end(res, this.switches.rpcHttpStatus);
    let request: { jsonrpc?: unknown; method?: unknown; params?: unknown; id?: unknown };
    try {
      request = JSON.parse(raw) as typeof request;
    } catch {
      return json(res, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error", data: null }, id: null });
    }
    const id = (typeof request.id === "string" || typeof request.id === "number" ? request.id : null) as string | number | null;
    if (typeof request.method !== "string") return json(res, { jsonrpc: "2.0", error: { code: -32600, message: "method field must be set", data: null }, id });
    const params = (typeof request.params === "object" && request.params !== null && !Array.isArray(request.params) ? request.params : {}) as Record<string, unknown>;
    const method = request.method;
    this.calls.push({ method, params, account: typeof params["account"] === "string" ? params["account"] : undefined });

    const hang = this.switches.hang[method];
    if (hang === "before") return; // never answers; the caller's timeout ends it
    const delay = this.switches.delayMs[method];
    if (delay) await new Promise((r) => setTimeout(r, delay));

    let reply: { result?: unknown; error?: { code: number; message: string; data: null } };
    try {
      reply = await this.dispatch(method, params);
    } catch (e) {
      reply = { error: { code: -1, message: e instanceof Error ? e.message : "error", data: null } };
    }
    if (hang === "after") return; // did the work, never answers
    if (id === null && request.id === undefined) return end(res, 201); // a notification has no answer
    json(res, { jsonrpc: "2.0", ...reply, id });
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<{ result?: unknown; error?: { code: number; message: string; data: null } }> {
    const injected = this.switches.errors[method];
    if (injected) return { error: { ...injected, data: null } };
    switch (method) {
      case "version":
        return { result: { version: this.switches.version } };
      case "listAccounts":
        return { result: [...this.accounts.values()].filter((a) => !this.unlinked.has(a.aci)).map((a) => ({ number: a.number, aci: a.aci })) };
      case "startLink": {
        this.linkCounter += 1;
        const uri = `sgnl://linkdevice?uuid=FAKE${this.linkCounter}&pub_key=FAKE${this.linkCounter}`;
        this.links.set(uri, { uri, resolve: () => undefined, reject: () => undefined });
        return { result: { deviceLinkUri: uri } };
      }
      case "finishLink":
        return this.finishLink(params);
      case "deleteLocalAccountData": {
        const a = this.account(params);
        if (!a.ok) return a.reply;
        if (!this.unlinked.has(a.account.aci) && params["ignoreRegistered"] !== true) return { error: { code: -1, message: "Not deleting account, it is still registered.", data: null } };
        this.accounts.delete(a.account.aci);
        this.unlinked.delete(a.account.aci);
        return { result: {} };
      }
      case "listContacts": {
        const a = this.account(params);
        if (!a.ok) return a.reply;
        return {
          result: a.account.contacts.map((c) => ({
            number: c.number,
            uuid: c.uuid,
            username: null,
            name: c.name,
            givenName: null,
            familyName: null,
            nickName: "",
            isBlocked: false,
            isHidden: false,
            isArchived: false,
            unregistered: c.unregistered ?? false,
            messageExpirationTime: 0,
            profileSharing: true,
            profile: { lastUpdateTimestamp: 0, givenName: c.name, familyName: null, about: null, aboutEmoji: null, hasAvatar: false },
          })),
        };
      }
      case "listGroups": {
        const a = this.account(params);
        if (!a.ok) return a.reply;
        return {
          result: a.account.groups.map((g) => ({
            id: g.id,
            name: g.name,
            description: null,
            isMember: true,
            isBlocked: false,
            messageExpirationTime: 0,
            members: g.members.map((m) => ({ number: m.number, uuid: m.uuid, isAdmin: false })),
            pendingMembers: [],
            requestingMembers: [],
            admins: [],
            banned: [],
            groupInviteLink: null,
            isTerminated: false,
          })),
        };
      }
      case "send":
        return this.doSend(params);
      default:
        return { error: { code: -32601, message: "Method not found", data: null } };
    }
  }

  /** the account a request names (`account` param: number or ACI); an unlinked account is refused like a removed device */
  private account(params: Record<string, unknown>): { ok: true; account: FakeAccount } | { ok: false; reply: { error: { code: number; message: string; data: null } } } {
    const id = params["account"];
    if (typeof id !== "string") return { ok: false, reply: { error: { code: -32602, message: "Method requires valid account parameter", data: null } } };
    const a = this.find(id);
    if (!a) return { ok: false, reply: { error: { code: -32602, message: "Specified account does not exist", data: null } } };
    if (this.unlinked.has(a.aci)) return { ok: false, reply: { error: { code: -1, message: "Authorization failed!", data: null } } };
    return { ok: true, account: a };
  }

  private async finishLink(params: Record<string, unknown>): Promise<{ result?: unknown; error?: { code: number; message: string; data: null } }> {
    const uri = params["deviceLinkUri"];
    if (typeof uri !== "string" || !this.links.has(uri)) return { error: { code: -1, message: "Invalid device link uri", data: null } };
    const link = this.links.get(uri) as PendingLink;
    if (typeof params["deviceName"] === "string") link.deviceName = params["deviceName"];
    if (this.switches.linkMode === "auto") {
      const account = this.prepared.shift();
      this.links.delete(uri);
      if (!account) return { error: { code: -1, message: "link failed", data: null } };
      this.accounts.set(account.aci, account);
      return { result: { number: account.number, aci: account.aci } };
    }
    const outcome = new Promise<{ number: string | null; aci: string }>((resolve, reject) => {
      link.resolve = resolve;
      link.reject = reject;
    });
    return { result: await outcome };
  }

  private doSend(params: Record<string, unknown>): { result?: unknown; error?: { code: number; message: string; data: null } } {
    const acc = this.account(params);
    if (!acc.ok) return acc.reply;
    const message = params["message"];
    if (typeof message !== "string") return { error: { code: -32602, message: "Missing message", data: null } };
    const recipient = Array.isArray(params["recipient"]) ? (params["recipient"] as unknown[]).filter((r): r is string => typeof r === "string") : null;
    const groupId = typeof params["groupId"] === "string" ? params["groupId"] : null;
    if ((recipient === null || recipient.length === 0) === (groupId === null)) return { error: { code: -32602, message: "Specify exactly one of recipient or groupId", data: null } };
    const group = groupId === null ? null : acc.account.groups.find((x) => x.id === groupId);
    if (groupId !== null && !group) return { error: { code: -1, message: "Group not found", data: null } };
    this.clock += 1;
    const timestamp = this.clock;
    this.sent.push({ account: acc.account.aci, recipient, groupId, message, timestamp });
    const type = this.switches.sendResult;
    if (groupId !== null && group) {
      return { result: { timestamp, results: group.members.map((m) => ({ recipientAddress: { uuid: m.uuid, number: m.number, username: null }, groupId, type })) } };
    }
    return { result: { timestamp, results: (recipient ?? []).map((r) => ({ recipientAddress: { uuid: /^[0-9a-f-]{36}$/i.test(r) ? r : null, number: r.startsWith("+") ? r : null, username: null }, type })) } };
  }

  private handleEvents(req: IncomingMessage, res: ServerResponse, url: URL): void {
    if (req.method !== "GET") return end(res, 405);
    const accountParam = url.searchParams.get("account");
    // as signal-cli: the accounts of this stream are fixed now; an account linked later is not on it until a new stream
    let accounts: Set<string> | null = new Set(this.accounts.keys());
    if (accountParam) {
      const a = this.find(accountParam);
      if (!a) return end(res, 400);
      accounts = new Set([a.aci]);
    }
    const last = typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : null;
    this.eventRequests.push({ lastEventId: last, account: accountParam });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.flushHeaders();
    const client: SseClient = { res, accounts, timer: null };
    if (last !== null) {
      const after = last.startsWith(this.idPrefix) ? Number(last.slice(this.idPrefix.length)) || 0 : 0; // unknown id: every kept event
      for (const e of this.events) if (e.seq > after && (accounts === null || accounts.has(e.account))) this.send(client, e);
    }
    this.clients.add(client);
    if (this.switches.keepAliveMs > 0) client.timer = setInterval(() => res.write(":\n"), this.switches.keepAliveMs);
    req.on("close", () => this.closeClient(client));
  }

  private send(c: SseClient, e: StoredEvent): void {
    c.res.write(`id:${this.idPrefix}${e.seq}\nevent:receive\ndata:${e.data}\n\n`);
  }

  private closeClient(c: SseClient): void {
    if (c.timer) clearInterval(c.timer);
    this.clients.delete(c);
    c.res.end();
  }
}

function end(res: ServerResponse, status: number): void {
  res.writeHead(status);
  res.end();
}
function json(res: ServerResponse, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

/** Start a fake with one linked account (synthetic: number +15550100, a made-up ACI) and a contact and a group. */
export async function startFakeSignalCli(init: { accounts?: (Partial<FakeAccount> & { aci: string })[]; switches?: Partial<Switches> } = {}): Promise<FakeSignalCli> {
  const fake = new FakeSignalCli();
  Object.assign(fake.switches, init.switches ?? {});
  for (const a of init.accounts ?? []) fake.addAccount(a);
  return fake.start();
}

/** Synthetic fixtures shared by the tests: nothing here is a real number, account id or group id. */
export const SYNTHETIC = {
  accountA: { number: "+15550100", aci: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  accountB: { number: "+15550101", aci: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
  contact: { number: "+15550142", uuid: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: "Test Person" },
  groupId: "QWxwaGFDb0dyb3VwSWRGb3JUZXN0c09ubHkxMjM0NTY3ODk=",
  groupName: "Alpha Co",
} as const;
