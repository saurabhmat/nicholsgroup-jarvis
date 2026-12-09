// Starting the relay (spec 4.2, 4.5). Order: listen on PORT (so /healthz answers while the lock is awaited), take the lock,
// start signal-cli under the supervisor, then the periodic work. Whenever the relay can no longer work it calls `fatal`
// with a code and the caller ends the process with a non-zero exit code: the platform restarts a process that exited, but
// does not notice a hung one (it asks /healthz only while a deployment starts). Nothing here just logs and idles.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { realScheduler, type Scheduler } from "./clock";
import { AccountMap } from "./accounts";
import { CliClient } from "./cli-client";
import { childEnv, type Config } from "./config";
import { ensureDir } from "./files";
import { InstanceLock, SecondInstanceError } from "./lock";
import { createLogger, loadLogKey, type Logger, type LogSink } from "./log";
import { Relay, type RelaySeams } from "./relay";
import { SendRecords } from "./send-records";
import { createRelayServer } from "./server";
import { Supervisor, type SpawnFn } from "./supervisor";

export const ACCOUNT_CHECK_EVERY_MS = 5 * 60_000;
const FIRST_START_GRACE_MS = 180_000;

export type AppOptions = {
  config: Config;
  /** the volume (`/data` in the container); tests use a temporary directory */
  dataDir: string;
  /** called once with a code when the relay must end itself (the caller exits non-zero) */
  fatal: (code: string) => void;
  env?: Readonly<Record<string, string | undefined>>;
  clock?: Scheduler;
  sink?: LogSink;
  spawn?: SpawnFn;
  signalCliCommand?: string;
  /** the daemon's port; only tests change it (the host is always 127.0.0.1) */
  cliPort?: number;
  cliTimeoutMs?: number;
  seams?: RelaySeams;
  /** where `signal-cli.version` is (T-392 writes it); the line `released_on: YYYY-MM-DD` or `released_on=YYYY-MM-DD` is read */
  versionFile?: string;
  /** test only: do not listen on the config's port but on this one (0 = any) */
  listenPort?: number;
};

export type RelayApp = {
  readonly server: Server;
  readonly port: number;
  readonly relay: Relay;
  readonly log: Logger;
  readonly logKey: string;
  readonly supervisor: Supervisor | null;
  readonly lock: InstanceLock | null;
  /** passes a stop signal on to signal-cli and closes everything */
  close(): Promise<void>;
  forwardSignal(signal: NodeJS.Signals): void;
};

export function readReleasedOn(file: string | undefined): string {
  if (file === undefined) return "1970-01-01";
  try {
    const m = /^released_on\s*[:=]\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(readFileSync(file, "utf8"));
    return m?.[1] ?? "1970-01-01";
  } catch {
    return "1970-01-01"; // unknown reads as too old: it fails safe
  }
}

export async function startRelay(o: AppOptions): Promise<RelayApp> {
  const clock = o.clock ?? realScheduler;
  const sink: LogSink = o.sink ?? ((line) => void process.stdout.write(`${line}\n`));
  const log = createLogger(sink, () => clock.now());
  let fatalCalled = false;
  const fatal = (code: string): void => {
    if (fatalCalled) return;
    fatalCalled = true;
    log.error("fatal", { code });
    o.fatal(code);
  };

  const relayDir = join(o.dataDir, "relay");
  ensureDir(o.dataDir);
  ensureDir(relayDir);
  const logKey = loadLogKey(relayDir);
  const accounts = new AccountMap(relayDir);
  accounts.load();
  const records = new SendRecords(relayDir);
  const badRecords = records.load();
  if (badRecords > 0) log.warn("send_records_unreadable", { count: badRecords });
  records.prune(clock.now());

  const serves = o.config.lanes.size > 0;
  const lock = serves ? new InstanceLock(relayDir, clock) : null;
  const cli = new CliClient({ ...(o.cliPort === undefined ? {} : { port: o.cliPort }), ...(o.cliTimeoutMs === undefined ? {} : { timeoutMs: o.cliTimeoutMs }) });
  const relay = new Relay({
    accounts,
    records,
    cli,
    clock,
    log,
    ...(o.seams === undefined ? {} : { seams: o.seams }),
    releasedOn: () => readReleasedOn(o.versionFile),
    instanceOk: () => lock === null || lock.isHeld,
  });

  // /healthz (spec 4.5): 200 when the relay runs and signal-cli answers; during the first start, 200 once the relay is up
  const startedAt = clock.now();
  let everOk = false;
  const healthy = async (): Promise<boolean> => {
    if (!serves) return true; // no company: signal-cli is not started; the deployment must not fail between H-126 and H-129
    if (await cli.check()) {
      everOk = true;
      return true;
    }
    return !everOk && clock.now() - startedAt < FIRST_START_GRACE_MS;
  };

  const server = createRelayServer({ config: o.config, relay, clock, log, healthy });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.listenPort ?? o.config.port, () => resolve());
  });
  server.on("error", () => fatal("server_error")); // a listener that failed after the start: end the process, do not idle
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : o.config.port;
  log.info("relay_listening", { lanes: o.config.lanes.size, port });

  const stops: (() => void)[] = [];
  let supervisor: Supervisor | null = null;
  let closed = false;

  if (lock !== null) {
    try {
      await lock.acquire();
    } catch (e) {
      fatal(e instanceof SecondInstanceError ? "second_instance" : "lock_failed");
      return makeApp();
    }
    lock.startHeartbeat(() => fatal("lock_lost"));
    supervisor = new Supervisor({
      command: o.signalCliCommand ?? "signal-cli",
      dataDir: o.dataDir,
      env: childEnv(o.env ?? {}),
      ...(o.spawn === undefined ? {} : { spawn: o.spawn }),
      clock,
      log,
      onGiveUp: () => fatal("signal_cli_restart_limit"),
    });
    supervisor.start();
    stops.push(clock.every(ACCOUNT_CHECK_EVERY_MS, () => void relay.refreshAccounts()));
    stops.push(clock.after(30_000, () => void relay.refreshAccounts()));
  }
  stops.push(clock.every(3_600_000, () => void records.prune(clock.now())));

  function makeApp(): RelayApp {
    return {
      server,
      port,
      relay,
      log,
      logKey,
      supervisor,
      lock,
      forwardSignal: (s) => supervisor?.forwardSignal(s),
      async close() {
        if (closed) return;
        closed = true;
        for (const s of stops) s();
        await supervisor?.stop();
        lock?.release();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      },
    };
  }
  return makeApp();
}
