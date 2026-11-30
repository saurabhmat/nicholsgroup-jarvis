// T-312 and T-315 (docs/specs/group-view.md 11.1, 11.4, 13.2, 16 tests 23 and 26): the pure merges of the group Calendar and the group Messages list. The inputs are already-read results; synthetic data only.
import { describe, expect, it } from "vitest";
import type { CalendarAccount, CalendarData, CalendarEvent } from "./calendar-page";
import type { GroupChatRow } from "./group-home";
import { mergeCalendars, mergeChats, type CalendarDataLane, type ChatLane } from "./group-merge";

const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const CC = { laneId: "CC", laneName: "Gamma Co" };

const acct = (id: string, label: string, over: Partial<CalendarAccount> = {}): CalendarAccount => ({ id, provider: "google", address: label, label: `Google Calendar · ${label}`, problem: null, colour: 0, ...over });
let n = 0;
const ev = (connectionId: string, title: string, startAt: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  key: `${connectionId}::e${String(++n)}`, title, connectionId, connectionIds: [connectionId], provider: "google", tentative: false, timezone: null, location: null, organizer: null, calendarUrl: null, openLabel: "Open", meetingUrl: null,
  allDay: false, startAt, endAt: new Date(Date.parse(startAt) + 3_600_000).toISOString(), startDate: null, endDate: null, ...over,
});
const connected = (accounts: CalendarAccount[], events: CalendarEvent[], truncated = false): CalendarData => ({ state: "connected", accounts, events, truncated });
const lane = (c: { laneId: string; laneName: string }, data: CalendarData): CalendarDataLane => ({ ...c, data });
const T = (h: number, d = 12) => `2026-11-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00.000Z`;

