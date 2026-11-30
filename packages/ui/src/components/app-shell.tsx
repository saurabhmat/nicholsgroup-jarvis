import { Suspense, use, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { activeKeyFor, GROUP_BASE, GROUP_PAGES, menuKeyFor, MOBILE_TABS, NAV_ITEMS, navItem, pageHeading, scopeHref, SIDE_MENU, type NavKey, type NavScope } from "../lib/nav";
import { TabIcon } from "./tab-icon";
import { LaneSwitcher, type ShellGroupEntry, type ShellLane, type ShellLink } from "./lane-switcher";

export type ShellBrand = { wordmark: string; product: string };

/** The line under the group's side menu: what the group view does not have. */
export const GROUP_MENU_NOTE = "Settings, approvals and the assistant are in each company.";

export type AppShellProps = {
  brand: ShellBrand;
  lanes: readonly ShellLane[];
  /**
   * What the navigation points at (T-307), required so a link can never be built without one: `{ kind: "lane"; laneId }` (a company page) or `{ kind: "group"; name; pages }` (the
   * combined view: only those pages in the side menu and the tabs, no company is current; build it with `groupScope(name)`).
   */
  scope: NavScope;
  /** The group item for the company list on a COMPANY page (first in the list, T-307). Ignored in the group scope, where the list gets the group from `scope`. Absent: no group item. */
  group?: Omit<ShellGroupEntry, "current">;
  /** Current URL path, for the selected menu entry. */
  pathname: string;
  /** Entries the company does not use (T-265: a mail-only company has no Finance or Tasks). Home and Settings cannot be hidden. */
  hiddenKeys?: readonly NavKey[];
  /** First name for the Home title on the iPhone header band; omitted when unknown. */
  firstName?: string;
  /** The server's time, for the Home title's greeting on the phone band (the shell never reads the clock itself). */
  now?: Date;
  /** Form action that signs the user out. */
  signOut: (formData: FormData) => void | Promise<void>;
  /** Optional control above Sign out in the side menu (the theme toggle). */
  menuExtra?: ReactNode;
  /**
   * A small mark the app draws at the end of a menu entry (T-290: the "new messages" dot on Messages), asked for each visible side menu entry and for the iPhone "More" tab (key "more"). The shell stays
   * presentational and static: it reads nothing and has no timer; what the app returns is a client component that fetches after the shell rendered.
   */
  navAccessory?: (key: NavKey | "more") => ReactNode;
  /**
   * T-325, group scope only: the pages that need a company module (Inbox, Calendar, Finance, Messages), still being worked out. The shell is drawn at once with `scope.pages` (the fixed entries) and the
   * menu and tabs add the entries of the settled list (in their usual place) when it arrives; nothing else waits for it. The list must never reject.
   */
  latePages?: Promise<readonly NavKey[]>;
  Link?: ShellLink;
  children: ReactNode;
};

const DefaultLink: ShellLink = (props) => <a {...props} />;

function Star({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={cn("size-4 fill-gold", className)}>
      <path d="M12 2l2.9 6.6 7.1.7-5.4 4.7 1.6 7L12 17.3 5.8 21l1.6-7L2 9.3l7.1-.7z" />
    </svg>
  );
}

/**
 * The authenticated layout (D-20 batch 1): navy side menu on desktop; navy header band with the company switcher and
 * bottom tabs on iPhone. Presentational only: the app decides what the user may see and passes the lanes in.
 * T-271: the side menu is SIDE_MENU for every company; Get started, Approvals and Assistant are reached from Settings, which stays
 * selected while one of them is open.
 * Light theme, colours from the T-022 tokens only.
 */
export function AppShell({ brand, lanes, scope, group: groupProp, pathname, hiddenKeys, firstName, now, signOut, menuExtra, navAccessory, latePages, Link = DefaultLink, children }: AppShellProps) {
  const inGroup = scope.kind === "group";
  // The company list: in the group scope the group is the current item and no company is; on a company page the group (if offered) is a plain item.
  const switcherLaneId = scope.kind === "lane" ? scope.laneId : "";
  const switcherGroup: ShellGroupEntry | undefined = scope.kind === "group" ? { name: scope.name, href: GROUP_BASE, current: true, pages: scope.pages.map((k) => navItem(k).segment) } : groupProp ? { ...groupProp, current: false } : undefined;
  const hidden = new Set<NavKey>((hiddenKeys ?? []).filter((k) => k !== "home" && k !== "settings"));
  const active = activeKeyFor(scope, pathname);
  // The group has only some pages; a company has all of them.
  const shownIn = (pages: readonly NavKey[]) => (key: NavKey) => !hidden.has(key) && (scope.kind === "lane" || pages.includes(key));
  const shown = shownIn(scope.kind === "group" ? scope.pages : []);
  // The entries (T-325): until `latePages` has settled, every optional entry (a group page that is not fixed) has its slot in its FINAL place as a placeholder (`pending(key)`: an aria-hidden skeleton, not a link,
  // not focusable, the same size as the real entry), so nothing moves or changes width when the list arrives in the usual case. When the list says a page is not shown, its slot is removed (a jump only then).
  // The placeholder of the page being drawn is neutral, not selected: the list has not said that the module is shown, and a selected entry that then disappears would mislead. The rule "an entry is a link
  // only when a member shows the module" stays: a placeholder is never a link.
  const optional = (key: NavKey) => scope.kind === "group" && GROUP_PAGES.includes(key) && !scope.pages.includes(key);
  const withLate = (render: (shown: (key: NavKey) => boolean, pending: (key: NavKey) => boolean) => ReactNode): ReactNode =>
    latePages && scope.kind === "group" ? (
      <Suspense fallback={render(shownIn([...scope.pages, ...GROUP_PAGES]), optional)}>
        <Late promise={latePages} render={(late) => render(shownIn([...scope.pages, ...late]), () => false)} />
      </Suspense>
    ) : (
      render(shown, () => false)
    );
  const menuActive = menuKeyFor(active);
  const heading = pageHeading(active, firstName, now);
  const segment = NAV_ITEMS.find((i) => i.key === active)?.segment ?? "";
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-control focus:bg-card focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      {/* Desktop side menu */}
      <aside data-slot="side-menu" className="hidden w-60 min-w-60 shrink-0 flex-col gap-4 bg-sidebar p-4 text-sidebar-foreground md:flex">
        {/* T-240: the brand is never truncated or clipped: it may wrap at any width (break-words), the star keeps its size, and the line
            height leaves room for descenders. The side menu itself never shrinks below its width (min-w-60). */}
        <div data-slot="brand" className="min-w-0 overflow-visible">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 break-words py-0.5 font-heading text-xl font-semibold leading-tight text-sidebar-strong">
            <span data-slot="brand-wordmark" className="min-w-0 break-words">{brand.wordmark}</span>
            <Star className="shrink-0" />
          </p>
          <p data-slot="brand-product" className="break-words text-xs leading-snug text-sidebar-section">{brand.product}</p>
        </div>
        <LaneSwitcher lanes={lanes} currentLaneId={switcherLaneId} segment={segment} Link={Link} {...(switcherGroup ? { group: switcherGroup } : {})} />
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1">
          {withLate((sh, pending) => SIDE_MENU.filter(sh).map((key) => {
            if (pending(key)) return <div key={key} aria-hidden="true" data-slot="nav-placeholder" className="rounded-control border-l-[3px] border-transparent px-3 py-2"><div className="h-5 w-2/3 animate-pulse rounded bg-sidebar-switcher" /></div>;
            const item = navItem(key);
            const selected = key === menuActive;
            return (
              <Link
                key={key}
                href={scopeHref(scope, item.segment)}
                aria-current={selected ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-control border-l-[3px] px-3 py-2 text-sm hover:bg-sidebar-switcher",
                  selected ? "border-sidebar-active-edge bg-sidebar-active font-semibold text-sidebar-strong" : "border-transparent",
                )}
              >
                {item.label}
                {navAccessory?.(key)}
              </Link>
            );
          }))}
        </nav>
        {inGroup ? <p data-slot="group-menu-note" className="text-xs leading-snug text-sidebar-section">{GROUP_MENU_NOTE}</p> : null}
        {menuExtra}
        <form action={signOut}>
          <button
            type="submit"
            className="w-full rounded-control border border-sidebar-switcher-border px-3 py-2 text-left text-sm hover:bg-sidebar-switcher"
          >
            Sign out
          </button>
        </form>
      </aside>

      {/* iPhone header band */}
      <header data-slot="mobile-header" className="flex flex-col gap-3 bg-sidebar px-4 pb-4 pt-3 text-sidebar-foreground md:hidden">
        <LaneSwitcher lanes={lanes} currentLaneId={switcherLaneId} segment={segment} Link={Link} chip {...(switcherGroup ? { group: switcherGroup } : {})} />
        {/* Visual title only: the page's own h1 stays in the accessibility tree. */}
        <p aria-hidden="true" data-slot="mobile-title" className="font-heading text-2xl font-semibold text-sidebar-strong">
          {heading.lead}
          {heading.accent ? (
            <>
              {" "}
              <em className="font-normal italic text-gold">{heading.accent}</em>
            </>
          ) : null}
        </p>
      </header>

      <main id="content" className="w-full min-w-0 max-w-content flex-1 p-4 pb-24 md:px-8 md:py-8">
        {children}
      </main>

      {/* iPhone bottom tabs: no back link on tab pages */}
      <nav
        aria-label="Tabs"
        data-slot="tab-bar"
        className="fixed inset-x-0 bottom-0 z-10 flex border-t border-border bg-card pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {withLate((sh, pending) => MOBILE_TABS.filter((tab) => tab.key === "more" || sh(tab.key)).map((tab) => {
          if (tab.key !== "more" && pending(tab.key)) {
            return (
              <div key={tab.key} aria-hidden="true" data-slot="tab-placeholder" className="relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 border-t-[3px] border-transparent py-2">
                <div className="size-5 animate-pulse rounded bg-muted" />
                <div className="h-4 w-10 animate-pulse rounded bg-muted" />
              </div>
            );
          }
          const selected = active === tab.key || (active !== null && active !== "more" && tab.covers.includes(active)) || (tab.key === "more" && active === "more");
          return (
            <Link
              key={tab.key}
              href={scopeHref(scope, tab.segment)}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 border-t-[3px] py-2 text-xs",
                selected ? "border-gold font-semibold text-primary" : "border-transparent text-muted-foreground",
              )}
            >
              <TabIcon name={tab.icon} />
              {tab.label}
              {tab.key === "more" ? <span className="absolute right-[28%] top-1.5 flex">{navAccessory?.("more")}</span> : null}
            </Link>
          );
        }))}
      </nav>
    </div>
  );
}

/** Draws what `render` makes of the settled list. Suspends until the list has arrived (the caller's Suspense shows the fixed entries meanwhile). */
function Late({ promise, render }: { promise: Promise<readonly NavKey[]>; render: (late: readonly NavKey[]) => ReactNode }) {
  return render(use(promise));
}
