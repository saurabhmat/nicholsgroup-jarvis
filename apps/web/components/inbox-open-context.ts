// T-365: the Mail page's "a mail is being opened / a filter was pressed" context (a plain module: the client files that provide and read it are inbox-scope.tsx, inbox-bar.tsx, inbox-frame.tsx, selectable-row-link.tsx).
import { createContext, useContext } from "react";
import type { ListState } from "@/lib/inbox-bar";

/** What the row knows about the mail that is being opened (metadata the list already shows; drawn as text). */
export type OpenMail = { id: string; subject: string | null; sender: string; when: string; /** "Outlook · name@example.test" (the row's mailbox mark), when the row has one. */ source: string | null };

export type InboxScopeApi = {
  opening: OpenMail | null;
  begin(o: OpenMail): void;
  /** The server's pane for this mail is on screen. */
  settle(): void;
  /** The list state the address names. */
  current: ListState;
  /** A filter that was pressed and whose list has not arrived (null otherwise). */
  pending: ListState | null;
  press(s: ListState): void;
};

export const InboxScopeContext = createContext<InboxScopeApi | null>(null);
export const useInboxScope = (): InboxScopeApi | null => useContext(InboxScopeContext);
