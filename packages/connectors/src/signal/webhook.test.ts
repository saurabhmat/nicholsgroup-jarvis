// T-170 (security suite): listed in scripts/security-suite.json.
// The inbound Signal webhook (T-395; docs/specs/signal.md 6.2, 7.4, 13). Synthetic data only (companies AA and BB, example.test, made-up ids). The REAL handler, signing and schemas; the database is an in-memory
// twin that keeps the rules of core.signal_ingest that matter here (active connection of THIS company, text only when kept, idempotent per message, a refusal for the whole batch on one bad event).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NonceCache, signRequest } from "@nichols/signal-wire";
import { createConnectorLogger, type LogEntry } from "../log/index";
import { SecretValue } from "../vault/secret";
import { SignalIngestRefused, SignalStoreError, type IngestResult, type SignalIngestStore } from "./ingest-store";
import { SIGNAL_WEBHOOK_PATH, createSignalWebhook, type SignalWebhookDeps } from "./webhook";

const NOW = 1_800_000_000_000;
const SECRET_A = "A".repeat(43);
const SECRET_A_OLD = "O".repeat(43);
const SECRET_B = "B".repeat(43);
const CONN_A = "11111111-1111-4111-8111-111111111111";
const CONN_A2 = "11111111-1111-4111-8111-222222222222";
const CONN_B = "22222222-2222-4222-8222-222222222222";
const CONN_GONE = "33333333-3333-4333-8333-333333333333";
const ACI_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CANARY_TEXT = "CANARY-TEXT-8f3a-do-not-leak";
const CANARY_NAME = "CANARY-NAME-Zed";
const CANARY_ACI = "cafecafe-cafe-4afe-8afe-cafecafecafe";
const POISON_TEXT = "DB-REFUSES-THIS";

const message = (conn: string, ts: number, text: string | null = `hello ${String(ts)}`, extra: Record<string, unknown> = {}) => ({
  kind: "message",
  event_id: `${conn}:${ACI_1}:${String(ts)}:message`,
  connection_id: conn,
  author_aci: ACI_1,
  conversation: { kind: "direct", aci: ACI_1 },
  author_name: "Alpha Person",
  sent_at: ts,
  text,
  expires_in_s: 0,
  attachment_count: 0,
  flags: { view_once: false, sticker: false, unsupported: false },
  ...extra,
});

type Rows = Map<string, string | null>;
function fakeDb(opts: { active?: Record<string, string[]>; keep?: Record<string, boolean>; failActive?: boolean; failIngest?: "all" | "never"; refuseTexts?: string[] } = {}) {
  const active = new Map(Object.entries(opts.active ?? { AA: [CONN_A, CONN_A2], BB: [CONN_B] }).map(([k, v]) => [k, new Set(v)]));
  const rows: Rows = new Map();
  const claims = new Set<string>();
  const calls = { ingest: 0, activeReads: 0 };
  const store: Pick<SignalIngestStore, "activeConnectionIds" | "ingest"> = {
    async activeConnectionIds(lane) {
      calls.activeReads += 1;
      if (opts.failActive) throw new SignalStoreError();
      return [...(active.get(lane) ?? [])];
    },
    async ingest(lane, connection, events): Promise<IngestResult> {
      calls.ingest += 1;
      if (opts.failIngest === "all") throw new SignalStoreError();
      if (!active.get(lane)?.has(connection)) throw new SignalIngestRefused("inactive");
      if (opts.keep?.[lane] === false) return { status: "not_kept", accepted: [] };
      if (events.length < 1 || events.length > 50) throw new SignalIngestRefused("malformed");
      for (const e of events as { text?: string | null }[]) if (e.text && (opts.refuseTexts ?? [POISON_TEXT]).includes(e.text)) throw new SignalIngestRefused("malformed");
      const accepted: string[] = [];
      for (const e of events as { event_id: string; kind: string; author_aci: string; sent_at: number; text?: string | null }[]) {
        if (e.kind === "message") rows.set(`${lane}|${connection}|${e.author_aci}|${String(e.sent_at)}`, e.text ?? null);
        accepted.push(e.event_id);
      }
      return { status: "ok", accepted };
    },
  };
  const nonceClaim: SignalWebhookDeps["nonceClaim"] = async (lane, _conn, nonce) => {
    if (opts.failActive) throw new SignalStoreError();
    const key = `${lane}|${nonce}`;
    if (claims.has(key)) return "duplicate";
    claims.add(key);
    return "process";
  };
  return { store, rows, claims, calls, nonceClaim, active };
}

