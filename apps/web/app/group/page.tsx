// Group Home (T-307): the HEADER ONLY. The sections (attention, Today, summaries, money by company) are T-308 to T-310. Eyebrow: date and the group's name; greeting with
// the first name; the 5-minute refresh. It never mounts BriefingAuto and calls no briefing action (spec P-5, G-7). Access is re-checked here on every request.
import { guards } from "@/lib/guards";
import { firstNameFor } from "@/lib/first-name";
import { eyebrowDate } from "@/lib/format-date";
import { loadGroup } from "@/lib/group-page";
import { HomeAutoRefresh } from "@/components/home-auto-refresh";
import { homeHeading, PageHeader } from "@nichols/ui";

// Home shows every time in America/New_York (rule 11), whatever zone the viewer's browser reports.
const HOME_TZ = "America/New_York";

export default async function Page() {
  const group = await loadGroup();
  const first = group.members[0];
  const firstName = first ? await firstNameFor(await guards(), first.laneId) : undefined; // shared with the layout, once per request
  const now = new Date();
  const heading = homeHeading(firstName, now);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        className="mb-2"
        eyebrow={`${eyebrowDate(now)} · ${group.name}`}
        title={heading.accent ? `${heading.lead} ${heading.accent}` : heading.lead}
        actions={<HomeAutoRefresh renderedAt={now.toISOString()} tz={HOME_TZ} />}
      />
    </div>
  );
}
