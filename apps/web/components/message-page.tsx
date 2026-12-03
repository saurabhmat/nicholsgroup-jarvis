// One message, drawn in the Mail page's right pane (T-349; before: a page of its own) (T-202; T-260: Gmail or Outlook, by the row's own connection). Visibility is proved under RLS first (lib/inbox.ts); then the text is read live from the provider and
// rendered as plain text: never stored (rule 6), never interpreted (rule 9: untrusted data, no HTML, no links followed).
// The page is per request (loadLane calls connection()) and nothing here is cached.
import { Suspense } from "react";
import type { LaneId } from "@nichols/core";
import { readBody as readMailBody } from "@nichols/connectors/facade";
import { Alert, AlertDescription, AlertTitle, laneHref } from "@nichols/ui";
import { isNoReplyAddress, sourceName } from "@nichols/briefing/domain";
import { guards } from "@/lib/guards";
import { timed } from "@/lib/timed";
import { messageRefFor, readMessageBody, type MessageRef, type ReadBody } from "@/lib/inbox";
import { listQueryOf } from "@/lib/inbox-links";
import { MailPaneTop } from "./mail-pane-top";
import { CardSkeleton } from "./page-skeleton";
import { loadLane } from "@/lib/lane-page";
import { emailWriteAllowed, laneGate } from "@/lib/lane-modules";
import { replyAllRecipients } from "@/lib/reply";
import { replyableMicrosoftConnections } from "@/lib/reply-microsoft-rows";
import { MailCompose } from "./mail-compose";

const WHEN = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/New_York",
});


