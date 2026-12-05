"use client";
// T-362: what the right side shows from the moment a chat row is clicked until the server's conversation has arrived: that chat's header (its name and account mark from the row) and either the
// copy this page visit remembers (its messages, the writing box not usable, "Updating..." in the header) or message placeholders of the final shape. It is drawn OVER the page's own part (which is
// still the previous screen or the streaming conversation), so the server's conversation is mounted underneath, scrolls to its newest message and takes over without a jump when this goes away.
// Chat text is only ever read from the page's memory (lib/chat-memory.ts) and drawn as React text through the same list as the real conversation (rule 9); nothing is stored.
import Link from "next/link";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button, cn } from "@nichols/ui";
import { hrefFor } from "@/lib/messages-href";
import type { RememberedChat } from "@/lib/chat-memory";
import { AccountBadge, MessageList } from "./messages-view";
import { useOpenChat, type Opening } from "./messages-open-context";

function Bar({ className }: { className?: string }) {
  return <div aria-hidden className={cn("rounded-control bg-muted motion-safe:animate-pulse", className)} />;
}

/** The placeholder / remembered conversation card (the same card, header and writing-box places as the real one). */
export function OpeningPane({ laneId, opening, remembered }: { laneId: string; opening: Opening; remembered: RememberedChat | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight; // the newest message, as the real conversation starts
  }, [remembered]);
  const title = remembered?.title ?? opening.title;
  const account = remembered ? remembered.account : opening.account;
  const accountName = remembered ? remembered.accountName : opening.accountName;
  return (
    <section
      aria-label="Conversation"
      aria-busy="true"
      data-testid="conversation-opening"
      data-remembered={remembered ? "true" : "false"}
      className="absolute inset-x-0 top-0 z-10 flex h-full min-w-0 flex-col overflow-hidden rounded-card border border-border bg-card max-lg:h-[var(--pane-h,calc(100dvh-8.5rem))] max-lg:min-h-[var(--pane-min,16rem)]"
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-2 border-b border-border px-3 py-2 sm:px-4">
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
          <Link href={hrefFor(laneId, null, null)} aria-label="Back to chats" data-testid="opening-back" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-body font-medium text-primary hover:bg-muted lg:hidden">
            <span aria-hidden>←</span>
          </Link>
          <div className="min-w-0 flex-1">
            <h2 dir="auto" data-testid="opening-title" className="truncate text-h3 font-semibold">
              {title}
            </h2>
            <p dir="auto" className="flex min-w-0 items-center gap-2 text-small text-muted-foreground">
              {remembered ? <span className="min-w-0 truncate">{remembered.subtitle}</span> : <Bar className="h-3 w-24" />}
              {account ? <AccountBadge label={account} name={accountName} /> : null}
              {remembered ? (
                <span role="status" data-testid="opening-updating" className="shrink-0">
                  Updating…
                </span>
              ) : (
                <span role="status" className="sr-only">
                  Loading messages
                </span>
              )}
            </p>
          </div>
        </div>
      </header>
      <div ref={box} data-testid="opening-scroll" className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-3 sm:px-4">
        {remembered ? (
          <ul className="flex flex-col gap-3" data-testid="opening-messages">
            <MessageList messages={remembered.messages} group={remembered.group} />
          </ul>
        ) : (
          <div aria-hidden className="flex flex-col gap-3" data-testid="opening-skeleton">
            <Bar className="h-12 w-3/4" />
            <Bar className="ml-auto h-12 w-2/3" />
            <Bar className="h-12 w-4/5" />
          </div>
        )}
      </div>
      <div className="shrink-0 border-t border-border bg-card px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-end gap-2">
          <textarea disabled rows={1} aria-label="Message to send in Teams (plain text)" data-testid="opening-composer" className="min-h-11 min-w-0 flex-1 resize-none rounded-control border border-border bg-muted px-3 py-2 text-body opacity-60" />
          <Button type="button" disabled className="min-h-11 shrink-0">
            Send
          </Button>
        </div>
      </div>
    </section>
  );
}

/** Wraps the page's part of the right column: draws it as it is and, while a chat is being opened, the placeholder over it (the right column is `relative`). */
export function ChatStage({ laneId, children }: { laneId: string; children: ReactNode }) {
  const api = useOpenChat();
  const opening = api?.opening ?? null;
  return (
    <>
      {children}
      {api && opening ? <OpeningPane laneId={laneId} opening={opening} remembered={api.recall(opening.rowConn, opening.key)} /> : null}
    </>
  );
}
