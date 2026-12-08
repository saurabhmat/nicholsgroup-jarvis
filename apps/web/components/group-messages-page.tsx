// Group Messages (T-315, docs/specs/group-view.md 11.4, 9.8): the chats of each member company's own Teams chat-list read, merged newest first, on `/group/messages`. Server components. The page gives
// the already-started reads (`readMessages`: the company Messages page's own connect state and `loadChatLists`, once per member); this waits for all of them, merges with the pure `mergeChats` and draws
// one row per (account, chat) with its company chip and account label. T-375 (D-116): a row opens the chat on the RIGHT of this page (`?conn=<connection id>&chat=<chat key>` beside `company` and `account`); the pane is the company's
// own conversation side with its own Send box (components/chat-side-pane.tsx), drawn for the company of the ROW (a member), never one taken from the address; the pair counts only when it is one row the reads returned (lib/group-messages-address.ts).
// Here: no send, subscription or unread mark of our own: the pane's parts are the company's (the Send box, the read marker of an opened chat through the company's own route); the live provider never posts "seen" for the group list. Per company: connect states and failures link to that company's Messages page. Chat names and previews are untrusted text (rule 9): drawn as text, never stored or logged.
import Link from "next/link";
import { Badge, cn, EmptyState, GROUP_BASE, laneHref } from "@nichols/ui";
import { settled, type LaneResult, type MessagesRead } from "@/lib/group-home";
import { chipLabel, mergeChats, type ChatLane, type Company } from "@/lib/group-merge";
import { initialsOf } from "@/lib/chat-memory";
import { messagesAddress, messagesChoice, openChatOf } from "@/lib/group-messages-address";
import { LaneNotice } from "./group-lane-notice";
import { JoinedControl, type JoinedEntry } from "./joined-control";
import { MessagesPane, MessagesPaneEmpty, MessagesPaneFrame } from "./chat-side-pane";

const LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";

const BASE = `${GROUP_BASE}/messages`;

type Notice = Company & { text: string; link: string };

