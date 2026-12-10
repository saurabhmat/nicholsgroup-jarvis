// The incoming side (spec 6.2, T-391): one stream `GET /api/v1/events` to signal-cli, read with `Last-Event-ID` from the
// volume; each `receive` event goes through the normaliser of `@nichols/signal-wire`, is written to the queue (fsync), and
// only then does the stream position move on. signal-cli resends EVERY kept event when it does not know the id; the queue's
// seen-list (7 days) makes the portal get each event once. Reconnects with backoff 1 s to 30 s. Nothing here logs text,
// names, numbers or ids: codes, counts and the lane only.
import { normalizeReceive, type SignalEvent } from "@nichols/signal-wire";
import type { AccountMap } from "./accounts";
import type { Scheduler } from "./clock";
import type { CliClient } from "./cli-client";
import type { Logger } from "./log";
import { eventTag } from "./log";
import type { EventQueue } from "./queue";

export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
/** a stream that sends nothing (not even a keep-alive) for this long is cut and opened again with Last-Event-ID */
export const IDLE_MS = 300_000;
/** no stream for this long while a company is linked: the relay ends itself so the platform restarts the container */
export const STREAM_DOWN_FATAL_MS = 600_000;
const MAX_LINE = 2 * 1024 * 1024;
const POSITION_EVERY = 50;

export type EventStreamOptions = {
  cli: CliClient;
  accounts: AccountMap;
  queue: EventQueue;
  clock: Scheduler;
  log: Logger;
  /** called when a stream opened (the relay checks `listAccounts` then) */
  onOpen?: () => void;
  /** called after an event was queued (the delivery starts) */
  onQueued?: (lane: string) => void;
  fatal: (code: string) => void;
};

type Sse = { id: string | null; event: string; data: string };

export class EventStream {
  private stopped = false;
  private readonly abort = new AbortController();
  private loop: Promise<void> | null = null;
  private cancelWait: (() => void) | null = null;
  private lastUpAt: number;
  private sinceSave = 0;
  private opens = 0;
  /** the response being read now (null between attempts) */
  private current: { destroy(): unknown } | null = null;
  private reopening = false;

  constructor(private readonly o: EventStreamOptions) {
    this.lastUpAt = o.clock.now();
  }

  get opened(): number {
    return this.opens;
  }

  start(): void {
    if (this.loop === null) this.loop = this.run();
  }

  /**
   * Closes the open stream so the loop opens a new one at once, from the saved position (nothing is skipped: signal-cli
   * sends again what came after `Last-Event-ID`). Needed after a new account is linked: signal-cli fixes the accounts of
   * `GET /api/v1/events` when the request arrives, so a stream opened before the link never carries the new account's
   * messages (signal-cli 0.14.11, HttpServerHandler.handleEventsEndpoint). Not a failure: logged as `stream_reopen`.
   */
  reopen(): void {
    if (this.stopped) return;
    this.reopening = true;
    if (this.current !== null) this.current.destroy();
    else this.cancelWait?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.cancelWait?.();
    this.abort.abort();
    await this.loop?.catch(() => undefined);
    this.flush();
  }

