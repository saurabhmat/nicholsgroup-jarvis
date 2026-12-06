// T-373 (D-115): the group Mail layout draws the header and the two panes once, as the company's does (app/[laneId]/inbox/layout.tsx). `children` is the list (page.tsx, or default.tsx on a hard load of a mail address); `reader` is
// the pane (@reader): the open mail, read live under its own company's checks, or the empty pane. A layout is not drawn again when only the pane's segment changes, so a row click leaves the list mounted and scrolled.
// The layout reads no address and starts no read; the group access check runs here and in every page and slot page.
import type { ReactNode } from "react";
import { PageHeader } from "@nichols/ui";
import { loadGroup } from "@/lib/group-page";
import { InboxFrame } from "@/components/inbox-frame";
import { InboxScope } from "@/components/inbox-scope";

export const maxDuration = 60;

export default async function GroupInboxLayout({ children, reader }: { children: ReactNode; reader: ReactNode }) {
  const group = await loadGroup();
  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[44rem]" data-testid="group-inbox-page">
      <PageHeader eyebrow={group.name} title="Mail" />
      <InboxScope>
        <InboxFrame list={children} reader={reader} />
      </InboxScope>
    </div>
  );
}
