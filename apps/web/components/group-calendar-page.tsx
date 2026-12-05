// Group Calendar (T-312, docs/specs/group-view.md 11.1, 9.8): the companies' calendars of the person, in Day, Week and Month, on `/group/calendar?view=&date=`. Server components. The page gives the
// already-started reads (`readCalendars`: the company Calendar page's own `calendarFor`, once per member), this waits for all of them (a merged grid needs every answer; one company failing never
// hides another), merges with the pure `mergeCalendars` and draws the SAME toolbar and views the company page draws (components/calendar-page.tsx), with the group's own address for every link.
// The same invitation in two companies is one event with both company chips (in its panel). The legend is grouped by company. Per company: not connected, could not load (each with a link
// into that company), an account that needs reconnecting (named, linked to that company's Settings) and "more events than are shown". Reads nothing, writes nothing: no calendar action exists here.
// Event text is untrusted (rule 9): drawn as text by the shared views; only https links are kept upstream.
import Link from "next/link";
import { Suspense } from "react";
import { Badge, cn, EmptyState, GROUP_BASE, laneHref } from "@nichols/ui";
import { settled, type CalendarRead } from "@/lib/group-home";
import { chipLabel, mergeCalendars, type CalendarDataLane, type Company } from "@/lib/group-merge";
import { CardSkeleton } from "./page-skeleton";
import { MonthView, paint, TimeView, Toolbar, type Ctx } from "./calendar-page";
import { CalendarFrame } from "./calendar-nav";
import { LaneNotice } from "./group-lane-notice";

const BASE = `${GROUP_BASE}/calendar`;
const NOTICE_LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";

/** The whole page below the header. The toolbar needs only the period, so it is drawn at once; the calendar streams in behind it. */
export function GroupCalendar({ read }: { read: CalendarRead }) {
  return (
    <CalendarFrame testId="group-calendar" header={<Toolbar base={BASE} today={read.today} period={read.period} />}>
      <Suspense fallback={<CardSkeleton />}>
        <GroupCalendarBody read={read} />
      </Suspense>
    </CalendarFrame>
  );
}

export async function GroupCalendarBody({ read }: { read: CalendarRead }) {
  const all = await settled(read.results);
  const { period, today } = read;
  const companies: Company[] = all.map(({ laneId, laneName }) => ({ laneId, laneName }));
  // Companies that were read (not hidden, not refused): their own answer. A company whose read failed is a notice of its own, drawn in group order with the others.
  // A company whose role has no calendar (`no_access`) is as absent as a hidden one: no row, no line, no legend entry, and it does not count towards "a company gave a calendar".
  const lanes: CalendarDataLane[] = all.flatMap((r) => (r.state === "ok" && r.value.state !== "no_access" ? [{ laneId: r.laneId, laneName: r.laneName, data: r.value }] : []));
  const merged = mergeCalendars(lanes);
  const notices = all.flatMap((r) => {
    if (r.state === "unavailable") return [{ laneId: r.laneId, laneName: r.laneName, kind: "unavailable" as const }];
    return merged.notices.filter((n) => n.laneId === r.laneId);
  });
  const here = (laneId: string) => `${laneHref(laneId, "calendar")}?view=${period.view}&date=${period.date}`;
  if (lanes.length === 0 && notices.length === 0) return <EmptyState title="No calendar to show" description="No company shows a calendar to you here." />;
  const companiesOf = new Map(merged.events.map((e) => [e.key, e.companies] as const));
  const ctx: Ctx = {
    base: BASE,
    accounts: new Map(merged.accounts.map((a) => [a.id, a])),
    panelExtra: (e) => (
      <p data-testid="event-companies" className="flex flex-wrap items-center gap-2">
        <span>{(companiesOf.get(e.key)?.length ?? 1) > 1 ? "Companies:" : "Company:"}</span>
        {(companiesOf.get(e.key) ?? []).map((c) => (
          <Badge key={c.laneId} variant="outline" data-testid="event-company-chip" className="whitespace-normal text-left">
            {chipLabel(c, companies)}
          </Badge>
        ))}
      </p>
    ),
  };
  return (
    <>
      {notices.length > 0 ? (
        <div data-testid="group-calendar-notices" className="flex flex-col gap-1">
          {notices.map((n) => (
            <LaneNotice key={n.laneId} company={chipLabel(n, companies)} testId="group-lane-notice">
              {n.kind === "unavailable" ? (
                <>
                  could not load the calendar. Reload in a minute.{" "}
                  <Link href={here(n.laneId)} className={NOTICE_LINK}>
                    Open its Calendar
                  </Link>
                </>
              ) : (
                <>
                  no calendar connected.{" "}
                  <Link href={laneHref(n.laneId, "settings")} className={NOTICE_LINK}>
                    Connect in Settings
                  </Link>
                </>
              )}
            </LaneNotice>
          ))}
        </div>
      ) : null}
      {merged.legend.length > 0 ? (
        <ul aria-label="Accounts by company" data-testid="calendar-legend" className="flex flex-col gap-2 text-small text-foreground">
          {merged.legend.map((l) => (
            <li key={l.laneId} data-testid="calendar-legend-company" data-lane={l.laneId} className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span className="font-medium">{chipLabel(l, companies)}</span>
              <ul aria-label={`${chipLabel(l, companies)} accounts`} className="flex flex-wrap gap-x-5 gap-y-1">
                {l.accounts.map((a) => (
                  <li key={a.id} className="flex items-center gap-2">
                    <span aria-hidden className={cn("size-3 shrink-0 rounded-full", paint(a.colour).dot)} />
                    <span>{a.label}</span>
                    {a.problem ? (
                      <Link href={laneHref(l.laneId, "settings")} className="font-medium text-alert-foreground underline underline-offset-2">
                        {a.problem === "reconnect" ? "Needs reconnecting" : "Has connection problems"}: open Settings
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
      {merged.truncated.map((c) => (
        <p key={c.laneId} data-testid="calendar-truncated" role="status" className="rounded-control bg-alert-surface px-3 py-2 text-small text-alert-foreground">
          {chipLabel(c, companies)}: there are more events than are shown here. Switch to a shorter period (Week or Day) to see them all.
        </p>
      ))}
      {lanes.length > 0 && merged.events.length === 0 && notices.length === 0 ? <p className="text-small text-muted-foreground">No events in this period.</p> : null}
      {merged.legend.length === 0 && merged.events.length === 0 ? null : period.view === "month" ? <MonthView ctx={ctx} today={today} period={period} events={merged.events} /> : <TimeView ctx={ctx} today={today} period={period} events={merged.events} />}
    </>
  );
}
