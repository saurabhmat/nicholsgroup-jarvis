// The company list's row link (T-349): the same link as the group list's, plus "selected" when the address names this row's mail. Passed to InboxListRow as its `Anchor`; the group Inbox passes none.
"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@nichols/ui";

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function SelectableRowLink({ href, className, children }: { href: string; prefetch: false; className: string; children: ReactNode }) {
  const pathname = usePathname();
  const selected = decoded(pathname) === decoded(href.split("?")[0] ?? href);
  return (
    <Link href={href} prefetch={false} aria-current={selected ? "true" : undefined} data-selected={selected ? "true" : undefined} className={cn(className, selected && "bg-primary-tint")}>
      {children}
    </Link>
  );
}
