// T-375 (D-116; Saurabh, Dec 6, 2026): the conversation on the right of the GROUP Teams page, with the company's own Send box. The group page adds NO access and no new kind of action: the pane is the company page's own conversation side
// (`ChatsWorkspace` -> `ConversationSide`: the company's lane check, the person's own usable account, the reads through the company's own loaders and routes `/api/lanes/<code>/messages/...`, the Send box of `loadSendView` and the
// approvals module), drawn for ONE company that the caller took from a row the group's reads returned (never from the address), behind that company's own `messages` module gate and its own connect state (`messagesState`, the very
// function the company page uses). Only `backHref` (where a phone's "Back to chats" goes) is added to the company's parts. Nothing of a chat is stored, cached across requests or logged here; names and text are untrusted and drawn as text by those parts.
import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { hrefFor } from "@/lib/messages-href";
import { messagesState } from "@/lib/messages-state";
import { ModuleGate } from "./module-gate";
import { ChatsWorkspace, ConversationSkeleton, NoChatSelected, PhoneBack } from "./messages-chats";
import { MessagesLiveProvider } from "./messages-live";
import { MessagesScope } from "./messages-scope";

/**
 * The two columns, as the company page draws them (the same classes): the list on the left, the conversation on the right, each scrolling on its own from `lg`; below `lg` one of them fills the screen. `openConn` is the connection of the open chat
 * (already looked up by the caller) or null: the scope reads the address only to say which of the two a phone shows, and it names no chat that no row has.
 */
export function MessagesPaneFrame({ openConn, openLane, left, pane }: { openConn: string | null; /** The open chat's company (the row's own): part of the page memory's key, as on the company page. */ openLane?: string; left: ReactNode; pane: ReactNode }) {
  return (
    <MessagesScope chatConns={openConn === null ? [] : [openConn]} accountIds={[]} {...(openLane ? { laneId: openLane } : {})} className="flex min-h-0 min-w-0 flex-col lg:flex-1">
      <div data-testid="messages-frame" className="grid min-h-0 min-w-0 gap-4 lg:min-h-[24rem] lg:flex-1 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        <div data-testid="messages-left" className="relative flex min-h-0 min-w-0 flex-col gap-3 group-data-[view=chat]/messages:max-lg:hidden lg:overflow-y-auto lg:overscroll-contain">
          {left}
        </div>
        <div data-testid="messages-right" className="relative min-h-0 min-w-0 group-data-[view=list]/messages:max-lg:hidden lg:flex lg:flex-col">
          {pane}
        </div>
      </div>
    </MessagesScope>
  );
}

/** No chat is open: the company page's own "Select a chat" (wide screens; a phone shows the list). */
export function MessagesPaneEmpty() {
  return <NoChatSelected />;
}

/** `laneId` is the code of a member company taken from a returned row; `conn` and `chatKey` are that row's own values. The company's gate and connect state decide what is drawn. */
export function MessagesPane({ laneId, laneName, conn, chatKey, backHref }: { laneId: string; laneName: string; conn: string; chatKey: string; backHref: string }) {
  const own = hrefFor(laneId, chatKey, null, conn);
  return (
    <>
      <div data-testid="group-chat-pane-top" className="hidden shrink-0 justify-end pb-1 lg:flex">
        <Link href={own} data-testid="chat-open-in-company" className="text-small text-muted-foreground underline underline-offset-2 hover:text-foreground">
          Open in {laneName}
        </Link>
      </div>
      <ModuleGate module="messages" params={Promise.resolve({ laneId })}>
        {/* The live provider mounts once per company (not per chat: a chat click must not start it again) and `expectLists` is on with nothing reported: it never posts "seen", because the group list does not report which lists it read (the unread dots of
            accounts and chats the person has not looked at stay). It still follows the company's own activity row for new messages of the open chat. */}
        <MessagesLiveProvider key={laneId} laneId={laneId} expectLists>
          <Suspense key={`${conn}:${chatKey}`} fallback={<ConversationSkeleton />}>
            <PaneBody laneId={laneId} conn={conn} chatKey={chatKey} backHref={backHref} />
          </Suspense>
        </MessagesLiveProvider>
      </ModuleGate>
    </>
  );
}

async function PaneBody({ laneId, conn, chatKey, backHref }: { laneId: string; conn: string; chatKey: string; backHref: string }) {
  const state = await messagesState(laneId);
  // The same two answers the company's page gives: a connect state that needs action is the company page's card, so here only a plain line that leads there.
  if (state.kind !== "connected") {
    return (
      <div className="flex flex-col gap-2">
        <PhoneBack href={backHref} />
        <p data-testid="group-chat-pane-state" className="rounded-card border border-border p-4 text-body text-muted-foreground">
          Teams needs attention for this company. Open it to continue.
        </p>
      </div>
    );
  }
  return (
    <ChatsWorkspace laneId={laneId} state={state} searchParams={Promise.resolve({ conn, chat: chatKey })} backHref={backHref} />
  );
}

/**
 * T-401: the same pane on the group's one Messages page, where the list is the layout's and this is the right pane only: the company page's own screen scope around `MessagesPane` (the scope reads the address for which chat has the screen).
 * `laneId`, `conn` and `chatKey` come from a row the reads returned, as above.
 */
export function MessagesPaneAlone(props: { laneId: string; laneName: string; conn: string; chatKey: string; backHref: string }) {
  return (
    <MessagesScope chatConns={[props.conn]} accountIds={[]} laneId={props.laneId} className="flex min-h-0 min-w-0 flex-col p-3 sm:p-4">
      <MessagesPane {...props} />
    </MessagesScope>
  );
}
