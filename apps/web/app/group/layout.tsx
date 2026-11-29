// Layout of the combined "group" view (T-307, docs/specs/group-view.md 6.1, 10): the same shell as a company, scoped to the group's pages (Home, Contacts), with the
// company list (the group first, then every company the person can open). The access check is `loadGroup()` here AND in every page (a layout is not re-rendered on client
// navigation). Group code makes no database call of its own; the first name comes from the shared helper the company layout uses.
import type { ReactNode } from "react";
import { Suspense } from "react";
import { BRAND } from "@/lib/brand";
import { guards } from "@/lib/guards";
import { firstNameFor } from "@/lib/first-name";
import { loadGroup } from "@/lib/group-page";
import { ShellFallback } from "@/components/shell-fallback";
import { Shell } from "@/components/shell";
import { GROUP_PAGES } from "@nichols/ui";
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
  // The first name is the person's own profile row, read through the first member's lane check (the same row whichever company is asked).
  const first = group.members[0];
  const firstName = first ? await guards().then((g) => firstNameFor(g, first.laneId)).catch(() => undefined) : undefined;
  // After the access check (which waits for the request): reading the clock is never part of a prerendered shell (T-243).
  const now = new Date();
  return (
    <Shell now={now} brand={BRAND} lanes={group.lanes.map(({ laneId, name }) => ({ laneId, name }))} scope={{ kind: "group", name: group.name, pages: GROUP_PAGES }} signOut={signOut} {...(firstName ? { firstName } : {})}>
      {children}
    </Shell>
  );
}
