// Fixed texts of the Reply drawer (T-234 part 3). Client-safe (no server imports): the server refuses with these codes and
// texts, and the drawer shows the same strings. Never row text, provider text or a prompt.
export const REPLY_ERROR_CODES = ["not_replyable", "ai_not_allowed", "ai_not_configured", "ai_failed", "rate_limited", "body_unavailable", "check_sent_first", "already_replied", "draft_exists", "no_reply_sender", "reply_all_not_offered", "changed", "save_draft_pending"] as const;
export type ReplyErrorCode = (typeof REPLY_ERROR_CODES)[number];

export const REPLY_MESSAGES: Record<ReplyErrorCode, string> = {
  not_replyable: "This message cannot be replied to from here. Open it in Jarvis instead.",
  ai_not_allowed: "AI drafting of replies is not enabled for this company. Write the reply yourself.",
  ai_not_configured: "AI drafting is not set up yet. Write the reply yourself.",
  ai_failed: "The AI could not draft a reply right now. Write it yourself or try again in a minute.",
  rate_limited: "A draft was just made for this thread. Wait a moment before asking for another.",
  body_unavailable: "The message could not be read right now, so no draft was made.",
  check_sent_first: "An earlier reply to this conversation may already have gone out. Check your Sent folder first.",
  already_replied: "You already replied to this conversation. Confirm that you want to send another reply.",
  draft_exists: "A draft for this message is already saved. Open it to edit it.",
  no_reply_sender: "This message came from an automated address that does not accept replies.",
  reply_all_not_offered: "Reply all is not offered for this mail. Use Reply and add people yourself.",
  changed: "This reply changed somewhere else. Check it and press Send again.",
  save_draft_pending: "A saved draft for this mail is waiting in Approvals. Open it there.",
};

/** T-350: why Reply all is not offered (3.4.1 rule 6 and the empty case). Client-safe fixed texts: the server sends one of these, the composer shows it. */
export const REPLY_ALL_TOO_MANY = "This mail went to more than 50 people. Use Reply and add people yourself.";
export const REPLY_ALL_NOBODY = "There is nobody else on this mail to reply to. Use Reply and add people yourself.";

/**
 * T-260: shown in place of Reply for a message in a Microsoft mailbox. Replying and sending from one is not built yet (T-262, T-263); the server also refuses
 * it (the message is `not_found` for the reply routes, and the facade answers `unsupported_op`). Fixed text: no provider name taken from data.
 */
export const REPLY_NOT_AVAILABLE_YET = "Reply is not available for this mailbox yet.";

/** Shown instead of Save draft and Send when the lane does not store outbound drafts (D-19). Copy still works. */
export const DRAFTS_OFF_MESSAGE = "This company does not store outbound drafts, so replies cannot be saved or sent from here. Copy still works.";

export const UNKNOWN_MESSAGE = "Sending status unknown: check Sent before retrying.";

export type ReplyOutcome = "sent" | "failed" | "unknown";

/** Execution refused an email that still held a placeholder such as [amount] (T-237): nothing was sent. */
export const PLACEHOLDER_FAILED = "The email was not sent: it still contains a placeholder such as [amount]. Edit the text to replace it, save, then approve.";

/**
 * T-354: the definite refusals of a forward (spec 3.4.2). Nothing was sent. Client-safe copies of the texts in `@nichols/connectors/comms` (a client file cannot import the server module): a test compares them with the module's own exports.
 * "Forward" has no "check Sent" advice: none of these can leave a copy behind.
 */
export const FORWARD_FAILED: Readonly<Record<string, string>> = {
  forward_source_gone: "The mail you forwarded is no longer in the mailbox, so nothing was sent.",
  forward_too_long: "This mail is too long to forward from the portal. Forward it in Gmail or Outlook.",
  forward_not_forwardable: "This mail cannot be forwarded from the portal.",
};
/** The text of a forward's definite refusal for this failure code, or null. */
export const forwardFailureText = (code: string | null | undefined): string | null => (typeof code === "string" && Object.hasOwn(FORWARD_FAILED, code) ? (FORWARD_FAILED[code] ?? null) : null);

/** The two fixed lines of Forward (3.4.5). `{sender}` and `{date}` are filled by the composer from metadata. */
export const FORWARD_ATTACHMENTS_NOTE = "Attachments are not forwarded.";
export const FORWARD_CARD_NOTE = "The original mail is added below this text when it is sent. Attachments are not forwarded.";
export const FORWARD_CHANGED = "This forward changed somewhere else. Check it and press Send again.";
/** T-357: after `changed`, when the reloaded pending version has a Bcc (the address itself is shown by the Bcc line, never in this text). */
export const REPLY_CHANGED_BCC = "This reply changed somewhere else and now has a hidden copy (Bcc). Check it and press Send again.";
export const FORWARD_CHANGED_BCC = "This forward changed somewhere else and now has a hidden copy (Bcc). Check it and press Send again.";
/** T-357: after `changed` when the newer version could not be loaded: Send and Save draft stay off until the drawer or composer is closed and opened again. Not an error code. */
export const CHANGED_RELOAD_FAILED = "This changed somewhere else and could not be loaded again. Close it and open it again.";

const FAILED: Record<string, string> = {
  ...FORWARD_FAILED,
  connection_unhealthy: "The email was not sent: Google needs to be reconnected. Reconnect in Settings, then try again.",
  execution_refused: "The email was not sent: Google refused it. Check the recipients and try again.",
  execution_error: "The email was not sent because of an error. You can try again.",
  payload_changed: "The reply changed after you approved it, so it was not sent. Review it and send it again.",
  placeholder_in_body: PLACEHOLDER_FAILED,
};

/**
 * What to tell the owner after approve. A verification problem (the email may exist in the mailbox) is never plain "failed":
 * "Check your Sent folder before trying again" (T-232 L5, T-192). Unknown and in-progress never offer a blind second send.
 */
export function resultMessage(outcome: ReplyOutcome, failureCode: string | null): string {
  if (outcome === "sent") return "Sent. The reply was checked in the mailbox.";
  if (outcome === "unknown") {
    return failureCode !== null && (failureCode.startsWith("verification_") || failureCode === "marker_not_found" || failureCode === "ambiguous_match")
      ? "The email may have been sent but could not be confirmed. Check your Sent folder before trying again."
      : UNKNOWN_MESSAGE;
  }
  return (failureCode !== null ? FAILED[failureCode] : undefined) ?? "The email was not sent. You can review the reply and try again.";
}

/** "Try again in 40 seconds" for the Draft again button (the server sends the wait in whole seconds). */
export const waitText = (seconds: number): string => `Try again in ${Math.max(1, Math.round(seconds))} second${Math.round(seconds) === 1 ? "" : "s"}.`;
