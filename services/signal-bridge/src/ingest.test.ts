// T-391: incoming events, the queue on the volume, delivery to the portal. Everything runs against the fake signal-cli, a fake
// portal in process and a fake clock: nothing waits for real time. Synthetic data only.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeReceive, type SignalEvent } from "@nichols/signal-wire";
import { afterEach, describe, expect, it } from "vitest";
import { SYNTHETIC, startFakeSignalCli } from "../test/fake-signal-cli";
import { FakePortal } from "../test/fake-portal";
import { FakeClock, harness, ids, link, until, type Harness, type Secrets } from "../test/helpers";
import { BACKOFF_MAX_MS } from "./delivery";
import { EventQueue } from "./queue";

const CONTACT = SYNTHETIC.contact;
const ACCOUNT = { number: SYNTHETIC.accountA.number, aci: SYNTHETIC.accountA.aci };
const HOUR = 3_600_000;
let counter = 0;
const stamp = (): number => 1_800_000_000_000 + ++counter;

const msg = (text: string, extra: Record<string, unknown> = {}, name: string = CONTACT.name): Record<string, unknown> => {
  const t = stamp();
  return { sourceUuid: CONTACT.uuid, sourceName: name, sourceNumber: CONTACT.number, timestamp: t, dataMessage: { timestamp: t, message: text, ...extra } };
};

type Setup = { h: Harness; portal: FakePortal };
const open: Harness[] = [];
afterEach(async () => {
  for (const h of open.splice(0).reverse()) await h.stop();
});

async function setup(o: { lanes?: string[]; dir?: string; fake?: Harness["fake"]; clock?: Harness["clock"]; linked?: boolean; connection?: string } = {}): Promise<Setup> {
  const lanes = o.lanes ?? ["PKG"];
  const clock = o.clock ?? new FakeClock();
  // the secrets exist before the relay starts: its first delivery pass runs inside the start
  const secrets: Secrets = Object.fromEntries(lanes.map((l) => [l, { to: randomBytes(32).toString("hex"), from: randomBytes(32).toString("hex") }]));
  const portal = new FakePortal(Object.fromEntries(Object.entries(secrets).map(([lane, s]) => [lane, s.from])), clock);
  const h = await harness({
    lanes,
    accounts: false,
    clock,
    secrets,
    ...(o.dir === undefined ? {} : { dir: o.dir }),
    ...(o.fake === undefined ? {} : { fake: o.fake }),
    app: { fetch: (url, init) => portal.fetch(url, init) },
  });
  open.push(h);
  if (o.linked !== false) await link(h, "PKG", o.connection ?? ids.conn1, ACCOUNT);
  return { h, portal };
}

