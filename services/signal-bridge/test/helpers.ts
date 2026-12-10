// Test harness for the relay (T-390): a fake clock, a stand-in for the signal-cli child process, a started relay against the
// fake signal-cli, and a signed-request helper. Synthetic data only; secrets are built from randomBytes.
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { signRequest } from "@nichols/signal-wire";
import { startRelay, type AppOptions, type RelayApp } from "../src/app";
import type { Scheduler } from "../src/clock";
import { loadConfig, type Config } from "../src/config";
import type { ChildLike, SpawnFn } from "../src/supervisor";
import { SYNTHETIC, startFakeSignalCli, type FakeSignalCli } from "./fake-signal-cli";

export const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export async function until(check: () => boolean | Promise<boolean>, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("until: timed out");
}

type Timer = { at: number; fn: () => void; every: number | null; live: boolean };

/** A clock that moves only when a test says so; timers and sleeps fire in order. */
export class FakeClock implements Scheduler {
  t = 1_800_000_000_000;
  private timers: Timer[] = [];
  now(): number {
    return this.t;
  }
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => void this.add(ms, resolve, null));
  }
  every(ms: number, fn: () => void): () => void {
    return this.add(ms, fn, ms);
  }
  after(ms: number, fn: () => void): () => void {
    return this.add(ms, fn, null);
  }
  get pending(): number {
    return this.timers.filter((x) => x.live).length;
  }
  private add(ms: number, fn: () => void, every: number | null): () => void {
    const timer: Timer = { at: this.t + ms, fn, every, live: true };
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  }
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      this.timers = this.timers.filter((x) => x.live);
      const next = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.t = next.at;
      if (next.every === null) next.live = false;
      else next.at += next.every;
      next.fn();
      await flush();
    }
    this.t = end;
    await flush();
  }
}

/** The stand-in for the signal-cli process (never the real program). */
export class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: string[] = [];
  /** exit when a signal arrives (a well-behaved process) */
  exitOnSignal = true;
  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal ?? "SIGTERM");
    if (this.exitOnSignal) this.emit("exit", null, signal ?? "SIGTERM");
    return true;
  }
  die(code = 1): void {
    this.emit("exit", code, null);
  }
}

export function spawner(): { spawn: SpawnFn; children: FakeChild[]; calls: { command: string; args: string[]; env: Record<string, string> }[] } {
  const children: FakeChild[] = [];
  const calls: { command: string; args: string[]; env: Record<string, string> }[] = [];
  const spawn: SpawnFn = (command, args, env) => {
    calls.push({ command, args, env });
    const c = new FakeChild();
    children.push(c);
    return c as unknown as ChildLike;
  };
  return { spawn, children, calls };
}

export const ids = {
  conn1: "11111111-1111-4111-8111-111111111111",
  conn2: "22222222-2222-4222-8222-222222222222",
  conn3: "33333333-3333-4333-8333-333333333333",
  action1: "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1",
  action2: "a2a2a2a2-a2a2-42a2-82a2-a2a2a2a2a2a2",
  action3: "a3a3a3a3-a3a3-43a3-83a3-a3a3a3a3a3a3",
};

export type Secrets = Record<string, { to: string; from: string }>;

export type Harness = {
  app: RelayApp;
  fake: FakeSignalCli;
  clock: FakeClock;
  dir: string;
  secrets: Secrets;
  config: Config;
  logs: string[];
  spawns: ReturnType<typeof spawner>;
  fatals: string[];
  call(lane: string, method: "GET" | "POST", path: string, body?: unknown, opts?: { secret?: string; now?: number; nonce?: string; headers?: Record<string, string> }): Promise<{ status: number; json: unknown; text: string }>;
  stop(): Promise<void>;
};

