import { Suspense, use, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { activeKeyFor, GROUP_BASE, GROUP_MENU_PAGES, GROUP_MESSAGES_LABEL, GROUP_SIDE_MENU, groupMenuKey, menuEntries, menuGroupOf, menuKeyFor, MOBILE_TABS, navItem, pageHeading, scopeHref, type MenuGroupId, type NavKey, type NavScope } from "../lib/nav";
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
   * A small mark the app draws at the end of a menu entry (T-290: the "new messages" dot on Teams), asked for each visible side menu entry, for the side menu group's summary (the group id; drawn only while the
   * group is closed) and for the iPhone tab of that group (T-346). `surface` says where the mark is drawn: the navy side menu ("menu") or the light tab bar ("tab"). The shell stays
   * presentational and static: it reads nothing and has no timer; what the app returns is a client component that fetches after the shell rendered.
   */
  navAccessory?: (key: NavKey | "more" | MenuGroupId, surface?: "menu" | "tab") => ReactNode;
  /**
   * T-325, group scope only: the pages that need a company module (Inbox, Calendar, Finance, Messages), still being worked out. The shell is drawn at once with `scope.pages` (the fixed entries) and the
   * menu and tabs add the entries of the settled list (in their usual place) when it arrives; nothing else waits for it. The list must never reject.
   */
  latePages?: Promise<readonly NavKey[]>;
  /**
   * T-387, company scope only: entries whose place is drawn as a placeholder (the same aria-hidden block the group's optional pages use while `latePages` is pending), never as a link. For the shell the
   * app draws WHILE a change of company loads, when it does not yet know which pages that company shows. Home and Settings are never placeholders.
   */
  pendingKeys?: readonly NavKey[];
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
export function AppShell({ brand, lanes, scope, group: groupProp, pathname, hiddenKeys, firstName, now, signOut, menuExtra, navAccessory, latePages, pendingKeys, Link = DefaultLink, children }: AppShellProps) {
  const inGroup = scope.kind === "group";
  // The company list: in the group scope the group is the current item and no company is; on a company page the group (if offered) is a plain item.
  const switcherLaneId = scope.kind === "lane" ? scope.laneId : "";
  const switcherGroup: ShellGroupEntry | undefined = scope.kind === "group" ? { name: scope.name, href: GROUP_BASE, current: true } : groupProp ? { ...groupProp, current: false } : undefined;
  const hidden = new Set<NavKey>((hiddenKeys ?? []).filter((k) => k !== "home" && k !== "settings"));
  const active = activeKeyFor(scope, pathname);
  // The group has only some pages; a company has all of them.
  const shownIn = (pages: readonly NavKey[]) => (key: NavKey) => !hidden.has(key) && (scope.kind === "lane" || pages.includes(key));
  const shown = shownIn(scope.kind === "group" ? scope.pages : []);
  // The entries (T-325): until `latePages` has settled, every optional entry (a group page that is not fixed) has its slot in its FINAL place as a placeholder (`pending(key)`: an aria-hidden skeleton, not a link,
  // not focusable, the same size as the real entry), so nothing moves or changes width when the list arrives in the usual case. When the list says a page is not shown, its slot is removed (a jump only then).
  // The placeholder of the page being drawn is neutral, not selected: the list has not said that the module is shown, and a selected entry that then disappears would mislead. The rule "an entry is a link
  // only when a member shows the module" stays: a placeholder is never a link.
  const optional = (key: NavKey) => scope.kind === "group" && GROUP_MENU_PAGES.includes(key) && !scope.pages.includes(key);
  const lanePending = (key: NavKey) => scope.kind === "lane" && key !== "home" && key !== "settings" && (pendingKeys ?? []).includes(key);
  const withLate = (render: (shown: (key: NavKey) => boolean, pending: (key: NavKey) => boolean) => ReactNode): ReactNode =>
    latePages && scope.kind === "group" ? (
      <Suspense fallback={render(shownIn([...scope.pages, ...GROUP_MENU_PAGES]), optional)}>
        <Late promise={latePages} render={(late) => render(shownIn([...scope.pages, ...late]), () => false)} />
      </Suspense>
    ) : (
      render(shown, lanePending)
    );
  const menuActive = menuKeyFor(inGroup ? groupMenuKey(active) : active);
  // One side menu entry: a link, or (until the late list has settled) the placeholder of a page that may not be shown. Under a group it is indented one step (T-346).
  const leaf = (key: NavKey, pending: (key: NavKey) => boolean, nested: boolean): ReactNode => {
    if (pending(key)) return <div key={key} aria-hidden="true" data-slot="nav-placeholder" className={cn("rounded-control border-l-[3px] border-transparent px-3 py-2", nested && "pl-6")}><div className="h-5 w-2/3 animate-pulse rounded bg-sidebar-switcher" /></div>;
    const item = navItem(key);
    const selected = key === menuActive;
    return (
      <Link
        key={key}
        href={scopeHref(scope, item.segment)}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "flex items-center gap-2 rounded-control border-l-[3px] px-3 py-2 text-sm hover:bg-sidebar-switcher",
          nested && "pl-6",
          selected ? "border-sidebar-active-edge bg-sidebar-active font-semibold text-sidebar-strong" : "border-transparent",
        )}
      >
        {inGroup && key === "messages" ? GROUP_MESSAGES_LABEL : item.label}
        {navAccessory?.(key, "menu")}
      </Link>
    );
  };
  // T-346, phone: on the list pages of a group (exactly /inbox, /messages, /texts; not /inbox/<id>) a switch at the top of the page moves between the group's pages.
  const base = scope.kind === "lane" ? `/${scope.laneId}` : GROUP_BASE;
  const pathParts = pathname.slice(base.length).split("/").filter(Boolean);
  const switchGroup = pathParts.length === 1 && !inGroup ? menuGroupOf(active) : null; // T-401: the group has one Messages entry, so no switch
  const heading = inGroup && (active === "inbox" || active === "messages" || active === "texts") ? { lead: GROUP_MESSAGES_LABEL } : pageHeading(active, firstName, now);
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
        <LaneSwitcher lanes={lanes} currentLaneId={switcherLaneId} Link={Link} {...(switcherGroup ? { group: switcherGroup } : {})} />
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1">
          {withLate((sh, pending) =>
            menuEntries(sh, inGroup ? GROUP_SIDE_MENU : undefined, !inGroup).map((entry) => {
              if (entry.kind === "item") return leaf(entry.key, pending, false);
              // T-346: a native disclosure; open while one of its pages is the active page. The person can open or close it; that lasts only while they stay on the page: the `key` carries the
              // active page, so every move to ANOTHER page remounts it in its default state (open exactly when one of its pages is active), while a query-only change (a Teams chat, a mail filter)
              // keeps the same key and the person's own toggle. (A remount drops focus from a focused summary to the page; the links the person clicks next are in the new page anyway.)
              return (
                <details key={`${entry.group.id}:${menuActive ?? ""}`} data-slot="nav-group" open={menuGroupOf(menuActive)?.id === entry.group.id || undefined} className="group">
                  <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-control border-l-[3px] border-transparent px-3 py-2 text-sm hover:bg-sidebar-switcher [&::-webkit-details-marker]:hidden">
                    <span className="flex-1">{entry.group.label}</span>
                    <span className="flex group-open:hidden">{navAccessory?.(entry.group.id, "menu")}</span>
                    <Chevron className="size-4 shrink-0 transition-transform group-open:rotate-90" />
                  </summary>
                  <ul className="mt-1 flex flex-col gap-1">
                    {entry.children.map((key) => (
                      <li key={key}>{leaf(key, pending, true)}</li>
                    ))}
                  </ul>
                </details>
              );
            }),
          )}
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
        <LaneSwitcher lanes={lanes} currentLaneId={switcherLaneId} Link={Link} chip {...(switcherGroup ? { group: switcherGroup } : {})} />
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
        {switchGroup
          ? withLate((sh, pending) => {
              const kids = switchGroup.children.filter(sh);
              if (kids.length < 2) return null;
              return (
                <nav aria-label={switchGroup.label} data-slot="group-switch" className="mb-4 flex flex-wrap gap-2 md:hidden">
                  {kids.map((key) => {
                    if (pending(key)) return <div key={key} aria-hidden="true" data-slot="switch-placeholder" className="min-h-11 w-20 animate-pulse rounded-control bg-muted" />;
                    const selected = key === active;
                    return (
                      <Link
                        key={key}
                        href={scopeHref(scope, navItem(key).segment)}
                        aria-current={selected ? "page" : undefined}
                        className={cn(
                          "inline-flex min-h-11 items-center justify-center rounded-control border-2 bg-card px-4 text-sm",
                          // (the navy-surface rule in tokens.test.ts keeps the primary text colour pair out of this file: the selected page is told by a primary border, bold text and aria-current)
                          selected ? "border-primary font-semibold text-primary" : "border-border text-foreground hover:bg-accent",
                        )}
                      >
                        {navItem(key).label}
                      </Link>
                    );
                  })}
                </nav>
              );
            })
          : null}
        {children}
      </main>

      {/* iPhone bottom tabs: no back link on tab pages */}
      <nav
        aria-label="Tabs"
        data-slot="tab-bar"
        className="fixed inset-x-0 bottom-0 z-10 flex border-t border-border bg-card pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {withLate((sh, pending) => MOBILE_TABS.filter((tab) => tab.key === "more" || (tab.group ? tab.covers.some(sh) : sh(tab.key))).map((tab) => {
          if (tab.key !== "more" && !tab.group && pending(tab.key)) {
            return (
              <div key={tab.key} aria-hidden="true" data-slot="tab-placeholder" className="relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 border-t-[3px] border-transparent py-2">
                <div className="size-5 animate-pulse rounded bg-muted" />
                <div className="h-4 w-10 animate-pulse rounded bg-muted" />
              </div>
            );
          }
          const selected = active === tab.key || (active !== null && active !== "more" && tab.covers.includes(active)) || (tab.key === "more" && active === "more");
          // A group tab opens the first of its pages that is shown (Mail when the company shows it) and is not still pending: until the late list has settled an optional page
          // (Mail, Teams) is a placeholder and never a link target (T-325), so the tab then opens the always-shown page; it moves to the first shown page when the list arrives.
          const target = tab.group ? navItem(inGroup ? "messages" : (tab.covers.find((k) => sh(k) && !pending(k)) ?? (tab.key as NavKey))).segment : tab.segment; // T-401: the group has one Messages page
          return (
            <Link
              key={tab.key}
              href={scopeHref(scope, target)}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 border-t-[3px] py-2 text-xs",
                selected ? "border-gold font-semibold text-primary" : "border-transparent text-muted-foreground",
              )}
            >
              <TabIcon name={tab.icon} />
              {tab.label}
              {tab.group ? <span className="absolute right-[28%] top-1.5 flex">{navAccessory?.(tab.group, "tab")}</span> : null}
            </Link>
          );
        }))}
      </nav>
    </div>
  );
}

function Chevron({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** Draws what `render` makes of the settled list. Suspends until the list has arrived (the caller's Suspense shows the fixed entries meanwhile). */
function Late({ promise, render }: { promise: Promise<readonly NavKey[]>; render: (late: readonly NavKey[]) => ReactNode }) {
  return render(use(promise));
}
