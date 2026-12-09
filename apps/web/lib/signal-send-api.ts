// The three routes behind the Signal composer (T-398; docs/specs/signal.md 10.1, 10.3, 10.5, 10.6), each for the SIGNED-IN person's OWN Signal connection in the company:
//   POST /api/lanes/<lane>/texts/send      {conversationId, text, textHash, clientRequestId}   "Send = your approval" of that exact text. Exactly these four keys; the user id and the email come from the SESSION only.
//        Order, each refusal a fixed code (none an oracle about another person's or company's rows): same site + Origin (403) -> lane id shape (404) -> session at AAL2 and membership of THIS company (401/403/404)
//        -> the authenticator code within the company's Signal window, read on the server (403 step_up_required) -> the body (400 invalid) -> the browser's hash against the server's own hash of the normalised text
//        (400 text_mismatch) -> the person's allowance (429) -> the gates, each named in a 200 `{state: "refused", gate}`: owner, company `signal.enabled` and `send` (not_live), the bridge (bridge_unreachable, bridge_too_old)
//        -> the approvals entry (the database's own gates: shape, conversation, not_live, policy, drafts, messenger_text, not_connected, step_up_required, ...) -> propose + approve that hash + claim + ONE send + record.
//        The answer is `{ok: true, state: sent | partial | not_sent | unknown | refused, ...}` with fixed words. THE TEXT IS NEVER IN AN ANSWER, A LOG LINE, AN ERROR OR AN AUDIT ROW: it exists only in the request body
//        and in the call into `run`.
//   GET  /api/lanes/<lane>/texts/contacts?connection=<id>   the person's contacts and groups, read live from the bridge, for "New message": names (untrusted text, cleaned), a kind and an opaque reference; no number.
//   POST /api/lanes/<lane>/texts/start     {connection, kind, ref}   finds or creates the conversation row BEFORE any proposal (`core.signal_conversation_ensure`), after checking `ref` is in the bridge's live list.
// Limits (spec 10.6), counted in this process's memory like the other routes' limiters (a serverless instance has its own; the relay and the database's twenty open actions are the other layers): the SEND route one per
// 2 seconds and 60 an hour per person and company (a person has at most two connections), and 120 an hour per company; contacts 12 a minute and start 20 a minute per person.
// `cache-control: no-store, private` on every answer.
import { AuthError, authErrorResponse, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { ApprovalsError, type SignalSendInput, type SignalSendOutcome, type UserCtx } from "@nichols/approvals/server";
import { displayText } from "./display-text";
import { bodyText, sameSite } from "./request-guards";
import { bridgeTooOld } from "./signal-send-gates";
import { readOwnConnections, readPageState, type SignalPageState } from "./signal-texts";
import type { SignalSettingsLite } from "./signal-connection";
import { createWindowLimiter } from "./teams-activity";

const NO_STORE = { "cache-control": "no-store, private" } as const;
const json = (body: unknown, status: number, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
const LANE = /^[A-Z]{1,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GROUP_ID = /^[A-Za-z0-9+/_-]{1,64}={0,2}$/;
/** 2,000 characters is at most 8,000 bytes of UTF-8; JSON escapes of newlines and quotes need room too. */
const MAX_SEND_BODY = 40_000;
const MAX_SMALL_BODY = 1_000;
export const SIGNAL_SEND_KEYS = ["conversationId", "text", "textHash", "clientRequestId"] as const;
/** The most items one contacts answer carries (the bridge's own caps are 2,000 contacts and 500 groups). */
export const SIGNAL_PEERS_MAX = 800;

type Db = Pick<LaneClient, "schema">;
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
const rpcOf = (client: Db): Rpc => {
  const core = client.schema("core");
  return core.rpc.bind(core) as unknown as Rpc;
};
/** The user's own (RLS) `core` rpc of a lane client, as the approvals module takes it. */
const userRpcOf = (client: Db): UserCtx["rpc"] => {
  const core = (client as unknown as { schema(s: "core"): { rpc: unknown } }).schema("core");
  return (core.rpc as UserCtx["rpc"]).bind(core);
};

export type SignalPeer = { kind: "contact" | "group"; ref: string; name: string };
export type SignalPeersRead = { contacts: readonly { aci: string; name: string | null }[]; groups: readonly { groupId: string; name: string | null }[] };

export type SignalSendRouteDeps = {
  guards: () => Promise<Pick<Guards, "requireLane" | "requireStepUp">>;
  /** The company's Signal step-up window in seconds (`signalStepUpWindow`), read on the server. */
  window: (laneId: LaneId) => Promise<number>;
  /** The approvals module's one-step send (`sendSignalMessage`; only the send route FILE names it, rule 5). */
  run: (ctx: UserCtx, input: SignalSendInput) => Promise<SignalSendOutcome>;
  /** The server's own hash of the text as it will be proposed (`signalTextHash`). */
  hashOf: (text: string) => string;
  /** The fixed sentence of a failure code (`signalFailureSentence`), or null. */
  failureSentence: (code: string) => string | null;
  /** The company's Signal settings through the person's own session (null: no `signal` section). */
  settings: (client: Db, laneId: string) => Promise<SignalSettingsLite | null>;
  /** The policy flag and the person's bridge reading (database only). */
  state?: (client: Db, laneId: string) => Promise<SignalPageState | null>;
  now?: () => number;
  /** Test hooks: the limiters (default: this process's own). */
  limiters?: { person: { take(key: string): number }; hour: { take(key: string): number }; lane: { take(key: string): number } };
};
export type SignalPeersRouteDeps = {
  guards: () => Promise<Pick<Guards, "requireLane">>;
  settings: (client: Db, laneId: string) => Promise<SignalSettingsLite | null>;
  /** The person's own contacts and groups, live from the bridge (the connector refuses another person's connection before any request). */
  peers: (laneId: LaneId, connectionId: string, userId: string) => Promise<SignalPeersRead>;
  /** The person's own usable Signal connection ids in the company (database, under the person's session). */
  ownConnections?: (client: Db, laneId: string, userId: string) => Promise<readonly { id: string; status: string }[]>;
  limiters?: { peers: { take(key: string): number }; start: { take(key: string): number } };
};

const SHARED = {
  person: createWindowLimiter(1, 2_000),
  hour: createWindowLimiter(60, 3_600_000),
  lane: createWindowLimiter(120, 3_600_000),
};
const SHARED_PEERS = { peers: createWindowLimiter(12, 60_000), start: createWindowLimiter(20, 60_000) };

const asObject = (text: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

async function front(deps: { guards: () => Promise<Pick<Guards, "requireLane">> }, laneId: string) {
  if (typeof laneId !== "string" || !LANE.test(laneId)) return json({ error: "not_found" }, 404);
  const g = await deps.guards();
  try {
    return await g.requireLane(laneId as LaneId); // session at AAL2 and membership of THIS company
  } catch (e) {
    if (e instanceof AuthError && e.reason === "forbidden") return json({ error: "not_found" }, 404);
    throw e;
  }
}

/** One `refused` answer: nothing was proposed or sent. */
const refusedBody = (gate: string) => json({ ok: true, state: "refused", gate }, 200);

/** Whether sending is on for the company at the page's level: a `signal` section that is enabled with the `send` feature. */
const sendOn = (s: SignalSettingsLite | null): boolean => s !== null && s.enabled && s.features.includes("send");

export function createSignalSendRoutes(deps: SignalSendRouteDeps) {
  const limits = deps.limiters ?? SHARED;
  const readState = deps.state ?? readPageState;
  const fail = (e: unknown): Response => {
    const res = authErrorResponse(e);
    if (res) return res;
    console.error("[api/signal-send] failed:", e instanceof Error ? e.name : typeof e); // the class only, never a message (it could carry the text)
    return json({ error: "unavailable" }, 503);
  };

  return {
    async send(request: Request, laneId: string): Promise<Response> {
      try {
        if (!sameSite(request, "POST")) return json({ error: "forbidden" }, 403);
        const ctx = await front({ guards: deps.guards }, laneId);
        if (ctx instanceof Response) return ctx;
        // the authenticator code within the company's Signal window: read here on the server, never from the request; before the body is read, so a stale code is the same answer whatever the body says
        const g = await deps.guards();
        await g.requireStepUp(await deps.window(laneId as LaneId), { window: "teams" }); // same bounds as Teams (300 - 43,200); throws AuthError step_up_required -> 403 {error: "step_up_required"}
        const text = await bodyText(request, MAX_SEND_BODY);
        if (text === null || text === "") return json({ error: "invalid" }, 400);
        const b = asObject(text);
        if (b === null) return json({ error: "invalid" }, 400);
        const keys = Object.keys(b);
        // exactly four keys: a user id, an email, a recipient or a connection id in the body is refused, never read
        if (keys.length !== SIGNAL_SEND_KEYS.length || !SIGNAL_SEND_KEYS.every((k) => keys.includes(k))) return json({ error: "invalid" }, 400);
        const { conversationId, text: message, textHash, clientRequestId } = b;
        if (typeof conversationId !== "string" || !UUID.test(conversationId) || typeof message !== "string" || typeof textHash !== "string" || typeof clientRequestId !== "string" || !UUID.test(clientRequestId)) {
          return json({ error: "invalid" }, 400);
        }
        // the bytes approved are the bytes shown: the browser's hash of the normalised text against the server's own
        if (deps.hashOf(message) !== textHash) return json({ error: "text_mismatch" }, 400);
        const userId = ctx.session.userId;
        const key = `${laneId}:${userId}`;
        const wait = Math.max(limits.person.take(key), limits.hour.take(key), limits.lane.take(laneId));
        if (wait > 0) return json({ error: "rate_limited", seconds: wait }, 429, { "retry-after": String(wait) });
        const client = ctx.client as Db;
        // the company's own gates, in the spec's order, each by name (the database checks them all again at propose, approve and claim)
        const [settings, state] = await Promise.all([deps.settings(client, laneId), readState(client, laneId)]);
        if (state === null) return refusedBody("not_owner"); // no row: not a member at AAL2 (the module's own owner check follows)
        if (!sendOn(settings)) return refusedBody("not_live");
        if (!state.keepsText) return refusedBody("messenger_text");
        // no stored reading yet (null) is not a gate: the writer fails closed with its own fixed reason if the bridge is not there
        if (state.bridge !== null && !state.bridge.reachable) return refusedBody("bridge_unreachable");
        if (state.bridge !== null && bridgeTooOld(state.bridge.programReleasedOn, (deps.now ?? Date.now)())) return refusedBody("bridge_too_old");
        let out: SignalSendOutcome;
        try {
          out = await deps.run({ laneId: laneId as LaneId, userId, rpc: userRpcOf(client) }, { conversationId, text: message, clientRequestId });
        } catch (e) {
          console.error("[api/signal-send] send ended unknown:", e instanceof Error ? e.name : typeof e); // the class only
          // `invalid` is the entry's own refusal of the input's shape, before the database; anything else after the entry started may have reached Signal: an unknown outcome
          return e instanceof ApprovalsError && e.code === "invalid" ? json({ error: "invalid" }, 400) : json({ error: "unknown_outcome" }, 502);
        }
        switch (out.status) {
          case "sent":
            return json({ ok: true, state: "sent" }, 200);
          case "partial":
            return json({ ok: true, state: "partial" }, 200);
          case "not_sent":
            return json({ ok: true, state: "not_sent", code: out.reason, message: deps.failureSentence(out.reason) }, 200);
          case "unknown":
            return json({ ok: true, state: "unknown", reason: out.reason }, 200);
          default:
            return refusedBody(out.gate);
        }
      } catch (e) {
        return fail(e);
      }
    },
  };
}

// ---------------------------------------------------------------- New message
export function createSignalPeersRoutes(deps: SignalPeersRouteDeps) {
  const limits = deps.limiters ?? SHARED_PEERS;
  const own = deps.ownConnections ?? (async (client: Db, laneId: string, userId: string) => (await readOwnConnections(client, laneId, userId)).map((c) => ({ id: c.id, status: c.status })));
  const fail = (e: unknown): Response => {
    const res = authErrorResponse(e);
    if (res) return res;
    console.error("[api/signal-peers] failed:", e instanceof Error ? e.name : typeof e); // the class only
    return json({ error: "unavailable" }, 503);
  };
  /** One connection of the person's own that is usable, or the Response to send instead (the same 404 for another person's, another company's and an unknown id). */
  async function pickConnection(client: Db, laneId: string, userId: string, connection: unknown): Promise<string | Response> {
    if (typeof connection !== "string" || !UUID.test(connection)) return json({ error: "invalid" }, 400);
    const mine = await own(client, laneId, userId);
    const c = mine.find((x) => x.id === connection);
    if (!c) return json({ error: "not_found" }, 404);
    if (c.status !== "active") return json({ error: "not_connected" }, 409);
    return c.id;
  }
  const peerList = (r: SignalPeersRead): SignalPeer[] => {
    const groups = r.groups.flatMap((x) => (GROUP_ID.test(x.groupId) ? [{ kind: "group" as const, ref: x.groupId, name: displayText(x.name ?? "").trim().slice(0, 80) }] : []));
    const contacts = r.contacts.flatMap((x) => (UUID.test(x.aci) ? [{ kind: "contact" as const, ref: x.aci, name: displayText(x.name ?? "").trim().slice(0, 80) }] : [])); // a contact without an account id is not offered
    const byName = (a: SignalPeer, b: SignalPeer) => a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref);
    return [...groups.sort(byName), ...contacts.sort(byName)];
  };

  return {
    async contacts(request: Request, laneId: string): Promise<Response> {
      try {
        if (!sameSite(request, "GET")) return json({ error: "forbidden" }, 403);
        const ctx = await front(deps, laneId);
        if (ctx instanceof Response) return ctx;
        const userId = ctx.session.userId;
        if (limits.peers.take(`${laneId}:${userId}`) > 0) return json({ error: "too_soon" }, 429);
        const client = ctx.client as Db;
        const settings = await deps.settings(client, laneId);
        if (!sendOn(settings)) return json({ error: "not_on" }, 409);
        const connection = await pickConnection(client, laneId, userId, new URL(request.url).searchParams.get("connection"));
        if (connection instanceof Response) return connection;
        let read: SignalPeersRead;
        try {
          read = await deps.peers(laneId as LaneId, connection, userId);
        } catch (e) {
          console.error("[api/signal-peers] bridge read failed:", e instanceof Error ? e.name : typeof e);
          return json({ error: "bridge_unavailable" }, 503);
        }
        const all = peerList(read);
        return json({ ok: true, items: all.slice(0, SIGNAL_PEERS_MAX), capped: all.length > SIGNAL_PEERS_MAX }, 200);
      } catch (e) {
        return fail(e);
      }
    },

    async start(request: Request, laneId: string): Promise<Response> {
      try {
        if (!sameSite(request, "POST")) return json({ error: "forbidden" }, 403);
        const ctx = await front(deps, laneId);
        if (ctx instanceof Response) return ctx;
        const userId = ctx.session.userId;
        if (limits.start.take(`${laneId}:${userId}`) > 0) return json({ error: "too_soon" }, 429);
        const text = await bodyText(request, MAX_SMALL_BODY);
        const b = text === null || text === "" ? null : asObject(text);
        if (b === null) return json({ error: "invalid" }, 400);
        const keys = Object.keys(b);
        if (keys.length !== 3 || !["connection", "kind", "ref"].every((k) => keys.includes(k))) return json({ error: "invalid" }, 400);
        if ((b.kind !== "contact" && b.kind !== "group") || typeof b.ref !== "string" || !(b.kind === "contact" ? UUID.test(b.ref) : GROUP_ID.test(b.ref))) return json({ error: "invalid" }, 400);
        const client = ctx.client as Db;
        const settings = await deps.settings(client, laneId);
        if (!sendOn(settings)) return json({ error: "not_on" }, 409);
        const connection = await pickConnection(client, laneId, userId, b.connection);
        if (connection instanceof Response) return connection;
        // the contact must be in the bridge's live list for THIS connection: a reference typed by hand names nothing
        let read: SignalPeersRead;
        try {
          read = await deps.peers(laneId as LaneId, connection, userId);
        } catch (e) {
          console.error("[api/signal-peers] bridge read failed:", e instanceof Error ? e.name : typeof e);
          return json({ error: "bridge_unavailable" }, 503);
        }
        const hit = peerList(read).find((p) => p.kind === b.kind && p.ref === b.ref);
        if (!hit) return json({ error: "not_found" }, 404);
        const { data, error } = await rpcOf(client)("signal_conversation_ensure", { p_lane: laneId, p_connection: connection, p_kind: hit.kind === "group" ? "group" : "direct", p_peer: hit.ref, p_title: hit.name === "" ? null : hit.name });
        if (error) {
          switch (error.code) {
            case "P0002":
              return json({ error: "not_found" }, 404);
            case "23503":
              return json({ error: "not_connected" }, 409);
            case "55000":
              return json({ error: "not_kept" }, 409);
            case "54000":
              return json({ error: "too_many" }, 409);
            case "22023":
              return json({ error: "invalid" }, 400);
            default:
              return json({ error: "unavailable" }, 503);
          }
        }
        if (typeof data !== "string" || !UUID.test(data)) return json({ error: "unavailable" }, 503);
        return json({ ok: true, conversationId: data }, 200);
      } catch (e) {
        return fail(e);
      }
    },
  };
}
