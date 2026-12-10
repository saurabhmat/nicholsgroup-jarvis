import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { normalizeReceive } from "@nichols/signal-wire";
import { FakeSignalCli, SYNTHETIC, startFakeSignalCli } from "./index";

const { accountA, accountB, contact, groupId, groupName } = SYNTHETIC;
let fake: FakeSignalCli;

beforeEach(async () => {
  fake = await startFakeSignalCli({
    accounts: [{ ...accountA, contacts: [{ number: contact.number, uuid: contact.uuid, name: contact.name }, { number: "+15550143", uuid: null, name: "Number Only" }], groups: [{ id: groupId, name: groupName, members: [{ number: contact.number, uuid: contact.uuid }, { number: "+15550144", uuid: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }] }] }],
    switches: { keepAliveMs: 0 },
  });
});
afterEach(async () => {
  await fake.stop();
});

async function rpc(method: string, params?: Record<string, unknown>, id: number | string | null = 1, timeoutMs = 2_000) {
  const res = await fetch(`${fake.url}/api/v1/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(id === null ? {} : { id }) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as { result?: unknown; error?: { code: number; message: string }; id: unknown }) : null };
}

/** reads SSE text until `until(text)` is true or the timeout passes */
async function readSse(headers: Record<string, string> = {}, query = "", until: (t: string) => boolean = () => true, ms = 1_000): Promise<string> {
  const ctl = new AbortController();
  const res = await fetch(`${fake.url}/api/v1/events${query}`, { headers, signal: ctl.signal });
  expect(res.status).toBe(200);
  const reader = res.body?.getReader();
  const dec = new TextDecoder();
  let text = "";
  const stop = setTimeout(() => ctl.abort(), ms);
  try {
    while (reader && !until(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
  } catch {
    /* aborted */
  } finally {
    clearTimeout(stop);
    ctl.abort();
  }
  return text;
}

describe("rpc basics", () => {
  it("answers version and listAccounts", async () => {
    expect((await rpc("version")).body?.result).toEqual({ version: "0.14.11" });
    expect((await rpc("listAccounts")).body?.result).toEqual([{ number: accountA.number, aci: accountA.aci }]);
  });

  it("an old version switch changes the answer", async () => {
    fake.switches.version = "0.13.0";
    expect((await rpc("version")).body?.result).toEqual({ version: "0.13.0" });
  });

  it("check answers 200, and the switch changes it", async () => {
    expect((await fetch(`${fake.url}/api/v1/check`)).status).toBe(200);
    fake.switches.checkStatus = 503;
    expect((await fetch(`${fake.url}/api/v1/check`)).status).toBe(503);
  });

  it("http rules of the daemon: 405, 415, 404, 421, a notification gets 201, junk gets a JSON-RPC parse error", async () => {
    expect((await fetch(`${fake.url}/api/v1/rpc`)).status).toBe(405);
    expect((await fetch(`${fake.url}/api/v1/rpc`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })).status).toBe(415);
    expect((await fetch(`${fake.url}/api/v1/nope`)).status).toBe(404);
    expect((await rpc("version", undefined, null)).status).toBe(201);
    const bad = await fetch(`${fake.url}/api/v1/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    expect(((await bad.json()) as { error: { code: number } }).error.code).toBe(-32700);
    // a Host header that is not local: node's fetch cannot set Host, so use a raw request
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve) => {
      const r = request(`${fake.url}/api/v1/check`, { headers: { host: "bridge.example.test" } }, (res) => resolve(res.statusCode ?? 0));
      r.end();
    });
    expect(status).toBe(421);
  });

  it("records every call, answers an unknown method with -32601, and keeps the params", async () => {
    const r = await rpc("updateProfile", { account: accountA.number, name: "x" });
    expect(r.body?.error?.code).toBe(-32601);
    expect(fake.callsOf("updateProfile")).toEqual([{ method: "updateProfile", params: { account: accountA.number, name: "x" }, account: accountA.number }]);
    fake.resetCalls();
    expect(fake.calls).toEqual([]);
  });
});