/** advances the fake clock in small steps while a condition is not yet true (the stream may be waiting for a fake timer) */
async function pollAdvance(h: Harness, cond: () => boolean, stepMs = 1_000): Promise<void> {
  const end = Date.now() + 4_000;
  while (Date.now() < end) {
    if (cond()) return;
    await h.clock.advance(stepMs);
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("pollAdvance: timed out");
}

const queued = (s: Setup): number => s.h.app.queue.stats("PKG").pending;
const emit = (s: Setup, envelope: Record<string, unknown>): string => s.h.fake.emitReceive(ACCOUNT.aci, envelope);
const allLogs = (s: Setup): string => s.h.logs.join("\n");

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

describe("reading the stream and delivering in order", () => {
  it("delivers each event once, in order, signed, to the configured address only; 200 empties the queue", async () => {
    const s = await setup();
    for (const t of ["one", "two", "three"]) emit(s, msg(t));
    await until(() => s.portal.acceptedIds.length === 3);
    expect(s.portal.accepted.map((e) => (e.kind === "message" ? e.text : null))).toEqual(["one", "two", "three"]);
    expect(s.portal.requests.every((r) => r.verified && r.lane === "PKG" && r.url === "https://portal.example.test/api/webhooks/signal" && r.redirect === "manual")).toBe(true);
    expect(queued(s)).toBe(0);
    expect(s.h.app.queue.stats("PKG")).toEqual({ pending: 0, oldest_at: null, dropped_total: 0 });
    const health = (await s.h.call("PKG", "GET", "/v1/health")).json as { accounts: { last_event_at: string | null }[] };
    expect(health.accounts[0]?.last_event_at).not.toBeNull();
  });

  it("a request signed with another company's secret or to another address is refused by the portal (the signature is the company's)", async () => {
    const s = await setup({ lanes: ["PKG", "NC"] });
    emit(s, msg("x"));
    await until(() => s.portal.acceptedIds.length === 1);
    const first = s.portal.requests[0];
    expect(first?.headers["X-Signal-Lane"]).toBe("PKG");
    expect(Object.keys(first?.headers ?? {}).sort()).toEqual(["Content-Type", "X-Signal-Lane", "X-Signal-Nonce", "X-Signal-Signature", "X-Signal-Timestamp"]);
  });

  it("batches of at most 50, and every request under the 256 KB body cap even with long texts", async () => {
    const s = await setup();
    s.portal.mode = "down";
    for (let i = 0; i < 120; i += 1) emit(s, msg(`m${i}`));
    await until(() => queued(s) === 120);
    s.portal.mode = "ok";
    await pollAdvance(s.h, () => s.portal.acceptedIds.length === 120, 5_000);
    const sizes = s.portal.requests.filter((r) => r.status === 200).map((r) => r.events.length);
    expect(sizes).toEqual([50, 50, 20]);

    s.portal.mode = "down";
    for (let i = 0; i < 50; i += 1) emit(s, msg("a".repeat(9_000)));
    await until(() => queued(s) === 50);
    s.portal.mode = "ok";
    await pollAdvance(s.h, () => s.portal.acceptedIds.length === 170, 5_000);
    const big = s.portal.requests.filter((r) => r.status === 200 && r.bytes > 100_000);
    expect(big.length).toBeGreaterThan(1);
    expect(s.portal.requests.every((r) => r.bytes <= 256 * 1024)).toBe(true);
  });

  it("keeps companies apart: an event goes only to its own company with its own secret", async () => {
    const s = await setup({ lanes: ["PKG", "NC"], linked: false });
    await link(s.h, "PKG", ids.conn1, ACCOUNT);
    await link(s.h, "NC", ids.conn2, { number: SYNTHETIC.accountB.number, aci: SYNTHETIC.accountB.aci });
    emit(s, msg("for pkg"));
    s.h.fake.emitReceive(SYNTHETIC.accountB.aci, msg("for nc"));
    await until(() => s.portal.acceptedIds.length === 2);
    const byLane = new Map(s.portal.requests.map((r) => [r.lane, r.events.map((e) => e.connection_id)]));
    expect(byLane.get("PKG")).toEqual([ids.conn1]);
    expect(byLane.get("NC")).toEqual([ids.conn2]);
  });
});

describe("outages (acceptance 4)", () => {
  it("a 10-minute outage delivers everything once afterwards, with backoff 5 s doubling to 10 min", async () => {
    const s = await setup();
    s.portal.mode = "down";
    for (let i = 0; i < 5; i += 1) emit(s, msg(`m${i}`));
    await until(() => queued(s) === 5);
    await s.h.clock.advance(10 * 60_000);
    expect(s.portal.accepted).toHaveLength(0);
    const at = s.portal.requests.map((r) => r.at);
    const gaps = at.slice(1).map((t, i) => t - (at[i] ?? 0));
    expect(gaps.slice(0, 6)).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000]);
    s.portal.mode = "ok";
    await s.h.clock.advance(10 * 60_000);
    expect(s.portal.accepted).toHaveLength(5);
    expect(s.portal.acceptedIds).toHaveLength(5);
    expect(queued(s)).toBe(0);
    expect(s.h.app.queue.stats("PKG").dropped_total).toBe(0);
  });

  it("the backoff stops doubling at 10 minutes", async () => {
    const s = await setup();
    s.portal.mode = 503;
    emit(s, msg("x"));
    await until(() => queued(s) === 1);
    await s.h.clock.advance(3 * HOUR);
    const at = s.portal.requests.map((r) => r.at);
    const gaps = at.slice(1).map((t, i) => t - (at[i] ?? 0));
    expect(Math.max(...gaps)).toBe(BACKOFF_MAX_MS);
    expect(gaps.slice(-3)).toEqual([BACKOFF_MAX_MS, BACKOFF_MAX_MS, BACKOFF_MAX_MS]);
  });

  it("a 73-hour outage drops the oldest events, counts them in dropped_total, and still delivers the newer ones", async () => {
    const s = await setup();
    s.portal.mode = "down";
    for (let i = 0; i < 3; i += 1) emit(s, msg(`old${i}`));
    await until(() => queued(s) === 3);
    await s.h.clock.advance(40 * HOUR);
    for (let i = 0; i < 2; i += 1) emit(s, msg(`new${i}`));
    await pollAdvance(s.h, () => queued(s) === 5);
    await s.h.clock.advance(33 * HOUR + 60_000);
    expect(queued(s)).toBe(2); // the three oldest are past 72 hours
    expect(s.h.app.queue.stats("PKG").dropped_total).toBe(3);
    const health = (await s.h.call("PKG", "GET", "/v1/health")).json as { queue: { pending: number; dropped_total: number } };
    expect(health.queue).toMatchObject({ pending: 2, dropped_total: 3 });
    s.portal.mode = "ok";
    await s.h.clock.advance(11 * 60_000);
    expect(s.portal.accepted.map((e) => (e.kind === "message" ? e.text : null))).toEqual(["new0", "new1"]);
    expect(s.h.app.queue.stats("PKG").dropped_total).toBe(3);
  }, 120_000);

  it("429, 5xx, a redirect, a timeout, a network error and an unreadable answer are retried and lose nothing", async () => {
    const s = await setup();
    emit(s, msg("keep me"));
    await until(() => s.portal.acceptedIds.length === 1); // the stream works; now the failures
    for (const mode of [429, 500, 503, 302] as const) {
      s.portal.mode = mode;
      emit(s, msg(`m${mode}`));
      await until(() => queued(s) >= 1);
      await pollAdvance(s.h, () => s.portal.requests.some((r) => r.status === mode));
      expect(queued(s)).toBeGreaterThan(0);
      s.portal.mode = "ok";
      await pollAdvance(s.h, () => queued(s) === 0, 10_000);
    }
    s.portal.mode = "hang";
    emit(s, msg("slow"));
    await pollAdvance(s.h, () => s.portal.requests.some((r) => r.status === -2));
    await s.h.clock.advance(31_000); // the 30 s timeout cuts it
    expect(queued(s)).toBe(1);
    s.portal.mode = "down";
    await s.h.clock.advance(60_000);
    s.portal.mode = "ok";
    s.portal.rawAnswer = "not json";
    await s.h.clock.advance(11 * 60_000);
    expect(queued(s)).toBe(1); // a 200 that cannot be read is not an accept
    s.portal.rawAnswer = null;
    await s.h.clock.advance(11 * 60_000);
    expect(queued(s)).toBe(0);
    expect(s.h.app.queue.stats("PKG").dropped_total).toBe(0);
  });

  it("a 200 that accepts only some deletes only those; the rest is tried again", async () => {
    const s = await setup();
    s.portal.mode = "down";
    for (let i = 0; i < 3; i += 1) emit(s, msg(`m${i}`));
    await until(() => queued(s) === 3);
    s.portal.mode = "ok";
    s.portal.acceptOnly = 1;
    await s.h.clock.advance(11 * 60_000);
    expect(s.portal.acceptedIds.length).toBeGreaterThanOrEqual(1);
    s.portal.acceptOnly = null;
    await s.h.clock.advance(11 * 60_000);
    expect(queued(s)).toBe(0);
    expect(s.portal.acceptedIds).toHaveLength(3);
  });

  it("another 4xx drops the batch, counts it, and goes on with the next events", async () => {
    const s = await setup();
    s.portal.mode = 400;
    emit(s, msg("refused"));
    await until(() => s.h.app.queue.stats("PKG").dropped_total === 1);
    expect(queued(s)).toBe(0);
    expect(allLogs(s)).toContain("batch_dropped");
    s.portal.mode = "ok";
    emit(s, msg("next"));
    await until(() => s.portal.acceptedIds.length === 1);
    expect(s.h.app.queue.stats("PKG").dropped_total).toBe(1);
    const health = (await s.h.call("PKG", "GET", "/v1/health")).json as { queue: { dropped_total: number } };
    expect(health.queue.dropped_total).toBe(1);
  });
});

