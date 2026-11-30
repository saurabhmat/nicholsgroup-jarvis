import type { ComponentProps, ComponentType } from "react";
import { cn } from "../lib/utils";
import { laneHref } from "../lib/nav";

/** The link element the app supplies (Next's `Link`); a plain anchor by default. */
export type ShellLink = ComponentType<ComponentProps<"a"> & { href: string }>;

export type ShellLane = { laneId: string; name: string };

/**
 * The combined "group" view as an item of the list (T-307, docs/specs/group-view.md 10.1). Its name is a deployment setting. It is a way of looking, never a permission:
 * the app offers it only to a person who can open two or more of its companies.
 */
export type ShellGroupEntry = {
  name: string;
  /** The group's own URL (`/group`). */
  href: string;
  /** True on a group page: the summary then shows the group's name and the item is marked current. */
  current: boolean;
  /** URL segments the group has a page for ("" = Home). Switching from a company keeps the page when the group has it, otherwise opens the group's Home. */
  pages?: readonly string[];
};

export type LaneSwitcherProps = {
  /** The lanes the user may open (already filtered on the server: enabled and allowed). */
  lanes: readonly ShellLane[];
  currentLaneId: string;
  /** Path segment inside the lane to keep when switching ("" = home). */
  segment?: string;
  Link?: ShellLink;
  className?: string;
  /** iPhone header band: a compact rounded chip instead of the full-width box. */
  chip?: boolean;
  /** The group item, first in the list (T-307). Absent: the list is exactly the companies, as before. */
  group?: ShellGroupEntry;
};

const DefaultLink: ShellLink = (props) => <a {...props} />;

/**
 * Company switcher for the navy side menu and the iPhone header band. With one lane (and no group) it is a static label; with
 * several, or with the group item, it is a disclosure list of links (works without JavaScript). The URL carries the lane; the server checks
 * it again on every page, so this list is a convenience and never the gate.
 * `data-menu` marks the list as a floating menu: the app closes it on a choice, an outside click, Escape and a page
 * change (T-304; the browser alone leaves a <details> open across a client navigation).
 */
export function LaneSwitcher({ lanes, currentLaneId, segment = "", Link = DefaultLink, className, chip = false, group }: LaneSwitcherProps) {
  const current = lanes.find((l) => l.laneId === currentLaneId);
  const label = group?.current ? group.name : (current?.name ?? currentLaneId);
  // From a company to the group: the same page when the group has it, otherwise the group's Home.
  const groupHref = group && segment !== "" && group.pages?.includes(segment) ? `${group.href}/${segment}` : group?.href;
  const box = chip
    ? "inline-block max-w-full rounded-full border border-sidebar-switcher-border bg-sidebar-active min-h-11 px-3 py-2.5 text-left text-sm font-semibold text-sidebar-strong"
    : "w-full rounded-control border border-sidebar-switcher-border bg-sidebar-switcher px-3 py-2 text-left text-sm font-medium text-sidebar-strong";
  if (!group && lanes.length <= 1) {
    return (
      <div data-slot="lane-switcher" className={cn(box, className)}>
        <span className="sr-only">Company: </span>
        {label}
      </div>
    );
  }
  return (
    <details data-slot="lane-switcher" data-menu="" className={cn("relative", chip && "w-fit max-w-full", className)}>
      <summary className={cn(box, "cursor-pointer list-none")}>
        {/* The group is not a company: a neutral prefix when it is the open item. */}
        <span className="sr-only">{group?.current ? "View: " : "Company: "}</span>
        {label}
      </summary>
      <ul className="absolute z-20 mt-1 w-full min-w-48 rounded-control border border-border bg-popover p-1 text-popover-foreground shadow-md">
        {group && groupHref ? (
          // The group first; a border under it (decorative) separates it from the companies.
          <li key="group" className="mb-1 border-b border-border pb-1">
            <Link
              href={groupHref}
              aria-current={group.current ? "true" : undefined}
              className="block rounded-control px-3 py-2 text-sm hover:bg-accent aria-[current=true]:font-semibold"
            >
              {group.name}
            </Link>
          </li>
        ) : null}
        {lanes.map((l) => (
          <li key={l.laneId}>
            <Link
              href={laneHref(l.laneId, segment)}
              aria-current={!group?.current && l.laneId === currentLaneId ? "true" : undefined}
              className="block rounded-control px-3 py-2 text-sm hover:bg-accent aria-[current=true]:font-semibold"
            >
              {l.name}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}
