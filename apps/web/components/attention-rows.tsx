// The rows of the Home briefing sections, taken out of home-briefing.tsx (T-308 to T-310 review) so the group Home can draw them WITHOUT pulling in anything that writes: no reply drawer, no
// news refresh, no server action is imported from here. Company Home passes the Reply control in (`reply`, a render prop); the group Home passes none, so a group row has no Reply.
// Output for company Home is unchanged (components/company-home-snapshots.test.tsx).
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, buttonVariants } from "@nichols/ui";
import { fieldText, subjectLine } from "@/lib/home-text";
import { inboxHref } from "@/lib/inbox-links";
import { REPLY_NOT_AVAILABLE_YET } from "@/lib/reply-messages";
import {
  ageShort,
  attendeeSummary,
  attentionChips,
  noteSaysNoAction,
  senderParts,
  eventChips,
  formatDayIn,
  formatTimeIn,
  maskFigures,
  openInText,
  otherZoneTime,
  sourceLabel,
  type SourceTag,
  type AttentionNote,
  type AttentionThread,
  type DayEvent,
  type NotableEvent,
} from "@nichols/briefing/domain";

const CHIP_VARIANT = { clash: "alert", rsvp: "gold", back_to_back: "outline", external: "outline" } as const;

/** At most two chips, by priority (Clash, RSVP pending, Back-to-back, External); the detail is a tooltip and screen-reader text. */
function Chips({ e }: { e: DayEvent }) {
  const chips = eventChips(e);
  if (chips.length === 0) return null;
  return (
    <span data-testid="event-chips" className="flex flex-wrap gap-2">
      {chips.map((c) => (
        <Badge key={c.key} variant={CHIP_VARIANT[c.key]} title={c.detail}>
          {c.label}
          <span className="sr-only"> ({c.detail})</span>
        </Badge>
      ))}
    </span>
  );
}

/** The host of an already-validated https URL, so the Join button says where it goes. */
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "the meeting host";
  }
};

/** The title, a link to the event in the calendar (https only, new tab) when there is one; no separate "Open in Calendar". */
function EventTitle({ title, url }: { title: string; url: string | null }) {
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer" className="line-clamp-2 font-medium text-foreground underline-offset-2 hover:underline">
      {title}
    </a>
  ) : (
    <span className="line-clamp-2 font-medium text-foreground">{title}</span>
  );
}

/**
 * T-261: the provider and account of an event's own calendar connection and "Open in Google Calendar" / "Open in Outlook" (from the event's link, https only,
 * checked by the connector and again here). Rendered only when the viewer has a non-Google connection (`sources` is then given); a Google-only viewer sees nothing here.
 */
function EventSource({ tag, url }: { tag: SourceTag | undefined; url: string | null }) {
  const label = tag ? sourceLabel(tag, "calendar") : null;
  if (!tag || !label) return null;
  const open = openInText(tag.provider, "calendar");
  return (
    <span data-testid="event-source" className="flex flex-wrap items-center gap-x-3 text-small text-muted-foreground">
      <span data-testid="event-source-label">{label}</span>
      {url && open ? (
        <a href={url} target="_blank" rel="noopener noreferrer" data-testid="event-open-in" className="font-medium text-primary underline-offset-2 hover:underline">
          {open}
        </a>
      ) : null}
    </span>
  );
}

/**
 * One of today's events (taken out of TodayCalendar in T-308/T-309 so the group Home can draw the same row with its companies; company Home renders it unchanged, pinned by
 * tests/company-home-snapshots). `extras` is the group Home's addition: the chips of the companies that have this event and any cross-company overlap flags, drawn after the existing chips.
 */
