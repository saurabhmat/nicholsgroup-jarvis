// A fake Signal bridge relay (MSW) for tests only (T-394; re-exported by ../../../signal/fake-bridge.ts; spec 6.1, 16): it answers EVERY relay endpoint the portal's client calls, with the real signature check (`verifyRequest` of @nichols/signal-wire:
// size, headers, company, window, signature against the secrets it holds, nonce replay), the real request and answer schemas, and switches. Synthetic data only (CLAUDE.md rule 10): no real
// number, name, account id or address exists here. `example.test` is the bridge's address. Nothing in the production code imports this file.
//
// Switches (`bridge.switches`): `unreachable` (the connection fails), `unlinked` (health lists the account as unlinked), `programDays` (age of the program in days, default 10), `rateLimited` (429),
// `linkOutcome` ("waiting" | "linked" | "expired" | "failed": what link status answers; "linked" gives the synthetic account), `instanceOk` (false = a second instance was refused),
// `programCheckOk`, `badAnswer` (an answer that is not the contract), `dropped` (queue dropped_total), `pending` (queue pending).
// What it records (`bridge.calls`): path, company header, the connection id named, which secret signed it ("to" current or previous), never a body.
import { randomUUID } from "node:crypto";
import { HttpResponse, http, type RequestHandler } from "msw";
import {
  NonceCache,
  connectionOnlyRequestSchema,
  linkStartRequestSchema,
  linkStatusRequestSchema,
  verifyRequest,
  type RelayErrorCode,
} from "@nichols/signal-wire";

export const FAKE_BRIDGE_URL = "https://bridge.example.test";
/** A canary inside the link address: it must reach the QR page and nothing else (no log, error, audit row or other response). */
export const FAKE_LINK_URI = "sgnl://linkdevice?uuid=canary-link-uuid-7e21&pub_key=canary-link-key-4f90";
/** The synthetic account a finished link gives (a made-up id and a two-digit hint only). */
export const FAKE_LINKED_ACI = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const FAKE_NUMBER_HINT = "42";

export type FakeBridgeSwitches = {
  unreachable: boolean;
  unlinked: boolean;
  programDays: number;
  rateLimited: boolean;
  linkOutcome: "waiting" | "linked" | "expired" | "failed";
  instanceOk: boolean;
  programCheckOk: boolean;
  badAnswer: boolean;
  dropped: number;
  pending: number;
};
export type FakeBridgeCall = { method: string; path: string; lane: string | null; connectionId: string | null; ok: boolean; code: RelayErrorCode | null };

export type FakeBridge = {
  handlers: RequestHandler[];
  switches: FakeBridgeSwitches;
  calls: FakeBridgeCall[];
  /** The `to_bridge` secrets the fake accepts per company (the bridge's variables): current, and while it has not redeployed, the old one. */
  acceptedSecrets: Map<string, string[]>;
  /** connection id -> company: a request that names a connection of another company is refused (`wrong_lane`). */
  connections: Map<string, string>;
  accountsLinked: Set<string>;
  localUnlinks: string[];
  reset(): void;
};

const STATUS: Record<RelayErrorCode, number> = {
  missing_header: 401,
  bad_timestamp: 401,
  stale_timestamp: 401,
  bad_nonce: 401,
  replayed_nonce: 401,
  bad_signature: 401,
  unknown_lane: 403,
  body_too_large: 413,
  wrong_lane: 403,
  unknown_connection: 404,
  bad_request: 400,
  not_found: 404,
  busy: 409,
  unavailable: 503,
  internal: 500,
};

