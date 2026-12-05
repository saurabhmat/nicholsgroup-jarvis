"use client";
// T-362: a chat opens at once. The Messages screen (components/messages-scope.tsx) holds "the chat being opened" and the page's memory of the chats it has shown; this file is the small shared part:
//   - the context and its hook (null outside a Messages screen: a test, a failure card),
//   - `ChatRowLink`: a real link (open in a new tab and no-script still work) that, on a plain click, tells the screen which chat is being opened BEFORE the page navigates,
//   - `ChatSettled`: drawn by the server's conversation section when it has arrived: ends the "being opened" state.
// The address stays the source of truth. Nothing here is stored in the browser (no storage, no cookie) or on the server; chat text only ever lives in the page's own memory.
import Link from "next/link";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import type { RememberedChat } from "@/lib/chat-memory";

/** What the row knows about a chat that is being opened. `conn` is the account named in the address (null with one account); `rowConn` is always the row's own connection (the memory's key). */
export type Opening = { key: string; conn: string | null; rowConn: string; title: string; account: string | null; accountName: string | null };

export type OpenChatApi = {
  opening: Opening | null;
  begin(o: Opening): void;
  /** The server's conversation (or its failure card) for this chat is on screen. */
  settle(conn: string, chatKey: string): void;
  recall(conn: string, chatKey: string): RememberedChat | undefined;
  remember(conn: string, chatKey: string, value: RememberedChat): void;
};

export const OpenChatContext = createContext<OpenChatApi | null>(null);
export const useOpenChat = (): OpenChatApi | null => useContext(OpenChatContext);

/** A plain left click: no modifier key, not a new-tab or download link. */
const plainClick = (e: React.MouseEvent<HTMLAnchorElement>): boolean => !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

export function ChatRowLink({ opening, selected, children, ...rest }: { opening: Opening; selected: boolean; children: ReactNode } & Omit<React.ComponentProps<typeof Link>, "onClick" | "children">) {
  const api = useOpenChat();
  return (
    <Link
      {...rest}
      onClick={(e) => {
        if (selected || !plainClick(e)) return; // the open row stays as it is; a new-tab click opens nothing here
        api?.begin(opening);
      }}
    >
      {children}
    </Link>
  );
}

/** Rendered by the server's conversation section once its read is done (a conversation or a failure card): the "being opened" placeholder has done its work. */
export function ChatSettled({ conn, chatKey }: { conn: string; chatKey: string }) {
  const api = useOpenChat();
  const settle = api?.settle;
  useEffect(() => {
    settle?.(conn, chatKey);
  }, [settle, conn, chatKey]);
  return null;
}
