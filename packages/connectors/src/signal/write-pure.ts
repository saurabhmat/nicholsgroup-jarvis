// `@nichols/connectors/signal-write-pure` (T-397): the PURE parts of Signal sending, safe for any importer: the exact target and payload of the one action type, the text rules (spec 10.1), the fixed failure
// codes with one sentence each (spec 10.4), and the result classification of a send. No network, no secret, no server-only import: this file cannot send anything.
import { LIMITS } from "@nichols/signal-wire";
import { z } from "zod";

export const SIGNAL_ACTION_TYPE = "signal.message.send" as const;
export const SIGNAL_ACTION_TYPES = [SIGNAL_ACTION_TYPE] as const;
export type SignalActionType = (typeof SIGNAL_ACTION_TYPES)[number];
export const isSignalActionType = (t: unknown): t is SignalActionType => t === SIGNAL_ACTION_TYPE;
/** The lane policy class the company must list in `write_actions_allowed` (a separate go-live file, never set by code). */
export const SIGNAL_POLICY_CLASS = "signal_send" as const;
export const SIGNAL_PAYLOAD_VERSION = 1;
export const SIGNAL_TEXT_MAX = LIMITS.sendTextMax;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = z.string().regex(UUID, "uuid");

/**
 * The text exactly as it is proposed, hashed and sent: line breaks are LF (CRLF and a lone CR become LF; the database refuses a carriage return), Unicode NFC, and the ends trimmed of space, tab and newline.
 * The browser must normalise the same way before it hashes (the route compares the two hashes).
 */
export function normalizeSignalText(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").normalize("NFC").replace(/^[ \t\n]+|[ \t\n]+$/g, "");
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
export type SignalTextProblem = "empty" | "too_long" | "invalid_characters";
/**
 * Why a NORMALISED text cannot be sent, or null. 1 to 2,000 characters (the database counts code points; the wire schema counts UTF-16 units, so a text must satisfy both), no control character except
 * newline and tab, no lone surrogate.
 */
export function signalTextProblem(text: string): SignalTextProblem | null {
  if (typeof text !== "string" || text.length === 0) return "empty";
  if (LONE_SURROGATE.test(text)) return "invalid_characters";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c < 0x20 && c !== 0x0a && c !== 0x09) || (c >= 0x7f && c <= 0x9f)) return "invalid_characters";
  }
  if (text.length > SIGNAL_TEXT_MAX || [...text].length > SIGNAL_TEXT_MAX) return "too_long";
  return null;
}

export const signalTargetSchema = z.strictObject({ client_request_id: uuid, conversation_id: uuid });
export const signalPayloadSchema = z.strictObject({ text: z.string().min(1).max(SIGNAL_TEXT_MAX) });
export type SignalSend = { clientRequestId: string; conversationId: string; text: string };

/** The exact stored shape of a send (spec 10.1): the target holds the conversation id and the client request id, the payload only the text. No recipient, number, name, attachment, mention, quote or edit key can exist. */
export function signalProposalContent(s: SignalSend): { target: { client_request_id: string; conversation_id: string }; payload: { text: string } } {
  return { target: { client_request_id: s.clientRequestId, conversation_id: s.conversationId }, payload: { text: s.text } };
}

/** The send an approved action describes, or null when its type, target or payload is anything else (extra keys included). */
export function parseSignalSend(type: unknown, target: unknown, payload: unknown): SignalSend | null {
  if (!isSignalActionType(type)) return null;
  const t = signalTargetSchema.safeParse(target);
  const p = signalPayloadSchema.safeParse(payload);
  if (!t.success || !p.success) return null;
  if (signalTextProblem(p.data.text) !== null || normalizeSignalText(p.data.text) !== p.data.text) return null;
  return { clientRequestId: t.data.client_request_id, conversationId: t.data.conversation_id, text: p.data.text };
}

/**
 * The failure codes of a Signal send (`act.proposed_actions.failure_code`) and the one fixed sentence of each (spec 10.4). Fixed text only: nothing here holds a name, a number, a message or the relay's words.
 * T-398 shows the sentence of the code it is given; `<title>` is not used (no conversation name is put into a sentence by the module).
 */
