// The send record (spec 6.4): one file per action id under `<relayDir>/sent` (mode 0600), kept 14 days. It is written
// BEFORE signal-cli is called (state "sending"), so a crash between the two leaves a record that answers `unknown`, never a
// second send. It holds ids, a timestamp and result types: no text, no recipient.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, writeFileDurable } from "./files";

export const RECORD_KEEP_MS = 14 * 24 * 3_600_000;

export type SendState = "sending" | "sent" | "unknown" | "failed";
export type SendRecord = {
  action_id: string;
  connection_id: string;
  lane: string;
  state: SendState;
  created_at: number;
  timestamp?: number;
  results?: string[];
};

const FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;

export class SendRecords {
  private readonly records = new Map<string, SendRecord>();
  private readonly dir: string;

  constructor(relayDir: string) {
    this.dir = join(relayDir, "sent");
  }

  /** Reads the files; a record left in "sending" by a crash becomes "unknown". Returns how many files could not be read. */
  load(): number {
    ensureDir(this.dir);
    let bad = 0;
    for (const name of readdirSync(this.dir)) {
      if (!FILE.test(name)) continue;
      try {
        const o = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as SendRecord;
        if (typeof o.action_id !== "string" || typeof o.connection_id !== "string" || typeof o.lane !== "string" || typeof o.created_at !== "number" || !["sending", "sent", "unknown", "failed"].includes(o.state)) {
          bad += 1;
          continue;
        }
        if (o.state === "sending") {
          o.state = "unknown";
          this.write(o);
        }
        this.records.set(o.action_id, o);
      } catch {
        bad += 1;
      }
    }
    return bad;
  }

  get(actionId: string): SendRecord | undefined {
    return this.records.get(actionId);
  }

  /** Writes the record durably; throws if it cannot (the caller then does not send). */
  put(record: SendRecord): void {
    this.write(record);
    this.records.set(record.action_id, record);
  }

  private write(record: SendRecord): void {
    writeFileDurable(join(this.dir, `${record.action_id}.json`), JSON.stringify(record));
  }

  /** Deletes records older than 14 days; returns how many. */
  prune(now: number): number {
    let n = 0;
    for (const [id, r] of this.records) {
      if (now - r.created_at < RECORD_KEEP_MS) continue;
      this.records.delete(id);
      rmSync(join(this.dir, `${id}.json`), { force: true });
      n += 1;
    }
    return n;
  }

  get size(): number {
    return this.records.size;
  }
}
