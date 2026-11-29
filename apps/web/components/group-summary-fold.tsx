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
    <details ref={ref} {...(testId ? { "data-testid": testId } : {})} className="min-w-0 rounded-card border border-border bg-card p-6 text-body text-card-foreground shadow-card">
      <summary className="flex min-h-11 cursor-pointer items-center md:min-h-0">
        <h2 className="font-heading text-card-title font-semibold text-foreground">{title}</h2>
      </summary>
      <div className="mt-4 flex flex-col gap-3">{children}</div>
    </details>
  );
}
