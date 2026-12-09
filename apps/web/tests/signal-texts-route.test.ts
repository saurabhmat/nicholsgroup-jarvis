// T-170 (security suite): listed in scripts/security-suite.json.
// T-396 (docs/specs/signal.md 9.1): `GET /api/lanes/<lane>/texts/updates` and `POST /api/lanes/<lane>/texts/read`. DATABASE ONLY (a fake database stands in for the person's own session): same site, lane shape, AAL2 and
// membership of THIS company, 12 a minute per person, only the person's OWN rows (another person's, another company's and an unknown conversation give the same answer), no content in any answer, `no-store`.
import { describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { createSignalTextsRoutes } from "@/lib/signal-texts-api";
import { stampOf } from "@/lib/signal-texts";

const ME = "u-owner";
const K1 = "00000000-0000-4000-8000-0000000396a1";
const K3 = "00000000-0000-4000-8000-0000000396a3";
const ORIGIN = "https://portal.example.test";
const T0 = "2026-12-09T14:50:00Z";

type Row = { id: string; lane: string; owner: string; title: string; last: string };
function build(over: { member?: string[]; aal?: "aal1" | "none"; rows?: Row[]; markError?: string; clock?: { t: number } } = {}) {
  const calls: string[] = [];
  const member = over.member ?? ["AA"];
  const rows: Row[] = over.rows ?? [
    { id: K1, lane: "AA", owner: ME, title: "Direct Friend", last: T0 },
    { id: K3, lane: "AA", owner: "u-viewer", title: "Viewer Friend", last: T0 },
    { id: "00000000-0000-4000-8000-0000000396a4", lane: "BB", owner: ME, title: "Beta Friend", last: T0 },
  ];
  const clock = over.clock ?? { t: Date.parse("2026-12-09T15:00:00Z") };
  const client = {
    schema: () => ({
      rpc: (fn: string, args: Record<string, unknown>) => {
        calls.push(`rpc:${fn}:${String(args.p_lane)}`);
        if (fn === "signal_conversation_list") {
          const mine = rows.filter((r) => r.owner === ME && r.lane === args.p_lane && member.includes(String(args.p_lane)));
          return Promise.resolve({ data: mine.map((r) => ({ id: r.id, connection_id: K1, kind: "direct", title: r.title, last_message_at: r.last, read_through: null, unread: false, preview_kind: "text", preview_text: "CANARY-PREVIEW", preview_from_self: false, preview_timed: false })), error: null });
        }
        if (fn === "signal_message_page") {
          const ok = rows.some((r) => r.id === args.p_conversation && r.owner === ME && r.lane === args.p_lane);
          return Promise.resolve({ data: ok ? [{ id: "m1", from_self: false, author_name: "Friend", sent_at: T0, body: "CANARY-BODY", kind: "text", attachment_count: 0, edited_at: null, expires_at: null, via: "phone" }] : [], error: null });
        }
        if (fn === "signal_mark_read") {
          const ok = rows.some((r) => r.id === args.p_conversation && r.owner === ME && r.lane === args.p_lane);
          return Promise.resolve({ data: ok ? args.p_read_through : null, error: over.markError ? { code: over.markError } : ok ? null : { code: "P0002" } });
        }
        return Promise.resolve({ data: [], error: { code: "42883" } });
      },
    }),
  };
  const routes = createSignalTextsRoutes({
    now: () => clock.t,
    guards: async () => ({
      requireLane: async (laneId: string) => {
        calls.push(`lane:${laneId}`);
        if (over.aal === "none") throw new AuthError("no_session");
        if (over.aal === "aal1") throw new AuthError("mfa_required");
        if (!member.includes(laneId)) throw new AuthError("forbidden");
        return { client, session: { userId: ME } } as never;
      },
    }),
  });
  return { routes, calls, clock };
}
const get = (path: string, headers: Record<string, string> = {}) => new Request(`${ORIGIN}${path}`, { headers });
const post = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) => new Request(`${ORIGIN}/api/lanes/AA/texts/read`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const U = (conv?: string, since = "") => `/api/lanes/AA/texts/updates?since=${since}${conv ? `&conv=${conv}` : ""}`;

describe("GET updates", () => {
  it("answers {changed, cursor} and nothing else: no name, no text, no id; no-store", async () => {
    const t = build();
    const res = await t.routes.updates(get(U(K1)), "AA");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["changed", "cursor"]);
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/CANARY|Friend|[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(body.changed).toBe(true); // no `since` yet
  });

  it("the cursor is the page's stamp: the same since answers changed false", async () => {
    const t = build();
    const first = await (await t.routes.updates(get(U(K1)), "AA")).json();
    const again = await (await t.routes.updates(get(U(K1, first.cursor)), "AA")).json();
    expect(again).toEqual({ changed: false, cursor: first.cursor });
    expect(first.cursor).toBe(stampOf([{ id: K1, connectionId: K1, group: false, title: "Direct Friend", at: new Date(T0).toISOString(), time: "", unread: false, preview: "CANARY-PREVIEW", previewFromSelf: false, previewTimed: false }], [{ id: "m1", fromSelf: false, sender: "Friend", at: new Date(T0).toISOString(), kind: "text", body: "CANARY-BODY", attachments: 0, edited: false, expiresAt: null, viaPortal: false }]));
  });

  it("reads only the database through the person's own session (the two readers, in the asked company)", async () => {
    const t = build();
    await t.routes.updates(get(U(K1)), "AA");
    expect(t.calls.sort()).toEqual(["lane:AA", "rpc:signal_conversation_list:AA", "rpc:signal_message_page:AA"]);
  });

  it("another person's conversation, another company's and an unknown id give the cursor of NO open conversation (no oracle)", async () => {
    const t = build();
    const none = (await (await t.routes.updates(get(U()), "AA")).json()).cursor;
    for (const conv of [K3, "00000000-0000-4000-8000-0000000396a4", "00000000-0000-4000-8000-0000000396ff", "not-a-uuid"]) {
      const body = await (await t.routes.updates(get(U(conv)), "AA")).json();
      expect(body.cursor, conv).toBe(none);
    }
  });

  it("another lane (a company the person is not a member of): refused as an unknown lane (404) before any read", async () => {
    const t = build();
    const res = await t.routes.updates(get("/api/lanes/BB/texts/updates"), "BB");
    expect(res.status).toBe(404);
    expect(t.calls).toEqual(["lane:BB"]);
    expect((await t.routes.updates(get("/api/lanes/bb/texts/updates"), "bb")).status).toBe(404);
    expect(t.calls).toEqual(["lane:BB"]); // a malformed company code never reaches the check
  });

  it("no session is 401 and a missing second factor is refused, with no read", async () => {
    for (const aal of ["none", "aal1"] as const) {
      const t = build({ aal });
      const res = await t.routes.updates(get(U()), "AA");
      expect([401, 403], aal).toContain(res.status);
      expect(t.calls.some((c) => c.startsWith("rpc:"))).toBe(false);
    }
  });

  it("a cross-site request is refused first (403), with no session read", async () => {
    const t = build();
    const res = await t.routes.updates(get(U(), { "sec-fetch-site": "cross-site" }), "AA");
    expect(res.status).toBe(403);
    expect(t.calls).toEqual([]);
  });

  it("twelve a minute per person, then 429; the allowance returns after the minute", async () => {
    const t = build();
    for (let i = 0; i < 12; i += 1) expect((await t.routes.updates(get(U()), "AA")).status).toBe(200);
    expect((await t.routes.updates(get(U()), "AA")).status).toBe(429);
    t.clock.t += 61_000;
    expect((await t.routes.updates(get(U()), "AA")).status).toBe(200);
  });

  it("a database outage is 503 and the log line holds a class name only", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = build();
    const bad = createSignalTextsRoutes({ guards: async () => ({ requireLane: async () => ({ client: { schema: () => ({ rpc: () => Promise.resolve({ data: null, error: { code: "XX000", message: "CANARY-DB" } }) }) }, session: { userId: ME } }) as never }) });
    const res = await bad.updates(get(U(K1)), "AA");
    expect(res.status).toBe(503);
    expect(JSON.stringify(err.mock.calls)).not.toContain("CANARY");
    expect(t.calls).toEqual([]);
    err.mockRestore();
  });
});