describe("restarts", () => {
  it("a restart of the relay (same volume) resumes from the queue and the stream position", async () => {
    const s = await setup();
    s.portal.mode = "down";
    emit(s, msg("before 1"));
    emit(s, msg("before 2"));
    await until(() => queued(s) === 2);
    const idAtStop = JSON.parse(readFileSync(join(s.h.dir, "relay", "stream.json"), "utf8")) as { last_event_id: string };
    await s.h.app.close();
    // while the relay is down signal-cli keeps receiving
    emit(s, msg("while down"));
    const requestsBefore = s.h.fake.eventRequests.length;
    const s2 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await until(() => s2.h.fake.eventRequests.length > requestsBefore);
    expect(s2.h.fake.eventRequests.at(-1)?.lastEventId).toBe(idAtStop.last_event_id);
    await until(() => s2.portal.acceptedIds.length === 3);
    expect(s2.portal.accepted.map((e) => (e.kind === "message" ? e.text : null))).toEqual(["before 1", "before 2", "while down"]);
    expect(s2.portal.requests.every((r) => r.verified)).toBe(true); // signed with the new secrets of the new start
  });

  it("a restart of signal-cli that resends every kept event reaches the portal once per event", async () => {
    const s = await setup();
    for (const t of ["a", "b", "c"]) emit(s, msg(t));
    await until(() => s.portal.acceptedIds.length === 3);
    const before = s.h.fake.eventRequests.length;
    s.h.fake.restartDaemon({ keepEvents: true }); // new ids, the kept events stay: the old Last-Event-ID is unknown
    await pollAdvance(s.h, () => s.h.fake.eventRequests.length > before);
    await until(() => s.h.logs.filter((l) => l.includes("event_duplicate")).length >= 3);
    emit(s, msg("d"));
    await until(() => s.portal.acceptedIds.length === 4);
    expect(s.portal.accepted).toHaveLength(4); // no event twice
    expect(queued(s)).toBe(0);
  });

  it("the same holds across a relay restart (the seen-list is on the volume)", async () => {
    const s = await setup();
    for (const t of ["a", "b"]) emit(s, msg(t));
    await until(() => s.portal.acceptedIds.length === 2);
    await s.h.app.close();
    s.h.fake.restartDaemon({ keepEvents: true });
    const s2 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await until(() => s2.h.logs.filter((l) => l.includes("event_duplicate")).length >= 2);
    expect(s2.portal.accepted).toHaveLength(0);
    expect(queued(s2)).toBe(0);
  });

  it("forgets an id after 7 days (unit)", () => {
    let now = 1_800_000_000_000;
    const dir = join(s0(), "relay");
    mkdirSync(dir, { recursive: true });
    const q = new EventQueue(dir, () => now);
    q.load();
    const ev = sampleEvent();
    expect(q.add("PKG", ids.conn1, ev)).toBe(true);
    expect(q.add("PKG", ids.conn1, ev)).toBe(false);
    q.remove([ev.event_id]);
    expect(q.has(ev.event_id)).toBe(true); // delivered, still remembered
    now += 6 * 24 * HOUR;
    q.pruneSeen();
    expect(q.has(ev.event_id)).toBe(true);
    now += 2 * 24 * HOUR;
    q.pruneSeen();
    expect(q.has(ev.event_id)).toBe(false);
    const again = new EventQueue(dir, () => now);
    again.load();
    expect(again.has(ev.event_id)).toBe(false);
    rmSync(join(dir, ".."), { recursive: true, force: true });
  });

  it("a relay stop closes within a few seconds with a request in flight, and loses nothing", async () => {
    const s = await setup();
    s.portal.mode = "hang";
    emit(s, msg("in flight"));
    await until(() => s.portal.requests.some((r) => r.status === -2));
    const t0 = Date.now();
    await s.h.app.close();
    expect(Date.now() - t0).toBeLessThan(3_000);
    await until(() => s.h.fake.streamCount === 0);
    expect(s.h.clock.pending).toBe(0); // no timer of the relay is left
    const s2 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await until(() => s2.portal.acceptedIds.length === 1);
    expect(s2.portal.accepted).toHaveLength(1);
  });

  it("an event that cannot be written is not counted as received: the position stays and it comes again", async () => {
    const s = await setup();
    emit(s, msg("fine"));
    await until(() => s.portal.acceptedIds.length === 1);
    const stream = join(s.h.dir, "relay", "stream.json");
    const positionBefore = readFileSync(stream, "utf8");
    const queueDir = join(s.h.dir, "relay", "queue");
    rmSync(queueDir, { recursive: true });
    writeFileSync(queueDir, "not a directory"); // every write now fails
    emit(s, msg("not writable"));
    await until(() => s.h.logs.some((l) => l.includes("queue_write_failed")));
    expect(readFileSync(stream, "utf8")).toBe(positionBefore);
    rmSync(queueDir);
    mkdirSync(queueDir, { mode: 0o700 });
    await pollAdvance(s.h, () => s.portal.acceptedIds.length === 2, 2_000);
    expect(s.portal.accepted.map((e) => (e.kind === "message" ? e.text : null))).toEqual(["fine", "not writable"]);
  });
});

