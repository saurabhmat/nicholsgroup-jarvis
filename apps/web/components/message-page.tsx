// One message, drawn in the Mail page's right pane (T-349; before: a page of its own) (T-202; T-260: Gmail or Outlook, by the row's own connection). Visibility is proved under RLS first (lib/inbox.ts); then the text is read live from the provider and
// rendered as plain text: never stored (rule 6), never interpreted (rule 9: untrusted data, no HTML, no links followed).
// The page is per request (loadLane calls connection()) and nothing here is cached.
import { Suspense } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import type { LaneId } from "@nichols/core";
import { readBody as readMailBody } from "@nichols/connectors/facade";
import { Alert, AlertDescription, AlertTitle, laneHref } from "@nichols/ui";
import { isNoReplyAddress, sourceName } from "@nichols/briefing/domain";
import { guards } from "@/lib/guards";
import { timed } from "@/lib/timed";
import { messageRefFor, readMessageBody, type MessageRef, type ReadBody } from "@/lib/inbox";
import { listQueryOf } from "@/lib/inbox-links";
import { MailPaneTop } from "./mail-pane-top";
import { MailPaneError, TRY_AGAIN_CLASS } from "./mail-pane-error";
import { withTimeout } from "@/lib/with-timeout";
import { CardSkeleton } from "./page-skeleton";
import { loadLane } from "@/lib/lane-page";
import { emailWriteAllowed, laneGate } from "@/lib/lane-modules";
import { replyAllRecipients } from "@/lib/reply";
import { replyableMicrosoftConnections } from "@/lib/reply-microsoft-rows";
import { MailCompose } from "./mail-compose";
import { MailHtmlFrame } from "./mail-html-frame";
import { cleanMailHtml, picturesOf } from "@/lib/mail-html";

const WHEN = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/New_York",
});


export const MAIL_NOT_FOUND_TEXT = "This mail could not be found.";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** T-360: the longest each step of the pane may take. All far below the route's `maxDuration` (60 s), so the page answers inside the pane before the platform cuts the function. */
export const PROOF_LIMIT_MS = 8_000;
export const COMPOSE_LIMIT_MS = 6_000;
const PROOF_TIMED_OUT = Symbol("proof timed out");

type Opened = { lane: { laneId: string }; userId: string; msg: MessageRef | null };

export async function MessagePage({ params, searchParams }: { params: Promise<{ laneId: string; messageId: string }>; searchParams?: SearchParams }) {
  const { laneId, messageId } = await params;
  const search = (await searchParams) ?? {};
  const query = listQueryOf(search);
  const here = (lane: string) => {
    const list = `${laneHref(lane, "inbox")}${query === "" ? "" : `?${query}`}`;
    return { listHref: list, selfHref: `${laneHref(lane, "inbox")}/${encodeURIComponent(messageId)}${query === "" ? "" : `?${query}`}` };
  };
  // A malformed escape is an unknown message, not a server error; the id pattern in lib/inbox.ts rejects anything odd. The answer is a normal render INSIDE the pane (never notFound(): in a slot that would 404 the whole page,
  // list included). Every refusal (other lane, no mail view, AAL1, unknown or malformed id) ends in the same text, and none of them calls a provider.
  let id: string | null;
  try {
    id = decodeURIComponent(messageId);
  } catch {
    id = null;
  }
  // T-360: the lane check, the session and the proof of the mail are ONE bounded step. Slower than the limit, or a thrown error that is not Next's own control flow (redirect, not found), ends in the quiet card IN the pane
  // with a plain "Try again" link. A real refusal is not this: it is still the not-found answer below (or the lane check's own redirect or 404, as before).
  const open = async (): Promise<Opened> => {
    const lane = await loadLane(laneId);
    const g = await guards();
    // T-247: the connection must be the signed-in user's own (the message proof under RLS already says so; checked again before Google is called).
    const { session } = await g.requireLane(lane.laneId as Parameters<typeof g.requireLane>[0]);
    const msg = id === null ? null : await timed("load.message", async () => messageRefFor(g, lane.laneId, id));
    return { lane, userId: session.userId, msg };
  };
  let opened: Opened | typeof PROOF_TIMED_OUT;
  try {
    opened = await withTimeout(open(), PROOF_LIMIT_MS, PROOF_TIMED_OUT);
  } catch (e) {
    unstable_rethrow(e);
    console.error("[inbox] pane unavailable", { kind: "error" }); // the kind only: never the error's text
    opened = PROOF_TIMED_OUT;
  }
  if (opened === PROOF_TIMED_OUT) {
    const { listHref, selfHref } = here(encodeURIComponent(laneId));
    return (
      <MailPaneError
        top={<MailPaneTop laneId={laneId} listHref={listHref} />}
        action={
          <a href={selfHref} data-testid="mail-pane-retry" className={TRY_AGAIN_CLASS}>
            Try again
          </a>
        }
      />
    );
  }
  const { lane, msg } = opened;
  const session = { userId: opened.userId };
  const { listHref, selfHref } = here(lane.laneId);
  const top = <MailPaneTop laneId={lane.laneId} listHref={listHref} />;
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
          <MessageBody laneId={lane.laneId} msg={msg} userId={session.userId} tryAgainHref={selfHref} pictures={picturesOf(search)} showPicturesHref={withPictures(selfHref)} />
        </Suspense>
      </article>
      {/* T-350: Reply and Reply all; T-354: Forward. Its own boundary: the checks below never hold the header or the body. */}
      <Suspense fallback={null}>
        <ComposeSlot laneId={lane.laneId} msg={msg} initialMode={composeModeOf(search)} />
      </Suspense>
    </div>
  );
}

