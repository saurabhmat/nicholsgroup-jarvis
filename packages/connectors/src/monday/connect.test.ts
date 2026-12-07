// T-378 token canary, connect order and boundary scans for the Monday connector. T-170 (security suite): listed in scripts/security-suite.json.
// Connect, replace, check and disconnect of the Monday token (T-378; spec 6.4, 13.2): check with `me`, then store; a failed check stores nothing; the token reaches no log, error, audit record or response.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ACCOUNT_IN_USE_MESSAGE, ConnectorError } from "../contract/errors";
import { createFakeMonday, FAKE_MONDAY_TOKEN, FAKE_MONDAY_TOKEN_OTHER_USER, MONDAY_ERROR_TEXT_CANARY } from "../testing/msw/monday/handlers";
import { useMockServer } from "../testing/msw";
import { createMondayHarness, MONDAY_TEST_USER, mondaySettings, type MondayHarness } from "../testing/monday-harness";

const fake = createFakeMonday();
useMockServer(...fake.handlers);
let h: MondayHarness;
beforeEach(() => {
  fake.reset();
  h = createMondayHarness({ fake });
});
const go = (token: string, replace = false, laneId = "PKG") => h.connect({ laneId, token, actorUserId: MONDAY_TEST_USER, replace });
const failure = async (p: Promise<unknown>): Promise<ConnectorError> => p.then(() => { throw new Error("expected a failure"); }, (e: unknown) => e as ConnectorError);

describe("connect", () => {
  it("checks with me, then stores the token and records <account id>:<user id> with no owner", async () => {
    const r = await go(FAKE_MONDAY_TOKEN);
    expect(r).toMatchObject({ userName: "Test User One", accountSlug: "example-co" });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.op).toBe("me");
    const row = h.rows.get(r.connectionId);
    expect(row).toMatchObject({ provider: "monday", external_account_id: "5000001:100001", status: "active", lane_id: "PKG" });
    expect(h.secrets.get(r.connectionId)).toBe(FAKE_MONDAY_TOKEN);
    expect(h.counters.stores).toBe(1);
  });
  it("a connection row still pending (an earlier attempt) is completed by Connect: the same account id, the token stored", async () => {
    const pending = await h.connections.ensureConnection("PKG", "monday", "5000001:100001", MONDAY_TEST_USER);
    expect(h.rows.get(pending.id)?.status).toBe("pending");
    const r = await go(FAKE_MONDAY_TOKEN);
    expect(r.connectionId).toBe(pending.id);
    expect(h.rows.get(pending.id)?.status).toBe("active");
    expect(h.secrets.get(pending.id)).toBe(FAKE_MONDAY_TOKEN);
  });
  it("the check is counted through the meter", async () => {
    let n = 0;
    await h.connect({ laneId: "PKG", token: FAKE_MONDAY_TOKEN, actorUserId: MONDAY_TEST_USER, replace: false, meter: () => void (n += 1) });
    expect(n).toBe(1);
  });
  it("a token Monday refuses stores nothing (no row, no secret) and says so in a fixed text", async () => {
    const e = await failure(go("synthetic-monday-token-not-valid-0000"));
    expect(e.info.kind).toBe("reconnect_required");
    expect(e.message).toBe("Monday needs a new token");
    expect(h.rows.size).toBe(0);
    expect(h.secrets.size).toBe(0);
    expect(h.counters.stores).toBe(0);
  });
  it("Monday not answering stores nothing", async () => {
    fake.fault({ kind: "http", status: 500 });
    const e = await failure(go(FAKE_MONDAY_TOKEN));
    expect(e.info.kind).toBe("transient");
    expect(h.rows.size).toBe(0);
    fake.fault({ kind: "rate_429" });
    expect((await failure(go(FAKE_MONDAY_TOKEN))).info.kind).toBe("rate_limited");
    expect(h.secrets.size).toBe(0);
  });
  it("refuses a value of the wrong shape before any request", async () => {
    for (const t of ["", "short", "has a space in it 0123456789", "x".repeat(4097), "tab\tinside0123456789012345", "ünïcode-token-0123456789", "line\nbreak-0123456789012345"]) {
      expect((await failure(go(t))).info.kind).toBe("invalid_input");
    }
    expect(fake.calls()).toBe(0);
    expect(h.rows.size).toBe(0);
  });
  it("needs a monday section; and a second connect is refused (one connection per company)", async () => {
    h.lanes.PKG = null;
    expect((await failure(go(FAKE_MONDAY_TOKEN))).info.kind).toBe("connection_unavailable");
    expect(fake.calls()).toBe(0);
    h.lanes.PKG = mondaySettings();
    await go(FAKE_MONDAY_TOKEN);
    expect((await failure(go(FAKE_MONDAY_TOKEN))).message).toBe("Monday is already connected for this company");
    expect(h.rows.size).toBe(1);
  });
  it("an account already held by another company is refused with the shared fixed text", async () => {
    h.accountsInUse.add("5000001:100001");
    const e = await failure(go(FAKE_MONDAY_TOKEN));
    expect(e.message).toBe(ACCOUNT_IN_USE_MESSAGE);
    expect(h.secrets.size).toBe(0);
  });
  it("a refused request never needs a signed-in user id of the wrong form", async () => {
    expect((await failure(h.connect({ laneId: "PKG", token: FAKE_MONDAY_TOKEN, actorUserId: "nope", replace: false }))).info.kind).toBe("invalid_input");
  });
});

