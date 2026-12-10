// Links into Jarvis's own inbox (T-234 part 2). "Open" on Home goes here, never to a Google page: the thread view shows the message
// (read live, never stored) and offers "Open in Gmail" from there. The id is Gmail's message id, encoded as one path segment.
import { laneHref } from "@nichols/ui";

export const inboxHref = (laneId: string, messageId: string): string => laneHref(laneId, `inbox/${encodeURIComponent(messageId)}`);

/**
 * T-349: whether an address is a mail OPEN in the Mail page's pane: `/{lane}/inbox/<something>`. `/{lane}/inbox` (the list, with or without a query) is not; the group scope has no pane (`/group/...` is never a mail).
 * Derived from the address, not from a router segment hook (which stayed on the old value after browser Back).
 */
export function isMailPath(pathname: string): boolean {
  const parts = pathname.split("?")[0]?.split("/").filter((p) => p !== "") ?? [];
  return parts.length >= 3 && parts[0] !== "group" && parts[1] === "inbox";
}

/** T-373: whether an address is a mail OPEN in the GROUP Mail pane: `/group/inbox/<CODE>/<id>` (exactly four parts); T-401: or in the one Messages page, `/group/messages/<CODE>/<id>`. The company forms above and below are unchanged. */
export function isGroupMailPath(pathname: string): boolean {
  const parts = pathname.split("?")[0]?.split("/").filter((p) => p !== "") ?? [];
  return parts.length === 4 && parts[0] === "group" && (parts[1] === "inbox" || parts[1] === "messages");
}

/** T-373: whether an address is the group's Mail list itself (`/group/inbox`, with or without a query); T-401: or the one Messages page (`/group/messages`). */
export function isGroupListPath(pathname: string): boolean {
  const parts = pathname.split("?")[0]?.split("/").filter((p) => p !== "") ?? [];
  return parts.length === 2 && parts[0] === "group" && (parts[1] === "inbox" || parts[1] === "messages");
}

/**
 * T-401: whether the address of the group Messages page has a Teams chat (`conn` and `chat`) or a Signal conversation (`signal`) open. Only the SHAPE is looked at (the pane checks the values against what the reads returned):
 * the frame uses it to give a phone the pane instead of the list.
 */
export function isGroupItemOpen(pathname: string, params: { get(name: string): string | null }): boolean {
  const parts = pathname.split("?")[0]?.split("/").filter((p) => p !== "") ?? [];
  if (!(parts.length === 2 && parts[0] === "group" && parts[1] === "messages")) return false;
  return (params.get("conn") !== null && params.get("chat") !== null) || params.get("signal") !== null;
}

const LIST_FILTERS = new Set(["unread", "important"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The list's own query (filter, mailbox, view; never the cursor) taken from an address's search params, rebuilt from the values it accepts: what a row link carries and what "Close" returns to. "" when there is none. */
export function listQueryOf(params: Record<string, string | string[] | undefined>): string {
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
  const q = new URLSearchParams();
  if (one(params.view) === "waiting") q.set("view", "waiting");
  else {
    const f = one(params.filter);
    if (f && LIST_FILTERS.has(f)) q.set("filter", f);
    const box = one(params.mailbox);
    if (box && UUID.test(box)) q.set("mailbox", box.toLowerCase());
  }
  return q.toString();
}

const LIST_PREV_PREFIX = "mail-pane:list-prev:";
/** The browser-memory note "the previous history entry is this company's list, reached by the row click that opened this mail" (lane to the mail's path). It lives in this document only (a hard load, a reload or another tab never has it) and a pane clears its own note when it stops being shown. */
const listPrev = new Map<string, string>();
export const noteListPrev = (laneId: string, mailPath: string): void => void listPrev.set(laneId, mailPath);
export const dropListPrev = (laneId: string): void => void listPrev.delete(laneId);
export const listPrevIs = (laneId: string, mailPath: string): boolean => listPrev.get(laneId) === mailPath;

/** Whether an address is the company's list itself (`/{lane}/inbox`, with or without a query). */
export function isListPath(pathname: string): boolean {
  const parts = pathname.split("?")[0]?.split("/").filter((p) => p !== "") ?? [];
  return parts.length === 2 && parts[0] !== "group" && parts[1] === "inbox";
}

/** The page's scroll position on the phone when a row was tapped (the list is hidden with CSS while a mail is open, which resets the page's scroll). Armed by that tap for that company, used once by the frame when the person closes the mail, and disarmed when the frame is hidden. */
export const phoneScroll = { armed: false, lane: "", y: 0 };

/** Sign-out: forgets every note (memory, and any `mail-pane:list-prev:*` key an older version wrote to sessionStorage) and the armed scroll. */
export function clearListPrevNotes(): void {
  listPrev.clear();
  phoneScroll.armed = false;
  try {
    const store = window.sessionStorage;
    for (let i = store.length - 1; i >= 0; i--) {
      const k = store.key(i);
      if (k?.startsWith(LIST_PREV_PREFIX)) store.removeItem(k);
    }
  } catch {
    // storage refused: nothing to remove
  }
}
