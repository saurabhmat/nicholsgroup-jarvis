// Calendar (T-274): the signed-in person's OWN Google and Microsoft events in this lane, read-only, in Day, Week and Month views. Server-rendered; every
// control is a link (`?view=…&date=…`), the event details are native <details> (keyboard reachable, no script). Times are Eastern Time (the business zone).
// Event text (title, place, organizer) is untrusted (rule 9): React renders it as text, and a link is drawn only for an https URL (see lib/calendar-page.ts).
// States: no calendar connected (link to Settings), no access, "could not load" (never an empty calendar on an error), an account that needs reconnecting (named, linked).
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { cache, Suspense, type CSSProperties } from "react";
import { Alert, AlertDescription, AlertTitle, cn, EmptyState, laneHref, PageHeader } from "@nichols/ui";
import { guards } from "@/lib/guards";
import { loadLane } from "@/lib/lane-page";
import { calendarFor, type CalendarAccount, type CalendarData, type CalendarEvent } from "@/lib/calendar-page";
import {
  CALENDAR_VIEWS,
  defaultViewFor,
  eventsOnDay,
  hourRange,
  layoutOverlaps,
  parseCalendarQuery,
  periodFor,
  stepTarget,
  weekday,
  ymdOf,
  type CalendarView,
  type Period,
  type Placed,
  type Ymd,
} from "@/lib/calendar-time";
import { eventWhen, formatClock, formatHour, formatYmdShort, periodTitle } from "@/lib/calendar-format";
import { CardSkeleton } from "./page-skeleton";
import { CalendarFrame, NavLink } from "./calendar-nav";

/** One colour per account, from theme tokens that have a light and a dark value. Classes are written out so Tailwind sees them. */
const PALETTE = [
  { dot: "bg-chart-1", chip: "border-l-chart-1 bg-chart-1/10" },
  { dot: "bg-chart-2", chip: "border-l-chart-2 bg-chart-2/10" },
  { dot: "bg-chart-3", chip: "border-l-chart-3 bg-chart-3/10" },
  { dot: "bg-chart-4", chip: "border-l-chart-4 bg-chart-4/10" },
  { dot: "bg-gold", chip: "border-l-gold bg-gold/10" },
  { dot: "bg-success", chip: "border-l-success bg-success/10" },
] as const;
export const paint = (i: number) => PALETTE[((i % PALETTE.length) + PALETTE.length) % PALETTE.length] ?? PALETTE[0];

