// Home briefing sections (T-231a): Today's calendar, the 7-day look-ahead (collapsed under it, T-234) and the attention list, from synced metadata only.
// Coverage moved to Settings -> Connections (coverage-list.tsx) and the Money card was removed from Home (T-234 part 1).
// Home shows every time in America/New_York (the page passes it); an event's own zone is added when its clock differs. Declined and cancelled events
// never show; clashes, back-to-backs and unanswered invitations are flagged.
import Link from "next/link";
import { EmptyState, laneHref, PageSection } from "@nichols/ui";
import { DisclosureFooter } from "./collapsible-section";
import { ReplyAction } from "./reply-action";
import { AttentionRow, LookAheadRow, TodayEventRow } from "./attention-rows";
import { aheadSummaryText, type AttentionNote, type NotableEvent, type SourceTag } from "@nichols/briefing/domain";
import type { BriefingView, CalendarSection, MailSection } from "@/lib/briefing";

export function TodayCalendar({ calendar, tz, now }: { calendar: CalendarSection; tz: string; now: Date }) {
  if (!calendar.access) {
    return calendar.unavailable ? (
      <EmptyState title="Calendar could not be read" description="Reload in a minute. Settings → Connections shows the last sync." className="border-0 bg-transparent px-0 py-6" />
    ) : (
      <EmptyState title="No calendar to show" description="Your role in this company does not include the calendar." className="border-0 bg-transparent px-0 py-6" />
    );
  }
  if (calendar.today.length === 0) return <p className="text-body text-muted-foreground">Nothing scheduled today.</p>;
  const owners = new Set(calendar.owners);
  const known = new Map(Object.entries(calendar.knownNames ?? {}));
  return (
    <ul data-testid="today-calendar" className="flex flex-col divide-y divide-border">
      {calendar.today.map((e) => (
        <TodayEventRow key={e.key} e={e} owners={owners} known={known} sourceOf={calendar.sourceOf} tz={tz} now={now} />
      ))}
    </ul>
  );
}

export function LookAhead({ events, tz, sources }: { events: NotableEvent[]; tz: string; sources?: Record<string, SourceTag> | undefined }) {
  if (events.length === 0) return <p className="text-body text-muted-foreground">Nothing notable in the next 7 days (no holidays, external meetings or open invitations).</p>;
  return (
    <ul data-testid="look-ahead" className="flex flex-col divide-y divide-border">
      {events.map((e) => (
        <LookAheadRow key={e.key} e={e} tz={tz} sources={sources} />
      ))}
    </ul>
  );
}

/** IANA names of US Eastern time: the Today note says "Eastern time" for all of them. */
const EASTERN_ZONES: ReadonlySet<string> = new Set(["America/New_York", "US/Eastern"]);

/** Right column of row 1: Today's calendar, with "Next 7 days" collapsed below it (one-line summary in its header; expands on click). */
export function CalendarSections({ view, now }: { view: BriefingView; now: Date }) {
  const c = view.calendar;
  const summary = c.access && c.aheadSummary ? aheadSummaryText(c.aheadSummary).replace(", ", " \u00b7 ") : undefined;
  return (
    <PageSection title="Today" ariaLabel="Today's calendar" note={EASTERN_ZONES.has(view.viewerTz) ? "Eastern time" : `Times in ${view.viewerTz.replace(/_/g, " ")}`}>
      <TodayCalendar calendar={view.calendar} tz={view.viewerTz} now={now} />
      <DisclosureFooter title="Next 7 days" testId="next-7-days" persistId="next-7-days" {...(summary ? { note: summary } : {})}>
        {c.access ? <LookAhead events={c.ahead} tz={view.viewerTz} sources={c.sourceOf} /> : <p className="text-body text-muted-foreground">No calendar to look ahead in. See Settings → Connections.</p>}
      </DisclosureFooter>
    </PageSection>
  );
}

/** T-240: "Still waiting: N older threads", a link to the Inbox's waiting view; nothing at 0. */
export function StillWaiting({ laneId, count }: { laneId: string; count: number }) {
  if (count <= 0) return null;
  return (
    <Link href={`${laneHref(laneId, "inbox")}?view=waiting`} data-testid="attention-still-waiting" className="self-start py-1 text-small text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center">
      Still waiting: {count} older {count === 1 ? "thread" : "threads"} <span aria-hidden>{"\u2192"}</span>
    </Link>
  );
}

