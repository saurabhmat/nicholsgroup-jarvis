// T-374: the company pane's Reply / Reply all / Forward slot, split out of message-page.tsx (moved as it was; message-page.tsx imports it and re-exports every name, so the company page is unchanged) so the group Mail pane can draw the SAME slot
// without reaching the rest of message-page.tsx. Nothing here reads an address or a company from outside: the caller gives the company's code and the mail the read part proved.
import { isNoReplyAddress } from "@nichols/briefing/domain";
import { guards } from "@/lib/guards";
import type { MessageRef } from "@/lib/inbox";
import { withTimeout } from "@/lib/with-timeout";
import { emailWriteAllowed, laneGate } from "@/lib/lane-modules";
import { replyAllRecipients } from "@/lib/reply-all";
import { replyableMicrosoftConnections } from "@/lib/reply-microsoft-rows";
import { MailCompose } from "./mail-compose";

export const COMPOSE_LIMIT_MS = 6_000;

/** `?compose=reply|reply_all|forward` on the address: only the return from the step-up uses it. Anything else is none. */
export const composeModeOf = (params: Record<string, string | string[] | undefined>): "reply" | "reply_all" | "forward" | null => (params.compose === "reply" || params.compose === "reply_all" || params.compose === "forward" ? params.compose : null);

/**
 * T-350 / T-354: the Reply, Reply all and Forward buttons, only where company Home shows Reply to the same person (owner or admin_technical on their own mailbox: the mail proof is already their own; a limited company whose policy allows no email write has none;
 * a Microsoft mailbox needs its write grant) and the company shows Approvals (the route is 404 otherwise). A person who cannot send gets nothing and no reason. Presentation only: the route re-checks every one of these. Any failure draws nothing (fail closed).
 * T-374: the group Mail pane draws this same slot for the mail's own company (the member's code, the proven mail); its one extra input, `mailBase`, is only where the step-up comes back to (`/group/inbox/{member code}`).
 */
export async function ComposeSlot({ laneId, msg, initialMode, mailBase, limitMs = COMPOSE_LIMIT_MS }: { laneId: string; msg: MessageRef; initialMode: "reply" | "reply_all" | "forward" | null; mailBase?: string; limitMs?: number }) {
  // T-360: bounded (6 s): slower than that is no buttons, the same as any failure (fail closed).
  const offer = await withTimeout(composeOffer(laneId, msg), limitMs, null);
  return offer === null ? null : <MailCompose key={msg.meta.messageId} laneId={laneId} messageId={msg.meta.messageId} reply={offer.reply} replyAll={offer.replyAll} forward initialMode={initialMode} {...(mailBase ? { mailBase } : {})} />;
}

/**
 * Null: no buttons at all. Otherwise whether Reply (and so Reply all) is offered and Reply all's state from the mail's metadata alone. Forward is offered wherever anything is (3.7): a mail without a thread and a no-reply sender cannot be replied to but can be forwarded.
 * The page's offer uses the sending mailbox LABEL from Coverage (`meta.mailbox`, which may be null) and fails safe (a wrong label only changes whether the button shows); the server decides again with the connection's own mailbox when the composer opens and when it sends.
 * Any failure is null (fail closed).
 */
async function composeOffer(laneId: string, msg: MessageRef): Promise<{ reply: boolean; replyAll: { offered: boolean; reason: string | null } } | null> {
  try {
    const g = await guards();
    const { client } = await g.requireRole(laneId as Parameters<typeof g.requireLane>[0], ["owner", "admin_technical"]);
    const gate = await laneGate(laneId);
    if (!gate.visible("approvals")) return null;
    const m = msg.meta;
    const thread = m.threadId ?? null;
    if (gate.limited && !(await emailWriteAllowed(client, laneId))) return null;
    if ((m.provider ?? "google") === "microsoft") {
      const { approvalsDeps } = await import("@nichols/approvals/wire"); // loaded only here: a Google mail never needs the writers
      const ok = await replyableMicrosoftConnections(approvalsDeps, laneId, { [msg.connectionId]: { provider: "microsoft" } });
      if (!ok.has(msg.connectionId)) return null;
    }
    if (!thread || thread.startsWith("m:") || isNoReplyAddress(m.fromAddress)) return { reply: false, replyAll: { offered: false, reason: null } }; // not replyable (3.7): Forward only
    const all = replyAllRecipients({ fromAddress: m.fromAddress, to: m.toAddresses ?? [], cc: m.ccAddresses ?? [] }, m.mailbox);
    return { reply: true, replyAll: { offered: all.offered, reason: all.offered ? null : all.reason } };
  } catch {
    return null;
  }
}
