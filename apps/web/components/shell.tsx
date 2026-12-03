"use client";
// Client wrapper for the app shell: supplies the current path and Next's Link to the presentational AppShell.
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { endSessionAndLeave } from "@/lib/sign-out";
import { MenuDismiss } from "./menu-dismiss";
import { MessagesDot } from "./messages-dot";
import { ThemeToggle } from "./theme-toggle";
import { AppShell, type AppShellProps, type NavKey, type NavScope, type ShellBrand, type ShellLane, type ShellLink } from "@nichols/ui";

const NextLink: ShellLink = ({ href, ...rest }) => <Link href={href} {...rest} />;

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