describe("contacts and groups", () => {
  it("listContacts has the fields of signal-cli's JsonContact (number, uuid, name) and a number-only contact has uuid null", async () => {
    const r = await rpc("listContacts", { account: accountA.number });
    const list = r.body?.result as { number: string | null; uuid: string | null; name: string }[];
    expect(list.map((c) => [c.uuid, c.name])).toEqual([[contact.uuid, contact.name], [null, "Number Only"]]);
  });

  it("listGroups has id, name and members with number and uuid", async () => {
    const r = await rpc("listGroups", { account: accountA.aci });
    const list = r.body?.result as { id: string; name: string; members: { uuid: string | null }[] }[];
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(groupId);
    expect(list[0]?.members).toHaveLength(2);
  });

  it("a request without an account, or for an unknown account, is refused", async () => {
    expect((await rpc("listContacts")).body?.error?.code).toBe(-32602);
    expect((await rpc("listContacts", { account: "+15550199" })).body?.error?.code).toBe(-32602);
  });
});

describe("link", () => {
  it("startLink then finishLink waits until the phone scans, then returns the number and ACI", async () => {
    fake.prepareLink(accountB);
    const start = await rpc("startLink");
    const uri = (start.body?.result as { deviceLinkUri: string }).deviceLinkUri;
    expect(uri).toMatch(/^sgnl:\/\/linkdevice\?uuid=/);
    const finishing = rpc("finishLink", { deviceLinkUri: uri, deviceName: "Nichols Portal" }, 2, 5_000);
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.pendingLinks).toEqual([uri]);
    fake.completeLink(uri);
    expect((await finishing).body?.result).toEqual({ number: accountB.number, aci: accountB.aci });
    expect((await rpc("listAccounts")).body?.result).toHaveLength(2);
  });

  it("a link that fails answers an error, and an unknown uri is refused", async () => {
    const uri = ((await rpc("startLink")).body?.result as { deviceLinkUri: string }).deviceLinkUri;
    const finishing = rpc("finishLink", { deviceLinkUri: uri }, 3, 5_000);
    await new Promise((r) => setTimeout(r, 50));
    fake.failLink(uri);
    expect((await finishing).body?.error).toBeTruthy();
    expect((await rpc("finishLink", { deviceLinkUri: "sgnl://linkdevice?uuid=nope" })).body?.error).toBeTruthy();
  });

  it("auto mode links at once, and a numberless account has number null", async () => {
    fake.switches.linkMode = "auto";
    fake.prepareLink({ aci: accountB.aci });
    const uri = ((await rpc("startLink")).body?.result as { deviceLinkUri: string }).deviceLinkUri;
    expect((await rpc("finishLink", { deviceLinkUri: uri, deviceName: "Nichols Portal" })).body?.result).toEqual({ number: null, aci: accountB.aci });
  });

  it("deleteLocalAccountData removes an unlinked account, and refuses a registered one unless ignoreRegistered", async () => {
    expect((await rpc("deleteLocalAccountData", { account: accountA.aci })).body?.error).toBeTruthy();
    expect(fake.hasAccount(accountA.aci)).toBe(true);
    expect((await rpc("deleteLocalAccountData", { account: accountA.aci, ignoreRegistered: true })).body?.result).toEqual({});
    expect(fake.hasAccount(accountA.aci)).toBe(false);
  });
});

describe("send", () => {
  it("one direct recipient: a timestamp and one SUCCESS result; recorded", async () => {
    const r = await rpc("send", { account: accountA.aci, recipient: [contact.uuid], message: "hello" });
    const result = r.body?.result as { timestamp: number; results: { type: string; recipientAddress: { uuid: string | null } }[] };
    expect(result.timestamp).toBeGreaterThan(0);
    expect(result.results.map((x) => [x.type, x.recipientAddress.uuid])).toEqual([["SUCCESS", contact.uuid]]);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ account: accountA.aci, recipient: [contact.uuid], groupId: null, message: "hello" });
  });

  it("a group: one result per member, carrying the group id", async () => {
    const r = await rpc("send", { account: accountA.aci, groupId, message: "hello group" });
    const result = r.body?.result as { results: { type: string; groupId: string }[] };
    expect(result.results).toHaveLength(2);
    expect(result.results.every((x) => x.type === "SUCCESS" && x.groupId === groupId)).toBe(true);
  });

  it("the result type switch gives a per-recipient failure", async () => {
    fake.switches.sendResult = "UNREGISTERED_FAILURE";
    const r = await rpc("send", { account: accountA.aci, recipient: [contact.uuid], message: "x" });
    expect((r.body?.result as { results: { type: string }[] }).results[0]?.type).toBe("UNREGISTERED_FAILURE");
  });

  it("refuses no recipient, both, a missing message and an unknown group", async () => {
    expect((await rpc("send", { account: accountA.aci, message: "x" })).body?.error?.code).toBe(-32602);
    expect((await rpc("send", { account: accountA.aci, recipient: [contact.uuid], groupId, message: "x" })).body?.error?.code).toBe(-32602);
    expect((await rpc("send", { account: accountA.aci, recipient: [contact.uuid] })).body?.error?.code).toBe(-32602);
    expect((await rpc("send", { account: accountA.aci, groupId: "bm9wZQ==", message: "x" })).body?.error).toBeTruthy();
    expect(fake.sent).toHaveLength(0);
  });

  it("timestamps rise, so two sends never share one", async () => {
    const a = (await rpc("send", { account: accountA.aci, recipient: [contact.uuid], message: "1" })).body?.result as { timestamp: number };
    const b = (await rpc("send", { account: accountA.aci, recipient: [contact.uuid], message: "2" })).body?.result as { timestamp: number };
    expect(b.timestamp).toBeGreaterThan(a.timestamp);
  });
});

