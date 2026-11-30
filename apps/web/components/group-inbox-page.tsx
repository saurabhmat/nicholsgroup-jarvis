// Group Inbox (T-313, docs/specs/group-view.md 11.2): the mail of each member company's own Inbox page, merged newest first, on `/group/inbox?filter=&view=&c.<CODE>=`. Server components. The page gives the
// already-started reads (`readInbox`: the company Inbox page's own `inboxFor`, or `waitingFor` for "Still waiting", once per member with that member's own cursor); this waits for all of them, merges with
// the pure `mergeInbox` and draws the SAME row the company Inbox draws (components/inbox-row.tsx) with a company chip. A row is a link to that message in ITS company (`/{lane}/inbox/{id}`): reading the
// message (live, from its own provider), replying and everything else stay there. Here: no body is read, no Reply, no mark-read, no script, no action. Subjects and sender names are untrusted text
// (rule 9): drawn as text, never stored or logged. Per company: a company that hides Mail, was refused, or whose role has no mail view is absent and unnamed; one that could not be read says so, with a link into it.
import Link from "next/link";
import { Suspense } from "react";
import { Badge, cn, EmptyState, GROUP_BASE, laneHref } from "@nichols/ui";
import { settled, type InboxLaneRead, type InboxRead, type LaneResult } from "@/lib/group-home";
import { choiceHolds, chipLabel, inboxAddress, makeUpOf, mergeInbox, type Company, type InboxLane, type MakeUpLane, type MergedInboxRow, type NextCursor } from "@/lib/group-merge";
import type { MailboxTag, RowSource } from "@/lib/inbox";
import { freshWindowText } from "@/lib/fresh-window";
import { InboxListRow, inboxWhen } from "./inbox-row";
import { CardSkeleton } from "./page-skeleton";
import { LaneNotice } from "./group-lane-notice";

const BASE = `${GROUP_BASE}/inbox`;
const FILTERS = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "important", label: "Important" },
] as const;
const PILL = "rounded-full border px-4 py-1.5 text-body font-medium transition-colors";
const NOTICE_LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";

