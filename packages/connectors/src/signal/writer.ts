// The approvals-only Signal writer (T-397; docs/specs/signal.md 10.1, 10.4, 6.4): the ONE file that can call the bridge's `/v1/send`, and its read-only twin for recovery (`/v1/sent/lookup`). Rule 5:
// proposal -> the person's own press on Send approves the exact text -> execute once -> verify -> audit. It is built only in ./writer-entry.ts and exported only through the connectors write subpath;
// nothing here is reachable from a route, page, job or tool. The read client (client.ts) has no send method and a test pins that.
//
// Before ANY request, in this order (`prepareSignalWrite`): lane and connection brand, provider, the action's lane, connection and type, the approver and action ids, the payload hash (constant time),
// the target and payload schemas (`./write-pure.ts`), then the Signal guard (authoritative row, status, `signal.enabled`, the `send` feature on the company AND the connection, the connection's owner IS
// the approver: no secret is read for a call that was not checked). `executeWrite` adds the approvals database's open execution claim and the conversation's recipient (read by the database, never put in
// the action), and builds the request with the wire package's strict schema (one recipient, text only: no attachment, mention, quote, edit or second recipient can be expressed).
//
// ONE request per action, carrying the ACTION ID as the relay's `action_id` (the relay keeps a send record per id and never sends twice). No retry: a transport retry is not made, and nothing here resends
// after an unknown outcome. The answer is read as spec 10.4 says:
//   sent, every result SUCCESS            -> `sent`
//   already_sent                          -> the same, flagged `alreadyApplied` (the relay answered from its record)
//   some results SUCCESS, some failures   -> `partial` (the text reached the conversation: recorded as sent, the action ends failed)
//   no SUCCESS                            -> `not_sent` with `recipient_failed` / `rate_limited` / `not_delivered`
//   refused (relay gate)                  -> `not_sent` with the relay's code (rate_limited, unlinked, bad_recipient, too_long) or `bridge_unavailable`
//   the relay answered 4xx (wrong company, signature, stale clock, unknown connection) -> `not_sent` / `bridge_refused` (it refused before doing anything); 429 -> `rate_limited`
//   timeout, network error, 5xx, 409 busy, an answer that is not the contract, no results at all -> `unknown`: nothing is sent again; the reconciler asks `/v1/sent/lookup` and never sends.
// After the request has left, this file never throws: every outcome is a value, so the executor cannot mistake an uncertain send for a refusal.
//
// Rule 6 and 9: the text, the recipient and the relay's words are never logged, put in an error or returned (the result holds a code and a timestamp only).
import { timingSafeEqual } from "node:crypto";
import type { LaneId } from "@nichols/core";
import { sendAnswerSchema, sendRequestSchema, sentLookupAnswerSchema, sentLookupRequestSchema } from "@nichols/signal-wire";
import { ConnectorError, isConnectorError } from "../contract/errors";
import { assertLaneBound, type LaneBoundConnection } from "../contract/lane-bound";
import { computePayloadSha256, type ApprovedActionShape } from "../contract/writer";
import { connectorLog, type ConnectorLogger } from "../log/index";
import type { ActionClaimReader } from "../vault/write-policy";
import type { SignalActionsStore } from "./actions-store";
import { SIGNAL_PROVIDER } from "./constants";
import { assertSignalConnection, type GuardedSignalConnection, type SignalGuard } from "./guard";
import type { SignalCall } from "./signed-call";
import { SIGNAL_ACTION_TYPES, classifyDelivery, parseSignalSend, type SignalResultType, type SignalSend, type SignalSendFailureCode } from "./write-pure";

/** The only endpoints that write or look up a send. Named here and nowhere else (write-boundary.test.ts pins it). */
const WRITE_PATHS = { send: "/v1/send", lookup: "/v1/sent/lookup" } as const;

/** The approver is carried explicitly, as for email, Teams and Monday. */
export type SignalApprovedAction = ApprovedActionShape & { readonly approved_by: string };

/** What a send came to. Codes and a timestamp only. */
export type SignalSendResult =
  /** every recipient answered SUCCESS. `timestamp` is the relay's millisecond timestamp (a decimal string). */
  | { kind: "sent"; timestamp: string; alreadyApplied: boolean }
  /** some recipients got it, some did not (a group): the text is in the conversation. */
  | { kind: "partial"; timestamp: string; alreadyApplied: boolean }
  /** nothing was sent, definitely: a fixed failure code. */
  | { kind: "not_sent"; code: SignalSendFailureCode }
  /** may or may not have reached Signal: never resend; the reconciler looks it up. */
  | { kind: "unknown" };

