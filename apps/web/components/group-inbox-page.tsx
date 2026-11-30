// Group Inbox (T-313, docs/specs/group-view.md 11.2): the mail of each member company's own Inbox page, merged newest first, on `/group/inbox?filter=&view=&c.<CODE>=`. Server components. The page gives the
// already-started reads (`readInbox`: the company Inbox page's own `inboxFor`, or `waitingFor` for "Still waiting", once per member with that member's own cursor); this waits for all of them, merges with
// the pure `mergeInbox` and draws the SAME row the company Inbox draws (components/inbox-row.tsx) with a company chip. A row is a link to that message in ITS company (`/{lane}/inbox/{id}`): reading the
// message (live, from its own provider), replying and everything else stay there. Here: no body is read, no Reply, no mark-read, no script, no action. Subjects and sender names are untrusted text
// (rule 9): drawn as text, never stored or logged. Per company: a company that hides Mail, was refused, or whose role has no mail view is absent and unnamed; one that could not be read says so, with a link into it.
import Link from "next/link";
import { Suspense } from "react";
import { Badge, cn, EmptyState, GROUP_BASE, laneHref } from "@nichols/ui";
import { settled, type InboxLaneRead, type InboxRead, type LaneResult } from "@/lib/group-home";
import { chipLabel, cursorKeyOf, mergeInbox, type Company, type InboxLane, type MergedInboxRow, type NextCursor } from "@/lib/group-merge";
import { freshWindowText } from "@/lib/fresh-window";
import { InboxListRow, inboxWhen } from "./inbox-row";
import { CardSkeleton } from "./page-skeleton";
import { LaneNotice } from "./group-home-attention";

const BASE = `${GROUP_BASE}/inbox`;
const FILTERS = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "important", label: "Important" },
] as const;
const PILL = "rounded-full border px-4 py-1.5 text-body font-medium transition-colors";
const NOTICE_LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";

