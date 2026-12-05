"use client";
// T-365: Mail shows a click at once. This scope (wrapped around the bar and the two panes by the Mail layout) holds
//   - the mail being opened (set by a plain click on a row BEFORE the page navigates; the pane then draws that mail's header from the row, components/inbox-opening.tsx),
//   - the filter that was pressed (the bar marks it in the same frame; the list pane narrows the rows already on screen with CSS).
// Both are memory of the open page only: nothing is stored in the browser, and each one ends when the address moves on (a filter) or when the server's pane is on screen (a mail). The address stays the source of truth.
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { listStateOf, type ListState } from "@/lib/inbox-bar";
import { InboxScopeContext, type InboxScopeApi, type OpenMail } from "./inbox-open-context";

const lastSegment = (pathname: string): string => {
  const s = pathname.split("?")[0]?.split("/").filter((p) => p !== "").pop() ?? "";
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function InboxScope({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const addr = `${pathname}?${search.toString()}`;
  const current = useMemo(() => listStateOf(search), [search]);
  const [opening, setOpening] = useState<(OpenMail & { addr: string }) | null>(null);
  const [pending, setPending] = useState<{ state: ListState; addr: string } | null>(null);
  // A mail being opened counts until the address moves to anything other than that mail; a pressed filter until the address moves at all.
  const openLive = opening !== null && (opening.addr === addr || lastSegment(pathname) === opening.id) ? opening : null;
  const pendingLive = pending !== null && pending.addr === addr ? pending.state : null;
  // what is no longer live is forgotten (state adjusted during render, as React documents), so it can never come back when the address returns to it
  if (opening && !openLive) setOpening(null);
  if (pending && !pendingLive) setPending(null);
  const settle = useCallback(() => setOpening(null), []); // stable: the pane's marker runs once, when the pane arrives
  const api = useMemo<InboxScopeApi>(
    () => ({
      opening: openLive,
      begin: (o) => setOpening({ ...o, addr }),
      settle,
      current,
      pending: pendingLive,
      press: (s) => setPending({ state: s, addr }),
    }),
    [openLive, pendingLive, current, addr, settle],
  );
  return <InboxScopeContext.Provider value={api}>{children}</InboxScopeContext.Provider>;
}
