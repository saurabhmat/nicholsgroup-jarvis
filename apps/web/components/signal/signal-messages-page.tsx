// The company's Messages page (T-396; docs/specs/signal.md 9.1): today's placeholder when Signal is not set up for the company, otherwise the Signal view in the style of the Teams page: two panes on a wide screen
// (the person's conversations, the open one), the list full screen on the phone and a conversation full screen with a back arrow. T-398 adds the composer below the open conversation (or ONE line saying which gate is
// off) and "New message" above the list, both only for the owner of the connection and only from `sends` (the gates decided on the server, lib/signal-send-gates.ts); a view drawn without `sends` has neither.
// Everything shown comes from the portal's own database through the person's own session (lib/signal-texts.ts); this file and the page never call the bridge (the contact list of "New message" is the portal's own route). The heading and the card are fixed text (part of the prefetched shell);
// the lane check streams in the eyebrow and the page's own reads run inside Suspense, after one company check (T-276). Every state has a fixed text (rule 9: nothing from a message or a setting is a sentence).
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Alert, AlertDescription, cn, EmptyState, GROUP_BASE, laneHref, navItem, PageHeader } from "@nichols/ui";
import { LaneEyebrow, ModulePlaceholder } from "@/components/module-page";
import { CardSkeleton } from "@/components/page-skeleton";
import { signalPageFor } from "@/lib/signal-texts-real";
import { signalSendViewsFor } from "@/lib/signal-send-real";
import type { SignalSendView } from "@/lib/signal-send-gates";
import type { SignalBand, SignalPageView } from "@/lib/signal-texts";
import { dayLabel } from "@/lib/teams-format";
import { droppedText, SIGNAL_PAGE_TEXT } from "@/lib/signal-texts-text";
import { SignalConversation } from "./signal-conversation";
import { SignalConversationList } from "./signal-conversation-list";
import { SignalLive, SignalReadMarker } from "./signal-live";
import { SignalNewMessage } from "./signal-new-message";
import { SignalSendSlot } from "./signal-send-slot";
import { SourceBar } from "./source-bar";

type SearchParams = Record<string, string | string[] | undefined>;

