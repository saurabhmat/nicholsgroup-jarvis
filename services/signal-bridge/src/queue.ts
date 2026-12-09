// The queue on the volume (spec 6.2, T-391). Plain files, one per event, under `<relayDir>/queue/`: an event counts as
// received only after its file is written, fsync'ed and renamed into place (and the directory fsync'ed). Why files and not
// `node:sqlite`: the volume is small and the rate is a few events a minute; a file per event needs no dependency, no
// experimental module and no compaction, a delete is one unlink, and a damaged file costs exactly one event.
//
// The queue files hold message text by design (the portal has not taken the event yet); nothing else on the volume or in a
// log does. Also here: the seen-list of event ids (7 days, `seen.log`, append-only) that makes the portal get each event once
// when signal-cli resends its kept events, the stream position (`stream.json`), and the counters (`queue-meta.json`).
import { existsSync, readFileSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { eventSchema, type SignalEvent } from "@nichols/signal-wire";
import { appendLineDurable, ensureDir, fsyncDir, writeFileDurable } from "./files";

export const SEEN_KEEP_MS = 7 * 24 * 3_600_000;
export const EVENT_KEEP_MS = 72 * 3_600_000;

export type QueuedEvent = {
  event_id: string;
  lane: string;
  connection_id: string;
  /** ms, from the relay's clock when the event was written */
  enqueued_at: number;
  event: SignalEvent;
};

type Meta = { dropped: Record<string, number>; corrupt_total: number };

const FILE = /^[0-9]{13}-[0-9]{6}-[0-9a-f]{8}\.json$/;
const LANE = /^[A-Z][A-Z0-9_]{0,31}$/;
const STREAM_ID = /^[A-Za-z0-9._:-]{1,64}$/;

export class EventQueue {
  private readonly dir: string;
  private readonly corruptDir: string;
  private readonly seenPath: string;
  private readonly metaPath: string;
  private readonly streamPath: string;
  /** file name -> event, in name order (= enqueue order) */
  private readonly items = new Map<string, QueuedEvent>();
  private readonly byId = new Map<string, string>();
  private readonly seen = new Map<string, number>();
  private meta: Meta = { dropped: {}, corrupt_total: 0 };
  private streamId: string | null = null;
  private lastEventAt: Record<string, string> = {};
  private seq = 0;
  private lastMs = 0;

  constructor(
    private readonly relayDir: string,
    private readonly now: () => number,
  ) {
    this.dir = join(relayDir, "queue");
    this.corruptDir = join(relayDir, "queue-corrupt");
    this.seenPath = join(relayDir, "seen.log");
    this.metaPath = join(relayDir, "queue-meta.json");
    this.streamPath = join(relayDir, "stream.json");
  }

  /** Reads everything from the volume. Returns codes of what was wrong (never the content). */
  load(): { corrupt_files: number; codes: string[] } {
    ensureDir(this.relayDir);
    ensureDir(this.dir);
    const codes: string[] = [];
    let corruptFiles = 0;

    this.meta = this.readMeta(codes);
    this.readStream(codes);
    this.readSeen();

    for (const name of readdirSync(this.dir).sort()) {
      if (name.endsWith(".tmp")) {
        this.unlinkQuiet(join(this.dir, name)); // a write that never finished: the event was not counted as received
        continue;
      }
      if (!FILE.test(name)) {
        this.moveAside(name);
        corruptFiles += 1;
        continue;
      }
      const item = this.readItem(name);
      if (item === null) {
        this.moveAside(name);
        corruptFiles += 1;
        continue;
      }
      if (this.byId.has(item.event_id)) {
        this.unlinkQuiet(join(this.dir, name)); // a leftover of a crash between two writes: the same event twice
        continue;
      }
      this.items.set(name, item);
      this.byId.set(item.event_id, name);
      if (!this.seen.has(item.event_id)) this.markSeen(item.event_id, item.enqueued_at); // crash between the file and the seen-list
    }
    if (corruptFiles > 0) {
      this.meta.corrupt_total += corruptFiles;
      this.saveMeta();
      codes.push("queue_file_corrupt");
    }
    return { corrupt_files: corruptFiles, codes };
  }

  private readItem(name: string): QueuedEvent | null {
    try {
      const raw = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as Record<string, unknown>;
      const ev = eventSchema.safeParse(raw["event"]);
      if (!ev.success) return null;
      const lane = raw["lane"];
      const connection = raw["connection_id"];
      const at = raw["enqueued_at"];
      if (typeof lane !== "string" || !LANE.test(lane) || typeof connection !== "string" || typeof at !== "number" || !Number.isSafeInteger(at)) return null;
      if (raw["event_id"] !== ev.data.event_id) return null;
      return { event_id: ev.data.event_id, lane, connection_id: connection, enqueued_at: at, event: ev.data };
    } catch {
      return null;
    }
  }

  /** A damaged file is moved out of the queue so the start does not loop on it; if even that fails it is deleted. */
  private moveAside(name: string): void {
    try {
      ensureDir(this.corruptDir);
      renameSync(join(this.dir, name), join(this.corruptDir, `${Date.now()}-${randomBytes(4).toString("hex")}.bad`));
    } catch {
      this.unlinkQuiet(join(this.dir, name));
    }
  }

  private unlinkQuiet(path: string): void {
    try {
      unlinkSync(path);
    } catch {
      /* gone already */
    }
  }

  // ---- the queue ----

  /** True when the event id is in the queue or in the seen-list (delivered or queued within 7 days). */
  has(eventId: string): boolean {
    return this.byId.has(eventId) || this.seen.has(eventId);
  }

  /**
   * Writes the event (write, fsync, rename, fsync of the directory) and then records it in the seen-list. Returns false for
   * an event already known. Throws when the disk refuses: the caller must not advance the stream position then.
   */
  add(lane: string, connectionId: string, event: SignalEvent): boolean {
    if (this.has(event.event_id)) return false;
    const at = Math.max(this.now(), this.lastMs);
    if (at === this.lastMs) this.seq += 1;
    else this.seq = 0;
    this.lastMs = at;
    const name = `${String(at).padStart(13, "0")}-${String(this.seq).padStart(6, "0")}-${randomBytes(4).toString("hex")}.json`;
    const item: QueuedEvent = { event_id: event.event_id, lane, connection_id: connectionId, enqueued_at: at, event };
    writeFileDurable(join(this.dir, name), JSON.stringify(item));
    fsyncDir(this.dir);
    this.items.set(name, item);
    this.byId.set(item.event_id, name);
    this.markSeen(item.event_id, at);
    return true;
  }

  /** The oldest events of a company, at most `max`, in order. */
  pending(lane: string, max: number): QueuedEvent[] {
    const out: QueuedEvent[] = [];
    for (const item of this.items.values()) {
      if (item.lane !== lane) continue;
      out.push(item);
      if (out.length >= max) break;
    }
    return out;
  }

  lanesWithPending(): string[] {
    return [...new Set([...this.items.values()].map((i) => i.lane))];
  }

  /** Deletes delivered events. */
  remove(eventIds: readonly string[]): number {
    let n = 0;
    for (const id of eventIds) {
      const name = this.byId.get(id);
      if (name === undefined) continue;
      this.unlinkQuiet(join(this.dir, name));
      this.items.delete(name);
      this.byId.delete(id);
      n += 1;
    }
    if (n > 0) fsyncDir(this.dir);
    return n;
  }

  /** Drops events of `lane` (a batch the portal refused for good); they count in `dropped_total`. */
  drop(eventIds: readonly string[]): number {
    const lanes = new Map<string, number>();
    for (const id of eventIds) {
      const name = this.byId.get(id);
      const lane = name === undefined ? undefined : this.items.get(name)?.lane;
      if (lane !== undefined) lanes.set(lane, (lanes.get(lane) ?? 0) + 1);
    }
    const n = this.remove(eventIds);
    if (n > 0) {
      for (const [lane, c] of lanes) this.meta.dropped[lane] = (this.meta.dropped[lane] ?? 0) + c;
      this.saveMeta();
    }
    return n;
  }

  /** Drops events older than 72 hours; returns the count per company. */
  dropExpired(): Record<string, number> {
    const cutoff = this.now() - EVENT_KEEP_MS;
    const ids: string[] = [];
    for (const item of this.items.values()) if (item.enqueued_at < cutoff) ids.push(item.event_id);
    const counts: Record<string, number> = {};
    for (const id of ids) {
      const name = this.byId.get(id);
      const lane = name === undefined ? undefined : this.items.get(name)?.lane;
      if (lane !== undefined) counts[lane] = (counts[lane] ?? 0) + 1;
    }
    this.drop(ids);
    return counts;
  }

  stats(lane: string): { pending: number; oldest_at: string | null; dropped_total: number } {
    let pending = 0;
    let oldest: number | null = null;
    for (const item of this.items.values()) {
      if (item.lane !== lane) continue;
      pending += 1;
      if (oldest === null || item.enqueued_at < oldest) oldest = item.enqueued_at;
    }
    return { pending, oldest_at: oldest === null ? null : new Date(oldest).toISOString(), dropped_total: this.meta.dropped[lane] ?? 0 };
  }

  get corruptTotal(): number {
    return this.meta.corrupt_total;
  }

  // ---- seen-list ----

  private markSeen(eventId: string, at: number): void {
    appendLineDurable(this.seenPath, `${at} ${eventId}`);
    this.seen.set(eventId, at);
  }

  private readSeen(): void {
    if (!existsSync(this.seenPath)) return;
    let text = "";
    try {
      text = readFileSync(this.seenPath, "utf8");
    } catch {
      return;
    }
    for (const line of text.split("\n")) {
      const m = /^([0-9]{1,16}) (\S{1,120})$/.exec(line);
      if (m?.[1] !== undefined && m[2] !== undefined) this.seen.set(m[2], Number(m[1])); // a damaged or half-written line is skipped
    }
  }

  /** Forgets ids older than 7 days (rewrites the file only when something went). */
  pruneSeen(): number {
    const cutoff = this.now() - SEEN_KEEP_MS;
    let removed = 0;
    for (const [id, at] of this.seen) {
      if (at < cutoff && !this.byId.has(id)) {
        this.seen.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) writeFileDurable(this.seenPath, [...this.seen].map(([id, at]) => `${at} ${id}`).join("\n") + (this.seen.size > 0 ? "\n" : ""));
    return removed;
  }

  // ---- stream position and the time of the last event per connection ----

  get lastStreamId(): string | null {
    return this.streamId;
  }
  lastEventAtOf(connectionId: string): string | null {
    return this.lastEventAt[connectionId] ?? null;
  }

  /** Records the stream position (after the events up to it are in the queue) and, if given, the time of an event. */
  saveStream(id: string | null, eventAtFor?: string): void {
    if (id !== null && STREAM_ID.test(id)) this.streamId = id;
    if (eventAtFor !== undefined) this.lastEventAt[eventAtFor] = new Date(this.now()).toISOString();
    writeFileDurable(this.streamPath, JSON.stringify({ last_event_id: this.streamId, last_event_at: this.lastEventAt }));
  }

  /** In memory only (the next `saveStream` writes it): the position moves on for events that produced nothing. */
  noteStreamId(id: string): void {
    if (STREAM_ID.test(id)) this.streamId = id;
  }

  private readStream(codes: string[]): void {
    if (!existsSync(this.streamPath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.streamPath, "utf8")) as Record<string, unknown>;
      const id = raw["last_event_id"];
      this.streamId = typeof id === "string" && STREAM_ID.test(id) ? id : null;
      const at = raw["last_event_at"];
      if (typeof at === "object" && at !== null) {
        for (const [k, v] of Object.entries(at)) if (typeof v === "string" && /^[0-9TZ:.+-]{10,40}$/.test(v)) this.lastEventAt[k] = v;
      }
    } catch {
      // no position: signal-cli resends what it keeps and the seen-list drops what the portal already got
      this.streamId = null;
      codes.push("stream_state_corrupt");
    }
  }

  // ---- counters ----

  private readMeta(codes: string[]): Meta {
    if (!existsSync(this.metaPath)) return { dropped: {}, corrupt_total: 0 };
    try {
      const raw = JSON.parse(readFileSync(this.metaPath, "utf8")) as Record<string, unknown>;
      const dropped: Record<string, number> = {};
      const d = raw["dropped"];
      if (typeof d === "object" && d !== null) {
        for (const [k, v] of Object.entries(d)) if (LANE.test(k) && typeof v === "number" && Number.isSafeInteger(v) && v >= 0) dropped[k] = v;
      }
      const c = raw["corrupt_total"];
      return { dropped, corrupt_total: typeof c === "number" && Number.isSafeInteger(c) && c >= 0 ? c : 0 };
    } catch {
      codes.push("queue_meta_corrupt");
      return { dropped: {}, corrupt_total: 0 };
    }
  }

  private saveMeta(): void {
    writeFileDurable(this.metaPath, JSON.stringify(this.meta));
  }
}
