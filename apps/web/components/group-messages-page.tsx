// Group Messages (T-315, docs/specs/group-view.md 11.4, 9.8): the chats of each member company's own Teams chat-list read, merged newest first, on `/group/messages`. Server components. The page gives
// the already-started reads (`readMessages`: the company Messages page's own connect state and `loadChatLists`, once per member); this waits for all of them, merges with the pure `mergeChats` and draws
// one row per (account, chat) with its company chip and account label. A row is a link into THAT company's own Messages page (`/{lane}/messages?conn=&chat=`, built from the row's own ids): reading
// the chat, sending (an approval) and live updates stay there. Here: no send, no subscription, no unread mark, no client script, no polling. Per company: connect states and failures link to that
// company's Messages page. Chat names and previews are untrusted text (rule 9): drawn as text, never stored or logged.
import Link from "next/link";
import { Badge, EmptyState, laneHref } from "@nichols/ui";
import { settled, type LaneResult, type MessagesRead } from "@/lib/group-home";
import { chipLabel, mergeChats, type ChatLane, type Company } from "@/lib/group-merge";
import { initialsOf } from "@/lib/chat-memory";
import { hrefFor } from "@/lib/messages-href";
import { LaneNotice } from "./group-lane-notice";

const LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";

type Notice = Company & { text: string; link: string };

export async function GroupMessages({ results }: { results: readonly Promise<LaneResult<MessagesRead>>[] }) {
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
    } else if (v.kind === "not_connected") add(r, "Teams is not connected.", "Sign in to Teams");
    else if (v.kind === "reconnect") add(r, "Your Teams sign-in expired.", "Reconnect in Teams");
    else if (v.kind === "paused") add(r, "Teams is paused for this company.", "Open its Teams");
    else if (v.kind === "no_chats") add(r, "Chats are not available for your Teams account.", "Open its Teams");
    else add(r, "Teams could not be reached. Reload in a minute.", "Open its Teams");
  }
  const rows = mergeChats(lanes);
  if (all.every((r) => r.state === "hidden" || r.state === "no_access")) return <EmptyState title="No messages to show" description="No company shows Teams messages to you here." />;
  return (
    <div data-testid="group-messages" className="flex flex-col gap-3">
      {notices.length > 0 ? (
        <div data-testid="group-messages-notices" className="flex flex-col gap-1">
          {notices.map((n, i) => (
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
              <Link href={hrefFor(company.laneId, row.key, null, row.conn)} prefetch={false} data-testid="group-chat-row" data-lane={company.laneId} data-conn={row.conn} className="flex min-h-14 items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/70 focus-visible:bg-muted">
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
      ) : notices.length === 0 ? (
        <EmptyState title="No chats yet" description="Your Teams chats appear here once there are some." />
      ) : null}
    </div>
  );
}