/** The filter tabs. They carry the company and mailbox choice that HOLDS (looked up by the body once the companies have answered), never an address value. */
function FilterTabs({ read, company, mailbox }: { read: InboxRead; company: string | null; mailbox: string | null }) {
  const tab = (active: boolean) => cn(PILL, active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted");
  return (
    <nav aria-label="Filter mail" className="flex flex-wrap gap-2">
      {FILTERS.map((f) => {
        const current = !read.waiting && read.filter === f.key;
        return (
          <Link key={f.key} href={inboxAddress(BASE, { filter: f.key, company, mailbox })} aria-current={current ? "page" : undefined} className={tab(current)}>
            {f.label}
          </Link>
        );
      })}
      <Link href={`${BASE}?view=waiting`} aria-current={read.waiting ? "page" : undefined} className={tab(read.waiting)}>
        Still waiting
      </Link>
    </nav>
  );
}

/**
 * The whole page below the header. With no company named in the address there is nothing to carry, so the filters need only the address and are drawn at once; the list streams in behind them. With a company
 * named, which choice holds (and so what the tabs' links carry) is only known once the companies have answered, so the body draws the tabs: nothing from the address is written into a link before it was looked up.
 */
export function GroupInbox({ read }: { read: InboxRead }) {
  return (
    <div data-testid="group-inbox" className="flex flex-col gap-4">
      {read.company === null ? <FilterTabs read={read} company={null} mailbox={null} /> : null}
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
  // T-327: the company the address chose counts only when its own read says it shows mail to this person (the reader already read every company otherwise). `read.company` is a member's own code.
  const chosenResult = read.company === null ? undefined : all.find((r) => r.laneId === read.company);
  const company = chosenResult && choiceHolds(chosenResult) ? chosenResult.laneId : null;
  const chosenView = chosenResult && company !== null && chosenResult.state === "ok" && chosenResult.value.kind === "list" ? chosenResult.value.view : undefined;
  const mailbox = chosenView?.chosen ?? null; // accepted by the loader: one of the caller's own mailboxes of that company
  /** What each drawn company offers the chips: its own mailboxes, and whether it shows mail at all (rows, mailboxes, or a notice of its own). */
  type Offer = { company: Company; mailboxes: readonly MailboxTag[]; mail: boolean; labelled: boolean; list: boolean };
  const offers: Offer[] = [];
  const offer = (c: Company, o: Partial<Omit<Offer, "company">>) => offers.push({ company: { laneId: c.laneId, laneName: c.laneName }, mailboxes: [], mail: false, labelled: false, list: false, ...o });
  const lanes: InboxLane[] = [];
  const notices: Company[] = [];
  // The "Still waiting" window: the smallest across the companies that show rows (one with none, e.g. a role without the mail view, does not set it); only when none has rows, across all that answered.
  const windows: { hours: number; rows: number }[] = [];
  const older = new Set<string>(); // companies whose read failed on a page that was already reading older mail: their notice says so
  for (const r of all) {
    // A company other than the chosen one was never asked for its list: a failed read of it draws nothing (no notice, no chip, no cursor).
    if (r.state === "unavailable" && company !== null && r.laneId !== company) continue;
    if (r.state === "unavailable") {
      offer(r, { mail: true });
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
    if (v.kind === "other") {
      // Another company is chosen: this one's list was not read; only its mailboxes, for the chips.
      offer(r, { mailboxes: v.mailboxes ?? [], mail: (v.mailboxes?.length ?? 0) > 0 });
      continue;
    }
    // An ended company (older mail used up) is offered by its own Coverage like any other: it shows mail only if that lists a mailbox of the caller (none: no chip, not counted, not named).
    if (v.kind === "ended") offer(r, { mailboxes: v.mailboxes ?? [], mail: (v.mailboxes?.length ?? 0) > 0, list: true });
    else if (v.kind === "list") offer(r, { mailboxes: v.view.mailboxes ?? [], mail: v.view.unavailable === true || v.view.rows.length > 0 || (v.view.mailboxes?.length ?? 0) > 0, labelled: v.view.labelled === true, list: true });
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
  // The next page: the filter, the choice that holds and, per drawn company in group order, ITS cursor (a key is written only for a company of the group).
  const olderHref = () =>
    inboxAddress(BASE, {
      filter: read.filter,
      company,
      mailbox,
      cursors: lanes.flatMap((l) => {
        const v = cursorValue(merged.next.find((n) => n.laneId === l.laneId)?.cursor ?? null);
        return v === null ? [] : [{ laneId: l.laneId, value: v }];
      }),
    });
  // T-327: every row names its mailbox when the person has more than one across the companies they see mail in, or by a company's own rule (a non-Google mailbox); with one mailbox the rows are as they were.
  const mailboxCount = offers.reduce((n, o) => n + o.mailboxes.length, 0);
  const labelRows = mailboxCount > 1 || offers.some((o) => o.labelled);
  // A row of a company that lists mailboxes but whose own mailbox Coverage does not list (disconnected, or a second connection of one address) is named as such. A company whose Coverage failed (or lists
  // nothing) knows no mailbox at all: its rows stay unlabelled and the make-up line is not drawn (nothing can be said exactly).
  const listed = new Set(offers.filter((o) => o.mailboxes.length > 0).map((o) => o.company.laneId));
  const gone: RowSource = { provider: "none", label: "Mailbox no longer connected", openLabel: "", openUrl: null };
  const rows: MergedInboxRow[] = !labelRows
    ? merged.rows.map(({ company: c, row }) => ({ company: c, row: { ...row, source: undefined } }))
    : read.waiting
      ? merged.rows
      : merged.rows.map(({ company: c, row }) => (row.source || row.connectionId || !listed.has(c.laneId) ? { company: c, row } : { company: c, row: { ...row, source: gone } }));
  const scoped = (o: { mailboxes: readonly MailboxTag[] }): readonly MailboxTag[] => (mailbox ? o.mailboxes.filter((m) => m.connectionId === mailbox) : o.mailboxes);
  const makeUp = read.waiting ? null : makeUpOf(rows, offers.filter((o) => o.list).map((o): MakeUpLane => ({ ...o.company, mailboxes: scoped(o) })));
  const firstScreen = lanes.every((l) => l.since === null);
  const companyChips = read.waiting ? [] : offers.filter((o) => o.mail).map((o) => o.company);
  const mailboxGroups = read.waiting ? [] : offers.filter((o) => o.mailboxes.length >= 2 && (company === null || o.company.laneId === company));
  const tab = (active: boolean) => cn(PILL, active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted");
  return (
    <>
      {read.company !== null ? <FilterTabs read={read} company={company} mailbox={mailbox} /> : null}
      {companyChips.length >= 2 ? (
        <nav aria-label="Company" data-testid="group-inbox-company-chips" className="flex flex-wrap gap-2">
          <Link href={inboxAddress(BASE, { filter: read.filter })} aria-current={company === null ? "page" : undefined} className={tab(company === null)}>
            All
          </Link>
          {companyChips.map((c) => (
            <Link key={c.laneId} data-testid="group-inbox-company-chip" data-lane={c.laneId} href={inboxAddress(BASE, { filter: read.filter, company: c.laneId })} aria-current={company === c.laneId ? "page" : undefined} className={cn(tab(company === c.laneId), "max-w-full whitespace-normal text-left [overflow-wrap:anywhere]")}>
              {chipLabel(c, companies)}
            </Link>
          ))}
        </nav>
      ) : null}
      {mailboxGroups.map((o) => (
        <nav key={o.company.laneId} aria-label={`Mailboxes of ${chipLabel(o.company, companies)}`} data-testid="group-inbox-mailbox-chips" data-lane={o.company.laneId} className="flex flex-wrap items-center gap-2">
          <span className="text-small text-muted-foreground">{chipLabel(o.company, companies)}:</span>
          {company === o.company.laneId ? (
            <Link href={inboxAddress(BASE, { filter: read.filter, company: o.company.laneId })} aria-current={mailbox === null ? "page" : undefined} className={tab(mailbox === null)}>
              All
            </Link>
          ) : null}
          {o.mailboxes.map((m) => (
            <Link key={m.connectionId} data-testid="group-inbox-mailbox-chip" data-connection={m.connectionId} href={inboxAddress(BASE, { filter: read.filter, company: o.company.laneId, mailbox: m.connectionId })} aria-current={company === o.company.laneId && mailbox === m.connectionId ? "page" : undefined} className={cn(tab(company === o.company.laneId && mailbox === m.connectionId), "max-w-full whitespace-normal text-left [overflow-wrap:anywhere]")}>
              {m.account}
            </Link>
          ))}
        </nav>
      ))}
      {makeUp ? (
        <p data-testid="group-inbox-makeup" className="text-body text-muted-foreground [overflow-wrap:anywhere]">
          {firstScreen ? `The ${makeUp.shown} newest${read.filter === "all" ? "" : ` ${read.filter}`}` : `These ${makeUp.shown}`} across {makeUp.mailboxes} mailboxes:{" "}
          {[...makeUp.parts.map((p) => `${p.account} (${chipLabel(p.company, companies)}) ${p.count === 0 ? "none on this screen" : p.count}`), ...(makeUp.unlisted > 0 ? [`${makeUp.unlisted} from a mailbox that is no longer connected`] : [])].join(", ")}
        </p>
      ) : null}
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
