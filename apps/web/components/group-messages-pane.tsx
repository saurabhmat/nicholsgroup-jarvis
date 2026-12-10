// Group Messages, the open Teams chat or Signal conversation (T-401): the right pane of the one Messages page when the address names one by query. Server component. It waits for the SAME reads the list started
// (`startMessagesReads`, once per request) and opens only a row they returned: the Teams pair (`conn`, `chat`) of one returned chat, or the Signal pair (`signal`, `signal_company`) of one returned conversation. The company is
// the ROW's own (a member), never a string from the address. Teams: the company's own conversation side with its Send box (components/chat-side-pane.tsx); Signal: the company's own conversation with its composer and gates
// (components/signal/signal-group-pane.tsx). An address that matches no returned row opens nothing (one fixed line and a way back). A mail opens at its own path (the reader page), not here.
import Link from "next/link";
import { GROUP_BASE } from "@nichols/ui";
import { settled, type LaneResult, type MessagesRead, type SignalRead } from "@/lib/group-home";
import { companyChoice, messagesAllAddress, openChatOf, openSignalOf, sourceChoice, SOURCES } from "@/lib/group-messages-address";
import { MessagesPaneAlone } from "./chat-side-pane";
import { SignalGroupPane } from "./signal/signal-group-pane";

const BASE = `${GROUP_BASE}/messages`;

export async function GroupMessagesPane({ teams, signal, query }: { teams: readonly Promise<LaneResult<MessagesRead>>[]; signal: readonly Promise<LaneResult<SignalRead>>[]; query: Record<string, string | string[] | undefined> }) {
  const [teamsAll, signalAll] = await Promise.all([settled(teams), settled(signal)]);
  const chats = teamsAll.flatMap((r) => (r.state === "ok" && r.value.kind === "chats" ? r.value.rows.map((row) => ({ laneId: r.laneId, laneName: r.laneName, conn: row.conn, key: row.key })) : []));
  const convs = signalAll.flatMap((r) => (r.state === "ok" ? r.value.rows.map((row) => ({ laneId: r.laneId, laneName: r.laneName, id: row.id })) : []));
  // The list's own filters, kept only when they hold (the same lookups as the list's): the phone's back arrow returns to the list as it was.
  const source = sourceChoice(SOURCES, query);
  const company = companyChoice([...chats, ...convs].map((x) => x.laneId), query);
  const listHref = messagesAllAddress(BASE, { source, company });
  const chat = openChatOf(chats.map((c) => ({ laneId: c.laneId, conn: c.conn, key: c.key })), query);
  if (chat !== null) {
    const lane = chats.find((c) => c.laneId === chat.laneId);
    if (lane) return <MessagesPaneAlone laneId={lane.laneId} laneName={lane.laneName} conn={chat.conn} chatKey={chat.chat} backHref={listHref} />;
  }
  const conv = openSignalOf(convs.map((c) => ({ laneId: c.laneId, id: c.id })), query);
  if (conv !== null) {
    const lane = convs.find((c) => c.laneId === conv.laneId);
    if (lane) {
      const pagesRaw = query.pages;
      return <SignalGroupPane laneId={lane.laneId} laneName={lane.laneName} conversationId={conv.id} pages={Array.isArray(pagesRaw) ? pagesRaw[0] : pagesRaw} listHref={listHref} openHref={messagesAllAddress(BASE, { source, company, signal: conv })} />;
    }
  }
  return (
    <div data-testid="group-messages-pane-missing" className="flex flex-col gap-2 p-4">
      <Link href={listHref} prefetch={false} aria-label="Back to the list" className="inline-flex min-h-11 min-w-11 items-center text-primary lg:hidden">
        <span aria-hidden>←</span>
      </Link>
      <p className="text-body text-muted-foreground">That conversation is not available.</p>
    </div>
  );
}
