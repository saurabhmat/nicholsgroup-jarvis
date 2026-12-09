// Delivery to the portal (spec 6.2, T-391). Per company: batches of at most 50 events (and under the 256 KB body cap),
// `POST <PORTAL_ORIGIN>/api/webhooks/signal`, signed with that company's `from_bridge` secret. The address is the one
// from the configuration and nowhere else (never taken from an event or a request). `200 {accepted}` deletes the accepted
// ids; another `4xx` drops the batch and counts it; `429`, `5xx`, a timeout, a network error, a redirect or an answer the
// relay cannot read are retried with backoff 5 s doubling to 10 min, for at most 72 hours per event. Logs: codes and counts.
import { LIMITS, signRequest, webhookAnswerSchema, type WebhookBatch } from "@nichols/signal-wire";
import type { Scheduler } from "./clock";
import type { Config } from "./config";
import type { Logger } from "./log";
import type { EventQueue, QueuedEvent } from "./queue";

export const WEBHOOK_PATH = "/api/webhooks/signal";
export const BACKOFF_MIN_MS = 5_000;
export const BACKOFF_MAX_MS = 600_000;
export const REQUEST_TIMEOUT_MS = 30_000;
export const SWEEP_EVERY_MS = 60_000;
const ANSWER_MAX_BYTES = 64 * 1024;
/** room for the JSON frame around the events inside the 256 KB cap */
const BODY_BUDGET = LIMITS.bodyMaxBytes - 1_024;

export type FetchFn = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string; redirect: "manual"; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

type LaneState = { running: boolean; delay: number; nextAt: number; cancel: (() => void) | null };

export type DelivererOptions = {
  queue: EventQueue;
  config: Config;
  clock: Scheduler;
  log: Logger;
  fetch?: FetchFn;
};

type Outcome = { kind: "ok"; accepted: Set<string> } | { kind: "drop" } | { kind: "retry" };

export class Deliverer {
  private readonly lanes = new Map<string, LaneState>();
  private readonly fetchFn: FetchFn;
  private stopped = false;
  private readonly inflight = new Set<AbortController>();
  private stopSweep: (() => void) | null = null;

  constructor(private readonly o: DelivererOptions) {
    this.fetchFn = o.fetch ?? ((url, init) => fetch(url, init));
  }

  start(): void {
    this.stopSweep = this.o.clock.every(SWEEP_EVERY_MS, () => this.sweep());
    this.sweep();
  }

  /** Stops the timers and cuts a request in flight; nothing is lost: what was not accepted stays in the queue on the volume. */
  stop(): void {
    this.stopped = true;
    this.stopSweep?.();
    for (const s of this.lanes.values()) s.cancel?.();
    for (const c of this.inflight) c.abort();
  }

  /** Expires events past 72 hours and starts every company that has events waiting. */
  sweep(): void {
    if (this.stopped) return;
    this.expire();
    for (const lane of this.o.queue.lanesWithPending()) void this.pump(lane);
  }

  kick(lane: string): void {
    if (!this.stopped) void this.pump(lane);
  }

  private state(lane: string): LaneState {
    let s = this.lanes.get(lane);
    if (s === undefined) {
      s = { running: false, delay: 0, nextAt: 0, cancel: null };
      this.lanes.set(lane, s);
    }
    return s;
  }

  private expire(): void {
    const dropped = this.o.queue.dropExpired();
    for (const [lane, count] of Object.entries(dropped)) this.o.log.warn("events_expired", { lane, count });
  }

