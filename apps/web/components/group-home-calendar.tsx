// Group Home: "Today" and "Next 7 days" across the companies (T-309, docs/specs/group-view.md 9.5, 9.8). Server components. They receive each company's ALREADY-STARTED read (the same
// `readBriefings` promises the attention list uses: one read per company, shared), wait for all of them (a merged day needs every answer; one company failing never hides another),
// merge with the pure `mergeToday` / `mergeAhead`, and draw the company's own event row with chips for every company that has the event. Reads nothing, writes nothing. The calendar and
// meeting links are the row's primary company's own (https only, checked upstream and again by the row); the other companies' chips link to that company's Calendar for the day.
// Nothing is added across companies: the "Next 7 days" header gives each company's own meeting count. Event titles and names are untrusted text, drawn as text.
import Link from "next/link";
import { Badge, EmptyState, laneHref, PageSection } from "@nichols/ui";
import { aheadSummaryText } from "@nichols/briefing/domain";
import { HOME_TZ, settled, type BriefingRead, type LaneResult } from "@/lib/group-home";
import { chipLabel, dayKeyIn, mergeAhead, mergeToday, type CalendarLane, type Company } from "@/lib/group-merge";
import { LookAheadRow, TodayEventRow } from "./home-briefing";
import { LaneNotice } from "./group-home-attention";

const CHIP = "inline-flex w-fit max-w-full items-center gap-1 whitespace-normal rounded-control border border-border bg-card px-2 py-0.5 text-left text-small font-medium text-foreground";

type Results = readonly Promise<LaneResult<BriefingRead>>[];

/** The calendars the person can read, in group order, plus the companies whose read failed. A company that hides Calendar, or whose role gives none, is simply absent. */
async function calendars(results: Results) {
  const all = await settled(results);
  const companies: Company[] = all.map(({ laneId, laneName }) => ({ laneId, laneName }));
  const lanes: CalendarLane[] = [];
  const reads = new Map<string, BriefingRead>();
  for (const r of all) {
    if (r.state !== "ok" || !r.value.calendarShown || !r.value.calendar.access) continue;
    lanes.push({ laneId: r.laneId, laneName: r.laneName, calendar: r.value.calendar });
    reads.set(r.laneId, r.value);
  }
  return { lanes, reads, companies, unavailable: all.filter((r) => r.state === "unavailable") };
}

/** The companies that have an event, as text chips. The first is the row's primary; each other links to its own Calendar on the event's day. */
function CompanyChips({ companies, all, day }: { companies: readonly Company[]; all: readonly Company[]; day: string }) {
  return (
    <span data-testid="event-companies" className="flex flex-wrap items-center gap-2">
      {companies.map((c, i) =>
        i === 0 ? (
          <Badge key={c.laneId} variant="outline" data-testid="event-company-chip" className="whitespace-normal text-left">
            {chipLabel(c, all)}
          </Badge>
        ) : (
          <Link key={c.laneId} href={`${laneHref(c.laneId, "calendar")}?view=day&date=${day}`} data-testid="event-company-chip" className={`${CHIP} underline-offset-2 hover:underline`}>
            {chipLabel(c, all)}
          </Link>
        ),
      )}
    </span>
  );
}

