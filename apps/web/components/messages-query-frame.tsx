"use client";
// T-401: the frame of the group Messages page: the Mail page's own two panes (components/inbox-frame.tsx) plus the one thing the address adds, a Teams chat or a Signal conversation opened by query
// (`?conn=&chat=` or `?signal=`), so a phone shows that pane instead of the list. Only the SHAPE of the address is read here (lib/inbox-links.ts); the pane looks the values up in what the reads returned.
import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { isGroupItemOpen } from "@/lib/inbox-links";
import { InboxFrame } from "./inbox-frame";

export function MessagesQueryFrame({ list, reader }: { list: ReactNode; reader: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  return <InboxFrame list={list} reader={reader} itemOpen={isGroupItemOpen(pathname, search)} />;
}
