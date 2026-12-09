import { describe, expect, it } from "vitest";
import { FakeClock, spawner, type FakeChild } from "../test/helpers";
import { createLogger } from "./log";
import { RESTART_LIMIT, Supervisor, signalCliArgs } from "./supervisor";

function setup() {
  const clock = new FakeClock();
  const s = spawner();
  const lines: string[] = [];
  let gaveUp = 0;
  const sup = new Supervisor({ command: "signal-cli", dataDir: "/data", env: { PATH: "/usr/bin" }, spawn: s.spawn, clock, log: createLogger((l) => lines.push(l), () => clock.now()), onGiveUp: () => (gaveUp += 1) });
  return { clock, s, lines, sup, gaveUp: () => gaveUp };
}
const last = (c: FakeChild[]): FakeChild => c[c.length - 1] as FakeChild;

describe("supervisor of signal-cli (spec 4.2)", () => {
  it("starts it with exactly the agreed arguments: local address only, no read receipts, no verbose flag", () => {
    const { s, sup } = setup();
    sup.start();
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.command).toBe("signal-cli");
    expect(s.calls[0]?.args).toEqual(["--config", "/data/signal-cli", "--scrub-log", "daemon", "--http=127.0.0.1:7583", "--ignore-attachments"]);
    expect(signalCliArgs("/x")).not.toContain("--send-read-receipts");
    expect(s.calls[0]?.args.join(" ")).not.toMatch(/-v|-a |--account|0\.0\.0\.0|send-read/);
    expect(s.calls[0]?.env).toEqual({ PATH: "/usr/bin" });
  });

  it("restarts after an exit, at most 5 times in 10 minutes, and then gives up (the relay must end itself)", async () => {
    const { clock, s, sup, gaveUp } = setup();
    sup.start();
    for (let i = 1; i <= RESTART_LIMIT; i += 1) {
      last(s.children).die(1);
      await clock.advance(60_000); // the restart delay passes
      expect(s.children).toHaveLength(i + 1);
      expect(gaveUp()).toBe(0);
    }
    last(s.children).die(1); // the 6th exit inside the window
    await clock.advance(120_000);
    expect(s.children).toHaveLength(RESTART_LIMIT + 1); // no 7th process
    expect(gaveUp()).toBe(1);
    expect(sup.restartCount).toBe(RESTART_LIMIT);
  });

  it("exits spread over more than 10 minutes never reach the limit", async () => {
    const { clock, s, sup, gaveUp } = setup();
    sup.start();
    for (let i = 0; i < 12; i += 1) {
      last(s.children).die(1);
      await clock.advance(5 * 60_000);
    }
    expect(gaveUp()).toBe(0);
    expect(s.children).toHaveLength(13);
  });

  it("a spawn that fails (the program is missing) counts like an exit", async () => {
    const clock = new FakeClock();
    let gaveUp = 0;
    let spawns = 0;
    const sup = new Supervisor({
      command: "signal-cli",
      dataDir: "/data",
      env: {},
      spawn: () => {
        spawns += 1;
        throw new Error("ENOENT");
      },
      clock,
      log: createLogger(() => undefined, () => clock.now()),
      onGiveUp: () => (gaveUp += 1),
    });
    sup.start();
    await clock.advance(10 * 60_000);
    expect(spawns).toBe(RESTART_LIMIT + 1);
    expect(gaveUp).toBe(1);
  });

  it("passes stop signals on, and stop() ends it without a restart", async () => {
    const { clock, s, sup } = setup();
    sup.start();
    last(s.children).exitOnSignal = false;
    sup.forwardSignal("SIGHUP");
    expect(last(s.children).signals).toEqual(["SIGHUP"]);
    const stopped = sup.stop();
    await clock.advance(5_000);
    expect(last(s.children).signals).toEqual(["SIGHUP", "SIGTERM"]);
    await clock.advance(6_000); // the 10 s grace is over: SIGKILL
    last(s.children).die(137);
    await stopped;
    expect(last(s.children).signals).toContain("SIGKILL");
    await clock.advance(10 * 60_000);
    expect(s.children).toHaveLength(1);
  });

  it("its output goes to the log only through the scrub", async () => {
    const { s, sup, lines } = setup();
    sup.start();
    const out = last(s.children);
    out.stdout.write("INFO Started the daemon\n");
    out.stderr.write("WARN failed for +15550177 with 99999999-aaaa-4bbb-8ccc-dddddddddddd\n");
    out.stdout.write("partial line without newline");
    out.stdout.end();
    await new Promise((r) => setImmediate(r));
    const text = lines.join("\n");
    expect(text).toContain("INFO Started the daemon");
    expect(text).toContain("[scrubbed signal-cli line]");
    expect(text).not.toContain("+15550177");
    expect(text).not.toContain("99999999-aaaa");
  });
});
