// Group Messages (T-401; Saurabh, Dec 10, 2026): ONE list for the Nichols Group, newest first, of the three things that used to be three pages: the mail of every member company's Inbox (the first page, as the group Mail page reads it),
// the Teams chats (the group Teams read) and the person's own Signal conversations (the group Signal read). Server component. The page gives the already-started reads (`startMessagesReads`: today's `readInbox`, `readMessages` and
// `readSignal`, nothing new); this waits for them, builds one row per mail, chat or conversation, merges them with the pure `mergeMessageItems` and draws each with where it came from ("Email · <mailbox>", "Teams", "Signal") and its company chip.
// A row opens on the RIGHT of the same page (the layout's two panes): a mail at `/group/messages/<CODE>/<id>`, a Teams chat at `?conn=&chat=`, a Signal conversation at `?signal=&signal_company=`; the company of a row is always the read's
// own (a member), and an address value counts only after it was looked up in what the reads returned (lib/group-messages-address.ts). Here: no send, no mark of our own. Titles, names and previews are untrusted text (rule 9): React text only,
// never stored or logged. Per company: the lines of the three old pages (not connected, reconnect, cannot be reached, more than shown), each once, each leading to that company's own page.
import Link from "next/link";
import { Badge, cn, EmptyState, GROUP_BASE, laneHref } from "@nichols/ui";
import { senderLabel } from "@nichols/briefing/domain";
import { settled, type InboxRead, type LaneResult, type MessagesRead, type SignalRead } from "@/lib/group-home";
import { chipLabel, mergeMessageItems, type Company, type MessageItem } from "@/lib/group-merge";
import { initialsOf } from "@/lib/chat-memory";
import { companyChoice, messagesAllAddress, openChatOf, openSignalOf, SOURCES, sourceChoice, type MessageSource } from "@/lib/group-messages-address";
import { LaneNotice } from "./group-lane-notice";
import { GROUP_SIGNAL_TEXT } from "./group-signal-page";
import { inboxWhen } from "./inbox-row";
import { JoinedControl, type JoinedEntry } from "./joined-control";
import { SelectableRowLink } from "./selectable-row-link";

const BASE = `${GROUP_BASE}/messages`;
const LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";
const SOURCE_NAME: Record<MessageSource, string> = { email: "Email", teams: "Teams", signal: "Signal" };

type Notice = Company & { source: MessageSource; text: string; link: string; href: string };
export type MessagesReads = { inbox: InboxRead; teams: readonly Promise<LaneResult<MessagesRead>>[]; signal: readonly Promise<LaneResult<SignalRead>>[] };

