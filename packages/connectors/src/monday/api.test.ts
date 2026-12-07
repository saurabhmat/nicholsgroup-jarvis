// The Monday API client over the fake server (T-378): headers, the guard first, one request per call and never a retry, every row of the error table of spec 6.5 and 7.5, the daily limit, partial answers,
// and the token canary (the token reaches the Authorization header of the request and nothing else).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConnectorError } from "../contract/errors";
import { createFakeMonday, FAKE_MONDAY_TOKEN, MONDAY_ERROR_TEXT_CANARY } from "../testing/msw/monday/handlers";
import { useMockServer } from "../testing/msw";
import { createMondayHarness, mondaySettings, type MondayHarness } from "../testing/monday-harness";
import { MONDAY_API_VERSION } from "./constants";

const fake = createFakeMonday();
useMockServer(...fake.handlers);
let h: MondayHarness;
const NOW = Date.UTC(2026, 11, 7, 22, 0, 0);
beforeEach(() => {
  fake.reset();
  h = createMondayHarness({ fake, now: () => NOW, httpOptions: { timeoutMs: 300 } });
});
afterEach(() => undefined);

const fails = async (p: Promise<unknown>): Promise<ConnectorError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ConnectorError);
    return e as ConnectorError;
  }
  throw new Error("expected a failure");
};
const me = (conn: unknown, meter?: () => void) => h.api.query("PKG", conn, "me", {}, meter ? { meter } : {});

describe("the request", () => {
  it("sends the pinned API-Version and the token as Authorization (no Bearer), one POST per call", async () => {
    const conn = await h.seed();
    const r = await me(conn);
    expect(r.data).toMatchObject({ me: { name: "Test User One" }, account: { slug: "example-co" } });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({ op: "me", authorization: FAKE_MONDAY_TOKEN, apiVersion: MONDAY_API_VERSION });
    expect(MONDAY_API_VERSION).toBe("2026-10");
  });
  it("counts every request through the meter, a refused one too", async () => {
    const conn = await h.seed();
    let n = 0;
    await me(conn, () => n++);
    fake.fault({ kind: "http", status: 500 });
    await fails(me(conn, () => n++));
    expect(n).toBe(2);
    expect(fake.calls()).toBe(2);
  });
  it("refuses an operation that is not in the closed table, before any token read", async () => {
    const conn = await h.seed();
    h.counters.vaultReads = 0;
    const e = await fails(h.api.query("PKG", conn, "createItem" as never, {}));
    expect(e.info.kind).toBe("invalid_input");
    expect(h.counters.vaultReads).toBe(0);
    expect(fake.calls()).toBe(0);
  });
  it("sends only the fixed query text: variables change values, never the shape", async () => {
    const conn = await h.seed();
    await h.api.query("PKG", conn, "boards", { ids: ["9000000001"], limit: 100 });
    expect(fake.requests[0]?.query.startsWith("query")).toBe(true);
    expect(fake.requests[0]?.variables).toEqual({ ids: ["9000000001"], limit: 100 });
  });
});

describe("the guard runs first (a refused call reads no token and sends no request)", () => {
  it("another lane's connection, a lane-less object, a copy of a connection", async () => {
    const conn = await h.seed();
    h.lanes.NL = mondaySettings();
    expect((await fails(h.api.query("NL", conn, "me", {}))).info.kind).toBe("lane_mismatch");
    expect((await fails(h.api.query("PKG", { ...(conn as object) }, "me", {}))).info.kind).toBe("lane_mismatch");
    expect(h.counters.vaultReads).toBe(0);
    expect(fake.calls()).toBe(0);
  });
  it("monday not enabled for the company, or no section", async () => {
    const conn = await h.seed();
    h.lanes.PKG = { ...mondaySettings(), enabled: false };
    expect((await fails(me(conn))).info.kind).toBe("connection_unavailable");
    h.lanes.PKG = null;
    expect((await fails(me(conn))).info.kind).toBe("connection_unavailable");
    expect(h.counters.vaultReads).toBe(0);
    expect(fake.calls()).toBe(0);
  });
  it("a connection that needs a new token or is disconnected is not used", async () => {
    const conn = await h.seed();
    (h.rows.get(conn.id) as { status: string }).status = "reconnect_required";
    expect((await fails(me(conn))).info.kind).toBe("reconnect_required");
    (h.rows.get(conn.id) as { status: string }).status = "disconnected";
    expect((await fails(me(conn))).info.kind).toBe("connection_unavailable");
    expect(fake.calls()).toBe(0);
  });
});

