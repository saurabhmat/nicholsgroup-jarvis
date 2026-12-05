// Authenticated layout for a lane (T-023): side menu / tabs, company switcher limited to the user's allowed lanes,
// lane in the URL. The lane is verified here and again in every page (lib/lane-page.ts).
import type { ReactNode } from "react";
import { Suspense } from "react";
import { BRAND } from "@/lib/brand";
import { guards } from "@/lib/guards";
import { firstNameFor } from "@/lib/first-name";
import { loadLane } from "@/lib/lane-page";
import { hiddenNavKeys, laneGate } from "@/lib/lane-modules";
import { groupLanes } from "@/lib/group-lanes";
import { readGroupSetting } from "@/lib/group-setting";
import { ShellFallback } from "@/components/shell-fallback";
import { Shell } from "@/components/shell";
import { ClaireMount } from "@/components/claire-mount";
import { GROUP_BASE, GROUP_PAGES, groupSegments } from "@nichols/ui";
import { signOut } from "../sign-in/actions";

export default function LaneLayout({ children, params }: LayoutProps<"/[laneId]">) {
  return (
    <>
      <Suspense fallback={<ShellFallback />}>
        <LaneShell params={params}>{children}</LaneShell>
      </Suspense>
      {/* T-366: Claire's button and window, in a Suspense of their own so they never hold back the shell; nothing until (and unless) it says yes. */}
      <Suspense fallback={null}>
        <ClaireMount params={params} />
      </Suspense>
    </>
  );
}

async function LaneShell({ children, params }: { children: ReactNode; params: Promise<{ laneId: string }> }) {
  const laneId = (await params).laneId;
  // T-271: the side menu has no setup entry any more (Get started / AI brain is reached from Settings), so no setup progress is read here.
  // The first name (the user's own profile row, never throws) is read alongside, for the phone header band's "Good morning, {name}".
  const [lane, firstName, gate] = await Promise.all([loadLane(laneId), guards().then((g) => firstNameFor(g, laneId)).catch(() => undefined), laneGate(laneId)]);
  // After the lane check (which waits for the request): reading the clock here is never part of a prerendered shell (T-243).
  const now = new Date();
  // T-307: the group item of the company list, from the lane list this layout already loaded (no extra read) and the deployment setting. No name set, or fewer than two companies: none.
  const group = groupLanes(lane.lanes, readGroupSetting());
  return (
    <Shell now={now} brand={BRAND} lanes={lane.lanes.map(({ laneId: id, name }) => ({ laneId: id, name }))} scope={{ kind: "lane", laneId: lane.laneId }} {...(group ? { group: { name: group.name, href: GROUP_BASE, pages: groupSegments(GROUP_PAGES) } } : {})} hiddenKeys={hiddenNavKeys(gate)} signOut={signOut} {...(firstName ? { firstName } : {})}>
      {children}
    </Shell>
  );
}
