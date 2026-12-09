import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock, flush } from "../test/helpers";
import { InstanceLock, SecondInstanceError } from "./lock";

let dir: string;
let clock: FakeClock;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "signal-lock-"));
  clock = new FakeClock();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lockFile = (): { id: string; heartbeat_at: number } => JSON.parse(readFileSync(join(dir, "instance.lock"), "utf8")) as { id: string; heartbeat_at: number };

describe("instance lock (spec 4.5)", () => {
  it("takes a free lock; the file is readable by the service user only", async () => {
    const lock = new InstanceLock(dir, clock, "id-one");
    await lock.acquire();
    expect(lock.isHeld).toBe(true);
    expect(lockFile().id).toBe("id-one");
    expect(statSync(join(dir, "instance.lock")).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("takes a stale lock (heartbeat 90 s old or older)", async () => {
    writeFileSync(join(dir, "instance.lock"), JSON.stringify({ id: "other", heartbeat_at: clock.now() - 90_000 }));
    const lock = new InstanceLock(dir, clock, "id-one");
    await lock.acquire();
    expect(lockFile().id).toBe("id-one");
  });

  it("waits while another instance's heartbeat is fresh, and starts once it goes stale", async () => {
    writeFileSync(join(dir, "instance.lock"), JSON.stringify({ id: "other", heartbeat_at: clock.now() }));
    const lock = new InstanceLock(dir, clock, "id-one");
    let done = false;
    const p = lock.acquire().then(() => (done = true));
    await clock.advance(60_000);
    expect(done).toBe(false);
    expect(lockFile().id).toBe("other");
    await clock.advance(40_000); // the other heartbeat is now 100 s old
    await p;
    expect(lockFile().id).toBe("id-one");
  });

  it("exits with second_instance after 5 minutes of a live other instance", async () => {
    const lock = new InstanceLock(dir, clock, "id-one");
    const beat = clock.every(30_000, () => writeFileSync(join(dir, "instance.lock"), JSON.stringify({ id: "other", heartbeat_at: clock.now() })));
    writeFileSync(join(dir, "instance.lock"), JSON.stringify({ id: "other", heartbeat_at: clock.now() }));
    const result = lock.acquire().then(
      () => "acquired",
      (e: unknown) => (e instanceof SecondInstanceError ? e.code : "other"),
    );
    await clock.advance(299_000);
    await flush();
    await clock.advance(10_000);
    expect(await result).toBe("second_instance");
    expect(lock.isHeld).toBe(false);
    expect(lockFile().id).toBe("other");
    beat();
  });

  it("heartbeats every 30 s and reports the lock lost when the file names another id", async () => {
    const lock = new InstanceLock(dir, clock, "id-one");
    await lock.acquire();
    let lost = 0;
    lock.startHeartbeat(() => (lost += 1));
    const first = lockFile().heartbeat_at;
    await clock.advance(30_000);
    expect(lockFile().heartbeat_at).toBeGreaterThan(first);
    writeFileSync(join(dir, "instance.lock"), JSON.stringify({ id: "other", heartbeat_at: clock.now() }));
    await clock.advance(30_000);
    expect(lost).toBe(1);
    expect(lock.isHeld).toBe(false);
    await clock.advance(120_000);
    expect(lost).toBe(1);
  });

  it("release removes only its own file, and stops the heartbeat", async () => {
    const lock = new InstanceLock(dir, clock, "id-one");
    await lock.acquire();
    lock.startHeartbeat(() => undefined);
    lock.release();
    expect(() => readFileSync(join(dir, "instance.lock"))).toThrow();
    expect(clock.pending).toBe(0);
  });
});