export async function GroupMessages({ results, query = {} }: { results: readonly Promise<LaneResult<MessagesRead>>[]; /** The address's query (T-372): `company` and `account` count only after they were looked up in what the reads returned. */ query?: Record<string, string | string[] | undefined> }) {
  const all = await settled(results);
  const companies: Company[] = all.map(({ laneId, laneName }) => ({ laneId, laneName }));
  const lanes: ChatLane[] = [];
  const notices: Notice[] = [];
  const add = (r: Company, text: string, link: string) => notices.push({ laneId: r.laneId, laneName: r.laneName, text, link });
  for (const r of all) {
    if (r.state === "unavailable") add(r, "Teams could not be reached. Reload in a minute.", "Open its Teams");
    if (r.state !== "ok") continue; // hidden or refused: nothing is drawn for it, not even a line
    const v = r.value;
    if (v.kind === "chats") {
      lanes.push({ laneId: r.laneId, laneName: r.laneName, rows: v.rows });
      for (const n of v.notes) add(r, n.kind === "reconnect" ? `${n.label}: your Teams sign-in expired.` : n.kind === "busy" ? `${n.label}: Teams is busy. Try again in a minute.` : `${n.label}: its chats could not be read just now.`, n.kind === "reconnect" ? "Reconnect in Teams" : "Open its Teams");
      if (v.more) add(r, "There are more chats than are shown here.", "Open its Teams");
      // T-386: a connected company whose account returned no chat still gets a line (it has no chip and no row, so it would otherwise look left out).
      if (v.rows.length === 0 && v.notes.length === 0) add(r, "No chats in this company's Teams account yet.", "Open its Teams");
    } else if (v.kind === "not_connected") add(r, "Teams is not connected.", "Sign in to Teams");
    else if (v.kind === "reconnect") add(r, "Your Teams sign-in expired.", "Reconnect in Teams");
    else if (v.kind === "paused") add(r, "Teams is paused for this company.", "Open its Teams");
    else if (v.kind === "no_chats") add(r, "Chats are not available for your Teams account.", "Open its Teams");
    else if (v.kind === "not_set_up") add(r, "Teams is not set up for this company yet.", "Open its Teams");
    else add(r, "Teams could not be reached. Reload in a minute.", "Open its Teams");
  }
  const merged = mergeChats(lanes);
  // T-372: the choice holds only if it names a company that shows chats, or an account (connection) of a returned row (of the chosen company when one is chosen). Nothing else is ever written into a link.
  const shown = lanes.filter((l) => l.rows.length > 0);
  const choice = messagesChoice(shown.map((l) => ({ laneId: l.laneId, conns: l.rows.map((r) => r.conn) })), query);
  const accounts: { conn: string; label: string; full: string }[] = [];
  for (const { company, row } of merged) {
    if ((choice.company === null || company.laneId === choice.company) && row.account && !accounts.some((a) => a.conn === row.conn)) accounts.push({ conn: row.conn, label: row.account, full: row.accountName ?? row.account });
  }
  const rows = merged.filter(({ company, row }) => (choice.company === null || company.laneId === choice.company) && (choice.account === null || row.conn === choice.account));
  const visibleNotices = choice.company === null ? notices : notices.filter((n) => n.laneId === choice.company);
  const chosen = choice.company !== null || choice.account !== null;
  // T-375: the open chat is one row the reads returned (the pair of connection and key); its company is that row's own. Anything else in the address opens nothing.
  // A chat that is not among the rows the reads returned (older than the first page) cannot be opened by address from here: the company's own page opens it.
  const open = openChatOf(merged.map(({ company, row }) => ({ laneId: company.laneId, conn: row.conn, key: row.key })), query);
  const openCompany = open === null ? null : (companies.find((c) => c.laneId === open.laneId) ?? null);
  const listAddress = messagesAddress(BASE, { company: choice.company, account: choice.account });
  // Changing the Company or the Account filter closes the open chat on purpose: these links carry neither `conn` nor `chat`.
  const companyEntries: JoinedEntry[] = [
    { key: "all", label: "All", active: choice.company === null, href: messagesAddress(BASE, {}) },
    ...shown.map((l): JoinedEntry => ({ key: l.laneId, label: chipLabel(l, companies), active: choice.company === l.laneId, href: messagesAddress(BASE, { company: l.laneId }), testId: "group-messages-company-choice", data: { lane: l.laneId } })),
  ];
  const accountEntries: JoinedEntry[] = [
    { key: "all", label: "All", active: choice.account === null, href: messagesAddress(BASE, { company: choice.company }) },
    ...accounts.map((a): JoinedEntry => ({ key: a.conn, label: a.label, active: choice.account === a.conn, title: a.full, ariaLabel: `Account ${a.full}`, href: messagesAddress(BASE, { company: choice.company, account: a.conn }), testId: "group-messages-account-choice", data: { account: a.conn } })),
  ];
  if (all.every((r) => r.state === "hidden" || r.state === "no_access")) return <EmptyState title="No messages to show" description="No company shows Teams messages to you here." />;
  const left = (
    <div data-testid="group-messages" className="flex min-w-0 flex-col gap-3">
      {shown.length >= 2 || accounts.length >= 2 ? (
        <div data-testid="group-messages-controls" className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2">
          {shown.length >= 2 ? (
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <span className="text-small text-muted-foreground">Company</span>
              <JoinedControl label="Company" testId="group-messages-company" entries={companyEntries} />
            </div>
          ) : null}
          {accounts.length >= 2 ? (
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <span className="text-small text-muted-foreground">Account</span>
              <JoinedControl label="Account" testId="group-messages-account" entries={accountEntries} />
            </div>
          ) : null}
        </div>
      ) : null}
      {visibleNotices.length > 0 ? (
        <div data-testid="group-messages-notices" className="flex flex-col gap-1">
          {visibleNotices.map((n, i) => (
            <LaneNotice key={`${n.laneId}:${String(i)}`} company={chipLabel(n, companies)} testId="group-lane-notice">
              {n.text}{" "}
              <Link href={laneHref(n.laneId, "messages")} className={LINK}>
                {n.link}
              </Link>
            </LaneNotice>
          ))}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <ul data-testid="group-chat-list" className="divide-y divide-border overflow-hidden rounded-card border border-border bg-card">
          {rows.map(({ company, row }) => (
            <li key={`${company.laneId}:${row.conn}:${row.key}`}>
              <Link
                href={messagesAddress(BASE, { company: choice.company, account: choice.account, conn: row.conn, chat: row.key })}
                prefetch={false}
                scroll={false}
                aria-current={open !== null && open.conn === row.conn && open.chat === row.key ? "true" : undefined}
                data-testid="group-chat-row"
                data-lane={company.laneId}
                data-conn={row.conn}
                className={cn("flex min-h-14 items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/70 focus-visible:bg-muted", open !== null && open.conn === row.conn && open.chat === row.key && "bg-muted")}
              >
                <span aria-hidden className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-small font-semibold text-muted-foreground">
                  {initialsOf(row.title)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span dir="auto" className="min-w-0 truncate text-body font-medium">
                    {row.title}
                  </span>
                  <span className="shrink-0 text-small text-muted-foreground">{row.time}</span>
                </span>
                <span dir="auto" className="min-w-0 truncate text-small text-muted-foreground">
                  {row.preview}
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" data-testid="chat-company-chip" className="max-w-full whitespace-normal text-left">
                    {chipLabel(company, companies)}
                  </Badge>
                  {row.account ? (
                    <span data-testid="chat-account" title={row.accountName ?? row.account} className="inline-block min-w-0 max-w-[26ch] truncate rounded-full border border-border bg-muted px-2 text-small text-foreground">
                      {row.account}
                    </span>
                  ) : null}
                  {row.external ? <span className="shrink-0 rounded-full border border-border px-2 text-small text-muted-foreground">External</span> : null}
                </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : chosen ? (
        <EmptyState
          title="No chats for this choice"
          description="Nothing matches the company and account chosen above."
          action={
            <Link href={messagesAddress(BASE, {})} className={LINK} data-testid="group-messages-all">
              All
            </Link>
          }
        />
      ) : visibleNotices.length === 0 ? (
        <EmptyState title="No chats yet" description="Your Teams chats appear here once there are some." />
      ) : null}
    </div>
  );
  if (shown.length === 0) return left;
  return (
    <MessagesPaneFrame
      openConn={open?.conn ?? null}
      {...(open ? { openLane: open.laneId } : {})}
      left={left}
      pane={open !== null && openCompany !== null ? <MessagesPane laneId={openCompany.laneId} laneName={openCompany.laneName} conn={open.conn} chatKey={open.chat} backHref={listAddress} /> : <MessagesPaneEmpty />}
    />
  );
}
