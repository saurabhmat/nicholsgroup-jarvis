// One message, drawn in the Mail page's right pane (T-349; before: a page of its own). T-373: the READ part is components/mail-read.tsx (the group view uses it too); this file is that read part plus the company's Reply / Reply all / Forward slot,
// exactly as before: same output, same order, same limits. Everything the other files import from here is still exported from here.
import { Suspense } from "react";
import { isNoReplyAddress } from "@nichols/briefing/domain";
import { guards } from "@/lib/guards";
import type { MessageRef } from "@/lib/inbox";
import { withTimeout } from "@/lib/with-timeout";
import { emailWriteAllowed, laneGate } from "@/lib/lane-modules";
import { replyAllRecipients } from "@/lib/reply";
import { replyableMicrosoftConnections } from "@/lib/reply-microsoft-rows";
import { MailCompose } from "./mail-compose";
import { MailRead, type MailSearch } from "./mail-read";

export { MAIL_NOT_FOUND_TEXT, MessageBody, PROOF_LIMIT_MS } from "./mail-read";

export const COMPOSE_LIMIT_MS = 6_000;

export async function MessagePage({ params, searchParams }: { params: Promise<{ laneId: string; messageId: string }>; searchParams?: Promise<MailSearch> }) {
  return MailRead({
    params,
    ...(searchParams ? { searchParams } : {}),
    actions: ({ laneId, msg, search }) => (
      <Suspense fallback={null}>
        <ComposeSlot laneId={laneId} msg={msg} initialMode={composeModeOf(search)} />
      </Suspense>
    ),
  });
}

/** `?compose=reply|reply_all|forward` on the address: only the return from the step-up uses it. Anything else is none. */
const composeModeOf = (params: Record<string, string | string[] | undefined>): "reply" | "reply_all" | "forward" | null => (params.compose === "reply" || params.compose === "reply_all" || params.compose === "forward" ? params.compose : null);

/**
 * T-350 / T-354: the Reply, Reply all and Forward buttons, only where company Home shows Reply to the same person (owner or admin_technical on their own mailbox: the mail proof is already their own; a limited company whose policy allows no email write has none;
 * a Microsoft mailbox needs its write grant) and the company shows Approvals (the route is 404 otherwise). A person who cannot send gets nothing and no reason. Presentation only: the route re-checks every one of these. Any failure draws nothing (fail closed).
 */
export async function ComposeSlot({ laneId, msg, initialMode, limitMs = COMPOSE_LIMIT_MS }: { laneId: string; msg: MessageRef; initialMode: "reply" | "reply_all" | "forward" | null; limitMs?: number }) {
  // T-360: bounded (6 s): slower than that is no buttons, the same as any failure (fail closed).
  const offer = await withTimeout(composeOffer(laneId, msg), limitMs, null);
  return offer === null ? null : <MailCompose key={msg.meta.messageId} laneId={laneId} messageId={msg.meta.messageId} reply={offer.reply} replyAll={offer.replyAll} forward initialMode={initialMode} />;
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
