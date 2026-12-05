// T-362: the open page's memory of the chats it has shown (memory only: a Map in the page's own JavaScript; never written to browser storage, never sent to the server, rule 6).
// One memory is made per mounted Messages screen (components/messages-scope.tsx), never at module level, so it cannot be shared by another company or another person: it dies with the page.
import type { MessageView } from "./teams-chats";

/** What a conversation had on screen: the header's facts and the messages (newest last). */
export type RememberedChat = { title: string; subtitle: string; account: string | null; accountName: string | null; openUrl: string; group: boolean; messages: MessageView[] };

/** The most chats kept; the oldest is dropped first. */
export const CHAT_MEMORY_CAP = 20;

export type ChatMemory = { get(key: string): RememberedChat | undefined; set(key: string, value: RememberedChat): void; size(): number };

/** The memory's key: the company, the account (connection) and the chat. A chat of another account or company is another key. */
export const memoryKey = (laneId: string, conn: string, chatKey: string): string => `${laneId}\u0000${conn}\u0000${chatKey}`;

export function createChatMemory(cap: number = CHAT_MEMORY_CAP): ChatMemory {
  const m = new Map<string, RememberedChat>();
  return {
    get: (key) => m.get(key),
    set(key, value) {
      m.delete(key); // a chat written again is the newest
      m.set(key, value);
      while (m.size > cap) {
        const oldest = m.keys().next();
        if (oldest.done) break;
        m.delete(oldest.value);
      }
    },
    size: () => m.size,
  };
}

/** "Ann Lee" -> "AL", "Finance" -> "F": the round mark of a row (first letters of the first two words). */
export function initialsOf(title: string): string {
  const words = title.trim().split(/\s+/).filter((w) => w !== "");
  const letters = words.slice(0, 2).map((w) => Array.from(w).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? "");
  const s = letters.join("").toUpperCase();
  return s === "" ? "#" : s;
}
