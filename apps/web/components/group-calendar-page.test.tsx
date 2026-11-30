// @vitest-environment jsdom
// T-312 (docs/specs/group-view.md 11.1, 9.8, 16 test 23): the group Calendar rendered on the server (react-dom/server, as Next's SSR does) with synthetic events in two companies. Alpha Co and Beta Co only.
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GroupCalendar } from "./group-calendar-page";
import { toAccounts, toEvents, type CalendarData } from "@/lib/calendar-page";
import { periodFor, type CalendarView, type Ymd } from "@/lib/calendar-time";
import type { CalendarRead, LaneResult } from "@/lib/group-home";

const GA = "00000000-0000-4000-8000-0000000a0001";
const GB = "00000000-0000-4000-8000-0000000b0001";
const MB = "00000000-0000-4000-8000-0000000b0002";
const TODAY: Ymd = "2026-11-23";

const row = (o: Record<string, unknown> = {}) => ({
  connection_id: GA, provider: "google", connection_ids: [GA], calendar_id: "primary", event_id: "e1", title: "Planning", start_at: "2026-11-23T15:00:00+00:00", end_at: "2026-11-23T16:00:00+00:00", all_day: false, start_date: null, end_date: null,
  timezone: "America/New_York", location: null, source_url: null, online_meeting_url: null, organizer_email: null, organizer_name: null, status: "confirmed", ...o,
});
const alphaAccounts = (status = "active") => toAccounts([{ id: GA, provider: "google", status, external_account_id: "pat@alpha.example.test" }]);
const betaAccounts = () => toAccounts([{ id: GB, provider: "google", status: "active", external_account_id: "lee@beta.example.test" }, { id: MB, provider: "microsoft", status: "active", external_account_id: "lee@beta-ms.example.test" }]);
const connected = (accounts: ReturnType<typeof toAccounts>, rows: unknown[], truncated = false): CalendarData => ({ state: "connected", accounts, events: toEvents(rows), truncated });

const SHARED = { title: "Shared planning", start_at: "2026-11-24T15:00:00Z", end_at: "2026-11-24T16:00:00Z" };
const ALPHA = connected(alphaAccounts(), [row({ title: "Alpha only", event_id: "a1" }), row({ ...SHARED, event_id: "a2" })]);
const BETA = connected(betaAccounts(), [row({ connection_id: GB, title: "Beta only", event_id: "b1", start_at: "2026-11-25T15:00:00Z", end_at: "2026-11-25T16:00:00Z" }), row({ ...SHARED, connection_id: GB, connection_ids: [GB], event_id: "b2" })]);

const ok = (laneId: string, laneName: string, value: CalendarData): Promise<LaneResult<CalendarData>> => Promise.resolve({ laneId, laneName, state: "ok", value });
const state = (laneId: string, laneName: string, s: "unavailable" | "no_access" | "hidden"): Promise<LaneResult<CalendarData>> => Promise.resolve({ laneId, laneName, state: s });
const read = (view: CalendarView, results: Promise<LaneResult<CalendarData>>[], date: Ymd = TODAY): CalendarRead => ({ today: TODAY, period: periodFor(view, date), results });

async function ssr(r: CalendarRead): Promise<{ html: string; doc: Document; errors: unknown[] }> {
  const errors: unknown[] = [];
  const stream = await renderToReadableStream(<GroupCalendar read={r} />, { onError: (e) => void errors.push(e) });
  await stream.allReady;
  const html = await new Response(stream).text();
  return { html, doc: new DOMParser().parseFromString(html, "text/html"), errors };
}
const both = () => [ok("AA", "Alpha Co", ALPHA), ok("BB", "Beta Co", BETA)];
const texts = (els: Iterable<Element>) => [...els].map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim());