  private async pump(lane: string): Promise<void> {
    const s = this.state(lane);
    if (s.running || this.stopped) return;
    s.running = true;
    try {
      for (;;) {
        if (this.stopped) return;
        this.expire();
        const secret = this.o.config.lanes.get(lane)?.fromBridge;
        const origin = this.o.config.portalOrigin;
        if (secret === undefined || origin === null) return; // a company that is no longer served: kept until its 72 hours pass, never sent with another company's secret
        const batch = this.takeBatch(lane);
        if (batch.length === 0) return;
        const wait = s.nextAt - this.o.clock.now();
        if (wait > 0) {
          this.arm(lane, s, wait);
          return;
        }
        const outcome = await this.post(lane, secret, `${origin}${WEBHOOK_PATH}`, batch);
        if (this.stopped) return;
        if (outcome.kind === "ok") {
          const ids = batch.map((b) => b.event_id).filter((id) => outcome.accepted.has(id));
          this.o.queue.remove(ids);
          this.o.log.info("batch_delivered", { lane, accepted: ids.length, sent: batch.length });
          if (ids.length === batch.length) {
            s.delay = 0;
            s.nextAt = 0;
            continue;
          }
          // the portal took only some: the rest is tried again with the backoff, so a refused event cannot spin
          this.backoff(lane, s);
          return;
        }
        if (outcome.kind === "drop") {
          const n = this.o.queue.drop(batch.map((b) => b.event_id));
          this.o.log.warn("batch_dropped", { lane, count: n });
          s.delay = 0;
          s.nextAt = 0;
          continue;
        }
        this.backoff(lane, s);
        return;
      }
    } finally {
      s.running = false;
    }
  }

  private backoff(lane: string, s: LaneState): void {
    s.delay = s.delay === 0 ? BACKOFF_MIN_MS : Math.min(s.delay * 2, BACKOFF_MAX_MS);
    s.nextAt = this.o.clock.now() + s.delay;
    this.arm(lane, s, s.delay);
  }

  private arm(lane: string, s: LaneState, ms: number): void {
    s.cancel?.();
    s.cancel = this.o.clock.after(ms, () => {
      s.cancel = null;
      this.kick(lane);
    });
  }

  /** The oldest events of the company, at most 50 and at most the body budget (one event is always taken). */
  private takeBatch(lane: string): QueuedEvent[] {
    const out: QueuedEvent[] = [];
    let bytes = 0;
    for (const item of this.o.queue.pending(lane, LIMITS.batchMax)) {
      const size = Buffer.byteLength(JSON.stringify(item.event)) + 1;
      if (out.length > 0 && bytes + size > BODY_BUDGET) break;
      out.push(item);
      bytes += size;
    }
    return out;
  }

  private async post(lane: string, secret: string, url: string, batch: QueuedEvent[]): Promise<Outcome> {
    const payload: WebhookBatch = { events: batch.map((b) => b.event) as WebhookBatch["events"] };
    const body = JSON.stringify(payload);
    const headers = signRequest({ secret, method: "POST", path: WEBHOOK_PATH, lane, body, now: this.o.clock.now() });
    const ctl = new AbortController();
    this.inflight.add(ctl);
    const cancelTimer = this.o.clock.after(REQUEST_TIMEOUT_MS, () => ctl.abort());
    try {
      const res = await this.fetchFn(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body, redirect: "manual", signal: ctl.signal });
      const status = res.status;
      if (status === 200) {
        const accepted = await this.readAccepted(res);
        if (accepted === null) {
          this.o.log.warn("portal_answer_unreadable", { lane });
          return { kind: "retry" };
        }
        return { kind: "ok", accepted };
      }
      if (status === 429 || status >= 500 || status < 400) {
        this.o.log.warn("portal_retry", { lane, status });
        return { kind: "retry" };
      }
      this.o.log.warn("portal_refused", { lane, status });
      return { kind: "drop" };
    } catch {
      this.o.log.warn("portal_unreachable", { lane });
      return { kind: "retry" };
    } finally {
      cancelTimer();
      this.inflight.delete(ctl);
    }
  }

  private async readAccepted(res: { text(): Promise<string> }): Promise<Set<string> | null> {
    try {
      const text = await res.text();
      if (text.length > ANSWER_MAX_BYTES) return null;
      const parsed = webhookAnswerSchema.safeParse(JSON.parse(text));
      return parsed.success ? new Set(parsed.data.accepted) : null;
    } catch {
      return null;
    }
  }
}