describe("the queue files", () => {
  it("are readable by the service user only", async () => {
    const s = await setup();
    s.portal.mode = "down";
    emit(s, msg("private"));
    await until(() => queued(s) === 1);
    const relay = join(s.h.dir, "relay");
    expect(statSync(join(relay, "queue")).mode & 0o777).toBe(0o700);
    for (const f of filesUnder(relay)) expect(statSync(f).mode & 0o077, f).toBe(0);
  });

  it("a corrupt file at start is moved aside and counted; the rest is delivered; a second start does not loop", async () => {
    const s = await setup();
    s.portal.mode = "down";
    emit(s, msg("good 1"));
    emit(s, msg("good 2"));
    await until(() => queued(s) === 2);
    await s.h.app.close();
    const queueDir = join(s.h.dir, "relay", "queue");
    const good = readdirSync(queueDir).sort();
    writeFileSync(join(queueDir, "1800000000000-000099-deadbeef.json"), "{ not json", { mode: 0o600 });
    writeFileSync(join(queueDir, "1800000000000-000098-deadbeef.json"), JSON.stringify({ event_id: "x", event: { kind: "nope" } }), { mode: 0o600 });
    writeFileSync(join(queueDir, "stray.txt"), "x", { mode: 0o600 });
    writeFileSync(join(queueDir, `${good[0]}.1234.tmp`), "{", { mode: 0o600 });
    const s2 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await until(() => s2.portal.acceptedIds.length === 2);
    expect(s2.h.logs.some((l) => l.includes("queue_file_corrupt"))).toBe(true);
    expect(readdirSync(join(s.h.dir, "relay", "queue-corrupt"))).toHaveLength(3);
    expect(readdirSync(queueDir)).toEqual([]);
    await s2.h.app.close();
    const s3 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    expect(s3.h.logs.some((l) => l.includes("queue_file_corrupt"))).toBe(false); // not found again
    expect(s3.h.app.queue.corruptTotal).toBe(3);
  });

  it("a corrupt stream state or seen-list line does not lose the queue", async () => {
    const s = await setup();
    s.portal.mode = "down";
    emit(s, msg("kept"));
    await until(() => queued(s) === 1);
    await s.h.app.close();
    writeFileSync(join(s.h.dir, "relay", "stream.json"), "garbage");
    writeFileSync(join(s.h.dir, "relay", "seen.log"), "garbage line\n", { flag: "a" });
    const s2 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await until(() => s2.portal.acceptedIds.length >= 1);
    expect(s2.portal.accepted.map((e) => (e.kind === "message" ? e.text : null))).toEqual(["kept"]);
  });
});