describe("POST read", () => {
  const ok = { conversation: K1, readThrough: T0 };

  it("moves the person's own marker through core.signal_mark_read, in the asked company", async () => {
    const t = build();
    const res = await t.routes.read(post(ok), "AA");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(t.calls).toEqual(["lane:AA", "rpc:signal_mark_read:AA"]);
  });

  it("another person's conversation, another company's and an unknown id are the same 404", async () => {
    for (const conversation of [K3, "00000000-0000-4000-8000-0000000396a4", "00000000-0000-4000-8000-0000000396ff"]) {
      const res = await build().routes.read(post({ ...ok, conversation }), "AA");
      expect(res.status, conversation).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("a malformed body, a bad id or a bad time is 400 before anything is read", async () => {
    for (const body of ["not json", {}, { conversation: "x", readThrough: T0 }, { conversation: K1, readThrough: "yesterday-ish" }, { conversation: K1 }, "x".repeat(600)]) {
      const t = build();
      const res = await t.routes.read(post(body), "AA");
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(t.calls).toEqual([]);
    }
  });

  it("same origin is required (Origin header), a database refusal of a time too far ahead is 400", async () => {
    const t = build();
    expect((await t.routes.read(post(ok, { origin: "https://evil.example.test" }), "AA")).status).toBe(403);
    expect((await t.routes.read(post(ok, {}), "AA")).status).toBe(403);
    expect(t.calls).toEqual([]);
    expect((await build({ markError: "22023" }).routes.read(post(ok), "AA")).status).toBe(400);
    expect((await build({ markError: "XX000" }).routes.read(post(ok), "AA")).status).toBe(503);
  });

  it("another lane: 404 before any write; no session: 401", async () => {
    const t = build({ member: ["AA"] });
    const res = await t.routes.read(new Request(`${ORIGIN}/api/lanes/BB/texts/read`, { method: "POST", headers: { origin: ORIGIN }, body: JSON.stringify(ok) }), "BB");
    expect(res.status).toBe(404);
    expect(t.calls).toEqual(["lane:BB"]);
    expect((await build({ aal: "none" }).routes.read(post(ok), "AA")).status).toBe(401);
  });
});

describe("the file", () => {
  it("imports no connector and no bridge client (database only)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const s = readFileSync(join(__dirname, "../lib/signal-texts-api.ts"), "utf8").replace(/\/\/.*$/gm, "");
    expect(s).not.toMatch(/@nichols\/connectors|signal-wiring|\bfetch\(/);
  });
});
