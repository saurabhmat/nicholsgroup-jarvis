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

/** The sessionStorage key of "the previous history entry is this company's list" (set by the list's row link on click, read by the pane's back arrow). The value is the mail's path. */
export const listPrevKey = (laneId: string): string => `mail-pane:list-prev:${laneId}`;

/** The page's scroll position on the phone when a row was tapped (the list is hidden with CSS while a mail is open, which resets the page's scroll): the frame puts it back when the list shows again. Browser memory only. */
export const phoneScroll = { y: 0 };