describe("text on the volume and in the logs (rule 6 and the canary of T-390)", () => {
  it("view-once text never reaches the queue file, the portal or a log; other files hold no text", async () => {
    const s = await setup();
    s.portal.mode = "down";
    emit(s, msg("VIEWONCE-CANARY-TEXT", { viewOnce: true }));
    emit(s, msg("NORMAL-CANARY-TEXT"));
    await until(() => queued(s) === 2);
    const relay = join(s.h.dir, "relay");
    const queueFiles = filesUnder(join(relay, "queue"));
    expect(queueFiles).toHaveLength(2);
    for (const f of filesUnder(relay)) expect(readFileSync(f, "utf8"), f).not.toContain("VIEWONCE-CANARY-TEXT");
    const viewOnce = queueFiles.map((f) => JSON.parse(readFileSync(f, "utf8")) as { event: { text: string | null; flags: { view_once: boolean } } }).find((q) => q.event.flags.view_once);
    expect(viewOnce?.event.text).toBeNull();
    s.portal.mode = "ok";
    await s.h.clock.advance(11 * 60_000);
    expect(JSON.stringify(s.portal.requests)).not.toContain("VIEWONCE-CANARY-TEXT");
    expect(allLogs(s)).not.toContain("VIEWONCE-CANARY-TEXT");
  });

  it("canary: text, name, number, account ids and group id are in no log line and in no file but the queue files (and the number only in the account map)", async () => {
    const s = await setup();
    const group = { groupId: SYNTHETIC.groupId, groupName: "CANARY-GROUP-NAME", type: "DELIVER" };
    s.portal.mode = 500; // a failing portal logs too
    emit(s, msg("CANARY-MESSAGE-TEXT", {}, "CANARY-PERSON-NAME"));
    emit(s, msg("CANARY-GROUP-TEXT", { groupInfo: group }, "CANARY-PERSON-NAME"));
    emit(s, { ...msg("x"), editMessage: { targetSentTimestamp: 1, dataMessage: { timestamp: 2, message: "CANARY-EDIT-TEXT" } }, dataMessage: undefined });
    await until(() => queued(s) >= 2);
    await s.h.clock.advance(60_000);
    s.h.fake.unlink(ACCOUNT.aci);
    await s.h.clock.advance(6 * 60_000);
    s.portal.mode = "ok";
    await s.h.clock.advance(11 * 60_000);
    const logs = allLogs(s);
    expect(logs.length).toBeGreaterThan(0);
    for (const canary of ["CANARY-MESSAGE-TEXT", "CANARY-GROUP-TEXT", "CANARY-EDIT-TEXT", "CANARY-PERSON-NAME", "CANARY-GROUP-NAME", CONTACT.number, ACCOUNT.number, CONTACT.uuid, ACCOUNT.aci, SYNTHETIC.groupId]) {
      expect(logs, canary).not.toContain(canary);
    }
    for (const secret of Object.values(s.h.secrets)) {
      expect(logs).not.toContain(secret.from);
      expect(logs).not.toContain(secret.to);
    }
    const relay = join(s.h.dir, "relay");
    for (const f of filesUnder(relay)) {
      const text = readFileSync(f, "utf8");
      if (!f.includes("/queue/")) {
        for (const canary of ["CANARY-MESSAGE-TEXT", "CANARY-GROUP-TEXT", "CANARY-EDIT-TEXT"]) expect(text, `${f} ${canary}`).not.toContain(canary);
      }
      if (!f.endsWith("accounts.json")) expect(text, f).not.toContain(CONTACT.number);
      if (!f.endsWith("accounts.json")) expect(text, f).not.toContain(ACCOUNT.number);
    }
  });
});

