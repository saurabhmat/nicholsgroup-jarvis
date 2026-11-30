// @vitest-environment jsdom
// T-309 (spec 9.5, 9.8, 16 tests 11, 12): group Today and Next 7 days as they render, from already-read per-company results. Synthetic names only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { analyzeDay, notableAhead, parseEvents, summarizeAhead } from "@nichols/briefing/domain";
import type { BriefingRead, LaneResult } from "@/lib/group-home";
import { GroupAhead, GroupToday } from "./group-home-calendar";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
afterEach(cleanup);

const NOW = new Date("2026-11-12T13:00:00Z");
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const owners = new Set(["me@x.example.test"]);
const internal = new Set(["x.example.test"]);

type Ev = { title: string; start: string; end: string; allDay?: boolean; url?: string; src?: string };
const parse = (list: Ev[]) =>
  parseEvents(list.map((e, i) => ({ calendar_id: "primary", event_id: `e${String(i)}`, title: e.title, start_at: e.start, end_at: e.end, ...(e.allDay ? { all_day: true, start_date: e.start.slice(0, 10), end_date: "2026-11-20" } : {}), ...(e.url ? { online_meeting_url: e.url } : {}), ...(e.src ? { source_url: e.src } : {}), attendees: [] })));
const T = (h: number, m = 0) => `2026-11-12T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;
const read = (todayList: Ev[], aheadList: Ev[] = []): BriefingRead => {
  const t = parse(todayList);
  const a = parse(aheadList);
  const calendar = { access: true as const, today: analyzeDay(t, owners, internal), ahead: notableAhead(a, owners, internal), owners: [...owners], aheadSummary: summarizeAhead(a, owners) };
  return { brief: { calendar } as unknown as BriefingRead["brief"], saved: null, mail: { access: false }, calendar, mailShown: true, calendarShown: true, isAdmin: true };
};
const ok = (c: { laneId: string; laneName: string }, r: BriefingRead): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state: "ok", value: r });
const bad = (c: { laneId: string; laneName: string }, state: "unavailable" | "no_access" | "hidden"): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state });

describe("Today (spec 16 test 11)", () => {
  it("the same invitation in both companies is ONE row with both company chips; the second chip links to that company's Calendar for the day; links are the first company's", async () => {
    const e: Ev = { title: "Board", start: T(14), end: T(15), src: "https://calendar.example.test/alpha" };
    render(await GroupToday({ results: [ok(AA, read([e])), ok(BB, read([{ ...e, src: "https://calendar.example.test/beta" }]))], now: NOW }));
    const rows = screen.getAllByTestId("calendar-event");
    expect(rows).toHaveLength(1);
    const chips = within(rows[0] as HTMLElement).getAllByTestId("event-company-chip");
    expect(chips.map((c) => c.textContent)).toEqual(["Alpha Co", "Beta Co"]);
    expect(chips[0]?.tagName).toBe("SPAN");
    expect(chips[1]?.getAttribute("href")).toBe("/BB/calendar?view=day&date=2026-11-12");
    expect(within(rows[0] as HTMLElement).getByRole("link", { name: "Board" }).getAttribute("href")).toBe("https://calendar.example.test/alpha");
    expect(rows[0]?.getAttribute("data-companies")).toBe("AA,BB");
  });

  it("two different overlapping meetings each carry 'Overlaps a {other company} meeting'; all-day events are not compared", async () => {
    render(await GroupToday({ results: [ok(AA, read([{ title: "A call", start: T(14), end: T(15) }, { title: "Holiday", start: "2026-11-12T00:00:00Z", end: "2026-11-13T00:00:00Z", allDay: true }])), ok(BB, read([{ title: "B call", start: T(14, 30), end: T(15, 30) }]))], now: NOW }));
    const rows = screen.getAllByTestId("calendar-event");
    const byTitle = (t: string) => rows.find((r) => within(r).queryByText(t)) as HTMLElement;
    expect(within(byTitle("A call")).getByTestId("event-overlaps").textContent).toBe("Overlaps a Beta Co meeting");
    expect(within(byTitle("B call")).getByTestId("event-overlaps").textContent).toBe("Overlaps a Alpha Co meeting");
    // On a phone the chip wraps inside its row instead of running past the screen edge (375 px review, T-311).
    const chip = within(byTitle("A call")).getByTestId("event-overlaps-chip");
    expect(chip.className).toContain("whitespace-normal");
    expect(chip.className).toContain("max-w-full");
    expect(within(byTitle("Holiday")).queryByTestId("event-overlaps")).toBeNull();
  });

  it("all-day first, then by start; every row has its company chip; times are Eastern", async () => {
    render(await GroupToday({ results: [ok(AA, read([{ title: "A 3pm", start: T(20), end: T(21) }])), ok(BB, read([{ title: "B 9am", start: T(14), end: T(15) }, { title: "B all day", start: "2026-11-12T00:00:00Z", end: "2026-11-13T00:00:00Z", allDay: true }]))], now: NOW }));
    const rows = screen.getAllByTestId("calendar-event");
    expect(rows.map((r) => within(r).getByText(/A 3pm|B 9am|B all day/).textContent)).toEqual(["B all day", "B 9am", "A 3pm"]);
    expect(rows.map((r) => within(r).getByTestId("event-company-chip").textContent)).toEqual(["Beta Co", "Beta Co", "Alpha Co"]);
    expect(within(rows[1] as HTMLElement).getByText("9:00 AM")).toBeTruthy();
    expect(screen.getByText("Eastern time")).toBeTruthy();
  });

  it("one company unavailable: its line once; the other company's events show; hidden, refused or no-calendar companies leave no trace", async () => {
    render(await GroupToday({ results: [bad(AA, "unavailable"), ok(BB, read([{ title: "B call", start: T(14), end: T(15) }])), bad({ laneId: "CC", laneName: "Gamma Co" }, "hidden"), bad({ laneId: "DD", laneName: "Delta Co" }, "no_access"), ok({ laneId: "EE", laneName: "Echo Co" }, { ...read([]), calendar: { access: false } })], now: NOW }));
    expect(screen.getAllByTestId("group-lane-unavailable").map((e) => e.textContent)).toEqual(["Alpha Co: could not be loaded. Reload in a minute."]);
    expect(screen.getAllByTestId("calendar-event")).toHaveLength(1);
    expect(screen.queryByText(/Gamma|Delta|Echo/)).toBeNull();
  });

  it("nothing scheduled, no company shows a calendar", async () => {
    render(await GroupToday({ results: [ok(AA, read([])), ok(BB, read([]))], now: NOW }));
    expect(screen.getByText("Nothing scheduled today.")).toBeTruthy();
    cleanup();
    render(await GroupToday({ results: [bad(AA, "hidden"), bad(BB, "no_access")], now: NOW }));
    expect(screen.getByText("No calendar to show")).toBeTruthy();
  });

  it("an event title is text, never markup", async () => {
    render(await GroupToday({ results: [ok(AA, read([{ title: "<b onclick=x>Hi</b>", start: T(14), end: T(15) }])), ok(BB, read([]))], now: NOW }));
    expect(document.querySelector("b")).toBeNull();
    expect(screen.getByText("<b onclick=x>Hi</b>")).toBeTruthy();
  });
});

describe("Next 7 days (spec 16 test 12, P-7)", () => {
  const day = (title: string, d: number): Ev => ({ title, start: `2026-11-${String(d)}T00:00:00Z`, end: `2026-11-${String(d + 1)}T00:00:00Z`, allDay: true });
  const meet = (title: string, d: number): Ev => ({ title, start: `2026-11-${String(d)}T15:00:00Z`, end: `2026-11-${String(d)}T16:00:00Z` });

  it("the header gives meetings per company, each company's own, and no total", async () => {
    render(await GroupAhead({ results: [ok(AA, read([], [meet("a1", 16), meet("a2", 17), day("Holiday", 18)])), ok(BB, read([], [meet("b1", 16)]))] }));
    const header = screen.getByTestId("group-ahead-summary");
    expect([...header.querySelectorAll(":scope > span")].map((s) => s.textContent)).toEqual(["Alpha Co 2 meetings", "Beta Co 1 meeting"]);
    expect(header.textContent).not.toMatch(/\b3\b/); // no total of 2 + 1
    expect(document.body.textContent).not.toMatch(/total/i);
  });

  it("the shared holiday is one row with both chips; at most 8 rows; '+n more in Company' per company links to that company's Calendar", async () => {
    const a = read([], [day("Holiday", 19), ...[13, 14, 15, 16, 17].map((d) => day(`A day ${String(d)}`, d))]);
    const b = read([], [day("Holiday", 19), ...[13, 14, 15, 16, 17].map((d) => day(`B day ${String(d)}`, d)), day("B last", 20)]);
    render(await GroupAhead({ results: [ok(AA, a), ok(BB, b)] }));
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    expect(screen.getAllByTestId("group-ahead-more").map((l) => [l.textContent?.replace(/\s+/g, " ").trim(), l.getAttribute("href")])).toEqual([["+2 more in Alpha Co →", "/group/calendar"], ["+3 more in Beta Co →", "/group/calendar"]]);
    cleanup();
    render(await GroupAhead({ results: [ok(AA, read([], [day("Holiday", 19)])), ok(BB, read([], [day("Holiday", 19)]))] }));
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(within(rows[0] as HTMLElement).getAllByTestId("event-company-chip").map((c) => c.textContent)).toEqual(["Alpha Co", "Beta Co"]);
  });

  it("an unavailable company says so once and the other company's events show; nothing notable has its own text", async () => {
    render(await GroupAhead({ results: [bad(AA, "unavailable"), ok(BB, read([], [day("B holiday", 16)]))] }));
    expect(screen.getAllByTestId("group-lane-unavailable").map((e) => e.textContent)).toEqual(["Alpha Co: could not be loaded. Reload in a minute."]);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    cleanup();
    render(await GroupAhead({ results: [ok(AA, read([], [])), ok(BB, read([], []))] }));
    expect(screen.getByText(/Nothing notable in the next 7 days/)).toBeTruthy();
  });
});

describe("partial outages (review item 1) and chips (items 9, 10)", () => {
  const part = (c: { laneId: string; laneName: string }): Promise<LaneResult<BriefingRead>> => ok(c, { ...read([]), calendar: { access: false, unavailable: true } });
  const down = (c: { laneId: string; laneName: string }, shown?: { mail: boolean; calendar: boolean }): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state: "unavailable", ...(shown ? { shown } : {}) });

  it("Today: one company partial + one fine; the only calendar company partial; every company failing: lines, and an empty sentence only when none failed", async () => {
    render(await GroupToday({ results: [part(AA), ok(BB, read([{ title: "B call", start: T(14), end: T(15) }]))], now: NOW }));
    expect(screen.getAllByTestId("group-lane-unavailable").map((e) => e.textContent)).toEqual(["Alpha Co: could not be loaded. Reload in a minute."]);
    expect(screen.getAllByTestId("calendar-event")).toHaveLength(1);
    cleanup();
    render(await GroupToday({ results: [part(AA), bad(BB, "no_access")], now: NOW }));
    expect(screen.getAllByTestId("group-lane-unavailable")).toHaveLength(1);
    expect(screen.queryByText(/No calendar to show|Nothing scheduled today/)).toBeNull();
    cleanup();
    render(await GroupToday({ results: [down(AA, { mail: true, calendar: true }), part(BB)], now: NOW }));
    expect(screen.getAllByTestId("group-lane-unavailable")).toHaveLength(2);
    expect(screen.queryByText(/No calendar to show|Nothing scheduled today/)).toBeNull();
    cleanup();
    render(await GroupToday({ results: [ok(AA, read([])), part(BB)], now: NOW }));
    expect(screen.queryByText(/Nothing scheduled today/)).toBeNull();
  });
  it("Next 7 days: the same, and a company that does not show a calendar gets no line when its whole read failed", async () => {
    render(await GroupAhead({ results: [part(AA), ok(BB, read([], [{ title: "B holiday", start: "2026-11-16T00:00:00Z", end: "2026-11-17T00:00:00Z", allDay: true }]))] }));
    expect(screen.getAllByTestId("group-lane-unavailable")).toHaveLength(1);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    cleanup();
    render(await GroupAhead({ results: [part(AA), bad(BB, "hidden")] }));
    expect(screen.queryByText(/No calendar to show|Nothing notable/)).toBeNull();
    cleanup();
    render(await GroupAhead({ results: [down(AA, { mail: true, calendar: false }), ok(BB, read([], []))] }));
    expect(screen.queryByTestId("group-lane-unavailable")).toBeNull();
    expect(screen.getByText(/Nothing notable/)).toBeTruthy();
  });
  it("a multi-day all-day event on Today: the extra chip links to the day being viewed (today), not the event's start date, and has an accessible name saying what it opens", async () => {
    const e: Ev = { title: "Conference", start: "2026-11-10T00:00:00Z", end: "2026-11-14T00:00:00Z", allDay: true };
    render(await GroupToday({ results: [ok(AA, read([e])), ok(BB, read([e]))], now: NOW }));
    const chips = screen.getAllByTestId("event-company-chip");
    expect(chips[1]?.getAttribute("href")).toBe("/BB/calendar?view=day&date=2026-11-12");
    expect(chips[1]?.getAttribute("aria-label")).toMatch(/^Beta Co calendar, .*Nov 12/);
  });
  it("an event that began before midnight Eastern and runs into today still links to today", async () => {
    const e: Ev = { title: "Overnight", start: "2026-11-12T04:30:00Z", end: "2026-11-12T14:30:00Z" }; // 23:30 on Nov 11 Eastern
    render(await GroupToday({ results: [ok(AA, read([e])), ok(BB, read([e]))], now: NOW }));
    expect(screen.getAllByTestId("event-company-chip")[1]?.getAttribute("href")).toBe("/BB/calendar?view=day&date=2026-11-12");
  });
});