describe("faults: timeouts, errors, unlinked, broken daemon", () => {
  it("hang before: the request never answers and nothing was sent", async () => {
    fake.switches.hang["send"] = "before";
    await expect(rpc("send", { account: accountA.aci, recipient: [contact.uuid], message: "x" }, 1, 200)).rejects.toThrow();
    expect(fake.sent).toHaveLength(0);
    expect(fake.callsOf("send")).toHaveLength(1);
  });

  it("hang after: the message went out and the answer never comes (the unknown-outcome case)", async () => {
    fake.switches.hang["send"] = "after";
    await expect(rpc("send", { account: accountA.aci, recipient: [contact.uuid], message: "x" }, 1, 200)).rejects.toThrow();
    expect(fake.sent).toHaveLength(1);
  });

  it("a delay slows the answer", async () => {
    fake.switches.delayMs["version"] = 150;
    const t = Date.now();
    await rpc("version");
    expect(Date.now() - t).toBeGreaterThanOrEqual(140);
  });

  it("an injected JSON-RPC error answers the method with that error", async () => {
    fake.switches.errors["listContacts"] = { code: -3, message: "I/O error" };
    expect((await rpc("listContacts", { account: accountA.aci })).body?.error).toMatchObject({ code: -3 });
  });

  it("an HTTP 500 switch breaks every rpc", async () => {
    fake.switches.rpcHttpStatus = 500;
    expect((await rpc("version")).status).toBe(500);
  });

  it("an unlinked account: listAccounts drops it and account requests fail with an authorization error; send records nothing", async () => {
    fake.unlink(accountA.aci);
    expect((await rpc("listAccounts")).body?.result).toEqual([]);
    expect((await rpc("listContacts", { account: accountA.aci })).body?.error?.message).toMatch(/Authorization failed/);
    expect((await rpc("send", { account: accountA.aci, recipient: [contact.uuid], message: "x" })).body?.error).toBeTruthy();
    expect(fake.sent).toHaveLength(0);
    expect(fake.isUnlinked(accountA.number)).toBe(true);
  });
});

