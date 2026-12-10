// T-401: the reads of the group's one Messages page, started ONCE per request and shared by the list (app/group/messages/page.tsx, default.tsx) and the pane (app/group/messages/@reader/page.tsx), which both need the
// Teams and Signal answers (the pane checks its address against the rows the reads returned). `cache` is React's per-request memo: no key, nothing outlives the request, nothing is stored. The Inbox read is given NO address
// (`{}`): the first page of every company's Inbox, as the group Mail page starts it; the page's own filters narrow what was read and never change what is asked. No new read: these are today's three group readers.
import { cache } from "react";
import { loadGroup } from "./group-page";
import { readInbox, readMessages, readSignal } from "./group-home";

export const startMessagesReads = cache(async () => {
  const group = await loadGroup();
  return { inbox: readInbox(group, {}), teams: readMessages(group), signal: readSignal(group) };
});
