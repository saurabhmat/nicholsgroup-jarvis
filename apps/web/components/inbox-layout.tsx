// The Mail layout's server parts (T-349): the header and the empty pane. The two panes themselves are the client frame (inbox-frame.tsx).
import type { ReactNode } from "react";
import { PageHeader } from "@nichols/ui";
import { InboxFrame } from "./inbox-frame";
import { LaneEyebrow } from "./module-page";

/** The header and the frame (synchronous; the lane name streams in its own Suspense inside LaneEyebrow). */
export function InboxLayoutShell({ params, list, reader }: { params: Promise<{ laneId: string }>; list: ReactNode; reader: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[44rem]" data-testid="inbox-page">
      <PageHeader eyebrow={<LaneEyebrow params={params} />} title="Mail" />
      <InboxFrame list={list} reader={reader} />
    </div>
  );
}

/** The pane when no mail is open. */
export function EmptyReader() {
  return (
    <div data-testid="inbox-reader-empty" className="flex min-h-48 items-center justify-center rounded-card border border-dashed border-border p-6 text-body text-muted-foreground">
      Select a mail to read it.
    </div>
  );
}
