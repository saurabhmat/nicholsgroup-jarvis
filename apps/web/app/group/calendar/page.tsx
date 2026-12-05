// Group Calendar (T-312, spec 11.1): `/group/calendar?view=&date=`. The ONLY page under app/group that takes `searchParams`, and the only values it passes on are `view` and `date` (the reader keeps
// those two and validates them with the company Calendar page's own parser). Never a lane, a connection or an account from the address. Access is re-checked here on every request.
import { loadGroup } from "@/lib/group-page";
import { readCalendars } from "@/lib/group-home";
import { GroupCalendar } from "@/components/group-calendar-page";
import { PageHeader } from "@nichols/ui";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const group = await loadGroup();
  // One read per member company, started now (each never rejects); the calendar waits for them inside its own boundary.
  const read = readCalendars(group, await searchParams);
  return (
    <div className="flex flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[32rem]">
      <PageHeader eyebrow={group.name} title="Calendar" />
      <GroupCalendar read={read} />
    </div>
  );
}
