// Group Home (T-307 header; T-308 onward the merged sections). Eyebrow: date and the group's name; greeting with the first name (read behind Suspense, so the header never waits
// on it); the 5-minute refresh. It never mounts BriefingAuto and calls no briefing action (spec P-5, G-7). Access is re-checked here on every request. The sections get each
// company's read as an already-started promise (lib/group-home.ts, one read per member through perLane) and each streams in its own boundary.
import { Suspense } from "react";
import { eyebrowDate } from "@/lib/format-date";
import { loadGroup } from "@/lib/group-page";
import { HOME_TZ, readBriefings } from "@/lib/group-home";
import { GroupGreeting } from "@/components/group-greeting";
import { GroupAttention } from "@/components/group-home-attention";
import { CardSkeleton } from "@/components/page-skeleton";
import { HomeAutoRefresh } from "@/components/home-auto-refresh";
import { homeHeading, PageHeader } from "@nichols/ui";

export default async function Page() {
  const group = await loadGroup();
  const now = new Date();
  // One read per member company, started together now (each never rejects); the sections below wait for what they need inside their own boundary.
  const briefs = readBriefings(group, now);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        className="mb-2"
        eyebrow={`${eyebrowDate(now)} · ${group.name}`}
        title={
          <Suspense fallback={homeHeading(undefined, now).lead}>
            <GroupGreeting members={group.members} now={now} />
          </Suspense>
        }
        actions={<HomeAutoRefresh renderedAt={now.toISOString()} tz={HOME_TZ} />}
      />
      <Suspense fallback={<CardSkeleton />}>
        <GroupAttention results={briefs} now={now} />
      </Suspense>
    </div>
  );
}