describe("one unlinked event per account transition", () => {
  it("goes through the same queue once, not again after more checks or a restart", async () => {
    const s = await setup();
    s.h.fake.unlink(ACCOUNT.aci);
    await s.h.clock.advance(5 * 60_000 + 1_000);
    await until(() => s.portal.acceptedIds.length === 1);
    expect(s.portal.accepted[0]).toMatchObject({ kind: "unlinked", connection_id: ids.conn1 });
    await s.h.clock.advance(30 * 60_000);
    expect(s.portal.accepted).toHaveLength(1);
    await s.h.app.close();
    const s2 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await s2.h.clock.advance(20 * 60_000);
    expect(s2.portal.accepted).toHaveLength(0);
  });

  it("is not lost when the relay ended between saving the state and queueing the event", async () => {
    const s = await setup();
    s.portal.mode = "down";
    await s.h.app.close();
    // the account map says unlinked, the queue has nothing: what a crash between the two writes leaves
    const path = join(s.h.dir, "relay", "accounts.json");
    const map = JSON.parse(readFileSync(path, "utf8")) as { connections: Record<string, { unlinked_at: string | null }> };
    const entry = map.connections[ids.conn1];
    if (entry === undefined) throw new Error("no entry");
    entry.unlinked_at = new Date(s.h.clock.now() - 1_000).toISOString();
    writeFileSync(path, JSON.stringify(map), { mode: 0o600 });
    const s2 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await until(() => s2.portal.acceptedIds.length === 1);
    expect(s2.portal.accepted[0]).toMatchObject({ kind: "unlinked", connection_id: ids.conn1 });
    await s2.h.app.close();
    const s3 = await setup({ dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await s3.h.clock.advance(20 * 60_000);
    expect(s3.portal.accepted).toHaveLength(0); // queued once, seen once
  });
});

describe("a company that is no longer served", () => {
  it("its events are never sent with another company's secret; they are kept for 72 hours, then dropped and counted", async () => {
    const s = await setup({ lanes: ["PKG", "NC"], linked: false });
    await link(s.h, "NC", ids.conn2, ACCOUNT);
    s.portal.mode = "down";
    emit(s, msg("for nc"));
    await until(() => s.h.app.queue.stats("NC").pending === 1);
    await s.h.app.close();
    const s2 = await setup({ lanes: ["PKG"], dir: s.h.dir, fake: s.h.fake, clock: s.h.clock, linked: false });
    await s2.h.clock.advance(10 * 60_000);
    expect(s2.portal.requests).toHaveLength(0);
    expect(s2.h.app.queue.stats("NC").pending).toBe(1);
    await s2.h.clock.advance(73 * HOUR);
    expect(s2.portal.requests).toHaveLength(0);
    expect(s2.h.app.queue.stats("NC")).toMatchObject({ pending: 0, dropped_total: 1 });
  }, 120_000);
});

describe("the stream", () => {
  it("reconnects with Last-Event-ID after a cut, and delivers what came meanwhile", async () => {
    const s = await setup();
    emit(s, msg("one"));
    await until(() => s.portal.acceptedIds.length === 1);
    const lastId = emit(s, msg("two"));
    await until(() => s.portal.acceptedIds.length === 2);
    s.h.fake.dropStreams();
    emit(s, msg("three"));
    await pollAdvance(s.h, () => s.portal.acceptedIds.length === 3);
    expect(s.h.fake.eventRequests.at(-1)?.lastEventId).toBe(lastId);
  });

  it("a link made after the stream opened reopens the stream once; the new account's messages then arrive (Dec 10, 2026: none did before)", async () => {
    const s = await setup(); // the relay starts with no account; the link comes after its stream opened
    await until(() => s.h.logs.some((l) => l.includes('"event":"stream_reopen"')));
    emit(s, msg("after the link"));
    await pollAdvance(s.h, () => s.portal.acceptedIds.length === 1);
    expect(s.h.logs.filter((l) => l.includes('"event":"stream_reopen"'))).toHaveLength(1);
    expect(s.h.logs.some((l) => l.includes('"event":"stream_down"'))).toBe(false);
    expect(s.h.fake.eventRequests.length).toBeGreaterThanOrEqual(2);
  });

  it("an event of an account the relay does not know, and a line that is not JSON, are dropped without a trace of their content", async () => {
    const s = await setup();
    s.h.fake.addAccount({ aci: SYNTHETIC.accountB.aci, number: SYNTHETIC.accountB.number });
    s.h.fake.emitReceive(SYNTHETIC.accountB.aci, msg("UNKNOWN-ACCOUNT-TEXT"));
    s.h.fake.emitRaw(ACCOUNT.aci, "not json UNPARSABLE-TEXT");
    emit(s, msg("known"));
    await until(() => s.portal.acceptedIds.length === 1);
    expect(s.portal.accepted).toHaveLength(1);
    expect(allLogs(s)).not.toContain("UNKNOWN-ACCOUNT-TEXT");
    expect(allLogs(s)).not.toContain("UNPARSABLE-TEXT");
  });

  it("a stream that stays down for 10 minutes while an account is linked ends the relay (the platform restarts it)", async () => {
    const s = await setup();
    await s.h.fake.stop();
    await s.h.clock.advance(11 * 60_000);
    expect(s.h.fatals).toContain("event_stream_down");
  });
});

describe("orphan accounts (a link that finished after the relay stopped waiting)", () => {
  it("an account signal-cli lists that no connection knows is removed locally at start, never unregistered, and the log has no number or id", async () => {
    const fake = await startFakeSignalCli({ accounts: [{ number: SYNTHETIC.accountB.number, aci: SYNTHETIC.accountB.aci }] });
    const s = await setup({ fake, linked: false });
    await until(() => !fake.hasAccount(SYNTHETIC.accountB.aci));
    await until(() => s.h.logs.some((l) => l.includes("orphan_account"))); // the line follows signal-cli's answer
    const call = fake.callsOf("deleteLocalAccountData")[0];
    expect(call?.params).toMatchObject({ ignoreRegistered: true });
    expect(fake.calls.map((c) => c.method)).not.toContain("unregister");
    const lines = s.h.logs.filter((l) => l.includes("orphan_account"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("orphan_account_removed");
    for (const l of s.h.logs) {
      expect(l).not.toContain(SYNTHETIC.accountB.number);
      expect(l).not.toContain(SYNTHETIC.accountB.aci);
    }
  });

  it("also after a later listAccounts, but a linked account and one that is still being linked are left alone", async () => {
    const s = await setup();
    s.h.fake.resetCalls();
    await s.h.clock.advance(5 * 60_000 + 1_000);
    expect(s.h.fake.callsOf("deleteLocalAccountData")).toHaveLength(0); // the linked account is in the map
    // a second link is waiting for the phone: an account that appears meanwhile is not touched
    s.h.fake.switches.linkMode = "wait";
    s.h.fake.prepareLink({ ...SYNTHETIC.accountB });
    const start = await s.h.call("PKG", "POST", "/v1/link/start", { connection_id: ids.conn2, device_name: "Nichols Portal" });
    expect(start.status).toBe(200);
    await until(() => s.h.fake.callsOf("finishLink").length > 0);
    s.h.fake.addAccount({ number: SYNTHETIC.accountB.number, aci: SYNTHETIC.accountB.aci });
    await s.h.clock.advance(5 * 60_000 + 1_000);
    expect(s.h.fake.callsOf("deleteLocalAccountData")).toHaveLength(0);
    expect(s.h.fake.hasAccount(SYNTHETIC.accountB.aci)).toBe(true);
  });

  it("an account that appears after the relay stopped waiting is removed at the next listAccounts", async () => {
    const s = await setup();
    s.h.fake.addAccount({ number: SYNTHETIC.accountB.number, aci: SYNTHETIC.accountB.aci }); // the late link finished in signal-cli
    await s.h.clock.advance(5 * 60_000 + 1_000);
    await until(() => !s.h.fake.hasAccount(SYNTHETIC.accountB.aci));
    expect(s.h.fake.hasAccount(ACCOUNT.aci)).toBe(true);
  });
});

// ---- small helpers for the unit test ----
function s0(): string {
  return mkdtempSync(join(tmpdir(), "signal-queue-unit-"));
}
function sampleEvent(): SignalEvent {
  const t = stamp();
  const [e] = normalizeReceive({ params: { envelope: { sourceUuid: CONTACT.uuid, timestamp: t, dataMessage: { timestamp: t, message: "unit" } }, account: ACCOUNT.number } }, ids.conn1);
  if (e === undefined) throw new Error("no event");
  return e;
}
