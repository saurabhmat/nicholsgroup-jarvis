"use client";
// A company's summary card on the group Home, folded under its title on a phone (a native <details>: it works without JavaScript) and open from md up (T-310, docs/specs/group-view.md 10.4, 14).
// The open or closed state is NOT stored anywhere (spec P-8: no persisted client state keyed by the group): the card is closed on the server and on the first client render, and a screen at
// least 768 px wide opens it once after mount. The person can fold it either way; a refresh of the page data keeps what they did.
import { useEffect, useRef, type ReactNode } from "react";

export function GroupSummaryFold({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (typeof window.matchMedia === "function" && window.matchMedia("(min-width: 768px)").matches && ref.current) ref.current.open = true;
  }, []);
  return (
    <details ref={ref} {...(testId ? { "data-testid": testId } : {})} className="group/fold min-w-0 rounded-card border border-border bg-card p-6 text-body text-card-foreground shadow-card">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 md:min-h-0">
        <h2 className="font-heading text-card-title font-semibold text-foreground">{title}</h2>
        {/* The flex layout removes the native marker; this one says the card opens, and turns when it is open. From 768 px the card is always open, so it is not drawn. Decorative (the title is the name). */}
        <svg aria-hidden="true" focusable="false" data-testid="group-fold-marker" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="size-5 shrink-0 text-muted-foreground transition-transform group-open/fold:rotate-180 md:hidden">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </summary>
      <div className="mt-4 flex flex-col gap-3">{children}</div>
    </details>
  );
}
