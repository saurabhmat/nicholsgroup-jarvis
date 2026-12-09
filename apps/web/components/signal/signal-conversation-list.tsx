// The list of the person's own Signal conversations (T-396; docs/specs/signal.md 9.1): initials mark (a group icon for a group), title, one-line preview, time (ET) and an unread dot, newest first. A row opens
// the conversation (`?conv=<id>`). Titles and previews are untrusted text (rule 9): drawn as React text only, never as a link, and never from an address. The loader already cleaned control and bidirectional characters.
import Link from "next/link";
import { cn, laneHref } from "@nichols/ui";
import { initialsOf } from "@/lib/chat-memory";
import type { SignalConversationRow } from "@/lib/signal-texts";
import { SIGNAL_PAGE_TEXT } from "@/lib/signal-texts-text";
import { TimerIcon } from "./signal-icons";

export function conversationTitle(row: { title: string; group: boolean }): string {
  return row.title !== "" ? row.title : row.group ? SIGNAL_PAGE_TEXT.unknownGroup : SIGNAL_PAGE_TEXT.unknownContact;
}

export function SignalConversationList({ laneId, conversations, openId }: { laneId: string; conversations: readonly SignalConversationRow[]; openId: string | null }) {
  if (conversations.length === 0) return <p data-testid="signal-list-empty" className="px-4 py-6 text-center text-small text-muted-foreground">{SIGNAL_PAGE_TEXT.listEmpty}</p>;
  return (
    <ul data-testid="signal-list" aria-label={SIGNAL_PAGE_TEXT.conversationsLabel} className="divide-y divide-border">
      {conversations.map((c) => {
        const title = conversationTitle(c);
        const open = c.id === openId;
        return (
          <li key={c.id}>
            <Link
              href={`${laneHref(laneId, "texts")}?conv=${c.id}`}
              prefetch={false}
              scroll={false}
              aria-current={open ? "true" : undefined}
              data-testid="signal-row"
              data-conversation={c.id}
              className={cn("flex min-h-14 items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/70 focus-visible:bg-muted", open && "bg-muted")}
            >
              <span aria-hidden className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-small font-semibold text-muted-foreground">
                {c.group ? <GroupIcon /> : initialsOf(title)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span dir="auto" className={cn("min-w-0 truncate text-body", c.unread ? "font-semibold" : "font-medium")} data-testid="signal-row-title">
                    {title}
                  </span>
                  <span className="shrink-0 text-small text-muted-foreground">{c.time}</span>
                </span>
                <span className="flex items-center gap-2">
                  <span dir="auto" className="min-w-0 flex-1 truncate text-small text-muted-foreground" data-testid="signal-row-preview">
                    {c.preview !== "" ? `${c.previewFromSelf ? `${SIGNAL_PAGE_TEXT.you}: ` : ""}${c.preview}` : ""}
                  </span>
                  {c.previewTimed ? <TimerIcon label={SIGNAL_PAGE_TEXT.disappearing} /> : null}
                  {c.unread ? <span role="img" aria-label={SIGNAL_PAGE_TEXT.unreadDot} data-testid="signal-unread" className="size-2.5 shrink-0 rounded-full bg-primary" /> : null}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function GroupIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" data-testid="signal-group-icon">
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
      <circle cx="17" cy="9" r="2.4" />
      <path d="M16.5 14.2c2.6-.2 4.5 1.5 4.5 4" />
    </svg>
  );
}
