import { request } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SYNTHETIC, startFakeSignalCli } from "../test/fake-signal-cli";
import { FakeClock, harness, ids, link, until, type Harness } from "../test/helpers";
import { startRelay } from "./app";
import { loadConfig } from "./config";
import { SCRUBBED_LINE } from "./log";

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
});

/** GET with an explicit Host header (fetch cannot set it) */
function getWithHost(port: number, path: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", headers: { Host: host } }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("GET /healthz (spec 4.5)", () => {
  it("answers whatever the Host header is, unsigned, and with no details", async () => {
    h = await harness();
    for (const host of ["healthcheck.railway.app", "anything.example.test", "127.0.0.1:1"]) {
      const r = await getWithHost(h.app.port, "/healthz", host);
      expect([r.status, r.body], host).toEqual([200, "ok"]);
    }
    const post = await fetch(`http://127.0.0.1:${h.app.port}/healthz`, { method: "POST" });
    expect(post.status).toBe(404);
  });

  it("is 503 when signal-cli stops answering after it had answered, and 200 again when it is back", async () => {
    h = await harness();
    expect((await getWithHost(h.app.port, "/healthz", "healthcheck.railway.app")).status).toBe(200);
    h.fake.switches.checkStatus = 503;
    const r = await getWithHost(h.app.port, "/healthz", "healthcheck.railway.app");
    expect([r.status, r.body]).toEqual([503, "unavailable"]);
    h.fake.switches.checkStatus = 200;
    expect((await getWithHost(h.app.port, "/healthz", "x")).status).toBe(200);
  });

  it("during the first start (signal-cli not answering yet) it is 200 for 3 minutes, then 503", async () => {
    h = await harness();
    h.fake.switches.checkStatus = 503;
    expect((await getWithHost(h.app.port, "/healthz", "x")).status).toBe(200);
    await h.clock.advance(181_000);
    expect((await getWithHost(h.app.port, "/healthz", "x")).status).toBe(503);
  });
});

describe("a relay that cannot work ends itself with a non-zero exit (the platform restarts a process that exited)", () => {
  it("signal-cli over its restart limit", async () => {
    h = await harness();
    for (let i = 0; i < 5; i += 1) {
      h.spawns.children[h.spawns.children.length - 1]?.die(1);
      await h.clock.advance(60_000);
    }
    expect(h.fatals).toEqual([]);
    h.spawns.children[h.spawns.children.length - 1]?.die(1);
    await h.clock.advance(1_000);
    expect(h.fatals).toEqual(["signal_cli_restart_limit"]);
    expect(h.logs.some((l) => l.includes('"event":"fatal"') && l.includes("signal_cli_restart_limit"))).toBe(true);
  });

  it("the lock lost to another instance", async () => {
    h = await harness();
    writeFileSync(join(h.dir, "relay", "instance.lock"), JSON.stringify({ id: "someone-else", heartbeat_at: h.clock.now() }));
    await h.clock.advance(30_000);
    expect(h.fatals).toEqual(["lock_lost"]);
  });

  it("a second instance: waits for a fresh heartbeat, starts no signal-cli, then second_instance after 5 minutes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "signal-second-"));
    const clock = new FakeClock();
    try {
      writeFileSync(join(dir, "relay"), ""); // placeholder removed below
      rmSync(join(dir, "relay"));
      const fake = await startFakeSignalCli({ accounts: [] });
      // the first instance
      const first = await harness({ dir, clock, fake });
      // a second one on the same volume
      const fatals: string[] = [];
      const heartbeat = clock.every(30_000, () => void 0);
      const secondStart = harness({ dir, clock, fake, app: { fatal: (c) => fatals.push(c) } });
      await until(() => clock.pending > 0);
      // keep the first instance's heartbeat fresh while the second waits
      let finished: Harness | null = null;
      void secondStart.then((x) => (finished = x));
      for (let i = 0; i < 11 && finished === null; i += 1) await clock.advance(30_000);
      await until(() => finished !== null);
      expect(fatals).toEqual(["second_instance"]);
      expect((finished as Harness | null)?.spawns.calls).toHaveLength(0); // signal-cli never started by the second
      expect(first.spawns.calls).toHaveLength(1);
      heartbeat();
      await (finished as Harness | null)?.app.close();
      await first.app.close();
      await fake.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a missing variable stops the relay before it starts, naming only the variable (the configuration is loaded first)", () => {
    expect(() => loadConfig({ PORT: "8080", SIGNAL_LANES: "PKG,NC", SIGNAL_BRIDGE_ID: "b", PORTAL_ORIGIN: "https://p.example.test", SIGNAL_LANE_PKG_TO_BRIDGE: "a".repeat(64), SIGNAL_LANE_PKG_FROM_BRIDGE: "b".repeat(64), SIGNAL_LANE_NC_TO_BRIDGE: "c".repeat(64) })).toThrow("config: SIGNAL_LANE_NC_FROM_BRIDGE is missing");
  });
});