export const SIGNAL_SEND_FAILURES = Object.freeze({
  recipient_failed: "Signal did not deliver it. Check Signal on your phone.",
  not_delivered: "Not sent. Try again in a minute.",
  rate_limited: "Not sent. Try again in a minute.",
  partial: "Sent to some members only. Check Signal on your phone before sending again.",
  unlinked: "This Signal account is no longer linked to the portal, so nothing was sent. Link it again in Settings.",
  bad_recipient: "Signal does not accept this recipient, so nothing was sent.",
  too_long: "This message is too long for Signal, so nothing was sent.",
  bridge_unavailable: "The Signal bridge could not send it, so nothing was sent. Try again in a minute.",
  bridge_refused: "The Signal bridge refused the request, so nothing was sent. Ask your administrator to check the bridge in Settings.",
  connection_unavailable: "Signal is not available for this company right now, so nothing was sent.",
  connection_unhealthy: "This Signal connection needs to be linked again, so nothing was sent. Link it again in Settings.",
  execution_refused: "This message could not be sent, so nothing was sent.",
  payload_changed: "The message changed after it was approved, so nothing was sent.",
  expired: "This message expired before it was sent, so nothing was sent. Try again.",
  not_sent: "Not sent. It is safe to send it again.",
  outcome_unknown: "Outcome unknown: check Signal on your phone before sending again.",
  /** The disconnect purge of an executing send (every layer treats the `reconcile_` prefix as an unknown outcome). */
  reconcile_connection_disconnected: "The Signal connection was removed while this was being sent; it may have reached Signal. Check Signal on your phone before sending again.",
  connection_disconnected: "The Signal connection was removed before this was sent, so nothing was sent.",
} as const);
export type SignalSendFailureCode = keyof typeof SIGNAL_SEND_FAILURES;
export const isSignalFailureCode = (code: unknown): code is SignalSendFailureCode => typeof code === "string" && Object.hasOwn(SIGNAL_SEND_FAILURES, code);
/** The sentence of a failure code, or null for a code that is not one of them (a swept action's other `reconcile_*` codes are an unknown outcome: use `outcome_unknown`). */
export const signalFailureSentence = (code: string): string | null => (isSignalFailureCode(code) ? SIGNAL_SEND_FAILURES[code] : null);
/** Codes whose meaning is "it may or may not have reached Signal". */
export const isSignalUnknownCode = (code: string): boolean => code === "outcome_unknown" || code.startsWith("reconcile_");
/** Codes that say "it was recorded as sent": the text reached the conversation (partial). */
export const SIGNAL_REACHED_CODES: ReadonlySet<string> = new Set(["partial"]);

/** One per-recipient result type of the relay (spec 6.1), as the wire package spells it. */
export type SignalResultType = "SUCCESS" | "NETWORK_FAILURE" | "UNREGISTERED_FAILURE" | "IDENTITY_FAILURE" | "RATE_LIMIT_FAILURE" | "INVALID_PRE_KEY_FAILURE";
/** What the per-recipient results of an answer mean (spec 10.4). `undecided`: no result at all, which cannot be read as either. */
export type SignalDelivery = { kind: "sent" } | { kind: "partial" } | { kind: "not_delivered"; code: "recipient_failed" | "not_delivered" | "rate_limited" } | { kind: "undecided" };
export function classifyDelivery(results: readonly { readonly type: SignalResultType }[]): SignalDelivery {
  if (results.length === 0) return { kind: "undecided" };
  const ok = results.filter((r) => r.type === "SUCCESS").length;
  if (ok === results.length) return { kind: "sent" };
  if (ok > 0) return { kind: "partial" }; // the text reached some recipients: recorded as sent, ends failed / partial
  if (results.some((r) => r.type === "UNREGISTERED_FAILURE" || r.type === "IDENTITY_FAILURE" || r.type === "INVALID_PRE_KEY_FAILURE")) return { kind: "not_delivered", code: "recipient_failed" };
  if (results.some((r) => r.type === "RATE_LIMIT_FAILURE")) return { kind: "not_delivered", code: "rate_limited" };
  return { kind: "not_delivered", code: "not_delivered" };
}