export async function GroupMessagesAll({ reads, query = {} }: { reads: MessagesReads; query?: Record<string, string | string[] | undefined> }) {
  const [mail, teams, signal] = await Promise.all([settled(reads.inbox.results), settled(reads.teams), settled(reads.signal)]);
  const companies: Company[] = [...mail, ...teams, ...signal].filter((r, i, all) => all.findIndex((o) => o.laneId === r.laneId) === i).map(({ laneId, laneName }) => ({ laneId, laneName }));
  const items: MessageItem[] = [];
  const notices: Notice[] = [];
  const note = (r: Company, source: MessageSource, text: string, link: string, href: string) => notices.push({ laneId: r.laneId, laneName: r.laneName, source, text, link, href });
  let moreMail = false;

  // ---- Email: the first page of each company's Inbox, each row with its own mailbox's label.
  for (const r of mail) {
    if (r.state === "unavailable") note(r, "email", "Mail could not be loaded. Reload in a minute.", "Open its Mail", laneHref(r.laneId, "inbox"));
    if (r.state !== "ok" || r.value.kind !== "list") continue; // hidden, refused, or not a list: nothing is drawn for it
    const { view } = r.value;
    if (view.unavailable) note(r, "email", "Mail could not be loaded. Reload in a minute.", "Open its Mail", laneHref(r.laneId, "inbox"));
    if (view.next !== null) moreMail = true;
    for (const row of view.rows) {
      const tag = row.connectionId ? view.mailboxes?.find((m) => m.connectionId === row.connectionId) : undefined;
      items.push({
        source: "email",
        sourceLabel: tag ? `${SOURCE_NAME.email} · ${tag.account}` : SOURCE_NAME.email,
        company: { laneId: r.laneId, laneName: r.laneName },
        title: row.fromName || row.fromAddress ? senderLabel(row.fromName, row.fromAddress) : "(unknown sender)",
        preview: row.subject ?? "(no subject)",
        at: row.receivedAt,
        when: inboxWhen(row.receivedAt, reads.inbox.now),
        unread: !row.isRead,
        open: { kind: "email", messageId: row.messageId },
      });
    }
  }

  // ---- Teams: the chats of every account (the account's label is told only when the person has more than one).
  const accounts = new Set<string>();
  for (const r of teams) if (r.state === "ok" && r.value.kind === "chats") for (const c of r.value.rows) accounts.add(c.conn);
  for (const r of teams) {
    if (r.state === "unavailable") note(r, "teams", "Teams could not be reached. Reload in a minute.", "Open its Teams", laneHref(r.laneId, "messages"));
    if (r.state !== "ok") continue;
    const v = r.value;
    const teamsHref = laneHref(r.laneId, "messages");
    if (v.kind === "chats") {
      for (const c of v.rows) {
        items.push({
          source: "teams",
          sourceLabel: accounts.size > 1 && c.account ? `${SOURCE_NAME.teams} · ${c.account}` : SOURCE_NAME.teams,
          company: { laneId: r.laneId, laneName: r.laneName },
          title: c.title,
          preview: c.preview,
          at: c.at,
          when: c.time,
          unread: false,
          open: { kind: "teams", conn: c.conn, chat: c.key },
        });
      }
      for (const n of v.notes) note(r, "teams", n.kind === "reconnect" ? `${n.label}: your Teams sign-in expired.` : n.kind === "busy" ? `${n.label}: Teams is busy. Try again in a minute.` : `${n.label}: its chats could not be read just now.`, n.kind === "reconnect" ? "Reconnect in Teams" : "Open its Teams", teamsHref);
      if (v.more) note(r, "teams", "There are more chats than are shown here.", "Open its Teams", teamsHref);
      if (v.rows.length === 0 && v.notes.length === 0) note(r, "teams", "No chats in this company's Teams account yet.", "Open its Teams", teamsHref);
    } else if (v.kind === "not_connected") note(r, "teams", "Teams is not connected.", "Sign in to Teams", teamsHref);
    else if (v.kind === "reconnect") note(r, "teams", "Your Teams sign-in expired.", "Reconnect in Teams", teamsHref);
    else if (v.kind === "paused") note(r, "teams", "Teams is paused for this company.", "Open its Teams", teamsHref);
    else if (v.kind === "no_chats") note(r, "teams", "Chats are not available for your Teams account.", "Open its Teams", teamsHref);
    else if (v.kind === "not_set_up") note(r, "teams", "Teams is not set up for this company yet.", "Open its Teams", teamsHref);
    else note(r, "teams", "Teams could not be reached. Reload in a minute.", "Open its Teams", teamsHref);
  }

  // ---- Signal: the person's own conversations (a company without Signal is silent).
  const signalRows: { laneId: string; id: string }[] = [];
  for (const r of signal) {
    if (r.state === "unavailable") note(r, "signal", GROUP_SIGNAL_TEXT.unavailable, GROUP_SIGNAL_TEXT.open, laneHref(r.laneId, "texts"));
    if (r.state !== "ok") continue;
    if (r.value.unreachable) note(r, "signal", GROUP_SIGNAL_TEXT.bridge, "", "");
    for (const row of r.value.rows) {
      signalRows.push({ laneId: r.laneId, id: row.id });
      items.push({
        source: "signal",
        sourceLabel: SOURCE_NAME.signal,
        company: { laneId: r.laneId, laneName: r.laneName },
        title: row.title !== "" ? row.title : row.group ? GROUP_SIGNAL_TEXT.unknownGroup : GROUP_SIGNAL_TEXT.unknownContact,
        preview: row.preview,
        at: row.at,
        when: row.time,
        unread: row.unread,
        open: { kind: "signal", id: row.id },
      });
    }
  }

  const all = [...mail, ...teams, ...signal];
  if (all.every((r) => r.state === "hidden" || r.state === "no_access")) return <EmptyState title="No messages to show" description="No company shows mail, Teams or Signal messages to you here." />;

  const merged = mergeMessageItems(items);
  // The filters hold only for what the reads returned: a source that has rows, a company that has rows.
  const offeredSources = SOURCES.filter((s) => merged.some((i) => i.source === s));
  const source = sourceChoice(offeredSources, query);
  const shownCompanies = companies.filter((c) => merged.some((i) => i.company.laneId === c.laneId));
  const company = companyChoice(shownCompanies.map((c) => c.laneId), query);
  const rows = merged.filter((i) => (source === null || i.source === source) && (company === null || i.company.laneId === company));
  const visibleNotices = notices.filter((n) => (source === null || n.source === source) && (company === null || n.laneId === company));
  const chosen = source !== null || company !== null;
  const openChat = openChatOf(
    merged.flatMap((i) => (i.open.kind === "teams" ? [{ laneId: i.company.laneId, conn: i.open.conn, key: i.open.chat }] : [])),
    query,
  );
  const openSignal = openSignalOf(signalRows, query);

  const sourceEntries: JoinedEntry[] = [
    { key: "all", label: "All", active: source === null, href: messagesAllAddress(BASE, { company }) },
    ...offeredSources.map((s): JoinedEntry => ({ key: s, label: SOURCE_NAME[s], active: source === s, href: messagesAllAddress(BASE, { source: s, company }), testId: "group-messages-source-choice", data: { source: s } })),
  ];
  const companyEntries: JoinedEntry[] = [
    { key: "all", label: "All", active: company === null, href: messagesAllAddress(BASE, { source }) },
    ...shownCompanies.map((c): JoinedEntry => ({ key: c.laneId, label: chipLabel(c, companies), active: company === c.laneId, href: messagesAllAddress(BASE, { source, company: c.laneId }), testId: "group-messages-company-choice", data: { lane: c.laneId } })),
  ];

  const rowClass = (current: boolean) => cn("flex min-h-14 items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/70 focus-visible:bg-muted", current && "bg-muted");
  return (
    <div data-testid="group-messages-all" className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      {offeredSources.length >= 2 || shownCompanies.length >= 2 ? (
        <div data-testid="group-messages-controls" className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2">
          {offeredSources.length >= 2 ? (
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <span className="text-small text-muted-foreground">Show</span>
              <JoinedControl label="Source" testId="group-messages-source" entries={sourceEntries} />
            </div>
          ) : null}
          {shownCompanies.length >= 2 ? (
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <span className="text-small text-muted-foreground">Company</span>
              <JoinedControl label="Company" testId="group-messages-company" entries={companyEntries} />
            </div>
          ) : null}
        </div>
      ) : null}
      {visibleNotices.length > 0 ? (
        <div data-testid="group-messages-notices" className="flex flex-col gap-1">
          {visibleNotices.map((n, i) => (
            <LaneNotice key={`${n.laneId}:${n.source}:${String(i)}`} company={chipLabel(n, companies)} testId="group-lane-notice">
              {n.text}
              {n.link !== "" ? (
                <>
                  {" "}
                  <Link href={n.href} className={LINK}>
                    {n.link}
                  </Link>
                </>
              ) : null}
            </LaneNotice>
          ))}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <ul data-testid="group-messages-list" className="divide-y divide-border overflow-hidden rounded-card border border-border bg-card">
          {rows.map((item) => {
            const lane = item.company.laneId;
            const body = (
              <>
                <span aria-hidden className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-small font-semibold text-muted-foreground">
                  {initialsOf(item.title)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span dir="auto" className={cn("min-w-0 truncate text-body", item.unread ? "font-semibold" : "font-medium")}>
                      {item.title}
                    </span>
                    <span className="shrink-0 text-small text-muted-foreground">{item.when}</span>
                  </span>
                  <span dir="auto" className="min-w-0 truncate text-small text-muted-foreground">
                    {item.preview}
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <span data-testid="group-message-source" className="inline-block min-w-0 max-w-[32ch] truncate rounded-full border border-border bg-muted px-2 text-small text-foreground">
                      {item.sourceLabel}
                    </span>
                    <Badge variant="outline" data-testid="message-company-chip" className="max-w-full whitespace-normal text-left">
                      {chipLabel(item.company, companies)}
                    </Badge>
                    {item.unread ? <span role="img" aria-label="Unread" data-testid="group-message-unread" className="size-2.5 shrink-0 rounded-full bg-primary" /> : null}
                  </span>
                </span>
              </>
            );
            const o = item.open;
            if (o.kind === "email") {
              // The mail opens at its own path (the company's code is the row's own; the id is the read's own).
              const href = `${BASE}/${encodeURIComponent(lane)}/${encodeURIComponent(o.messageId)}${messagesAllAddress("", { source, company }).replace(/^$/, "")}`;
              return (
                <li key={`email:${lane}:${o.messageId}`} data-source="email" data-lane={lane} data-testid="group-message-row">
                  <SelectableRowLink href={href} prefetch={false} className={rowClass(false)}>
                    {body}
                  </SelectableRowLink>
                </li>
              );
            }
            const current = o.kind === "teams" ? openChat !== null && openChat.laneId === lane && openChat.conn === o.conn && openChat.chat === o.chat : openSignal !== null && openSignal.laneId === lane && openSignal.id === o.id;
            const href = o.kind === "teams" ? messagesAllAddress(BASE, { source, company, conn: o.conn, chat: o.chat }) : messagesAllAddress(BASE, { source, company, signal: { laneId: lane, id: o.id } });
            return (
              <li key={`${item.source}:${lane}:${o.kind === "teams" ? `${o.conn}:${o.chat}` : o.id}`} data-source={item.source} data-lane={lane} data-testid="group-message-row">
                <Link href={href} prefetch={false} scroll={false} aria-current={current ? "true" : undefined} className={rowClass(current)}>
                  {body}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : chosen ? (
        <EmptyState
          title="No messages for this choice"
          description="Nothing matches the source and company chosen above."
          action={
            <Link href={BASE} className={LINK} data-testid="group-messages-all-link">
              All
            </Link>
          }
        />
      ) : visibleNotices.length === 0 ? (
        <EmptyState title="No messages yet" description="Mail, Teams chats and Signal messages appear here once they are connected." />
      ) : null}
      {moreMail && (source === null || source === "email") ? (
        <div className="flex justify-center">
          <Link data-testid="group-messages-more-mail" className="rounded-control border border-border bg-card px-4 py-2 text-body font-medium hover:bg-muted" href={`${GROUP_BASE}/inbox`}>
            More mail
          </Link>
        </div>
      ) : null}
    </div>
  );
}