export function TodayEventRow({ e, owners, known, sourceOf, tz, now, extras }: { e: DayEvent; owners: ReadonlySet<string>; known: ReadonlyMap<string, string>; sourceOf: Record<string, SourceTag> | undefined; tz: string; now: Date; extras?: { companies: string; after: ReactNode } }) {
  const past = !e.allDay && Date.parse(e.endAt) <= now.getTime();
  const who = attendeeSummary(e, owners as Set<string>, 3, known as Map<string, string>);
  const own = e.allDay ? null : otherZoneTime(e.startAt, tz, e.timezone);
  return (
    <li data-testid="calendar-event" {...(extras ? { "data-companies": extras.companies } : {})} className={`flex gap-3 py-3 text-body ${past ? "opacity-60" : ""}`}>
      <span data-testid="event-time" className="flex w-24 shrink-0 flex-col tabular-nums">
        {e.allDay ? (
          <span className="font-medium text-foreground">All day</span>
        ) : (
          <>
            <time dateTime={e.startAt} className="font-medium text-foreground">
              {formatTimeIn(e.startAt, tz)}
            </time>
            {own ? <span data-testid="event-zone" className="text-small text-muted-foreground">{own}</span> : null}
            <span className="text-small text-muted-foreground">
              to{" "}
              <time dateTime={e.endAt}>{formatTimeIn(e.endAt, tz)}</time>
            </span>
          </>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-start justify-between gap-2">
          <EventTitle title={e.title} url={e.calendarUrl} />
          {e.meetingUrl && !past ? (
            <a href={e.meetingUrl} target="_blank" rel="noopener noreferrer" aria-label={`Join ${e.title} on ${hostOf(e.meetingUrl)}`} title={`Join on ${hostOf(e.meetingUrl)}`} className={`${buttonVariants({ variant: "outline", size: "sm" })} shrink-0`}>
              Join
            </a>
          ) : null}
        </span>
        {e.location ? <span className="truncate text-small text-muted-foreground">{e.location}</span> : null}
        {who ? <span title={who} className="truncate text-small text-muted-foreground">With {who}</span> : null}
        <Chips e={e} />
        {extras?.after}
        {e.connectionId ? <EventSource tag={sourceOf?.[e.connectionId]} url={e.calendarUrl} /> : null}
      </span>
    </li>
  );
}

/** One look-ahead event (taken out of LookAhead unchanged; `extras` is the group Home's addition: the companies that have the event, drawn after the reason). */
export function LookAheadRow({ e, tz, sources, extras }: { e: NotableEvent; tz: string; sources: Record<string, SourceTag> | undefined; extras?: { companies: string; after: ReactNode } }) {
  const own = e.allDay ? null : otherZoneTime(e.startAt, tz, e.timezone);
  return (
    <li className="flex gap-3 py-3 text-body" {...(extras ? { "data-companies": extras.companies } : {})}>
      <span className="flex w-24 shrink-0 flex-col tabular-nums">
        <time dateTime={e.allDay && e.startDate ? e.startDate : e.startAt} className="font-medium text-foreground">
          {formatDayIn(e.allDay && e.startDate ? `${e.startDate}T12:00:00Z` : e.startAt, tz)}
        </time>
        {e.allDay ? null : (
          <>
            <time dateTime={e.startAt} className="text-small text-muted-foreground">
              {formatTimeIn(e.startAt, tz)}
            </time>
            {own ? <span className="text-small text-muted-foreground">{own}</span> : null}
          </>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <EventTitle title={e.title} url={e.calendarUrl} />
        <span className="text-small text-muted-foreground">{e.why.join(" · ")}</span>
        {extras?.after}
        {e.connectionId ? <EventSource tag={sources?.[e.connectionId]} url={e.calendarUrl} /> : null}
      </span>
    </li>
  );
}

/** T-260: "Outlook · name@example.test" and "Open in Outlook" (the row's own link, https only) for one mail row; above the row's stretched Open link. */
function SourceLine({ tag, url }: { tag: SourceTag; url: string | null }) {
  const label = sourceLabel(tag, "mail");
  if (!label) return null;
  const open = openInText(tag.provider, "mail");
  return (
    <span data-testid="attention-source" className="relative z-[1] flex flex-wrap items-center gap-x-3 text-small text-muted-foreground">
      <span data-testid="attention-source-label">{label}</span>
      {url && open ? (
        <a href={url} target="_blank" rel="noopener noreferrer" data-testid="attention-open-in" className="font-medium text-primary underline-offset-2 hover:underline">
          {open}
        </a>
      ) : null}
    </span>
  );
}

/** Avatar colours: text and ground are token pairs checked for 4.5:1 in light and dark (tokens.test.ts). */
const AVATAR = ["bg-primary-tint text-primary", "bg-alert-surface text-alert-foreground", "bg-success-surface text-success", "bg-muted text-foreground"] as const;
/** The phone shows the first three attention rows (the iPhone design); desktop shows up to five. */
const PHONE_ROWS = 3;
/** What the Reply control is given for one row (the row's own company, connection and message). */
export type ReplyTarget = { laneId: string; connectionId: string; messageId: string; threadKey: string; proposalId: string | null };
const CHIP_TONE = { alert: "alert", gold: "gold", outline: "outline" } as const;

/**
 * One "Needs your attention" row (taken out of AttentionSection in T-308 so the group Home can draw a row that carries its OWN company; company Home renders it unchanged, which
 * tests/company-home-snapshots pins). With `company` set (group Home only): the row shows the company's name as a text chip before the account label and its Open link says which company
 * it opens in its accessible name. With no `reply` there is no Reply (version 1 of the group Home writes nothing, spec P-4). `laneId` is the row's OWN company: every link goes to `/{laneId}/...`.
 */
export function AttentionRow({ laneId, a, index, mailbox, sourceTag, showMailbox, labelled, now, notes, replies, reply, phoneRows = PHONE_ROWS, microsoftReply, tz = "America/New_York", company }: { laneId: string; a: AttentionThread; index: number; mailbox: string | undefined; sourceTag: SourceTag | undefined; showMailbox: boolean; labelled: boolean; now: Date; notes?: Map<string, AttentionNote>; replies?: Map<string, string>; /** The Reply control (company Home passes it; this file imports no reply code). Absent: the row has no Reply, as on the group Home. */ reply?: (target: ReplyTarget) => ReactNode; /** Rows from this index on are hidden on a phone (company Home: 3; the group Home shows every row). */ phoneRows?: number; microsoftReply?: ReadonlySet<string>; tz?: string; company?: { name: string } }) {
  const t = a.thread;
  const note = notes?.get(`${t.connectionId}:${t.messageId}`);
  const who = senderParts(t.fromName, t.fromAddress, AVATAR.length);
  // T-243: the subject is always shown ("(no subject)" when there is none). Figures stay masked; a mask token reads as an ellipsis.
  const subject = a.kind === "repeated_failures" ? (fieldText(a.reason, tz) ?? subjectLine(null, maskFigures, tz)) : subjectLine(t.subject, maskFigures, tz);
  const why = fieldText(note?.why, tz);
  const next = fieldText(note?.next, tz);
  const chips = attentionChips({ kind: a.kind, unread: t.unreadCount > 0, vip: a.flags.vip, money: a.flags.money !== null, deadline: a.flags.deadline, waitingOnYou: a.flags.waitingOnYou && !noteSaysNoAction(note) });
  const age = ageShort(t.receivedAt, now);
  return (
    <li data-testid="attention-item" data-kind={a.kind} {...(company ? { "data-lane": laneId } : {})} className={`group relative py-1 ${index >= phoneRows ? "max-md:hidden" : ""}`}>
      <div className="-mx-2 flex flex-col gap-3 rounded-control px-2 py-3 md:flex-row md:items-center md:gap-4 md:group-hover:bg-muted/60">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden data-testid="attention-avatar" className={`flex size-8 shrink-0 items-center justify-center rounded-full text-small font-medium ${AVATAR[who.slot] ?? AVATAR[0]}`}>
            {who.initials}
          </span>
          <span className="min-w-0 truncate text-body" {...(who.nameIsAddress ? { title: who.name } : {})}>
            <span data-testid="attention-sender" className="font-medium text-foreground">{who.name}</span>
            {who.company && !who.nameIsAddress ? <span data-testid="attention-company" className="text-muted-foreground">{` \u00b7 ${who.company}`}</span> : null}
            {t.fromAddress ? <span className="sr-only">{`, from ${t.fromAddress}`}</span> : null}
          </span>
          <time data-testid="attention-age" dateTime={t.receivedAt} className="ml-auto shrink-0 text-small text-muted-foreground">
            {age}
            <span className="sr-only">{age === "now" ? "" : " ago"}</span>
          </time>
        </div>
        <p data-testid="attention-subject" className="break-words text-body text-foreground">
          {subject}
        </p>
        {why || next ? (
          <p data-testid="attention-note" className="line-clamp-2 text-small text-muted-foreground">
            {why ? (
              <>
                <span className="sr-only">Why it matters: </span>
                {why}
              </>
            ) : null}
            {why && next ? (
              <>
                <span aria-hidden>{" \u2192 "}</span>
                <span className="sr-only"> </span>
              </>
            ) : null}
            {next ? (
              <>
                <span className="sr-only">Next step: </span>
                {next}
              </>
            ) : null}
          </p>
        ) : null}
        {company || chips.length > 0 || (labelled ? sourceTag : showMailbox && mailbox) ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {company ? (
              <Badge variant="outline" data-testid="attention-lane-chip" className="whitespace-normal text-left">
                {company.name}
              </Badge>
            ) : null}
            {chips.map((c) => (
              <Badge key={c.key} variant={CHIP_TONE[c.tone]} data-testid="attention-chip">
                {c.label}
              </Badge>
            ))}
            {labelled ? (
              sourceTag ? <SourceLine tag={sourceTag} url={t.sourceUrl} /> : null
            ) : showMailbox && mailbox ? (
              <span data-testid="attention-mailbox" className="text-small text-muted-foreground">to {mailbox}</span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div data-testid="attention-actions" className="flex shrink-0 items-center gap-3 max-md:[&_a]:min-h-11 max-md:[&_button]:min-h-11">
        {/* T-249: no Reply for automated / no-reply senders, security alerts and repeated failures (attention.ts `replyable`). */}
        {!reply || a.kind === "repeated_failures" || a.replyable !== true ? null : labelled && sourceTag?.provider !== "google" && !(sourceTag?.provider === "microsoft" && microsoftReply?.has(t.connectionId) === true) ? (
          // T-260, T-262: in a labelled view a row gets Reply only when its own connection is known to be Google's, or is a Microsoft connection that holds the write grant in a lane that allows an email write (`microsoftReply`); anything else (including a row whose connection is missing from Coverage) gets the fixed note, never an error. Fail closed.
          <span data-testid="attention-reply-unavailable" className="relative z-[1] text-small text-muted-foreground">{REPLY_NOT_AVAILABLE_YET}</span>
        ) : (
          <span className="relative z-[1] inline-flex">
            {reply({ laneId, connectionId: t.connectionId, messageId: t.messageId, threadKey: t.threadKey, proposalId: replies?.get(`${t.connectionId}:${t.messageId}`) ?? null })}
          </span>
        )}
        <Link
          href={inboxHref(laneId, t.messageId)}
          data-testid="attention-open"
          aria-label={company ? `Open in ${company.name}: ${subject}` : `Open: ${subject}`}
          className="inline-flex items-center px-2 text-small font-medium text-primary underline-offset-2 after:absolute after:inset-y-0 after:-inset-x-2 after:rounded-control after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-transparent focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          Open
        </Link>
      </div>
      </div>
    </li>
  );
}
