// One instance only (spec 4.5): `<relayDir>/instance.lock` holds this instance's random id and a heartbeat every 30 s.
// At start the relay waits while another id's heartbeat is younger than 90 s (up to 5 minutes, then `second_instance`),
// and only then starts signal-cli. If the file later names another id, the lock is lost and the relay must end itself.
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, writeFileDurable } from "./files";
import type { Scheduler } from "./clock";

export const HEARTBEAT_EVERY_MS = 30_000;
export const STALE_AFTER_MS = 90_000;
export const WAIT_MAX_MS = 300_000;
const POLL_MS = 5_000;

export class SecondInstanceError extends Error {
  readonly code = "second_instance";
  constructor() {
    super("second_instance");
    this.name = "SecondInstanceError";
  }
}

type LockFile = { id: string; heartbeat_at: number };

export class InstanceLock {
  readonly id: string;
  private readonly path: string;
  private stopHeartbeat: (() => void) | null = null;
  private held = false;

  constructor(
    private readonly dir: string,
    private readonly clock: Scheduler,
    id: string = randomBytes(12).toString("hex"),
  ) {
    this.id = id;
    this.path = join(dir, "instance.lock");
  }

  private read(): LockFile | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (typeof parsed !== "object" || parsed === null) return null;
      const o = parsed as Record<string, unknown>;
      if (typeof o["id"] !== "string" || typeof o["heartbeat_at"] !== "number") return null;
      return { id: o["id"], heartbeat_at: o["heartbeat_at"] };
    } catch {
      return null; // absent or unreadable: nobody holds it
    }
  }

  private write(): void {
    writeFileDurable(this.path, JSON.stringify({ id: this.id, heartbeat_at: this.clock.now() }));
  }

  /** Waits for a free lock and takes it. Throws SecondInstanceError after 5 minutes of another instance's fresh heartbeat. */
  async acquire(): Promise<void> {
    ensureDir(this.dir);
    const startedWaiting = this.clock.now();
    for (;;) {
      const other = this.read();
      const now = this.clock.now();
      if (other === null || other.id === this.id || now - other.heartbeat_at >= STALE_AFTER_MS) {
        this.write();
        this.held = true;
        return;
      }
      if (now - startedWaiting >= WAIT_MAX_MS) throw new SecondInstanceError();
      await this.clock.sleep(POLL_MS);
    }
  }

  get isHeld(): boolean {
    return this.held;
  }

  /** Heartbeat every 30 s; `onLost` is called once if the file names another id. */
  startHeartbeat(onLost: () => void): void {
    this.stopHeartbeat?.();
    this.stopHeartbeat = this.clock.every(HEARTBEAT_EVERY_MS, () => {
      if (!this.held) return;
      const current = this.read();
      if (current !== null && current.id !== this.id) {
        this.held = false;
        this.stopHeartbeat?.();
        this.stopHeartbeat = null;
        onLost();
        return;
      }
      try {
        this.write();
      } catch {
        this.held = false;
        onLost();
      }
    });
  }

  release(): void {
    this.stopHeartbeat?.();
    this.stopHeartbeat = null;
    if (!this.held) return;
    this.held = false;
    const current = this.read();
    if (current?.id === this.id) rmSync(this.path, { force: true });
  }
}