export function createFakeBridge(options: { now?: () => number; baseUrl?: string } = {}): FakeBridge {
  const now = options.now ?? Date.now;
  const base = options.baseUrl ?? FAKE_BRIDGE_URL;
  const nonces = new NonceCache();
  const defaults = (): FakeBridgeSwitches => ({ unreachable: false, unlinked: false, programDays: 10, rateLimited: false, linkOutcome: "waiting", instanceOk: true, programCheckOk: true, badAnswer: false, dropped: 0, pending: 0 });
  const bridge: FakeBridge = {
    handlers: [],
    switches: defaults(),
    calls: [],
    acceptedSecrets: new Map(),
    connections: new Map(),
    accountsLinked: new Set(),
    localUnlinks: [],
    reset() {
      Object.assign(bridge.switches, defaults());
      bridge.calls.length = 0;
      bridge.acceptedSecrets.clear();
      bridge.connections.clear();
      bridge.accountsLinked.clear();
      bridge.localUnlinks.length = 0;
    },
  };
  const attempts = new Map<string, { connection: string; lane: string }>();
  const err = (code: RelayErrorCode) => HttpResponse.json({ error: code }, { status: STATUS[code] });

  /** Common front: unreachable, rate limit, signature, then the body. Returns the parsed lane or a response. */
  async function front(request: Request, path: string, connectionIdOf: (text: string) => string | null): Promise<{ lane: string; text: string } | Response> {
    const lane = request.headers.get("x-signal-lane");
    const text = request.method === "GET" ? "" : await request.text();
    const record = (ok: boolean, code: RelayErrorCode | null) => bridge.calls.push({ method: request.method, path, lane, connectionId: connectionIdOf(text), ok, code });
    if (bridge.switches.rateLimited) {
      record(false, "busy");
      return new HttpResponse(JSON.stringify({ error: "busy" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "5" } });
    }
    const verdict = verifyRequest({
      method: request.method,
      path,
      headers: Object.fromEntries(request.headers.entries()),
      body: text,
      secretsForLane: (l) => bridge.acceptedSecrets.get(l),
      nonces,
      now: now(),
    });
    if (!verdict.ok) {
      record(false, verdict.code);
      return err(verdict.code);
    }
    record(true, null);
    return { lane: verdict.lane, text };
  }
  const fail = (r: { lane: string; text: string } | Response): r is Response => r instanceof Response;
  const json = (value: object) => (bridge.switches.badAnswer ? HttpResponse.json({ nope: true }) : HttpResponse.json(value as never));
  const idIn = (text: string): string | null => {
    try {
      const v = JSON.parse(text) as { connection_id?: unknown };
      return typeof v.connection_id === "string" ? v.connection_id : null;
    } catch {
      return null;
    }
  };
  const gate = <T extends { connection_id: string }>(lane: string, parsed: { success: true; data: T } | { success: false }, register = false): Response | T => {
    if (!parsed.success) return err("bad_request");
    const owner = bridge.connections.get(parsed.data.connection_id);
    if (owner === undefined) {
      if (!register) return err("unknown_connection");
      bridge.connections.set(parsed.data.connection_id, lane);
    } else if (owner !== lane) return err("wrong_lane");
    return parsed.data;
  };
  const unreachable = () => HttpResponse.error();

  const post = (path: string, handler: (ctx: { lane: string; text: string }) => Response | Promise<Response>) =>
    http.post(`${base}${path}`, async ({ request }) => {
      if (bridge.switches.unreachable) return unreachable();
      const f = await front(request, path, idIn);
      return fail(f) ? f : handler(f);
    });

  bridge.handlers = [
    post("/v1/link/start", ({ lane, text }) => {
      const g = gate(lane, linkStartRequestSchema.safeParse(JSON.parse(text)), true);
      if (g instanceof Response) return g;
      const attempt = randomUUID();
      attempts.set(attempt, { connection: g.connection_id, lane });
      return json({ attempt_id: attempt, link_uri: FAKE_LINK_URI, expires_at: new Date(now() + 180_000).toISOString() });
    }),
    post("/v1/link/status", ({ lane, text }) => {
      const g = gate(lane, linkStatusRequestSchema.safeParse(JSON.parse(text)));
      if (g instanceof Response) return g;
      const a = attempts.get(g.attempt_id);
      if (!a || a.connection !== g.connection_id) return json({ state: "expired" });
      const o = bridge.switches.linkOutcome;
      if (o === "linked") {
        bridge.accountsLinked.add(g.connection_id);
        return json({ state: "linked", aci: FAKE_LINKED_ACI, number_hint: FAKE_NUMBER_HINT });
      }
      return json({ state: o });
    }),
    post("/v1/contacts", ({ lane, text }) => {
      const g = gate(lane, connectionOnlyRequestSchema.safeParse(JSON.parse(text)));
      if (g instanceof Response) return g;
      return json([{ aci: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Pat Example" }, { aci: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: null }]);
    }),
    post("/v1/groups", ({ lane, text }) => {
      const g = gate(lane, connectionOnlyRequestSchema.safeParse(JSON.parse(text)));
      if (g instanceof Response) return g;
      return json([{ group_id: "Z3JvdXAtZXhhbXBsZQ==", name: "Example Group", member_count: 3 }]);
    }),
    post("/v1/unlink-local", ({ lane, text }) => {
      const parsed = connectionOnlyRequestSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return err("bad_request");
      const owner = bridge.connections.get(parsed.data.connection_id);
      if (owner !== undefined && owner !== lane) return err("wrong_lane");
      bridge.localUnlinks.push(parsed.data.connection_id);
      bridge.accountsLinked.delete(parsed.data.connection_id);
      return json({ state: "removed" });
    }),
    http.get(`${base}/v1/health`, async ({ request }) => {
      if (bridge.switches.unreachable) return unreachable();
      const f = await front(request, "/v1/health", () => null);
      if (fail(f)) return f;
      const released = new Date(now() - bridge.switches.programDays * 86_400_000).toISOString().slice(0, 10);
      const accounts = [...bridge.connections].filter(([, l]) => l === f.lane).map(([id]) => ({ connection_id: id, state: bridge.switches.unlinked ? ("unlinked" as const) : ("ok" as const), last_event_at: null }));
      return json({
        relay_version: "0.1.0",
        program_version: "0.0.0-fake",
        program_released_on: released,
        program_check_ok: bridge.switches.programCheckOk,
        instance_ok: bridge.switches.instanceOk,
        accounts,
        queue: { pending: bridge.switches.pending, oldest_at: null, dropped_total: bridge.switches.dropped },
      });
    }),
  ];
  return bridge;
}
