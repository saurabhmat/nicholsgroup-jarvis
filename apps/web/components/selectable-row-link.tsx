// The company list's row link (T-349; T-373: the group list uses it too): a link plus "selected" when the address names this row's mail. Passed to InboxListRow as its `Anchor`; the group Inbox passes none.
"use client";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { dropListPrev, isGroupMailPath, isMailPath, noteListPrev, phoneScroll } from "@/lib/inbox-links";
import { createIntent, createReadAhead } from "@/lib/read-ahead";
import { useInboxScope, type OpenMail } from "./inbox-open-context";

/** T-365: the page's read-aheads in flight (module memory only, shared by every row). */
const readAhead = createReadAhead();
/** A plain left click: no modifier key, not a new-tab or download link. */
const plainClick = (e: React.MouseEvent<HTMLAnchorElement>): boolean => !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function SelectableRowLink({ href, className, children, open }: { href: string; prefetch: false; className: string; children: ReactNode; open?: OpenMail }) {
  const pathname = usePathname();
  const scope = useInboxScope();
  // T-365: read ahead on intent: after 120 ms of the pointer resting on the row, on keyboard focus, or on touch start, THIS link's prefetch is switched on (the docs' hover pattern), if fewer than 3 are in flight.
  const [warm, setWarm] = useState(false);
  const intent = useMemo(() => createIntent(() => readAhead.start(href) && setWarm(true)), [href]);
  useEffect(() => intent.leave, [intent]); // a timer never outlives the row
  const path = decoded(href.split("?")[0] ?? href);
  const selected = decoded(pathname) === path;
  // A tap on a row of the list makes the list the previous history entry: the pane's back arrow then uses router.back() (the list returns from the router cache, scrolled). If a mail is already open
  // (the list is beside it on desktop), the previous entry is that mail, not the list: no note, and the arrow is the plain link.
  const lane = path.split("/")[1] ?? "";
  const mark = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!selected && open && plainClick(e)) scope?.begin(open); // the mail's header is drawn from this row in the same frame; a new-tab click opens nothing here
    if (isMailPath(decoded(pathname)) || isGroupMailPath(decoded(pathname))) {
      dropListPrev(lane);
      return;
    }
    noteListPrev(lane, path);
    phoneScroll.armed = true;
    phoneScroll.lane = lane;
    phoneScroll.y = window.scrollY;
  };
  return (
    <Link
      href={href}
      prefetch={warm ? true : false}
      onClick={mark}
      onPointerEnter={(e) => e.pointerType !== "touch" && intent.enter()}
      onPointerLeave={intent.leave}
      onFocus={intent.now}
      onTouchStart={intent.now}
      aria-current={selected ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      className={className}
    >
      {children}
    </Link>
  );
}
