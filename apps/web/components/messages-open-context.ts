// T-362: the "chat being opened" context (a plain module: the client files that provide and read it are in components/messages-scope.tsx and components/messages-open.tsx).
import { createContext, useContext } from "react";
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
