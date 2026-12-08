"use client";
// Client wrapper for the app shell: supplies the current path and Next's Link to the presentational AppShell.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { clearSwitch, rememberGroupPages, rememberShell, watchCompanyList } from "@/lib/shell-memory";
import { endSessionAndLeave } from "@/lib/sign-out";
import { MenuDismiss } from "./menu-dismiss";
import { MessagesDot } from "./messages-dot";
import { ThemeToggle } from "./theme-toggle";
import { AppShell, GROUP_BASE, laneHref, type AppShellProps, type NavKey, type NavScope, type ShellBrand, type ShellLane, type ShellLink } from "@nichols/ui";

export const NextLink: ShellLink = ({ href, ...rest }) => <Link href={href} {...rest} />;

export function Shell(props: {
  brand: ShellBrand;
  lanes: ShellLane[];
  /** What the navigation points at (T-307): a company (the layout of /[laneId]) or the combined view (the layout of /group). */
  scope: NavScope;
  /** The group item for the company list on a company page; absent = none (the option is off, or the person has fewer than two companies). */
  group?: AppShellProps["group"];
  /** Navigation entries the company does not use (lib/lane-modules.ts). */
  hiddenKeys?: readonly NavKey[];
  /** T-325 (group scope): the pages that need a company module, arriving after the shell is drawn (see AppShellProps.latePages). */
  latePages?: AppShellProps["latePages"];
  /** The session user's first name for the phone header band's Home title. */
  firstName?: string;
  /** The server's time (the greeting), so the client render never reads the clock (T-243). */
  now?: Date;
  signOut: (formData: FormData) => void | Promise<void>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  // T-387: the tab remembers this shell, so a change of company keeps the menu on screen while the server answers (lib/shell-memory.ts). Module memory only; emptied by any full page load.
  const { brand, lanes, scope, group, hiddenKeys, firstName, now, latePages, signOut: signOutAction } = props;
  const groupName = scope.kind === "group" ? scope.name : group?.name;
  const scopeLaneId = scope.kind === "lane" ? scope.laneId : null;
  useEffect(() => {
    rememberShell({ brand, lanes, signOut: signOutAction, ...(groupName ? { groupName } : {}), ...(firstName ? { firstName } : {}), ...(now ? { now } : {}) }, scopeLaneId !== null ? { laneId: scopeLaneId, hiddenKeys: hiddenKeys ?? [] } : undefined);
  }, [brand, lanes, signOutAction, groupName, firstName, now, scopeLaneId, hiddenKeys]);
  useEffect(() => {
    if (latePages) rememberGroupPages(latePages);
  }, [latePages]);
  // The choice that led to this shell is used up once it is drawn.
  useEffect(() => clearSwitch(), []);
  // The Homes the company list can open from here (every other company, and the group when it is offered and not open): read ahead when the list is reached, and the choice is noted on a click.
  const homes = [...(groupName && scope.kind === "lane" ? [GROUP_BASE] : []), ...lanes.filter((l) => l.laneId !== scopeLaneId).map((l) => laneHref(l.laneId))].join(" ");
  useEffect(() => watchCompanyList(document, homes === "" ? [] : homes.split(" "), (href) => router.prefetch(href)), [homes, router]);
  // Sign-out first removes this tab's unsent drafts (T-234 part 3) and ends in a full page load (lib/sign-out.ts).
  const signOut = (formData: FormData) => endSessionAndLeave(props.signOut, formData);
  // T-290: the "new" dot of Teams (T-346: in the side menu under "Messages", on that group's summary while it is closed, and on the iPhone "Messages" tab). Only when the company shows Teams; fetched by the dot itself
  // after this renders. The dot is per company (T-307): the group view has none. The More tab no longer carries it (Teams is not a More row any more).
  const dotLaneId = props.scope.kind === "lane" ? props.scope.laneId : null;
  const messagesShown = dotLaneId !== null && !(props.hiddenKeys ?? []).includes("messages");
  const navAccessory: NonNullable<AppShellProps["navAccessory"]> = (key, surface) =>
    messagesShown && dotLaneId !== null && (key === "messages" || key === "conversations") ? <MessagesDot laneId={dotLaneId} onDark={surface !== "tab"} /> : null;
  return (
    <>
      {/* T-304: closes the company list and the calendar's floating panels on a choice, an outside click, Escape and a page change. */}
      <MenuDismiss />
      <AppShell {...props} signOut={signOut} pathname={pathname} Link={NextLink} menuExtra={<ThemeToggle />} navAccessory={navAccessory} />
    </>
  );
}
