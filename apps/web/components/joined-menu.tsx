"use client";
// T-364: the menu form of the joined control (components/joined-control.tsx): a native <details> with the current choice as its button; a choice (or Escape) closes it again.
import { useRef, type ReactNode } from "react";

export function JoinedMenu({ summary, summaryLabel, children }: { summary: ReactNode; summaryLabel: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const close = () => {
    if (ref.current) ref.current.open = false;
  };
  return (
    <details ref={ref} data-testid="joined-menu" className="group/menu relative max-w-full" onKeyDown={(e) => e.key === "Escape" && close()}>
      <summary aria-label={summaryLabel} className="inline-flex max-w-full cursor-pointer list-none items-center gap-2 whitespace-nowrap rounded-control border border-border bg-card px-3 py-1.5 text-body font-medium marker:hidden max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 truncate">{summary}</span>
        <span aria-hidden className="text-small text-muted-foreground">
          ▾
        </span>
      </summary>
      <ul onClick={close} className="absolute left-0 top-full z-20 mt-1 flex min-w-full flex-col overflow-hidden rounded-control border border-border bg-card shadow-lg">
        {children}
      </ul>
    </details>
  );
}