type Harness = ReturnType<typeof harness>;
function harness(db: ReturnType<typeof fakeDb> = fakeDb(), over: Partial<SignalWebhookDeps> & { secrets?: SignalWebhookDeps["secrets"]; clock?: () => number } = {}) {
  const logs: LogEntry[] = [];
  const log = createConnectorLogger({ sink: (e) => logs.push(e) });
  const secretsReads: string[] = [];
  const secrets: SignalWebhookDeps["secrets"] = over.secrets ?? {
    async read(lane) {
      secretsReads.push(lane);
      if (lane === "AA") return { current: { to: new SecretValue("t".repeat(43)), from: new SecretValue(SECRET_A) }, previous: { to: new SecretValue("u".repeat(43)), from: new SecretValue(SECRET_A_OLD) } };
      if (lane === "BB") return { current: { to: new SecretValue("v".repeat(43)), from: new SecretValue(SECRET_B) }, previous: null };
      return null;
    },
  };
  const handle = createSignalWebhook({ lanes: () => ["AA", "BB"], secrets, store: db.store, nonceClaim: db.nonceClaim, now: over.clock ?? (() => NOW), log, ...(over.nonces ? { nonces: over.nonces } : {}), ...(over.perMinute ? { perMinute: over.perMinute } : {}) });
  return { handle, db, logs, secretsReads };
}

function post(body: string | Uint8Array, opts: { secret?: string; lane?: string; now?: number; nonce?: string; method?: string; contentType?: string | null; path?: string; mutate?: (h: Record<string, string>) => void } = {}): Request {
  const lane = opts.lane ?? "AA";
  const headers: Record<string, string> = { ...signRequest({ secret: opts.secret ?? SECRET_A, method: "POST", path: opts.path ?? SIGNAL_WEBHOOK_PATH, lane, body, now: opts.now ?? NOW, ...(opts.nonce ? { nonce: opts.nonce } : {}) }) };
  if (opts.contentType !== null) headers["content-type"] = opts.contentType ?? "application/json";
  opts.mutate?.(headers);
  return new Request("https://portal.example.test/api/webhooks/signal", { method: opts.method ?? "POST", headers, ...(opts.method === "GET" ? {} : { body }) });
}
const batch = (...events: unknown[]) => JSON.stringify({ events });
const json = async (r: Response) => (await r.json()) as { accepted?: string[]; error?: string };
const nonce = (n: number) => `n${String(n).padStart(21, "0")}`; // 22 base64url characters

describe("the happy path", () => {
  it("stores a signed batch and answers exactly {accepted} (the relay's schema is strict)", async () => {
    const h = harness();
    const events = [message(CONN_A, 1_000), message(CONN_A, 2_000)];
    const res = await h.handle(post(batch(...events)));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-signal-dropped")).toBeNull();
    const body = await json(res);
    expect(Object.keys(body)).toEqual(["accepted"]);
    expect(body.accepted).toEqual(events.map((e) => e.event_id));
    expect(h.db.rows.size).toBe(2);
  });

  it("a batch with events of two connections of the company goes to ingest once per connection", async () => {
    const h = harness();
    const res = await h.handle(post(batch(message(CONN_A, 1_000), message(CONN_A2, 1_000), message(CONN_A, 3_000))));
    expect((await json(res)).accepted).toHaveLength(3);
    expect(h.db.calls.ingest).toBe(2);
    expect(h.db.rows.size).toBe(3);
  });

  it("the previous pair is accepted (the 30 minutes after Replace), the current pair too", async () => {
    const h = harness();
    expect((await h.handle(post(batch(message(CONN_A, 1_000)), { secret: SECRET_A_OLD, nonce: nonce(1) }))).status).toBe(200);
    expect((await h.handle(post(batch(message(CONN_A, 2_000)), { secret: SECRET_A, nonce: nonce(2) }))).status).toBe(200);
  });

  it("a repeated batch (a lost answer, a retry with a NEW nonce) answers the same ids and writes nothing twice", async () => {
    const h = harness();
    const body = batch(message(CONN_A, 1_000), message(CONN_A, 2_000));
    const first = await json(await h.handle(post(body, { nonce: nonce(1) })));
    const second = await json(await h.handle(post(body, { nonce: nonce(2) })));
    expect(second.accepted).toEqual(first.accepted);
    expect(h.db.rows.size).toBe(2);
  });
});

