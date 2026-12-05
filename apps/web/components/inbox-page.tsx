// Inbox (T-202): the lane's synced mail, metadata only, newest first, with All / Unread / Important and paging. A row
// opens the message, whose text is read live from its own provider (message-page.tsx). Nothing is changed in the mailbox (read-only).
// T-260: a viewer with a Microsoft mailbox sees Google and Microsoft mail together, each row with its provider and account and "Open in Gmail" / "Open in Outlook".
import Link from "next/link";
import { cache, Suspense } from "react";
import { Alert, AlertDescription, AlertTitle, EmptyState, laneHref } from "@nichols/ui";
import { guards } from "@/lib/guards";
import { inboxFor, isWaitingView, waitingFor, type InboxFilter, type InboxView, type WaitingView } from "@/lib/inbox";
import { loadLane } from "@/lib/lane-page";
import { freshWindowText } from "@/lib/fresh-window";
import { InboxListRow as Row, inboxWhen as when } from "./inbox-row";
import { SelectableRowLink } from "./selectable-row-link";
import { CardSkeleton } from "./page-skeleton";
import { timed } from "@/lib/timed";

const FILTER_LABEL: Record<InboxFilter, string> = { all: "All", unread: "Unread", important: "Important" };
type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type InboxData = { now: Date; waiting: WaitingView | null; view: InboxView | null };

/**
 * The page's reads, once per request (React cache: the key is the lane and the searchParams promise, which the route page and the list share). T-276: the
 * route page STARTS this (startInbox) beside the module gate, so the mail query no longer waits for the gate's two reads; the list below awaits it, and it
 * is rendered only after the gate and the lane check have answered. Every read still goes through the guards' lane check first (`inboxFor` / `waitingFor`
 * call requireLane), and the clock is read only after the request is known (guards() waits for it).
 */
const inboxData = cache(async (laneId: string, searchParams: SearchParams): Promise<InboxData> => {
  const params = await searchParams;
  const g = await guards();
  const now = new Date();
  // T-240: ?view=waiting lists the older threads Home counts as "Still waiting" (same ranking, metadata only).
  if (isWaitingView(params)) return { now, view: null, waiting: await timed("load.inbox_waiting", async () => waitingFor(g, laneId, now)) };
  return { now, waiting: null, view: await timed("load.inbox", async () => inboxFor(g, laneId, params)) };
});

/** Called by the route page before it returns the gate: begins the reads. A failure is not reported here (the list awaits the same promise and reports it); the no-op catch only prevents an unhandled rejection if the gate redirects first. */
export function startInbox(params: Promise<{ laneId: string }>, searchParams: SearchParams): void {
  void params.then((p) => inboxData(p.laneId, searchParams)).catch(() => undefined);
}

export async function InboxPage({ params, searchParams }: { params: Promise<{ laneId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lane = await loadLane((await params).laneId);
  // T-349: the header ("Mail") is the layout's; this is the list only. The lane is still verified here (a refused lane is a 404).
  return (
    <div className="flex min-w-0 flex-col">
      <Suspense fallback={<CardSkeleton />}>
        <InboxList laneId={lane.laneId} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function InboxList({ laneId, searchParams }: { laneId: string; searchParams: SearchParams }) {
  const { now, waiting, view } = await inboxData(laneId, searchParams);
  const base = laneHref(laneId, "inbox");
  // T-349: a row opens its mail beside the list and keeps the list's query (filter, mailbox, view); the cursor is not kept.
  const rowHref = (id: string, query: string) => `${base}/${encodeURIComponent(id)}${query === "" ? "" : `?${query}`}`;
  if (waiting) {
    return (
      <>
        <p data-testid="inbox-waiting-note" className="px-4 pt-3 text-body text-muted-foreground sm:px-5">Threads that still need you, with no new message in the last {freshWindowText(waiting.freshHours)}. Newest first.</p>
        {waiting.unavailable ? (
          <Alert variant="alert">
            <AlertTitle>Mail could not be loaded</AlertTitle>
            <AlertDescription>Reload the page in a minute. If it keeps happening, check Settings → Connections.</AlertDescription>
          </Alert>
        ) : waiting.rows.length === 0 ? (
          <EmptyState title="Nothing older is waiting" description="Older threads that need a reply show here." />
        ) : (
          <section aria-label="Mail">
            <ul data-testid="inbox-list" className="divide-y divide-border">
              {waiting.rows.map((r) => (
                <Row key={r.messageId} row={r} href={rowHref(r.messageId, "view=waiting")} when={when(r.receivedAt, now)} Anchor={SelectableRowLink} />
              ))}
            </ul>
          </section>
        )}
      </>
    );
  }
  if (!view) return null;
  // T-328: the mailbox the list was narrowed to (accepted by the loader against the caller's own mailboxes; anything else was ignored) is kept by the tabs and by paging.
  const mailbox = view.chosen ?? null;
  const addressOf = (f: InboxFilter, box: string | null, extra: Record<string, string> = {}) => {
    const q = new URLSearchParams({ ...(f === "all" ? {} : { filter: f }), ...(box ? { mailbox: box } : {}), ...extra }).toString();
    return q === "" ? base : `${base}?${q}`;
  };
  const listQuery = new URLSearchParams({ ...(view.filter === "all" ? {} : { filter: view.filter }), ...(mailbox ? { mailbox } : {}) }).toString();
  return (
    <>
      {view.unavailable ? (
        <div className="p-4">
          <Alert variant="alert">
            <AlertTitle>Mail could not be loaded</AlertTitle>
            <AlertDescription>Reload the page in a minute. If it keeps happening, check Settings → Connections.</AlertDescription>
          </Alert>
        </div>
      ) : view.rows.length === 0 ? (
        <EmptyState
          title={view.filter === "all" ? "No mail to show" : `No ${FILTER_LABEL[view.filter].toLowerCase()} mail`}
          description="Mail appears here once a mailbox is connected and synced, and only for roles that include mail."
        />
      ) : (
        <section aria-label="Mail">
          <ul data-testid="inbox-list" className="divide-y divide-border">
            {view.rows.map((r) => (
              <Row key={r.messageId} row={r} href={rowHref(r.messageId, listQuery)} when={when(r.receivedAt, now)} Anchor={SelectableRowLink} />
            ))}
          </ul>
        </section>
      )}
      {view.next ? (
        <div className="flex justify-center border-t border-border p-3">
          <Link
            className="rounded-control border border-border bg-card px-4 py-2 text-body font-medium hover:bg-muted"
            href={addressOf(view.filter, mailbox, { before: view.next.before, bid: view.next.id })}
          >
            Older messages
          </Link>
        </div>
      ) : null}
    </>
  );
}