export function makeEnv(lanes: string[], secrets: Secrets, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { PORT: "8080", SIGNAL_BRIDGE_ID: "bridge-1", PORTAL_ORIGIN: "https://portal.example.test", ...extra };
  if (lanes.length > 0) env["SIGNAL_LANES"] = lanes.join(",");
  for (const l of lanes) {
    env[`SIGNAL_LANE_${l}_TO_BRIDGE`] = secrets[l]?.to ?? "";
    env[`SIGNAL_LANE_${l}_FROM_BRIDGE`] = secrets[l]?.from ?? "";
  }
  return env;
}

export async function harness(
  o: { lanes?: string[]; dir?: string; clock?: FakeClock; fake?: FakeSignalCli; app?: Partial<AppOptions>; accounts?: boolean; secrets?: Secrets } = {},
): Promise<Harness> {
  const lanes = o.lanes ?? ["PKG", "NC"];
  const clock = o.clock ?? new FakeClock();
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "signal-bridge-test-"));
  const fake = o.fake ?? (await startFakeSignalCli({ accounts: o.accounts === false ? [] : [{ ...SYNTHETIC.accountA }] }));
  const secrets: Secrets = o.secrets ?? {};
  for (const l of lanes) if (secrets[l] === undefined) secrets[l] = { to: randomBytes(32).toString("hex"), from: randomBytes(32).toString("hex") };
  const config = loadConfig(makeEnv(lanes, secrets));
  const logs: string[] = [];
  const fatals: string[] = [];
  const spawns = spawner();
  const app = await startRelay({
    config,
    dataDir: dir,
    fatal: (c) => fatals.push(c),
    clock,
    sink: (l) => logs.push(l),
    spawn: spawns.spawn,
    cliPort: Number(new URL(fake.url).port),
    cliTimeoutMs: 400,
    listenPort: 0,
    ...o.app,
  });
  const call: Harness["call"] = async (lane, method, path, body, opts = {}) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    const headers = signRequest({ secret: opts.secret ?? secrets[lane]?.to ?? randomBytes(32).toString("hex"), method, path, lane, body: text, now: opts.now ?? clock.now(), ...(opts.nonce === undefined ? {} : { nonce: opts.nonce }) });
    const res = await fetch(`http://127.0.0.1:${app.port}${path}`, { method, headers: { ...headers, "Content-Type": "application/json", ...opts.headers }, ...(method === "GET" ? {} : { body: text }) });
    const raw = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text: raw };
  };
  return {
    app,
    fake,
    clock,
    dir,
    secrets,
    config,
    logs,
    spawns,
    fatals,
    call,
    async stop() {
      await app.close();
      await fake.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Links `account` to `connectionId` for `lane` through the endpoints (the whole flow). */
export async function link(h: Harness, lane: string, connectionId: string, account: { number: string; aci: string }): Promise<void> {
  const count = (event: string): number => h.logs.filter((l) => l.includes(`"event":"${event}"`)).length;
  const reopensBefore = count("stream_reopen");
  h.fake.switches.linkMode = "wait";
  h.fake.prepareLink({ ...account, contacts: [{ ...SYNTHETIC.contact }], groups: [{ id: SYNTHETIC.groupId, name: SYNTHETIC.groupName, members: [{ number: SYNTHETIC.contact.number, uuid: SYNTHETIC.contact.uuid }] }] });
  const start = await h.call(lane, "POST", "/v1/link/start", { connection_id: connectionId, device_name: "Nichols Portal" });
  if (start.status !== 200) throw new Error(`link start ${start.status}`);
  const uri = (start.json as { link_uri: string }).link_uri;
  const attempt = (start.json as { attempt_id: string }).attempt_id;
  await until(() => h.fake.callsOf("finishLink").length > 0);
  await flush();
  h.fake.completeLink(uri);
  await until(async () => ((await h.call(lane, "POST", "/v1/link/status", { connection_id: connectionId, attempt_id: attempt })).json as { state: string }).state === "linked");
  // the finished link reopens the event stream (signal-cli fixes a stream's accounts when it opens)
  await until(() => count("stream_reopen") > reopensBefore);
  await flush();
}
