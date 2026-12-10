// One open Signal conversation (T-396; docs/specs/signal.md 9.1, 11): the newest messages at the bottom, a day separator per New York day, the sender's name in a group, and a fixed line for every kind that
// has no text of its own (view-once, attachment, sticker, deleted, unsupported). "Edited" and a timer icon where they apply; "Load earlier" adds 50 more by a link (`?pages=`), no script. Message text is untrusted
// (rule 9): React text only (`dangerouslySetInnerHTML` is never used under components/signal; a test scans for it), no link is made from it, control and bidirectional characters were removed by the loader, a very long word
// wraps. The composer (T-398) is drawn BELOW this component by the page (components/signal/signal-send-slot.tsx).
import Link from "next/link";
import { cn, laneHref } from "@nichols/ui";
import { clockTime, dayKey, dayLabel, fullTime } from "@/lib/teams-format";
import type { SignalMessageRow, SignalOpen } from "@/lib/signal-texts";
import { SIGNAL_ATTACHMENT_NOTE, SIGNAL_KIND_TEXT, SIGNAL_PAGE_TEXT } from "@/lib/signal-texts-text";
import { conversationTitle } from "./signal-conversation-list";
import { TimerIcon } from "./signal-icons";

/**
 * `links` (T-401): the group Messages page draws this same conversation for a company's row; it gives where "back" goes and the address of "Load earlier" (a function of the page count). Default: the company's own page.
 */
export type SignalConversationLinks = { back: string; earlier: (pages: number) => string };

export function SignalConversation({ laneId, open, links }: { laneId: string; open: SignalOpen; links?: SignalConversationLinks }) {
  const base = laneHref(laneId, "texts");
  const title = conversationTitle(open);
  return (
    <div data-testid="signal-conversation" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-border px-4 py-2">
        <Link href={links?.back ?? base} prefetch={false} aria-label={SIGNAL_PAGE_TEXT.backToList} data-testid="signal-back" className="inline-flex min-h-11 min-w-11 items-center justify-center text-body font-medium text-primary lg:hidden">
          <span aria-hidden>←</span>
        </Link>
        <h2 dir="auto" data-testid="signal-conversation-title" className="min-w-0 truncate font-heading text-card-title font-semibold">
          {title}
        </h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
        {open.more ? (
          <div className="flex justify-center pb-3">
            <Link href={links ? links.earlier(open.pages + 1) : `${base}?conv=${open.id}&pages=${open.pages + 1}`} prefetch={false} scroll={false} data-testid="signal-load-earlier" className="inline-flex min-h-11 items-center text-small font-medium text-primary underline underline-offset-2">
              {SIGNAL_PAGE_TEXT.loadEarlier}
            </Link>
          </div>
        ) : null}
        <ol aria-label={SIGNAL_PAGE_TEXT.messagesLabel} className="flex flex-col gap-2" data-testid="signal-messages">
          {withDays(open.messages).map((item) =>
            item.type === "day" ? (
              <li key={`day:${item.key}`} role="separator" data-testid="signal-day" className="self-center py-1 text-small text-muted-foreground">
                {item.label}
              </li>
            ) : (
              <MessageItem key={item.message.id} message={item.message} group={open.group} />
            ),
          )}
        </ol>
      </div>
    </div>
  );
}

type Item = { type: "day"; key: string; label: string } | { type: "message"; message: SignalMessageRow };
function withDays(messages: readonly SignalMessageRow[]): Item[] {
  const out: Item[] = [];
  let last = "";
  for (const m of messages) {
    const k = dayKey(m.at);
    if (k !== last) {
      out.push({ type: "day", key: k, label: dayLabel(m.at) });
      last = k;
    }
    out.push({ type: "message", message: m });
  }
  return out;
}

function MessageItem({ message: m, group }: { message: SignalMessageRow; group: boolean }) {
  const kindLine = m.kind === "text" ? null : SIGNAL_KIND_TEXT[m.kind];
  return (
    <li data-testid="signal-message" data-kind={m.kind} data-from={m.fromSelf ? "self" : "other"} className={cn("flex min-w-0 flex-col gap-0.5", m.fromSelf ? "items-end" : "items-start")}>
      {group && !m.fromSelf ? (
        <span dir="auto" data-testid="signal-sender" className="max-w-full truncate px-1 text-small font-medium text-muted-foreground">
          {m.sender !== "" ? m.sender : SIGNAL_PAGE_TEXT.unknownSender}
        </span>
      ) : null}
      <div
        title={fullTime(m.at)}
        className={cn("min-w-0 max-w-[min(calc(100%-1.5rem),65ch)] rounded-card border px-3 py-1.5", m.fromSelf ? "border-primary/25 bg-primary-tint text-foreground" : "border-border bg-muted text-foreground")}
      >
        {m.body !== null ? (
          <p dir="auto" data-testid="signal-text" className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">
            {m.body}
          </p>
        ) : (
          <p dir="auto" data-testid="signal-kind-line" className="text-body italic text-muted-foreground">
            {kindLine}
          </p>
        )}
        {m.kind === "text" && m.attachments > 0 ? (
          <p data-testid="signal-attachment-note" className="text-small italic text-muted-foreground">
            {SIGNAL_ATTACHMENT_NOTE}
          </p>
        ) : null}
        <p className="mt-0.5 flex items-center justify-end gap-2 text-small text-muted-foreground">
          {m.edited && m.kind !== "deleted" ? <span data-testid="signal-edited">{SIGNAL_PAGE_TEXT.edited}</span> : null}
          {m.expiresAt !== null && m.kind !== "deleted" ? <TimerIcon label={SIGNAL_PAGE_TEXT.disappearing} title={`${SIGNAL_PAGE_TEXT.disappearing}: ${fullTime(m.expiresAt)}`} /> : null}
          <time dateTime={m.at}>{clockTime(m.at)}</time>
        </p>
      </div>
    </li>
  );
}
