// Layout of the combined "group" view (T-307, docs/specs/group-view.md 6.1, 10): the same shell as a company, scoped to the group's pages (Home, Contacts), with the
// company list (the group first, then every company the person can open). The access check is `loadGroup()` here AND in every page (a layout is not re-rendered on client
// navigation). Group files issue no query themselves; the one read is the first name, through the group's fan-out function with a verified member's lane id.
import type { ReactNode } from "react";
import { Suspense } from "react";
import { BRAND } from "@/lib/brand";
import { groupFirstName, readGroupModules } from "@/lib/group-home";
import { loadGroup } from "@/lib/group-page";
import { ShellFallback } from "@/components/shell-fallback";
import { Shell } from "@/components/shell";
import { GROUP_PAGES, groupScope } from "@nichols/ui";
import { signOut } from "../sign-in/actions";

export default function GroupLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <GroupShell>{children}</GroupShell>
    </Suspense>
  );
}

async function GroupShell({ children }: { children: ReactNode }) {
  const group = await loadGroup();
  // The first name is the person's own profile row, read through the first member's lane check (the same row whichever company is asked), by the group's one fan-out function.
  // T-312/T-315: Calendar and Messages are in the menu and the tabs only when at least one member company shows that module (each company's own module list, once per member).
  const [firstName, shown] = await Promise.all([groupFirstName(group), readGroupModules(group)]);
  const pages = GROUP_PAGES.filter((key) => (key === "calendar" ? shown.calendar : key === "messages" ? shown.messages : true));
  // After the access check (which waits for the request): reading the clock is never part of a prerendered shell (T-243).
  const now = new Date();
  return (
    <Shell now={now} brand={BRAND} lanes={group.lanes.map(({ laneId, name }) => ({ laneId, name }))} scope={groupScope(group.name, pages)} signOut={signOut} {...(firstName ? { firstName } : {})}>
      {children}
    </Shell>
  );
}
