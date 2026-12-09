// The text of a Signal message as the browser prepares it, and every fixed sentence of the composer (T-398; docs/specs/signal.md 10.3, 10.5). Plain functions and constants, no directive and no server import, so the
// client composer and the server pages can both read it. It imports nothing: `@nichols/signal-wire` (behind `@nichols/connectors/signal-write-pure`) holds node:crypto and must not reach the browser, so the
// normalisation below is a COPY of `normalizeSignalText` / `signalTextProblem` there, and lib/signal-send-text.test.ts pins the two against each other over a corpus (the browser can never disagree with the server).
// Nothing here holds a name, a number, an address or a sentence taken from an answer: the composer picks a sentence by a fixed code (rule 9).

/** The longest text: 2,000 characters (spec 10.1); the server also bounds the UTF-16 length. */
export const SIGNAL_SEND_MAX = 2000;

/** CRLF and a lone CR become LF, Unicode NFC, ends trimmed of space, tab and newline (exactly `normalizeSignalText`). */
export function normalizeSignalSendText(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").normalize("NFC").replace(/^[ \t\n]+|[ \t\n]+$/g, "");
}

export type SignalSendTextProblem = "empty" | "too_long" | "invalid_characters";
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** Why a NORMALISED text cannot be sent, or null (exactly `signalTextProblem`). */
export function signalSendTextProblemOf(text: string): SignalSendTextProblem | null {
  if (typeof text !== "string" || text.length === 0) return "empty";
  if (LONE_SURROGATE.test(text)) return "invalid_characters";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c < 0x20 && c !== 0x0a && c !== 0x09) || (c >= 0x7f && c <= 0x9f)) return "invalid_characters";
  }
  if (text.length > SIGNAL_SEND_MAX || [...text].length > SIGNAL_SEND_MAX) return "too_long";
  return null;
}
/** Why the (raw) text cannot be sent, after normalising as the server does; null when it can. */
export const signalSendProblem = (raw: string): SignalSendTextProblem | null => signalSendTextProblemOf(normalizeSignalSendText(raw));
/** Characters (code points) of the canonical text, for the counter. */
export const signalSendCount = (raw: string): number => [...normalizeSignalSendText(raw)].length;