/** The route page's whole body. Synchronous: the heading is fixed text and no read starts until the body renders inside Suspense. */
export function SignalTextsPage({ params, searchParams }: { params: Promise<{ laneId: string }>; searchParams: Promise<SearchParams> }) {
  const item = navItem("texts");
  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[44rem]" data-testid="signal-page">
      <PageHeader eyebrow={<LaneEyebrow params={params} />} title={item.heading.lead} accent={item.heading.accent} />
      <Suspense fallback={<CardSkeleton />}>
        <SignalTextsBody params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function SignalTextsBody({ params, searchParams }: { params: Promise<{ laneId: string }>; searchParams: Promise<SearchParams> }) {
  const laneId = (await params).laneId;
  const query = await searchParams;
  const view = await signalPageFor(laneId, { conv: Array.isArray(query?.conv) ? query.conv[0] : query?.conv, pages: query?.pages });
  const sends = view.kind === "linked" ? await signalSendViewsFor(laneId, view.send).catch((): Record<string, SignalSendView> => ({})) : undefined; // a failed read draws no composer: the page itself is unchanged
  return <SignalScreen laneId={laneId} view={view} sends={sends} />;
}

const GROUP_MESSAGES_HREF = `${GROUP_BASE}/messages`;
const settingsHref = (laneId: string): string => `${laneHref(laneId, "settings")}#connections`;

/** The page below the header for a given view (the tests render this directly). */
export function SignalScreen({ laneId, view, sends }: { laneId: string; view: SignalPageView; /** The composer's gates by connection id (T-398); absent: no composer and no "New message". */ sends?: Readonly<Record<string, SignalSendView>> | undefined }): ReactNode {
  switch (view.kind) {
    case "not_set_up":
      return <ModulePlaceholder module="texts" />; // today's placeholder, unchanged
    case "paused":
      return <EmptyState title={SIGNAL_PAGE_TEXT.paused} />;
    case "group_only":
      // T-402: one fixed line and a link; no conversation is read or drawn, and neither the live updates nor the read marker run (they are drawn by `Linked` only).
      return (
        <div data-testid="signal-group-only">
          <EmptyState
            title={SIGNAL_PAGE_TEXT.groupOnly}
            action={
              <Link href={GROUP_MESSAGES_HREF} data-testid="signal-group-only-link" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">
                {SIGNAL_PAGE_TEXT.groupOnlyLink}
              </Link>
            }
          />
        </div>
      );
    case "not_kept":
      return <EmptyState title={SIGNAL_PAGE_TEXT.notKept} />;
    case "cannot_link":
      return <EmptyState title={SIGNAL_PAGE_TEXT.cannotLink} />;
    case "unavailable":
      return (
        <Alert variant="alert" data-testid="signal-unavailable">
          <AlertDescription>{SIGNAL_PAGE_TEXT.unavailable}</AlertDescription>
        </Alert>
      );
    case "not_linked":
      return (
        <div data-testid="signal-not-linked">
          <EmptyState
            title={SIGNAL_PAGE_TEXT.notLinkedTitle}
            description={SIGNAL_PAGE_TEXT.notLinkedBody}
            action={
              <Link href={settingsHref(laneId)} data-testid="signal-link-settings" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">
                {SIGNAL_PAGE_TEXT.linkButton}
              </Link>
            }
          />
        </div>
      );
    case "linked":
      return <Linked laneId={laneId} view={view} sends={sends ?? {}} />;
  }
}

function bandText(b: SignalBand): string {
  switch (b.kind) {
    case "unlinked":
      return SIGNAL_PAGE_TEXT.unlinked;
    case "unreachable":
      return SIGNAL_PAGE_TEXT.bridgeUnreachable;
    case "too_old":
      return SIGNAL_PAGE_TEXT.bridgeTooOld;
    case "attention":
      return SIGNAL_PAGE_TEXT.bridgeAttention;
    case "dropped":
      return droppedText(b.count);
  }
}

function Linked({ laneId, view, sends }: { laneId: string; view: Extract<SignalPageView, { kind: "linked" }>; sends: Readonly<Record<string, SignalSendView>> }) {
  const { conversations, open, bands, missing } = view;
  const showConversation = open !== null || missing;
  const newestIncoming = open === null ? null : ([...open.messages].reverse().find((m) => !m.fromSelf)?.at ?? null);
  const openRow = open === null ? null : conversations.find((c) => c.id === open.id);
  // "New message" is offered while some connection of the person's own may send (the first one that can)
  const newFrom = Object.entries(sends).find(([, v]) => v.kind === "ready")?.[0] ?? null;
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 lg:flex-1" data-testid="signal-linked" data-view={showConversation ? "conversation" : "list"}>
      <SourceBar sources={[{ key: "signal", label: "Signal", active: true }]} />
      {bands.length > 0 ? (
        <div className={cn("flex flex-col gap-2", showConversation && "max-lg:hidden")} data-testid="signal-bands">
          {bands.map((b) => (
            <Alert key={b.kind} variant={b.kind === "unlinked" ? "alert" : "default"} role="status" data-testid={`signal-band-${b.kind}`}>
              <AlertDescription>
                {bandText(b)}
                {b.kind === "unlinked" ? (
                  <>
                    {" "}
                    <Link href={settingsHref(laneId)} className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4 lg:min-h-8">
                      {SIGNAL_PAGE_TEXT.relink}
                    </Link>
                  </>
                ) : null}
              </AlertDescription>
            </Alert>
          ))}
        </div>
      ) : null}
      {newFrom !== null ? (
        <div className={cn(showConversation && "max-lg:hidden")} data-testid="signal-new-slot">
          <SignalNewMessage laneId={laneId} connectionId={newFrom} />
        </div>
      ) : null}
      {conversations.length === 0 && !showConversation ? (
        <EmptyState
          title={SIGNAL_PAGE_TEXT.noMessagesTitle}
          description={`${SIGNAL_PAGE_TEXT.noMessagesBody}${view.linkedAt ? ` (${dayLabel(view.linkedAt)}).` : "."}`}
        />
      ) : (
        <div className="grid min-h-0 min-w-0 gap-4 lg:min-h-[24rem] lg:flex-1 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]" data-testid="signal-frame">
          <section aria-label={SIGNAL_PAGE_TEXT.conversationsLabel} data-testid="signal-left" className={cn("min-h-0 min-w-0 rounded-card border border-border bg-card lg:overflow-y-auto lg:overscroll-contain", showConversation && "max-lg:hidden")}>
            <SignalConversationList laneId={laneId} conversations={conversations} openId={open?.id ?? null} />
          </section>
          <section data-testid="signal-right" className={cn("flex min-h-0 min-w-0 flex-col rounded-card border border-border bg-card", !showConversation && "max-lg:hidden")}>
            {open !== null ? (
              <>
                <SignalConversation laneId={laneId} open={open} />
                {openRow ? <SignalSendSlot laneId={laneId} conversationId={open.id} view={sends[openRow.connectionId]} /> : null}
              </>
            ) : missing ? (
              <div className="flex flex-col gap-2 p-4">
                <Link href={laneHref(laneId, "texts")} prefetch={false} aria-label={SIGNAL_PAGE_TEXT.backToList} data-testid="signal-back" className="inline-flex min-h-11 min-w-11 items-center text-primary lg:hidden">
                  <span aria-hidden>←</span>
                </Link>
                <p data-testid="signal-missing" className="text-body text-muted-foreground">
                  {SIGNAL_PAGE_TEXT.conversationMissing}
                </p>
              </div>
            ) : (
              <p data-testid="signal-select" className="m-auto p-6 text-center text-body text-muted-foreground">
                {SIGNAL_PAGE_TEXT.selectConversation}
              </p>
            )}
          </section>
        </div>
      )}
      <SignalLive laneId={laneId} conversationId={open?.id ?? null} stamp={view.stamp} />
      {open !== null && openRow?.unread && newestIncoming !== null ? <SignalReadMarker laneId={laneId} conversationId={open.id} readThrough={newestIncoming} /> : null}
    </div>
  );
}
