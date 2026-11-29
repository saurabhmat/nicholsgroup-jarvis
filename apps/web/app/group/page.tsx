// Group Home (T-307): the HEADER ONLY. The sections (attention, Today, summaries, money by company) are T-308 to T-310. Eyebrow: date and the group's name; greeting with
// the first name (read behind Suspense, so the header never waits on it); the 5-minute refresh. It never mounts BriefingAuto and calls no briefing action (spec P-5, G-7).
// Access is re-checked here on every request.
import { Suspense } from "react";
import { eyebrowDate } from "@/lib/format-date";
import { loadGroup } from "@/lib/group-page";
import { GroupGreeting } from "@/components/group-greeting";
import { HomeAutoRefresh } from "@/components/home-auto-refresh";
import { homeHeading, PageHeader } from "@nichols/ui";

// Home shows every time in America/New_York (rule 11), whatever zone the viewer's browser reports.
const HOME_TZ = "America/New_York";

export default async function Page() {
  const group = await loadGroup();
  const now = new Date();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        className="mb-2"
        eyebrow={`${eyebrowDate(now)} · ${group.name}`}
        title={
          <Suspense fallback={homeHeading(undefined, now).lead}>
            <GroupGreeting laneId={group.members[0]?.laneId} now={now} />
          </Suspense>
        }
        actions={<HomeAutoRefresh renderedAt={now.toISOString()} tz={HOME_TZ} />}
      />
    </div>
  );
}
