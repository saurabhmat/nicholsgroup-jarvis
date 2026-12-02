// The top line of the open mail (T-349): "← Mail" on the phone, "Close" from `lg`. Reads nothing from the mail. No effect runs here (the pane of an earlier mail stays in the page, hidden: nothing may move focus or write storage).
"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { listPrevKey } from "@/lib/inbox-links";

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
  const back = (e: React.MouseEvent<HTMLAnchorElement>) => {
    // Only a plain click, and only when the previous entry is this company's list (the row link noted this very mail): the list comes back from the router cache with its scroll. Otherwise the link is followed.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    try {
      if (window.sessionStorage.getItem(listPrevKey(laneId)) === decoded(pathname)) {
        e.preventDefault();
        window.sessionStorage.removeItem(listPrevKey(laneId));
        router.back();
      }
    } catch {
      // storage refused: follow the link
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