describe("mergeCalendars (T-312)", () => {
  it("draws the same invitation once with both companies; the first company in the group is the primary and keeps its own event (links, account)", () => {
    const a = ev("ca", "Board", T(14), { meetingUrl: "https://meet.example.test/x", calendarUrl: "https://calendar.example.test/a" });
    const b = ev("cb", "Board", T(14), { meetingUrl: "https://meet.example.test/x", calendarUrl: "https://calendar.example.test/b" });
    const m = mergeCalendars([lane(AA, connected([acct("ca", "a@x.example.test")], [a])), lane(BB, connected([acct("cb", "b@x.example.test")], [b]))]);
    expect(m.events).toHaveLength(1);
    expect(m.events[0]?.companies).toEqual([AA, BB]);
    expect(m.events[0]?.calendarUrl).toBe("https://calendar.example.test/a");
    expect(m.events[0]?.connectionId).toBe("ca");
    const flipped = mergeCalendars([lane(BB, connected([acct("cb", "b@x.example.test")], [b])), lane(AA, connected([acct("ca", "a@x.example.test")], [a]))]);
    expect(flipped.events).toHaveLength(1);
    expect(flipped.events[0]?.companies).toEqual([BB, AA]); // only which company is primary depends on the order
  });

  it("two meetings with a different title, time or meeting link are two events; two events of ONE company are never merged here", () => {
    const m = mergeCalendars([
      lane(AA, connected([acct("ca", "a")], [ev("ca", "Sync", T(14), { meetingUrl: "https://meet.example.test/1" }), ev("ca", "Sync", T(14), { meetingUrl: "https://meet.example.test/1" })])),
      lane(BB, connected([acct("cb", "b")], [ev("cb", "Sync", T(14), { meetingUrl: "https://meet.example.test/2" }), ev("cb", "Sync", T(15)), ev("cb", "Other", T(14))])),
    ]);
    expect(m.events).toHaveLength(5);
  });

  it("events are sorted by start, then the company's place in the group, then the key; keys carry the company code (unique across the group)", () => {
    const same = "shared-key";
    const m = mergeCalendars([
      lane(AA, connected([acct("ca", "a")], [ev("ca", "Late", T(18), { key: same }), ev("ca", "Early A", T(9), { key: same + "2" })])),
      lane(BB, connected([acct("cb", "b")], [ev("cb", "Early B", T(9), { key: same + "2" })])),
    ]);
    expect(m.events.map((e) => e.title)).toEqual(["Early A", "Early B", "Late"]);
    expect(m.events.map((e) => e.key)).toEqual(["AA:shared-key2", "BB:shared-key2", "AA:shared-key"]);
    expect(new Set(m.events.map((e) => e.key)).size).toBe(3);
  });

  it("the legend is grouped by company, each with its own accounts only, and every account has its own colour across the group", () => {
    const m = mergeCalendars([
      lane(AA, connected([acct("a1", "one@a.example.test"), acct("a2", "two@a.example.test", { provider: "microsoft" })], [])),
      lane(BB, connected([acct("b1", "one@b.example.test")], [])),
    ]);
    expect(m.legend.map((l) => [l.laneId, l.accounts.map((a) => a.id)])).toEqual([["AA", ["a1", "a2"]], ["BB", ["b1"]]]);
    expect(m.accounts.map((a) => [a.id, a.colour])).toEqual([["a1", 0], ["a2", 1], ["b1", 2]]);
    for (const l of m.legend) for (const a of l.accounts) expect(a.label).not.toContain(l.laneId === "AA" ? "b.example" : "a.example");
  });

  it("a company with no accounts has no legend entry; a company that is not connected or could not be read is a notice, never an event or a legend entry; no_access is no notice", () => {
    const m = mergeCalendars([lane(AA, { state: "not_connected" }), lane(BB, { state: "no_access" }), lane(CC, { state: "unavailable" })]);
    expect(m.events).toEqual([]);
    expect(m.legend).toEqual([]);
    expect(m.notices.map((x) => [x.laneId, x.kind])).toEqual([["AA", "not_connected"], ["CC", "unavailable"]]);
  });

  it("F5: what the cast in same() relies on: two events that differ in title, start, end or meeting link are not the same invitation (two rows); identical in those four are one, whatever else differs", () => {
    const base = { meetingUrl: "https://meet.example.test/x" };
    const a = ev("ca", "Board", T(14), base);
    const rows = (b: CalendarEvent) => mergeCalendars([lane(AA, connected([acct("ca", "a@x.example.test")], [a])), lane(BB, connected([acct("cb", "b@x.example.test")], [b]))]).events.length;
    expect(rows(ev("cb", "Board", T(14), base))).toBe(1);
    expect(rows(ev("cb", "Board", T(14), { ...base, location: "elsewhere", organizer: "x", tentative: true, calendarUrl: "https://calendar.example.test/b" }))).toBe(1);
    expect(rows(ev("cb", "Board 2", T(14), base))).toBe(2);
    expect(rows(ev("cb", "Board", T(15), base))).toBe(2);
    expect(rows(ev("cb", "Board", T(14), { ...base, endAt: new Date(Date.parse(T(14)) + 7_200_000).toISOString() }))).toBe(2);
    expect(rows(ev("cb", "Board", T(14), { meetingUrl: "https://meet.example.test/y" }))).toBe(2);
  });

  it("one company failing does not change the other's events (per-company failure)", () => {
    const b = connected([acct("cb", "b")], [ev("cb", "Beta meeting", T(10))]);
    const withFail = mergeCalendars([lane(AA, { state: "unavailable" }), lane(BB, b)]);
    const alone = mergeCalendars([lane(BB, b)]);
    expect(withFail.events).toEqual(alone.events);
    expect(withFail.notices.map((x) => x.laneId)).toEqual(["AA"]);
    expect(withFail.events.every((e) => e.companies.every((c) => c.laneId === "BB"))).toBe(true);
  });

  it("the 'more than shown' note is per company: only the company whose events were cut", () => {
    const m = mergeCalendars([lane(AA, connected([acct("ca", "a")], [], true)), lane(BB, connected([acct("cb", "b")], [], false))]);
    expect(m.truncated).toEqual([AA]);
  });

  it("an account's problem (reconnect, degraded) stays on that company's own legend entry", () => {
    const m = mergeCalendars([lane(AA, connected([acct("ca", "a", { problem: "reconnect" })], [])), lane(BB, connected([acct("cb", "b")], []))]);
    expect(m.legend.map((l) => l.accounts.map((a) => a.problem))).toEqual([["reconnect"], [null]]);
  });

  it("a company outside the input is never invented: every event's companies are input companies, and every event's account is one of its primary company's", () => {
    const m = mergeCalendars([lane(AA, connected([acct("ca", "a")], [ev("ca", "X", T(9)), ev("ca", "Y", T(10))])), lane(BB, connected([acct("cb", "b")], [ev("cb", "Y", T(10))]))]);
    for (const e of m.events) {
      for (const c of e.companies) expect(["AA", "BB"]).toContain(c.laneId);
      const primary = e.companies[0]?.laneId;
      expect(e.key.startsWith(`${primary ?? ""}:`)).toBe(true);
    }
    expect(m.events.find((e) => e.title === "Y")?.companies.map((c) => c.laneId)).toEqual(["AA", "BB"]);
  });

  it("does not mutate its input and adds nothing across companies", () => {
    const input = [lane(AA, connected([acct("ca", "a")], [ev("ca", "X", T(9))]))];
    const copy = JSON.stringify(input);
    mergeCalendars(input);
    expect(JSON.stringify(input)).toBe(copy);
  });
});