/** The whole page below the header. The filters need only the address, so they are drawn at once; the list streams in behind them. */
export function GroupInbox({ read }: { read: InboxRead }) {
  return (
    <div data-testid="group-inbox" className="flex flex-col gap-4">
      <nav aria-label="Filter mail" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const current = !read.waiting && read.filter === f.key;
          return (
            <Link key={f.key} href={f.key === "all" ? BASE : `${BASE}?filter=${f.key}`} aria-current={current ? "page" : undefined} className={cn(PILL, current ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted")}>
              {f.label}
            </Link>
          );
        })}
        <Link href={`${BASE}?view=waiting`} aria-current={read.waiting ? "page" : undefined} className={cn(PILL, read.waiting ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted")}>
          Still waiting
        </Link>
      </nav>
      <Suspense fallback={<CardSkeleton />}>
        <GroupInboxBody read={read} />
      </Suspense>
    </div>
  );
}

/** The value of one company's cursor in the address: `<before>|<id>` or `end`; nothing for "its first page". */
const cursorValue = (c: NextCursor): string | null => (c === null ? null : c === "end" ? "end" : `${c.before}|${c.id}`);

export async function GroupInboxBody({ read }: { read: InboxRead }) {
  const all: LaneResult<InboxLaneRead>[] = await settled(read.results);
  // Names are told apart by code only among the companies that are drawn (a hidden or refused company is never part of a label).
  const companies: Company[] = all.filter((r) => r.state === "ok" || r.state === "unavailable").map(({ laneId, laneName }) => ({ laneId, laneName }));
  const lanes: InboxLane[] = [];
  const notices: Company[] = [];
  // The "Still waiting" window: the smallest across the companies that show rows (one with none, e.g. a role without the mail view, does not set it); only when none has rows, across all that answered.
  const windows: { hours: number; rows: number }[] = [];
  const older = new Set<string>(); // companies whose read failed on a page that was already reading older mail: their notice says so
  for (const r of all) {
    if (r.state === "unavailable") {
      notices.push(r); // could not be asked at all: a line of its own, in group order
      // H1: the company's read threw, but the cursor it was GIVEN (validated by the reader) survives, so the next link carries it unchanged and nothing it already showed comes back.
      const given = read.given[r.laneId] ?? null;
      if (given === "end") lanes.push({ laneId: r.laneId, laneName: r.laneName, rows: [], since: null, next: null, ended: true });
      else {
        if (given !== null) older.add(r.laneId);
        lanes.push({ laneId: r.laneId, laneName: r.laneName, rows: [], since: given, next: null, failed: true });
      }
    }
    if (r.state !== "ok") continue; // hidden or refused: nothing is drawn for it, not even a line
    const v = r.value;
    if (v.kind === "ended") lanes.push({ laneId: r.laneId, laneName: r.laneName, rows: [], since: null, next: null, ended: true });
    else if (v.kind === "waiting") {
      if (v.view.unavailable) notices.push(r);
      else windows.push({ hours: v.view.freshHours, rows: v.view.rows.length });
      lanes.push({ laneId: r.laneId, laneName: r.laneName, rows: v.view.rows, since: null, next: null });
    } else {
      if (v.view.unavailable) {
        notices.push(r);
        if (v.since !== null) older.add(r.laneId);
      }
      lanes.push({ laneId: r.laneId, laneName: r.laneName, rows: v.view.rows, since: v.since, next: v.view.next, ...(v.view.unavailable ? { failed: true as const } : {}) });
    }
  }
  const withRows = windows.filter((w) => w.rows > 0);
  const freshHours = (withRows.length > 0 ? withRows : windows).reduce<number | null>((m, w) => (m === null ? w.hours : Math.min(m, w.hours)), null);
  if (all.every((r) => r.state === "hidden" || r.state === "no_access")) return <EmptyState title="No mail to show" description="No company shows mail to you here." />;
  // "Still waiting" has no paging (the company page lists every waiting thread): no limit and no cursors.
  const merged = mergeInbox(lanes, read.waiting ? Number.MAX_SAFE_INTEGER : read.pageSize);
  const href = (key: string, id: string) => `${laneHref(key, "inbox")}/${encodeURIComponent(id)}`;
  // The next page: the filter and, per company in group order, ITS cursor (a key is written only for a company of the group).
  const olderHref = () => {
    const q = new URLSearchParams();
    if (read.filter !== "all") q.set("filter", read.filter);
    for (const c of companies) {
      const v = cursorValue(merged.next.find((n) => n.laneId === c.laneId)?.cursor ?? null);
      if (v !== null) q.set(cursorKeyOf(c.laneId), v);
    }
    return `${BASE}?${q.toString()}`;
  };
  const rows: MergedInboxRow[] = merged.rows;
  return (
    <>
      {read.waiting && freshHours !== null ? (
        <p data-testid="inbox-waiting-note" className="text-body text-muted-foreground">
          Threads that still need you, with no new message in the last {freshWindowText(freshHours)}. Newest first.
        </p>
      ) : null}
      {notices.length > 0 ? (
        <div data-testid="group-inbox-notices" className="flex flex-col gap-1">
          {notices.map((n) => (
            <LaneNotice key={n.laneId} company={chipLabel(n, companies)} testId="group-lane-notice">
              {older.has(n.laneId) ? "older mail could not be loaded." : "mail could not be loaded."} Reload in a minute.{" "}
              <Link href={laneHref(n.laneId, "inbox")} className={NOTICE_LINK}>
                Open its Inbox
              </Link>
            </LaneNotice>
          ))}
        </div>
      ) : null}
      {rows.length === 0 ? (
        notices.length === 0 ? (
          <EmptyState title={read.waiting ? "Nothing older is waiting" : read.filter === "all" ? "No mail to show" : `No ${read.filter} mail`} description={read.waiting ? "Older threads that need a reply show here." : "Mail appears here once a mailbox is connected and synced."} />
        ) : null
      ) : (
        <section aria-label="Messages" className="overflow-hidden rounded-card border border-border bg-card">
          <ul data-testid="group-inbox-list" className="divide-y divide-border">
            {rows.map(({ company, row }) => (
              <InboxListRow
                key={`${company.laneId}:${row.messageId}`}
                row={row}
                href={href(company.laneId, row.messageId)}
                when={inboxWhen(row.receivedAt, read.now)}
                chip={
                  <Badge variant="outline" data-testid="inbox-company-chip" data-lane={company.laneId} className="max-w-full shrink-0 whitespace-normal text-left">
                    {chipLabel(company, companies)}
                  </Badge>
                }
              />
            ))}
          </ul>
        </section>
      )}
      {!read.waiting && merged.more ? (
        <div className="flex justify-center">
          <Link data-testid="group-inbox-older" className="rounded-control border border-border bg-card px-4 py-2 text-body font-medium hover:bg-muted" href={olderHref()}>
            Older messages
          </Link>
        </div>
      ) : null}
    </>
  );
}