describe("refusals: the fixed codes, and nothing is written", () => {
  const refused = async (h: Harness, req: Request, status: number, error?: string) => {
    const res = await h.handle(req);
    expect(res.status).toBe(status);
    if (error) expect((await json(res)).error).toBe(error);
    expect(h.db.rows.size).toBe(0);
    expect(h.db.calls.ingest).toBe(0);
    return res;
  };
  const good = () => batch(message(CONN_A, 1_000));

  it("a bad signature (a wrong secret) is 401 bad_signature", async () => {
    await refused(harness(), post(good(), { secret: "Z".repeat(43) }), 401, "bad_signature");
  });
  it("another company's secret for this company's header is 401 bad_signature", async () => {
    await refused(harness(), post(good(), { secret: SECRET_B, lane: "AA" }), 401, "bad_signature");
  });
  it("a body changed after signing is 401 bad_signature", async () => {
    const body = good();
    await refused(harness(), post(body, { mutate: () => undefined }).clone() && new Request("https://portal.example.test/api/webhooks/signal", { method: "POST", headers: Object.fromEntries(post(body).headers.entries()), body: body.replace("1000", "1001") }), 401, "bad_signature");
  });
  it("a wrong path in the signature is 401 bad_signature", async () => {
    await refused(harness(), post(good(), { path: "/api/webhooks/other" }), 401, "bad_signature");
  });
  it("a stale time (61 s) is 401 stale_timestamp; the future too", async () => {
    await refused(harness(), post(good(), { now: NOW - 61_000 }), 401, "stale_timestamp");
    await refused(harness(), post(good(), { now: NOW + 61_000 }), 401, "stale_timestamp");
  });
  it("a missing header is 401 missing_header; a bad nonce 401 bad_nonce; a bad time 401 bad_timestamp", async () => {
    await refused(harness(), post(good(), { mutate: (h) => void delete h["X-Signal-Signature"] }), 401, "missing_header");
    await refused(harness(), post(good(), { nonce: "short" }), 401, "bad_nonce");
    await refused(harness(), post(good(), { mutate: (h) => void (h["X-Signal-Timestamp"] = "abc") }), 401, "bad_timestamp");
  });
  it("a replayed nonce is 401 replayed_nonce (same instance)", async () => {
    const h = harness();
    expect((await h.handle(post(good(), { nonce: nonce(7) }))).status).toBe(200);
    const again = await h.handle(post(good(), { nonce: nonce(7) }));
    expect(again.status).toBe(401);
    expect((await json(again)).error).toBe("replayed_nonce");
  });
  it("a replayed nonce is refused by a SECOND instance too (the shared record in core.webhook_events), and writes nothing", async () => {
    const db = fakeDb();
    const one = harness(db, { nonces: new NonceCache() });
    const two = harness(db, { nonces: new NonceCache() });
    expect((await one.handle(post(good(), { nonce: nonce(9) }))).status).toBe(200);
    const rowsBefore = db.rows.size;
    const replay = await two.handle(post(good(), { nonce: nonce(9) }));
    expect(replay.status).toBe(401);
    expect((await json(replay)).error).toBe("replayed_nonce");
    expect(db.rows.size).toBe(rowsBefore);
    expect(db.calls.ingest).toBe(1);
  });
  it("a company this deployment does not serve is 401 unknown_lane, with no Vault read", async () => {
    const h = harness();
    await refused(h, post(good(), { lane: "ZZ" }), 401, "unknown_lane");
    expect(h.secretsReads).toEqual([]);
  });
  it("a header, time or nonce refusal costs no Vault read and no database read", async () => {
    const h = harness();
    await refused(h, post(good(), { now: NOW - 120_000 }), 401, "stale_timestamp");
    expect(h.secretsReads).toEqual([]);
    expect(h.db.calls.activeReads).toBe(0);
  });
  it("a body over 256 KB is 413 body_too_large (declared or streamed)", async () => {
    const big = new Uint8Array(256 * 1024 + 1).fill(97);
    await refused(harness(), post(big), 413, "body_too_large");
    const h = harness();
    const streamed = new Request("https://portal.example.test/api/webhooks/signal", { method: "POST", headers: { "content-type": "application/json" }, body: new ReadableStream({ start(c) { c.enqueue(big); c.close(); } }), duplex: "half" } as RequestInit);
    await refused(h, streamed, 413, "body_too_large");
  });
  it("more than 50 events, no events, extra keys, not JSON and invalid UTF-8 are 400 bad_request (the relay drops the batch)", async () => {
    const many = Array.from({ length: 51 }, (_, i) => message(CONN_A, 1_000 + i));
    await refused(harness(), post(batch(...many)), 400, "bad_request");
    await refused(harness(), post(batch()), 400, "bad_request");
    await refused(harness(), post(JSON.stringify({ events: [message(CONN_A, 1)], other: 1 })), 400, "bad_request");
    await refused(harness(), post("not json"), 400, "bad_request");
    await refused(harness(), post(JSON.stringify([message(CONN_A, 1)])), 400, "bad_request");
    await refused(harness(), post(new Uint8Array([0x7b, 0xff, 0x7d])), 400, "bad_request");
  });
  it("exactly 50 events is accepted", async () => {
    const h = harness();
    const fifty = Array.from({ length: 50 }, (_, i) => message(CONN_A, 1_000 + i));
    const res = await h.handle(post(batch(...fifty)));
    expect(res.status).toBe(200);
    expect((await json(res)).accepted).toHaveLength(50);
  });
  it("a batch with an event whose id cannot be read is refused as a whole (400), so the relay never waits on an unlisted event", async () => {
    const h = harness();
    await refused(h, post(batch(message(CONN_A, 1_000), { kind: "message", text: "x" }, message(CONN_A, 3_000))), 400, "bad_request");
  });
  it("a wrong method is 405 and a wrong content type 415", async () => {
    const h = harness();
    expect((await h.handle(post(good(), { method: "GET" }))).status).toBe(405);
    expect((await h.handle(post(good(), { contentType: "text/plain" }))).status).toBe(415);
    expect((await h.handle(post(good(), { contentType: null }))).status).toBe(415);
    expect(h.db.rows.size).toBe(0);
  });
  it("no secrets created yet is 503 (the relay retries, nothing is dropped); an unreadable Vault is 503", async () => {
    const none = harness(fakeDb(), { secrets: { read: async () => null } });
    await refused(none, post(good()), 503, "unavailable");
    const broken = harness(fakeDb(), { secrets: { read: async () => { throw new Error("vault down"); } } });
    await refused(broken, post(good()), 503, "unavailable");
  });
  it("a database error is 503 (the relay retries): reading the connections, or storing", async () => {
    await refused(harness(fakeDb({ failActive: true })), post(good()), 503, "unavailable");
    const h = harness(fakeDb({ failIngest: "all" }));
    const res = await h.handle(post(good()));
    expect(res.status).toBe(503);
    expect(h.db.rows.size).toBe(0);
  });
  it("over the rate limit for a company is 429 (the relay retries); another company is not affected", async () => {
    const h = harness(fakeDb(), { perMinute: 2 });
    expect((await h.handle(post(good(), { nonce: nonce(1) }))).status).toBe(200);
    expect((await h.handle(post(good(), { nonce: nonce(2) }))).status).toBe(200);
    const third = await h.handle(post(good(), { nonce: nonce(3) }));
    expect(third.status).toBe(429);
    expect((await h.handle(post(batch(message(CONN_B, 5_000)), { lane: "BB", secret: SECRET_B, nonce: nonce(4) }))).status).toBe(200);
  });
  it("an unsigned request is refused before anything is read from the database", async () => {
    const h = harness();
    const res = await h.handle(new Request("https://portal.example.test/api/webhooks/signal", { method: "POST", headers: { "content-type": "application/json" }, body: good() }));
    expect(res.status).toBe(401);
    expect(h.db.calls.activeReads).toBe(0);
    expect(h.secretsReads).toEqual([]);
  });
});

