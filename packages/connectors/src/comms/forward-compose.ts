// The text of a forward (T-352, docs/specs/interface-round-2.md §3.4.2), shared by the Gmail and the Microsoft writer so the two cannot drift.
//
// The portal stores only the person's own words and the id of the original (`forwardOf.messageId`). The writer reads the original LIVE at execute time and
// composes the mail in memory with `composeForward`. Nothing in this file stores, logs or throws the original's text (rule 6): its two errors are fixed texts.
//
// The composed text, line for line (plain text; a header value is one line):
//
//   {the person's text}
//   (blank line)
//   ---------- Forwarded message ----------
//   From: {sender}
//   Date: {Eastern time}
//   Subject: {original subject}
//   To: {recipients}
//   Cc: {recipients}                  (only when the original had Cc)
//   (blank line)
//   {the original's text}
import { ConnectorError } from "../contract/errors";
import { IGNORABLE } from "./text";

/** The most characters of the original that a forward carries; a longer original is refused (`forward_too_long`). */
export const FORWARD_MAX_CHARS = 100_000;
/** Definite failure texts (nothing was sent). The approvals executor maps them to `forward_source_gone` / `forward_too_long` by these exact strings. */
export const FORWARD_SOURCE_GONE_MESSAGE = "The mail you forwarded is no longer in the mailbox, so nothing was sent.";
export const FORWARD_TOO_LONG_MESSAGE = "This mail is too long to forward from the portal. Forward it in Gmail or Outlook.";
/** The original could not be read for a reason other than "gone" (a timeout, a provider error). Nothing was created or sent, so this is a definite failure (kind `rate_limited`: the person may simply try again). */
export const FORWARD_READ_FAILED_MESSAGE = "The mail you forwarded could not be read right now, so nothing was sent. Try again in a moment.";
/** The original is a draft (its text can still change after the person read it) or its draft state is unknown: never forwarded. Definite, nothing was sent. */
export const FORWARD_NOT_FORWARDABLE_MESSAGE = "This mail cannot be forwarded from the portal.";
export const FORWARD_SEPARATOR = "---------- Forwarded message ----------";

export const forwardSourceGone = (): ConnectorError => new ConnectorError({ kind: "not_found", message: FORWARD_SOURCE_GONE_MESSAGE });
export const forwardReadFailed = (): ConnectorError => new ConnectorError({ kind: "rate_limited", message: FORWARD_READ_FAILED_MESSAGE });
export const forwardNotForwardable = (): ConnectorError => new ConnectorError({ kind: "invalid_input", message: FORWARD_NOT_FORWARDABLE_MESSAGE });
export const forwardTooLong = (): ConnectorError => new ConnectorError({ kind: "invalid_input", message: FORWARD_TOO_LONG_MESSAGE });

/** What a writer read of the original. In memory only: it is never stored, logged, audited, returned or put in an error. */
export type ForwardOriginal = {
  /** Already rendered as `Name <address>` or `address`; null when the original has no readable sender. */
  from: string | null;
  /** The original's time as an ISO instant; null when the provider gave none that can be read. */
  date: string | null;
  subject: string | null;
  to: readonly string[];
  cc: readonly string[];
  text: string;
};

/** `Name <address>`, or the bare address when there is no distinct name. */
export function formatAddress(name: string | null | undefined, address: string): string {
  // A display name can never look like an address: `<`, `>` and `"` are removed from it ("Boss <boss@alpha.example.test>" for attacker@evil.example.test must not read as boss's address).
  const clean = (name ?? "").replace(/[<>"]/g, "").replace(/\s+/g, " ").trim();
  // A name that holds an "@" is dropped whole: it would read as a second address next to the real one.
  return clean === "" || clean.includes("@") || clean.toLowerCase() === address.toLowerCase() ? address : `${clean} <${address}>`;
}

// Line breaks and tabs become spaces FIRST, then the characters that could disguise text (controls, bidi, the left-to-right and right-to-left marks) are removed:
// the same set as the portal's `displayText` plus the line-ending characters it keeps, so a header value is always ONE line.
const LINE_BREAKS = /[\u0009\u000a\u000b\u000c\u000d\u0085\u2028\u2029]/g;
const SPOOF = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const MAX_HEADER_VALUE = 2000;
/** One line of text from an untrusted header value: no line break, no control or bidi character, collapsed spaces, bounded. */
export const oneLine = (v: string): string => v.replace(LINE_BREAKS, " ").replace(SPOOF, "").replace(IGNORABLE, "").replace(/ {2,}/g, " ").trim().slice(0, MAX_HEADER_VALUE);

const TZ = "America/New_York";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
/**
 * "Tue, 1 Dec 2026 15:04 EST": Eastern time (EST or EDT), 24-hour clock, built from parts so the result does not depend on the runtime's locale data
 * (newer ICU puts a narrow no-break space before "PM"). "unknown" when the instant cannot be read.
 */
export function easternDate(iso: string | null): string {
  const ms = iso === null ? Number.NaN : Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23", timeZoneName: "short" }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const y = Number(get("year"));
  const m = Number(get("month"));
  const d = Number(get("day"));
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? "";
  const hh = get("hour").padStart(2, "0");
  const mm = get("minute").padStart(2, "0");
  return `${weekday}, ${String(d)} ${MONTHS[m - 1] ?? ""} ${String(y)} ${hh === "24" ? "00" : hh}:${mm} ${get("timeZoneName")}`;
}

/** The full text of the forward. Pure. The original's text is appended as it was read (line endings as "\n"); every header value goes through `oneLine`. */
export function composeForward(bodyText: string, original: ForwardOriginal): string {
  const list = (l: readonly string[]) => l.map(oneLine).filter((x) => x !== "").join(", ");
  const cc = list(original.cc);
  // No trailing space on a line whose value is empty ("To:"); a missing sender reads "From: unknown".
  const line = (label: string, value: string) => (value === "" ? `${label}:` : `${label}: ${value}`);
  const header = [
    FORWARD_SEPARATOR,
    line("From", oneLine(original.from ?? "") || "unknown"),
    line("Date", easternDate(original.date)),
    line("Subject", oneLine(original.subject ?? "")),
    line("To", list(original.to)),
    ...(cc === "" ? [] : [line("Cc", cc)]),
  ];
  return `${bodyText.replace(/\r\n?/g, "\n")}\n\n${header.join("\n")}\n\n${original.text.replace(/\r\n?/g, "\n")}`;
}

/** The three target key sets an email action may have: `{mailbox}`, `{mailbox, thread_id}` (a reply), `{mailbox, forward_of}` (a forward). Anything else is refused. */
export function emailTargetKeysOk(target: unknown): target is Record<string, unknown> {
  if (typeof target !== "object" || target === null || Array.isArray(target)) return false;
  const keys = Object.keys(target).sort().join(",");
  return keys === "mailbox" || keys === "mailbox,thread_id" || keys === "forward_of,mailbox";
}