/** SHA-256 of the canonical text, lower-case hex. Null when this browser cannot hash (no Web Crypto): the send is then not attempted. */
export async function signalSendHash(canonical: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/** A random lower-case version-4 UUID, or null when this browser has no secure random source. Made in an event handler, never while rendering. */
export function newSignalRequestId(): string | null {
  try {
    const c = globalThis.crypto;
    if (typeof c?.randomUUID === "function") return c.randomUUID().toLowerCase();
    if (typeof c?.getRandomValues !== "function") return null;
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
    b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the composer's words
export const SIGNAL_COMPOSER_TEXT = {
  label: "Message",
  placeholder: "Write a message",
  send: "Send",
  /** Spec 10.5: the one line under the box. */
  line: "Send posts this exact text to Signal as you (logged).",
  hintDesktop: "Ctrl+Enter or Cmd+Enter sends. Enter starts a new line.",
  sending: "Sending…",
  sent: "Sent",
  partial: "Sent to some members only. Check Signal on your phone before sending again.",
  notSent: "Not sent",
  unknown: "Outcome unknown",
  /** After an unknown outcome the text is NOT offered for a resend: the person checks Signal on their phone first. */
  unknownHelp: "Check Signal on your phone before sending again. The message was not put back in the box.",
  countOver: "Too long for Signal",
  unlock: "Unlock sending with your authenticator code",
  unlockButton: "Unlock sending",
  noCrypto: "This browser cannot prepare the message safely, so nothing was sent.",
  network: "The portal could not reach the server. Check Signal on your phone before sending again.",
  signIn: "Your session ended. Sign in again, then send. Nothing was sent.",
  tooSoon: "Please wait a moment before sending again. Nothing was sent.",
  cannotKeepText: "Your text could not be kept for the authenticator step, so you were not sent away. Copy it, then reload and enter your authenticator code.",
} as const;

/** The unknown outcome's sentence by reason (spec 10.4). */
export const SIGNAL_UNKNOWN_TEXT: Readonly<Record<string, string>> = {
  outcome_unknown: "Outcome unknown: check Signal on your phone before sending again.",
  in_progress: "Still being sent. Check Signal on your phone before sending again.",
  sent_unverified: "Sent, but not confirmed yet. Check Signal on your phone before sending again.",
  unavailable: "Outcome unknown: check Signal on your phone before sending again.",
};

/** One line in place of the composer for each gate that is off (spec 10.5). `none` draws nothing. */
export const SIGNAL_OFF_TEXT = {
  not_on: "Sending is not switched on for Signal in this company.",
  not_kept: "Sending is off because this company does not keep the text of Signal messages.",
  unreachable: "The Signal bridge cannot be reached, so sending is off.",
  too_old: "The Signal bridge needs an update, so sending is off.",
  attention: "The Signal bridge needs attention, so sending is off.",
  unlinked: "Signal was unlinked from your phone, so sending is off. Link it again in Settings.",
  unavailable: "Whether sending is on could not be checked just now. Reload the page in a minute.",
  step_up: "Unlock sending with your authenticator code",
} as const;
export type SignalOffReason = keyof typeof SIGNAL_OFF_TEXT;

/** What the person is told for a refusal (nothing was sent), by the gate's code. The server's words are never shown. */
export const SIGNAL_GATE_TEXT: Readonly<Record<string, string>> = {
  not_owner: "This Signal connection is not yours, so nothing was sent.",
  shape: "That conversation is not available, so nothing was sent.",
  conversation: "That conversation is not available, so nothing was sent.",
  not_live: "Sending is not switched on for Signal in this company, so nothing was sent.",
  policy: "Sending is not switched on for Signal in this company, so nothing was sent.",
  drafts: "Sending is off because this company does not keep the text of Signal messages, so nothing was sent.",
  messenger_text: "Sending is off because this company does not keep the text of Signal messages, so nothing was sent.",
  not_connected: "This Signal connection needs to be linked again, so nothing was sent. Link it again in Settings.",
  request_reused: "That attempt could not be used, so nothing was sent. Press Send again.",
  too_many_pending: "You have too many Signal messages waiting. Try again in a minute. Nothing was sent.",
  hash_mismatch: "The text changed while it was being sent, so nothing was sent. Press Send again.",
  expired: "This message expired before it was sent, so nothing was sent. Press Send again.",
  not_found: "That conversation is not available, so nothing was sent.",
  bridge_unreachable: "The Signal bridge cannot be reached, so nothing was sent. Try again in a minute.",
  bridge_too_old: "The Signal bridge needs an update, so nothing was sent.",
  text_empty: "Write a message first. Nothing was sent.",
  text_too_long: "This message is too long for Signal, so nothing was sent.",
  text_invalid: "This message has characters Signal cannot take, so nothing was sent.",
  request_closed: "That attempt was closed without sending. Press Send again.",
  refused: "Not sent. Try again in a minute.",
  unavailable: "Not sent. Try again in a minute.",
};
/** The gates the module can refuse at (the server list is `SIGNAL_SEND_GATES`; a test pins that this table has exactly those plus the step-up, which is handled apart). */
export const SIGNAL_GATE_CODES: readonly string[] = Object.keys(SIGNAL_GATE_TEXT);

/** The route's own refusals (nothing was proposed), by the code of its JSON body. */
export const SIGNAL_ROUTE_ERROR_TEXT: Readonly<Record<string, string>> = {
  invalid: "This message could not be sent as written, so nothing was sent.",
  text_mismatch: "The text changed while it was being sent, so nothing was sent. Press Send again.",
  forbidden: "The portal refused this request, so nothing was sent. Reload the page.",
  not_found: "That conversation is not available, so nothing was sent.",
  unavailable: "Not sent. Try again in a minute.",
};

/** What the route's answer means. */
export type SignalSendAnswer =
  | { kind: "sent" }
  | { kind: "partial"; reason: string }
  | { kind: "not_sent"; reason: string }
  | { kind: "refused"; gate: string; reason: string }
  | { kind: "route_refused"; code: string; reason: string }
  | { kind: "stepup" }
  | { kind: "signin" }
  | { kind: "too_soon" }
  | { kind: "unknown"; reason: string };

const FIXED_MAX = 300;
const fixed = (v: unknown, fallback: string): string => (typeof v === "string" && v.length > 0 && v.length <= FIXED_MAX ? v : fallback);

/** The one place an answer is read. Only the route's own JSON with a known shape is a refusal ("not sent"); anything else is an UNKNOWN outcome: the message may have gone and is never offered for a resend. */
export function classifySignalAnswer(status: number, body: unknown): SignalSendAnswer {
  const b = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  const unknown = (reason = "outcome_unknown"): SignalSendAnswer => ({ kind: "unknown", reason: SIGNAL_UNKNOWN_TEXT[reason] ?? SIGNAL_UNKNOWN_TEXT.outcome_unknown ?? "" });
  if (b === null) return unknown(); // not JSON: a platform error page
  if (status === 200 && b.ok === true && typeof b.state === "string") {
    switch (b.state) {
      case "sent":
        return { kind: "sent" };
      case "partial":
        return { kind: "partial", reason: SIGNAL_COMPOSER_TEXT.partial };
      case "not_sent":
        return { kind: "not_sent", reason: fixed(b.message, SIGNAL_GATE_TEXT.refused ?? "") };
      case "refused": {
        const gate = typeof b.gate === "string" ? b.gate : "";
        if (gate === "step_up_required") return { kind: "stepup" };
        return { kind: "refused", gate, reason: SIGNAL_GATE_TEXT[gate] ?? SIGNAL_GATE_TEXT.refused ?? "" };
      }
      case "unknown":
        return unknown(typeof b.reason === "string" ? b.reason : "outcome_unknown");
      default:
        return unknown();
    }
  }
  const code = typeof b.error === "string" ? b.error : "";
  if (status === 403 && code === "step_up_required") return { kind: "stepup" };
  if (status === 401 || (status === 403 && code === "mfa_required")) return { kind: "signin" };
  if (status === 429) return { kind: "too_soon" };
  // `unavailable` is the route's own 503 BEFORE anything was proposed; every other 5xx may be after
  if (code !== "" && Object.hasOwn(SIGNAL_ROUTE_ERROR_TEXT, code) && (status < 500 || (status === 503 && code === "unavailable"))) {
    return { kind: "route_refused", code, reason: SIGNAL_ROUTE_ERROR_TEXT[code] ?? "" };
  }
  return unknown();
}

// ---------------------------------------------------------------- New message
export const SIGNAL_NEW_TEXT = {
  button: "New message",
  title: "New message",
  search: "Search contacts and groups",
  searchLabel: "Search contacts and groups",
  loading: "Loading contacts…",
  empty: "No contact or group matches.",
  none: "No contacts or groups were found.",
  failed: "Contacts could not be loaded just now. Try again in a minute.",
  starting: "Opening…",
  startFailed: "That conversation could not be opened. Nothing was sent.",
  unknownContact: "Unknown contact",
  unknownGroup: "Unknown group",
  contact: "Contact",
  group: "Group",
  close: "Close",
  capped: "Only the first contacts are shown. Search to narrow the list.",
} as const;
