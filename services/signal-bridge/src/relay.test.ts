import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SYNTHETIC } from "../test/fake-signal-cli";
import { harness, ids, link, until, type Harness } from "../test/helpers";
import { AccountMap } from "./accounts";

let h: Harness | null = null;
/** signal-cli calls a request caused: `listAccounts` is the relay's own background read (each stream open, every 5 minutes, and the stream reopens after every link) */
const callsBesidesListAccounts = () => (h?.fake.calls ?? []).filter((c) => c.method !== "listAccounts");
afterEach(async () => {
  await h?.stop();
  h = null;
});

const sendBody = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  connection_id: ids.conn1,
  action_id: ids.action1,
  to: { kind: "direct", aci: SYNTHETIC.contact.uuid },
  text: "hello Alpha Co",
  ...over,
});
const acct = (): { number: string; aci: string } => ({ number: SYNTHETIC.accountA.number, aci: SYNTHETIC.accountA.aci });

describe("every /v1 request is checked first (spec 16.1)", () => {
  it("refuses unsigned, wrong secret, old, future, replayed, bad lane, tampered body: 401 and no signal-cli call", async () => {
    h = await harness({ accounts: false });
    const { call, fake, clock } = h;
    await until(() => fake.callsOf("listAccounts").length > 0); // the check at the first stream open (T-391)
    fake.resetCalls();
    const path = "/v1/contacts";
    const body = { connection_id: ids.conn1 };
    const bare = await fetch(`http://127.0.0.1:${h.app.port}${path}`, { method: "POST", body: JSON.stringify(body) });
    expect(bare.status).toBe(401);
    expect((await call("PKG", "POST", path, body, { secret: randomBytes(32).toString("hex") })).status).toBe(401);
    expect((await call("PKG", "POST", path, body, { secret: h.secrets["NC"]?.to ?? "" })).status).toBe(401); // another company's secret
    expect((await call("PKG", "POST", path, body, { secret: h.secrets["PKG"]?.from ?? "" })).status).toBe(401); // the other direction's secret
    expect((await call("PKG", "POST", path, body, { now: clock.now() - 61_000 })).json).toEqual({ error: "stale_timestamp" });
    expect((await call("PKG", "POST", path, body, { now: clock.now() + 61_000 })).status).toBe(401);
    const nonce = randomBytes(16).toString("base64url");
    const first = await call("PKG", "POST", path, body, { nonce });
    expect(first.status).not.toBe(401);
    expect((await call("PKG", "POST", path, body, { nonce })).json).toEqual({ error: "replayed_nonce" });
    expect((await call("ZZZ", "POST", path, body)).json).toEqual({ error: "unknown_lane" });
    const tampered = await call("PKG", "POST", path, body, { headers: { "X-Signal-Lane": "NC" } });
    expect(tampered.status).toBe(401);
    expect((await call("PKG", "GET", "/v1/nothing")).status).toBe(404); // signed, unknown path
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses a body over 256 KB with 413 and a bad body with 400", async () => {
    h = await harness({ accounts: false });
    await until(() => h?.fake.callsOf("listAccounts").length === 1);
    h.fake.resetCalls();
    expect((await h.call("PKG", "POST", "/v1/contacts", { connection_id: ids.conn1, pad: "x".repeat(300_000) })).status).toBe(413);
    expect((await h.call("PKG", "POST", "/v1/contacts", { connection_id: "nope" })).json).toEqual({ error: "bad_request" });
    expect((await h.call("PKG", "POST", "/v1/contacts", { connection_id: ids.conn1, extra: 1 })).json).toEqual({ error: "bad_request" });
    expect(callsBesidesListAccounts()).toHaveLength(0);
  });

  it("a request signed by company A naming company B's connection is 403 wrong_lane, before any signal-cli call (spec 16.2)", async () => {
    h = await harness();
    await link(h, "NC", ids.conn2, acct());
    h.fake.resetCalls();
    for (const [path, body] of [
      ["/v1/send", sendBody({ connection_id: ids.conn2 })],
      ["/v1/contacts", { connection_id: ids.conn2 }],
      ["/v1/groups", { connection_id: ids.conn2 }],
      ["/v1/unlink-local", { connection_id: ids.conn2 }],
      ["/v1/sent/lookup", { connection_id: ids.conn2, action_id: ids.action1 }],
      ["/v1/link/start", { connection_id: ids.conn2, device_name: "Nichols Portal" }],
    ] as const) {
      const r = await h.call("PKG", "POST", path, body);
      expect([r.status, r.json], path).toEqual([403, { error: "wrong_lane" }]);
    }
    expect((await h.call("PKG", "POST", "/v1/contacts", { connection_id: ids.conn3 })).json).toEqual({ error: "unknown_connection" });
    expect(callsBesidesListAccounts()).toHaveLength(0);
    // health shows only the signing company's connections
    const ph = (await h.call("PKG", "GET", "/v1/health")).json as { accounts: unknown[] };
    const nh = (await h.call("NC", "GET", "/v1/health")).json as { accounts: { connection_id: string }[] };
    expect(ph.accounts).toHaveLength(0);
    expect(nh.accounts.map((a) => a.connection_id)).toEqual([ids.conn2]);
  });

  it("a relay that serves no company refuses every /v1 request and still answers /healthz", async () => {
    h = await harness({ lanes: [], accounts: false });
    expect((await h.call("PKG", "GET", "/v1/health")).json).toEqual({ error: "unknown_lane" });
    expect((await fetch(`http://127.0.0.1:${h.app.port}/healthz`)).status).toBe(200);
    expect(h.spawns.calls).toHaveLength(0); // signal-cli is not started
  });
});