const chat = (key: string, at: string | null, over: Partial<GroupChatRow> = {}): GroupChatRow => ({ key, conn: "11111111-1111-4111-8111-111111111111", account: "alpha.example.test", accountName: "pat@alpha.example.test", at, ord: 0, title: `Chat ${key}`, preview: "hello", time: "9:00 AM", external: false, ...over });
const chatLane = (c: { laneId: string; laneName: string }, rows: GroupChatRow[]): ChatLane => ({ ...c, rows });

describe("mergeChats (T-315)", () => {
  it("newest first across companies; a chat with no preview time sorts last; each row keeps its own company", () => {
    const m = mergeChats([chatLane(AA, [chat("a1", T(10)), chat("a2", null), chat("a3", T(8))]), chatLane(BB, [chat("b1", T(12)), chat("b2", T(9))])]);
    expect(m.map((x) => `${x.company.laneId}:${x.row.key}`)).toEqual(["BB:b1", "AA:a1", "BB:b2", "AA:a3", "AA:a2"]);
  });

  it("ties go to the company's place in the group, then the account order, then the chat key (a total order)", () => {
    const m = mergeChats([chatLane(BB, [chat("z", T(10), { ord: 0 })]), chatLane(AA, [chat("b", T(10), { ord: 1 }), chat("a", T(10), { ord: 1 }), chat("c", T(10), { ord: 0 })])]);
    expect(m.map((x) => `${x.company.laneId}:${x.row.key}`)).toEqual(["BB:z", "AA:c", "AA:a", "AA:b"]); // BB is first in this input, so it wins the tie
    const again = mergeChats([chatLane(AA, [chat("b", T(10), { ord: 1 }), chat("a", T(10), { ord: 1 }), chat("c", T(10), { ord: 0 })]), chatLane(BB, [chat("z", T(10), { ord: 0 })])]);
    expect(again.map((x) => `${x.company.laneId}:${x.row.key}`)).toEqual(["AA:c", "AA:a", "AA:b", "BB:z"]);
  });

  it("an unparsable time sorts as no time (last), never NaN-breaking the order", () => {
    const m = mergeChats([chatLane(AA, [chat("bad", "not a time"), chat("ok", T(9))])]);
    expect(m.map((x) => x.row.key)).toEqual(["ok", "bad"]);
  });

  it("the same chat key in two companies stays two rows, each with its own company (a row is never joined across companies)", () => {
    const m = mergeChats([chatLane(AA, [chat("same", T(10))]), chatLane(BB, [chat("same", T(10))])]);
    expect(m.map((x) => x.company.laneId)).toEqual(["AA", "BB"]);
  });

  it("a company with no rows (failed, not connected) contributes nothing and does not change the other's order", () => {
    const rows = [chat("a1", T(10)), chat("a2", T(9))];
    expect(mergeChats([chatLane(AA, rows), chatLane(BB, [])]).map((x) => x.row.key)).toEqual(["a1", "a2"]);
    expect(mergeChats([])).toEqual([]);
  });

  it("does not mutate its input", () => {
    const input = [chatLane(AA, [chat("a", T(9)), chat("b", T(10))])];
    const copy = JSON.stringify(input);
    mergeChats(input);
    expect(JSON.stringify(input)).toBe(copy);
  });
});