  private flush(): void {
    if (this.sinceSave === 0) return;
    try {
      this.o.queue.saveStream(null);
      this.sinceSave = 0;
    } catch {
      this.o.log.error("stream_state_write_failed");
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const cancel = this.o.clock.after(ms, () => {
        this.cancelWait = null;
        resolve();
      });
      this.cancelWait = () => {
        cancel();
        this.cancelWait = null;
        resolve();
      };
    });
  }

  private async run(): Promise<void> {
    let delay = RECONNECT_MIN_MS;
    while (!this.stopped) {
      let gotData = false;
      try {
        const res = await this.o.cli.openEvents(this.o.queue.lastStreamId, this.abort.signal);
        this.opens += 1;
        this.lastUpAt = this.o.clock.now();
        this.o.log.info("stream_open", { opens: this.opens });
        try {
          this.o.onOpen?.();
        } catch {
          /* a hook must not end the stream */
        }
        gotData = await this.consume(res);
      } catch {
        /* the code is logged below; signal-cli's text never is */
      }
      this.flush();
      if (this.stopped) break;
      if (this.reopening) {
        this.reopening = false;
        delay = RECONNECT_MIN_MS;
        this.lastUpAt = this.o.clock.now();
        this.o.log.info("stream_reopen");
        continue;
      }
      if (gotData) delay = RECONNECT_MIN_MS;
      this.o.log.warn("stream_down", { retry_ms: delay });
      if (this.o.accounts.all().length > 0 && this.o.clock.now() - this.lastUpAt >= STREAM_DOWN_FATAL_MS) {
        this.o.fatal("event_stream_down"); // signal-cli keeps only 1000 events: a relay that cannot read them must restart
        return;
      }
      await this.wait(delay);
      delay = Math.min(delay * 2, RECONNECT_MAX_MS);
    }
  }

  /** Reads one open response until it ends. Returns true when anything arrived (the backoff then starts again at 1 s). */
  private async consume(res: NodeJS.ReadableStream & { destroy(): unknown }): Promise<boolean> {
    let got = false;
    let buffer = "";
    let cur: Sse = { id: null, event: "", data: "" };
    let cancelIdle = (): void => undefined;
    const arm = (): void => {
      cancelIdle();
      cancelIdle = this.o.clock.after(IDLE_MS, () => void res.destroy());
    };
    arm();
    this.current = res;
    const onAbort = (): void => void res.destroy();
    this.abort.signal.addEventListener("abort", onAbort, { once: true });
    try {
      for await (const chunk of res) {
        got = true;
        arm();
        buffer += typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8");
        if (buffer.length > MAX_LINE) throw new Error("line_too_long");
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/, "");
          buffer = buffer.slice(nl + 1);
          if (line === "") {
            if (cur.data !== "" || cur.id !== null) this.dispatch(cur);
            cur = { id: null, event: "", data: "" };
            continue;
          }
          if (line.startsWith(":")) continue; // keep-alive / comment
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "id") cur.id = value;
          else if (field === "event") cur.event = value;
          else if (field === "data") cur.data = cur.data === "" ? value : `${cur.data}\n${value}`;
        }
      }
    } catch {
      /* cut, aborted or too long: the caller reconnects */
    } finally {
      cancelIdle();
      this.current = null;
      this.abort.signal.removeEventListener("abort", onAbort);
    }
    return got;
  }

  /** One event of the stream. Synchronous on purpose: the order of the files on the volume is the order of the stream. Throws when the disk refuses (the position then stays, the stream is cut and read again). */
  private dispatch(e: Sse): void {
    if (e.event !== "" && e.event !== "receive") {
      if (e.id !== null) this.o.queue.noteStreamId(e.id);
      return;
    }
    let queued: { lane: string; connectionId: string } | null;
    try {
      queued = this.handle(e.data);
    } catch (err) {
      this.o.log.error("queue_write_failed");
      throw err;
    }
    if (e.id !== null) this.o.queue.noteStreamId(e.id);
    this.sinceSave += 1;
    if (queued !== null || this.sinceSave >= POSITION_EVERY) {
      try {
        this.o.queue.saveStream(null, queued?.connectionId);
        this.sinceSave = 0;
      } catch {
        this.o.log.error("stream_state_write_failed");
      }
    }
    if (queued !== null) this.o.onQueued?.(queued.lane);
  }

  /** The company and connection of a newly queued event, or null when nothing was queued. Throws only when the disk refuses. */
  private handle(data: string): { lane: string; connectionId: string } | null {
    let notification: unknown;
    try {
      notification = JSON.parse(data);
    } catch {
      this.o.log.warn("event_unparsable");
      return null;
    }
    const connectionId = this.connectionOf(notification);
    const entry = connectionId === null ? undefined : this.o.accounts.get(connectionId);
    if (connectionId === null || entry === undefined) {
      this.o.log.warn("event_unknown_account");
      return null;
    }
    let queued: { lane: string; connectionId: string } | null = null;
    for (const event of normalizeReceive(notification, connectionId)) {
      if (this.add(entry.lane, connectionId, event)) queued = { lane: entry.lane, connectionId };
    }
    return queued;
  }

  private add(lane: string, connectionId: string, event: SignalEvent): boolean {
    const added = this.o.queue.add(lane, connectionId, event);
    this.o.log.info(added ? "event_queued" : "event_duplicate", { lane, connection_id: connectionId, kind: event.kind, tag: eventTag(event.event_id) });
    return added;
  }

  private connectionOf(notification: unknown): string | null {
    if (typeof notification !== "object" || notification === null) return null;
    const top = notification as Record<string, unknown>;
    const params = typeof top["params"] === "object" && top["params"] !== null ? (top["params"] as Record<string, unknown>) : top;
    const account = params["account"];
    if (typeof account !== "string") return null;
    const wanted = account.toLowerCase();
    for (const [id, e] of this.o.accounts.all()) if (e.account.toLowerCase() === wanted || e.aci === wanted || e.number === account) return id;
    return null;
  }
}
