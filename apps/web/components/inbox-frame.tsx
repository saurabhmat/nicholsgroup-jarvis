// The Mail page's two panes (T-349): the list on the left, the open mail on the right from `lg`; below `lg` one of them fills the screen. The list pane stays mounted (hidden with CSS) while a mail is
// open on the phone, so Back brings it back as it was. Metadata and layout only: no mail data is read here.
"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@nichols/ui";
import { isGroupListPath, isGroupMailPath, isListPath, isMailPath, phoneScroll } from "@/lib/inbox-links";
import { mailboxPreviewCss } from "@/lib/inbox-bar";
import { useInboxScope } from "./inbox-open-context";
import { InboxOpening } from "./inbox-opening";

export function InboxFrame({ list, reader, itemOpen = false }: { list: ReactNode; reader: ReactNode; /** T-401: the group Messages page has a Teams chat or a Signal conversation open by its address (components/messages-query-frame.tsx). */ itemOpen?: boolean }) {
  // From the address, not from useSelectedLayoutSegment (it kept the old value after browser Back, which would leave the list hidden on the phone).
  const pathname = usePathname();
  const scope = useInboxScope();
  // T-365: a click on a row counts as "a mail is open" from the same frame (the phone shows the pane at once).
  const opening = scope?.opening ?? null;
  const open = isMailPath(pathname) || isGroupMailPath(pathname) || itemOpen || opening !== null; // T-373: the group Mail page uses this frame too (`/group/inbox/<CODE>/<id>`)
  // T-365: a pressed filter narrows the rows already on screen (CSS only; it only HIDES). "Still waiting" is another list: nothing to narrow, and a waiting list is never narrowed.
  const pending = scope?.pending ?? null;
  const preview = pending && scope && scope.current.view !== "waiting" && pending.view !== "waiting" ? pending.view : null;
  const boxCss = pending && scope && scope.current.view !== "waiting" && pending.view !== "waiting" ? mailboxPreviewCss(pending.mailbox) : null;
  // On the phone the list is hidden with CSS while a mail is open, which resets the page's scroll: the mail starts at the top, and when the person closes it the list comes back where the row was tapped. Only the transition made here,
  // in this company's Mail page, counts: a frame that was hidden meanwhile (a page kept in the background) forgets what it knew (`was` = null) and the tap's note is disarmed, so arriving at the list from another page, from
  // the group Inbox or by a hard load never scrolls. Desktop scrolls inside the panes: no-op.
  const was = useRef<boolean | null>(null);
  const again = useRef<number | null>(null);
  useEffect(() => {
    const prev = was.current;
    was.current = open;
    if (prev === null || prev === open) return;
    if (!window.matchMedia("(max-width: 1023.98px)").matches) return;
    if (open) {
      if (again.current !== null) cancelAnimationFrame(again.current);
      again.current = null;
      window.scrollTo(0, 0);
      return;
    }
    const lane = pathname.split("/")[1] ?? "";
    if (phoneScroll.armed && phoneScroll.lane === lane && (isListPath(pathname) || isGroupListPath(pathname))) {
      phoneScroll.armed = false;
      const y = phoneScroll.y;
      window.scrollTo(0, y);
      // T-365: the list is now hidden at the CLICK, before the address changes, so the browser remembers the list's history entry at scroll 0 and puts that back right after a Back (after this effect, which React runs
      // inside the popstate event). The place of the tap is therefore set once more on the next frame, after the browser's own restore.
      again.current = requestAnimationFrame(() => {
        again.current = null;
        window.scrollTo(0, y);
      });
    }
  }, [open, pathname]);
  useEffect(
    () => () => {
      was.current = null;
      phoneScroll.armed = false;
      if (again.current !== null) cancelAnimationFrame(again.current);
      again.current = null;
    },
    [],
  );
  // T-361: both panes are cards (the same corner, border and background) with their tops on one line; each scrolls on its own and runs to the end of the window.
  // `relative` on both panes: a hidden label inside a row (`sr-only`, absolutely positioned) must be contained by its pane, or it escapes the pane's own scroll and makes the WINDOW as tall as the whole list.
  return (
    <div data-testid="inbox-frame" data-open={open ? "true" : "false"} className="grid min-h-0 min-w-0 gap-4 lg:flex-1 lg:grid-cols-[minmax(320px,420px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
      <div
        data-testid="inbox-list-pane"
        data-preview={preview ?? undefined}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-col rounded-card border border-border bg-card lg:overflow-y-auto lg:overscroll-contain",
          "[&[data-preview=unread]_li[data-unread=false]]:hidden [&[data-preview=important]_li[data-important=false]]:hidden",
          open && "max-lg:hidden",
        )}
      >
        {boxCss ? <style>{boxCss}</style> : null}
        {list}
      </div>
      <div data-testid="inbox-reader-pane" className={cn("relative min-h-0 min-w-0 rounded-card border border-border bg-card lg:overflow-y-auto lg:overscroll-contain", !open && "max-lg:hidden")}>
        {reader}
        {opening ? <InboxOpening mail={opening} /> : null}
      </div>
    </div>
  );
}
