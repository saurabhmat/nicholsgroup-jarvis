// T-374: the pure recipient rules of Reply all, split out of lib/reply.ts (which imports the model module and the approvals writers) so the Reply slot that the group Mail pane shares with the company's page does not have them in its import graph.
// Moved as they were, with no change; lib/reply.ts imports and re-exports every name, so every importer is unchanged.
import { z } from "zod";
import { isNoReplyAddress } from "@nichols/briefing/domain";
import { REPLY_ALL_NOBODY, REPLY_ALL_TOO_MANY } from "./reply-messages";

/** The route's address rule, in ONE place (the approvals route imports it): a plain address, at most 320 characters. */
export const addressSchema = z.email().max(320);
export const REPLY_ALL_MAX = 50;

/** One address from header data: a name part is dropped ("Name <a@b>" gives a@b), lower-cased, and it must pass the route's address rule. Anything else is null. */
export function bareAddress(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const angle = /<([^<>]*)>\s*$/.exec(v);
  const raw = (angle ? (angle[1] ?? "") : v).trim().toLowerCase();
  if (raw === "" || raw.length > 320) return null;
  return addressSchema.safeParse(raw).success ? raw : null;
}

export type ReplyAllResult = { offered: true; to: string[]; cc: string[] } | { offered: false; reason: string };

/**
 * 3.4.1, from mail METADATA only (never the body): To = the sender then the original To; Cc = the original Cc. Each address is reduced to its bare, lower-case, valid form (invalid ones are dropped); the sending
 * mailbox and no-reply addresses are removed (colleagues stay); duplicates are removed and an address in To leaves Cc. More than 50 addresses in all: not offered. Bcc is never filled in (there is none here).
 * A mail the person sent (the sender is the sending mailbox) therefore keeps the original To list. With nobody left in To the mail has no one to reply to: not offered.
 */
export function replyAllRecipients(ref: { fromAddress: string | null; to?: readonly string[]; cc?: readonly string[] }, sendingMailbox: string | null): ReplyAllResult {
  const own = sendingMailbox === null ? null : sendingMailbox.toLowerCase();
  const seen = new Set<string>();
  const take = (list: readonly (string | null)[]): string[] => {
    const out: string[] = [];
    for (const a of list) {
      if (a === null || a === own || isNoReplyAddress(a) || seen.has(a)) continue;
      seen.add(a);
      out.push(a);
    }
    return out;
  };
  const to = take([bareAddress(ref.fromAddress), ...(ref.to ?? []).map(bareAddress)]);
  const cc = take((ref.cc ?? []).map(bareAddress)); // an address already in To is in `seen`: it leaves Cc
  if (to.length + cc.length > REPLY_ALL_MAX) return { offered: false, reason: REPLY_ALL_TOO_MANY };
  if (to.length === 0) return { offered: false, reason: REPLY_ALL_NOBODY };
  return { offered: true, to, cc };
}