describe("decided per event: what the relay is told", () => {
  it("poison: a batch of three with a malformed middle event ends with all three ids accepted and two rows written", async () => {
    const h = harness();
    const first = message(CONN_A, 1_000);
    const poison = { ...message(CONN_A, 2_000), flags: "nope" };
    const third = message(CONN_A, 3_000);
    const res = await h.handle(post(batch(first, poison, third)));
    expect(res.status).toBe(200);
    expect((await json(res)).accepted).toEqual([first.event_id, poison.event_id, third.event_id]);
    expect(h.db.rows.size).toBe(2);
    expect(res.headers.get("x-signal-dropped")).toBe("malformed=1");
  });
  it("an event with an extra field, or an id that does not belong to its connection or kind, is dropped as malformed and listed", async () => {
    const h = harness();
    const extra = { ...message(CONN_A, 2_000), phone: "+1" };
    const wrongConn = { ...message(CONN_A, 3_000), event_id: `${CONN_A2}:${ACI_1}:3000:message` };
    const wrongKind = { ...message(CONN_A, 4_000), event_id: `${CONN_A}:${ACI_1}:4000:edit` };
    const ok = message(CONN_A, 5_000);
    const res = await h.handle(post(batch(extra, wrongConn, wrongKind, ok)));
    expect((await json(res)).accepted).toHaveLength(4);
    expect(h.db.rows.size).toBe(1);
    expect(res.headers.get("x-signal-dropped")).toBe("malformed=3");
  });
  it("an event the schema allows but the database refuses is dropped and listed, and the others of the batch are still stored (one at a time)", async () => {
    const h = harness();
    const bad = message(CONN_A, 2_000, POISON_TEXT);
    const res = await h.handle(post(batch(message(CONN_A, 1_000), bad, message(CONN_A, 3_000))));
    expect((await json(res)).accepted).toHaveLength(3);
    expect(h.db.rows.size).toBe(2);
    expect(res.headers.get("x-signal-dropped")).toBe("malformed=1");
  });
  it("events of an unknown, a disconnected, or ANOTHER company's connection are dropped and listed, counted; the company's own are stored", async () => {
    const h = harness();
    const events = [message(CONN_A, 1_000), message(CONN_GONE, 1_000), message(CONN_B, 1_000)];
    const res = await h.handle(post(batch(...events)));
    expect((await json(res)).accepted).toEqual(events.map((e) => e.event_id));
    expect([...h.db.rows.keys()]).toEqual([`AA|${CONN_A}|${ACI_1}|1000`]);
    expect(res.headers.get("x-signal-dropped")).toBe("unknown_connection=2");
  });
  it("a company that does not keep text: every event is listed and dropped, nothing is written", async () => {
    const h = harness(fakeDb({ keep: { AA: false } }));
    const events = [message(CONN_A, 1_000), message(CONN_A2, 2_000)];
    const res = await h.handle(post(batch(...events)));
    expect((await json(res)).accepted).toEqual(events.map((e) => e.event_id));
    expect(h.db.rows.size).toBe(0);
    expect(res.headers.get("x-signal-dropped")).toBe("not_kept=2");
  });
  it("a connection that went inactive between the read and the store is dropped and listed", async () => {
    const db = fakeDb();
    const store = { ...db.store, async ingest(lane: never, conn: never, events: never) { db.active.get("AA")?.delete(CONN_A); return db.store.ingest(lane, conn, events); } };
    const h = harness({ ...db, store } as typeof db);
    const res = await h.handle(post(batch(message(CONN_A, 1_000))));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-signal-dropped")).toBe("inactive=1");
  });
  it("an unlinked event goes to ingest like any other (the database marks the connection)", async () => {
    const h = harness();
    const unlinked = { kind: "unlinked", event_id: `${CONN_A}:self:1800000000000:unlinked`, connection_id: CONN_A };
    const res = await h.handle(post(batch(unlinked)));
    expect(res.status).toBe(200);
    expect((await json(res)).accepted).toEqual([unlinked.event_id]);
  });
  it("edit and remote_delete events pass the schema and are listed", async () => {
    const h = harness();
    const edit = { kind: "edit", event_id: `${CONN_A}:${ACI_1}:2000:edit`, connection_id: CONN_A, conversation: { kind: "direct", aci: ACI_1 }, author_aci: ACI_1, sent_at: 2_000, target_sent_at: 1_000, text: "changed" };
    const del = { kind: "remote_delete", event_id: `${CONN_A}:${ACI_1}:3000:remote_delete`, connection_id: CONN_A, conversation: { kind: "direct", aci: ACI_1 }, author_aci: ACI_1, sent_at: 3_000, target_sent_at: 1_000 };
    const res = await h.handle(post(batch(edit, del)));
    expect((await json(res)).accepted).toEqual([edit.event_id, del.event_id]);
  });
});