describe("group Calendar, server-side render (test 23)", () => {
  it("Week: the events of both companies, the shared invitation once (with both company chips), the legend grouped by company", async () => {
    const { doc, errors } = await ssr(read("week", both()));
    expect(errors).toEqual([]);
    const grid = doc.querySelector('[data-testid="calendar-grid"]') as Element;
    const inGrid = (title: string) => [...grid.querySelectorAll('[data-testid="event"]')].filter((d) => d.querySelector("summary")?.textContent?.includes(title));
    expect(inGrid("Alpha only")).toHaveLength(1);
    expect(inGrid("Beta only")).toHaveLength(1);
    expect(inGrid("Shared planning")).toHaveLength(1);
    const chips = texts(inGrid("Shared planning")[0]?.querySelectorAll('[data-testid="event-company-chip"]') ?? []);
    expect(chips).toEqual(["Alpha Co", "Beta Co"]);
    expect(texts(inGrid("Beta only")[0]?.querySelectorAll('[data-testid="event-company-chip"]') ?? [])).toEqual(["Beta Co"]);
    const legend = [...doc.querySelectorAll('[data-testid="calendar-legend-company"]')];
    expect(legend.map((l) => l.getAttribute("data-lane"))).toEqual(["AA", "BB"]);
    expect(texts(legend)[0]).toContain("Alpha Co");
    expect(texts(legend)[0]).toContain("pat@alpha.example.test");
    expect(texts(legend)[0]).not.toContain("beta");
    expect(texts(legend)[1]).toContain("lee@beta.example.test");
    expect(texts(legend)[1]).toContain("lee@beta-ms.example.test");
    expect(texts(legend)[1]).not.toContain("alpha");
  });

  it("every account has its own colour across the group (the dots of the legend differ)", async () => {
    const { doc } = await ssr(read("week", both()));
    const dots = [...doc.querySelectorAll('[data-testid="calendar-legend"] [aria-hidden="true"]')].map((d) => d.className.match(/bg-[a-z0-9-]+/)?.[0]);
    expect(dots).toHaveLength(3);
    expect(new Set(dots).size).toBe(3);
  });

  it("the toolbar and the day links stay in the group's own address with the view and date and nothing else; no company link is made by them", async () => {
    const { doc } = await ssr(read("week", both(), TODAY));
    const hrefs = [...doc.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
    const calendarLinks = hrefs.filter((h) => h.includes("calendar"));
    expect(calendarLinks.length).toBeGreaterThan(10);
    for (const h of calendarLinks) expect(h, h).toMatch(/^\/group\/calendar\?view=(day|week|month)&date=\d{4}-\d{2}-\d{2}$/);
    expect(hrefs).toContain("/group/calendar?view=week&date=2026-11-16");
    expect(hrefs).toContain("/group/calendar?view=week&date=2026-11-30");
    expect(hrefs).toContain("/group/calendar?view=month&date=2026-11-23");
    expect(hrefs.filter((h) => /^\/(AA|BB)\//.test(h))).toEqual([]); // no company link while everything works
    expect(doc.querySelectorAll("form")).toHaveLength(0); // nothing to post
    expect(doc.body.textContent).toContain("Times are Eastern Time");
  });

  it("Day and Month views draw both companies' events", async () => {
    const day = await ssr(read("day", both(), "2026-11-24"));
    expect(texts(day.doc.querySelectorAll('[data-testid="calendar-day"] [data-testid="event"] summary')).join("|")).toContain("Shared planning");
    expect(day.doc.querySelectorAll('[data-testid="calendar-day"]')).toHaveLength(1);
    const month = await ssr(read("month", both()));
    expect(month.doc.querySelector('[data-testid="calendar-month"]')).not.toBeNull();
    const all = texts(month.doc.querySelectorAll('[data-testid="calendar-cell"] [data-testid="event"] summary')).join("|");
    expect(all).toContain("Alpha only");
    expect(all).toContain("Beta only");
    expect([...month.doc.querySelectorAll('[data-testid="calendar-cell"] [data-testid="event"]')].filter((d) => d.textContent?.includes("Shared planning") && d.closest('[data-testid="calendar-cell"]'))).toHaveLength(1);
    for (const h of [...month.doc.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "").filter((x) => x.includes("calendar"))) expect(h).toMatch(/^\/group\/calendar\?/);
  });

  it("event text is untrusted: markup in a title is drawn as text; only https links are kept", async () => {
    const evil = connected(alphaAccounts(), [row({ title: "<img src=x onerror=alert(1)>", source_url: "javascript:alert(1)", online_meeting_url: "https://meet.example.test/ok" })]);
    const { doc, html } = await ssr(read("week", [ok("AA", "Alpha Co", evil), ok("BB", "Beta Co", BETA)]));
    expect(html).not.toContain("<img src=x");
    expect(doc.body.innerHTML).not.toContain("javascript:");
    expect(doc.body.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("states per company: not connected links to that company's Settings, a role with no calendar is silent (F3), a failed read links to that company's Calendar; the other company's events stay", async () => {
    const { doc } = await ssr(read("week", [ok("AA", "Alpha Co", { state: "not_connected" }), ok("BB", "Beta Co", BETA)]));
    const notice = [...doc.querySelectorAll('[data-testid="group-lane-notice"]')];
    expect(texts(notice)).toEqual(["Alpha Co: no calendar connected. Connect in Settings"]);
    expect(notice[0]?.querySelector("a")?.getAttribute("href")).toBe("/AA/settings");
    expect(doc.body.textContent).toContain("Beta only");
    const noAccess = await ssr(read("week", [ok("AA", "Alpha Co", { state: "no_access" }), ok("BB", "Beta Co", BETA)]));
    expect(noAccess.doc.querySelectorAll('[data-testid="group-lane-notice"]')).toHaveLength(0);
    expect(noAccess.doc.body.textContent).toContain("Beta only");
    expect(noAccess.doc.body.textContent).not.toContain("Alpha Co");
    expect(noAccess.doc.querySelectorAll('[data-testid="calendar-legend-company"]')).toHaveLength(1);
    const dataDown = await ssr(read("month", [ok("AA", "Alpha Co", { state: "unavailable" }), ok("BB", "Beta Co", BETA)], "2026-11-23"));
    expect(texts(dataDown.doc.querySelectorAll('[data-testid="group-lane-notice"]'))).toEqual(["Alpha Co: could not load the calendar. Reload in a minute. Open its Calendar"]);
    expect(dataDown.doc.querySelector('[data-testid="group-lane-notice"] a')?.getAttribute("href")).toBe("/AA/calendar?view=month&date=2026-11-23");
    const threw = await ssr(read("week", [state("AA", "Alpha Co", "unavailable"), ok("BB", "Beta Co", BETA)]));
    expect(texts(threw.doc.querySelectorAll('[data-testid="group-lane-notice"]'))).toEqual(["Alpha Co: could not load the calendar. Reload in a minute. Open its Calendar"]);
    expect(threw.doc.body.textContent).toContain("Beta only");
    expect(threw.doc.body.textContent).not.toContain("Alpha only");
  });

  it("a company that hides Calendar or refused is absent and unnamed: no line, no legend entry", async () => {
    const { doc } = await ssr(read("week", [state("AA", "Alpha Co", "hidden"), ok("BB", "Beta Co", BETA)]));
    expect(doc.querySelectorAll('[data-testid="group-lane-notice"]')).toHaveLength(0);
    expect(doc.body.textContent).not.toContain("Alpha Co");
    const refused = await ssr(read("week", [state("AA", "Alpha Co", "no_access"), ok("BB", "Beta Co", BETA)]));
    expect(refused.doc.body.textContent).not.toContain("Alpha Co");
    expect(refused.doc.querySelectorAll('[data-testid="group-lane-notice"]')).toHaveLength(0);
  });

  it("every company hidden: one plain empty state, nothing else", async () => {
    const { doc } = await ssr(read("week", [state("AA", "Alpha Co", "hidden"), state("BB", "Beta Co", "no_access")]));
    expect(doc.body.textContent).toContain("No calendar to show");
    expect(doc.body.textContent).not.toContain("Alpha Co");
  });

  it("F3: no company gives a calendar (roles without one): the empty state, naming and counting no company", async () => {
    const { doc } = await ssr(read("week", [ok("AA", "Alpha Co", { state: "no_access" }), ok("BB", "Beta Co", { state: "no_access" })]));
    expect(doc.body.textContent).toContain("No calendar to show");
    expect(doc.body.textContent).not.toMatch(/Alpha Co|Beta Co/);
    expect(doc.body.textContent).not.toContain("No events in this period");
  });

  it("an account that needs reconnecting is named in its company's legend entry and links to THAT company's Settings", async () => {
    const { doc } = await ssr(read("week", [ok("AA", "Alpha Co", connected(alphaAccounts("reconnect_required"), [])), ok("BB", "Beta Co", BETA)]));
    const link = doc.querySelector('[data-testid="calendar-legend-company"][data-lane="AA"] a') as Element;
    expect(link.textContent).toBe("Needs reconnecting: open Settings");
    expect(link.getAttribute("href")).toBe("/AA/settings");
    expect(doc.querySelector('[data-testid="calendar-legend-company"][data-lane="BB"] a')).toBeNull();
  });

  it("the 'more than shown' note is per company, naming the company", async () => {
    const { doc } = await ssr(read("week", [ok("AA", "Alpha Co", connected(alphaAccounts(), [], true)), ok("BB", "Beta Co", BETA)]));
    expect(texts(doc.querySelectorAll('[data-testid="calendar-truncated"]'))).toEqual(["Alpha Co: there are more events than are shown here. Switch to a shorter period (Week or Day) to see them all."]);
  });

  it("two companies with the same display name get the code in their chips", async () => {
    const { doc } = await ssr(read("week", [ok("AA", "Same Co", ALPHA), ok("BB", "Same Co", BETA)]));
    expect(texts(doc.querySelectorAll('[data-testid="calendar-legend-company"] > span.font-medium'))).toEqual(["Same Co (AA)", "Same Co (BB)"]);
  });
});