const VIEW_LABEL: Record<CalendarView, string> = { day: "Day", week: "Week", month: "Month" };
const HOUR_PX = 48;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export async function CalendarPage({ params, searchParams }: { params: Promise<{ laneId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lane = await loadLane((await params).laneId);
  // The header shows as soon as the lane is verified; the calendar streams in behind it.
  return (
    <div className="flex flex-col gap-4 lg:h-[calc(100dvh-4rem)] lg:min-h-[32rem]">
      <PageHeader eyebrow={lane.name} title="Calendar" />
      <Suspense fallback={<CardSkeleton />}>
        <CalendarBody laneId={lane.laneId} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The page's read, once per request (React cache: the key is the lane and the searchParams promise, shared by the route page and the body). T-276: the
 * route page STARTS it (startCalendar) beside the module gate; the body awaits it and is rendered only after the gate and the lane check have answered.
 * `calendarFor` calls the guards' lane check before any query. The clock is read only at request time (after `await connection()`).
 */
const calendarData = cache(async (laneId: string, searchParams: SearchParams) => {
  // T-326: wait for the request itself first. With runtime prefetching Next prerenders with the request's searchParams and headers() RESOLVED, only `connection()` stays pending in a
  // prerender, so a clock read after `await headers()` was still inside the prerender ("unstable value new Date() while prerendering"). guards() does the same (T-243).
  await connection();
  const sp = await searchParams;
  const ua = (await headers()).get("user-agent");
  const today = ymdOf(new Date().getTime()); // the clock is read only at request time (after connection())
  const query = parseCalendarQuery(sp, today, defaultViewFor(ua));
  const period = periodFor(query.view, query.date);
  const data = await calendarFor(await guards(), laneId, period);
  return { today, period, data };
});

/** Called by the route page before it returns the gate: begins the read. A failure is reported where the body awaits it; the no-op catch only prevents an unhandled rejection if the gate redirects first. */
export function startCalendar(params: Promise<{ laneId: string }>, searchParams: SearchParams): void {
  void params.then((p) => calendarData(p.laneId, searchParams)).catch(() => undefined);
}

export async function CalendarBody({ laneId, searchParams }: { laneId: string; searchParams: SearchParams }) {
  const { today, period, data } = await calendarData(laneId, searchParams);
  return <CalendarScreen laneId={laneId} today={today} period={period} data={data} />;
}

/** `base` is the page's own address: a company's Calendar (`/PKG/calendar`), or the group's (T-312). The links keep the view and the date and nothing else. */
const href = (base: string, view: CalendarView, date: Ymd) => `${base}?view=${view}&date=${date}`;
const companyBase = (laneId: string) => laneHref(laneId, "calendar");

/** The whole page below the header, for given data (the tests render this directly). */
export function CalendarScreen({ laneId, today, period, data }: { laneId: string; today: Ymd; period: Period; data: CalendarData }) {
  return (
    <CalendarFrame testId="calendar" header={<Toolbar base={companyBase(laneId)} today={today} period={period} />}>
      {data.state === "unavailable" ? (
        <Alert variant="alert">
          <AlertTitle>Could not load the calendar</AlertTitle>
          <AlertDescription>Reload the page in a minute. If it keeps happening, check Settings → Connections.</AlertDescription>
        </Alert>
      ) : data.state === "no_access" ? (
        <EmptyState title="No access to the calendar" description="Your role in this company does not include a calendar. Ask an administrator if you need it." />
      ) : data.state === "not_connected" ? (
        <EmptyState
          title="No calendar connected"
          description="Connect your Google or Microsoft account to see your events here."
          action={
            <Link href={laneHref(laneId, "settings")} className="rounded-control border border-border bg-card px-4 py-2 text-body font-medium hover:bg-muted">
              Connect in Settings
            </Link>
          }
        />
      ) : (
        <Connected laneId={laneId} today={today} period={period} data={data} />
      )}
    </CalendarFrame>
  );
}

/**
 * The date and view controls (T-312: shared by the group Calendar, which passes its own address). T-363: the Day / Week / Month control is ONE joined control at the left, beside the title of the period;
 * Today sits with the previous / next arrows at the right (they wrap under the title on a phone). Every control is a link (components/calendar-nav.tsx marks the pressed one at once).
 */
export function Toolbar({ base, today, period }: { base: string; today: Ymd; period: Period }) {
  const { view, date } = period;
  const btn = "inline-flex items-center rounded-control border border-border bg-card px-3 py-1.5 text-body font-medium text-foreground transition-colors hover:bg-muted data-[pending=true]:bg-muted";
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <nav aria-label="Calendar view" data-testid="calendar-views" className="inline-flex gap-px overflow-hidden rounded-control border border-border bg-border">
            {CALENDAR_VIEWS.map((v) => (
              <NavLink key={v} href={href(base, v, date)} current={v === view} among={CALENDAR_VIEWS.map((x) => href(base, x, date))} className="px-3 py-1.5 text-body font-medium transition-colors" onClassName="bg-primary font-semibold text-primary-foreground" offClassName="bg-card text-foreground hover:bg-accent">
                {VIEW_LABEL[v]}
              </NavLink>
            ))}
          </nav>
          <h2 data-testid="calendar-title" className="font-heading text-card-title font-semibold text-foreground">
            {periodTitle(view, date, period.days)}
          </h2>
        </div>
        <div className="flex items-center gap-2" data-testid="calendar-steps">
          <NavLink href={href(base, view, today)} className={btn}>
            Today
          </NavLink>
          <StepControl base={base} view={view} to={stepTarget(view, date, -1, today)} label={`Previous ${view}`} glyph={"\u2039"} className={btn} />
          <StepControl base={base} view={view} to={stepTarget(view, date, 1, today)} label={`Next ${view}`} glyph={"\u203A"} className={btn} />
        </div>
      </div>
      <p className="text-small text-muted-foreground">Times are Eastern Time</p>
    </div>
  );
}

/** Previous / next: a link, or a disabled control at the two-year limit (where the target is the same period). */
function StepControl({ base, view, to, label, glyph, className }: { base: string; view: CalendarView; to: Ymd | null; label: string; glyph: string; className: string }) {
  if (to === null) {
    return (
      <span role="link" aria-disabled="true" aria-label={label} className={cn(className, "cursor-not-allowed opacity-40 hover:bg-card")}>
        <span aria-hidden>{glyph}</span>
      </span>
    );
  }
  return (
    <NavLink href={href(base, view, to)} label={label} className={className}>
      <span aria-hidden>{glyph}</span>
    </NavLink>
  );
}

/** What the views need: the page's own address, the accounts (by connection) for colours and names, and, for the group, one more line for an event's panel (its companies). */
export type Ctx = { base: string; accounts: Map<string, CalendarAccount>; panelExtra?: (e: CalendarEvent) => React.ReactNode };

function Connected({ laneId, today, period, data }: { laneId: string; today: Ymd; period: Period; data: Extract<CalendarData, { state: "connected" }> }) {
  const ctx: Ctx = { base: companyBase(laneId), accounts: new Map(data.accounts.map((a) => [a.id, a])) };
  return (
    <>
      <Legend laneId={laneId} accounts={data.accounts} />
      {data.truncated ? (
        <p data-testid="calendar-truncated" role="status" className="rounded-control bg-alert-surface px-3 py-2 text-small text-alert-foreground">
          There are more events than are shown here. Switch to a shorter period (Week or Day) to see them all.
        </p>
      ) : null}
      {data.events.length === 0 ? <p className="text-small text-muted-foreground">No events in this period.</p> : null}
      {period.view === "month" ? <MonthView ctx={ctx} today={today} period={period} events={data.events} /> : <TimeView ctx={ctx} today={today} period={period} events={data.events} />}
    </>
  );
}

function Legend({ laneId, accounts }: { laneId: string; accounts: CalendarAccount[] }) {
  if (accounts.length === 0) return null;
  return (
    <ul aria-label="Accounts" data-testid="calendar-legend" className="flex flex-wrap gap-x-5 gap-y-1 text-small text-foreground">
      {accounts.map((a) => (
        <li key={a.id} className="flex items-center gap-2">
          <span aria-hidden className={cn("size-3 shrink-0 rounded-full", paint(a.colour).dot)} />
          <span>{a.label}</span>
          {a.problem ? (
            <Link href={laneHref(laneId, "settings")} className="font-medium text-alert-foreground underline underline-offset-2">
              {a.problem === "reconnect" ? "Needs reconnecting" : "Has connection problems"}: open Settings
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------------------- one event

function accountOf(ctx: Ctx, e: CalendarEvent): CalendarAccount | null {
  return ctx.accounts.get(e.connectionId) ?? null;
}

/** The details of an event, as text and https links only (shown inside the event's <details>). */
function EventPanel({ ctx, e, className }: { ctx: Ctx; e: CalendarEvent; className?: string }) {
  // The winning copy's account first, then the other accounts the meeting is on.
  const ids = [e.connectionId, ...e.connectionIds.filter((id) => id !== e.connectionId)];
  const accounts = ids.flatMap((id) => {
    const a = ctx.accounts.get(id);
    return a ? [a.label] : [];
  });
  return (
    <div data-testid="event-panel" className={cn("flex flex-col gap-1.5 rounded-card border border-border bg-popover p-3 text-small text-popover-foreground shadow-md", className)}>
      <p className="text-body font-semibold">{e.title}</p>
      <p>{eventWhen(e)}</p>
      {e.tentative ? <p className="text-muted-foreground">Tentative</p> : null}
      {e.location ? <p>{`Place: ${e.location}`}</p> : null}
      {e.organizer ? <p>{`Organizer: ${e.organizer}`}</p> : null}
      {accounts.length > 0 ? <p>{`${accounts.length > 1 ? "Accounts" : "Account"}: ${accounts.join(", ")}`}</p> : null}
      {ctx.panelExtra ? ctx.panelExtra(e) : null}
      {e.calendarUrl || e.meetingUrl ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          {e.calendarUrl ? (
            <a href={e.calendarUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-accent-italic underline underline-offset-2">
              {e.openLabel}
            </a>
          ) : null}
          {e.meetingUrl ? (
            <a href={e.meetingUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-accent-italic underline underline-offset-2">
              Join
            </a>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

const chipClass = (ctx: Ctx, e: CalendarEvent) =>
  cn("border-l-[3px] text-foreground", paint(accountOf(ctx, e)?.colour ?? 0).chip, e.tentative && "border-dashed opacity-70");

/**
 * An event as a <details>: the summary is the chip (focusable, Enter or Space opens it), the panel follows. `floating` puts the panel over the grid
 * (an absolute box under the chip; `right` anchors it to the chip's right edge near the page edge); otherwise it opens in the flow.
 */
function EventDetails({
  ctx,
  e,
  summary,
  floating = false,
  right = false,
  up = false,
  className,
  style,
  summaryClassName,
}: {
  ctx: Ctx;
  e: CalendarEvent;
  summary: React.ReactNode;
  floating?: boolean;
  right?: boolean;
  /** Open the panel above the chip (events low in the grid or in the last month rows, so it is not cut off by the page's end). */
  up?: boolean;
  className?: string;
  style?: CSSProperties;
  summaryClassName?: string;
}) {
  return (
    <details data-testid="event" name="calendar-event" {...(floating ? { "data-menu": "" } : {})} className={cn(floating && "open:z-30", className)} style={style}>
      <summary className={cn("block cursor-pointer list-none rounded-control text-small focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden", chipClass(ctx, e), summaryClassName)}>
        {summary}
        {e.tentative ? <span className="sr-only"> (tentative)</span> : null}
      </summary>
      <EventPanel ctx={ctx} e={e} className={floating ? cn("absolute z-30 w-72 max-w-[80vw]", up ? "bottom-full mb-1" : "top-full mt-1", right ? "right-0" : "left-0") : "mt-1"} />
    </details>
  );
}

const timeLabel = (e: CalendarEvent) => (e.allDay ? "" : `${formatClock(e.startAt)} `);

// ---------------------------------------------------------------------------------------------------------- Day and Week

function dayHeading(base: string, day: Ymd, today: Ymd) {
  const isToday = day === today;
  // today is marked with the accent (a round number and a coloured weekday), not a filled column
  return (
    <NavLink href={href(base, "day", day)} ariaCurrent={isToday ? "date" : undefined} className="flex flex-col items-center gap-0.5 rounded-control px-1 py-1 text-small transition-colors hover:bg-muted">
      <span className={cn("text-label", isToday ? "font-semibold text-primary" : "text-muted-foreground")}>{WEEKDAYS[weekday(day)]}</span>
      <span className={cn("inline-flex size-7 items-center justify-center rounded-full text-body font-semibold", isToday && "bg-primary text-primary-foreground")}>{String(Number(day.slice(8)))}</span>
    </NavLink>
  );
}

export function TimeView({ ctx, today, period, events }: { ctx: Ctx; today: Ymd; period: Period; events: CalendarEvent[] }) {
  const perDay = period.days.map((day) => {
    const x = eventsOnDay(events, day);
    return { day, allDay: x.allDay, placed: layoutOverlaps(x.timed) };
  });
  const { startHour, endHour } = hourRange(perDay.flatMap((d) => d.placed));
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const startMin = startHour * 60;
  const span = (endHour - startHour) * 60;
  const cols = `3.25rem repeat(${String(period.days.length)}, minmax(0, 1fr))`;
  const isWeek = period.view === "week";
  return (
    <>
      <div data-testid="calendar-grid" className={cn("overflow-visible rounded-control border border-border", isWeek && "hidden md:block")}>
        <div className="grid rounded-t-control border-b border-border" style={{ gridTemplateColumns: cols }}>
          <div />
          {perDay.map((d) => (
            <div key={d.day} className="border-l border-divider p-1">
              {dayHeading(ctx.base, d.day, today)}
            </div>
          ))}
        </div>
        <div data-testid="calendar-allday" className="grid border-b border-border" style={{ gridTemplateColumns: cols }}>
          <div className="p-1 text-label text-muted-foreground">All day</div>
          {perDay.map((d, i) => (
            <div key={d.day} className="flex min-h-8 flex-col gap-1 border-l border-divider p-1">
              {d.allDay.map((e) => (
                <EventDetails key={e.key} ctx={ctx} e={e} floating right={period.days.length > 1 && i >= period.days.length - 3} summary={<span className="block truncate px-1.5 py-0.5">{e.title}</span>} className="relative" />
              ))}
            </div>
          ))}
        </div>
        <div className="grid rounded-b-control" style={{ gridTemplateColumns: cols }}>
          <div className="relative" style={{ height: hours.length * HOUR_PX }}>
            {hours.map((h, i) => (
              <span key={h} className="absolute right-1 -translate-y-1/2 text-label text-muted-foreground" style={{ top: i * HOUR_PX, display: i === 0 ? "none" : undefined }}>
                {formatHour(h)}
              </span>
            ))}
          </div>
          {perDay.map((d, ci) => (
            <div key={d.day} data-testid="calendar-day" data-day={d.day} className={cn("relative border-l border-divider", d.day === today && "bg-primary-tint/20")} style={{ height: hours.length * HOUR_PX }}>
              {hours.map((h, i) => (
                <div key={h} aria-hidden className="absolute inset-x-0 border-t border-divider" style={{ top: i * HOUR_PX }} />
              ))}
              {d.placed.map((p) => (
                <EventDetails
                  key={p.event.key}
                  ctx={ctx}
                  e={p.event}
                  floating
                  up={p.top - startMin > span / 2}
                  right={period.days.length > 1 ? ci >= period.days.length - 3 : p.column > 0}
                  className="absolute px-px"
                  style={placeStyle(p, startMin, span)}
                  summaryClassName="h-full overflow-hidden px-1.5 py-0.5"
                  summary={
                    // the time and the title on ONE line, cut with an ellipsis
                    <span className="block truncate">
                      <span className="text-muted-foreground">{formatClock(p.event.startAt)}</span> <span className="font-medium">{p.event.title}</span>
                    </span>
                  }
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      {isWeek ? <WeekList ctx={ctx} today={today} perDay={perDay.map((d) => ({ day: d.day, all: [...d.allDay, ...d.placed.map((p) => p.event)] }))} /> : null}
    </>
  );
}

function placeStyle(p: Placed<CalendarEvent>, startMin: number, span: number): CSSProperties {
  const top = Math.max(0, p.top - startMin);
  const bottom = Math.min(span, p.bottom - startMin);
  return {
    top: `${((top / span) * 100).toFixed(3)}%`,
    height: `${(((bottom - top) / span) * 100).toFixed(3)}%`,
    left: `${((p.column / p.columns) * 100).toFixed(3)}%`,
    width: `${(100 / p.columns).toFixed(3)}%`,
  };
}

/** Phone Week: the days as a list, each with its events. */
function WeekList({ ctx, today, perDay }: { ctx: Ctx; today: Ymd; perDay: { day: Ymd; all: CalendarEvent[] }[] }) {
  return (
    <ol data-testid="calendar-week-list" className="flex flex-col gap-3 md:hidden">
      {perDay.map((d) => (
        <li key={d.day} className="rounded-control border border-border p-3">
          <h3 className="mb-2 text-body font-semibold">
            <NavLink href={href(ctx.base, "day", d.day)} ariaCurrent={d.day === today ? "date" : undefined} className={cn("hover:underline", d.day === today && "text-primary")}>
              {formatYmdShort(d.day)}
              {d.day === today ? " (today)" : ""}
            </NavLink>
          </h3>
          {d.all.length === 0 ? (
            <p className="text-small text-muted-foreground">No events</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {d.all.map((e) => (
                <li key={e.key}>
                  <EventDetails ctx={ctx} e={e} summary={<span className="block px-2 py-1.5">{`${e.allDay ? "All day " : timeLabel(e)}${e.title}`}</span>} />
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------------------------------------- Month

const MONTH_MAX = 3;

export function MonthView({ ctx, today, period, events }: { ctx: Ctx; today: Ymd; period: Period; events: CalendarEvent[] }) {
  const month = period.date.slice(0, 7);
  return (
    <div data-testid="calendar-month" className="rounded-control border border-border">
      <div className="grid grid-cols-7 rounded-t-control border-b border-border text-center text-label text-muted-foreground">
        {WEEKDAYS.map((w) => (
          <div key={w} className="py-1.5">
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {period.days.map((day, i) => {
          const x = eventsOnDay(events, day);
          const all = [...x.allDay, ...x.timed.map((s) => s.event)];
          const shown = all.slice(0, MONTH_MAX);
          const more = all.length - shown.length;
          const isToday = day === today;
          const col = i % 7;
          const last = period.days.length - 1;
          const lastRows = i >= period.days.length - 14;
          return (
            <div key={day} data-testid="calendar-cell" data-day={day} className={cn("relative min-h-14 border-b border-l border-divider p-1 md:min-h-32 [&:nth-child(7n+1)]:border-l-0 [&:nth-last-child(-n+7)]:border-b-0", day.slice(0, 7) !== month && "bg-muted/40 text-muted-foreground", isToday && "bg-primary-tint/20 ring-1 ring-inset ring-primary/40", i === last - 6 && "rounded-bl-control", i === last && "rounded-br-control")}>
              <NavLink href={href(ctx.base, "day", day)} ariaCurrent={isToday ? "date" : undefined} className={cn("inline-flex size-7 items-center justify-center rounded-full text-small font-medium hover:bg-muted", isToday && "bg-primary text-primary-foreground hover:bg-primary-hover")}>
                {String(Number(day.slice(8)))}
              </NavLink>
              {/* Phone: coloured dots (the Day view has the names). From md: the first three events by name. */}
              <div className="mt-1 flex flex-wrap gap-1 md:hidden">
                {all.slice(0, 6).map((e) => (
                  <span key={e.key} aria-hidden className={cn("size-2 rounded-full", paint(accountOf(ctx, e)?.colour ?? 0).dot, e.tentative && "opacity-50")} />
                ))}
                {all.length > 0 ? <span className="sr-only">{`${String(all.length)} events`}</span> : null}
              </div>
              <div className="mt-1 hidden flex-col gap-0.5 md:flex">
                {shown.map((e) => (
                  <EventDetails key={e.key} ctx={ctx} e={e} floating up={lastRows} right={col >= 4} className="relative" summaryClassName="h-5 truncate px-1.5 leading-5" summary={<span className="block truncate">{`${timeLabel(e)}${e.title}`}</span>} />
                ))}
                {more > 0 ? (
                  <NavLink href={href(ctx.base, "day", day)} className="h-5 truncate px-1.5 text-small font-medium leading-5 text-primary hover:underline">
                    {`+${String(more)} more`}
                  </NavLink>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

