// T-364: ONE "joined control" for the filters of Mail, Teams and the group pages: its entries in one rounded border, the active one filled with the primary colour, exactly as wide as its entries
// (never stretched, no filler behind it). Too wide for its place it scrolls sideways inside itself (no visible bar) and never wraps; with more entries than `menuAbove` it is drawn as a menu instead (a
// native <details>, closed again by the small client part in joined-menu.tsx). Plain module: usable from server and client components. Entries are links (`href`) or buttons (`onSelect`).
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@nichols/ui";
import { JoinedMenu } from "./joined-menu";

export type JoinedEntry = {
  key: string;
  label: ReactNode;
  active: boolean;
  href?: string;
  /** Called on a click (a link entry keeps its address; a button entry has nothing else). */
  onSelect?: () => void;
  /** The full name (a tooltip). */
  title?: string;
  /** The accessible name when the label alone is not enough ("Mailbox name@example.test"). */
  ariaLabel?: string;
  testId?: string;
  /** Extra data-* attributes (keys without the "data-" prefix). */
  data?: Record<string, string>;
};

const CELL = "whitespace-nowrap px-3 py-1.5 text-body font-medium transition-colors max-md:min-h-11 max-md:inline-flex max-md:items-center";
const CELL_ON = "bg-primary font-semibold text-primary-foreground";
const CELL_OFF = "bg-card text-foreground hover:bg-accent";

/** The most entries drawn as a strip before the control becomes a menu (an account control passes its own: "All" and four accounts). */
export const STRIP_ENTRIES_MAX = 5;

function Entry({ e, menu }: { e: JoinedEntry; menu: boolean }) {
  const cls = cn(CELL, menu ? "flex w-full" : "", e.active ? CELL_ON : CELL_OFF);
  const data = Object.fromEntries(Object.entries(e.data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  const common = { title: e.title, "aria-label": e.ariaLabel, "data-testid": e.testId, ...data, className: cls };
  if (e.href !== undefined) {
    return (
      <Link href={e.href} aria-current={e.active ? "page" : undefined} onClick={e.onSelect} {...common}>
        {e.label}
      </Link>
    );
  }
  return (
    <button type="button" aria-pressed={e.active} onClick={e.onSelect} {...common}>
      {e.label}
    </button>
  );
}

export function JoinedControl({ label, entries, menuAbove = STRIP_ENTRIES_MAX, testId, className }: { label: string; entries: readonly JoinedEntry[]; menuAbove?: number; testId?: string; className?: string }) {
  const links = entries.some((e) => e.href !== undefined);
  const Root = links ? "nav" : "div";
  const rootProps = links ? { "aria-label": label } : { role: "group", "aria-label": label };
  if (entries.length > menuAbove) {
    const current = entries.find((e) => e.active) ?? entries[0];
    return (
      <Root {...rootProps} data-testid={testId} data-variant="menu" className={cn("relative inline-flex w-fit max-w-full", className)}>
        <JoinedMenu summary={current?.label} summaryLabel={label}>
          {entries.map((e) => (
            <li key={e.key}>
              <Entry e={e} menu />
            </li>
          ))}
        </JoinedMenu>
      </Root>
    );
  }
  return (
    <Root {...rootProps} data-testid={testId} data-variant="strip" className={cn("inline-flex w-fit max-w-full overflow-x-auto rounded-control border border-border bg-card [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*+*]:border-l [&>*+*]:border-border", className)}>
      {entries.map((e) => (
        <Entry key={e.key} e={e} menu={false} />
      ))}
    </Root>
  );
}