describe("files on the volume", () => {
  it("are readable by the service user only, and the volume is only the data directory that was given", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, { number: SYNTHETIC.accountA.number, aci: SYNTHETIC.accountA.aci });
    await h.call("PKG", "POST", "/v1/send", { connection_id: ids.conn1, action_id: ids.action1, to: { kind: "direct", aci: SYNTHETIC.contact.uuid }, text: "hi" });
    for (const f of ["accounts.json", "log.key", "instance.lock", `sent/${ids.action1}.json`]) expect(statSync(join(h.dir, "relay", f)).mode & 0o777, f).toBe(0o600);
    expect(statSync(join(h.dir, "relay")).mode & 0o777).toBe(0o700);
    expect(statSync(join(h.dir, "relay", "sent")).mode & 0o777).toBe(0o700);
  });

  it("a corrupt account map stops the relay at start instead of starting empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "signal-corrupt-"));
    try {
      const first = await harness({ dir });
      await first.app.close();
      await first.fake.stop();
      writeFileSync(join(dir, "relay", "accounts.json"), "{ not json");
      await expect(startRelay({ config: loadConfig({ PORT: "1" }), dataDir: dir, fatal: () => undefined, sink: () => undefined, listenPort: 0 })).rejects.toMatchObject({ code: "accounts_file_corrupt" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("canary: no text, number, account id, group id, link URI, secret or signature in any log line or error answer (spec 6.5)", () => {
  it("holds over a whole session, including signal-cli's own output lines", async () => {
    const CANARY_TEXT = "CANARYTEXT-zq9x";
    const CANARY_NUMBER = "+15550177";
    const CANARY_ACI = "c4c4c4c4-c4c4-44c4-84c4-c4c4c4c4c4c4";
    const CANARY_GROUP = "Q0FOQVJZR1JPVVBJREZPUlRFU1RTMTIzNDU2Nzg5MA==";
    const CANARY_NAME = "CANARYNAME-Person";
    h = await harness({ accounts: false });
    const errors: string[] = [];
    const errCall: Harness["call"] = async (...args) => {
      const r = await h?.call(...args);
      if (r === undefined) throw new Error("no harness");
      if (r.status >= 300) errors.push(r.text);
      return r;
    };
    h.fake.prepareLink({ number: CANARY_NUMBER, aci: CANARY_ACI, contacts: [{ number: CANARY_NUMBER, uuid: CANARY_ACI, name: CANARY_NAME }], groups: [{ id: CANARY_GROUP, name: CANARY_NAME, members: [{ number: CANARY_NUMBER, uuid: CANARY_ACI }] }] });
    const start = await errCall("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" });
    const uri = (start.json as { link_uri: string }).link_uri;
    await until(() => h?.fake.callsOf("finishLink").length === 1);
    await new Promise((r) => setImmediate(r));
    h.fake.completeLink(uri);
    await until(async () => ((await errCall("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: (start.json as { attempt_id: string }).attempt_id })).json as { state: string }).state === "linked");

    // sends: one fine, repeats, a signal-cli error that echoes the number and the text, a hang
    const sendBody = (action: string, text = CANARY_TEXT): Record<string, unknown> => ({ connection_id: ids.conn1, action_id: action, to: { kind: "group", group_id: CANARY_GROUP }, text });
    await errCall("PKG", "POST", "/v1/send", sendBody(ids.action1));
    await h.clock.advance(3_000);
    await errCall("PKG", "POST", "/v1/send", sendBody(ids.action1));
    h.fake.switches.errors["send"] = { code: -1, message: `failed for ${CANARY_NUMBER} ${CANARY_TEXT} ${CANARY_ACI} ${CANARY_GROUP}` };
    await errCall("PKG", "POST", "/v1/send", sendBody(ids.action2));
    h.fake.switches.errors = {};
    h.fake.switches.hang["send"] = "after";
    await h.clock.advance(3_000);
    await errCall("PKG", "POST", "/v1/send", sendBody(ids.action3));
    h.fake.switches.hang = {};
    // bad requests with the canaries in the body, a wrong company, a bad signature
    await errCall("PKG", "POST", "/v1/send", { ...sendBody(ids.action1), to: { kind: "direct", aci: CANARY_NUMBER }, text: CANARY_TEXT });
    await errCall("PKG", "POST", "/v1/send", { ...sendBody(ids.action1), attachments: [CANARY_TEXT] });
    await errCall("NC", "POST", "/v1/send", sendBody(ids.action1));
    const badSecret = "5".repeat(64);
    await errCall("PKG", "POST", "/v1/send", sendBody(ids.action1), { secret: badSecret });
    await errCall("PKG", "POST", "/v1/contacts", { connection_id: ids.conn1 });
    await errCall("PKG", "POST", "/v1/groups", { connection_id: ids.conn1 });
    // signal-cli's own output lines through the scrub
    const child = h.spawns.children[0];
    for (const line of [`WARN failed for ${CANARY_NUMBER}`, `ERROR user ${CANARY_ACI}`, `INFO group ${CANARY_GROUP}`, `INFO link ${uri}`, "INFO Started fine", `sgnl://linkdevice?uuid=${CANARY_NAME}`]) child?.stderr.write(`${line}\n`);
    // unlinked and unlink-local
    h.fake.unlink(CANARY_ACI);
    await h.clock.advance(5 * 60_000 + 1_000);
    await errCall("PKG", "POST", "/v1/send", sendBody("a9a9a9a9-a9a9-49a9-89a9-a9a9a9a9a9a9"));
    await errCall("PKG", "POST", "/v1/unlink-local", { connection_id: ids.conn1 });
    await h.clock.advance(1_000);

    const forbidden = [CANARY_TEXT, CANARY_NUMBER, CANARY_NUMBER.slice(1), CANARY_ACI, CANARY_GROUP, CANARY_NAME, uri, "sgnl://", badSecret, h.secrets["PKG"]?.to ?? "?", h.secrets["PKG"]?.from ?? "?", h.secrets["NC"]?.to ?? "?", h.secrets["NC"]?.from ?? "?", readFileSync(join(h.dir, "relay", "log.key"), "utf8").trim()];
    expect(h.logs.length).toBeGreaterThan(10);
    expect(errors.length).toBeGreaterThanOrEqual(5);
    for (const text of [...h.logs, ...errors]) for (const f of forbidden) expect(text.includes(f), `${f.slice(0, 12)} in ${text.slice(0, 80)}`).toBe(false);
    // no signature value either (64 hex characters) in a log line
    for (const l of h.logs) expect(/[0-9a-f]{64}/.test(l)).toBe(false);
    // the scrub did its work, and an ordinary line passed
    expect(h.logs.filter((l) => l.includes(SCRUBBED_LINE)).length).toBe(5);
    expect(h.logs.some((l) => l.includes("INFO Started fine"))).toBe(true);
    // nothing printed the environment
    expect(h.logs.join("\n")).not.toMatch(/PORTAL_ORIGIN|SIGNAL_LANE_|process\.env/);
  });
});
