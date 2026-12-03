// The top line of the open mail (T-349): "← Mail" on the phone, "Close" from `lg`. Reads nothing from the mail. The only effect is a CLEANUP that forgets this mail's own "the list is the previous entry" note when the pane stops being shown
// (a hidden earlier pane stays in the page): a note lives only while the mail it opened is on screen. It never moves focus and never touches another mail's note.
"use client";
import Link from "next/link";
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { dropListPrev, listPrevIs } from "@/lib/inbox-links";

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** `listHref` is `/{lane}/inbox` plus the list's query (built on the server from the accepted keys only). */
export function MailPaneTop({ laneId, listHref }: { laneId: string; listHref: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const here = decoded(pathname);
  useEffect(
    () => () => {
      if (listPrevIs(laneId, here)) dropListPrev(laneId);
    },
    [laneId, here],
  );
  const back = (e: React.MouseEvent<HTMLAnchorElement>) => {
    // Only a plain click, and only when the previous entry is this company's list reached by the row click that opened THIS mail: the list comes back from the router cache with its scroll. Otherwise the link is followed.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (listPrevIs(laneId, here)) {
      e.preventDefault();
      dropListPrev(laneId);
      router.back();
    }
  };
  return (
    <div className="flex items-center justify-between gap-3">
      <Link href={listHref} onClick={back} data-testid="mail-pane-back" className="text-body font-medium text-primary hover:underline lg:hidden">
        ← Mail
      </Link>
      <Link href={listHref} data-testid="mail-pane-close" className="text-body font-medium text-primary hover:underline max-lg:hidden">
        Close
      </Link>
    </div>
  );
}