describe("link (spec 6.1)", () => {
  it("startLink then finishLink in the background; the number is kept only in the account map; the hint is the last two digits", async () => {
    h = await harness();
    h.fake.prepareLink({ ...acct() });
    const start = await h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" });
    expect(start.status).toBe(200);
    const s = start.json as { attempt_id: string; link_uri: string; expires_at: string };
    expect(s.link_uri.startsWith("sgnl://linkdevice?")).toBe(true);
    expect(new Date(s.expires_at).getTime()).toBe(h.clock.now() + 180_000);
    const waiting = await h.call("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: s.attempt_id });
    expect(waiting.json).toEqual({ state: "waiting" });
    await until(() => h?.fake.callsOf("finishLink").length === 1);
    expect(h.fake.callsOf("finishLink")[0]?.params).toEqual({ deviceLinkUri: s.link_uri, deviceName: "Nichols Portal" });
    await new Promise((r) => setImmediate(r));
    h.fake.completeLink(s.link_uri);
    await until(async () => ((await h?.call("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: s.attempt_id }))?.json as { state: string }).state === "linked");
    const done = await h.call("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: s.attempt_id });
    expect(done.json).toEqual({ state: "linked", aci: SYNTHETIC.accountA.aci, number_hint: "00" });
    // the finished link reopens the event stream once (signal-cli fixes a stream's accounts when it opens)
    await until(() => (h?.logs.filter((l) => l.includes('"event":"stream_reopen"')).length ?? 0) === 1);
    expect(done.text).not.toContain("+1555");
    const file = join(h.dir, "relay", "accounts.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain(SYNTHETIC.accountA.number); // the one place
    for (const name of readdirSync(join(h.dir, "relay"))) if (statSync(join(h.dir, "relay", name)).isFile() && name !== "accounts.json") expect(readFileSync(join(h.dir, "relay", name), "utf8")).not.toContain("+15550100");
    // a second start for a linked connection is refused
    expect((await h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" })).status).toBe(400);
  });

  it("refuses another device name, a second waiting attempt, and a status asked in another company", async () => {
    h = await harness();
    expect((await h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Other Name" })).status).toBe(400);
    const a = (await h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" })).json as { attempt_id: string };
    expect((await h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" })).status).toBe(409);
    expect((await h.call("NC", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: a.attempt_id })).json).toEqual({ error: "wrong_lane" });
    expect((await h.call("NC", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" })).json).toEqual({ error: "wrong_lane" });
  });

  it("the attempt expires after 3 minutes; a code scanned late is taken out of signal-cli again", async () => {
    h = await harness();
    h.fake.prepareLink({ ...acct() });
    const s = (await h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" })).json as { attempt_id: string; link_uri: string };
    await until(() => h?.fake.callsOf("finishLink").length === 1);
    await h.clock.advance(181_000);
    expect((await h.call("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: s.attempt_id })).json).toEqual({ state: "expired" });
    h.fake.completeLink(s.link_uri);
    await until(() => h?.fake.callsOf("deleteLocalAccountData").length === 1);
    expect(h.fake.callsOf("deleteLocalAccountData")[0]?.params).toEqual({ account: SYNTHETIC.accountA.number, ignoreRegistered: true });
    expect((await h.call("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: s.attempt_id })).json).toEqual({ state: "expired" });
    expect(new AccountMap(join(h.dir, "relay")).get(ids.conn1)).toBeUndefined();
    expect(h.logs.some((l) => l.includes('"event":"stream_reopen"'))).toBe(false); // nothing new to carry: the stream stays as it is
  });

  it("a failed link is `failed`; an unknown attempt reads as expired; the same account in a second connection is refused and left alone", async () => {
    h = await harness();
    const s = (await h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn1, device_name: "Nichols Portal" })).json as { attempt_id: string; link_uri: string };
    await until(() => h?.fake.callsOf("finishLink").length === 1);
    await new Promise((r) => setImmediate(r));
    h.fake.failLink(s.link_uri);
    await until(async () => ((await h?.call("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: s.attempt_id }))?.json as { state: string }).state === "failed");
    expect((await h.call("PKG", "POST", "/v1/link/status", { connection_id: ids.conn1, attempt_id: "99999999-9999-4999-8999-999999999999" })).json).toEqual({ state: "expired" });
    expect(h.logs.some((l) => l.includes('"event":"stream_reopen"'))).toBe(false);

    await link(h, "PKG", ids.conn2, acct());
    h.fake.prepareLink({ ...acct() });
    const again = (await h.call("NC", "POST", "/v1/link/start", { connection_id: ids.conn3, device_name: "Nichols Portal" })).json as { attempt_id: string; link_uri: string };
    await until(() => h?.fake.callsOf("finishLink").length === 3);
    await new Promise((r) => setImmediate(r));
    h.fake.completeLink(again.link_uri);
    await until(async () => ((await h?.call("NC", "POST", "/v1/link/status", { connection_id: ids.conn3, attempt_id: again.attempt_id }))?.json as { state: string }).state === "failed");
    expect(new AccountMap(join(h.dir, "relay")).get(ids.conn3)).toBeUndefined();
    expect(h.fake.callsOf("deleteLocalAccountData")).toHaveLength(0);
  });
});

describe("send once per action_id (spec 6.4)", () => {
  it("sends, passes the result types on without any address, and an action id already sent never reaches signal-cli again", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    const first = await h.call("PKG", "POST", "/v1/send", sendBody());
    expect(first.status).toBe(200);
    const f = first.json as { state: string; timestamp: number; results: unknown[] };
    expect(f).toMatchObject({ state: "sent", results: [{ type: "SUCCESS" }] });
    expect(first.text).not.toContain(SYNTHETIC.contact.uuid);
    expect(first.text).not.toContain("+1555");
    expect(h.fake.sent).toHaveLength(1);
    expect(h.fake.sent[0]).toMatchObject({ account: SYNTHETIC.accountA.aci, recipient: [SYNTHETIC.contact.uuid], message: "hello Alpha Co" });
    expect(h.fake.callsOf("send")[0]?.params["account"]).toBe(SYNTHETIC.accountA.number);
    await h.clock.advance(3_000);
    const second = await h.call("PKG", "POST", "/v1/send", sendBody({ text: "a different text" }));
    expect(second.json).toEqual({ state: "already_sent", timestamp: f.timestamp, results: [{ type: "SUCCESS" }] });
    expect(h.fake.sent).toHaveLength(1);
    expect((await h.call("PKG", "POST", "/v1/sent/lookup", { connection_id: ids.conn1, action_id: ids.action1 })).json).toEqual({ state: "sent", timestamp: f.timestamp, results: [{ type: "SUCCESS" }] });
    expect((await h.call("PKG", "POST", "/v1/sent/lookup", { connection_id: ids.conn1, action_id: ids.action2 })).json).toEqual({ state: "not_sent" });
  });

  it("a group send gives one result per member; every result type is passed on", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    for (const type of ["NETWORK_FAILURE", "UNREGISTERED_FAILURE", "IDENTITY_FAILURE", "RATE_LIMIT_FAILURE", "INVALID_PRE_KEY_FAILURE"] as const) {
      h.fake.switches.sendResult = type;
      await h.clock.advance(3_000);
      const id = `${randomBytes(4).toString("hex")}-0000-4000-8000-000000000000`;
      const r = await h.call("PKG", "POST", "/v1/send", sendBody({ action_id: id, to: { kind: "group", group_id: SYNTHETIC.groupId } }));
      expect(r.json).toMatchObject({ state: "sent", results: [{ type }] });
    }
    expect(h.fake.sent.every((s) => s.groupId === SYNTHETIC.groupId && s.recipient === null || s.recipient !== null)).toBe(true);
  });

  it("the record is written BEFORE the call: a crash between the two answers unknown and never sends again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "signal-crash-"));
    try {
      h = await harness({ dir });
      await link(h, "PKG", ids.conn1, acct());
      // what a crash leaves: a record in "sending", on the volume, and nothing sent
      writeFileSync(join(dir, "relay", "sent", `${ids.action1}.json`), JSON.stringify({ action_id: ids.action1, connection_id: ids.conn1, lane: "PKG", state: "sending", created_at: h.clock.now() }));
      const fake = h.fake;
      await h.app.close();
      const again = await harness({ dir, fake, clock: h.clock });
      h = again;
      expect((await h.call("PKG", "POST", "/v1/sent/lookup", { connection_id: ids.conn1, action_id: ids.action1 })).json).toEqual({ state: "unknown" });
      const r = await h.call("PKG", "POST", "/v1/send", sendBody());
      expect([r.status, r.json]).toEqual([409, { error: "busy" }]);
      expect(fake.sent).toHaveLength(0);
      expect(fake.callsOf("send")).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the record exists while signal-cli is still being called (the file is there before the answer)", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    h.fake.switches.delayMs["send"] = 150;
    const pending = h.call("PKG", "POST", "/v1/send", sendBody());
    await until(() => h?.fake.callsOf("send").length === 1);
    const rec = JSON.parse(readFileSync(join(h.dir, "relay", "sent", `${ids.action1}.json`), "utf8")) as { state: string };
    expect(rec.state).toBe("sending");
    expect((await h.call("PKG", "POST", "/v1/send", sendBody())).json).toEqual({ error: "busy" }); // the same action in flight
    expect((await pending).status).toBe(200);
  });

  it("a send that went out and never answered is recorded unknown; lookup says unknown; a retry never sends again", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    h.fake.switches.hang["send"] = "after";
    const r = await h.call("PKG", "POST", "/v1/send", sendBody());
    expect([r.status, r.json]).toEqual([504, { error: "unavailable" }]);
    expect(h.fake.sent).toHaveLength(1);
    expect((await h.call("PKG", "POST", "/v1/sent/lookup", { connection_id: ids.conn1, action_id: ids.action1 })).json).toEqual({ state: "unknown" });
    h.fake.switches.hang = {};
    await h.clock.advance(3_000);
    expect((await h.call("PKG", "POST", "/v1/send", sendBody())).json).toEqual({ error: "busy" });
    expect(h.fake.sent).toHaveLength(1);
  });

  it("an answer of signal-cli with an error is `not_sent` and refused `unavailable`; the same action is never sent later", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    h.fake.switches.errors["send"] = { code: -1, message: "boom +15550142" };
    const r = await h.call("PKG", "POST", "/v1/send", sendBody());
    expect(r.json).toEqual({ state: "refused", code: "unavailable" });
    expect(r.text).not.toContain("boom");
    h.fake.switches.errors = {};
    await h.clock.advance(3_000);
    expect((await h.call("PKG", "POST", "/v1/send", sendBody())).json).toEqual({ state: "refused", code: "unavailable" });
    expect((await h.call("PKG", "POST", "/v1/sent/lookup", { connection_id: ids.conn1, action_id: ids.action1 })).json).toEqual({ state: "not_sent" });
    expect(h.fake.sent).toHaveLength(0);
  });

  it("signal-cli not reachable at all: nothing was sent, refused unavailable", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    const fake = h.fake;
    await fake.stop();
    const r = await h.call("PKG", "POST", "/v1/send", sendBody());
    expect(r.json).toEqual({ state: "refused", code: "unavailable" });
    h.fake = fake; // stop() below stops it again: harmless
  });

  it("a malformed answer of signal-cli is recorded unknown", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    h.fake.switches.sendResult = "SUCCESS";
    const orig = h.fake.switches.errors;
    expect(orig).toEqual({});
    // an unknown result type cannot be produced by the fake; the relay's parser is exercised through a result without a timestamp
    const rpc = (h.app.relay as unknown as { o: { cli: { rpc: (m: string, p: unknown) => Promise<unknown> } } }).o.cli;
    const real = rpc.rpc.bind(rpc);
    rpc.rpc = async (m, p) => (m === "send" ? { results: [] } : real(m, p));
    const r = await h.call("PKG", "POST", "/v1/send", sendBody());
    expect(r.status).toBe(502);
    expect((await h.call("PKG", "POST", "/v1/sent/lookup", { connection_id: ids.conn1, action_id: ids.action1 })).json).toEqual({ state: "unknown" });
  });

  it("the same action id for another connection or company is refused", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    await link(h, "NC", ids.conn2, { number: SYNTHETIC.accountB.number, aci: SYNTHETIC.accountB.aci });
    await h.call("PKG", "POST", "/v1/send", sendBody());
    expect((await h.call("NC", "POST", "/v1/send", sendBody({ connection_id: ids.conn2 }))).json).toEqual({ error: "wrong_lane" });
    expect((await h.call("NC", "POST", "/v1/sent/lookup", { connection_id: ids.conn2, action_id: ids.action1 })).json).toEqual({ error: "wrong_lane" });
  });

  it("rate limits: one send per 2 seconds, 60 an hour, per connection", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    const act = (n: number): string => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
    expect((await h.call("PKG", "POST", "/v1/send", sendBody({ action_id: act(1) }))).json).toMatchObject({ state: "sent" });
    expect((await h.call("PKG", "POST", "/v1/send", sendBody({ action_id: act(2) }))).json).toEqual({ state: "refused", code: "rate_limited" });
    expect((await h.call("PKG", "POST", "/v1/sent/lookup", { connection_id: ids.conn1, action_id: act(2) })).json).toEqual({ state: "not_sent" });
    expect(h.fake.sent).toHaveLength(1);
    let sent = 1;
    for (let i = 3; i < 100; i += 1) {
      await h.clock.advance(2_000);
      const r = (await h.call("PKG", "POST", "/v1/send", sendBody({ action_id: act(i) }))).json as { state: string; code?: string };
      if (r.state === "sent") sent += 1;
      else {
        expect(r).toEqual({ state: "refused", code: "rate_limited" });
        break;
      }
    }
    expect(sent).toBe(60);
    await h.clock.advance(3_600_000);
    expect((await h.call("PKG", "POST", "/v1/send", sendBody({ action_id: act(500) }))).json).toMatchObject({ state: "sent" });
  });

  it("refuses by schema: two recipients, attachments, mentions, quotes, edits, long or control-character text", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    h.fake.resetCalls();
    const bad: Record<string, unknown>[] = [
      sendBody({ to: [{ kind: "direct", aci: SYNTHETIC.contact.uuid }, { kind: "direct", aci: SYNTHETIC.accountB.aci }] }),
      sendBody({ attachments: ["x"] }),
      sendBody({ mentions: ["x"] }),
      sendBody({ quote: { id: 1 } }),
      sendBody({ edit_timestamp: 1 }),
      sendBody({ text: "x".repeat(2_001) }),
      sendBody({ text: "bell\u0007" }),
      sendBody({ text: "" }),
      sendBody({ to: { kind: "direct", aci: "+15550142" } }),
    ];
    for (const b of bad) expect((await h.call("PKG", "POST", "/v1/send", b)).json).toEqual({ error: "bad_request" });
    expect(callsBesidesListAccounts()).toHaveLength(0);
  });
});

describe("contacts and groups", () => {
  it("contacts: account id and name only, no numbers, unregistered and number-only contacts left out, deduped", async () => {
    h = await harness({ accounts: false });
    const many = Array.from({ length: 2_100 }, (_, i) => ({ number: `+1555${String(i).padStart(7, "0")}`, uuid: `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000001`, name: `Person ${i}` }));
    await link(h, "PKG", ids.conn1, acct());
    h.fake.addAccount({ ...SYNTHETIC.accountA, contacts: [...many, { number: "+15550199", uuid: null, name: "Number Only" }, { number: null, uuid: SYNTHETIC.contact.uuid.toUpperCase(), name: "Dup Upper" }, { number: null, uuid: SYNTHETIC.accountB.aci, name: "Gone", unregistered: true }] });
    // (the account is replaced in the fake with a long contact list)
    const r = await h.call("PKG", "POST", "/v1/contacts", { connection_id: ids.conn1 });
    expect([r.status]).toEqual([200]);
    const list = r.json as { aci: string; name: string | null }[];
    expect(list).toHaveLength(2_000);
    expect(r.text).not.toContain("+1555");
    expect(r.text).not.toContain("Dup Upper".toUpperCase());
    expect(r.text).not.toContain("Number Only");
    expect(r.text).not.toContain("Gone");
    expect(Object.keys(list[0] ?? {}).sort()).toEqual(["aci", "name"]);
    expect(new Set(list.map((c) => c.aci)).size).toBe(2_000);
  });

  it("groups: id, name and member count; names cut at 80 characters; at most 500", async () => {
    h = await harness({ accounts: false });
    const groups = Array.from({ length: 520 }, (_, i) => ({ id: Buffer.from(`group-${i}-padding-padding`).toString("base64"), name: i === 0 ? "N".repeat(200) : `Group ${i}`, members: [{ number: "+15550142", uuid: SYNTHETIC.contact.uuid }, { number: null, uuid: SYNTHETIC.accountB.aci }] }));
    h.fake.prepareLink({ ...acct(), groups });
    await link(h, "PKG", ids.conn1, acct());
    const r = await h.call("PKG", "POST", "/v1/groups", { connection_id: ids.conn1 });
    const list = r.json as { group_id: string; name: string | null; member_count: number }[];
    expect(list).toHaveLength(500);
    expect(list.every((g) => g.member_count === 2)).toBe(true);
    expect(list.every((g) => (g.name ?? "").length <= 80)).toBe(true);
    expect(r.text).not.toContain("+1555");
  });

  it("an unlinked account answers unavailable", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    const contacts = await h.call("PKG", "POST", "/v1/contacts", { connection_id: ids.conn1 });
    expect(contacts.json).toEqual([{ aci: SYNTHETIC.contact.uuid, name: "Test Person" }]);
    h.fake.unlink(SYNTHETIC.accountA.aci);
    expect((await h.call("PKG", "POST", "/v1/groups", { connection_id: ids.conn1 })).json).toEqual({ error: "unavailable" });
  });
});

describe("local unlink (spec 6.1)", () => {
  it("calls deleteLocalAccountData and nothing else that changes an account", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    h.fake.resetCalls();
    expect((await h.call("PKG", "POST", "/v1/unlink-local", { connection_id: ids.conn1 })).json).toEqual({ state: "removed" });
    expect(h.fake.callsOf("deleteLocalAccountData")).toHaveLength(1);
    expect(h.fake.callsOf("deleteLocalAccountData")[0]?.params).toEqual({ account: SYNTHETIC.accountA.number, ignoreRegistered: true });
    expect(new Set(callsBesidesListAccounts().map((c) => c.method))).toEqual(new Set(["deleteLocalAccountData"]));
    expect(h.fake.hasAccount(SYNTHETIC.accountA.aci)).toBe(false);
    expect((await h.call("PKG", "POST", "/v1/send", sendBody())).json).toEqual({ error: "unknown_connection" });
    expect((await h.call("PKG", "POST", "/v1/unlink-local", { connection_id: ids.conn1 })).json).toEqual({ state: "removed" }); // again: nothing known
  });

  it("an unlink that signal-cli refuses while the account is still listed is unavailable, and the entry stays", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    h.fake.switches.errors["deleteLocalAccountData"] = { code: -1, message: "no" };
    expect((await h.call("PKG", "POST", "/v1/unlink-local", { connection_id: ids.conn1 })).json).toEqual({ error: "unavailable" });
    expect(new AccountMap(join(h.dir, "relay")).get(ids.conn1)).toBeUndefined(); // in memory only in the live map
    h.fake.switches.errors = {};
    expect((await h.call("PKG", "POST", "/v1/send", sendBody())).status).toBe(200);
  });
});

describe("health (spec 6.1)", () => {
  it("answers for the signing company's connections, with the program version and instance_ok", async () => {
    h = await harness();
    await link(h, "PKG", ids.conn1, acct());
    const r = await h.call("PKG", "GET", "/v1/health");
    expect(r.json).toEqual({
      relay_version: "0.1.0",
      program_version: "0.14.11",
      program_released_on: "1970-01-01",
      program_check_ok: true,
      instance_ok: true,
      accounts: [{ connection_id: ids.conn1, state: "ok", last_event_at: null }],
      queue: { pending: 0, oldest_at: null, dropped_total: 0 },
    });
    h.fake.switches.checkStatus = 503;
    const down = (await h.call("PKG", "GET", "/v1/health")).json as { program_check_ok: boolean; accounts: { state: string }[] };
    expect(down.program_check_ok).toBe(false);
    expect(down.accounts[0]?.state).toBe("unknown");
  });

  it("reads the release date from the version file, and shows the seams' numbers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "signal-ver-"));
    try {
      const versionFile = join(dir, "signal-cli.version");
      writeFileSync(versionFile, "version=0.14.11\nsha256=abc\nreleased_on: 2026-12-07\n");
      h = await harness({ app: { versionFile, seams: { queueStats: () => ({ pending: 3, oldest_at: "2026-12-09T10:00:00.000Z", dropped_total: 2 }), lastEventAt: () => "2026-12-09T11:00:00.000Z" } } });
      await link(h, "PKG", ids.conn1, acct());
      const r = (await h.call("PKG", "GET", "/v1/health")).json as { program_released_on: string; queue: unknown; accounts: { last_event_at: string }[] };
      expect(r.program_released_on).toBe("2026-12-07");
      expect(r.queue).toEqual({ pending: 3, oldest_at: "2026-12-09T10:00:00.000Z", dropped_total: 2 });
      expect(r.accounts[0]?.last_event_at).toBe("2026-12-09T11:00:00.000Z");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("unlinked device (spec 6.2, 16.15)", () => {
  it("an account no longer listed is unlinked in health, its sends are refused, and the hook fires once", async () => {
    const events: { connection_id: string; lane: string }[] = [];
    h = await harness({ app: { seams: { onUnlinked: (e) => void events.push(e) } } });
    await link(h, "PKG", ids.conn1, acct());
    h.fake.unlink(SYNTHETIC.accountA.aci);
    await h.clock.advance(5 * 60_000 + 1_000);
    expect(events).toEqual([expect.objectContaining({ connection_id: ids.conn1, lane: "PKG" })]);
    const health = (await h.call("PKG", "GET", "/v1/health")).json as { accounts: { state: string }[] };
    expect(health.accounts[0]?.state).toBe("unlinked");
    h.fake.resetCalls();
    expect((await h.call("PKG", "POST", "/v1/send", sendBody())).json).toEqual({ state: "refused", code: "unlinked" });
    expect(h.fake.callsOf("send")).toHaveLength(0);
    await h.clock.advance(20 * 60_000);
    expect(events).toHaveLength(1); // one event, not one per check
    // the state is on the volume: a restart does not announce it again
    const reloaded = new AccountMap(join(h.dir, "relay"));
    reloaded.load();
    expect(reloaded.get(ids.conn1)?.unlinked_at).not.toBeNull();
  });

  it("is also noticed after a failed request for the account, without waiting 5 minutes", async () => {
    const events: string[] = [];
    h = await harness({ app: { seams: { onUnlinked: (e) => void events.push(e.connection_id) } } });
    await link(h, "PKG", ids.conn1, acct());
    await h.clock.advance(11_000); // past the 10 s gap between two checks
    h.fake.unlink(SYNTHETIC.accountA.aci);
    const r = await h.call("PKG", "POST", "/v1/send", sendBody());
    expect(r.json).toEqual({ state: "refused", code: "unlinked" });
    expect(events).toEqual([ids.conn1]);
    expect(h.fake.sent).toHaveLength(0);
  });

  it("a failed listAccounts marks nothing", async () => {
    const events: string[] = [];
    h = await harness({ app: { seams: { onUnlinked: (e) => void events.push(e.connection_id) } } });
    await link(h, "PKG", ids.conn1, acct());
    h.fake.switches.errors["listAccounts"] = { code: -1, message: "x" };
    await h.clock.advance(5 * 60_000 + 1_000);
    expect(events).toEqual([]);
    expect(((await h.call("PKG", "GET", "/v1/health")).json as { accounts: { state: string }[] }).accounts[0]?.state).toBe("unknown");
  });
});