describe("events (SSE)", () => {
  const envelope = (text: string, ts: number) => ({ sourceUuid: contact.uuid, sourceName: contact.name, sourceNumber: contact.number, timestamp: ts, dataMessage: { timestamp: ts, message: text } });

  it("streams a receive event with id, event name and one data line, and the normaliser reads it", async () => {
    const reading = readSse({}, "", (t) => t.includes("\n\n"));
    await new Promise((r) => setTimeout(r, 100));
    expect(fake.streamCount).toBe(1);
    const id = fake.emitReceive(accountA.aci, envelope("hi there", 1_800_000_000_001));
    const text = await reading;
    expect(text).toContain(`id:${id}\nevent:receive\ndata:`);
    const data = JSON.parse(text.split("data:")[1]?.split("\n")[0] ?? "null") as unknown;
    const [event] = normalizeReceive(data, "11111111-1111-4111-8111-111111111111");
    expect(event).toMatchObject({ kind: "message", text: "hi there", author_name: "Test Person" });
  });

  it("Last-Event-ID resumes after that event; an unknown id sends every kept event; none sends nothing", async () => {
    const first = fake.emitReceive(accountA.aci, envelope("one", 1_800_000_000_001));
    fake.emitReceive(accountA.aci, envelope("two", 1_800_000_000_002));
    fake.emitReceive(accountA.aci, envelope("three", 1_800_000_000_003));
    const after = await readSse({ "Last-Event-ID": first }, "", (t) => t.includes("three"));
    expect(after).not.toContain('"one"');
    expect(after).toContain('"two"');
    expect(after).toContain('"three"');
    const unknown = await readSse({ "Last-Event-ID": "1-999" }, "", (t) => t.includes("three"));
    expect(["one", "two", "three"].every((w) => unknown.includes(`"${w}"`))).toBe(true);
    expect(await readSse({}, "", () => false, 200)).not.toContain("data:");
    expect(fake.eventRequests.map((r) => r.lastEventId)).toEqual([first, "1-999", null]);
  });

  it("keeps only the last 1000 events in memory", () => {
    for (let i = 0; i < 1_005; i += 1) fake.emitReceive(accountA.aci, envelope("x", 1_800_000_000_000 + i));
    expect(fake.bufferedEvents).toBe(1_000);
  });

  it("a daemon restart empties the memory and old ids no longer match", async () => {
    const id = fake.emitReceive(accountA.aci, envelope("old", 1_800_000_000_001));
    fake.restartDaemon();
    expect(fake.bufferedEvents).toBe(0);
    const newId = fake.emitReceive(accountA.aci, envelope("new", 1_800_000_000_002));
    expect(newId).not.toBe(id);
    const text = await readSse({ "Last-Event-ID": id }, "", (t) => t.includes('"new"'));
    expect(text).toContain('"new"');
  });

  it("a restart that keeps its events gives them new ids: an old id gets every kept event again", async () => {
    const id = fake.emitReceive(accountA.aci, envelope("first", 1_800_000_000_001));
    fake.emitReceive(accountA.aci, envelope("second", 1_800_000_000_002));
    fake.restartDaemon({ keepEvents: true });
    expect(fake.bufferedEvents).toBe(2);
    const text = await readSse({ "Last-Event-ID": id }, "", (t) => t.includes('"second"'));
    expect(text).toContain('"first"');
    expect(text).toContain('"second"');
  });

  it("dropStreams cuts the connection; the account query filters; an unknown account is 400", async () => {
    fake.addAccount({ ...accountB });
    const reading = readSse({}, `?account=${accountB.aci}`, (t) => t.includes("for b"));
    await new Promise((r) => setTimeout(r, 100));
    fake.emitReceive(accountA.aci, envelope("for a", 1_800_000_000_001));
    fake.emitReceive(accountB.aci, envelope("for b", 1_800_000_000_002));
    const text = await reading;
    expect(text).toContain("for b");
    expect(text).not.toContain("for a");
    expect((await fetch(`${fake.url}/api/v1/events?account=%2B15550199`)).status).toBe(400);
    const open = fetch(`${fake.url}/api/v1/events`).then((r) => r.body?.getReader().read());
    await new Promise((r) => setTimeout(r, 100));
    expect(fake.streamCount).toBe(1);
    fake.dropStreams();
    expect(fake.streamCount).toBe(0);
    await open.catch(() => undefined);
  });

  it("sends a keep-alive line holding only a colon", async () => {
    fake.switches.keepAliveMs = 50;
    const text = await readSse({}, "", (t) => t.includes(":\n"), 500);
    expect(text).toContain(":\n");
  });

  it("a stream without ?account= carries only the accounts known when it opened (as signal-cli 0.14.11)", async () => {
    const reading = readSse({}, "", (t) => t.includes("for a"));
    await new Promise((r) => setTimeout(r, 100));
    fake.addAccount({ ...accountB });
    fake.emitReceive(accountB.aci, envelope("for b, linked after the stream opened", 1_800_000_000_001));
    fake.emitReceive(accountA.aci, envelope("for a", 1_800_000_000_002));
    expect(await reading).not.toContain("linked after the stream opened");
    // a new stream knows account B and resends what it kept for it
    const again = await readSse({ "Last-Event-ID": "1-0" }, "", (t) => t.includes("linked after the stream opened"));
    expect(again).toContain("for b");
  });

  it("an event with a line break in its payload is kept on one data line", async () => {
    fake.emitRaw(accountA.aci, "line one\nline two");
    const text = await readSse({ "Last-Event-ID": "0-0" }, "", (t) => t.includes("line two"));
    expect(text).toContain("data:line one line two\n");
  });
});