export async function GroupToday({ results, now }: { results: Results; now: Date }) {
  const { lanes, reads, companies, unavailable } = await calendars(results);
  const rows = mergeToday(lanes);
  return (
    <PageSection title="Today" ariaLabel="Today's calendar" note="Eastern time">
      <div className="flex flex-col gap-3" data-testid="group-today">
        {unavailable.map((r) => (
          <LaneNotice key={r.laneId} company={chipLabel(r, companies)} testId="group-lane-unavailable">
            could not be loaded. Reload in a minute.
          </LaneNotice>
        ))}
        {rows.length > 0 ? (
          <ul data-testid="today-calendar" className="flex flex-col divide-y divide-border">
            {rows.map((row) => {
              const primary = row.companies[0] as Company;
              const read = reads.get(primary.laneId);
              const cal = read?.calendar.access ? read.calendar : null;
              return (
                <TodayEventRow
                  key={`${primary.laneId}:${row.event.key}`}
                  e={row.event}
                  owners={new Set(cal?.owners ?? [])}
                  known={new Map(Object.entries(cal?.knownNames ?? {}))}
                  sourceOf={cal?.sourceOf}
                  tz={HOME_TZ}
                  now={now}
                  extras={{
                    companies: row.companies.map((c) => c.laneId).join(","),
                    after: (
                      <>
                        <CompanyChips companies={row.companies} all={companies} day={dayKeyIn(row.event, HOME_TZ)} />
                        {row.overlapsWith.length > 0 ? (
                          <span data-testid="event-overlaps" className="flex flex-wrap gap-2">
                            {row.overlapsWith.map((c) => (
                              <Badge key={c.laneId} variant="alert">
                                Overlaps a {chipLabel(c, companies)} meeting
                              </Badge>
                            ))}
                          </span>
                        ) : null}
                      </>
                    ),
                  }}
                />
              );
            })}
          </ul>
        ) : lanes.length > 0 ? (
          <p className="text-body text-muted-foreground">Nothing scheduled today.</p>
        ) : unavailable.length === 0 ? (
          <EmptyState title="No calendar to show" description="No company shows a calendar to you here." className="border-0 bg-transparent px-0 py-6" />
        ) : null}
      </div>
    </PageSection>
  );
}

export async function GroupAhead({ results }: { results: Results }) {
  const { lanes, reads, companies, unavailable } = await calendars(results);
  const merged = mergeAhead(lanes);
  return (
    <PageSection title="Next 7 days" ariaLabel="Next 7 days">
      <div className="flex flex-col gap-3" data-testid="group-ahead">
        {merged.perCompany.length > 0 ? (
          <p data-testid="group-ahead-summary" className="flex flex-wrap gap-x-4 gap-y-1 text-small text-muted-foreground">
            {merged.perCompany.map((c) => (
              <span key={c.laneId}>
                <span className="font-medium text-foreground">{chipLabel(c, companies)}</span> {aheadSummaryText(c)}
              </span>
            ))}
          </p>
        ) : null}
        {unavailable.map((r) => (
          <LaneNotice key={r.laneId} company={chipLabel(r, companies)} testId="group-lane-unavailable">
            could not be loaded. Reload in a minute.
          </LaneNotice>
        ))}
        {merged.rows.length > 0 ? (
          <ul data-testid="look-ahead" className="flex flex-col divide-y divide-border">
            {merged.rows.map((row) => {
              const primary = row.companies[0] as Company;
              const read = reads.get(primary.laneId);
              return (
                <LookAheadRow
                  key={`${primary.laneId}:${row.event.key}`}
                  e={row.event}
                  tz={HOME_TZ}
                  sources={read?.calendar.access ? read.calendar.sourceOf : undefined}
                  extras={{ companies: row.companies.map((c) => c.laneId).join(","), after: <CompanyChips companies={row.companies} all={companies} day={dayKeyIn(row.event, HOME_TZ)} /> }}
                />
              );
            })}
          </ul>
        ) : lanes.length > 0 ? (
          <p className="text-body text-muted-foreground">Nothing notable in the next 7 days (no holidays, external meetings or open invitations).</p>
        ) : unavailable.length === 0 ? (
          <EmptyState title="No calendar to show" description="No company shows a calendar to you here." className="border-0 bg-transparent px-0 py-6" />
        ) : null}
        {merged.moreIn.map((m) => (
          <Link key={m.laneId} href={laneHref(m.laneId, "calendar")} data-testid="group-ahead-more" className="inline-flex items-center py-1 text-small text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-md:min-h-11">
            +{String(m.count)} more in {chipLabel(m, companies)} <span aria-hidden>{"→"}</span>
          </Link>
        ))}
      </div>
    </PageSection>
  );
}