export const MAIL_NOT_FOUND_TEXT = "This mail could not be found.";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function MessagePage({ params, searchParams }: { params: Promise<{ laneId: string; messageId: string }>; searchParams?: SearchParams }) {
  const { laneId, messageId } = await params;
  const lane = await loadLane(laneId);
  const search = (await searchParams) ?? {};
  const query = listQueryOf(search);
  const listHref = `${laneHref(lane.laneId, "inbox")}${query === "" ? "" : `?${query}`}`;
  const top = <MailPaneTop laneId={lane.laneId} listHref={listHref} />;
  // A malformed escape is an unknown message, not a server error; the id pattern in lib/inbox.ts rejects anything odd. The answer is a normal render INSIDE the pane (never notFound(): in a slot that would 404 the whole page,
  // list included). Every refusal (other lane, no mail view, AAL1, unknown or malformed id) ends in the same text, and none of them calls a provider.
  let id: string | null;
  try {
    id = decodeURIComponent(messageId);
  } catch {
    id = null;
  }
  const g = await guards();
  // T-247: the connection must be the signed-in user's own (the message proof under RLS already says so; checked again before Google is called).
  const { session } = await g.requireLane(lane.laneId as Parameters<typeof g.requireLane>[0]);
  const msg = id === null ? null : await timed("load.message", async () => messageRefFor(g, lane.laneId, id));
  if (!msg) {
    return (
      <div data-testid="mail-pane" className="flex flex-col gap-4">
        {top}
        <p data-testid="mail-not-found" role="status" className="rounded-card border border-border bg-card p-5 text-body text-muted-foreground sm:p-6">
          {MAIL_NOT_FOUND_TEXT}
        </p>
      </div>
    );
  }
  const m = msg.meta;
  // The provider's names come from the row's own connection ("Gmail" / "Outlook"; "Google" / "Microsoft"), never fixed text for every row. Google rows read exactly as before.
  const provider = m.provider ?? "google";
  const openUrl = m.openUrl !== undefined ? m.openUrl : m.gmailUrl;
  const openLabel = m.openLabel ?? "Open in Gmail";
  const mailName = sourceName(provider, "mail") ?? "the mailbox";
  return (
    <div data-testid="mail-pane" className="flex flex-col gap-4">
      {top}
      <h2 className="font-heading text-xl font-semibold text-foreground [overflow-wrap:anywhere]">{m.subject ?? "(no subject)"}</h2>
      <article className="flex flex-col gap-4 rounded-card border border-border bg-card p-5 sm:p-6">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-body">
          <dt className="text-muted-foreground">From</dt>
          <dd className="min-w-0 break-words">{m.fromName ? `${m.fromName} <${m.fromAddress ?? ""}>` : (m.fromAddress ?? "(unknown sender)")}</dd>
          {m.to.length > 0 ? (
            <>
              <dt className="text-muted-foreground">To</dt>
              <dd className="min-w-0 break-words">{m.to.join(", ")}</dd>
            </>
          ) : null}
          {m.cc.length > 0 ? (
            <>
              <dt className="text-muted-foreground">Cc</dt>
              <dd className="min-w-0 break-words">{m.cc.join(", ")}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Received</dt>
          <dd>{WHEN.format(new Date(m.receivedAt))} ET</dd>
          {m.mailbox || provider !== "google" ? (
            <>
              <dt className="text-muted-foreground">Mailbox</dt>
              <dd className="min-w-0 break-words">{provider === "google" ? m.mailbox : m.mailbox ? `${mailName} \u00b7 ${m.mailbox}` : mailName}</dd>
            </>
          ) : null}
        </dl>
        {openUrl ? (
          <a href={openUrl} target="_blank" rel="noopener noreferrer" className="self-start text-body font-medium text-primary hover:underline">
            {openLabel}
          </a>
        ) : null}
        <hr className="border-border" />
        {/* The body is the slow live read: it streams in its own boundary; the header above is already drawn. */}
        <Suspense fallback={<CardSkeleton />}>
          <MessageBody laneId={lane.laneId} msg={msg} userId={session.userId} />
        </Suspense>
      </article>
      {/* T-350: Reply and Reply all; T-354: Forward. Its own boundary: the checks below never hold the header or the body. */}
      <Suspense fallback={null}>
        <ComposeSlot laneId={lane.laneId} msg={msg} initialMode={composeModeOf(search)} />
      </Suspense>
    </div>
  );
}

/** `?compose=reply|reply_all|forward` on the address: only the return from the step-up uses it. Anything else is none. */
const composeModeOf = (params: Record<string, string | string[] | undefined>): "reply" | "reply_all" | "forward" | null => (params.compose === "reply" || params.compose === "reply_all" || params.compose === "forward" ? params.compose : null);

/**
 * T-350 / T-354: the Reply, Reply all and Forward buttons, only where company Home shows Reply to the same person (owner or admin_technical on their own mailbox: the mail proof is already their own; a limited company whose policy allows no email write has none;
 * a Microsoft mailbox needs its write grant) and the company shows Approvals (the route is 404 otherwise). A person who cannot send gets nothing and no reason. Presentation only: the route re-checks every one of these. Any failure draws nothing (fail closed).
 */
async function ComposeSlot({ laneId, msg, initialMode }: { laneId: string; msg: MessageRef; initialMode: "reply" | "reply_all" | "forward" | null }) {
  const offer = await composeOffer(laneId, msg);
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

/** The body of one proved message, read live from its provider (never stored, never logged) and drawn as plain text: React escapes it, and nothing in it is a link, an image or markup (rule 9). */
export async function MessageBody({ laneId, msg, userId }: { laneId: string; msg: MessageRef; userId: string }) {
  const readBody: ReadBody = (l, c, mid) => readMailBody(l as LaneId, c, mid, userId);
  const view = await readMessageBody(laneId, msg, readBody);
  const provider = msg.meta.provider ?? "google";
  const mailName = sourceName(provider, "mail") ?? "the mailbox";
  const accountName = provider === "microsoft" ? "Microsoft" : "Google";
  if (view.state === "ok") {
    return (
      <>
        <pre data-testid="message-body" className="whitespace-pre-wrap break-words font-sans text-body leading-relaxed text-foreground">
          {view.text}
        </pre>
        {view.truncated ? <p className="text-small text-muted-foreground">This message is long; open it in {mailName} to read the rest.</p> : null}
      </>
    );
  }
  return (
    <Alert variant="alert">
      <AlertTitle>{view.reason === "gone" ? `This message is no longer in ${mailName}` : "The message text could not be loaded"}</AlertTitle>
      <AlertDescription>
        {view.reason === "reconnect"
          ? `${accountName} needs to be reconnected in Settings → Connections.`
          : view.reason === "gone"
            ? "It may have been deleted or moved."
            : `Try again in a minute, or open it in ${mailName}.`}
      </AlertDescription>
    </Alert>
  );
}
