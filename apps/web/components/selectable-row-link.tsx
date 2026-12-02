// The company list's row link (T-349): the same link as the group list's, plus "selected" when the address names this row's mail. Passed to InboxListRow as its `Anchor`; the group Inbox passes none.
"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@nichols/ui";
import { listPrevKey, phoneScroll } from "@/lib/inbox-links";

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
  // The click makes the list the previous history entry: the pane's back arrow uses router.back() (the list returns from the router cache, scrolled) only when this note names the mail it is showing.
  const mark = () => {
    phoneScroll.y = window.scrollY;
    try {
      window.sessionStorage.setItem(listPrevKey(path.split("/")[1] ?? ""), path);
    } catch {
      // storage refused (private mode): the back arrow is then a plain link
    }
  };
  return (
    <Link href={href} prefetch={false} onClick={mark} aria-current={selected ? "true" : undefined} data-selected={selected ? "true" : undefined} className={cn(className, selected && "bg-primary-tint")}>
      {children}
    </Link>
  );
}