/** What the relay's send record says about an action (the reconciler's one read). `none`: the relay holds no record, so nothing was ever sent for this id. */
export type SignalLookupResult = Exclude<SignalSendResult, { kind: "unknown" }> | { kind: "none" } | { kind: "unknown" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refused = (message: string) => new ConnectorError({ kind: "invalid_input", message });

function assertPayloadHash(action: SignalApprovedAction): void {
  let expected: string;
  try {
    expected = computePayloadSha256(action);
  } catch {
    throw refused("The approved action cannot be verified");
  }
  const given = action.payload_sha256;
  if (typeof given !== "string" || !/^[0-9a-f]{64}$/.test(given) || !timingSafeEqual(Buffer.from(given, "utf8"), Buffer.from(expected, "utf8"))) {
    throw refused("The approved action does not match its approval");
  }
}

export type PreparedSignalWrite = {
  /** What the guard approved for this call (authoritative row, the company's current settings). */
  g: GuardedSignalConnection;
  send: SignalSend;
  approvedBy: string;
};

/** Everything that is checked before a request may leave. Reads no secret. Throws a ConnectorError (nothing was sent). */
export async function prepareSignalWrite(deps: Pick<SignalReadbackDeps, "guard">, laneId: LaneId, conn: LaneBoundConnection<typeof SIGNAL_PROVIDER>, action: SignalApprovedAction): Promise<PreparedSignalWrite> {
  assertLaneBound(laneId, conn);
  assertSignalConnection(conn);
  if (typeof action !== "object" || action === null) throw refused("The approved action is not valid");
  if (action.lane_id !== laneId || action.connection_id !== conn.id) throw new ConnectorError({ kind: "lane_mismatch", message: "The approved action is for another lane or connection" });
  if (!(SIGNAL_ACTION_TYPES as readonly string[]).includes(action.action_type)) throw new ConnectorError({ kind: "unsupported_op", message: "Unsupported Signal action" });
  if (typeof action.approved_by !== "string" || !UUID.test(action.approved_by)) throw refused("The approving user is required");
  if (typeof action.id !== "string" || !UUID.test(action.id)) throw refused("The action id is not valid");
  assertPayloadHash(action);
  const send = parseSignalSend(action.action_type, action.target, action.payload);
  if (send === null) throw refused("The approved message is not valid");
  const approvedBy = action.approved_by.toLowerCase();
  // the connection's owner must be the approver (the guard answers `not_found` for anyone else) and `send` must be on for the company and the connection
  const g = await deps.guard(laneId, conn, { feature: "send", actorUserId: approvedBy });
  if (g.conn.id !== conn.id) throw new ConnectorError({ kind: "lane_mismatch", message: "Connection row does not match" });
  return { g, send, approvedBy };
}

/**
 * What an error raised AFTER the request was handed to the transport means. An HTTP status means the relay answered, so what it did is known: 429 and the other 4xx are refusals made before anything was done
 * (the relay checks the signature, the company and the request before it touches Signal); 409 (`busy`: the same action id is in flight, or its first attempt ended unknown) and 5xx are not. No status (a
 * timeout, a dropped connection, an answer that is not the contract) is unknown. A ConnectorError raised before any request (no secrets stored) is a definite refusal.
 */
function sendErrorResult(e: unknown): SignalSendResult {
  if (isConnectorError(e)) {
    const status = e.info.http_status;
    if (typeof status === "number") {
      if (status === 429) return { kind: "not_sent", code: "rate_limited" };
      if (status === 409) return { kind: "unknown" };
      if (status >= 400 && status < 500) return { kind: "not_sent", code: "bridge_refused" };
      return { kind: "unknown" };
    }
    if (e.info.kind === "connection_unavailable") return { kind: "not_sent", code: "connection_unavailable" };
    if (e.info.kind === "reconnect_required") return { kind: "not_sent", code: "connection_unhealthy" };
  }
  return { kind: "unknown" };
}

/** The meaning of the results of an answer that carries a timestamp. */
function deliveryResult(a: { timestamp: number; results: readonly { type: SignalResultType }[] }, alreadyApplied: boolean): SignalSendResult {
  const d = classifyDelivery(a.results);
  if (d.kind === "undecided") return { kind: "unknown" };
  if (d.kind === "not_delivered") return { kind: "not_sent", code: d.code };
  return { kind: d.kind, timestamp: String(a.timestamp), alreadyApplied };
}

export type SignalReadbackDeps = {
  /** The Signal guard (authoritative row, status, `signal.enabled`, features, owner): reads no secret. */
  guard: SignalGuard;
  /** The signed request to the company's bridge. */
  call: SignalCall;
  logger?: ConnectorLogger;
};
export type SignalWriterDeps = SignalReadbackDeps & {
  /** The approvals database's check that this action is executing with an open claim. */
  claims: Pick<ActionClaimReader, "claimOpen">;
  /** The recipient of an approved or executing send, read by the database from the conversation the action names. */
  recipients: Pick<SignalActionsStore, "recipient">;
};

export interface SignalWriter {
  readonly provider: typeof SIGNAL_PROVIDER;
  readonly actionTypes: readonly string[];
  /**
   * Sends the approved message ONCE. Throws a ConnectorError only for a refusal made before any request left (nothing was sent); once the request has left it returns a value, never an error.
   */
  executeWrite(laneId: LaneId, conn: LaneBoundConnection<typeof SIGNAL_PROVIDER>, action: SignalApprovedAction): Promise<SignalSendResult>;
}

/** The read-only half (recovery): asks the relay what it recorded for the action id. No send, no write client. */
export interface SignalReadback {
  lookup(laneId: LaneId, conn: LaneBoundConnection<typeof SIGNAL_PROVIDER>, action: SignalApprovedAction): Promise<SignalLookupResult>;
}

export function createSignalReadback(deps: SignalReadbackDeps): SignalReadback {
  return Object.freeze({
    async lookup(laneId, conn, action) {
      const { g } = await prepareSignalWrite(deps, laneId, conn, action);
      const body = sentLookupRequestSchema.parse({ connection_id: g.conn.id, action_id: action.id.toLowerCase() });
      // errors are the caller's to read: "the relay cannot be reached" is left for the next sweep, never a send
      const a = await deps.call({ laneId, bridge: g.bridge, connectionId: g.conn.id }, "POST", WRITE_PATHS.lookup, body, sentLookupAnswerSchema);
      if (a.state === "not_sent") return { kind: "none" };
      if (a.state === "unknown") return { kind: "unknown" };
      return deliveryResult(a, true);
    },
  } satisfies SignalReadback);
}

export function createSignalWriter(deps: SignalWriterDeps): SignalWriter {
  const log = deps.logger ?? connectorLog;
  return Object.freeze({
    provider: SIGNAL_PROVIDER,
    actionTypes: SIGNAL_ACTION_TYPES,
    async executeWrite(laneId, conn, action) {
      const { g, send, approvedBy } = await prepareSignalWrite(deps, laneId, conn, action);
      // the database must have this action executing with the open claim, this hash and this approver (a second caller finds the claim taken)
      if (!(await deps.claims.claimOpen(laneId, action.id, action.payload_sha256, approvedBy))) throw new ConnectorError({ kind: "forbidden", message: "The approval is not open for execution" });
      const recipient = await deps.recipients.recipient(laneId, action.id);
      if (recipient === null) throw new ConnectorError({ kind: "not_found", message: "The conversation is not available" });
      const request = sendRequestSchema.safeParse({
        connection_id: g.conn.id,
        action_id: action.id.toLowerCase(),
        to: recipient.kind === "direct" ? { kind: "direct", aci: recipient.peerRef } : { kind: "group", group_id: recipient.peerRef },
        text: send.text,
      });
      if (!request.success) throw refused("The message cannot be sent in this form");
      log.info("signal.send.attempt", { laneId, connectionId: g.conn.id });
      // From here the request may leave: nothing below throws.
      try {
        const a = await deps.call({ laneId, bridge: g.bridge, connectionId: g.conn.id }, "POST", WRITE_PATHS.send, request.data, sendAnswerSchema);
        if (a.state === "refused") return { kind: "not_sent", code: a.code === "unavailable" ? "bridge_unavailable" : a.code };
        return deliveryResult(a, a.state === "already_sent");
      } catch (e) {
        return sendErrorResult(e);
      }
    },
  } satisfies SignalWriter);
}