/**
 * "Needs your attention" rows (T-234 part 2, T-235 part 2: scannable). Line 1: initials avatar (decorative), sender name (semibold),
 * company or domain (muted), age right-aligned (`<time>`, full date in the title). Line 2: subject, one line with an ellipsis
 * (figures masked, rule 7). Line 3: the AI's "why it matters -> next step", only when today's briefing has it. Then at most two
 * chips and, only when the lane has several mailboxes, "to <mailbox>". Actions on the right, vertically centred (stacked under
 * the text on a phone, 44 px targets): Reply (the owner's drawer, T-234 part 3; a link to the thread for other roles) and Open
 * (the thread in Jarvis, never a Google page).
 *
 * The whole row opens the thread with the "stretched link" pattern, not a button holding buttons: Open's ::after covers the row
 * and Reply sits above it (`relative z-[1]`). The keyboard path is Tab: Reply, then Open. The Reply drawer is portaled to
 * <body>, so it is outside the row. Hover background on desktop only.
 *
 * Footer: "View all in Inbox · N need attention ->" where N = the items the rules ranked (the rows shown plus `mail.more`), i.e.
 * the threads that currently need attention, not the Inbox size. It links to the plain Inbox: the Inbox filters are
 * All / Unread / Priority, none of which is "needs attention", so a filtered link would show a different list than N.
 *
 * Tooltips: the row is covered by the Open link's ::after, so a `title` on the subject or the age is never reached by the
 * pointer; they are dropped. The full subject is in Open's aria-label, the full sender address is sr-only text, and the age
 * reads "3h ago" to screen readers. Focus: the ::after carries the ring plus a transparent outline, which Windows High Contrast
 * (forced-colors) paints, so the focus stays visible there. The divider lines sit on the <li> (no horizontal bleed); only the
 * hover ground and the focus ring bleed 8 px each side, into the card padding.
 */
export function AttentionSection({ laneId, mail, now, notes, replies, canReply = false, microsoftReply, tz = "America/New_York" }: { laneId: string; mail: MailSection; now: Date; notes?: Map<string, AttentionNote>; replies?: Map<string, string>; canReply?: boolean; microsoftReply?: ReadonlySet<string>; tz?: string }) {
  if (!mail.access) {
    return mail.unavailable ? (
      <EmptyState title="Mail could not be read" description="Reload in a minute. Settings → Connections shows the last sync." className="border-0 bg-transparent px-0 py-6" />
    ) : (
      <EmptyState title="No mail to show" description="Your role in this company does not include mail." className="border-0 bg-transparent px-0 py-6" />
    );
  }
  const stillWaiting = <StillWaiting laneId={laneId} count={mail.stillWaiting.length} />;
  if (mail.attention.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-body text-muted-foreground">Nothing new needs you in the mail that was read (newsletters, calendar invitations, auto-replies, codes and automated alerts are left out). Settings → Connections shows what was read.</p>
        {stillWaiting}
      </div>
    );
  }
  // "to <mailbox>" only tells something when the lane reads more than one mailbox.
  const showMailbox = new Set(Object.values(mail.mailboxOf)).size > 1;
  // T-260: a viewer with a non-Google mailbox sees each row's provider and account (and "Open in Gmail" / "Open in Outlook"); the "to <mailbox>" chip is then not repeated.
  const labelled = mail.sourceOf !== undefined;
  const total = mail.attention.length + mail.more;
  return (
    <div className="flex flex-col gap-3">
      <ol role="list" data-testid="attention-list" className="flex flex-col divide-y divide-border">
        {mail.attention.map((a, index) => (
          <AttentionRow key={a.key} laneId={laneId} a={a} index={index} mailbox={mail.mailboxOf[a.thread.connectionId]} sourceTag={mail.sourceOf?.[a.thread.connectionId]} showMailbox={showMailbox} labelled={labelled} now={now} {...(notes ? { notes } : {})} {...(replies ? { replies } : {})} reply={(target) => <ReplyAction canReply={canReply} target={target} />} {...(microsoftReply ? { microsoftReply } : {})} tz={tz} />
        ))}
      </ol>
      <Link href={laneHref(laneId, "inbox")} data-testid="attention-view-all" className="self-start py-1 text-small font-medium text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center">
        <span className="max-md:hidden">View all in Inbox {"\u00b7"} {total} need attention</span>
        <span className="md:hidden">View all {"\u00b7"} {total} in Inbox</span> <span aria-hidden>{"\u2192"}</span>
      </Link>
      {stillWaiting}
    </div>
  );
}
