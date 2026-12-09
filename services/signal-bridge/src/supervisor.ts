// The relay is the supervisor of signal-cli (spec 4.2): it starts it, restarts it when it exits (at most 5 restarts in 10
// minutes, then the relay ends itself so the platform restarts the whole container), passes stop signals on, and passes its
// output to the log only through the scrub. Never `--send-read-receipts`, never `-v`, never a host but 127.0.0.1.
import { spawn as nodeSpawn } from "node:child_process";
import { join } from "node:path";
import type { Scheduler } from "./clock";
import type { Logger } from "./log";

export const RESTART_LIMIT = 5;
export const RESTART_WINDOW_MS = 10 * 60_000;
const STOP_GRACE_MS = 10_000;

export function signalCliArgs(dataDir: string): string[] {
  return ["--config", join(dataDir, "signal-cli"), "--scrub-log", "daemon", "--http=127.0.0.1:7583", "--ignore-attachments"];
}

/** The part of a child process the supervisor uses; tests pass a stand-in. */
export type ChildLike = {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
};
export type SpawnFn = (command: string, args: string[], env: Record<string, string>) => ChildLike;

export const defaultSpawn: SpawnFn = (command, args, env) => nodeSpawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env });

export type SupervisorOptions = {
  command: string;
  dataDir: string;
  env: Record<string, string>;
  spawn?: SpawnFn;
  clock: Scheduler;
  log: Logger;
  /** called once when signal-cli exited too often: the relay must end itself with a non-zero code */
  onGiveUp: () => void;
};

export class Supervisor {
  private child: ChildLike | null = null;
  private exits: number[] = [];
  private stopping = false;
  private gaveUp = false;
  private cancelRestart: (() => void) | null = null;
  private exitWaiters: (() => void)[] = [];
  restartCount = 0;

  constructor(private readonly o: SupervisorOptions) {}

  get running(): boolean {
    return this.child !== null;
  }

  start(): void {
    if (this.child !== null || this.stopping) return;
    const spawnFn = this.o.spawn ?? defaultSpawn;
    let child: ChildLike;
    try {
      child = spawnFn(this.o.command, signalCliArgs(this.o.dataDir), this.o.env);
    } catch {
      this.o.log.error("signal_cli_spawn_failed");
      this.handleExit(null);
      return;
    }
    this.child = child;
    this.o.log.info("signal_cli_started");
    this.pipeLines(child.stdout);
    this.pipeLines(child.stderr);
    let done = false;
    const once = (code: number | null): void => {
      if (done) return;
      done = true;
      this.child = null;
      this.handleExit(code);
    };
    child.on("exit", (code) => once(code));
    child.on("error", () => once(null));
  }

  private pipeLines(stream: NodeJS.ReadableStream | null): void {
    if (stream === null) return;
    let partial = "";
    stream.on("data", (chunk: Buffer | string) => {
      partial += chunk.toString();
      let at = partial.indexOf("\n");
      while (at >= 0) {
        this.o.log.cliLine(partial.slice(0, at));
        partial = partial.slice(at + 1);
        at = partial.indexOf("\n");
      }
      if (partial.length > 4_000) {
        this.o.log.cliLine(partial);
        partial = "";
      }
    });
    stream.on("end", () => {
      if (partial !== "") this.o.log.cliLine(partial);
      partial = "";
    });
  }

  private handleExit(code: number | null): void {
    const waiters = this.exitWaiters;
    this.exitWaiters = [];
    for (const w of waiters) w();
    if (this.stopping) return;
    const now = this.o.clock.now();
    this.exits = this.exits.filter((t) => now - t < RESTART_WINDOW_MS);
    this.exits.push(now);
    this.o.log.warn("signal_cli_exited", { exit_code: code });
    if (this.exits.length > RESTART_LIMIT) {
      if (!this.gaveUp) {
        this.gaveUp = true;
        this.o.log.error("signal_cli_restart_limit", { restarts: RESTART_LIMIT, window_s: RESTART_WINDOW_MS / 1000 });
        this.o.onGiveUp();
      }
      return;
    }
    this.restartCount += 1;
    const delay = Math.min(1_000 * 2 ** (this.exits.length - 1), 30_000);
    this.cancelRestart = this.o.clock.after(delay, () => {
      this.cancelRestart = null;
      this.start();
    });
  }

  /** Passes a stop signal on to signal-cli (the relay's own handler then stops everything). */
  forwardSignal(signal: NodeJS.Signals): void {
    this.child?.kill(signal);
  }

  /** SIGTERM, then SIGKILL after 10 s; no restart afterwards. Resolves when signal-cli is gone. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.cancelRestart?.();
    this.cancelRestart = null;
    const child = this.child;
    if (child === null) return;
    const gone = new Promise<void>((resolve) => this.exitWaiters.push(resolve));
    child.kill("SIGTERM");
    const killTimer = this.o.clock.after(STOP_GRACE_MS, () => {
      child.kill("SIGKILL");
    });
    await gone;
    killTimer();
  }
}
