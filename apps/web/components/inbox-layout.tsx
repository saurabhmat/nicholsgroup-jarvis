// The Mail layout's server parts (T-349): the header and the empty pane. The two panes themselves are the client frame (inbox-frame.tsx).
import { Suspense, type ReactNode } from "react";
import { PageHeader } from "@nichols/ui";
import { InboxFrame } from "./inbox-frame";
import { LaneEyebrow } from "./module-page";
import { InboxBar } from "./inbox-bar";
import { InboxBarData } from "./inbox-bar-data";
import { InboxScope } from "./inbox-scope";

/** The header and the frame (synchronous; the lane name streams in its own Suspense inside LaneEyebrow). */
export function InboxLayoutShell({ params, list, reader }: { params: Promise<{ laneId: string }>; list: ReactNode; reader: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[44rem]" data-testid="inbox-page">
      <PageHeader eyebrow={<LaneEyebrow params={params} />} title="Mail" />
      {/* T-364: ONE bar above both panes (the view control at once, the account control when the mailboxes have been read); T-365: the scope holds "a mail is being opened" and "a filter was pressed". */}
      <InboxScope>
        <Suspense fallback={<InboxBar />}>
          <InboxBarData params={params} />
        </Suspense>
        <InboxFrame list={list} reader={reader} />
      </InboxScope>
    </div>
  );
}

/** The pane when no mail is open. */
export function EmptyReader() {
  return (
    <div data-testid="inbox-reader-empty" className="flex h-full min-h-48 items-center justify-center p-6 text-body text-muted-foreground">
      Select a mail to read it.
    </div>
  );
}
