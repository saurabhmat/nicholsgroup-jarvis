// The Mail page's two panes (T-349): the list on the left, the open mail on the right from `lg`; below `lg` one of them fills the screen. The list pane stays mounted (hidden with CSS) while a mail is
// open on the phone, so Back brings it back as it was. Metadata and layout only: no mail data is read here.
"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@nichols/ui";
import { isMailPath, phoneScroll } from "@/lib/inbox-links";

export function InboxFrame({ list, reader }: { list: ReactNode; reader: ReactNode }) {
  // From the address, not from useSelectedLayoutSegment (it kept the old value after browser Back, which would leave the list hidden on the phone).
  const open = isMailPath(usePathname());
  // On the phone the list is hidden with CSS while a mail is open, which resets the page's scroll: the mail starts at the top, and the list comes back where the tap was. (Only this one frame runs it; desktop scrolls inside the panes.)
  const was = useRef(open);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    if (!window.matchMedia("(max-width: 1023.98px)").matches) return;
    window.scrollTo(0, open ? 0 : phoneScroll.y);
  }, [open]);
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