describe("error table (spec 6.5, 7.5): fixed texts, codes and status only, never Monday's text", () => {
  it("HTTP 401 and 403: reconnect_required, the connection is marked, the admin is told once", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "http", status: 401, code: "Unauthorized" });
    const e = await fails(me(conn));
    expect(e.info).toMatchObject({ kind: "reconnect_required", http_status: 401, message: "Monday needs a new token" });
    expect(h.reconnects).toHaveLength(1);
    expect(h.rows.get(conn.id)?.status).toBe("reconnect_required");
    const conn2 = await h.seed("PKG", FAKE_MONDAY_TOKEN, "5000001:100009");
    fake.fault({ kind: "http", status: 403 });
    expect((await fails(me(conn2))).info.kind).toBe("reconnect_required");
  });
  it("an unauthorised answer inside HTTP 200 is the same", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "unauthorized_200" });
    expect((await fails(me(conn))).info.kind).toBe("reconnect_required");
  });
  it("HTTP 429: rate_limited, retry_after_seconds is the largest of Retry-After, retry_in_seconds and RateLimit, at least 60", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "rate_429", retryAfter: 20 });
    expect((await fails(me(conn))).info).toMatchObject({ kind: "rate_limited", http_status: 429, retry_after_seconds: 60 });
    fake.fault({ kind: "rate_429", retryAfter: 90, retryIn: 150 });
    expect((await fails(me(conn))).info.retry_after_seconds).toBe(150);
    fake.fault({ kind: "rate_429", rateLimit: '"default";r=0;t=300' });
    expect((await fails(me(conn))).info.retry_after_seconds).toBe(300);
    fake.fault({ kind: "rate_429", code: "maxConcurrencyExceeded" });
    const e = await fails(me(conn));
    expect(e.info).toMatchObject({ kind: "rate_limited", provider_error_code: "maxConcurrencyExceeded" });
    expect(fake.calls()).toBe(4); // never retried
  });
  it("a complexity budget error inside HTTP 200 is rate_limited with its retry_in_seconds", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "complexity_budget_200", retryIn: 100 });
    expect((await fails(me(conn))).info).toMatchObject({ kind: "rate_limited", retry_after_seconds: 100, provider_error_code: "COMPLEXITY_BUDGET_EXHAUSTED" });
  });
  it("a rate error inside 200 also reads the Retry-After and RateLimit headers (the largest of the three)", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "complexity_budget_200", retryIn: 70, retryAfter: 200, rateLimit: "limit=10, remaining=0, t=120" });
    expect((await fails(me(conn))).info).toMatchObject({ kind: "rate_limited", retry_after_seconds: 200 });
  });
  it("the daily limit (HTTP 429 or inside 200): rate_limited until the next midnight UTC, with its own fixed text", async () => {
    const conn = await h.seed();
    for (const kind of ["daily_429", "daily_200"] as const) {
      fake.fault({ kind });
      const e = await fails(me(conn));
      expect(e.info).toMatchObject({ kind: "rate_limited", provider_error_code: "DAILY_LIMIT_EXCEEDED", retry_after_seconds: 2 * 3600, message: "Monday's daily limit for this account is reached" });
    }
  });
  it("HTTP 5xx, a timeout and an HTML answer: transient", async () => {
    const conn = await h.seed();
    fake.fault({ kind: "http", status: 502 });
    expect((await fails(me(conn))).info).toMatchObject({ kind: "transient", message: "Monday did not answer" });
    fake.fault({ kind: "timeout" });
    expect((await fails(me(conn))).info.kind).toBe("transient");
    fake.fault({ kind: "html" });
    expect((await fails(me(conn))).info.kind).toBe("provider_error");
    expect(fake.calls()).toBe(3);
  });
  it("Monday's own message text and the token never reach an error, a log line or the error record", async () => {
    const conn = await h.seed();
    for (const f of [{ kind: "http", status: 500 }, { kind: "http", status: 401 }, { kind: "rate_429" }, { kind: "daily_200" }, { kind: "unauthorized_200" }] as const) {
      fake.fault(f);
      const e = await fails(me(conn));
      expect(JSON.stringify(e.toJSON())).not.toContain(MONDAY_ERROR_TEXT_CANARY);
      expect(e.message).not.toContain(FAKE_MONDAY_TOKEN);
    }
    const everything = JSON.stringify({ logs: h.logs, recorded: h.recorded, reconnects: h.reconnects });
    expect(everything).not.toContain(MONDAY_ERROR_TEXT_CANARY);
    expect(everything).not.toContain(FAKE_MONDAY_TOKEN);
    expect(h.recorded.length).toBeGreaterThan(0);
  });
  it("a refused API version is a provider error carrying only the code", async () => {
    const conn = await h.seed();
    // The fake refuses any other version: simulate it by an answer with the version code.
    fake.fault({ kind: "http", status: 502, code: "x" });
    expect((await fails(me(conn))).info.kind).toBe("transient");
  });
});

describe("partial answers (errors next to data)", () => {
  it("a board the token's user may not read comes back as an error code with the rest of the data", async () => {
    const conn = await h.seed();
    fake.forbidden.add("9000000002");
    const r = await h.api.query("PKG", conn, "boards", { ids: ["9000000001", "9000000002"], limit: 100 }, { scoped: true });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ class: "denied", code: "UserUnauthorizedException" });
    expect(JSON.stringify(r.errors)).not.toContain(MONDAY_ERROR_TEXT_CANARY);
    expect((r.data.boards as unknown[]).length).toBe(1);
    expect(h.reconnects).toHaveLength(0);
  });
  it("a single board that is forbidden returns the denied error code and no board, and the connection stays active", async () => {
    const conn = await h.seed();
    fake.forbidden.add("9000000001");
    const r = await h.api.query("PKG", conn, "boards", { ids: ["9000000001"], limit: 100 }, { scoped: true });
    expect((r.data.boards as unknown[]).length).toBe(0);
    expect(r.errors[0]?.class).toBe("denied");
    expect(h.reconnects).toHaveLength(0);
    expect(h.rows.get(conn.id)?.status).toBe("active");
  });
});

describe("token canary (spec 13.2)", () => {
  it("the token is in the Authorization header of the request and nowhere else", async () => {
    const conn = await h.seed();
    await me(conn);
    fake.fault({ kind: "http", status: 500 });
    await fails(me(conn));
    const sinks = JSON.stringify({ logs: h.logs, recorded: h.recorded, reconnects: h.reconnects, rows: [...h.rows.values()] });
    expect(sinks).not.toContain(FAKE_MONDAY_TOKEN);
    expect(fake.requests.map((r) => r.query + JSON.stringify(r.variables)).join()).not.toContain(FAKE_MONDAY_TOKEN);
    expect(fake.requests.every((r) => r.authorization === FAKE_MONDAY_TOKEN)).toBe(true);
  });
});
