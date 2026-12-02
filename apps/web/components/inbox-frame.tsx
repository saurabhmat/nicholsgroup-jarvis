// The Mail page's two panes (T-349): the list on the left, the open mail on the right from `lg`; below `lg` one of them fills the screen. The list pane stays mounted (hidden with CSS) while a mail is
// open on the phone, so Back brings it back as it was. Metadata and layout only: no mail data is read here.
"use client";
import type { ReactNode } from "react";
import { useSelectedLayoutSegment } from "next/navigation";
import { cn } from "@nichols/ui";

/** Whether the pane's segment names a mail (null at /inbox; Next's own "__DEFAULT__" / "__PAGE__" markers are not a mail). */
export const isMailSegment = (segment: string | null): boolean => segment !== null && !segment.startsWith("__");

export function InboxFrame({ list, reader }: { list: ReactNode; reader: ReactNode }) {
  const open = isMailSegment(useSelectedLayoutSegment("reader"));
  return (
    <div data-testid="inbox-frame" data-open={open ? "true" : "false"} className="grid min-h-0 min-w-0 gap-4 lg:flex-1 lg:grid-cols-[minmax(320px,420px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
      <div data-testid="inbox-list-pane" className={cn("flex min-h-0 min-w-0 flex-col gap-4 lg:overflow-y-auto lg:overscroll-contain", open && "max-lg:hidden")}>
        {list}
      </div>
      <div data-testid="inbox-reader-pane" className={cn("min-h-0 min-w-0 lg:overflow-y-auto lg:overscroll-contain", !open && "max-lg:hidden")}>
        {reader}
      </div>
    </div>
  );
}
