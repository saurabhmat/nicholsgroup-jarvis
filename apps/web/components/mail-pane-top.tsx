// The top line of the open mail (T-349): "← Mail" on the phone, "Close" (an ✕ link, T-361) from `lg`. Reads nothing from the mail. The only effect is a CLEANUP that forgets this mail's own "the list is the previous entry" note when the pane stops being shown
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
  // T-361: two pieces for the pane's header row (a flex-wrap row, see message-page.tsx): "← Mail" on its own line on the phone, and from `lg` the close mark (an ✕ link named "Close") at the right of the actions.
  return (
    <>
      <Link href={listHref} onClick={back} data-testid="mail-pane-back" className="order-first basis-full text-body font-medium text-primary hover:underline lg:hidden">
        ← Mail
      </Link>
      <Link
        href={listHref}
        aria-label="Close"
        data-testid="mail-pane-close"
        className="order-4 inline-flex size-9 shrink-0 items-center justify-center rounded-control border border-border text-body text-muted-foreground transition-colors hover:bg-accent hover:text-foreground max-lg:hidden"
      >
        <span aria-hidden>✕</span>
      </Link>
    </>
  );
}