describe("replace", () => {
  it("replaces the stored token of the same Monday user, on the same row", async () => {
    const first = await go(FAKE_MONDAY_TOKEN);
    fake.setUser("synthetic-monday-token-9999zzzz8888yyyy7777", { id: "100001", name: "Test User One" });
    const r = await go("synthetic-monday-token-9999zzzz8888yyyy7777", true);
    expect(r.connectionId).toBe(first.connectionId);
    expect(h.secrets.get(first.connectionId)).toBe("synthetic-monday-token-9999zzzz8888yyyy7777");
    expect(h.rows.size).toBe(1);
  });
  it("a token of another Monday user is refused and the old token stays", async () => {
    const first = await go(FAKE_MONDAY_TOKEN);
    const e = await failure(go(FAKE_MONDAY_TOKEN_OTHER_USER, true));
    expect(e.message).toBe("This token belongs to a different Monday user");
    expect(h.secrets.get(first.connectionId)).toBe(FAKE_MONDAY_TOKEN);
  });
  it("a refused new token leaves the old one; replace without a connection is refused", async () => {
    const first = await go(FAKE_MONDAY_TOKEN);
    expect((await failure(go("synthetic-monday-token-not-valid-0000", true))).info.kind).toBe("reconnect_required");
    expect(h.secrets.get(first.connectionId)).toBe(FAKE_MONDAY_TOKEN);
    const h2 = createMondayHarness({ fake });
    expect((await failure(h2.connect({ laneId: "PKG", token: FAKE_MONDAY_TOKEN, actorUserId: MONDAY_TEST_USER, replace: true }))).info.kind).toBe("not_found");
  });
});

describe("disconnect (local: nothing is sent to Monday)", () => {
  it("deletes the stored token and marks the row disconnected, with no request", async () => {
    const r = await go(FAKE_MONDAY_TOKEN);
    fake.requests.length = 0;
    expect(await h.disconnect("PKG", r.connectionId, MONDAY_TEST_USER)).toBe(true);
    expect(h.secrets.size).toBe(0);
    expect(h.rows.get(r.connectionId)?.status).toBe("disconnected");
    expect(fake.calls()).toBe(0);
  });
  it("another lane's connection and a row of another provider are not found", async () => {
    const r = await go(FAKE_MONDAY_TOKEN);
    h.lanes.NL = mondaySettings();
    expect((await failure(h.disconnect("NL", r.connectionId, MONDAY_TEST_USER))).info.kind).toBe("not_found");
    (h.rows.get(r.connectionId) as { provider: string }).provider = "quickbooks" as never;
    expect((await failure(h.disconnect("PKG", r.connectionId, MONDAY_TEST_USER))).info.kind).toBe("not_found");
    expect(h.secrets.size).toBe(1);
  });
  it("after a disconnect the connection is not used and a new connect is accepted", async () => {
    const r = await go(FAKE_MONDAY_TOKEN);
    await h.disconnect("PKG", r.connectionId, MONDAY_TEST_USER);
    const conn = await h.connections.findConnection("PKG", "monday");
    expect(conn).toBeNull();
    const again = await go(FAKE_MONDAY_TOKEN);
    expect(again.connectionId).toBe(r.connectionId);
  });
});

describe("token canary (spec 13.2): the pasted value reaches the Authorization header and the Vault, nothing else", () => {
  it("never a log, an error, an error record, a connection row, a result or a query text", async () => {
    const outcomes: unknown[] = [];
    outcomes.push(await go(FAKE_MONDAY_TOKEN));
    fake.fault({ kind: "http", status: 500 });
    const second = createMondayHarness({ fake });
    outcomes.push((await failure(second.connect({ laneId: "PKG", token: FAKE_MONDAY_TOKEN, actorUserId: MONDAY_TEST_USER, replace: false }))).toJSON());
    outcomes.push((await failure(go("synthetic-monday-token-not-valid-0000", true))).toJSON());
    const all = JSON.stringify({ outcomes, logs: h.logs.concat(second.logs), recorded: h.recorded, rows: [...h.rows.values()], reconnects: h.reconnects });
    expect(all).not.toContain(FAKE_MONDAY_TOKEN);
    expect(all).not.toContain(MONDAY_ERROR_TEXT_CANARY);
    expect(fake.requests.map((r) => r.query + JSON.stringify(r.variables)).join()).not.toContain(FAKE_MONDAY_TOKEN);
  });
});

describe("boundary: the read side holds no mutation, Monday is reached from this folder only", () => {
  const dir = __dirname;
  const sources = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  it("no source file of the connector but the write client (T-381) contains a mutation text, and the read table holds only queries", () => {
    // T-381: the closed table of mutations is `write-client.ts` and nowhere else (write-boundary.test.ts proves who may build that client).
    for (const f of sources.filter((x) => x !== "write-client.ts")) {
      const text = readFileSync(join(dir, f), "utf8");
      expect(text, f).not.toMatch(/[`"']\s*mutation\s*[({$]/i);
    }
    const queries = readFileSync(join(dir, "queries.ts"), "utf8");
    for (const m of queries.matchAll(/^\s+\w+: `([^`]*)`/gm)) expect(m[1]?.trimStart().startsWith("query"), m[1]).toBe(true);
  });
  it("every request is a POST to the one path; no other HTTP method name is used", () => {
    const http = readFileSync(join(dir, "http.ts"), "utf8");
    expect(http).toMatch(/req\.method !== "POST" \|\| req\.path !== MONDAY_API_PATH/);
  });
  it("the Monday host appears only in the connector folder and its tests", () => {
    const src = join(dir, "..");
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, n.name);
        if (n.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(n.name) && !n.name.endsWith(".test.ts") && readFileSync(p, "utf8").includes("api.monday.com")) hits.push(p.slice(src.length + 1));
      }
    };
    walk(src);
    expect(hits.sort()).toEqual(["monday/constants.ts", "testing/msw/monday/handlers.ts"]);
  });
});
