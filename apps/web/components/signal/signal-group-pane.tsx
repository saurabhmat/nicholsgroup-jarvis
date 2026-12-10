// The open Signal conversation on the right of the group Messages page (T-401; Saurabh, Dec 10, 2026; D-126 (b)): the company page's OWN parts, drawn for the company of the ROW (a member's code taken from a row the group's
// Signal read returned, never from the address): its lane check and Signal settings (lib/signal-texts.ts, the same read as the company page, with `surface: "group"` so `show_in_company: false` does not hide it here), the
// messages (`SignalConversation`), the composer with every gate exactly as the company page draws it (`SignalSendSlot`, gates from `signalSendViewsFor`, for the owner of the connection only), the live updates and the read marker
// of the open conversation. Only the addresses are the group's: where "back" and "Load earlier" go, and where the authenticator step comes back to (`returnTo`, the group page with this conversation open).
// Nothing of a message is stored, cached across requests or logged here; message text is untrusted and drawn as text by those parts.
import Link from "next/link";
import { EmptyState, laneHref } from "@nichols/ui";
import { signalPageFor } from "@/lib/signal-texts-real";
import { signalSendViewsFor } from "@/lib/signal-send-real";
import type { SignalSendView } from "@/lib/signal-send-gates";
import { SIGNAL_PAGE_TEXT } from "@/lib/signal-texts-text";
import { SignalConversation } from "./signal-conversation";
import { SignalLive, SignalReadMarker } from "./signal-live";
import { SignalSendSlot } from "./signal-send-slot";

/** `laneId` is a member's code from a returned Signal row and `conversationId` that row's id; `listHref` is the group list's address (a phone's back arrow); `openHref` the address of this conversation (`pages` is added to it). */
export async function SignalGroupPane({ laneId, laneName, conversationId, pages, listHref, openHref }: { laneId: string; laneName: string; conversationId: string; pages: unknown; listHref: string; openHref: string }) {
  const view = await signalPageFor(laneId, { conv: conversationId, pages }, "group");
  const top = (
    <div className="hidden shrink-0 justify-end px-4 pt-2 lg:flex">
      <Link href={`${laneHref(laneId, "texts")}?conv=${conversationId}`} data-testid="signal-open-in-company" className="text-small text-muted-foreground underline underline-offset-2 hover:text-foreground">
        Open in {laneName}
      </Link>
    </div>
  );
  if (view.kind !== "linked" || view.open === null) {
    return (
      <div data-testid="signal-group-pane-state" className="flex flex-col gap-2 p-4">
        <Link href={listHref} prefetch={false} aria-label={SIGNAL_PAGE_TEXT.backToList} className="inline-flex min-h-11 min-w-11 items-center text-primary lg:hidden">
          <span aria-hidden>←</span>
        </Link>
        <EmptyState title={view.kind === "linked" ? SIGNAL_PAGE_TEXT.conversationMissing : SIGNAL_PAGE_TEXT.unavailable} />
      </div>
    );
  }
  const { open } = view;
  const sends = await signalSendViewsFor(laneId, view.send).catch((): Record<string, SignalSendView> => ({})); // a failed read draws no composer
  const row = view.conversations.find((c) => c.id === open.id);
  const newestIncoming = [...open.messages].reverse().find((m) => !m.fromSelf)?.at ?? null;
  const sep = openHref.includes("?") ? "&" : "?";
  return (
    <div data-testid="signal-group-pane" className="flex min-h-0 min-w-0 flex-col">
      {top}
      <SignalConversation laneId={laneId} open={open} links={{ back: listHref, earlier: (n) => `${openHref}${sep}pages=${n}` }} />
      {row ? <SignalSendSlot laneId={laneId} conversationId={open.id} view={sends[row.connectionId]} returnTo={openHref} /> : null}
      <SignalLive laneId={laneId} conversationId={open.id} stamp={view.stamp} />
      {row?.unread && newestIncoming !== null ? <SignalReadMarker laneId={laneId} conversationId={open.id} readThrough={newestIncoming} /> : null}
    </div>
  );
}
