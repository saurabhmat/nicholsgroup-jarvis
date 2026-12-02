// The company list's row link (T-349): the same link as the group list's, plus "selected" when the address names this row's mail. Passed to InboxListRow as its `Anchor`; the group Inbox passes none.
"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@nichols/ui";
import { dropListPrev, isMailPath, noteListPrev, phoneScroll } from "@/lib/inbox-links";

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function SelectableRowLink({ href, className, children }: { href: string; prefetch: false; className: string; children: ReactNode }) {
  const pathname = usePathname();
  const path = decoded(href.split("?")[0] ?? href);
  const selected = decoded(pathname) === path;
  // A tap on a row of the list makes the list the previous history entry: the pane's back arrow then uses router.back() (the list returns from the router cache, scrolled). If a mail is already open
  // (the list is beside it on desktop), the previous entry is that mail, not the list: no note, and the arrow is the plain link.
  const lane = path.split("/")[1] ?? "";
  const mark = () => {
    if (isMailPath(decoded(pathname))) {
      dropListPrev(lane);
      return;
    }
    noteListPrev(lane, path);
    phoneScroll.armed = true;
    phoneScroll.lane = lane;
    phoneScroll.y = window.scrollY;
  };
  return (
    <Link href={href} prefetch={false} onClick={mark} aria-current={selected ? "true" : undefined} data-selected={selected ? "true" : undefined} className={cn(className, selected && "bg-primary-tint")}>
      {children}
    </Link>
  );
}
