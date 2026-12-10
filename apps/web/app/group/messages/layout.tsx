// T-401 (Saurabh, Dec 10, 2026): the group's ONE Messages page. The layout draws the header and the two panes once, as the group Mail page's does (app/group/inbox/layout.tsx): `children` is the list (page.tsx, or default.tsx on a
// hard load of a mail address); `reader` is the pane (@reader): an open mail (`/group/messages/<CODE>/<id>`), a Teams chat or a Signal conversation opened by query, or the empty pane. The layout reads no address and starts no read.
import type { ReactNode } from "react";
import { PageHeader } from "@nichols/ui";
import { loadGroup } from "@/lib/group-page";
import { MessagesQueryFrame } from "@/components/messages-query-frame";
import { InboxScope } from "@/components/inbox-scope";

export const maxDuration = 60;

export default async function GroupMessagesLayout({ children, reader }: { children: ReactNode; reader: ReactNode }) {
  const group = await loadGroup();
  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[44rem]" data-testid="group-messages-page">
      <PageHeader eyebrow={group.name} title="Messages" />
      <InboxScope>
        <MessagesQueryFrame list={children} reader={reader} />
      </InboxScope>
    </div>
  );
}
