// The source bar of the company's Messages page (T-396; docs/specs/signal.md 9.1): one entry per source the company has ("Signal" now; WhatsApp would be a second one later). With one source the bar is not
// drawn and the page is that source's view. Fixed labels only; no data.
import { cn } from "@nichols/ui";

export type MessageSource = { key: string; label: string; active: boolean };

export function SourceBar({ sources }: { sources: readonly MessageSource[] }) {
  if (sources.length < 2) return null;
  return (
    <nav aria-label="Message sources" data-testid="signal-source-bar" className="flex flex-wrap gap-2">
      {sources.map((s) => (
        <span key={s.key} aria-current={s.active ? "true" : undefined} className={cn("rounded-full border px-3 py-1 text-small", s.active ? "border-primary bg-primary-tint text-foreground" : "border-border text-muted-foreground")}>
          {s.label}
        </span>
      ))}
    </nav>
  );
}
