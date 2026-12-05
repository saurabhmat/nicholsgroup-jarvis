"use client";
// T-363: the Calendar's navigation, fast to feel. Every control is still a real link (`?view=…&date=…`: open in a new tab and no-script work, the address is the source of truth). What is added is
// the feedback: while a link's navigation is pending (`useLinkStatus`, which the docs give for a dynamic route that cannot be prefetched with its data) the pressed control is marked at once, the old
// grid STAYS on screen (slightly dimmed, aria-busy) until the new one is drawn, and a thin progress line runs under the toolbar. The grid itself stays server-rendered. Nothing is read or stored here.
import Link, { useLinkStatus } from "next/link";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "@nichols/ui";

type Nav = { pendingHref: string | null; report(href: string, pending: boolean): void };
const NavCtx = createContext<Nav | null>(null);

/** Inside a link: tells the frame this link is (no longer) pending. Before paint (layout effect), so the pressed control is marked in the same frame as the press. */
function PendingMark({ href }: { href: string }) {
  const { pending } = useLinkStatus();
  const nav = useContext(NavCtx);
  const report = nav?.report;
  useLayoutEffect(() => {
    report?.(href, pending);
    return () => report?.(href, false);
  }, [report, href, pending]);
  return null;
}

/** The Calendar's ONE card: the toolbar as its header row (with the progress line), the views below it, scrolling on their own on a wide window. */
export function CalendarFrame({ testId, header, children }: { testId: string; header: ReactNode; children: ReactNode }) {
  const [pendingHref, setPending] = useState<string | null>(null);
  const report = useCallback((href: string, pending: boolean) => setPending((p) => (pending ? href : p === href ? null : p)), []);
  const nav = useMemo<Nav>(() => ({ pendingHref, report }), [pendingHref, report]);
  const busy = pendingHref !== null;
  return (
    <NavCtx.Provider value={nav}>
      <div data-testid={testId} className="flex min-w-0 flex-col overflow-hidden rounded-card border border-border bg-card lg:min-h-0 lg:flex-1">
        <div className="relative shrink-0 border-b border-border px-3 py-3 sm:px-4">
          {header}
          <div aria-hidden data-testid="calendar-progress" data-busy={busy ? "true" : "false"} className={cn("absolute inset-x-0 bottom-0 h-0.5 bg-primary opacity-0 transition-opacity", busy && "opacity-100 motion-safe:animate-pulse")} />
        </div>
        <div data-testid="calendar-body" aria-busy={busy ? true : undefined} className={cn("relative flex min-w-0 flex-col gap-3 p-3 transition-opacity sm:p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain", busy && "opacity-60")}>
          {children}
        </div>
      </div>
    </NavCtx.Provider>
  );
}

/**
 * A Calendar link. `onClassName` / `offClassName` make it one cell of a joined control: it is "on" when it is the current one, or, while any link is pending, when it is the one pressed. Without them
 * it is a plain link (`className`); `aria-current` is passed through for a date.
 */
export function NavLink({ href, className, onClassName, offClassName, current = false, among, ariaCurrent, label, children }: { href: string; /** The joined control's links: a pending press among them moves the "on" mark; a press elsewhere (an arrow) leaves it. */ among?: readonly string[]; className?: string; onClassName?: string; offClassName?: string; current?: boolean; ariaCurrent?: "page" | "date"; label?: string; children: ReactNode }) {
  const nav = useContext(NavCtx);
  const joined = onClassName !== undefined;
  const on = joined && (nav?.pendingHref && among?.includes(nav.pendingHref) ? nav.pendingHref === href : current);
  return (
    <Link href={href} scroll={false} aria-label={label} aria-current={joined ? (on ? "page" : undefined) : ariaCurrent} data-pending={nav?.pendingHref === href ? "true" : undefined} className={cn(className, joined && (on ? onClassName : offClassName))}>
      {children}
      <PendingMark href={href} />
    </Link>
  );
}
