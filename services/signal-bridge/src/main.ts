// Process entry (T-392's image runs this). Reads the environment once, here, and nowhere else; the environment itself is
// never logged. A configuration error prints one line naming the variable (never its value) and exits non-zero.
import { fileURLToPath } from "node:url";
import { startRelay } from "./app";
import { ConfigError, loadConfig } from "./config";

const DATA_DIR = "/data";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (e) {
    process.stderr.write(e instanceof ConfigError ? `signal-bridge: ${e.variable} is ${e.problem}\n` : "signal-bridge: configuration error\n");
    process.exit(1);
  }
  let app: Awaited<ReturnType<typeof startRelay>> | null = null;
  const end = (code: number): void => {
    const done = (): never => process.exit(code);
    if (app === null) return void done();
    app.close().then(done, done);
    setTimeout(done, 15_000).unref();
  };
  app = await startRelay({
    config,
    dataDir: DATA_DIR,
    env: process.env,
    versionFile: fileURLToPath(new URL("../signal-cli.version", import.meta.url)), // T-392 puts the file next to package.json
    fatal: () => end(1), // a relay that cannot work ends itself: the platform restarts a process that exited
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      app?.forwardSignal(signal);
      end(0);
    });
  }
}

main().catch(() => {
  process.stderr.write("signal-bridge: start failed\n");
  process.exit(1);
});
