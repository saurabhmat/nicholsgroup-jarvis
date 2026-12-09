// A fake portal for the relay's delivery tests (T-391): the route `/api/webhooks/signal` as T-395 will build it, in process
// (the configured origin is https, so tests hand the relay this `fetch`). It checks the signature with the company's
// `from_bridge` secret through `@nichols/signal-wire`, the batch schema, and keeps what it accepted. Synthetic data only.
import { NonceCache, verifyRequest, webhookBatchSchema, type SignalEvent } from "@nichols/signal-wire";
import type { FetchFn } from "../src/delivery";
import type { Scheduler } from "../src/clock";

export type PortalRequest = { at: number; redirect: string; url: string; lane: string | null; status: number; events: SignalEvent[]; verified: boolean; headers: Record<string, string>; bytes: number };

export class FakePortal {
  /** every request that reached the portal, in order */
  readonly requests: PortalRequest[] = [];
  /** the events accepted, in order (one entry per accepted request event, duplicates included) */
  readonly accepted: SignalEvent[] = [];
  /** "ok" accepts everything; a number answers that status without accepting; "down" refuses the connection; "hang" never answers */
  mode: "ok" | "down" | "hang" | number = "ok";
  /** answer 200 but accept only the first n events of each batch */
  acceptOnly: number | null = null;
  /** the answer body of a 200 (instead of the real one) */
  rawAnswer: string | null = null;
  private readonly nonces = new NonceCache();

  constructor(
    private readonly secrets: Record<string, string>,
    private readonly clock: Scheduler,
    readonly expectedUrl = "https://portal.example.test/api/webhooks/signal",
  ) {}

  /** event ids accepted, once each */
  get acceptedIds(): string[] {
    return [...new Set(this.accepted.map((e) => e.event_id))];
  }

  readonly fetch: FetchFn = async (url, init) => {
    const record: PortalRequest = { at: this.clock.now(), redirect: init.redirect, url, lane: null, status: 0, events: [], verified: false, headers: init.headers, bytes: Buffer.byteLength(init.body) };
    this.requests.push(record);
    if (this.mode === "down") {
      record.status = -1;
      throw new Error("network");
    }
    if (this.mode === "hang") {
      record.status = -2;
      return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    }
    const path = new URL(url).pathname;
    const lane = init.headers["X-Signal-Lane"] ?? "";
    const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const v = verifyRequest({
      method: init.method,
      path,
      headers,
      body: init.body,
      secretsForLane: (l) => (this.secrets[l] === undefined ? undefined : [this.secrets[l] as string]),
      nonces: this.nonces,
      now: this.clock.now(),
    });
    record.lane = lane;
    record.verified = v.ok && url === this.expectedUrl;
    if (!record.verified) return this.answer(record, 401, "{}");
    const batch = webhookBatchSchema.safeParse(JSON.parse(init.body));
    if (!batch.success) return this.answer(record, 400, "{}");
    record.events = batch.data.events;
    if (typeof this.mode === "number") return this.answer(record, this.mode, "{}");
    const take = this.acceptOnly === null ? batch.data.events : batch.data.events.slice(0, this.acceptOnly);
    this.accepted.push(...take);
    return this.answer(record, 200, this.rawAnswer ?? JSON.stringify({ accepted: take.map((e) => e.event_id) }));
  };

  private answer(record: PortalRequest, status: number, body: string): { status: number; text(): Promise<string> } {
    record.status = status;
    return { status, text: () => Promise.resolve(body) };
  }
}
