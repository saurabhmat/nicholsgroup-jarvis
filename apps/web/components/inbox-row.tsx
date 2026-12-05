// One row of an Inbox list, shared by the company Inbox (components/inbox-page.tsx) and the group Inbox (components/group-inbox-page.tsx; T-313): the same row, so the two lists cannot drift.
// Metadata only (rule 6); subjects and sender names are untrusted text (rule 9) and are drawn as text.
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, cn } from "@nichols/ui";
import { senderLabel } from "@nichols/briefing/domain";
import type { InboxRow } from "@/lib/inbox";
import type { OpenMail } from "./inbox-open-context";

const TZ = "America/New_York";
const TIME = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: TZ });
const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: TZ });
const YMD = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });

/** Today's mail by time, older mail by date (business time zone). */
export function inboxWhen(iso: string, now: Date): string {
  const d = new Date(iso);
  return YMD.format(d) === YMD.format(now) ? TIME.format(d) : DATE.format(d);
}

const PlainAnchor: RowAnchor = ({ href, prefetch, className, children }) => (
  <Link href={href} prefetch={prefetch} className={className}>
    {children}
  </Link>
);

/** One row of an Inbox list (the company Inbox and, with `chip`, the group Inbox): metadata only, drawn as text. `chip` (the group page's company chip) is the only difference. */
export type RowAnchor = (props: { href: string; prefetch: false; className: string; children: ReactNode; /** T-365: what the row knows about its mail (the company list uses it to show the pane's header at the click). */ open?: OpenMail }) => ReactNode;

/** T-349: the company list passes `Anchor` (a client link that marks the open mail); the group list passes none and keeps the plain link. */
export function InboxListRow({ row, href, when: time, chip, Anchor }: { row: InboxRow; href: string; when: string; chip?: ReactNode; Anchor?: RowAnchor }) {
  const Open = Anchor ?? PlainAnchor;
  const sender = row.fromName || row.fromAddress ? senderLabel(row.fromName, row.fromAddress) : "(unknown sender)";
  const open: OpenMail = { id: row.messageId, subject: row.subject, sender, when: time, source: row.source?.label ?? null };
  return (
    // T-365: the marks the Mail list's preview reads (CSS only): unread, important and the row's mailbox (the company list carries it with two or more mailboxes).
    <li data-unread={row.isRead ? "false" : "true"} data-important={row.isImportant ? "true" : "false"} data-mailbox={row.connectionId} className="relative before:absolute before:inset-y-0 before:left-0 before:hidden before:w-[3px] before:bg-primary has-[a[aria-current=true]]:bg-muted has-[a[aria-current=true]]:before:block">
      {/* T-361: the open row has a 3 px accent bar at the left and the muted background (the link's aria-current marks it; the quiet line under the link is part of the row). */}
      {/* No prefetch: opening a message reads it live from its provider; a list view must not read 50 bodies nobody opened. */}
      <Open href={href} prefetch={false} open={open} className={cn("flex items-start gap-3 px-4 pt-3 transition-colors hover:bg-muted/70 sm:px-5", row.source ? "pb-1" : "pb-3", !row.isRead && "bg-primary-tint/40")}>
        <span aria-hidden className={cn("mt-2 size-2 shrink-0 rounded-full", row.isRead ? "bg-transparent" : "bg-primary")} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className={cn("truncate text-body", row.isRead ? "text-foreground" : "font-semibold text-foreground")}>
              {sender}
              {row.isRead ? null : <span className="sr-only"> (unread)</span>}
            </span>
            <span className="shrink-0 text-small tabular-nums text-muted-foreground">{time}</span>
          </span>
          <span className="flex items-center gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-body", row.isRead ? "text-muted-foreground" : "text-foreground")}>{row.subject ?? "(no subject)"}</span>
            {row.hasAttachments ? (
              <Badge variant="muted" className="shrink-0">
                Attachment
              </Badge>
            ) : null}
            {chip}
            {row.isImportant ? (
              <Badge variant="gold" className="ml-auto shrink-0">
                Important
              </Badge>
            ) : null}
          </span>
        </span>
      </Open>
      {/* T-260: outside the row's link (a link cannot hold a link). Present when the list labels its rows (a non-Google mailbox, two or more mailboxes, or the group page); a one-Google-mailbox list has no such line. */}
      {row.source ? (
        <div data-testid="inbox-source" className="flex flex-wrap items-center gap-x-3 px-4 pb-3 pl-9 text-small text-muted-foreground/80 sm:px-5 sm:pl-10">
          <span data-testid="inbox-source-label">{row.source.label}</span>
          {row.source.openUrl ? (
            <a href={row.source.openUrl} target="_blank" rel="noopener noreferrer" data-testid="inbox-open-in" className="font-medium text-primary underline-offset-2 hover:underline">
              {row.source.openLabel}
            </a>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