describe("rule 9 and rule 6: nothing received leaves the row, and nothing of it is logged", () => {
  const canary = () => message(CONN_A, 1_000, CANARY_TEXT, { author_name: CANARY_NAME, author_aci: CANARY_ACI, conversation: { kind: "direct", aci: CANARY_ACI }, event_id: `${CONN_A}:${CANARY_ACI}:1000:message` });
  const leak = (s: string) => [CANARY_TEXT, CANARY_NAME, CANARY_ACI, SECRET_A, SECRET_A_OLD, SECRET_B].some((c) => s.includes(c));

  it("log lines and answers of success, every refusal and a database failure hold no text, name, account id, signature or secret", async () => {
    const lines: string[] = [];
    const attempts: Array<[Harness, Request]> = [];
    const body = batch(canary(), { ...canary(), flags: "bad", event_id: `${CONN_A}:${CANARY_ACI}:2000:message` }, { ...canary(), connection_id: CONN_B, event_id: `${CONN_B}:${CANARY_ACI}:3000:message` });
    attempts.push([harness(), post(body, { nonce: nonce(1) })]);
    attempts.push([harness(), post(body, { secret: "Z".repeat(43) })]);
    attempts.push([harness(), post(body, { now: NOW - 90_000 })]);
    attempts.push([harness(fakeDb({ failIngest: "all" })), post(body)]);
    attempts.push([harness(fakeDb({ keep: { AA: false } })), post(body)]);
    attempts.push([harness(fakeDb({ failActive: true })), post(body)]);
    attempts.push([harness(), post(body.replace("}]", "}") + "x")]);
    for (const [h, req] of attempts) {
      const res = await h.handle(req);
      // the event ids the relay itself sent come back in a 200 answer (that is the contract); everything else must be free of the canaries
      const text = await res.text();
      lines.push(res.status === 200 ? text.split(CANARY_ACI).join("ID") : text, JSON.stringify([...res.headers.entries()]), ...h.logs.map((l) => JSON.stringify(l)));
    }
    expect(lines.length).toBeGreaterThan(10);
    for (const l of lines) expect(leak(l), l).toBe(false);
  });

  it("the handler imports nothing that queues work, calls a model or sends (no Inngest, no AI, no writer)", () => {
    const source = readFileSync(new URL("./webhook.ts", import.meta.url), "utf8");
    const imports = source.split("\n").filter((l) => l.startsWith("import "));
    expect(imports.join("\n")).not.toMatch(/inngest|anthropic|@nichols\/ai|write|approvals|fetch/i);
    expect(source).not.toMatch(/\benqueue\b|sendLaneEvent|\bfetch\(/);
  });

  it("the stored row holds the text only through ingest: the shared nonce record is told ids, never the body", async () => {
    const seen: string[] = [];
    const db = fakeDb();
    const h = harness({ ...db, nonceClaim: async (lane, conn, n) => { seen.push(`${lane}|${conn}|${n}`); return db.nonceClaim(lane, conn, n); } } as typeof db);
    await h.handle(post(batch(canary())));
    expect(seen).toHaveLength(1);
    expect(leak(seen[0] ?? "")).toBe(false);
  });
});