/** The pane's own address with `pictures=1` added (beside the list's query): "Show pictures" asks the server for the same mail once more with the wider picture rule. Nothing is remembered. */
const withPictures = (selfHref: string): string => `${selfHref}${selfHref.includes("?") ? "&" : "?"}pictures=1`;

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

/**
 * The body of one proved message, read live from its provider (never stored, never logged). T-361: asked for as HTML. A mail with an HTML part is cleaned on the server (lib/mail-html.ts) and drawn in a frame that can run nothing (components/mail-html-frame.tsx);
 * a mail without one is drawn as plain text, as before: React escapes it, and nothing in it is a link, an image or markup (rule 9).
 */
export async function MessageBody({ laneId, msg, userId, tryAgainHref, limitMs, pictures = false, showPicturesHref }: { laneId: string; msg: MessageRef; userId: string; /** The pane's own address: "Try again" reads the mail once more (a plain link, works without script). */ tryAgainHref?: string; limitMs?: number; /** `?pictures=1`: pictures from outside are shown for this view only. */ pictures?: boolean; /** The address of the same mail with pictures on ("Show pictures"). */ showPicturesHref?: string }) {
  const readBody: ReadBody = (l, c, mid, format) => (format === "html" ? readMailBody(l as LaneId, c, mid, userId, "html") : readMailBody(l as LaneId, c, mid, userId));
  const view = await readMessageBody(laneId, msg, readBody, limitMs, "html");
  const provider = msg.meta.provider ?? "google";
  const mailName = sourceName(provider, "mail") ?? "the mailbox";
  const accountName = provider === "microsoft" ? "Microsoft" : "Google";
  if (view.state === "ok") {
    const longNote = view.truncated ? <p className="text-small text-muted-foreground">This message is long; open it in {mailName} to read the rest.</p> : null;
    if (view.contentType === "text/html") {
      const { doc, hadPictures } = cleanMailHtml(view.text, { pictures });
      return (
        <>
          {hadPictures && !pictures ? (
            <div data-testid="message-pictures" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-muted-foreground">
              <span>Pictures are not shown.</span>
              {showPicturesHref ? (
                <Link href={showPicturesHref} replace scroll={false} data-testid="message-show-pictures" className="rounded-control border border-border bg-card px-2.5 py-1 font-medium text-foreground hover:bg-accent">
                  Show pictures
                </Link>
              ) : null}
            </div>
          ) : null}
          <MailHtmlFrame doc={doc} />
          {longNote}
        </>
      );
    }
    return (
      <>
        <pre data-testid="message-body" className="whitespace-pre-wrap break-words font-sans text-body leading-relaxed text-foreground">
          {view.text}
        </pre>
        {longNote}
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
      {view.reason === "error" || view.reason === "timeout" ? (
        <div className="mt-3">
          {tryAgainHref ? (
            <a href={tryAgainHref} data-testid="message-body-retry" className={TRY_AGAIN_CLASS}>
              Try again
            </a>
          ) : null}
        </div>
      ) : null}
    </Alert>
  );
}
